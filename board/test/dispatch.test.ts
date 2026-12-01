import { execFile } from 'node:child_process'
import { chmod, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import type { AddressInfo } from 'node:net'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { block, board } from '@vercel/board'
import { local } from '@vercel/board/backend-local'
import { dutyOfTheTitleItStartedWith, pathsIn, workerTitle, saysWhatCountsAsDone } from '../src/dispatch.ts'
import { registerSchemas } from '../src/schemas.ts'
import { listen, verifier } from '../src/server.ts'
import { stable } from './stable.ts'

const exec = promisify(execFile)
const CLI = join(import.meta.dirname, '../src/cli.ts')
const SECRET = 'test-secret'
let team: ReturnType<typeof board>
let server: Awaited<ReturnType<typeof listen>>
let url = ''
let tmp = ''
let repo = ''
let roubao = ''

const HC_STAND_IN_LOGGING_CALLS_KNOWING_ONE_ORCHESTRATOR_AND_ANY_WORKER_FILED_IN_HC_WORKERS_STARTING_T99 = `#!/bin/sh
printf '%s\\n' "$*" >> "$HC_LOG"
case "$1" in
  get) if [ -n "$HC_ORCH" ] && [ "$2" = "$HC_ORCH" ]; then echo '{"labels":{"role":"orchestrator"}}'; elif [ -f "$HC_WORKERS/$2.json" ]; then cat "$HC_WORKERS/$2.json"; else echo '{"labels":{}}'; fi ;;
  ls) if [ -n "$HC_ORCH" ]; then echo "{\\"terminals\\":[{\\"address\\":\\"$HC_ORCH\\",\\"state\\":\\"live\\",\\"cwd\\":\\"$HC_ORCH_CWD\\"}$HC_LS_WORKERS]}"; else echo '{"terminals":[]}'; fi ;;
  run) if [ -n "$HC_RUN_FAIL" ]; then echo 'no core' >&2; exit 1; fi; echo '{"address":"t99"}' ;;
  send) if [ -n "$HC_SEND_FAIL" ]; then echo 'no such terminal' >&2; exit 1; fi ;;
esac
`

const GH_STAND_IN_ANSWERING_ISSUES_AND_PULL_REQUESTS_FROM_GH_MERGED = `#!/bin/sh
printf 'gh %s token=%s\\n' "$*" "$GH_TOKEN" >> "$HC_LOG"
[ "$1 $2" = 'auth token' ] && { echo "tok-$4"; exit 0; }
[ "$1 $2" = 'issue view' ] && exec cat "$GH_MERGED/issue-\${3##*/}"
[ "$1 $2" = 'pr list' ] && [ -f "$GH_MERGED/pr-$(printf '%s' "$4" | tr / _)" ] && exec cat "$GH_MERGED/pr-$(printf '%s' "$4" | tr / _)"
exit 0
`

const git = (cwd: string, ...args: string[]) => exec('git', ['-C', cwd, ...args])

beforeAll(async () => {
  server = await listen((request) => team.fetch(request), 0)
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/board`
  team = board({ backend: local({ memory: true }), authenticate: verifier(SECRET, 'victor'), url })
  await registerSchemas(team)
  tmp = await realpath(await mkdtemp(join(tmpdir(), 'nawaban-dispatch-')))
  await writeFile(join(tmp, 'hc'), HC_STAND_IN_LOGGING_CALLS_KNOWING_ONE_ORCHESTRATOR_AND_ANY_WORKER_FILED_IN_HC_WORKERS_STARTING_T99)
  await chmod(join(tmp, 'hc'), 0o755)
  await writeFile(join(tmp, 'gh'), GH_STAND_IN_ANSWERING_ISSUES_AND_PULL_REQUESTS_FROM_GH_MERGED)
  await chmod(join(tmp, 'gh'), 0o755)
  await exec('git', ['init', '-q', '--bare', '-b', 'main', join(tmp, 'origin.git')])
  repo = join(tmp, 'repo')
  await exec('git', ['clone', '-q', join(tmp, 'origin.git'), repo])
  await git(repo, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'init')
  await git(repo, 'push', '-q', 'origin', 'HEAD:main')
  roubao = join(tmp, 'roubao')
  await exec('git', ['init', '-q', '--bare', '-b', 'main', join(tmp, 'roubao.git')])
  await exec('git', ['clone', '-q', join(tmp, 'roubao.git'), roubao])
  await git(roubao, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'init')
  await git(roubao, 'push', '-q', 'origin', 'HEAD:main')
  await mkdir(join(tmp, 'board'), { recursive: true })
  await writeFile(join(tmp, 'board', 'repos.json'), JSON.stringify({ nawaban: repo }))
  await pstackInstalledAt('0.0.1')
})
afterAll(() => server.close())

const dispatchInTheRepositoryAsWindowAaaa1111 = (argv: string[], hc: Record<string, string>) => nawabanInTheRepositoryAsWindowAaaa1111('dispatch', argv, hc)

async function nawabanInTheRepositoryAsWindowAaaa1111(verb: string, argv: string[], hc: Record<string, string>, cwd = repo) {
  const log = join(tmp, `hc-${Math.random()}.log`)
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    PATH: `${tmp}:${process.env.PATH}`,
    BOARD_URL: url,
    BOARD_TOKEN: SECRET,
    XDG_CONFIG_HOME: tmp,
    CLAUDE_CODE_SESSION_ID: 'aaaa1111-0000',
    HC_TERMINAL_ID: 'tme',
    HC_LOG: log,
    HC_ORCH: '',
    HC_ORCH_CWD: repo,
    HC_RUN_FAIL: '',
    HC_SEND_FAIL: '',
    HC_WORKERS: join(tmp, 'workers'),
    HC_LS_WORKERS: '',
    GH_MERGED: join(tmp, 'merged'),
    CLAUDE_CONFIG_DIR: join(tmp, 'claude'),
    CODEX_HOME: '',
    NAWABAN_BOARD_DIR: join(tmp, 'board'),
    ...hc,
  }
  delete env.NAWABAN_BOARD_PORT
  const r = await exec('node', [CLI, verb, ...argv], { cwd, env }).then(
    (ok) => ({ code: 0, ...ok }),
    (error) => ({ code: error.code as number, stdout: error.stdout as string, stderr: error.stderr as string }),
  )
  return { ...r, hc: existsSync(log) ? await readFile(log, 'utf8') : '' }
}

const assignToThisWindow = async (key: string) => {
  const [task] = (await team.tasks.list({ state: 'open', label: { key } })).tasks
  await nawabanInTheRepositoryAsWindowAaaa1111('board', ['tasks', 'assign', task!.message.id, 'cc-aaaa1111'], {})
}
const CRITERIA = '## 验收\n- 过'
const ACCEPTED_BY_THE_BODY = '照票正文的完成标准逐条贴证据；做不到的写天花板和原因'
const newTask = async (key: string, body = CRITERIA) => (await team.as(null).tasks.create('nawaban', { id: key, text: `${key}\n\n${body}`, labels: { key } })).task.id
const replies = async (id: string) => (await team.thread(id)).replies

it('refuses to dispatch with no live orchestrator, and starts nothing', async () => {
  const id = await newTask('D-NONE')
  const r = await dispatchInTheRepositoryAsWindowAaaa1111(['D-NONE', '--brief', 'b'], {})
  expect(r.code).toBe(1)
  expect(r.stderr).toMatchInlineSnapshot(`
    "✗ 没有活着的编排者收回报
      在本仓库的编排者终端里跑，或给它打上 role=orchestrator 标签
    "
  `)
  expect(r.hc).not.toMatch(/^run/m)
  expect(existsSync(join(tmp, 'repo-d-none'))).toBe(false)
  expect(await replies(id)).toEqual([])
})

it('prints one object for --json', async () => {
  await newTask('D-JSON')
  const r = await dispatchInTheRepositoryAsWindowAaaa1111(['D-JSON', '--brief', 'b', '--json'], { HC_ORCH: 'to1' })
  expect([r.code, r.stderr]).toEqual([0, ''])
  expect(JSON.parse(r.stdout)).toMatchObject({ ticket: 'D-JSON', terminal: 't99', worktree: join(tmp, 'repo-d-json'), orchestrator: 'to1', assigned: false })
})

it('starts the worker in its own worktree, briefed to report to the orchestrator, and records it as this window', async () => {
  const id = await newTask('D-GO')
  const r = await dispatchInTheRepositoryAsWindowAaaa1111(['D-GO', '--brief', 'do it'], { HC_ORCH: 'to1' })
  expect(r.stderr).toBe('')
  expect(r.code).toBe(0)
  expect(stable(r.stdout, tmp)).toMatchInlineSnapshot(`
    "✓ 派出 D-GO → hc t99 · <tmp>/repo-d-go · 回报给 to1
    "
  `)
  const run = r.hc.slice(r.hc.indexOf('run --bg'))
  expect(run).toMatch(/^run --bg --outlive-parent --json --name d-go /)
  expect(run).toContain(`--name d-go --cwd ${join(tmp, 'repo-d-go')} env NAWABAN_BOARD_DIR=${join(tmp, 'board')} BOARD_URL=${url} CLAUDE_CODE_ENABLE_PROMPT_SUGGESTION=false claude -n D-GO D-GO --model opus`)
  expect(run).toContain(`nawaban tell D-GO "完成 PR #<号>"`)
  expect(run).toContain(`nawaban tell D-GO "受阻，详情在票上"`)
  expect(run).toContain('nawaban merge <PR 号>')
  expect(run).toContain('独立的只读调用一次发完')
  expect(run).toContain('不隔几轮反复查同一状态，也不 sleep 后再查')
  expect(run).toContain('先看清一条命令返回的字段再批量写')
  expect(run).toContain('只在 wt/d-go 上提交和开 PR，不另开分支')
  expect(run).not.toContain('cli.ts')
  expect(run).not.toContain('to1')
  expect((await git(join(tmp, 'repo-d-go'), 'branch', '--show-current')).stdout.trim()).toBe('wt/d-go')
  const [reply] = await replies(id)
  expect(reply?.author).toMatchObject({ kind: 'agent', handle: 'victor/cc-aaaa1111' })
  expect(reply?.blocks).toMatchObject([{ schema: 'nawaban-dispatch', data: { worker: 'd-go', terminal: 't99', accept: ACCEPTED_BY_THE_BODY, orchestrator: 'to1', agent: 'claude', model: 'opus' } }])
})

it('dispatches a ticket on its body alone, and the worker it briefs reads every event of the ticket', async () => {
  const id = await newTask('D-BARE')
  await note(id, '早先的进展')
  await note(id, '最近的进展')
  const r = await dispatchInTheRepositoryAsWindowAaaa1111(['D-BARE'], { HC_ORCH: 'to1' })
  expect([r.code, r.stderr]).toEqual([0, ''])
  expect(r.hc).toContain(`\n照票正文和票上最新的决定\n验收：${ACCEPTED_BY_THE_BODY}\n`)
  const [, ...argv] = r.hc.match(/nawaban show D-BARE[ \w-]*/)![0].trim().split(' ')
  const shown = await nawabanInTheRepositoryAsWindowAaaa1111(argv[0]!, argv.slice(1), {})
  expect(shown.stdout).toContain('早先的进展')
  expect(shown.stdout).toContain('最近的进展')
})

it('refuses --accept with a ticket, whose body says what counts as done', async () => {
  await newTask('D-ACCEPT')
  const r = await dispatchInTheRepositoryAsWindowAaaa1111(['D-ACCEPT', '--accept', 'a'], { HC_ORCH: 'to1' })
  expect([r.code, r.hc]).toEqual([2, ''])
})

it('refuses --name without a brief', async () => {
  const r = await dispatchInTheRepositoryAsWindowAaaa1111(['--name', 'no-brief', '--accept', 'a'], { HC_ORCH: 'to1' })
  expect([r.code, r.hc]).toEqual([2, ''])
})

it('refuses a ticket whose body has no criteria, saying what to add, and starts nothing', async () => {
  const id = await newTask('D-VAGUE', '把它做好')
  const r = await dispatchInTheRepositoryAsWindowAaaa1111(['D-VAGUE', '--brief', '## 验收\n- brief 里写的不算'], { HC_ORCH: 'to1' })
  expect(r.code).toBe(1)
  expect(r.stderr).toMatchInlineSnapshot(`
    "✗ D-VAGUE 的正文没有完成标准
      在票正文加一节「## 验收」（或 Acceptance criteria、完成标准、完成），下面逐条写怎样算做完
    "
  `)
  expect(r.hc).not.toMatch(/^run/m)
  expect(existsSync(join(tmp, 'repo-d-vague'))).toBe(false)
  expect(await replies(id)).toEqual([])
})

it.each([
  { body: '## What to build\nx\n\n## Acceptance criteria\n- a', says: true },
  { body: '# 验收\r\n\r\n- a\r\n', says: true },
  { body: '## 完成标准\n### 接口\n- a', says: true },
  { body: '### 完成\n```sh\n# 跑这条\npnpm test\n```', says: true },
  { body: '## 验收\n\n## 完成标准\n- a', says: true },
  { body: '完成标准：有测试', says: false },
  { body: '**验收**\n- a', says: false },
  { body: '## 验收\n\n## 依赖\n- a', says: false },
  { body: '## 验收\n### 接口 和 界面\n\n## 背景\n说明', says: false },
  { body: '## 验收\n### 接口\n\n#### 读口\n\n### 界面\n- a', says: true },
  { body: '## 验收\n<!-- 填这里 -->\n', says: false },
  { body: '```md\n## 验收\n- a\n```', says: false },
  { body: '## 完成情况\n- a', says: false },
  { body: '##验收\n- a', says: false },
  { body: '', says: false },
])('reads whether $body says what counts as done: $says', ({ body, says }) => {
  expect(saysWhatCountsAsDone(body)).toBe(says)
})

async function issueOnGithub(key: string, number: number, body?: string) {
  await mkdir(join(tmp, 'merged'), { recursive: true })
  if (body !== undefined) await writeFile(join(tmp, 'merged', `issue-${number}`), body)
  return (await team.as(null).tasks.create('nawaban', { id: key, text: `Issue #${number}: t\nhttps://github.com/o/r/issues/${number}`, labels: { key, issue: `o/r#${number}` } })).task.id
}

it('dispatches a ticket kept on GitHub by the criteria in its issue, and tells the worker where the issue is', async () => {
  await issueOnGithub('GH-71', 71, '## 背景\nx\n\n## 验收\n- a\n')
  const r = await dispatchInTheRepositoryAsWindowAaaa1111(['GH-71'], { HC_ORCH: 'to1' })
  expect([r.code, r.stderr]).toEqual([0, ''])
  expect(r.hc.slice(r.hc.indexOf('run --bg'))).toContain('gh issue view https://github.com/o/r/issues/71')
})

it.each([
  { key: 'GH-72', number: 72, body: '## 背景\nx\n', refused: 'GH-72 的正文没有完成标准' },
  { key: 'GH-73', number: 73, body: undefined, refused: '读不到 GH-73 的 issue 正文' },
])('refuses $key: $refused', async ({ key, number, body, refused }) => {
  const id = await issueOnGithub(key, number, body)
  const r = await dispatchInTheRepositoryAsWindowAaaa1111([key], { HC_ORCH: 'to1' })
  expect(r.code).toBe(1)
  expect(r.stderr).toContain(refused)
  expect(r.hc).not.toMatch(/^run/m)
  expect(await replies(id)).toEqual([])
})

it('puts back in the pool a ticket still kept for another profile before a fresh worker starts on it, so the fresh worker can claim it', async () => {
  const id = await newTask('D-KEPT')
  await team.tasks.assign(id, `${(await team.thread(id)).message.task!.owner}+cc-gone0000`)
  const r = await dispatchInTheRepositoryAsWindowAaaa1111(['D-KEPT', '--brief', 'b'], { HC_ORCH: 'to1' })
  expect(r.stderr).toBe('')
  expect(r.code).toBe(0)
  expect((await team.thread(id)).message.task?.for).toBeNull()
  expect((await team.as('cc-fresh000').tasks.claim(id)).task.task?.claim?.actor).toMatch(/cc-fresh000$/)
})

it('keeps a ticket kept for another profile when the fresh worker fails to start', async () => {
  const id = await newTask('D-KEPTFAIL')
  const keptFor = `${(await team.thread(id)).message.task!.owner}+cc-gone0000`
  await team.tasks.assign(id, keptFor)
  const r = await dispatchInTheRepositoryAsWindowAaaa1111(['D-KEPTFAIL', '--brief', 'b'], { HC_ORCH: 'to1', HC_RUN_FAIL: '1' })
  expect(r.code).toBe(1)
  expect((await team.thread(id)).message.task?.for).toBe(keptFor)
})

it.each([
  { title: 'perf(api): 主模型窗口按实测调大', tag: '#1700', named: 'api | 主模型窗口按实测调大 #1700' },
  { title: '每晚复盘 2026-11-23', tag: '#1657', named: '每晚复盘 2026-11-23 #1657' },
  { title: 'fix: 无 scope 的前缀只去掉', tag: 'P-01', named: '无 scope 的前缀只去掉 P-01' },
  { title: 'feat(web): 一二三四五六七八九十一二三四五六七八九十一二三四五六', tag: 'NAWABAN-X', named: 'web | 一二三四五六七八九十一二三四五六七八九十一二三四… NAWABAN-X' },
  { title: 'perf(api): 主模型窗口按实测调大', tag: '#1700', duty: '检索', named: '检索 | 主模型窗口按实测调大 #1700' },
])('names the worker $named', ({ title, tag, duty, named }) => {
  expect(workerTitle(title, tag, duty)).toBe(named)
})

it.each([
  { started: 'api | 主模型窗口按实测调大 #1700', duty: 'api' },
  { started: '【profile】偏好强度无上限累积 ROUBAO-PREF', duty: '【profile】偏好强度无上限累积' },
  { started: 'd-go', duty: 'd-go' },
])('reads what a worker started for from its title $started', ({ started, duty }) => {
  expect(dutyOfTheTitleItStartedWith(started)).toBe(duty)
})

it('retitles its terminal on claim --ready with what it started for and the ticket it took now', async () => {
  expect((await nawabanInTheRepositoryAsWindowAaaa1111('create', ['RT-NEXT', '--priority', 'P2', '--title', 'fix(web): 换个按钮', '--project', 'retitle'], {})).code).toBe(0)
  await assignToThisWindow('RT-NEXT')
  const tty = join(tmp, 'tty-rt')
  await writeFile(tty, '')
  await writeFile(join(tmp, 'ps'), '#!/bin/sh\nprintf "%s\\n" "$PS_TTY"\n')
  await chmod(join(tmp, 'ps'), 0o755)
  await mkdir(join(tmp, 'workers'), { recursive: true })
  await writeFile(join(tmp, 'workers', 'trt.json'), JSON.stringify({ state: 'live', argv: ['env', 'A=b', 'claude', '-n', 'api | 主模型窗口按实测调大 D-OLD', '--model', 'opus', 'brief'], foreground: { pid: 1 }, labels: {} }))
  const r = await nawabanInTheRepositoryAsWindowAaaa1111('claim', ['--ready', '--project', 'retitle'], { HC_TERMINAL_ID: 'trt', PS_TTY: `..${tty}` })
  expect([r.code, r.stderr]).toEqual([0, ''])
  expect(await readFile(tty, 'utf8')).toBe('\x1b]0;api | 换个按钮 RT-NEXT\x07')
})

it('names a board-tracked worker by its title and task id from the start', async () => {
  await team.as(null).tasks.create('nawaban', { id: 'D-NAMED', text: `perf(api): 主模型窗口按实测调大\n\n${CRITERIA}`, labels: { key: 'D-NAMED' } })
  const r = await dispatchInTheRepositoryAsWindowAaaa1111(['D-NAMED', '--brief', 'b'], { HC_ORCH: 'to1' })
  expect(r.code).toBe(0)
  expect(r.hc).toContain('claude -n api | 主模型窗口按实测调大 D-NAMED --model opus /pstack:poteto-mode')
})

it('removes the worktree and records nothing when hc run fails', async () => {
  const id = await newTask('D-FAIL')
  const r = await dispatchInTheRepositoryAsWindowAaaa1111(['D-FAIL', '--brief', 'b'], { HC_ORCH: 'to1', HC_RUN_FAIL: '1' })
  expect(r.code).toBe(1)
  expect(r.stderr).toContain('hc run 失败，worktree 已删')
  expect(existsSync(join(tmp, 'repo-d-fail'))).toBe(false)
  expect((await git(repo, 'branch', '--list', 'wt/d-fail')).stdout).toBe('')
  expect(await replies(id)).toEqual([])
})

it('dispatches with no task, under --name, and records nothing', async () => {
  const r = await dispatchInTheRepositoryAsWindowAaaa1111(['--name', 'retro', '--brief', 'nightly retro', '--accept', 'a retro'], { HC_ORCH: 'to1' })
  expect(r.stderr).toBe('')
  expect(r.code).toBe(0)
  expect(r.hc).toMatch(/\/pstack:poteto-mode Read .+\n任务：retro\n/)
  expect(r.hc).toContain('hc send to1 "回报：retro 完成')
  expect(r.hc).not.toContain('跑 nawaban merge')
  expect(r.hc).toContain('按仓库文档（如 docs/agents/review.md）的合并方式合')
  expect(existsSync(join(tmp, 'repo-retro'))).toBe(true)
})

it.each([
  { agent: [], model: [], starts: 'CLAUDE_CODE_ENABLE_PROMPT_SUGGESTION=false claude -n row-default --model opus /pstack:poteto-mode 任务：row-default\n' },
  { agent: ['--agent', 'claude'], model: ['--model', 'sonnet'], starts: 'CLAUDE_CODE_ENABLE_PROMPT_SUGGESTION=false claude -n row-claude --model sonnet /pstack:poteto-mode 任务：row-claude\n' },
  { agent: ['--agent', 'codex'], model: [], starts: 'codex 任务：row-codex\n' },
  { agent: ['--agent', 'codex'], model: ['--model', 'gpt-5.5'], starts: 'codex -m gpt-5.5 任务：row-codex-m\n' },
  { agent: ['--agent', 'agy'], model: [], starts: 'agy -i 任务：row-agy\n' },
  { agent: ['--agent', 'agy'], model: ['--model', 'gemini-4'], starts: 'agy --model gemini-4 -i 任务：row-agy-m\n' },
])('starts $starts', async ({ agent, model, starts }) => {
  const name = starts.slice(starts.indexOf('任务：') + 3, -1)
  const r = await dispatchInTheRepositoryAsWindowAaaa1111(['--name', name, ...agent, ...model, '--brief', 'b', '--accept', 'a'], { HC_ORCH: 'to1', CLAUDE_CONFIG_DIR: '/nowhere' })
  expect(r.stderr).toBe('')
  expect(r.code).toBe(0)
  expect(r.hc).toContain(`--name ${name} --cwd ${join(tmp, `repo-${name}`)} env NAWABAN_BOARD_DIR=${join(tmp, 'board')} BOARD_URL=${url} ${starts}`)
})

it('hands the worker the Codex config the dispatcher runs under', async () => {
  const r = await dispatchInTheRepositoryAsWindowAaaa1111(['--name', 'cx-home', '--agent', 'codex', '--brief', 'b', '--accept', 'a'], { HC_ORCH: 'to1', CODEX_HOME: '/tmp/cx' })
  expect(r.code).toBe(0)
  expect(r.hc).toContain(`env NAWABAN_BOARD_DIR=${join(tmp, 'board')} BOARD_URL=${url} CODEX_HOME=/tmp/cx codex 任务：cx-home`)
})

it('refuses --agent with no value as a usage mistake', async () => {
  const r = await dispatchInTheRepositoryAsWindowAaaa1111(['--name', 'row-none', '--brief', 'b', '--accept', 'a', '--agent'], { HC_ORCH: 'to1' })
  expect(r.code).toBe(2)
  expect(r.hc).toBe('')
})

it('refuses an agent it has no row for, and starts nothing', async () => {
  const r = await dispatchInTheRepositoryAsWindowAaaa1111(['--name', 'row-gemini', '--agent', 'gemini', '--brief', 'b', '--accept', 'a'], { HC_ORCH: 'to1' })
  expect(r.code).toBe(2)
  expect(r.stderr).toContain('--agent claude|codex|agy')
  expect(r.hc).toBe('')
  expect(existsSync(join(tmp, 'repo-row-gemini'))).toBe(false)
})

const RUNNING_WORKER = 't99'
const WORKER_SESSION = 'bbbb2222-0000'

async function fileTheRunningWorkerAt(worktree: string, status = 'working') {
  await mkdir(join(tmp, 'workers'), { recursive: true })
  await writeFile(
    join(tmp, 'workers', `${RUNNING_WORKER}.json`),
    JSON.stringify({
      state: 'live',
      name: 'first-ticket',
      cwd: worktree,
      argv: ['env', `BOARD_URL=${url}`, 'claude', '--model', 'opus', '/pstack:poteto-mode 任务：A'],
      labels: { 'revive.agent': 'claude', 'revive.session': WORKER_SESSION },
      status: { app: 'claude-code', state: status },
    }),
  )
  return { HC_ORCH: 'to1', HC_LS_WORKERS: `,{"address":"${RUNNING_WORKER}","state":"live","cwd":"${worktree}"}` }
}

const note = (id: string, text: string) => team.as('cc-orch0000').reply(id, text)

async function twoTicketsWhereFirstBlocksSecond(prefix: string) {
  const first = await newTask(`${prefix}-A`)
  const second = (await team.as(null).tasks.create('nawaban', { id: `${prefix}-B`, text: `${prefix}-B\n\n${CRITERIA}`, labels: { key: `${prefix}-B` }, needs: [first] })).task.id
  expect((await dispatchInTheRepositoryAsWindowAaaa1111([`${prefix}-A`, '--brief', 'first'], { HC_ORCH: 'to1' })).stderr).toBe('')
  return { second, worktree: join(tmp, `repo-${prefix.toLowerCase()}-a`) }
}

const claimAs = (session: string, ref: string) =>
  exec('node', [CLI, 'claim', ref], { cwd: repo, env: { ...process.env, BOARD_URL: url, BOARD_TOKEN: SECRET, XDG_CONFIG_HOME: tmp, NAWABAN_BOARD_DIR: tmp, CLAUDE_CODE_SESSION_ID: session, HC_TERMINAL_ID: '' } }).then(
    (ok) => ({ code: 0, ...ok }),
    (error) => ({ code: error.code as number, stdout: error.stdout as string, stderr: error.stderr as string }),
  )

const cliAsWindowOf = (session: string, argv: string[]) =>
  exec('node', [CLI, ...argv], { cwd: repo, env: { ...process.env, BOARD_URL: url, BOARD_TOKEN: SECRET, XDG_CONFIG_HOME: tmp, NAWABAN_BOARD_DIR: tmp, CLAUDE_CODE_SESSION_ID: session, HC_TERMINAL_ID: '' } })

it('assigns a ticket with --to to the worker running there, which alone may claim it, and pushes it nothing', async () => {
  const made = async (key: string, ...more: string[]) => JSON.parse((await cliAsWindowOf('orch0000-0000', ['create', key, '--priority', 'P2', '--title', key, '--body', CRITERIA, '--project', 'nawaban', '--json', ...more])).stdout).task.id as string
  await made('LN-A')
  const second = await made('LN-B', '--blocked-by', 'LN-A')
  expect((await dispatchInTheRepositoryAsWindowAaaa1111(['LN-A', '--brief', 'first'], { HC_ORCH: 'to1' })).stderr).toBe('')
  const worktree = join(tmp, 'repo-ln-a')
  await cliAsWindowOf(WORKER_SESSION, ['claim', 'LN-A'])
  await cliAsWindowOf(WORKER_SESSION, ['close', 'LN-A', '--done'])
  const hc = await fileTheRunningWorkerAt(worktree)
  const r = await dispatchInTheRepositoryAsWindowAaaa1111(['LN-B', '--to', RUNNING_WORKER, '--brief', 'second'], hc)
  expect(r.stderr).toBe('')
  expect(r.code).toBe(0)
  expect(r.stdout).toBe('✓ LN-B 指派给在跑的 hc t99，它做完手上那张自己领 · 回报给 to1\n')
  expect(r.hc).not.toMatch(/^(run|send)/m)
  expect(r.stdout + r.hc).not.toContain('next turn')
  expect(existsSync(join(tmp, 'repo-ln-b'))).toBe(false)
  expect((await team.thread(second)).message.task?.claim ?? null).toBeNull()
  expect((await replies(second)).slice(-2).map((m) => m.blocks[0]?.data ?? m.text)).toMatchObject([{ worker: 'first-ticket', terminal: 't99', accept: ACCEPTED_BY_THE_BODY }, '派发 brief：second'])
  const another = await claimAs('cccc3333-0000', 'LN-B')
  expect(another.code).toBe(1)
  expect(another.stderr).toContain("It's assigned to another profile")
  expect((await claimAs(WORKER_SESSION, 'LN-B')).code).toBe(0)
  expect((await team.thread(second)).message.task?.claim?.actor).toMatch(/\+cc-bbbb2222$/)
  const closedByTheWorker = await exec('node', [CLI, 'close', 'LN-B', '--done'], {
    cwd: worktree,
    env: { ...process.env, BOARD_URL: url, BOARD_TOKEN: SECRET, XDG_CONFIG_HOME: tmp, NAWABAN_BOARD_DIR: tmp, CLAUDE_CODE_SESSION_ID: WORKER_SESSION, HC_TERMINAL_ID: '' },
  })
  expect(closedByTheWorker.stdout).toBe('✓ 关了 LN-B（做完）\n')
  expect((await team.thread(second)).message.task?.state).toBe('completed')
})

it('wakes an idle worker holding no ticket to claim the one assigned to it now', async () => {
  const { worktree } = await twoTicketsWhereFirstBlocksSecond('LW')
  await cliAsWindowOf(WORKER_SESSION, ['claim', 'LW-A'])
  await cliAsWindowOf(WORKER_SESSION, ['close', 'LW-A', '--done'])
  const r = await dispatchInTheRepositoryAsWindowAaaa1111(['LW-B', '--to', RUNNING_WORKER, '--brief', 'second'], await fileTheRunningWorkerAt(worktree, 'done'))
  expect(r.stderr).toBe('')
  expect(r.stdout).toBe('✓ LW-B 指派给在跑的 hc t99，它空着，已叫它现在领 · 回报给 to1\n')
  expect(r.hc).toMatch(/^send t99 LW-B 指派给你了：跑 nawaban claim --ready 领它/m)
})

it('leaves an idle worker still holding a ticket to claim the assigned one when it finishes', async () => {
  const { worktree } = await twoTicketsWhereFirstBlocksSecond('LH')
  await cliAsWindowOf(WORKER_SESSION, ['claim', 'LH-A'])
  const r = await dispatchInTheRepositoryAsWindowAaaa1111(['LH-B', '--to', RUNNING_WORKER, '--brief', 'second'], await fileTheRunningWorkerAt(worktree, 'idle'))
  expect(r.stderr).toBe('')
  expect(r.stdout).toContain('它做完手上那张自己领')
  expect(r.hc).not.toMatch(/^send/m)
})

it('leaves an idle worker unwoken while the ticket assigned to it is still blocked, so claim --ready takes nothing else', async () => {
  const { worktree } = await twoTicketsWhereFirstBlocksSecond('LK')
  const r = await dispatchInTheRepositoryAsWindowAaaa1111(['LK-B', '--to', RUNNING_WORKER, '--brief', 'second'], await fileTheRunningWorkerAt(worktree, 'done'))
  expect(r.stderr).toBe('')
  expect(r.stdout).toContain('它做完手上那张自己领')
  expect(r.hc).not.toMatch(/^send/m)
})

it('assigns a task still blocked with --to and leaves the claim to it', async () => {
  const { second, worktree } = await twoTicketsWhereFirstBlocksSecond('LQ')
  const r = await dispatchInTheRepositoryAsWindowAaaa1111(['LQ-B', '--to', RUNNING_WORKER, '--brief', 'second'], await fileTheRunningWorkerAt(worktree))
  expect(r.stderr).toBe('')
  expect(r.stdout).toContain('✓ LQ-B 指派给在跑的 hc t99')
  expect(r.hc).not.toMatch(/^send/m)
  expect((await team.thread(second)).message.task?.claim ?? null).toBeNull()
  expect((await replies(second)).find((m) => m.blocks.length)?.blocks).toMatchObject([{ schema: 'nawaban-dispatch', data: { terminal: 't99' } }])
})

it('refuses --to with no ticket to assign, and starts nothing', async () => {
  const r = await dispatchInTheRepositoryAsWindowAaaa1111(['--name', 'to-none', '--to', 't99', '--brief', 'b', '--accept', 'a'], { HC_ORCH: 'to1' })
  expect(r.code).toBe(2)
  expect(r.hc).not.toMatch(/^(run|send)/m)
  expect(existsSync(join(tmp, 'repo-to-none'))).toBe(false)
})

it('refuses to assign to a running worker whose profile its labels do not name, and records nothing', async () => {
  const id = await newTask('D-NOPROF')
  const worktree = join(tmp, 'repo-d-noprof-w')
  await git(repo, 'worktree', 'add', '-q', '-b', 'wt/d-noprof-w', worktree, 'main')
  await mkdir(join(tmp, 'workers'), { recursive: true })
  await writeFile(join(tmp, 'workers', 't93.json'), JSON.stringify({ state: 'live', name: 'anon', cwd: worktree, labels: {} }))
  const r = await dispatchInTheRepositoryAsWindowAaaa1111(['D-NOPROF', '--to', 't93', '--brief', 'b'], { HC_ORCH: 'to1' })
  expect(r.code).toBe(1)
  expect(r.stderr).toContain('去掉 --to')
  expect(await replies(id)).toEqual([])
})

it('refuses --to an orchestrator, saying --to is for workers, and starts nothing', async () => {
  await newTask('D-TO-ORCH')
  await mkdir(join(tmp, 'workers'), { recursive: true })
  await writeFile(join(tmp, 'workers', 'to2.json'), JSON.stringify({ state: 'live', cwd: repo, labels: { role: 'orchestrator' } }))
  const r = await dispatchInTheRepositoryAsWindowAaaa1111(['D-TO-ORCH', '--to', 'to2', '--brief', 'b'], { HC_ORCH: 'to1' })
  expect(r.code).toBe(1)
  expect(r.stderr).toContain('--to to2 是编排者')
  expect(r.hc).not.toMatch(/^(run|send)/m)
})

it('refuses --to a terminal outside this repository, and starts nothing', async () => {
  await newTask('D-TO')
  const r = await dispatchInTheRepositoryAsWindowAaaa1111(['D-TO', '--to', 'tnowhere', '--brief', 'b'], { HC_ORCH: 'to1' })
  expect(r.code).toBe(1)
  expect(r.stderr).toContain('--to tnowhere 不是活着的终端')
  expect(r.hc).not.toMatch(/^(run|send)/m)
})

const dispatchedBy = async (key: string, orchestrator: string) => {
  const id = await newTask(key)
  await note(id, block('nawaban-dispatch@2', { worker: key.toLowerCase(), terminal: 't98', accept: 'a', orchestrator, agent: 'claude', model: 'opus' }))
  return id
}

async function fileTerminal(address: string, labels: Record<string, string>, state = 'live', cwd = tmp) {
  await mkdir(join(tmp, 'workers'), { recursive: true })
  await writeFile(join(tmp, 'workers', `${address}.json`), JSON.stringify({ state, name: address, cwd, labels }))
}

const tellAsWorker = (argv: string[], hc: Record<string, string>) => nawabanInTheRepositoryAsWindowAaaa1111('tell', argv, { HC_TERMINAL_ID: 't98', ...hc })
const sent = (hc: string) => hc.match(/^send .*$/gm) ?? []

it('tells the live orchestrator of this repository', async () => {
  const id = await dispatchedBy('T-HERE', 'tgone')
  const r = await tellAsWorker(['T-HERE', '完成 PR #5'], { HC_ORCH: 'to1' })
  expect(r.code).toBe(0)
  expect(sent(r.hc)).toEqual(['send to1 回报：T-HERE 完成 PR #5'])
  expect((await replies(id)).map((m) => m.text)).not.toContainEqual(expect.stringContaining('回报未送达'))
})

it('tells the dispatching orchestrator, not another live orchestrator of this repository', async () => {
  await fileTerminal('tdispatcher', { role: 'orchestrator' }, 'live', repo)
  await dispatchedBy('T-MINE', 'tdispatcher')
  const r = await tellAsWorker(['T-MINE', '完成 PR #8'], { HC_ORCH: 'to1' })
  expect(r.code).toBe(0)
  expect(sent(r.hc)).toEqual(['send tdispatcher 回报：T-MINE 完成 PR #8'])
})

it('tells the new orchestrator of this repository once the one the dispatch recorded is gone', async () => {
  await fileTerminal('tolda', { role: 'orchestrator' }, 'finished')
  await dispatchedBy('T-SWAP', 'tolda')
  const r = await tellAsWorker(['T-SWAP', '受阻，详情在票上'], { HC_ORCH: 'tnewb' })
  expect(r.code).toBe(0)
  expect(sent(r.hc)).toEqual(['send tnewb 回报：T-SWAP 受阻，详情在票上'])
})

it('tells the orchestrator that dispatched from another repository, even though this repository has its own', async () => {
  await fileTerminal('tacross', { role: 'orchestrator' }, 'live', roubao)
  await dispatchedBy('T-ACROSS', 'tacross')
  const r = await tellAsWorker(['T-ACROSS', '完成 PR #7'], { HC_ORCH: 'to1' })
  expect(r.code).toBe(0)
  expect(sent(r.hc)).toEqual(['send tacross 回报：T-ACROSS 完成 PR #7'])
})

it('tells the orchestrator the dispatch recorded when this repository has none but it lives on, still labelled', async () => {
  await fileTerminal('toutside', { role: 'orchestrator' })
  await dispatchedBy('T-REC', 'toutside')
  const r = await tellAsWorker(['T-REC', '完成 PR #6'], {})
  expect(r.code).toBe(0)
  expect(sent(r.hc)).toEqual(['send toutside 回报：T-REC 完成 PR #6'])
})

it.each([
  { why: 'the recorded orchestrator is no orchestrator any more', key: 'T-UNLABELLED', recorded: 'tdemoted', filed: { labels: {} as Record<string, string>, state: 'live' }, hc: {} as Record<string, string>, says: '没找到活着的编排者' },
  { why: 'the recorded orchestrator is gone', key: 'T-GONE', recorded: 'tclosed', filed: { labels: { role: 'orchestrator' }, state: 'finished' }, hc: {}, says: '没找到活着的编排者' },
  { why: 'hc send fails', key: 'T-SENDFAIL', recorded: 'tgone', filed: null, hc: { HC_ORCH: 'to1', HC_SEND_FAIL: '1' }, says: 'hc send to1 失败' },
])('notes the report on the ticket and exits 0 when $why', async ({ key, recorded, filed, hc, says }) => {
  if (filed) await fileTerminal(recorded, filed.labels, filed.state)
  const id = await dispatchedBy(key, recorded)
  const r = await tellAsWorker([key, '完成 PR #7'], hc)
  expect(r.code).toBe(0)
  expect(r.stderr).toContain(says)
  expect((await replies(id)).at(-1)?.text).toBe('回报未送达：完成 PR #7')
})

it('does not tell its own terminal when that is the orchestrator of another repository', async () => {
  await fileTerminal('t98', { role: 'orchestrator' })
  const id = await dispatchedBy('T-ELSEWHERE', 'tgone')
  const r = await tellAsWorker(['T-ELSEWHERE', '完成 PR #10'], {})
  expect(r.code).toBe(0)
  expect(sent(r.hc)).toEqual([])
  expect((await replies(id)).at(-1)?.text).toBe('回报未送达：完成 PR #10')
})

it('lists a worker in the main checkout by the ticket it holds, and leaves out a terminal there that holds none', async () => {
  await mkdir(join(tmp, 'workers'), { recursive: true })
  for (const [address, name] of [['t95', 'w-main'], ['t94', 'a-shell']]) {
    await writeFile(join(tmp, 'workers', `${address}.json`), JSON.stringify({ state: 'live', name, cwd: repo, labels: {} }))
  }
  const id = await newTask('T-MAIN')
  await note(id, block('nawaban-dispatch@2', { worker: 'w-main', terminal: 't95', accept: 'a', orchestrator: 'to1', agent: 'claude', model: 'opus' }))
  const ls = `,{"address":"t95","state":"live","cwd":"${repo}"},{"address":"t94","state":"live","cwd":"${repo}"}`
  const r = await nawabanInTheRepositoryAsWindowAaaa1111('status', ['--project', 'nawaban'], { HC_ORCH: 'to1', HC_LS_WORKERS: ls })
  expect(r.code).toBe(0)
  expect(r.stdout).toContain('- t95 w-main T-MAIN\n')
  expect(r.stdout).not.toMatch(/^- t94/m)
})

it('refuses to tell about a ticket that does not exist', async () => {
  const r = await tellAsWorker(['T-NOSUCH', '完成 PR #8'], { HC_ORCH: 'to1' })
  expect(r.code).not.toBe(0)
  expect(r.stderr).toContain('没有票 T-NOSUCH')
  expect(sent(r.hc)).toEqual([])
})

it('shows an undelivered report as the progress of the ticket in status', async () => {
  const id = await dispatchedBy('T-SEEN', 'tgone')
  await team.as('cc-aaaa1111').tasks.claim(id, { lease: 3600 })
  expect((await tellAsWorker(['T-SEEN', '完成 PR #9'], {})).code).toBe(0)
  const status = await nawabanInTheRepositoryAsWindowAaaa1111('status', ['--project', 'nawaban'], {})
  expect(status.stdout).toContain('- T-SEEN T-SEEN · 回报未送达：完成 PR #9')
})

it('lists the live workers of this repository with the tickets they hold in status, and leaves the orchestrator out', async () => {
  const worktree = join(tmp, 'repo-w-status')
  await git(repo, 'worktree', 'add', '-q', '-b', 'wt/w-status', worktree, 'main')
  await mkdir(join(tmp, 'workers'), { recursive: true })
  for (const [address, name] of [['t97', 'w-status'], ['t96', 'w-idle']]) {
    await writeFile(join(tmp, 'workers', `${address}.json`), JSON.stringify({ state: 'live', name, cwd: worktree, labels: {} }))
  }
  const id = await newTask('T-HELD')
  await note(id, block('nawaban-dispatch@2', { worker: 'w-status', terminal: 't97', accept: 'a', orchestrator: 'to1', agent: 'claude', model: 'opus' }))
  await note(id, '单测过了，等 CI')
  const ls = `,{"address":"t97","state":"live","cwd":"${worktree}"},{"address":"t96","state":"live","cwd":"${worktree}"}`
  const r = await nawabanInTheRepositoryAsWindowAaaa1111('status', ['--project', 'nawaban'], { HC_ORCH: 'to1', HC_LS_WORKERS: ls })
  expect(r.code).toBe(0)
  expect(r.stdout).toContain('## 活着的 worker 2\n- t97 w-status T-HELD · 单测过了，等 CI\n- t96 w-idle\n')
  expect(r.stdout).not.toMatch(/^- to1/m)
})

it('prints no worker section in status when no worker lives in this repository', async () => {
  const r = await nawabanInTheRepositoryAsWindowAaaa1111('status', ['--project', 'nawaban'], { HC_ORCH: 'to1' })
  expect(r.code).toBe(0)
  expect(r.stdout).not.toContain('活着的 worker')
})


it('records the checks on the ticket for merge to run, and puts them in the brief', async () => {
  const id = await newTask('D-CHK')
  const r = await dispatchInTheRepositoryAsWindowAaaa1111(['D-CHK', '--brief', 'b', '--check', 'pnpm test', '--check', "grep -q 'x' f"], { HC_ORCH: 'to1' })
  expect([r.code, r.stderr]).toEqual([0, ''])
  expect(r.hc).toContain("  grep -q 'x' f")
  expect((await replies(id)).map((m) => m.text)).toContain('验收检查：["pnpm test","grep -q \'x\' f"]')
})

it('refuses --check without a ticket to record it on, and starts nothing', async () => {
  const r = await dispatchInTheRepositoryAsWindowAaaa1111(['--name', 'chk-none', '--brief', 'b', '--accept', 'a', '--check', 'true'], { HC_ORCH: 'to1' })
  expect(r.code).toBe(2)
  expect(r.hc).not.toMatch(/^run/m)
})


async function worktreeChanging(name: string, file: string, committed = true) {
  const worktree = join(tmp, `held-${name}`)
  await git(repo, 'worktree', 'add', '-q', '-b', `held/${name}`, worktree, 'origin/main')
  await mkdir(join(worktree, file, '..'), { recursive: true })
  await writeFile(join(worktree, file), 'changed')
  if (committed) {
    await git(worktree, 'add', '.')
    await git(worktree, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'change')
  }
  return worktree
}

it.each([
  { brief: '改 board/src/dispatch.ts 和 nawaban/cli.py 的路由', paths: ['board/src/dispatch.ts', 'nawaban/cli.py'] },
  { brief: '只动 skills/land/ 下的文档，顺带 GLOSSARY.md', paths: ['skills/land', 'GLOSSARY.md'] },
  { brief: '只改 board/ 下的 CLI，别碰 hooks/', paths: ['board', 'hooks'] },
  { brief: '同线（scripts/gen-diagram.ts、docs/diagrams/hybrid-search*）', paths: ['scripts/gen-diagram.ts', 'docs/diagrams/hybrid-search*'] },
  { brief: '小票：查一下为什么慢', paths: [] },
])('reads the paths a brief names: $paths', ({ brief, paths }) => {
  expect(pathsIn(brief)).toEqual(paths)
})

it('names in a new worker\'s brief the running workers whose changes overlap it, with the tickets they hold, and how to read them', async () => {
  const worktree = await worktreeChanging('peer', 'board/src/peer.ts')
  const hc = await fileTheRunningWorkerAt(worktree)
  const held = (await team.as(null).tasks.create('nawaban', { id: 'PEER-HELD', text: 'PEER-HELD', labels: { key: 'PEER-HELD', terminal: RUNNING_WORKER } })).task.id
  await team.as('cc-bbbb2222').tasks.claim(held, { lease: 3600 })
  await newTask('PEER-NEW')
  const r = await dispatchInTheRepositoryAsWindowAaaa1111(['PEER-NEW', '--brief', '改 board/src/peer.ts'], hc)
  expect([r.code, r.stderr]).toEqual([0, ''])
  expect(r.hc).toContain('先 nawaban show <它的票> 读对方票的最新进展；只读，不给对方发消息；要对方配合的写到对方票上，由编排者转）：\n  hc t99 ')
  expect(r.hc).toMatch(/^ {2}hc t99 .*\bPEER-HELD：board\/src\/peer\.ts\n验收：照票正文的完成标准/m)
})

it('names the ticket a peer holds by its dispatch record when its claim left no terminal label, as a Codex worker\'s does', async () => {
  const worktree = await worktreeChanging('peer-cx', 'board/src/peer-cx.ts')
  const hc = await fileTheRunningWorkerAt(worktree)
  const held = await newTask('PEER-CX')
  await note(held, block('nawaban-dispatch@2', { worker: 'cx', terminal: RUNNING_WORKER, accept: 'a', orchestrator: 'to1', agent: 'codex' }))
  await team.as('cx-cccc3333').tasks.claim(held, { lease: 3600 })
  await newTask('PEER-CX-NEW')
  const r = await dispatchInTheRepositoryAsWindowAaaa1111(['PEER-CX-NEW', '--brief', '改 board/src/peer-cx.ts'], hc)
  expect([r.code, r.stderr]).toEqual([0, ''])
  expect(r.hc).toMatch(/^ {2}hc t99 .*\bPEER-CX：board\/src\/peer-cx\.ts$/m)
})

it('opens a new worker for every dispatch without --to, whoever runs its lane or changes its files', async () => {
  const worktree = await worktreeChanging('fresh', 'board/src/fresh.ts')
  const hc = await fileTheRunningWorkerAt(worktree, 'done')
  const id = await newTask('FR-NEW', `改 board/src/fresh.ts\n\n${CRITERIA}`)
  await note(id, 'lane: fresh')
  const r = await dispatchInTheRepositoryAsWindowAaaa1111(['FR-NEW'], hc)
  expect([r.code, r.stderr]).toEqual([0, ''])
  expect(r.stdout).toMatch(/^✓ 派出 FR-NEW → hc t99（泳道 fresh） · /)
  expect(r.hc).toMatch(/^run --bg/m)
  expect(r.hc).not.toMatch(/^(send|label)/m)
  expect((await team.thread(id)).message.task?.for ?? null).toBeNull()
})

it('reads an extensionless file as a file and a dotted directory as a directory', async () => {
  const worktree = await worktreeChanging('ov-kind', 'hooks/Dockerfile')
  await mkdir(join(worktree, '.github', 'workflows'), { recursive: true })
  await writeFile(join(worktree, '.github', 'workflows', 'check.yml'), 'x')
  const hc = await fileTheRunningWorkerAt(worktree)
  await newTask('OV-FILE')
  await newTask('OV-DIR')
  expect((await dispatchInTheRepositoryAsWindowAaaa1111(['OV-FILE', '--brief', '改 hooks/Dockerfile'], hc)).hc).toMatch(/^ {2}hc t99.*：hooks\/Dockerfile$/m)
  expect((await dispatchInTheRepositoryAsWindowAaaa1111(['OV-DIR', '--brief', '整理 .github/ 下的配置'], hc)).hc).not.toMatch(/^ {2}hc t99/m)
})

const kickoffOf = (hc: string) => hc.slice(hc.indexOf('/pstack:poteto-mode '))

async function pstackInstalledAt(version: string, config = 'claude') {
  const installPath = join(tmp, 'plugins', 'pstack', version)
  await mkdir(join(installPath, 'skills', 'poteto-mode'), { recursive: true })
  await writeFile(join(installPath, 'skills', 'poteto-mode', 'worker.md'), 'rules')
  await mkdir(join(tmp, config, 'plugins'), { recursive: true })
  await writeFile(join(tmp, config, 'plugins', 'installed_plugins.json'), JSON.stringify({ version: 2, plugins: { 'other@m': [{ scope: 'user', installPath: '/other' }], 'pstack@m': [{ scope: 'project', installPath: '/elsewhere' }, { scope: 'user', installPath, version }] } }))
  return join(installPath, 'skills', 'poteto-mode', 'worker.md')
}

it.each(['1.0.0', '2.3.4'])('opens a claude kickoff with the worker.md of the pstack installed now, %s, still under /pstack:poteto-mode', async (version) => {
  const config = `claude-${version}`
  const rules = await pstackInstalledAt(version, config)
  const key = `RD-${version.replaceAll('.', '')}`
  await newTask(key)
  const r = await dispatchInTheRepositoryAsWindowAaaa1111([key], { HC_ORCH: 'to1', CLAUDE_CONFIG_DIR: join(tmp, config) })
  expect([r.code, r.stderr]).toEqual([0, ''])
  expect(kickoffOf(r.hc).split('\n').slice(0, 2)).toEqual([`/pstack:poteto-mode Read ${rules} before anything else.`, expect.stringMatching(new RegExp(`^任务：${key}（`))])
  expect(r.hc).toContain('worker.md 和这份派单冲突时以派单为准')
  expect(r.stdout).not.toContain('worker.md')
})

it('leaves to the decider in the kickoff everything the orchestrator skill lists under ask', async () => {
  const asked = (await readFile(join(import.meta.dirname, '../../skills/orchestrator/SKILL.md'), 'utf8')).match(/^只有决策者能定时用：(.+?)。/m)![1]!
  expect(asked.split('、')).toHaveLength(9)
  await newTask('RD-ASK')
  const r = await dispatchInTheRepositoryAsWindowAaaa1111(['RD-ASK'], { HC_ORCH: 'to1' })
  expect([r.code, r.stderr]).toEqual([0, ''])
  expect(kickoffOf(r.hc)).toContain(`；${asked}要决策者定，`)
})

it.each([
  { why: 'pstack is not installed', key: 'RD-NONE', installed: undefined },
  { why: 'the installed pstack has no worker.md', key: 'RD-GONE', installed: JSON.stringify({ plugins: { 'pstack@m': [{ scope: 'user', installPath: '/nowhere' }] } }) },
  { why: 'installed_plugins.json is broken', key: 'RD-BROKEN', installed: '{' },
])('dispatches without the Read line, and says so, when $why', async ({ key, installed }) => {
  const config = join(tmp, `claude-${key}`)
  await mkdir(join(config, 'plugins'), { recursive: true })
  if (installed) await writeFile(join(config, 'plugins', 'installed_plugins.json'), installed)
  await newTask(key)
  const r = await dispatchInTheRepositoryAsWindowAaaa1111([key], { HC_ORCH: 'to1', CLAUDE_CONFIG_DIR: config })
  expect([r.code, r.stderr]).toEqual([0, ''])
  expect(kickoffOf(r.hc)).toMatch(new RegExp(`^/pstack:poteto-mode 任务：${key}（`))
  expect(r.hc).not.toContain('worker.md')
  expect(r.stdout).toContain('没找到装好的 pstack 的 worker.md')
})

it('gives a Codex worker no Read line and no notice of it', async () => {
  await newTask('RD-CX')
  const r = await dispatchInTheRepositoryAsWindowAaaa1111(['RD-CX', '--agent', 'codex'], { HC_ORCH: 'to1' })
  expect(r.hc + r.stdout).not.toContain('worker.md')
})

async function dispatchedOnceWithWork(key: string, pushed = true) {
  const id = await newTask(key)
  await dispatchInTheRepositoryAsWindowAaaa1111([key], { HC_ORCH: 'to1' })
  const worktree = join(tmp, `repo-${key.toLowerCase()}`)
  await git(worktree, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', `work on ${key}`)
  const tip = (await git(worktree, 'rev-parse', 'HEAD')).stdout.trim()
  if (pushed) await git(worktree, 'push', '-q', 'origin', 'HEAD')
  return { id, worktree, tip, branch: `wt/${key.toLowerCase()}` }
}

const pullRequestFrom = async (branch: string, numberAndState: string) => {
  await mkdir(join(tmp, 'merged'), { recursive: true })
  await writeFile(join(tmp, 'merged', `pr-${branch.replaceAll('/', '_')}`), numberAndState)
}
const dispatchAgain = (key: string, hc: Record<string, string> = {}) => dispatchInTheRepositoryAsWindowAaaa1111([key], { HC_ORCH: 'to1', ...hc })
const headOf = async (worktree: string) => (await git(worktree, 'rev-parse', 'HEAD')).stdout.trim()
const branchOf = async (worktree: string) => (await git(worktree, 'branch', '--show-current')).stdout.trim()

it.each([{ old: 'live', key: 'TK-LIVE' }, { old: 'finished', key: 'TK-DEAD' }])('carries on a branch whose worktree still stands with its worker $old, in a worktree of its own, touching nothing there', async ({ old, key }) => {
  const { worktree, tip, branch } = await dispatchedOnceWithWork(key)
  await writeFile(join(worktree, 'draft.txt'), 'not committed')
  await pullRequestFrom(branch, '9 OPEN')
  await fileTerminal('t99', {}, old, worktree)
  const r = await dispatchAgain(key)
  expect([r.code, r.stderr]).toEqual([0, ''])
  const next = join(tmp, `repo-${key.toLowerCase()}_r2`)
  expect([await headOf(next), await branchOf(next)]).toEqual([tip, `${branch}_r2`])
  expect(r.hc).toContain(`git push origin HEAD:${branch}`)
  expect(r.hc).toContain('接着用 PR #9，不另开')
  expect(r.hc).toContain(`旧工作树 ${worktree} 还在，有没提交的改动`)
  expect([await branchOf(worktree), await headOf(worktree), await readFile(join(worktree, 'draft.txt'), 'utf8')]).toEqual([branch, tip, 'not committed'])
  expect(r.hc).not.toMatch(/^(kill|send)/m)
  expect(r.stdout.includes('旧 worker hc t99 还活着')).toBe(old === 'live')
  expect(r.hc.includes('旧 worker hc t99 还活着')).toBe(old === 'live')
})

it('carries on a local branch whose worktree is gone on that branch, keeping commits never pushed', async () => {
  const { worktree, tip, branch } = await dispatchedOnceWithWork('TK-LOCAL', false)
  await rm(worktree, { recursive: true })
  const r = await dispatchAgain('TK-LOCAL')
  expect([r.code, r.stderr]).toEqual([0, ''])
  expect([await headOf(worktree), await branchOf(worktree)]).toEqual([tip, branch])
  expect(r.hc).not.toContain('旧工作树')
  expect(r.hc).not.toContain('先 git merge')
})

it('carries on a local branch from origin when origin is ahead of it', async () => {
  const { worktree, branch } = await dispatchedOnceWithWork('TK-BEHIND')
  await git(repo, 'worktree', 'remove', worktree)
  await git(repo, 'branch', '-f', branch, `${branch}~1`)
  const ahead = (await git(repo, 'rev-parse', `origin/${branch}`)).stdout.trim()
  await dispatchAgain('TK-BEHIND')
  expect([await headOf(worktree), await branchOf(worktree)]).toEqual([ahead, branch])
})

it('tells the worker to merge origin first when it and the local branch both moved on', async () => {
  const { worktree, tip, branch } = await dispatchedOnceWithWork('TK-FORK')
  await git(worktree, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--amend', '--allow-empty', '-m', 'local only')
  const local = await headOf(worktree)
  const r = await dispatchAgain('TK-FORK')
  expect(await headOf(`${worktree}_r2`)).toBe(local)
  expect(local).not.toBe(tip)
  expect(r.hc).toContain(`先 git merge origin/${branch}`)
})

it('carries on a branch only origin has, with its open pull request', async () => {
  const { worktree, tip, branch } = await dispatchedOnceWithWork('TK-REMOTE')
  await git(repo, 'worktree', 'remove', worktree)
  await git(repo, 'branch', '-D', branch)
  await git(repo, 'update-ref', '-d', `refs/remotes/origin/${branch}`)
  await pullRequestFrom(branch, '12 OPEN')
  const r = await dispatchAgain('TK-REMOTE')
  expect([r.code, r.stderr]).toEqual([0, ''])
  expect([await headOf(worktree), await branchOf(worktree)]).toEqual([tip, branch])
  expect(r.hc).toContain('接着用 PR #12，不另开')
})

it('starts from origin/main once the pull request of the branch has merged', async () => {
  const { worktree, tip, branch } = await dispatchedOnceWithWork('TK-MERGED')
  await git(repo, 'worktree', 'remove', worktree)
  await pullRequestFrom(branch, `14 MERGED ${tip}`)
  const r = await dispatchAgain('TK-MERGED')
  expect(await headOf(`${worktree}_r2`)).toBe((await git(repo, 'rev-parse', 'origin/main')).stdout.trim())
  expect(r.hc).toContain('PR #14 已合')
  expect(r.hc).not.toContain('接着用 PR')
})

it('carries on commits made after the pull request of the branch merged', async () => {
  const { worktree, tip, branch } = await dispatchedOnceWithWork('TK-AFTER')
  await pullRequestFrom(branch, `15 MERGED ${tip}`)
  await git(worktree, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'after the merge')
  const r = await dispatchAgain('TK-AFTER')
  expect(await headOf(`${worktree}_r2`)).toBe(await headOf(worktree))
  expect(r.hc).toContain('没有开着的 PR，自己开')
})

it('leaves a merged branch behind once a later worker started from origin/main', async () => {
  const { worktree, tip, branch } = await dispatchedOnceWithWork('TK-PAST')
  await pullRequestFrom(branch, `18 MERGED ${tip}`)
  await dispatchAgain('TK-PAST')
  const second = `${worktree}_r2`
  await git(second, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'second')
  const r = await dispatchAgain('TK-PAST')
  expect(await headOf(`${worktree}_r3`)).toBe(await headOf(second))
  expect(r.hc).not.toContain('先 git merge')
  expect(r.hc).toContain(`git push origin HEAD:${branch}_r3`)
})

it('takes nothing over from another ticket keyed like the one before a second worktree', async () => {
  const { branch } = await dispatchedOnceWithWork('TW')
  await pullRequestFrom(branch, '17 OPEN')
  await newTask('TW_R2')
  const r = await dispatchAgain('TW_R2')
  expect(await headOf(join(tmp, 'repo-tw_r2'))).toBe((await git(repo, 'rev-parse', 'origin/main')).stdout.trim())
  expect(r.hc).not.toContain('PR #17')
})

it('takes nothing over from the branch a worker kept with --to started on', async () => {
  await dispatchedOnceWithWork('TT-OWN')
  const id = await newTask('TT-KEPT')
  await note(id, block('nawaban-dispatch@2', { worker: 'tt-own', terminal: 't98', accept: 'a', orchestrator: 'to1', agent: 'claude', model: 'opus' }))
  await note(id, '派发 brief：接着做')
  await dispatchAgain('TT-KEPT')
  expect(await headOf(join(tmp, 'repo-tt-kept'))).toBe((await git(repo, 'rev-parse', 'origin/main')).stdout.trim())
})

it('keeps the branch it took over when the new worker fails to start', async () => {
  const { worktree, tip, branch } = await dispatchedOnceWithWork('TK-FAIL', false)
  await git(repo, 'worktree', 'remove', worktree)
  const r = await dispatchAgain('TK-FAIL', { HC_RUN_FAIL: '1' })
  expect(r.code).toBe(1)
  expect(existsSync(worktree)).toBe(false)
  expect((await git(repo, 'rev-parse', branch)).stdout.trim()).toBe(tip)
})

it('carries on from the third worker what the second left, still pushing to the branch of the pull request', async () => {
  const { branch } = await dispatchedOnceWithWork('TK-THIRD')
  await pullRequestFrom(branch, '16 OPEN')
  await dispatchAgain('TK-THIRD')
  const second = join(tmp, 'repo-tk-third_r2')
  await git(second, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'second')
  const r = await dispatchAgain('TK-THIRD')
  expect(await headOf(join(tmp, 'repo-tk-third_r3'))).toBe(await headOf(second))
  expect(r.hc).toContain(`git push origin HEAD:${branch}`)
  expect(r.hc).toContain('接着用 PR #16')
})

it('briefs a ticket dispatched again with what was reported and ruled since, and the worker and branch before it', async () => {
  await newTask('RE-DO')
  await dispatchAgain('RE-DO')
  const noted = (session: string, ...event: string[]) => cliAsWindowOf(session, ['event', 'RE-DO', ...event])
  await noted(WORKER_SESSION, 'note', '早先的进展')
  await noted(WORKER_SESSION, 'note', '已完成：一半 / 卡点：评审说第 2 条没做')
  await noted('aaaa1111-0000', 'note', '编排者：这张返工')
  await noted('aaaa1111-0000', 'note', '派发判断：返工 → 新开')
  await noted(WORKER_SESSION, 'link', 'pr:https://github.com/o/r/pull/9')
  const r = await dispatchAgain('RE-DO')
  expect(r.hc).toContain('上一个 worker：re-do（hc t99），分支 wt/re-do')
  expect(r.hc).toContain('（最新的在最后）：\n早先的进展\n已完成：一半 / 卡点：评审说第 2 条没做\n编排者：这张返工\n照票正文')
  expect((await dispatchAgain('RE-DO')).hc).toContain('上一个 worker：re-do_r2（hc t99），分支 wt/re-do_r2')
})

it('starts a ticket again beside one already keyed like its second worktree', async () => {
  await newTask('FIX')
  await newTask('FIX_R2')
  await dispatchAgain('FIX')
  expect((await dispatchAgain('FIX')).stdout).toContain(join(tmp, 'repo-fix_r3'))
})

it('starts again a ticket whose key is as long as a worker name may be', async () => {
  const key = 'LONG-'.padEnd(32, 'X')
  await newTask(key)
  await dispatchAgain(key)
  const r = await dispatchAgain(key)
  expect([r.code, r.stderr]).toEqual([0, ''])
  expect(r.hc).toContain(`--name ${key.toLowerCase().slice(0, 29)}_r2 --cwd ${join(tmp, `repo-${key.toLowerCase()}_r2`)} `)
})

it('names the branch a running worker took the ticket on with --to, and says when a branch is gone', async () => {
  const id = await newTask('RE-TO')
  await note(id, block('nawaban-dispatch@2', { worker: 'someone', terminal: 't98', accept: 'a', orchestrator: 'to1', agent: 'claude', model: 'opus' }))
  await note(id, '派发 brief：接着做')
  await git(repo, 'branch', 'wt/re-to', 'origin/main')
  expect((await dispatchAgain('RE-TO')).hc).toContain('上一个 worker：someone（hc t98），分支 wt/re-to')
  await dispatchedBy('RE-GONE', 'to1')
  expect((await dispatchAgain('RE-GONE')).hc).toContain('分支 wt/re-gone 已不在')
})

it('says who still holds a ticket dispatched again, and how to hand it back, taking nothing from them', async () => {
  const id = await newTask('RE-HELD')
  await cliAsWindowOf(WORKER_SESSION, ['claim', 'RE-HELD'])
  const r = await dispatchInTheRepositoryAsWindowAaaa1111(['RE-HELD'], { HC_ORCH: 'to1' })
  expect([r.code, r.stderr]).toEqual([0, ''])
  expect(r.stdout).toContain(`nawaban board tasks release ${id} --as cc-bbbb2222`)
  expect((await team.thread(id)).message.task?.claim?.actor).toMatch(/cc-bbbb2222$/)
  await cliAsWindowOf('aaaa1111-0000', ['board', 'tasks', 'release', id, '--as', 'cc-bbbb2222'])
  expect((await claimAs('cccc3333-0000', 'RE-HELD')).code).toBe(0)
})

it('warns, without refusing, once more than 8 workers live in this repository', async () => {
  const worktree = await worktreeChanging('crowd-wt', 'a.txt')
  const ls = (n: number) => Array.from({ length: n }, (_, i) => `,{"address":"tc${i}","state":"live","cwd":"${worktree}"}`).join('')
  const nine = await dispatchInTheRepositoryAsWindowAaaa1111(['--name', 'crowd9', '--brief', 'b', '--accept', 'a'], { HC_ORCH: 'to1', HC_LS_WORKERS: ls(9) })
  expect(nine.code).toBe(0)
  expect(nine.stdout).toContain('本仓库已有 9 个活着的 worker，超过 8 个')
  const eight = await dispatchInTheRepositoryAsWindowAaaa1111(['--name', 'crowd8', '--brief', 'b', '--accept', 'a'], { HC_ORCH: 'to1', HC_LS_WORKERS: ls(8) })
  expect(eight.stdout).not.toContain('活着的 worker')
})


it('builds the worktree in the repository of the ticket project, not the one dispatch runs in', async () => {
  await newTask('D-ELSEWHERE')
  const r = await nawabanInTheRepositoryAsWindowAaaa1111('dispatch', ['D-ELSEWHERE', '--brief', 'b'], { HC_ORCH: 'to1', HC_ORCH_CWD: roubao }, roubao)
  expect([r.code, r.stderr]).toEqual([0, ''])
  expect(existsSync(join(tmp, 'roubao-d-elsewhere'))).toBe(false)
  expect((await git(join(tmp, 'repo-d-elsewhere'), 'remote', 'get-url', 'origin')).stdout.trim()).toBe(join(tmp, 'origin.git'))
})

async function roubaoCarriesItsOwnMergeScript() {
  await mkdir(join(roubao, 'scripts'), { recursive: true })
  await writeFile(join(roubao, 'scripts', 'merge.sh'), '#!/bin/sh\n')
  await git(roubao, 'add', '.')
  await git(roubao, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '--allow-empty', '-qm', 'merge.sh')
  await git(roubao, 'push', '-q', 'origin', 'HEAD:main')
  await writeFile(join(tmp, 'board', 'repos.json'), JSON.stringify({ nawaban: repo, roubao }))
}

it('briefs a ticket of a repository with scripts/merge.sh to merge with it, and one of a repository without to nawaban merge', async () => {
  await roubaoCarriesItsOwnMergeScript()
  await team.as(null).tasks.create('roubao', { id: 'D-ROUBAO', text: `D-ROUBAO\n\n${CRITERIA}`, labels: { key: 'D-ROUBAO' } })
  await newTask('D-NAWABAN')
  const dispatched = async (key: string) => (await dispatchInTheRepositoryAsWindowAaaa1111([key, '--brief', 'b', '--check', 'true'], { HC_ORCH: 'to1' })).hc
  const inRoubao = await dispatched('D-ROUBAO')
  expect(inRoubao).toContain('跑 scripts/merge.sh <PR 号>')
  expect(inRoubao).toContain('nawaban close D-ROUBAO --done')
  expect(inRoubao).not.toContain('跑 nawaban merge')
  expect(inRoubao).not.toContain('nawaban merge 合并前')
  const inNawaban = await dispatched('D-NAWABAN')
  expect(inNawaban).toContain('跑 nawaban merge <PR 号>')
  expect(inNawaban).toContain('nawaban merge 合并前')
  expect(inNawaban).not.toContain('merge.sh')
})

it('prints the same merge command on claim --ready in a worktree whose origin/main is older than the scripts/merge.sh there', async () => {
  await roubaoCarriesItsOwnMergeScript()
  const beforeTheScript = (await git(roubao, 'rev-list', '--max-parents=0', 'HEAD')).stdout.trim()
  await git(roubao, 'update-ref', 'refs/remotes/origin/main', beforeTheScript)
  expect((await nawabanInTheRepositoryAsWindowAaaa1111('create', ['RB-NEXT', '--priority', 'P2', '--title', 'next', '--project', 'roubao-ready'], {})).code).toBe(0)
  await assignToThisWindow('RB-NEXT')
  const r = await nawabanInTheRepositoryAsWindowAaaa1111('claim', ['--ready', '--project', 'roubao-ready'], {}, roubao)
  expect(r.code).toBe(0)
  expect(r.stdout).toContain('跑 scripts/merge.sh <PR 号>')
  expect(r.stdout).not.toContain('跑 nawaban merge')
})

it('refuses a ticket whose project has no repository in repos.json, and starts nothing', async () => {
  const id = (await team.as(null).tasks.create('unlisted', { id: 'D-UNLISTED', text: 'D-UNLISTED', labels: { key: 'D-UNLISTED' } })).task.id
  const r = await dispatchInTheRepositoryAsWindowAaaa1111(['D-UNLISTED', '--brief', 'b'], { HC_ORCH: 'to1' })
  expect(r.code).toBe(1)
  expect(stable(r.stderr, tmp)).toMatchInlineSnapshot(`
    "✗ D-UNLISTED 的项目 unlisted 在 <tmp>/board/repos.json 里没登记 git 仓库，不知道 worktree 建在哪
      在 repos.json 加 "unlisted": "<仓库路径>"
    "
  `)
  expect(r.hc).not.toMatch(/^run/m)
  expect(existsSync(join(tmp, 'repo-d-unlisted'))).toBe(false)
  expect(await replies(id)).toEqual([])
})
