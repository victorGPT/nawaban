import { execFile } from 'node:child_process'
import { chmod, mkdir, mkdtemp, readdir, readFile, realpath, writeFile } from 'node:fs/promises'
import { DatabaseSync } from 'node:sqlite'
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import type { AddressInfo } from 'node:net'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { board } from '@vercel/board'
import { local } from '@vercel/board/backend-local'
import { registerSchemas } from '../src/schemas.ts'
import { listen, verifier } from '../src/server.ts'

const exec = promisify(execFile)
const CLI = join(import.meta.dirname, '../src/cli.ts')
const SECRET = 'test-secret'
const WORKER_SESSION = 'aaaa1111-0000'
const VERIFIER_SESSION = 'feed1111-0000'
const OPENED_AFTER_THE_RUN_GATE = '2027-01-01T00:00:00Z'
const CODEX = 'chatgpt-codex-connector'
const COMMIT_CODEX_REVIEWED = 'c'.repeat(40)
let team: ReturnType<typeof board>
let server: Awaited<ReturnType<typeof listen>>
let url = ''
let tmp = ''
let repo = ''

const HC_STAND_IN_KNOWING_NO_TERMINAL = `#!/bin/sh
case "$1" in
  get) echo '{"labels":{}}' ;;
  ls) echo '{"terminals":[]}' ;;
esac
`

const GH_STAND_IN_ANSWERING_FROM_FILES_AND_KILLING_ITS_CALLER_ON_MERGE_WHEN_TOLD = `#!/bin/sh
printf '%s\\n' "$*" >> "$GH_LOG"
case "$1 $2" in
  "auth token") echo tok ;;
  "pr view") cat "$GH_PR" ;;
  "run list") echo '[]' ;;
  "api --paginate") cat "$GH_FINDINGS" ;;
  "pr merge") if [ -n "$GH_MERGED_PR" ]; then cp "$GH_MERGED_PR" "$GH_PR"; fi
              if [ -n "$GH_MERGE_KILLS_CALLER" ]; then kill -9 "$PPID"; fi ;;
esac
`

const git = (cwd: string, ...args: string[]) => exec('git', ['-C', cwd, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args])

async function upstreamWrites(message: string, files: Record<string, string>) {
  const other = join(tmp, `other-${Math.random()}`)
  await exec('git', ['clone', '-q', join(tmp, 'origin.git'), other])
  for (const [path, text] of Object.entries(files)) {
    await mkdir(join(other, path, '..'), { recursive: true })
    await writeFile(join(other, path), text)
  }
  await git(other, 'add', '-A')
  await git(other, 'commit', '-q', '--allow-empty', '-m', message)
  await git(other, 'push', '-q', 'origin', 'HEAD:main')
}

async function upstreamDrops(path: string) {
  const other = join(tmp, `other-${Math.random()}`)
  await exec('git', ['clone', '-q', join(tmp, 'origin.git'), other])
  await git(other, 'rm', '-q', path)
  await git(other, 'commit', '-q', '-m', `drop ${path}`)
  await git(other, 'push', '-q', 'origin', 'HEAD:main')
}

beforeAll(async () => {
  server = await listen((request) => team.fetch(request), 0)
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/board`
  team = board({ backend: local({ memory: true }), authenticate: verifier(SECRET, 'victor'), url })
  await registerSchemas(team)
  tmp = await realpath(await mkdtemp(join(tmpdir(), 'nawaban-native-merge-')))
  for (const [name, script] of [['hc', HC_STAND_IN_KNOWING_NO_TERMINAL], ['gh', GH_STAND_IN_ANSWERING_FROM_FILES_AND_KILLING_ITS_CALLER_ON_MERGE_WHEN_TOLD]] as const) {
    await writeFile(join(tmp, name), script)
    await chmod(join(tmp, name), 0o755)
  }
  await mkdir(join(tmp, 'board'))
  await exec('git', ['init', '-q', '--bare', '-b', 'main', join(tmp, 'origin.git')])
  repo = join(tmp, 'repo')
  await exec('git', ['clone', '-q', join(tmp, 'origin.git'), repo])
  await mkdir(join(repo, 'docs/agents'), { recursive: true })
  await writeFile(join(repo, 'docs/agents/issue-tracker.md'), 'github-account: victorGPT\n')
  await git(repo, 'add', '-A')
  await git(repo, 'commit', '-q', '-m', 'init')
  await git(repo, 'push', '-q', '-u', 'origin', 'HEAD:main')
})
afterAll(() => server.close())

type Pr = Record<string, unknown>
const reviewedAt = (head: string) => ({ body: `Codex review：无挡合并（${head.slice(0, 7)}）` })
const codexSays = (unresolved: boolean) => ({
  author: { login: CODEX },
  body: `<!-- codex-review-state:v1 ${JSON.stringify({ code_review: { commit_sha: COMMIT_CODEX_REVIEWED, has_unresolved_findings: unresolved, status: 'completed' } })} -->`,
})
const finding = { id: 7, in_reply_to_id: null, original_commit_id: COMMIT_CODEX_REVIEWED, login: `${CODEX}[bot]`, body: 'P2' }
const answered = { id: 107, in_reply_to_id: 7, original_commit_id: COMMIT_CODEX_REVIEWED, login: 'victorGPT', body: '不挡：只影响测试' }

const vbAsSession = (session: string, cwd: string, ...argv: string[]) =>
  exec('node', [CLI, ...argv], { cwd, env: { ...process.env, BOARD_URL: url, BOARD_TOKEN: SECRET, XDG_CONFIG_HOME: tmp, CLAUDE_CODE_SESSION_ID: session, HC_TERMINAL_ID: '' } })

type Ticket = { key: string; id: string; worktree: string; head: string; prFile: string; pr: (over?: Pr) => Pr }

async function workerHoldingItsTicket(key: string, { channel = 'nawaban', paths = ['board/src/x.ts'] }: { channel?: string; paths?: string[] } = {}): Promise<Ticket> {
  const id = (await team.as(null).tasks.create(channel, { text: key, labels: { key } })).task.id
  const worktree = join(tmp, `repo-${key.toLowerCase()}`)
  await git(repo, 'fetch', '-q', 'origin', 'main')
  await git(repo, 'worktree', 'add', '-q', '-b', `wt/${key.toLowerCase()}`, worktree, 'origin/main')
  for (const path of paths) {
    await mkdir(join(worktree, path, '..'), { recursive: true })
    await writeFile(join(worktree, path), key)
  }
  await git(worktree, 'add', '-A')
  await git(worktree, 'commit', '-q', '-m', key)
  const head = (await git(worktree, 'rev-parse', 'HEAD')).stdout.trim()
  await vbAsSession(WORKER_SESSION, worktree, 'board', 'tasks', 'claim', id, '--as', `cc-${WORKER_SESSION.slice(0, 8)}`, '--lease', '1h')
  const pr = (over: Pr = {}): Pr => ({
    number: 5,
    state: 'OPEN',
    url: `https://github.com/o/r/pull/${key}`,
    title: key,
    body: '',
    createdAt: OPENED_AFTER_THE_RUN_GATE,
    headRefName: `wt/${key.toLowerCase()}`,
    headRefOid: head,
    files: paths.map((path) => ({ path })),
    statusCheckRollup: [{ __typename: 'CheckRun', name: 'test', status: 'COMPLETED', conclusion: 'SUCCESS' }],
    comments: [reviewedAt(head)],
    mergeCommit: null,
    ...over,
  })
  const prFile = join(tmp, `pr-${key}.json`)
  await writeFile(prFile, JSON.stringify(pr()))
  return { key, id, worktree, head, prFile, pr }
}

async function mergeNatively(t: Ticket, extra: Record<string, string> = {}, more: string[] = []) {
  const ghLog = join(tmp, `gh-${t.key}-${Math.random()}.log`)
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    PATH: `${tmp}:${process.env.PATH}`,
    BOARD_URL: url,
    BOARD_TOKEN: SECRET,
    XDG_CONFIG_HOME: tmp,
    NAWABAN_BOARD_DIR: join(tmp, 'board'),
    NAWABAN_PLUGIN_DIR: join(tmp, 'no-plugin'),
    CLAUDE_CODE_SESSION_ID: WORKER_SESSION,
    HC_TERMINAL_ID: '',
    GH_PR: t.prFile,
    GH_LOG: ghLog,
    ...extra,
  }
  delete env.NAWABAN_BOARD_PORT
  const r = await exec('node', [CLI, 'merge', '5', '--native', ...more], { cwd: t.worktree, env }).then(
    (ok) => ({ code: 0, ...ok }),
    (error) => ({ code: (error.code ?? error.signal) as number | string, stdout: error.stdout as string, stderr: error.stderr as string }),
  )
  return { ...r, gh: existsSync(ghLog) ? await readFile(ghLog, 'utf8') : '' }
}

const thread = (id: string) => team.thread(id, { limit: 500 })
const lastNote = async (id: string) => (await thread(id)).replies.at(-1)?.text ?? ''
const stateOf = async (id: string) => (await thread(id)).message.task?.state
const merged = (gh: string) => /^pr merge 5 --squash --match-head-commit [0-9a-f]{40}$/m.test(gh)

type Gate = { gate: string; refusedBecause: string; refuse: (t: Ticket) => Promise<Record<string, string> | void>; pass: (t: Ticket) => Promise<Record<string, string> | void>; paths?: string[] }

const writePr = (t: Ticket, over: Pr) => writeFile(t.prFile, JSON.stringify(t.pr(over)))
const findingsFile = async (t: Ticket, rows: object[]) => {
  const path = join(tmp, `findings-${t.key}`)
  await writeFile(path, rows.map((row) => JSON.stringify(row)).join('\n'))
  return { GH_FINDINGS: path }
}

const GATES: Gate[] = [
  {
    gate: 'ci',
    refusedBecause: 'merge: 拒合 — CI 没过：test',
    refuse: (t) => writePr(t, { statusCheckRollup: [{ __typename: 'CheckRun', name: 'test', status: 'COMPLETED', conclusion: 'FAILURE' }] }),
    pass: (t) => writePr(t, {}),
  },
  {
    gate: 'review',
    refusedBecause: 'merge: 拒合 — 没有对 head',
    refuse: (t) => writePr(t, { comments: [reviewedAt('0'.repeat(40))] }),
    pass: (t) => writePr(t, {}),
  },
  {
    gate: 'codex',
    refusedBecause: 'merge: 拒合 — 云端 Codex 有没解决的发现，1 条没写为什么不挡',
    refuse: async (t) => (await writePr(t, { comments: [reviewedAt(t.head), codexSays(true)] }), findingsFile(t, [finding])),
    pass: async (t) => (await writePr(t, { comments: [reviewedAt(t.head), codexSays(true)] }), findingsFile(t, [finding, answered])),
  },
  {
    gate: 'run',
    paths: ['install.sh'],
    refusedBecause: 'merge: 拒合 — 改了用户能看到的 install.sh，没有对 head',
    refuse: async () => undefined,
    pass: async (t) => void (await vbAsSession(VERIFIER_SESSION, t.worktree, 'board', 'reply', t.id, '--as', `cc-${VERIFIER_SESSION.slice(0, 8)}`, '--', `真跑：PASS ${t.head.slice(0, 7)}\n改前：没有 vb\n改后：有 vb`)),
  },
  {
    gate: 'own-merge-script',
    refusedBecause: 'merge: 拒合 — 这个仓库用 scripts/merge.sh 合并，nawaban merge 不跑它的闸',
    refuse: async () => upstreamWrites('own merge script', { 'scripts/merge.sh': 'exit 1\n' }),
    pass: async () => upstreamDrops('scripts/merge.sh'),
  },
]

it.each(GATES)('$gate: refuses with exit 1 and the reason on the ticket, then merges once it is met', async ({ gate, refusedBecause, refuse, pass, paths }) => {
  const t = await workerHoldingItsTicket(`G-${gate.toUpperCase()}`, { paths })
  const refused = await mergeNatively(t, (await refuse(t)) ?? {})
  expect(refused.code).toBe(1)
  expect(merged(refused.gh)).toBe(false)
  expect(await lastNote(t.id)).toContain(refusedBecause)
  expect(await stateOf(t.id)).toBe('claimed')
  const passed = await mergeNatively(t, (await pass(t)) ?? {})
  expect([passed.code, passed.stderr]).toEqual([0, ''])
  expect(merged(passed.gh)).toBe(true)
  expect(await lastNote(t.id)).toBe(`merge: 已合 PR #5，${t.key} 已关，主检出已 pull`)
  expect(await stateOf(t.id)).toBe('completed')
})

it('closes the ticket natively with the PR as its result and its link, the claim let go', async () => {
  const t = await workerHoldingItsTicket('N-GO')
  const r = await mergeNatively(t, {}, ['--kr', 'KR1=3 实测'])
  expect([r.code, r.stdout, r.stderr]).toEqual([0, '✓ 已合 PR #5，N-GO 已关，主检出已 pull\n', '（KR 影响不再登记，--o、--kr、--change 没记）\n'])
  const { message, replies } = await thread(t.id)
  expect(message.task?.state).toBe('completed')
  expect(message.task?.result).toBe('PR #5')
  expect(message.labels.terminal).toBeUndefined()
  expect(replies.some((x) => x.blocks.some((b) => b.schema === 'nawaban-link' && (b.data as { ref: string }).ref === 'https://github.com/o/r/pull/N-GO'))).toBe(true)
})

it('finishes the close on a rerun when it was killed after the merge and before the close, merging nothing again', async () => {
  const t = await workerHoldingItsTicket('N-KILLED')
  const mergedPr = join(tmp, 'pr-N-KILLED-merged.json')
  await writeFile(mergedPr, JSON.stringify(t.pr({ state: 'MERGED', mergeCommit: { oid: 'f00' } })))
  const killed = await mergeNatively(t, { GH_MERGED_PR: mergedPr, GH_MERGE_KILLS_CALLER: '1' })
  expect(killed.code).toBe('SIGKILL')
  expect(merged(killed.gh)).toBe(true)
  expect(await stateOf(t.id)).toBe('claimed')
  const rerun = await mergeNatively(t)
  expect([rerun.code, rerun.stderr]).toEqual([0, ''])
  expect(rerun.gh).not.toMatch(/^pr merge/m)
  expect(await stateOf(t.id)).toBe('completed')
})

it('runs the checks the dispatch recorded at the head before merging, refusing on one that fails', async () => {
  const t = await workerHoldingItsTicket('N-CHECKS')
  await team.as('cc-orch0000').reply(t.id, '验收检查：["test -f landed"]')
  const refused = await mergeNatively(t)
  expect(refused.code).toBe(1)
  expect(merged(refused.gh)).toBe(false)
  expect(await lastNote(t.id)).toContain('merge: 拒合 — 验收检查没过：test -f landed')
  await team.as('cc-orch0000').reply(t.id, `验收检查：${JSON.stringify(['test -f board/src/x.ts', `node -e 'process.stdout.write("x".repeat(2 * 1024 * 1024))'`])}`)
  expect((await mergeNatively(t)).code).toBe(0)
  expect(await stateOf(t.id)).toBe('completed')
})

it('merges nothing when another session took the ticket while the checks ran', async () => {
  const t = await workerHoldingItsTicket('N-TAKEN')
  const vb = `node ${CLI} board tasks`
  await team.as('cc-orch0000').reply(t.id, `验收检查：${JSON.stringify([`${vb} release ${t.id} --as cc-aaaa1111 && ${vb} claim ${t.id} --as cc-beef1111 --lease 1h`])}`)
  const r = await mergeNatively(t)
  expect(r.code).toBe(1)
  expect(merged(r.gh)).toBe(false)
  expect(await lastNote(t.id)).toContain('merge: 拒合 — 验收检查跑完时 N-TAKEN 不在 cc-aaaa1111 手里')
})

it('waits with exit 3 and no note while a check still runs', async () => {
  const t = await workerHoldingItsTicket('N-WAIT')
  await writePr(t, { statusCheckRollup: [{ __typename: 'CheckRun', name: 'test', status: 'IN_PROGRESS', conclusion: '' }] })
  const r = await mergeNatively(t)
  expect([r.code, r.stderr]).toEqual([3, '✗ PR #5 还在等：CI 还在跑：test\n  过一会儿再跑 nawaban merge 5 --native\n'])
  expect((await thread(t.id)).replies).toHaveLength(0)
})

it('refuses a ticket the merging session does not hold', async () => {
  const t = await workerHoldingItsTicket('N-NOT-MINE')
  await vbAsSession(WORKER_SESSION, t.worktree, 'board', 'tasks', 'release', t.id, '--as', `cc-${WORKER_SESSION.slice(0, 8)}`)
  await vbAsSession('beef1111-0000', t.worktree, 'board', 'tasks', 'claim', t.id, '--as', 'cc-beef1111', '--lease', '1h')
  const r = await mergeNatively(t)
  expect(r.code).toBe(1)
  expect(merged(r.gh)).toBe(false)
  expect(await lastNote(t.id)).toContain('不在 cc-aaaa1111 手里')
})

it('backs the board up before pulling a new @vercel/board into the plugin, and not for a schema change of its own', async () => {
  const plugin = join(tmp, 'plugin')
  await exec('git', ['clone', '-q', join(tmp, 'origin.git'), plugin])
  const boardDir = join(tmp, 'upstream-board')
  await mkdir(boardDir)
  new DatabaseSync(join(boardDir, 'local.db')).close()
  const own = await workerHoldingItsTicket('N-SCHEMA')
  await upstreamWrites('schema change', { 'board/src/schemas.ts': 'x' })
  const r1 = await mergeNatively(own, { NAWABAN_PLUGIN_DIR: plugin, NAWABAN_BOARD_DIR: boardDir })
  expect([r1.code, r1.stderr]).toEqual([0, ''])
  expect(existsSync(join(boardDir, 'backups'))).toBe(false)
  const upstream = await workerHoldingItsTicket('N-UPSTREAM')
  await upstreamWrites('bump board', { 'board/package.json': '{\n  "dependencies": {\n    "@vercel/board": "0.58.0"\n  }\n}\n' })
  const r2 = await mergeNatively(upstream, { NAWABAN_PLUGIN_DIR: plugin, NAWABAN_BOARD_DIR: boardDir })
  expect([r2.code, r2.stderr]).toEqual([0, ''])
  expect(await readdir(join(boardDir, 'backups'))).toHaveLength(1)
  expect(r2.stdout).toContain('插件改动里有 @vercel/board 升版本，已备份到')
  expect((await git(plugin, 'log', '-1', '--format=%s')).stdout.trim()).toBe('bump board')
})

it('refuses a branch that is not wt/<ticket>, naming the fix', async () => {
  const t = await workerHoldingItsTicket('N-BRANCH')
  await writePr(t, { headRefName: 'feature/x' })
  const r = await mergeNatively(t)
  expect(r.code).toBe(1)
  expect(r.stderr).toContain('分支 feature/x 找不到票')
  expect(merged(r.gh)).toBe(false)
})


it('rehearses with --dry-run: names the own merge script or the merge it would do, merging and writing nothing', async () => {
  const t = await workerHoldingItsTicket('N-DRY')
  const would = await mergeNatively(t, {}, ['--dry-run'])
  expect([would.code, would.stdout]).toEqual([0, `✓ 演练：闸都过了，会 gh pr merge 5 --squash --match-head-commit ${t.head}，再 vb tasks complete ${t.id} "PR #5"\n`])
  await team.as('cc-orch0000').reply(t.id, '验收检查：["false"]')
  const unrun = await mergeNatively(t, {}, ['--dry-run'])
  expect(unrun.stdout).toContain('✓ 演练：闸都过了，验收检查 1 条演练不跑，会 gh pr merge 5')
  await upstreamWrites('own merge script for the rehearsal', { 'scripts/merge.sh': 'exit 1\n' })
  try {
    const own = await mergeNatively(t, {}, ['--dry-run'])
    expect(own.code).toBe(1)
    expect(own.stderr).toBe('✗ 演练：拒合 PR #5：这个仓库用 scripts/merge.sh 合并，nawaban merge 不跑它的闸\n  跑 scripts/merge.sh 5，合完 nawaban event N-DRY link pr:<PR 链接>，再 nawaban close N-DRY --done\n')
  } finally {
    await upstreamDrops('scripts/merge.sh')
  }
  expect(merged(would.gh)).toBe(false)
  expect((await thread(t.id)).replies.map((r) => r.text)).toEqual(['验收检查：["false"]'])
  expect(await stateOf(t.id)).toBe('claimed')
})
