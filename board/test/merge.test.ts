import { execFile } from 'node:child_process'
import { chmod, mkdir, mkdtemp, readFile, realpath, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import type { AddressInfo } from 'node:net'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { block, board } from '@vercel/board'
import { local } from '@vercel/board/backend-local'
import { registerSchemas } from '../src/schemas.ts'
import { listen, verifier } from '../src/server.ts'

const exec = promisify(execFile)
const CLI = join(import.meta.dirname, '../src/cli.ts')
const SECRET = 'test-secret'
let HEAD = ''
const ORCH = 'to1'
let team: ReturnType<typeof board>
let server: Awaited<ReturnType<typeof listen>>
let url = ''
let tmp = ''
let repo = ''

const HC_STAND_IN_LOGGING_CALLS_KNOWING_ONE_ORCHESTRATOR_AND_ANY_WORKER_FILED_IN_HC_WORKERS = `#!/bin/sh
printf '%s\\n' "$*" >> "$HC_LOG"
case "$1" in
  get) if [ "$2" = "$HC_ORCH" ]; then echo '{"labels":{"role":"orchestrator"}}'; elif [ -f "$HC_WORKERS/$2.json" ]; then cat "$HC_WORKERS/$2.json"; else echo '{"labels":{}}'; fi ;;
  ls) echo "{\\"terminals\\":[{\\"address\\":\\"$HC_ORCH\\",\\"state\\":\\"live\\",\\"cwd\\":\\"$HC_ORCH_CWD\\"}]}" ;;
  run) if [ -n "$HC_RUN_FAIL" ]; then echo 'no core' >&2; exit 1; fi; echo '{"address":"t99"}' ;;
esac
`

const GH_STAND_IN_ANSWERING_PR_VIEW_FROM_GH_PR_AND_LOGGING_MERGES = `#!/bin/sh
printf '%s\\n' "$*" >> "$GH_LOG"
printf '%s\\n' "$GH_TOKEN" >> "$GH_LOG.tokens"
case "$1 $2" in
  "auth token") echo tok-declared ;;
  "pr view") cat "$GH_PR" ;;
  "run list") if [ -n "$GH_RUNS_FAIL" ]; then echo 'HTTP 502' >&2; exit 1; elif [ -n "$GH_RUNS" ]; then printf '%s' "$GH_RUNS"; else echo '[]'; fi ;;
  "api --paginate") if [ -n "$GH_FINDINGS" ]; then cat "$GH_FINDINGS"; else echo 'HTTP 502' >&2; exit 1; fi ;;
  "pr merge") if [ -s "$GH_MERGE_FAILS" ]; then head -n1 "$GH_MERGE_FAILS" >&2; sed -i.bak 1d "$GH_MERGE_FAILS"; exit 1; fi ;;
esac
`

const PNPM_STAND_IN_LOGGING_CALLS = `#!/bin/sh
[ -n "$PNPM_LOG" ] && printf '%s\\n' "$*" >> "$PNPM_LOG"
if [ -n "$PNPM_FAIL" ]; then echo 'ERR_PNPM_FETCH_503' >&2; exit 1; fi
`

const git = (cwd: string, ...args: string[]) => exec('git', ['-C', cwd, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args])

async function upstreamCommit(message: string, touching?: string) {
  const other = join(tmp, `other-${Math.random()}`)
  await exec('git', ['clone', '-q', join(tmp, 'origin.git'), other])
  if (touching) {
    await mkdir(join(other, touching, '..'), { recursive: true })
    await writeFile(join(other, touching), message)
    await git(other, 'add', '-A')
  }
  await git(other, 'commit', '-q', '--allow-empty', '-m', message)
  await git(other, 'push', '-q', 'origin', 'HEAD:main')
}

beforeAll(async () => {
  server = await listen((request) => team.fetch(request), 0)
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/board`
  team = board({ backend: local({ memory: true }), authenticate: verifier(SECRET, 'victor'), url })
  await registerSchemas(team)
  tmp = await realpath(await mkdtemp(join(tmpdir(), 'nawaban-merge-')))
  for (const [name, script] of [['hc', HC_STAND_IN_LOGGING_CALLS_KNOWING_ONE_ORCHESTRATOR_AND_ANY_WORKER_FILED_IN_HC_WORKERS], ['gh', GH_STAND_IN_ANSWERING_PR_VIEW_FROM_GH_PR_AND_LOGGING_MERGES], ['pnpm', PNPM_STAND_IN_LOGGING_CALLS]] as const) {
    await writeFile(join(tmp, name), script)
    await chmod(join(tmp, name), 0o755)
  }
  await mkdir(join(tmp, 'workers'))
  await mkdir(join(tmp, 'board'))
  await exec('git', ['init', '-q', '--bare', '-b', 'main', join(tmp, 'origin.git')])
  repo = join(tmp, 'repo')
  await exec('git', ['clone', '-q', join(tmp, 'origin.git'), repo])
  await mkdir(join(repo, 'docs/agents'), { recursive: true })
  await writeFile(join(repo, 'docs/agents/issue-tracker.md'), 'github-account: victorGPT\n')
  await git(repo, 'commit', '-q', '--allow-empty', '-m', 'init')
  await git(repo, 'push', '-q', '-u', 'origin', 'HEAD:main')
  HEAD = (await git(repo, 'rev-parse', 'HEAD')).stdout.trim()
})
afterAll(() => server.close())

type Pr = Record<string, unknown>
const greenCodePr = (key: string): Pr => ({
  number: 5,
  state: 'OPEN',
  url: `https://github.com/o/r/pull/${key}`,
  title: key,
  headRefName: `wt/${key.toLowerCase()}`,
  headRefOid: HEAD,
  files: [{ path: 'board/src/merge.ts' }],
  statusCheckRollup: [{ __typename: 'CheckRun', name: 'test', status: 'COMPLETED', conclusion: 'SUCCESS' }, { __typename: 'StatusContext', context: 'ci/x', state: 'SUCCESS' }],
  comments: [{ body: `看过了\nCodex review：无挡合并（${HEAD.slice(0, 7)}）` }],
  mergeCommit: null,
})

const note = (id: string, text: string) => team.as('cc-orch0000').reply(id, text)
const replies = async (id: string) => (await team.thread(id)).replies
const newTask = async (key: string, channel = 'nawaban') => (await team.as(null).tasks.create(channel, { id: key, text: key, labels: { key } })).task.id
const dispatchedTo = (id: string, terminal: string) => note(id, block('nawaban-dispatch@1', { worker: 'w', terminal, accept: 'a' }))

const boardCliAsSession = (session: string, cwd: string, ...argv: string[]) => boardCliAsSessionIn('', session, cwd, ...argv)
const boardCliAsSessionIn = (terminal: string, session: string, cwd: string, ...argv: string[]) =>
  exec('node', [CLI, ...argv], { cwd, env: { ...process.env, BOARD_URL: url, BOARD_TOKEN: SECRET, XDG_CONFIG_HOME: tmp, CLAUDE_CODE_SESSION_ID: session, HC_TERMINAL_ID: terminal } })

async function workerOnItsOwnTicket(key: string, terminal: string, pr: Pr = greenCodePr(key), how: 'dispatched' | 'claimedInItsTerminal' = 'dispatched', channel = key.toLowerCase()) {
  const id = await newTask(key, channel)
  const worktree = join(tmp, `repo-${key.toLowerCase()}`)
  await git(repo, 'worktree', 'add', '-q', '-b', `wt/${key.toLowerCase()}`, worktree, 'main')
  await writeFile(join(tmp, 'workers', `${terminal}.json`), JSON.stringify({ state: 'live', name: key.toLowerCase(), cwd: worktree, labels: {} }))
  if (how === 'dispatched') {
    await dispatchedTo(id, terminal)
    await boardCliAsSession('aaaa1111-0000', worktree, 'claim', key)
  } else await boardCliAsSessionIn(terminal, 'aaaa1111-0000', worktree, 'claim', key)
  await writeFile(join(tmp, `pr-${key}.json`), JSON.stringify(pr))
  return { id, worktree }
}

async function mergeAsTheWorker(key: string, terminal: string, worktree: string, extra: Record<string, string> = {}, more: string[] = []) {
  const hcLog = join(tmp, `hc-${key}.log`)
  const ghLog = join(tmp, `gh-${key}.log`)
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    PATH: `${tmp}:${process.env.PATH}`,
    BOARD_URL: url,
    BOARD_TOKEN: SECRET,
    XDG_CONFIG_HOME: tmp,
    NAWABAN_BOARD_DIR: join(tmp, 'board'),
    NAWABAN_PLUGIN_DIR: join(tmp, 'no-plugin'),
    HERDR_MODS_DIR: join(tmp, 'no-herdr'),
    CLAUDE_CODE_SESSION_ID: 'aaaa1111-0000',
    HC_TERMINAL_ID: terminal,
    HC_LOG: hcLog,
    HC_ORCH: ORCH,
    HC_ORCH_CWD: repo,
    HC_WORKERS: join(tmp, 'workers'),
    GH_PR: join(tmp, `pr-${key}.json`),
    GH_LOG: ghLog,
    ...extra,
  }
  delete env.NAWABAN_BOARD_PORT
  const r = await exec('node', [CLI, 'merge', '5', ...more], { cwd: worktree, env }).then(
    (ok) => ({ code: 0, ...ok }),
    (error) => ({ code: error.code as number, stdout: error.stdout as string, stderr: error.stderr as string }),
  )
  const read = async (f: string) => (existsSync(f) ? await readFile(f, 'utf8') : '')
  return { ...r, hc: await read(hcLog), gh: await read(ghLog), ghTokens: (await read(`${ghLog}.tokens`)).trim().split('\n') }
}

const outsideRetire = (hc: string) => /^run --bg .* retire (\S+) --yes --wait \S+$/m.exec(hc)?.[1]
const lastNote = async (id: string) => (await replies(id)).at(-1)?.text ?? ''
const ORCH_SESSION = 'orch0000-0000'

async function ticketTheCliOwns(key: string, channel: string, assignedTo?: string) {
  const { stdout } = await boardCliAsSession(ORCH_SESSION, repo, 'create', key, '--priority', 'P2', '--title', key, '--project', channel, '--json')
  const id: string = JSON.parse(stdout).task.id
  if (assignedTo) await boardCliAsSession(ORCH_SESSION, repo, 'board', 'tasks', 'assign', id, assignedTo)
  return id
}

const holderOf = async (id: string) => (await team.thread(id)).message.task?.claim?.actor ?? null
const stateOf = async (id: string) => (await team.thread(id)).message.task?.state

const SHORTEST_LEASE_THE_BOARD_TAKES_MS = 30_000

it('claims again a ticket whose lease ran out in its hands while the review ran, but not one another session claimed after it', async () => {
  const mine = await workerOnItsOwnTicket('M-LAPSED', 't65')
  const taken = await workerOnItsOwnTicket('M-TAKEN', 't64')
  await boardCliAsSession('aaaa1111-0000', mine.worktree, 'claim', 'M-LAPSED', '--release')
  await boardCliAsSession('aaaa1111-0000', taken.worktree, 'claim', 'M-TAKEN', '--release')
  await boardCliAsSession('aaaa1111-0000', mine.worktree, 'board', 'tasks', 'claim', mine.id, '--as', 'cc-aaaa1111', '--lease', '30s')
  await boardCliAsSession('other000-0000', taken.worktree, 'board', 'tasks', 'claim', taken.id, '--as', 'cc-other000', '--lease', '30s')
  await new Promise((wake) => setTimeout(wake, SHORTEST_LEASE_THE_BOARD_TAKES_MS + 1000))
  const lapsed = await mergeAsTheWorker('M-LAPSED', 't65', mine.worktree)
  expect(lapsed.stderr).toBe('')
  expect(lapsed.code).toBe(0)
  expect(lapsed.gh).toMatch(/^pr merge 5/m)
  expect(await stateOf(mine.id)).toBe('completed')
  const refused = await mergeAsTheWorker('M-TAKEN', 't64', taken.worktree)
  expect(refused.code).toBe(1)
  expect(refused.stderr).toContain('M-TAKEN 不在 cc-aaaa1111 手里')
  expect(refused.gh).not.toMatch(/^pr merge/m)
}, 90_000)

it('waits on a check still running: exit 3, no merge, no one told', async () => {
  const pr = { ...greenCodePr('M-WAIT'), statusCheckRollup: [{ __typename: 'CheckRun', name: 'test', status: 'IN_PROGRESS', conclusion: '' }] }
  const { id, worktree } = await workerOnItsOwnTicket('M-WAIT', 't70', pr)
  const r = await mergeAsTheWorker('M-WAIT', 't70', worktree)
  expect(r.code).toBe(3)
  expect(r.stderr).toMatchInlineSnapshot(`
    "✗ PR #5 还在等：CI 还在跑：test
      过一会儿再跑 nawaban merge 5
    "
  `)
  expect(r.gh).not.toMatch(/^pr merge/m)
  expect(r.hc).not.toMatch(/^send/m)
  expect(await stateOf(id)).not.toBe('completed')
})

async function noChecksAtAHeadWithWorkflow(key: string, terminal: string, workflow: string) {
  const { id, worktree } = await workerOnItsOwnTicket(key, terminal)
  await mkdir(join(worktree, '.github', 'workflows'), { recursive: true })
  await writeFile(join(worktree, '.github', 'workflows', 'ci.yml'), workflow)
  await git(worktree, 'add', '-A')
  await git(worktree, 'commit', '-q', '-m', 'ci')
  const head = (await git(worktree, 'rev-parse', 'HEAD')).stdout.trim()
  await writeFile(join(tmp, `pr-${key}.json`), JSON.stringify({ ...greenCodePr(key), headRefOid: head, statusCheckRollup: [], comments: [{ body: `Codex review：无挡合并 ${head.slice(0, 7)}` }] }))
  return { id, worktree }
}

it('merges with no checks when the head runs CI only on pushes to release or on labeled PRs, as in a repository whose PRs run none', async () => {
  const { id, worktree } = await noChecksAtAHeadWithWorkflow('M-NOPRCI', 't69', 'on:\n  push:\n    branches: [release, release-admin]\n  pull_request:\n    types: [labeled]\n  workflow_dispatch:\njobs: {}\n')
  const r = await mergeAsTheWorker('M-NOPRCI', 't69', worktree)
  expect(r.stderr).toBe('')
  expect(r.code).toBe(0)
  expect(r.gh).toMatch(/^pr merge 5 --squash/m)
  expect(await stateOf(id)).toBe('completed')
})

it('waits when the runs of the head can not be listed, however its workflows are triggered', async () => {
  const { worktree } = await noChecksAtAHeadWithWorkflow('M-NOLIST', 't83', 'on: workflow_dispatch\n')
  const r = await mergeAsTheWorker('M-NOLIST', 't83', worktree, { GH_RUNS_FAIL: '1' })
  expect(r.code).toBe(3)
  expect(r.stderr).toContain('gh run list 失败')
  expect(r.gh).not.toMatch(/^pr merge/m)
})

it('waits for a run already started on the head even when no push or PR open fires the workflow', async () => {
  const { worktree } = await noChecksAtAHeadWithWorkflow('M-READY', 't74', 'on:\n  pull_request:\n    types: [ready_for_review]\n')
  const r = await mergeAsTheWorker('M-READY', 't74', worktree, { GH_RUNS: JSON.stringify([{ name: 'ci', status: 'queued', conclusion: '' }]) })
  expect(r.code).toBe(3)
  expect(r.stderr).toContain('CI 还在跑：ci')
  expect(r.gh).not.toMatch(/^pr merge/m)
})

it.each([
  ['M-EMPTY', 't70', 'on: pull_request\n'],
  ['M-PUSHALL', 't71', 'on: [push]\n'],
  ['M-PUSHWT', 't72', 'on:\n  push:\n    branches: ["wt/**", "!wt/other"]\n'],
  ['M-STAR', 't75', 'on:\n  push:\n    branches: ["wt/**/m-*"]\n'],
  ['M-GLOB', 't73', 'on:\n  push:\n    branches: ["release", "wt/m-gl+o?b", "wt/[a-z]-x"]\n'],
])('waits with no checks while a workflow of the head runs on its branch: %s', async (key, terminal, workflow) => {
  const { worktree } = await noChecksAtAHeadWithWorkflow(key, terminal, workflow)
  const r = await mergeAsTheWorker(key, terminal, worktree)
  expect(r.code).toBe(3)
  expect(r.gh).not.toMatch(/^pr merge/m)
})

it('waits while the only checks were skipped, so a workflow not yet registered never reads as green', async () => {
  const pr = { ...greenCodePr('M-SKIP'), statusCheckRollup: [{ __typename: 'CheckRun', name: 'external', status: 'COMPLETED', conclusion: 'SKIPPED' }] }
  const { worktree } = await workerOnItsOwnTicket('M-SKIP', 't68', pr)
  const r = await mergeAsTheWorker('M-SKIP', 't68', worktree)
  expect(r.code).toBe(3)
  expect(r.gh).not.toMatch(/^pr merge/m)
})

it('waits while the head carries workflows that have not run on it yet, however green its other checks', async () => {
  const { worktree } = await workerOnItsOwnTicket('M-NORUN', 't67')
  await mkdir(join(worktree, '.github', 'workflows'), { recursive: true })
  await writeFile(join(worktree, '.github', 'workflows', 'ci.yml'), 'on: pull_request\n')
  await git(worktree, 'add', '-A')
  await git(worktree, 'commit', '-q', '-m', 'ci')
  const head = (await git(worktree, 'rev-parse', 'HEAD')).stdout.trim()
  const pr = { ...greenCodePr('M-NORUN'), headRefOid: head, comments: [{ body: `Codex review：无挡合并 ${head.slice(0, 7)}` }] }
  await writeFile(join(tmp, 'pr-M-NORUN.json'), JSON.stringify(pr))
  const none = await mergeAsTheWorker('M-NORUN', 't67', worktree)
  expect(none.code).toBe(3)
  expect(none.gh).not.toMatch(/^pr merge/m)
  const running = await mergeAsTheWorker('M-NORUN', 't67', worktree, { GH_RUNS: JSON.stringify([{ name: 'ci', status: 'in_progress', conclusion: '' }]) })
  expect(running.code).toBe(3)
  expect(running.stderr).toContain('CI 还在跑：ci')
})

it('refuses a ticket the merging session does not hold, before anything changes', async () => {
  const { id, worktree } = await workerOnItsOwnTicket('M-THEIRS', 't66')
  await boardCliAsSession('aaaa1111-0000', worktree, 'claim', 'M-THEIRS', '--release')
  await boardCliAsSession('other000-0000', worktree, 'claim', 'M-THEIRS')
  expect(id).toBeTruthy()
  const r = await mergeAsTheWorker('M-THEIRS', 't66', worktree)
  expect(r.code).toBe(1)
  expect(r.stderr).toMatchInlineSnapshot(`
    "✗ 拒合 PR #5：M-THEIRS 不在 cc-aaaa1111 手里：持票的 worker 才能合并（先 claim）
      修好后重跑 nawaban merge 5
    "
  `)
  expect(r.gh).not.toMatch(/^pr merge/m)
})

it('refuses a review whose verdict line names another head, even when the comment names this one elsewhere', async () => {
  const pr = greenCodePr('M-SPLIT')
  const { worktree } = await workerOnItsOwnTicket('M-SPLIT', 't65', { ...pr, comments: [{ body: `Codex review：无挡 0000000\n新 head ${pr.headRefOid} 还没 review` }] })
  const r = await mergeAsTheWorker('M-SPLIT', 't65', worktree)
  expect(r.code).toBe(1)
  expect(r.gh).not.toMatch(/^pr merge/m)
})

it('refuses a failed check: exit 1, no merge, one line to the orchestrator, a note on the ticket', async () => {
  const pr = { ...greenCodePr('M-RED'), statusCheckRollup: [{ __typename: 'CheckRun', name: 'test', status: 'COMPLETED', conclusion: 'FAILURE' }] }
  const { id, worktree } = await workerOnItsOwnTicket('M-RED', 't71', pr)
  const r = await mergeAsTheWorker('M-RED', 't71', worktree)
  expect(r.code).toBe(1)
  expect(r.gh).not.toMatch(/^pr merge/m)
  expect(r.hc.match(/^send .*$/gm)).toEqual([`send ${ORCH} M-RED PR #5 merge: 拒合 — CI 没过：test`])
  expect(await lastNote(id)).toBe('merge: 拒合 — CI 没过：test')
})

it('tells the orchestrator the dispatch recorded when this repository has none, as tell does', async () => {
  const pr = { ...greenCodePr('M-FAR'), statusCheckRollup: [{ __typename: 'CheckRun', name: 'test', status: 'COMPLETED', conclusion: 'FAILURE' }] }
  const { id, worktree } = await workerOnItsOwnTicket('M-FAR', 't7f', pr)
  await note(id, block('nawaban-dispatch@2', { worker: 'm-far', terminal: 't7f', accept: 'a', orchestrator: 'tfar', agent: 'claude', model: 'opus' }))
  await writeFile(join(tmp, 'workers', 'tfar.json'), JSON.stringify({ state: 'live', name: 'far', cwd: tmp, labels: { role: 'orchestrator' } }))
  const r = await mergeAsTheWorker('M-FAR', 't7f', worktree, { HC_ORCH_CWD: tmp })
  expect(r.code).toBe(1)
  expect(r.hc.match(/^send .*$/gm)).toEqual(['send tfar M-FAR PR #5 merge: 拒合 — CI 没过：test'])
})

it.each([
  { why: 'no review comment', comments: [] as { body: string }[] },
  { why: 'a review of an older head', comments: [{ body: 'Codex review：无挡合并 1234567' }] },
  { why: 'a sha with no verdict line', comments: [{ body: `有挡 ${HEAD}` }] },
])('refuses a code PR with $why', async ({ why, comments }) => {
  const key = `M-RV${why.length}`
  const { id, worktree } = await workerOnItsOwnTicket(key, `t72${why.length}`, { ...greenCodePr(key), comments })
  const r = await mergeAsTheWorker(key, `t72${why.length}`, worktree)
  expect(r.code).toBe(1)
  expect(r.gh).not.toMatch(/^pr merge/m)
  expect(await lastNote(id)).toContain(`merge: 拒合 — 没有对 head ${HEAD.slice(0, 7)} 的 review 无挡结论`)
})

it.each([
  { form: 'review：无挡', said: (sha: string) => `Codex review：无挡合并（${sha}）` },
  { form: '评审结论：无挡', said: (sha: string) => `Codex（xhigh）评审结论：无挡合并问题，head ${sha}` },
])('merges a code PR whose review at its head says $form', async ({ form, said }) => {
  const body = said(HEAD.slice(0, 7))
  const key = `M-OK${form.length}`
  const { id, worktree } = await workerOnItsOwnTicket(key, `t74${form.length}`, { ...greenCodePr(key), comments: [{ body }] })
  const r = await mergeAsTheWorker(key, `t74${form.length}`, worktree)
  expect(r.stderr).toBe('')
  expect(r.code).toBe(0)
  expect(r.gh).toMatch(/^pr merge 5 --squash/m)
  expect(await stateOf(id)).toBe('completed')
})

it('merges a docs-only PR with no review', async () => {
  const { id, worktree } = await workerOnItsOwnTicket('M-DOCS', 't73', { ...greenCodePr('M-DOCS'), comments: [], files: [{ path: 'docs/a.md' }, { path: 'README.md' }] })
  const r = await mergeAsTheWorker('M-DOCS', 't73', worktree)
  expect(r.stderr).toBe('')
  expect(r.code).toBe(0)
  expect(r.gh).toContain(`pr merge 5 --squash --match-head-commit ${HEAD}`)
  const [, ...everyGhCallAfterAskingTheKeyring] = r.ghTokens
  expect(r.gh.split('\n')[0]).toBe('auth token --user victorGPT')
  expect(new Set(everyGhCallAfterAskingTheKeyring)).toEqual(new Set(['tok-declared']))
  expect(await stateOf(id)).toBe('completed')
})

it('prints one object for --json, merged or waiting', async () => {
  const { worktree } = await workerOnItsOwnTicket('M-JSON', 't7j')
  const merged = await mergeAsTheWorker('M-JSON', 't7j', worktree, {}, ['--json'])
  expect([merged.code, merged.stderr]).toEqual([0, ''])
  expect(JSON.parse(merged.stdout)).toMatchObject({ pr: 5, ticket: 'M-JSON', retired: 't7j' })
  const pr = { ...greenCodePr('M-JSONW'), statusCheckRollup: [{ __typename: 'CheckRun', name: 'test', status: 'IN_PROGRESS', conclusion: '' }] }
  const waiting = await workerOnItsOwnTicket('M-JSONW', 't7w', pr)
  const r = await mergeAsTheWorker('M-JSONW', 't7w', waiting.worktree, {}, ['--json'])
  expect([r.code, r.stdout, JSON.parse(r.stderr)]).toEqual([3, '', { error: 'PR #5 还在等：CI 还在跑：test', next: '过一会儿再跑 nawaban merge 5', code: 3 }])
})

it('merges a green reviewed PR, pulls the main checkout, closes the ticket with its link, and retires the worker last', async () => {
  const { id, worktree } = await workerOnItsOwnTicket('M-GO', 't74')
  await upstreamCommit('landed M-GO')
  const r = await mergeAsTheWorker('M-GO', 't74', worktree, {})
  expect(r.stderr).toBe('')
  expect(r.code).toBe(0)
  expect(r.stdout).toMatchInlineSnapshot(`
    "✓ 已合 PR #5，主检出已 pull，M-GO 已关，叫外面的 retire 收 worker t74
    "
  `)
  expect(r.gh).toContain(`pr merge 5 --squash --match-head-commit ${HEAD}`)
  expect(r.gh).not.toContain('--delete-branch')
  expect((await git(repo, 'log', '-1', '--format=%s')).stdout.trim()).toBe('landed M-GO')
  expect(await stateOf(id)).toBe('completed')
  const all = await replies(id)
  expect(all.some((x) => x.blocks.some((b) => b.schema === 'nawaban-link' && (b.data as { ref: string }).ref === 'https://github.com/o/r/pull/M-GO'))).toBe(true)
  expect(all.at(-1)?.text).toMatch(/^merge: 已合 PR #5，.*收 worker t74/)
  expect(existsSync(worktree)).toBe(true)
  expect(outsideRetire(r.hc)).toBe('t74')
  expect(r.hc).not.toMatch(/^send/m)
})

it('retires the worker on a rerun once its worktree is gone, leaving a ticket assigned to it unclaimed', async () => {
  const { worktree } = await workerOnItsOwnTicket('M-GONE', 't77', greenCodePr('M-GONE'), 'dispatched', 'gone-chan')
  const first = await mergeAsTheWorker('M-GONE', 't77', worktree, { HC_RUN_FAIL: '1' })
  expect(first.code).toBe(1)
  expect(existsSync(worktree)).toBe(true)
  const next = await ticketTheCliOwns('M-GONE-NEXT', 'gone-chan', 'cc-aaaa1111')
  await writeFile(join(tmp, 'pr-M-GONE.json'), JSON.stringify({ ...greenCodePr('M-GONE'), state: 'MERGED', mergeCommit: { oid: 'f'.repeat(40) } }))
  await git(repo, 'worktree', 'remove', worktree)
  const rerun = await mergeAsTheWorker('M-GONE', 't77', repo)
  expect(rerun.code).toBe(0)
  expect(outsideRetire(rerun.hc)).toBe('t77')
  expect(await holderOf(next)).toBeNull()
})

it('refuses when the head is not readable locally, so its workflows can not be skipped unseen', async () => {
  const { worktree } = await workerOnItsOwnTicket('M-UNSEEN', 't64', { ...greenCodePr('M-UNSEEN'), headRefOid: '1234567890abcdef1234567890abcdef12345678', comments: [{ body: 'Codex review：无挡 1234567890ab' }] })
  const r = await mergeAsTheWorker('M-UNSEEN', 't64', worktree)
  expect(r.code).toBe(1)
  expect(r.stderr).toContain('本地读不到 head')
  expect(r.gh).not.toMatch(/^pr merge/m)
})

it('counts a worker that has already exited as retired on a rerun, even with its worktree left', async () => {
  const { worktree } = await workerOnItsOwnTicket('M-EXITED', 't78')
  await writeFile(join(tmp, 'workers', 't78.json'), JSON.stringify({ state: 'finished', cwd: worktree, labels: {} }))
  await writeFile(join(tmp, 'pr-M-EXITED.json'), JSON.stringify({ ...greenCodePr('M-EXITED'), state: 'MERGED', mergeCommit: { oid: 'f'.repeat(40) } }))
  const rerun = await mergeAsTheWorker('M-EXITED', 't78', worktree)
  expect(rerun.code).toBe(0)
  expect(rerun.stdout).toContain('worker t78 已不在')
  expect(rerun.hc).not.toMatch(/^(kill|send|run)/m)
})

it('tells the orchestrator when the outside retire does not start, leaving the worktree, and a rerun from its worktree starts it', async () => {
  const { id, worktree } = await workerOnItsOwnTicket('M-KILL', 't76')
  const first = await mergeAsTheWorker('M-KILL', 't76', worktree, { HC_RUN_FAIL: '1' })
  expect(first.code).toBe(1)
  expect(await stateOf(id)).toBe('completed')
  expect(existsSync(worktree)).toBe(true)
  expect(first.hc).toMatch(new RegExp(`^send ${ORCH} M-KILL PR #5 merge: 已合未收完 — 起不来收 worker 的 retire`, 'm'))
  await writeFile(join(tmp, 'pr-M-KILL.json'), JSON.stringify({ ...greenCodePr('M-KILL'), state: 'MERGED', mergeCommit: { oid: 'f'.repeat(40) } }))
  const rerun = await mergeAsTheWorker('M-KILL', 't76', worktree)
  expect(rerun.code).toBe(0)
  expect(rerun.gh.match(/^pr merge/gm)).toHaveLength(1)
  expect(outsideRetire(rerun.hc)).toBe('t76')
})

it('claims nothing once merged: retires the worker, leaving the pool alone', async () => {
  const { id, worktree } = await workerOnItsOwnTicket('M-LN', 't75', greenCodePr('M-LN'), 'dispatched', 'ln-chan')
  const pool = await ticketTheCliOwns('M-LN-POOL', 'ln-chan')
  const r = await mergeAsTheWorker('M-LN', 't75', worktree)
  expect([r.code, r.stderr]).toEqual([0, ''])
  expect(await stateOf(id)).toBe('completed')
  expect(await holderOf(pool)).toBeNull()
  expect(r.stdout).not.toContain('任务：')
  expect(outsideRetire(r.hc)).toBe('t75')
})

it('keeps a worker given another ticket with --to, unclaimed, and says to claim it', async () => {
  const { id, worktree } = await workerOnItsOwnTicket('M-TO', 't7t', greenCodePr('M-TO'), 'dispatched', 'to-chan')
  const given = await ticketTheCliOwns('M-TO-NEXT', 'to-chan', 'cc-aaaa1111')
  const r = await mergeAsTheWorker('M-TO', 't7t', worktree)
  expect([r.code, r.stderr]).toEqual([0, ''])
  expect(await stateOf(id)).toBe('completed')
  expect(await holderOf(given)).toBeNull()
  expect(r.stdout).toContain('M-TO-NEXT 指派给它，留着：跑 nawaban claim --ready 领')
  expect(r.hc).not.toMatch(/^(kill|send|run)/m)
  expect(existsSync(worktree)).toBe(true)
})

it('finds the ticket of a worker started afresh on it, by its branch wt/<ticket>_r2, not another ticket keyed <ticket>-R2', async () => {
  const { id, worktree } = await workerOnItsOwnTicket('M-REDO', 't7r', { ...greenCodePr('M-REDO'), title: 'fix', headRefName: 'wt/m-redo_r2' })
  const other = await newTask('M-REDO-R2', 'm-redo')
  const r = await mergeAsTheWorker('M-REDO', 't7r', worktree)
  expect([r.code, r.stderr]).toEqual([0, ''])
  expect(await stateOf(id)).toBe('completed')
  expect(await stateOf(other)).not.toBe('completed')
})

it('refuses merge --wait, as it claims no next ticket to wait for', async () => {
  const { worktree } = await workerOnItsOwnTicket('M-NOWAIT', 't7w2')
  const r = await mergeAsTheWorker('M-NOWAIT', 't7w2', worktree, {}, ['--wait', '1s'])
  expect(r.code).toBe(2)
  expect(r.gh).not.toMatch(/^pr merge/m)
})

it('retires a worker that took its ticket without a dispatch, found by the terminal it claimed from', async () => {
  const { id, worktree } = await workerOnItsOwnTicket('M-SELF', 't79', greenCodePr('M-SELF'), 'claimedInItsTerminal')
  const r = await mergeAsTheWorker('M-SELF', 't79', worktree)
  expect(r.stderr).toBe('')
  expect(r.code).toBe(0)
  expect(await lastNote(id)).toMatch(/收 worker t79/)
  expect(existsSync(worktree)).toBe(true)
  expect(outsideRetire(r.hc)).toBe('t79')
})

it('finishes retiring a worker that took its ticket without a dispatch on a rerun after the close unset its terminal label', async () => {
  const { id, worktree } = await workerOnItsOwnTicket('M-SELFK', 't7b', greenCodePr('M-SELFK'), 'claimedInItsTerminal')
  const first = await mergeAsTheWorker('M-SELFK', 't7b', worktree, { HC_RUN_FAIL: '1' })
  expect(first.code).toBe(1)
  expect(await stateOf(id)).toBe('completed')
  await writeFile(join(tmp, 'pr-M-SELFK.json'), JSON.stringify({ ...greenCodePr('M-SELFK'), state: 'MERGED', mergeCommit: { oid: 'f'.repeat(40) } }))
  const rerun = await mergeAsTheWorker('M-SELFK', 't7b', worktree)
  expect(rerun.code).toBe(0)
  expect(outsideRetire(rerun.hc)).toBe('t7b')
})

it('finds a Codex worker by the terminal that started in its worktree when neither a dispatch nor its claim recorded one', async () => {
  const { id, worktree } = await workerOnItsOwnTicket('M-CODEX', 't7n', greenCodePr('M-CODEX'), 'claimedInItsTerminal')
  await team.as(null).label(id, { unset: ['terminal'] })
  const r = await mergeAsTheWorker('M-CODEX', 't7n', worktree)
  expect([r.code, r.stderr]).toEqual([0, ''])
  expect(outsideRetire(r.hc)).toBe('t7n')
  expect(await lastNote(id)).toContain('收 worker t7n')
})

it('leaves a worker alone that still holds another open ticket from its terminal', async () => {
  const { id, worktree } = await workerOnItsOwnTicket('M-BUSY', 't7e')
  await newTask('M-BUSY-OTHER', 'm-busy')
  await boardCliAsSessionIn('t7e', 'aaaa1111-0000', worktree, 'claim', 'M-BUSY-OTHER')
  const r = await mergeAsTheWorker('M-BUSY', 't7e', worktree)
  expect(r.code).toBe(0)
  expect(await stateOf(id)).toBe('completed')
  expect(r.hc).not.toMatch(/^(kill|send|run)/m)
  expect(await lastNote(id)).toContain('t7e 还有 M-BUSY-OTHER，留着')
  expect(existsSync(worktree)).toBe(true)
})

const labelTheWorkerWithItsSession = (terminal: string, worktree: string) =>
  writeFile(join(tmp, 'workers', `${terminal}.json`), JSON.stringify({ state: 'live', name: terminal, cwd: worktree, labels: { 'revive.agent': 'claude', 'revive.session': 'aaaa1111-0000' } }))

it('claims nothing for the worker when merge runs from another terminal, and leaves it with its worktree', async () => {
  const { id, worktree } = await workerOnItsOwnTicket('M-ELSE', 't7g', greenCodePr('M-ELSE'), 'dispatched', 'else-chan')
  await labelTheWorkerWithItsSession('t7g', worktree)
  const assigned = await ticketTheCliOwns('M-ELSE-NEXT', 'else-chan', 'cc-aaaa1111')
  const pooled = await ticketTheCliOwns('M-ELSE-POOL', 'else-chan')
  const r = await mergeAsTheWorker('M-ELSE', 't7g', worktree, { HC_TERMINAL_ID: 'tother' })
  expect(r.stderr).toBe('')
  expect(r.code).toBe(0)
  expect(await holderOf(assigned)).toBeNull()
  expect(await holderOf(pooled)).toBeNull()
  expect(r.hc).not.toMatch(/^(kill|run)/m)
  expect(existsSync(worktree)).toBe(true)
  expect(await lastNote(id)).toMatch(/worker t7g 留着：merge 不在它的终端里跑，由编排者收/)
})

it('keeps a worker that holds a claim its terminal label never reached, so a rerun claims no second ticket', async () => {
  const { worktree } = await workerOnItsOwnTicket('M-UNLAB', 't7i', greenCodePr('M-UNLAB'), 'dispatched', 'unlab-chan')
  const held = await ticketTheCliOwns('M-UNLAB-HELD', 'unlab-chan')
  await boardCliAsSession('aaaa1111-0000', worktree, 'board', 'tasks', 'claim', held, '--as', 'cc-aaaa1111')
  const spare = await ticketTheCliOwns('M-UNLAB-SPARE', 'unlab-chan')
  const r = await mergeAsTheWorker('M-UNLAB', 't7i', worktree)
  expect(r.stderr).toBe('')
  expect(r.code).toBe(0)
  expect(await holderOf(spare)).toBeNull()
  expect(r.hc).not.toMatch(/^(kill|run)/m)
})

it('merges, but leaves the plugin unpulled and tells the orchestrator while what it would pull carries a schema change, whatever this PR touched', async () => {
  const plugin = join(tmp, 'plugin')
  await exec('git', ['clone', '-q', join(tmp, 'origin.git'), plugin])
  const before = (await git(plugin, 'rev-parse', 'HEAD')).stdout
  const { id, worktree } = await workerOnItsOwnTicket('M-SCHEMA', 't77')
  await upstreamCommit('unapproved schema change', 'board/src/schemas.ts')
  await upstreamCommit('landed M-SCHEMA')
  const r = await mergeAsTheWorker('M-SCHEMA', 't77', worktree, { NAWABAN_PLUGIN_DIR: plugin })
  expect(r.code).toBe(1)
  expect(r.gh).toMatch(/^pr merge/m)
  expect((await git(plugin, 'rev-parse', 'HEAD')).stdout).toBe(before)
  expect(r.hc).toMatch(new RegExp(`^send ${ORCH} M-SCHEMA PR #5 merge: 已合未收完 — 插件要拉进来的改动里有 schema，先 nawaban backup 再 pull，不用问；pull 之后重跑 merge 收尾$`, 'm'))
  expect(await lastNote(id)).toBe('merge: 已合未收完 — 插件要拉进来的改动里有 schema，先 nawaban backup 再 pull，不用问；pull 之后重跑 merge 收尾')
  expect(r.hc).not.toMatch(/^(kill|run)/m)
  await git(plugin, 'pull', '-q', '--ff-only')
  const landed = (await git(plugin, 'rev-parse', 'HEAD')).stdout.trim()
  await writeFile(join(tmp, 'pr-M-SCHEMA.json'), JSON.stringify({ ...greenCodePr('M-SCHEMA'), state: 'MERGED', mergeCommit: { oid: landed } }))
  const rerun = await mergeAsTheWorker('M-SCHEMA', 't77', worktree, { NAWABAN_PLUGIN_DIR: plugin })
  expect(rerun.code).toBe(0)
  expect(outsideRetire(rerun.hc)).toBe('t77')
})

it('holds a schema change when the main checkout is the plugin, never pulling it in first', async () => {
  const { worktree } = await workerOnItsOwnTicket('M-SAME', 't63')
  const before = (await git(repo, 'rev-parse', 'HEAD')).stdout
  await upstreamCommit('unapproved schema change for the shared checkout', 'board/src/schemas.ts')
  const r = await mergeAsTheWorker('M-SAME', 't63', worktree, { NAWABAN_PLUGIN_DIR: repo })
  expect(r.code).toBe(1)
  expect((await git(repo, 'rev-parse', 'HEAD')).stdout).toBe(before)
  expect(r.stderr).toContain('插件要拉进来的改动里有 schema')
})

it('pulls the plugin when it tracks this repository and the PR touches no schema, installing nothing while every lockfile matches what is installed', async () => {
  const plugin = join(tmp, 'plugin-ok')
  await exec('git', ['clone', '-q', join(tmp, 'origin.git'), plugin])
  const { worktree } = await workerOnItsOwnTicket('M-PLUG', 't79')
  await upstreamCommit('landed M-PLUG', 'web/pnpm-lock.yaml')
  await git(plugin, 'pull', '-q', '--ff-only')
  for (const lockfile of (await git(plugin, 'ls-files', '*pnpm-lock.yaml')).stdout.trim().split('\n')) {
    await mkdir(join(plugin, lockfile, '..', 'node_modules', '.pnpm'), { recursive: true })
    await writeFile(join(plugin, lockfile, '..', 'node_modules', '.pnpm', 'lock.yaml'), await readFile(join(plugin, lockfile)))
  }
  await upstreamCommit('landed M-PLUG')
  const pnpmLog = join(tmp, 'pnpm-M-PLUG.log')
  const r = await mergeAsTheWorker('M-PLUG', 't79', worktree, { NAWABAN_PLUGIN_DIR: plugin, PNPM_LOG: pnpmLog })
  expect(r.code).toBe(0)
  expect((await git(plugin, 'log', '-1', '--format=%s')).stdout.trim()).toBe('landed M-PLUG')
  expect(existsSync(pnpmLog)).toBe(false)
})

it('installs the dependencies of the plugin when a pulled lockfile differs from what is installed, again on a rerun after the install failed', async () => {
  const plugin = join(tmp, 'plugin-deps')
  await exec('git', ['clone', '-q', join(tmp, 'origin.git'), plugin])
  const { worktree } = await workerOnItsOwnTicket('M-DEPS', 't82')
  await upstreamCommit('landed M-DEPS', 'board/pnpm-lock.yaml')
  const pnpmLog = join(tmp, 'pnpm-M-DEPS.log')
  const failed = await mergeAsTheWorker('M-DEPS', 't82', worktree, { NAWABAN_PLUGIN_DIR: plugin, PNPM_LOG: pnpmLog, PNPM_FAIL: '1' })
  expect(failed.code).toBe(1)
  expect(failed.stderr).toContain('插件 board/pnpm-lock.yaml 和装好的依赖不一致，装依赖失败')
  await writeFile(join(tmp, 'pr-M-DEPS.json'), JSON.stringify({ ...greenCodePr('M-DEPS'), state: 'MERGED', mergeCommit: { oid: 'f00' } }))
  const rerun = await mergeAsTheWorker('M-DEPS', 't82', worktree, { NAWABAN_PLUGIN_DIR: plugin, PNPM_LOG: pnpmLog })
  expect(rerun.stderr).toBe('')
  expect(rerun.code).toBe(0)
  const boardInstalls = (await readFile(pnpmLog, 'utf8')).split('\n').filter((line) => line === `--dir ${join(plugin, 'board')} install --frozen-lockfile`)
  expect(boardInstalls).toHaveLength(2)
})

it('copies the pulled Herdr panel over the installed one, keeping the files Herdr put there', async () => {
  const plugin = join(tmp, 'plugin-mod')
  await exec('git', ['clone', '-q', join(tmp, 'origin.git'), plugin])
  const { worktree } = await workerOnItsOwnTicket('M-MOD', 't76')
  const other = join(tmp, 'other-mod')
  await exec('git', ['clone', '-q', join(tmp, 'origin.git'), other])
  await mkdir(join(other, 'herdr', 'mods', 'nawaban-board'), { recursive: true })
  await writeFile(join(other, 'herdr', 'install-mod.sh'), await readFile(join(import.meta.dirname, '../../herdr/install-mod.sh')))
  await writeFile(join(other, 'herdr', 'mods', 'nawaban-board', 'logic.js'), 'landed M-MOD')
  await git(other, 'add', '-A')
  await git(other, 'commit', '-q', '-m', 'landed M-MOD')
  await git(other, 'push', '-q', 'origin', 'HEAD:main')
  const mods = join(tmp, 'herdr-mods')
  await mkdir(join(mods, 'nawaban-board'), { recursive: true })
  await writeFile(join(mods, 'nawaban-board', 'logic.js'), 'old copy')
  await writeFile(join(mods, 'nawaban-board', 'jsconfig.json'), '{}')
  const r = await mergeAsTheWorker('M-MOD', 't76', worktree, { NAWABAN_PLUGIN_DIR: plugin, HERDR_MODS_DIR: mods })
  expect(r.code).toBe(0)
  expect(await readFile(join(mods, 'nawaban-board', 'logic.js'), 'utf8')).toBe('landed M-MOD')
  expect(await readFile(join(mods, 'nawaban-board', 'jsconfig.json'), 'utf8')).toBe('{}')
})

it('picks up after a merged PR on a rerun without merging again', async () => {
  const { id, worktree } = await workerOnItsOwnTicket('M-AGAIN', 't78', { ...greenCodePr('M-AGAIN'), state: 'MERGED', mergeCommit: { oid: 'f00' }, statusCheckRollup: [] })
  const r = await mergeAsTheWorker('M-AGAIN', 't78', worktree)
  expect(r.stderr).toBe('')
  expect(r.code).toBe(0)
  expect(r.gh).not.toMatch(/^pr merge/m)
  expect(await stateOf(id)).toBe('completed')
})

it('refuses to merge in a repository with its own scripts/merge.sh, naming it, but finishes a PR that script already merged', async () => {
  const { id, worktree } = await workerOnItsOwnTicket('M-OWN', 't7o')
  await upstreamCommit('own merge script', 'scripts/merge.sh')
  try {
    const unreachable = await mergeAsTheWorker('M-OWN', 't7o', worktree, { GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: `url.${join(tmp, 'gone.git')}.insteadOf`, GIT_CONFIG_VALUE_0: join(tmp, 'origin.git') })
    expect(unreachable.code).toBe(1)
    expect(unreachable.stderr).toContain('git fetch origin main 失败')
    expect(unreachable.gh).not.toMatch(/^pr merge/m)
    expect(await lastNote(id)).toContain('merge: 拒合 — git fetch origin main 失败')
    const r = await mergeAsTheWorker('M-OWN', 't7o', worktree)
    expect(r.code).toBe(1)
    expect(r.stderr).toMatchInlineSnapshot(`
      "✗ 拒合 PR #5：这个仓库用 scripts/merge.sh 合并，nawaban merge 不跑它的闸
        跑 scripts/merge.sh 5，合完 nawaban event M-OWN link pr:<PR 链接>，再 nawaban close M-OWN --done
      "
    `)
    expect(r.gh).not.toMatch(/^pr merge/m)
    expect(await lastNote(id)).toContain('merge: 拒合 — 这个仓库用 scripts/merge.sh 合并')
    expect(r.hc).toMatch(/^send to1 M-OWN PR #5 merge: 拒合 — 这个仓库用 scripts\/merge.sh 合并/m)
    expect(await stateOf(id)).not.toBe('completed')
    await writeFile(join(tmp, 'pr-M-OWN.json'), JSON.stringify({ ...greenCodePr('M-OWN'), state: 'MERGED', mergeCommit: { oid: 'f00' } }))
    expect((await mergeAsTheWorker('M-OWN', 't7o', worktree)).code).toBe(0)
    expect(await stateOf(id)).toBe('completed')
  } finally {
    const other = join(tmp, 'other-without-merge-script')
    await exec('git', ['clone', '-q', join(tmp, 'origin.git'), other])
    await git(other, 'rm', '-q', 'scripts/merge.sh')
    await git(other, 'commit', '-q', '-m', 'drop')
    await git(other, 'push', '-q', 'origin', 'HEAD:main')
    await git(repo, 'fetch', '-q', 'origin', 'main')
  }
})

it('merges a PR on its own branch by the one ticket of this project its body closes', async () => {
  await newTask('M-ELSEWHERE', 'another-project')
  const { id, worktree } = await workerOnItsOwnTicket('M-BODY', 't81', { ...greenCodePr('M-BODY'), title: 'fix merge', headRefName: 'feature/y', body: 'Closes M-BODY, M-ELSEWHERE' })
  const dir = join(tmp, 'board-m-body')
  await mkdir(dir)
  await writeFile(join(dir, 'repos.json'), JSON.stringify({ 'm-body': repo }))
  const r = await mergeAsTheWorker('M-BODY', 't81', worktree, { NAWABAN_BOARD_DIR: dir })
  expect(r.stderr).toBe('')
  expect(r.code).toBe(0)
  expect(r.gh).toMatch(/^pr merge 5 --squash/m)
  expect(await stateOf(id)).toBe('completed')
})

it('refuses a branch that names no ticket when the title and body name none either', async () => {
  const { worktree } = await workerOnItsOwnTicket('M-LOST', 't80', { ...greenCodePr('M-LOST'), title: 'fix merge', headRefName: 'feature/x', body: 'no ticket here' })
  const r = await mergeAsTheWorker('M-LOST', 't80', worktree)
  expect(r.code).toBe(1)
  expect(r.gh).not.toMatch(/^pr merge/m)
  expect(r.hc).toMatch(/^send to1 .*拒合 — 分支 feature\/x 找不到票/m)
})

const claimReadyIn = (cwd: string, argv: string[], env: Record<string, string> = {}) =>
  exec('node', [CLI, 'claim', '--ready', ...argv], { cwd, env: { ...process.env, BOARD_URL: url, BOARD_TOKEN: SECRET, XDG_CONFIG_HOME: tmp, CLAUDE_CODE_SESSION_ID: 'bbbb2222-0000', HC_TERMINAL_ID: 't7h', ...env } }).then(
    (ok) => ({ code: 0, ...ok }),
    (error) => ({ code: error.code as number, stdout: error.stdout as string, stderr: error.stderr as string }),
  )

it('claims the ticket given with --to with claim --ready, never one in the pool, and prints the brief to carry on in this worktree', async () => {
  const pooled = await ticketTheCliOwns('C-OLDER', 'claim-pool')
  const id = await ticketTheCliOwns('C-POOL', 'claim-pool', 'cc-bbbb2222')
  const r = await claimReadyIn(repo, ['--project', 'claim-pool'])
  expect(r.stderr).toBe('')
  expect(r.code).toBe(0)
  expect(r.stdout).toMatch(/^✓ 领到 C-POOL\s+claimed\s+C-POOL/)
  expect(r.stdout).toContain(`接着用 ${repo}，先 git fetch origin main && git switch -c wt/c-pool origin/main`)
  expect(r.stdout).toContain('先跑 nawaban event C-POOL impact')
  expect(r.stdout).toContain('nawaban merge <PR 号>')
  expect(r.stdout).not.toContain('cli.ts')
  expect(await holderOf(id)).toMatch(/\+cc-bbbb2222$/)
  expect((await team.thread(id)).message.labels.terminal).toBe('t7h')
  const closed = await exec('node', [CLI, 'close', 'C-POOL', '--done'], { cwd: repo, env: { ...process.env, BOARD_URL: url, BOARD_TOKEN: SECRET, XDG_CONFIG_HOME: tmp, NAWABAN_BOARD_DIR: join(tmp, 'board'), CLAUDE_CODE_SESSION_ID: 'bbbb2222-0000', HC_TERMINAL_ID: '' } })
  expect(closed.stdout).toBe('✓ 关了 C-POOL（做完）\n')
  expect(await stateOf(id)).toBe('completed')
  expect((await claimReadyIn(repo, ['--project', 'claim-pool'])).code).toBe(1)
  expect(await holderOf(pooled)).toBeNull()
})

it('claims the highest tier first with claim --ready, a P2 that blocks a P0 counting as P0', async () => {
  const make = (key: string, ...more: string[]) => boardCliAsSession(ORCH_SESSION, repo, 'create', key, '--title', key, '--project', 'claim-tier', ...more)
  await make('T-OLD', '--priority', 'P2')
  await make('T-BUG', '--priority', 'P1', '--kr', '线上可见 bug')
  await make('T-GATE', '--priority', 'P2')
  await make('T-TOP', '--priority', 'P0', '--blocked-by', 'T-GATE')
  for (const key of ['T-OLD', 'T-BUG', 'T-GATE']) await boardCliAsSession(ORCH_SESSION, repo, 'board', 'tasks', 'assign', (await team.tasks.list({ state: 'open', label: { key } })).tasks[0]!.message.id, 'cc-bbbb2222')
  const claimedInTurn = []
  for (let i = 0; i < 3; i++) claimedInTurn.push(/领到 (\S+)/.exec((await claimReadyIn(repo, ['--project', 'claim-tier'])).stdout)?.[1])
  expect(claimedInTurn).toEqual(['T-GATE', 'T-BUG', 'T-OLD'])
})

it('prints the claimed ticket and its brief as one object for claim --ready --json', async () => {
  await ticketTheCliOwns('C-JSON', 'claim-json', 'cc-bbbb2222')
  const r = await claimReadyIn(repo, ['--project', 'claim-json', '--json'])
  expect([r.code, r.stderr]).toEqual([0, ''])
  const { task, brief } = JSON.parse(r.stdout)
  expect([task.labels.key, brief]).toEqual(['C-JSON', expect.stringContaining('先跑 nawaban event C-JSON impact')])
})

it('takes the project of this checkout from repos.json when claim --ready names none', async () => {
  const dir = join(tmp, 'claim-board')
  await mkdir(dir, { recursive: true })
  await writeFile(join(dir, 'repos.json'), JSON.stringify({ 'claim-home': repo }))
  const id = await ticketTheCliOwns('C-HOME', 'claim-home', 'cc-bbbb2222')
  const r = await claimReadyIn(repo, [], { NAWABAN_BOARD_DIR: dir })
  expect(r.stderr).toBe('')
  expect(r.code).toBe(0)
  expect(await holderOf(id)).toMatch(/\+cc-bbbb2222$/)
})

it('exits 1 with the next step on stderr when claim --ready finds nothing given to it', async () => {
  const r = await claimReadyIn(repo, ['--project', 'claim-none'])
  expect(r.code).toBe(1)
  expect(r.stdout).toBe('')
  expect(r.stderr).toBe('✗ claim-none 里没有指派给 cc-bbbb2222 的票\n  收工：编排者会派给新 worker\n')
})

it('reports a board claim --ready can not reach as an error, never as nothing ready', async () => {
  const r = await claimReadyIn(repo, ['--project', 'claim-none'], { BOARD_URL: 'http://127.0.0.1:9/api/board' })
  expect(r.code).toBe(1)
  expect(r.stderr).toContain('在 claim-none 领指派给自己的票失败')
  expect(r.stderr).not.toContain('里没有指派给')
})

it.each([{ argv: ['C-POOL'] }, { argv: ['--o', '无'] }, { argv: ['--release'] }, { argv: ['--wait', '1s'] }])('refuses claim --ready with $argv', async ({ argv }) => {
  expect((await claimReadyIn(repo, argv)).code).toBe(2)
})


async function workerWithChecksOnItsHead(key: string, terminal: string, checks: string[]) {
  const w = await workerOnItsOwnTicket(key, terminal)
  const head = (await git(w.worktree, 'rev-parse', 'HEAD')).stdout.trim()
  await writeFile(join(tmp, `pr-${key}.json`), JSON.stringify({ ...greenCodePr(key), headRefOid: head, comments: [{ body: `Codex review：无挡合并（${head.slice(0, 7)}）` }] }))
  await note(w.id, `验收检查：${JSON.stringify(checks)}`)
  return { ...w, head }
}

it('runs the ticket\'s checks with the board\'s tasks run, then merges, the run completing the ticket', async () => {
  const { id, worktree, head } = await workerWithChecksOnItsHead('M-CHK', 't7c', ['echo first passes', 'test "$BOARD_TASK" != ""'])
  const r = await mergeAsTheWorker('M-CHK', 't7c', worktree)
  expect([r.code, r.stderr]).toEqual([0, ''])
  expect(r.gh).toContain(`pr merge 5 --squash --match-head-commit ${head}`)
  expect(await stateOf(id)).toBe('completed')
  expect((await team.thread(id)).message.task?.result).toBe('验收检查全过，已合 PR #5')
  expect(r.stdout).toContain('M-CHK 已关')
})

it('refuses on a failing check: no merge, the ticket failed with the output tail on it, and a rerun after the fix reopens it and merges', async () => {
  const fixed = join(tmp, 'm-chk-red-fixed')
  const { id, worktree } = await workerWithChecksOnItsHead('M-CHKRED', 't7d', ['echo fine', `echo boom-\$BOARD_TASK; test -f ${fixed} || exit 7`, 'echo never'])
  const red = await mergeAsTheWorker('M-CHKRED', 't7d', worktree)
  expect(red.code).toBe(1)
  expect(red.gh).not.toMatch(/^pr merge/m)
  expect(await stateOf(id)).toBe('failed')
  expect((await team.thread(id)).message.task?.reason).toBe('exited 7')
  const tail = await lastNote(id)
  expect(tail).toContain('merge: 拒合 — 验收检查没过，票记 failed（exited 7）')
  expect(tail).toContain(`boom-${id}`)
  expect(tail).not.toContain('never')
  await writeFile(fixed, '')
  const green = await mergeAsTheWorker('M-CHKRED', 't7d', worktree)
  expect([green.code, green.stderr]).toEqual([0, ''])
  expect(green.gh).toMatch(/^pr merge 5/m)
  expect(await stateOf(id)).toBe('completed')
})

it('runs the checks from the repository root even when merge runs in a subdirectory', async () => {
  const { id, worktree } = await workerWithChecksOnItsHead('M-CHKROOT', 't7j', ['test "$(pwd -P)" = "$(git rev-parse --show-toplevel)"'])
  await mkdir(join(worktree, 'sub'))
  const r = await mergeAsTheWorker('M-CHKROOT', 't7j', join(worktree, 'sub'))
  expect([r.code, r.stderr]).toEqual([0, ''])
  expect(await stateOf(id)).toBe('completed')
})

async function githubFailingTheMerge(key: string, errors: string[]) {
  const fails = join(tmp, `merge-fails-${key}`)
  const sleeps = join(tmp, `sleeps-${key}`)
  await mkdir(sleeps)
  await writeFile(join(sleeps, 'sleep'), `#!/bin/sh\nprintf '%s\\n' "$1" >> "${sleeps}/log"\n`)
  await chmod(join(sleeps, 'sleep'), 0o755)
  await writeFile(fails, errors.map((e) => `${e}\n`).join(''))
  return { env: { GH_MERGE_FAILS: fails, PATH: `${sleeps}:${tmp}:${process.env.PATH}` }, pauses: async () => (await readFile(join(sleeps, 'log'), 'utf8').catch(() => '')).split('\n').filter(Boolean) }
}

it('retries a GitHub hiccup on the merge with backoff, then merges and completes the ticket', async () => {
  const { id, worktree } = await workerWithChecksOnItsHead('M-HICCUP', 't7g', ['true'])
  const github = await githubFailingTheMerge('M-HICCUP', ['GraphQL: Something went wrong while executing your query. (mergePullRequest)'])
  const r = await mergeAsTheWorker('M-HICCUP', 't7g', worktree, github.env)
  expect([r.code, r.stderr]).toEqual([0, ''])
  expect(r.gh.match(/^pr merge/gm)).toHaveLength(2)
  expect(await github.pauses()).toEqual(['2'])
  expect(await stateOf(id)).toBe('completed')
})

it('reports a merge GitHub keeps failing as a merge failure, not failed checks: the ticket stays claimed and a rerun merges', async () => {
  const { id, worktree } = await workerWithChecksOnItsHead('M-GHDOWN', 't7h', ['echo checks-ran'])
  const github = await githubFailingTheMerge('M-GHDOWN', Array(4).fill('HTTP 502: Bad Gateway (https://api.github.com/graphql)'))
  const down = await mergeAsTheWorker('M-GHDOWN', 't7h', worktree, github.env)
  expect(down.code).toBe(1)
  expect(down.gh.match(/^pr merge/gm)).toHaveLength(4)
  expect(await github.pauses()).toEqual(['2', '4', '8'])
  expect(down.stderr).toContain('合并失败（GitHub）')
  expect(down.stderr).not.toContain('验收检查没过')
  expect(await stateOf(id)).toBe('claimed')
  expect(await holderOf(id)).toMatch(/\+cc-aaaa1111$/)
  const tail = await lastNote(id)
  expect(tail).toContain('merge: 拒合 — 合并失败（GitHub）')
  expect(tail).toContain('HTTP 502: Bad Gateway')
  const up = await mergeAsTheWorker('M-GHDOWN', 't7h', worktree, github.env)
  expect([up.code, up.stderr]).toEqual([0, ''])
  expect(await stateOf(id)).toBe('completed')
})

it('keeps a failing check that prints the merge-failed words as failed checks', async () => {
  const { id, worktree } = await workerWithChecksOnItsHead('M-FORGE', 't7k', ['echo "nawaban: gh pr merge 没成" >&2; exit 7'])
  const r = await mergeAsTheWorker('M-FORGE', 't7k', worktree)
  expect(r.code).toBe(1)
  expect(r.gh).not.toMatch(/^pr merge/m)
  expect(r.stderr).toContain('验收检查没过')
  expect(await stateOf(id)).toBe('failed')
})

it('does not retry a merge GitHub refuses for good', async () => {
  const { id, worktree } = await workerWithChecksOnItsHead('M-UNMERGEABLE', 't7i', ['true'])
  const github = await githubFailingTheMerge('M-UNMERGEABLE', ['Pull request #5 is not mergeable: the merge commit cannot be cleanly created.'])
  const r = await mergeAsTheWorker('M-UNMERGEABLE', 't7i', worktree, github.env)
  expect(r.code).toBe(1)
  expect(r.gh.match(/^pr merge/gm)).toHaveLength(1)
  expect(await github.pauses()).toEqual([])
  expect(r.stderr).toContain('合并失败（GitHub）')
  expect(await stateOf(id)).toBe('claimed')
})

it('refuses to run the checks off the PR head, before the ticket is let go', async () => {
  const { id, worktree } = await workerWithChecksOnItsHead('M-CHKDIRTY', 't7e', ['true'])
  await writeFile(join(worktree, 'stray'), '')
  const r = await mergeAsTheWorker('M-CHKDIRTY', 't7e', worktree)
  expect(r.code).toBe(1)
  expect(r.stderr).toContain('工作区有没提交的改动')
  expect(r.gh).not.toMatch(/^pr merge/m)
  expect(await stateOf(id)).toBe('claimed')
})


it('reads a check that sets -e as failing, never reaching the merge', async () => {
  const { id, worktree } = await workerWithChecksOnItsHead('M-CHKSETE', 't7f', ['set -e; false; echo PASS'])
  const r = await mergeAsTheWorker('M-CHKSETE', 't7f', worktree)
  expect(r.code).toBe(1)
  expect(r.gh).not.toMatch(/^pr merge/m)
  expect(await stateOf(id)).toBe('failed')
  expect((await lastNote(id)).split('\n')).not.toContain('PASS')
})

it('refuses before the merge a ticket whose registered KRs have no result, naming them, and merges and closes it with merge --kr', async () => {
  const okrRepo = join(tmp, 'okr-repo-nochk')
  await mkdir(join(okrRepo, 'docs/agents'), { recursive: true })
  await writeFile(join(okrRepo, 'docs/agents/okr.toml'), '[[objective]]\nname = "O"\n[[objective.kr]]\nname = "K"\ntarget = ">= 95"\nmeasure = "cat k.txt"\n')
  const reposFile = join(tmp, 'board', 'repos.json')
  const repos = existsSync(reposFile) ? JSON.parse(await readFile(reposFile, 'utf8')) : {}
  await writeFile(reposFile, JSON.stringify({ ...repos, 'm-krfirst': okrRepo }))
  const { id, worktree } = await workerOnItsOwnTicket('M-KRFIRST', 't7k')
  await exec('node', [CLI, 'event', 'M-KRFIRST', 'impact', '--o', 'O', '--kr', 'K=toward'], { cwd: worktree, env: { ...process.env, BOARD_URL: url, BOARD_TOKEN: SECRET, XDG_CONFIG_HOME: tmp, NAWABAN_BOARD_DIR: join(tmp, 'board'), CLAUDE_CODE_SESSION_ID: 'aaaa1111-0000' } })
  const unreported = await mergeAsTheWorker('M-KRFIRST', 't7k', worktree)
  expect(unreported.code).toBe(1)
  expect(unreported.stderr).toContain('没补结果(K)')
  expect(unreported.stderr).toContain('nawaban merge 5 --kr "K=<后值> 实测|预计"')
  expect(unreported.gh).not.toMatch(/^pr merge/m)
  expect(await stateOf(id)).toBe('claimed')
  const reported = await mergeAsTheWorker('M-KRFIRST', 't7k', worktree, {}, ['--kr', 'K=96 实测'])
  expect([reported.code, reported.stderr]).toEqual([0, ''])
  expect(reported.gh).toMatch(/^pr merge 5/m)
  expect(await stateOf(id)).toBe('completed')
})

it('refuses to let the checks close a ticket whose registered KRs have no result, and takes them on merge --kr', async () => {
  const okrRepo = join(tmp, 'okr-repo')
  await mkdir(join(okrRepo, 'docs/agents'), { recursive: true })
  await writeFile(join(okrRepo, 'docs/agents/okr.toml'), '[[objective]]\nname = "O"\n[[objective.kr]]\nname = "K"\ntarget = ">= 95"\nmeasure = "cat k.txt"\n')
  const reposFile = join(tmp, 'board', 'repos.json')
  const repos = existsSync(reposFile) ? JSON.parse(await readFile(reposFile, 'utf8')) : {}
  await writeFile(reposFile, JSON.stringify({ ...repos, 'm-chkkr': okrRepo }))
  const { id, worktree } = await workerWithChecksOnItsHead('M-CHKKR', 't7g', ['true'])
  await exec('node', [CLI, 'event', 'M-CHKKR', 'impact', '--o', 'O', '--kr', 'K=toward'], { cwd: worktree, env: { ...process.env, BOARD_URL: url, BOARD_TOKEN: SECRET, XDG_CONFIG_HOME: tmp, NAWABAN_BOARD_DIR: join(tmp, 'board'), CLAUDE_CODE_SESSION_ID: 'aaaa1111-0000' } })
  const unreported = await mergeAsTheWorker('M-CHKKR', 't7g', worktree)
  expect(unreported.code).toBe(1)
  expect(unreported.stderr).toContain('没补结果(K)')
  expect(unreported.stderr).toContain('nawaban merge 5 --kr')
  expect(unreported.gh).not.toMatch(/^pr merge/m)
  expect(await stateOf(id)).toBe('claimed')
  const reported = await mergeAsTheWorker('M-CHKKR', 't7g', worktree, {}, ['--kr', 'K=96 实测'])
  expect([reported.code, reported.stderr]).toEqual([0, ''])
  expect(await stateOf(id)).toBe('completed')
})

const OPENED_AFTER_THE_GATE = '2027-01-01T00:00:00Z'
const OPENED_BEFORE_THE_GATE = '2026-11-01T00:00:00Z'
const VERIFIER_SESSION = 'feed1111-0000'

async function greenPrChanging(key: string, terminal: string, paths: string[], channel = 'nawaban', createdAt = OPENED_AFTER_THE_GATE) {
  const { id, worktree } = await workerOnItsOwnTicket(key, terminal, greenCodePr(key), 'dispatched', channel)
  const pushed = async () => {
    for (const path of paths) {
      await mkdir(join(worktree, path, '..'), { recursive: true })
      await writeFile(join(worktree, path), `${Math.random()}`)
    }
    await git(worktree, 'add', '-A')
    await git(worktree, 'commit', '-q', '-m', 'change')
    const head = (await git(worktree, 'rev-parse', 'HEAD')).stdout.trim()
    await writeFile(join(tmp, `pr-${key}.json`), JSON.stringify({ ...greenCodePr(key), createdAt, headRefOid: head, comments: [{ body: `Codex review：无挡合并（${head.slice(0, 7)}）` }] }))
    return head
  }
  return { id, worktree, pushed, head: await pushed() }
}

const verdict = (line: string, head: string) => `真跑：${line} ${head.slice(0, 7)}\n改前：点了没反应\n改后：点了打开`
const says = (session: string, worktree: string, key: string, text: string) => boardCliAsSession(session, worktree, 'event', key, 'note', text)

it('refuses a change users can see until an agent that did not write it has run it at this head, naming the path and the fix', async () => {
  const { id, worktree } = await greenPrChanging('V-NONE', 't91', ['web/src/app.tsx', 'README.md'])
  const r = await mergeAsTheWorker('V-NONE', 't91', worktree)
  expect(r.code).toBe(1)
  expect(r.gh).not.toMatch(/^pr merge/m)
  expect(await lastNote(id)).toContain('merge: 拒合 — 改了用户能看到的 web/src/app.tsx')
  expect(await stateOf(id)).not.toBe('completed')
})

it.each(['PASS', 'PASS+NOTES'])('merges a change users can see once another session ran it at this head: %s', async (line) => {
  const key = `V-${line.replace('+', '-')}`
  const { id, worktree, head } = await greenPrChanging(key, 't92', ['web/src/app.tsx'])
  await says(VERIFIER_SESSION, worktree, key, verdict(line, head))
  const r = await mergeAsTheWorker(key, 't92', worktree)
  expect(r.stderr).toBe('')
  expect(r.code).toBe(0)
  expect(await stateOf(id)).toBe('completed')
})

it('takes no verdict from the worker holding the ticket, nor from a session that held it before', async () => {
  const { worktree, head } = await greenPrChanging('V-SELF', 't93', ['web/src/app.tsx'])
  await says('aaaa1111-0000', worktree, 'V-SELF', verdict('PASS', head))
  await boardCliAsSession('aaaa1111-0000', worktree, 'claim', 'V-SELF', '--release')
  await boardCliAsSession('beef1111-0000', worktree, 'claim', 'V-SELF')
  await boardCliAsSession('beef1111-0000', worktree, 'claim', 'V-SELF', '--release')
  await boardCliAsSession('aaaa1111-0000', worktree, 'claim', 'V-SELF')
  await says('beef1111-0000', worktree, 'V-SELF', verdict('PASS', head))
  const r = await mergeAsTheWorker('V-SELF', 't93', worktree)
  expect(r.code).toBe(1)
  expect(r.gh).not.toMatch(/^pr merge/m)
})

it('takes no verdict from a worker a dispatch on the ticket recorded, even one that never claimed it', async () => {
  const { id, worktree, head } = await greenPrChanging('V-DISP', 't94', ['web/src/app.tsx'])
  await writeFile(join(tmp, 'workers', 't95.json'), JSON.stringify({ state: 'exited', labels: { 'revive.agent': 'claude', 'revive.session': 'cafe1111-0000' } }))
  await dispatchedTo(id, 't95')
  await dispatchedTo(id, 't94')
  await says('cafe1111-0000', worktree, 'V-DISP', verdict('PASS', head))
  expect((await mergeAsTheWorker('V-DISP', 't94', worktree)).code).toBe(1)
})

it('takes no verdict from outside an agent session, nor a PASS without before and after', async () => {
  const { id, worktree, head } = await greenPrChanging('V-THIN', 't96', ['web/src/app.tsx'])
  await team.as('victor').reply(id, verdict('PASS', head))
  await says(VERIFIER_SESSION, worktree, 'V-THIN', `真跑：PASS ${head}\n改后：点了打开`)
  await expect(boardCliAsSession('aaaa1111-0000', worktree, 'event', 'V-THIN', 'note', verdict('PASS', head), '--as', 'cc-feed1111')).rejects.toThrow('不收 --as')
  expect((await mergeAsTheWorker('V-THIN', 't96', worktree)).code).toBe(1)
})

it('drops the verdict when the head moves, and takes a new one', async () => {
  const { worktree, head, pushed } = await greenPrChanging('V-MOVED', 't97', ['web/src/app.tsx'])
  await says(VERIFIER_SESSION, worktree, 'V-MOVED', verdict('PASS', head))
  const next = await pushed()
  expect((await mergeAsTheWorker('V-MOVED', 't97', worktree)).code).toBe(1)
  await says(VERIFIER_SESSION, worktree, 'V-MOVED', verdict('PASS', next))
  expect((await mergeAsTheWorker('V-MOVED', 't97', worktree)).code).toBe(0)
})

it('refuses on a FAIL at this head another verifier passed, until the one that failed it passes it', async () => {
  const { id, worktree, head } = await greenPrChanging('V-FAIL', 't98', ['web/src/app.tsx'])
  await says(VERIFIER_SESSION, worktree, 'V-FAIL', `真跑：FAIL ${head}`)
  await says('dada1111-0000', worktree, 'V-FAIL', verdict('PASS', head))
  expect((await mergeAsTheWorker('V-FAIL', 't98', worktree)).code).toBe(1)
  expect(await lastNote(id)).toContain('真跑 FAIL')
  await says(VERIFIER_SESSION, worktree, 'V-FAIL', verdict('PASS', head))
  expect((await mergeAsTheWorker('V-FAIL', 't98', worktree)).code).toBe(0)
})

it('needs a run for a path moved out of what users see', async () => {
  const moved = await greenPrChanging('V-RENAME', 't99a', ['web/src/app.tsx'])
  await git(moved.worktree, 'push', '-q', 'origin', 'HEAD:main')
  await git(moved.worktree, 'fetch', '-q', 'origin', 'main')
  await git(moved.worktree, 'rm', '-q', 'web/src/app.tsx')
  await mkdir(join(moved.worktree, 'tests'), { recursive: true })
  await writeFile(join(moved.worktree, 'tests/app.tsx'), 'x')
  await git(moved.worktree, 'add', '-A')
  await git(moved.worktree, 'commit', '-q', '-m', 'move')
  const head = (await git(moved.worktree, 'rev-parse', 'HEAD')).stdout.trim()
  await writeFile(join(tmp, 'pr-V-RENAME.json'), JSON.stringify({ ...greenCodePr('V-RENAME'), createdAt: OPENED_AFTER_THE_GATE, headRefOid: head, comments: [{ body: `Codex review：无挡合并（${head.slice(0, 7)}）` }] }))
  expect((await mergeAsTheWorker('V-RENAME', 't99a', moved.worktree)).code).toBe(1)
})

it('needs a run when the diff can not be read', async () => {
  const { id, worktree } = await workerOnItsOwnTicket('V-NODIFF', 't99c', { ...greenCodePr('V-NODIFF'), createdAt: OPENED_AFTER_THE_GATE }, 'dispatched', 'nawaban')
  const r = await mergeAsTheWorker('V-NODIFF', 't99c', worktree)
  expect(r.code).toBe(1)
  expect(await lastNote(id)).toContain('核不出改了哪些文件')
})

it.each(['web/src/app.tsx', 'herdr/mods/nawaban-board/logic.js', 'herdr/install-mod.sh', 'install.sh'])('needs a run for a change to %s', async (path) => {
  const key = `V-SEEN-${path.replace(/\W/g, '-').toUpperCase()}`
  const { id, worktree } = await greenPrChanging(key, `t${key}`, ['board/src/merge.ts', path])
  expect((await mergeAsTheWorker(key, `t${key}`, worktree)).code).toBe(1)
  expect(await lastNote(id)).toContain(`改了用户能看到的 ${path}`)
})

it.each([
  ['V-GONE', 'hc no longer knows', null],
  ['V-BLANK', 'hc knows but not its session', { state: 'finished', labels: {} }],
])('%s: takes no verdict while a terminal dispatched on the ticket is one %s, naming it', async (key, _what, terminal) => {
  const { id, worktree, head } = await greenPrChanging(key, `t${key}`, ['web/src/app.tsx'])
  await writeFile(join(tmp, 'workers', `${key}-old.json`), terminal ? JSON.stringify(terminal) : 'not found')
  await dispatchedTo(id, `${key}-old`)
  await dispatchedTo(id, `t${key}`)
  await says(VERIFIER_SESSION, worktree, key, verdict('PASS', head))
  const r = await mergeAsTheWorker(key, `t${key}`, worktree)
  expect(r.code).toBe(1)
  expect(r.gh).not.toMatch(/^pr merge/m)
  expect(await lastNote(id)).toContain(`派过的终端 ${key}-old 认不出是哪个会话`)
})

const CODEX = 'chatgpt-codex-connector'
const COMMIT_CODEX_REVIEWED = 'c'.repeat(40)
const codexState = (has_unresolved_findings: boolean) => ({
  author: { login: CODEX },
  body: `<!-- codex-pull-request-review-summary -->\n<!-- codex-review-state:v1 ${JSON.stringify({ code_review: { commit_sha: COMMIT_CODEX_REVIEWED, has_unresolved_findings, status: 'completed' }, security_review: { commit_sha: null, has_unresolved_findings: null, status: null } })} -->`,
})
const finding = (id: number, original_commit_id = COMMIT_CODEX_REVIEWED) => ({ id, in_reply_to_id: null, original_commit_id, login: `${CODEX}[bot]`, body: 'P2' })
const replyTo = (in_reply_to_id: number, body: string, login = 'victorGPT') => ({ id: 100 + in_reply_to_id, in_reply_to_id, original_commit_id: COMMIT_CODEX_REVIEWED, login, body })

async function mergeWithCodexFindings(key: string, unresolved: boolean, findings: object[] | null) {
  const pr = greenCodePr(key)
  const { id, worktree } = await workerOnItsOwnTicket(key, `t${key}`, { ...pr, comments: [...(pr.comments as object[]), codexState(unresolved)] })
  const listed = join(tmp, `findings-${key}`)
  if (findings) await writeFile(listed, findings.map((f) => JSON.stringify(f)).join('\n'))
  return { id, r: await mergeAsTheWorker(key, `t${key}`, worktree, findings ? { GH_FINDINGS: listed } : {}) }
}

it.each([
  ['F-NONE', 'no reply', [finding(7)]],
  ['F-ONE', 'a reason for only one of two', [finding(7), finding(8), replyTo(8, '不挡：只影响测试')]],
  ['F-THIN', 'a reply that gives no reason', [finding(7), replyTo(7, '看到了\n不挡：')]],
  ['F-BOT', 'a reason the bot wrote', [finding(7), replyTo(7, '不挡：x', `${CODEX}[bot]`)]],
])('%s: refuses a PR with unresolved cloud Codex findings and %s, however the review comment reads', async (key, _what, findings) => {
  const { id, r } = await mergeWithCodexFindings(key, true, findings)
  expect(r.code).toBe(1)
  expect(r.gh).not.toMatch(/^pr merge/m)
  expect(r.stderr).toContain('pulls/5/comments/7/replies')
  expect(await lastNote(id)).toContain('merge: 拒合 — 云端 Codex 有没解决的发现')
})

it('refuses when Codex says findings are unresolved and none can be found at the commit it reviewed', async () => {
  const { r } = await mergeWithCodexFindings('F-LOST', true, [finding(7, '0'.repeat(40)), replyTo(7, '不挡：旧的')])
  expect(r.code).toBe(1)
  expect(r.stderr).toContain('@codex review')
  expect(r.gh).not.toMatch(/^pr merge/m)
})

it('waits when the findings Codex says are unresolved can not be listed', async () => {
  const { r } = await mergeWithCodexFindings('F-DOWN', true, null)
  expect(r.code).toBe(3)
  expect(r.gh).not.toMatch(/^pr merge/m)
})

it.each([
  ['F-WHY', 'every unresolved finding has a reason', true, [finding(7), replyTo(7, '不挡：只影响测试'), finding(8), replyTo(8, '看过。\n不挡：已修，见 abc1234'), finding(9, '0'.repeat(40))]],
  ['F-CLEAN', 'Codex says none is unresolved', false, null],
] as const)('%s: merges when %s', async (key, _what, unresolved, findings) => {
  const { r } = await mergeWithCodexFindings(key, unresolved, findings && [...findings])
  expect(r.stderr).toBe('')
  expect(r.code).toBe(0)
})

it.each([
  ['V-INFRA', 'what no user sees', ['board/src/merge.ts', 'hooks/a.sh', 'skills/x/a.py', 'something.new'], 'nawaban', OPENED_AFTER_THE_GATE],
  ['V-DOCS', 'docs and tests and CI only', ['docs/a.md', 'web/README.md', 'skills/x/SKILL.md', 'board/test/a.test.ts', 'tests/test_a.py', 'herdr/mods/a/b.test.js', '.github/workflows-notes/a.txt'], 'nawaban', OPENED_AFTER_THE_GATE],
  ['V-INFLIGHT', 'a PR opened before the gate', ['web/src/app.tsx'], 'nawaban', OPENED_BEFORE_THE_GATE],
  ['V-OTHER', 'a ticket of another project', ['web/src/app.tsx'], 'huafa', OPENED_AFTER_THE_GATE],
])('%s: merges with no run %s', async (key, _what, paths, channel, createdAt) => {
  const { worktree } = await greenPrChanging(key, `t${key.toLowerCase()}`, paths, channel, createdAt)
  const r = await mergeAsTheWorker(key, `t${key.toLowerCase()}`, worktree)
  expect(r.stderr).toBe('')
  expect(r.code).toBe(0)
})
