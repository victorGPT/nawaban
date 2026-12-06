import { execFile } from 'node:child_process'
import { chmod, mkdir, mkdtemp, readFile, realpath, writeFile } from 'node:fs/promises'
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
const VB = join(import.meta.dirname, '../node_modules/@vercel/board/dist/cli.mjs')
const SECRET = 'test-secret'
let team: ReturnType<typeof board>
let server: Awaited<ReturnType<typeof listen>>
let url = ''
let tmp = ''
let repo = ''

const HC_STAND_IN_KNOWING_ORCHESTRATOR_TORCH_AND_STARTING_EVERY_WORKER_AT_T99 = `#!/bin/sh
printf '%s\\n' "$*" >> "$HC_LOG"
case "$1" in
  get) if [ "$2" = torch ]; then echo '{"state":"live","labels":{"role":"orchestrator"}}'; else echo '{"labels":{}}'; fi ;;
  run) if [ -n "$HC_RUN_FAIL" ]; then echo 'no core' >&2; exit 1; fi
       if [ -n "$HC_RUN_CLAIMS" ]; then for a in "$@"; do case "$a" in BOARD_PROFILE=*) p=\${a#BOARD_PROFILE=} ;; esac; done
         BOARD_PROFILE=$p node "$VB" tasks claim "$HC_RUN_CLAIMS" > "$HC_LOG.claim" 2>&1 && echo claimed >> "$HC_LOG.claim"; fi
       echo '{"address":"t99"}' ;;
esac
`

const git = (cwd: string, ...args: string[]) => exec('git', ['-C', cwd, ...args])

beforeAll(async () => {
  server = await listen((request) => team.fetch(request), 0)
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/board`
  team = board({ backend: local({ memory: true }), authenticate: verifier(SECRET, 'victor'), url })
  await registerSchemas(team)
  tmp = await realpath(await mkdtemp(join(tmpdir(), 'nawaban-native-dispatch-')))
  await writeFile(join(tmp, 'hc'), HC_STAND_IN_KNOWING_ORCHESTRATOR_TORCH_AND_STARTING_EVERY_WORKER_AT_T99)
  await chmod(join(tmp, 'hc'), 0o755)
  await exec('git', ['init', '-q', '--bare', '-b', 'main', join(tmp, 'origin.git')])
  repo = join(tmp, 'repo')
  await exec('git', ['clone', '-q', join(tmp, 'origin.git'), repo])
  await git(repo, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'init')
  await git(repo, 'push', '-q', 'origin', 'HEAD:main')
  await mkdir(join(tmp, 'board'), { recursive: true })
  await writeFile(join(tmp, 'board', 'repos.json'), JSON.stringify({ nawaban: repo, roubao: repo }))
})
afterAll(() => server.close())

async function dispatchFromTheOrchestrator(argv: string[], extra: Record<string, string> = {}) {
  const log = join(tmp, `hc-${Math.random()}.log`)
  const env: NodeJS.ProcessEnv = { ...process.env, PATH: `${tmp}:${process.env.PATH}`, BOARD_URL: url, BOARD_TOKEN: SECRET, CLAUDE_CODE_SESSION_ID: 'aaaa1111-0000', CLAUDE_CONFIG_DIR: join(tmp, 'claude'), HC_TERMINAL_ID: 'torch', HC_LOG: log, HC_RUN_FAIL: '', HC_RUN_CLAIMS: '', VB, NAWABAN_BOARD_DIR: join(tmp, 'board'), ...extra }
  delete env.NAWABAN_BOARD_PORT
  const r = await exec('node', [CLI, 'dispatch', ...argv], { cwd: repo, env }).then(
    (ok) => ({ code: 0, ...ok }),
    (error) => ({ code: error.code as number, stdout: error.stdout as string, stderr: error.stderr as string }),
  )
  return { ...r, hc: existsSync(log) ? await readFile(log, 'utf8') : '', claim: existsSync(`${log}.claim`) ? await readFile(`${log}.claim`, 'utf8') : '' }
}

const vb = (env: Record<string, string>, ...argv: string[]) => exec('node', [VB, ...argv], { env: { ...process.env, BOARD_URL: url, BOARD_TOKEN: SECRET, ...env } })
const vbAs = (profile: string, ...argv: string[]) => vb({ BOARD_PROFILE: profile }, ...argv)
const CRITERIA = '## Acceptance criteria\n- 过'
const newTask = async (key: string, project = 'nawaban') => (await vb({}, 'tasks', 'create', project, '--label', `key=${key}`, '--', `${key}\n\n${CRITERIA}`)).stdout.trim()
const profileStarted = (hc: string) => /BOARD_PROFILE=(cc-[0-9a-f]{8}) .* --session-id (\S+) /.exec(hc)

it('starts the worker under a fresh session whose profile alone may claim the ticket, and records the dispatch', async () => {
  const id = await newTask('N-GO')
  const r = await dispatchFromTheOrchestrator(['N-GO', '--native', '--brief', 'do it'])
  expect([r.code, r.stderr]).toEqual([0, `vb tasks assign ${id} ${profileStarted(r.hc)![1]}\nvb label ${id} terminal=t99\n`])
  const [, as, session] = profileStarted(r.hc)!
  expect(as).toBe(`cc-${session!.slice(0, 8)}`)
  expect(r.hc).not.toContain('BOARD_TOKEN')
  expect(r.hc).toContain(`vb tasks claim ${id} --lease 1h`)
  expect(r.hc).toContain('scripts/merge.sh 或 gh pr merge')
  expect(r.hc).not.toContain('nawaban merge')
  expect(r.stdout).toBe(`✓ 派出 N-GO → hc t99 · ${tmp}/repo-n-go · 指派给 ${as} · 回报给 torch\n`)
  expect((await git(join(tmp, 'repo-n-go'), 'branch', '--show-current')).stdout.trim()).toBe('wt/n-go')

  await expect(vbAs('cc-other000', 'tasks', 'claim', id)).rejects.toMatchObject({ stderr: expect.stringContaining('assigned to another profile') })
  await vbAs(as!, 'tasks', 'claim', id, '--lease', '1h')
  await vbAs(as!, 'reply', id, '--', '进展')
  const read = (await vb({}, 'read', id)).stdout
  expect(read).toContain(`claimed by ${as} via victor`)
  expect(read).toContain('terminal=t99')
  expect(read).toMatch(/cc-aaaa1111 via victor .*\n\s+data nawaban-dispatch@2 · \{"worker":"n-go","terminal":"t99","accept":"照票正文的完成标准逐条贴证据；做不到的写天花板和原因","orchestrator":"torch","agent":"claude","model":"opus"\}/)
  expect(read).toMatch(new RegExp(`${as} via victor .*\\n\\s+进展`))
})

it('runs the model and effort the ticket labels, and --model still overrides the model', async () => {
  const id = (await vb({}, 'tasks', 'create', 'nawaban', '--label', 'key=N-MODEL', '--label', 'model=sonnet', '--label', 'effort=high', '--', `N-MODEL\n\n${CRITERIA}`)).stdout.trim()
  const r = await dispatchFromTheOrchestrator(['N-MODEL', '--native'])
  expect(r.code).toBe(0)
  expect(r.hc).toMatch(/ --model sonnet --effort high \/pstack:poteto-mode /)
  expect(r.hc).toContain('nawaban tell N-MODEL "受阻（<决定|确认|动手|其他>），详情在票上"')
  await vbAs(profileStarted(r.hc)![1]!, 'tasks', 'release', id).catch(() => undefined)
  await exec('git', ['-C', repo, 'worktree', 'remove', '--force', join(tmp, 'repo-n-model')])
  await vb({}, 'tasks', 'assign', id, '--pool')
  const over = await dispatchFromTheOrchestrator(['N-MODEL', '--native', '--model', 'haiku'])
  expect(over.code).toBe(0)
  expect(over.hc).toMatch(/ --model haiku --effort high \/pstack:poteto-mode /)
})

it('puts a ticket another principal owns back in the pool, so the worker can claim it under its own name', async () => {
  const { task } = await team.tasks.create('nawaban', { text: `N-SYNCED\n\n${CRITERIA}`, labels: { key: 'N-SYNCED' } })
  expect(task.task?.owner).toBe('board:client')
  const r = await dispatchFromTheOrchestrator(['N-SYNCED', '--native'])
  expect([r.code, r.stderr]).toEqual([0, `vb tasks assign ${task.id} --pool\nvb label ${task.id} terminal=t99\n`])
  await vbAs(profileStarted(r.hc)![1]!, 'tasks', 'claim', task.id)
})

it('continues the commits a removed worktree left on the ticket branch, and refuses while that worktree is still there', async () => {
  await newTask('N-AGAIN')
  expect((await dispatchFromTheOrchestrator(['N-AGAIN', '--native'])).code).toBe(0)
  const wt = join(tmp, 'repo-n-again')
  await git(wt, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'left behind')
  const refused = await dispatchFromTheOrchestrator(['N-AGAIN', '--native'])
  expect([refused.code, refused.stderr]).toEqual([1, `✗ ${wt} 还在\n  先收掉旧 worker：nawaban retire --yes <它的终端>，再派\n`])
  await git(repo, 'worktree', 'remove', wt)
  const again = await dispatchFromTheOrchestrator(['N-AGAIN', '--native'])
  expect(again.code).toBe(0)
  expect(again.hc).toContain('（分支 wt/n-again，接着 wt/n-again 上已有的提交；')
  expect((await git(wt, 'log', '-1', '--format=%s')).stdout.trim()).toBe('left behind')
})

it('lets a worker that claims the moment it starts take a ticket still kept for the worker before it', async () => {
  const id = await newTask('N-RACE')
  await vb({}, 'tasks', 'assign', id, 'cc-old00000')
  const r = await dispatchFromTheOrchestrator(['N-RACE', '--native'], { HC_RUN_CLAIMS: id })
  expect(r.code).toBe(0)
  expect(r.claim).toMatch(/claimed\n$/)
})

it('refuses a ticket someone still holds, saying how to hand it back, and starts nothing', async () => {
  const id = await newTask('N-HELD')
  await vbAs('cc-old00000', 'tasks', 'claim', id, '--lease', '1h')
  const r = await dispatchFromTheOrchestrator(['N-HELD', '--native'])
  expect([r.code, r.stderr]).toEqual([1, `✗ N-HELD 还由 cc-old00000 持着，新 worker 领不到\n  让它停手后交还：vb tasks release ${id} --as cc-old00000，再派\n`])
  expect(r.hc).not.toMatch(/^run/m)
  expect(existsSync(join(tmp, 'repo-n-held'))).toBe(false)
})

it('removes the worktree and its new branch and gives the ticket back to whom it was kept for when hc run fails', async () => {
  const id = await newTask('N-FAIL')
  await vb({}, 'tasks', 'assign', id, 'cc-old00000')
  const keptFor = (await team.thread(id)).message.task?.for
  const r = await dispatchFromTheOrchestrator(['N-FAIL', '--native'], { HC_RUN_FAIL: '1' })
  expect([r.code, r.stderr.split('\n').at(-2)]).toEqual([1, '✗ hc run 失败，worktree 已删，指派已还原：no core'])
  expect(existsSync(join(tmp, 'repo-n-fail'))).toBe(false)
  expect((await git(repo, 'branch', '--list', 'wt/n-fail')).stdout).toBe('')
  expect(keptFor).toMatch(/\+cc-old00000$/)
  expect((await team.thread(id)).message.task?.for).toBe(keptFor)
  expect((await team.thread(id)).replies).toEqual([])
})

it('leaves the tickets of other projects to the old dispatch, starting nothing', async () => {
  await newTask('R-ONE', 'roubao')
  const r = await dispatchFromTheOrchestrator(['R-ONE', '--native'])
  expect([r.code, r.stderr]).toEqual([1, '✗ --native 先只派 nawaban 的票，R-ONE 在 roubao\n  去掉 --native\n'])
  expect(r.hc).not.toMatch(/^run/m)
})

it('takes none of the old flags it dropped', async () => {
  await newTask('N-TO')
  const r = await dispatchFromTheOrchestrator(['N-TO', '--native', '--to', 't5'])
  expect(r.code).toBe(2)
  expect(r.hc).not.toMatch(/^run/m)
})
