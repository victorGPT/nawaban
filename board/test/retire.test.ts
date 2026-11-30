import { execFile } from 'node:child_process'
import { chmod, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import type { AddressInfo } from 'node:net'
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest'
import { block, board } from '@vercel/board'
import { local } from '@vercel/board/backend-local'
import { registerSchemas } from '../src/schemas.ts'
import { listen, verifier } from '../src/server.ts'

const exec = promisify(execFile)
const CLI = join(import.meta.dirname, '../src/cli.ts')
const SECRET = 'test-secret'
const EMPTY_PROMPT = '⏺ 做完了\n────────\n❯ \n────────\n  opus'
let team: ReturnType<typeof board>
let server: Awaited<ReturnType<typeof listen>>
let url = ''
let tmp = ''
let repo = ''
let terminals = ''
let log = ''

const HC_STAND_IN_KEEPING_EACH_TERMINAL_IN_A_FILE = `#!/usr/bin/env node
const fs = require('node:fs'), path = require('node:path')
const [verb, address] = process.argv.slice(2)
const dir = process.env.HC_TERMINALS
const fileOf = (a) => path.join(dir, a + '.json')
const read = (a) => JSON.parse(fs.readFileSync(fileOf(a), 'utf8'))
fs.appendFileSync(process.env.HC_LOG, process.argv.slice(2).join(' ') + '\\n')
if (verb === 'ls') console.log(JSON.stringify({ terminals: fs.readdirSync(dir).map((f) => read(f.slice(0, -5))).filter((t) => t.state === 'live').map(({ address, cwd, state, name, parent }) => ({ address, cwd, state, name, parent })) }))
else if (verb === 'get') console.log(JSON.stringify(read(address)))
else if (verb === 'read') console.log(read(address).screen)
else if (verb === 'kill') {
  const t = read(address)
  fs.appendFileSync(process.env.HC_LOG, 'worktree at kill: ' + fs.existsSync(t.cwd) + '\\n')
  const failedOnce = path.join(dir, '..', 'kill-failed-once-' + address)
  if (process.env.HC_KILL_FAILS_ONCE === address && !fs.existsSync(failedOnce)) { fs.writeFileSync(failedOnce, ''); console.error('busy'); process.exit(1) }
  if (process.env.HC_KILL_FAIL === address) { console.error('no such terminal'); process.exit(1) }
  if (process.env.HC_KILL_IGNORED !== address) fs.writeFileSync(fileOf(address), JSON.stringify({ ...t, state: 'finished' }))
  if (process.env.HC_KILL_DIRTIES === address) fs.writeFileSync(path.join(t.cwd, 'late.txt'), 'x')
}
`
const GH_STAND_IN_ANSWERING_THE_MERGED_HEAD = '#!/bin/sh\n[ "$1 $2" = "pr list" ] && case "$4" in ${GH_MERGED_BRANCH:-*}) printf %s "$GH_MERGED_HEAD" ;; esac\nexit 0\n'

const git = (cwd: string, ...args: string[]) => exec('git', ['-C', cwd, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args])

beforeAll(async () => {
  server = await listen((request) => team.fetch(request), 0)
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/board`
  team = board({ backend: local({ memory: true }), authenticate: verifier(SECRET, 'victor'), url })
  await registerSchemas(team)
  tmp = await realpath(await mkdtemp(join(tmpdir(), 'nawaban-retire-')))
  for (const [name, script] of [['hc', HC_STAND_IN_KEEPING_EACH_TERMINAL_IN_A_FILE], ['gh', GH_STAND_IN_ANSWERING_THE_MERGED_HEAD]] as const) {
    await writeFile(join(tmp, name), script)
    await chmod(join(tmp, name), 0o755)
  }
  await exec('git', ['init', '-q', '--bare', '-b', 'main', join(tmp, 'origin.git')])
  repo = join(tmp, 'repo')
  await exec('git', ['clone', '-q', join(tmp, 'origin.git'), repo])
  await git(repo, 'commit', '-q', '--allow-empty', '-m', 'init')
  await git(repo, 'push', '-q', '-u', 'origin', 'HEAD:main')
})
afterAll(() => server.close())
beforeEach(async () => {
  terminals = join(tmp, `terminals-${Math.random()}`)
  log = join(tmp, `hc-${Math.random()}.log`)
  await mkdir(terminals)
})

const file = (address: string, terminal: object) => writeFile(join(terminals, `${address}.json`), JSON.stringify({ address, state: 'live', screen: EMPTY_PROMPT, ...terminal }))

async function worktreeOf(name: string) {
  const path = join(tmp, `repo-${name}`)
  await git(repo, 'worktree', 'add', '-q', '-b', `wt/${name}`, path, 'main')
  return path
}

async function worker(address: string, name: string, over: object = {}) {
  const cwd = await worktreeOf(name)
  await file(address, { name, cwd, argv: ['env', 'A=b', 'claude', '--model', 'opus', `/pstack:poteto-mode Read /p/worker.md before anything else.\n任务：${name.toUpperCase()}（nawaban show`], status: { state: 'done' }, labels: { 'revive.agent': 'claude', 'revive.session': `${address}aaaaaaa-0000` }, ...over })
  return cwd
}
const profileOf = (address: string) => `cc-${`${address}aaaaaaa`.slice(0, 8)}`

const newTask = async (key: string) => (await team.as(null).tasks.create('repo', { id: key, text: key, labels: { key } })).task.id
const dispatchedTo = (id: string, terminal: string) => team.as('cc-orch0000').reply(id, block('nawaban-dispatch@2', { worker: 'w', terminal, accept: 'a', orchestrator: 'to1', agent: 'claude' }))
const ticketOf = async (key: string, terminal: string) => {
  const id = await newTask(key)
  await dispatchedTo(id, terminal)
  return id
}
const claimAs = (id: string, as: string) => team.as(as).tasks.claim(id, { lease: 3600 })
const closed = async (key: string, terminal: string) => {
  const id = await ticketOf(key, terminal)
  await (await claimAs(id, profileOf(terminal))).complete()
  return id
}

async function retire(args: string[] = [], extra: Record<string, string> = {}) {
  const env: NodeJS.ProcessEnv = { ...process.env, PATH: `${tmp}:${process.env.PATH}`, BOARD_URL: url, BOARD_TOKEN: SECRET, XDG_CONFIG_HOME: tmp, NAWABAN_BOARD_DIR: join(tmp, 'board'), CLAUDE_CODE_SESSION_ID: 'orch0000-0000', HC_TERMINAL_ID: 'to1', HC_TERMINALS: terminals, HC_LOG: log, GH_MERGED_HEAD: '', ...extra }
  delete env.NAWABAN_BOARD_PORT
  const r = await exec('node', [CLI, 'retire', ...args], { cwd: repo, env }).then(
    (ok) => ({ code: 0, ...ok }),
    (error) => ({ code: error.code as number, stdout: error.stdout as string, stderr: error.stderr as string }),
  )
  return { ...r, hc: existsSync(log) ? await readFile(log, 'utf8') : '' }
}
const reasonFor = (out: string, address: string) => {
  const at = out.indexOf('不收')
  return at < 0 ? '' : (out.slice(at).split('\n').find((l) => l.trim().startsWith(`${address} `)) ?? '')
}
const willRetire = (out: string, address: string) => (out.split('不收')[0] ?? '').split('\n').some((l) => l.trim().startsWith(`${address} `))
const killed = (hc: string) => [...hc.matchAll(/^kill (\S+)/gm)].map((m) => m[1])
const lastNote = async (id: string) => (await team.thread(id)).replies.at(-1)?.text ?? ''

it('lists what it would close and why it leaves the rest, closing nothing unless told', async () => {
  const cwd = await worker('t1', 'list-done')
  await closed('LIST-DONE', 't1')
  const r = await retire()
  expect([r.code, r.stderr]).toEqual([0, ''])
  expect(willRetire(r.stdout, 't1')).toBe(true)
  expect(killed(r.hc)).toEqual([])
  expect(existsSync(cwd)).toBe(true)
})

it('closes the window first and only then removes the worktree, however the work ended: merged, canceled, returned, passed on, or never on a ticket', async () => {
  const merged = await closed('E-MERGED', 't11')
  const canceled = await ticketOf('E-CANCELED', 't12')
  await team.as(null).tasks.cancel(canceled, 'no')
  const passed = await ticketOf('E-PASSED', 't13')
  await claimAs(passed, 'cc-someone1')
  const returned = await ticketOf('E-RETURNED', 't14')
  await (await claimAs(returned, profileOf('t14'))).release()
  const cwds = [await worker('t11', 'e-merged'), await worker('t12', 'e-canceled'), await worker('t13', 'e-passed'), await worker('t14', 'e-returned'), await worker('t15', 'nightly')]
  const r = await retire(['--yes'])
  expect([r.code, r.stderr]).toEqual([0, ''])
  expect(killed(r.hc).sort()).toEqual(['t11', 't12', 't13', 't14', 't15'])
  expect(r.hc).not.toContain('worktree at kill: false')
  expect(cwds.filter((c) => existsSync(c))).toEqual([])
  expect(await lastNote(merged)).toContain('t11')
})

it('retires a squash-merged worker whose remote branch is gone, by the head its merged pull request recorded', async () => {
  const cwd = await worker('t16', 'squashed')
  await git(cwd, 'commit', '-q', '--allow-empty', '-m', 'work')
  const head = (await git(cwd, 'rev-parse', 'HEAD')).stdout.trim()
  expect(reasonFor((await retire()).stdout, 't16')).toContain('没推')
  expect(willRetire((await retire([], { GH_MERGED_HEAD: head })).stdout, 't16')).toBe(true)
})

it('retires a squash-merged worker started afresh on its ticket, by the pull request of the branch it pushed to', async () => {
  const cwd = await worker('t1r2', 'squashed_r2')
  await git(cwd, 'commit', '-q', '--allow-empty', '-m', 'work')
  const head = (await git(cwd, 'rev-parse', 'HEAD')).stdout.trim()
  expect(reasonFor((await retire()).stdout, 't1r2')).toContain('没推')
  expect(willRetire((await retire([], { GH_MERGED_HEAD: head, GH_MERGED_BRANCH: 'wt/squashed' })).stdout, 't1r2')).toBe(true)
})

it('reads an empty Codex box under its placeholder, footer and all', async () => {
  await worker('t19', 'codexbox', { screen: '做完了\n\n› Ask Codex to do anything\n\n  GPT · repo\n  ← for agents\n' })
  expect(willRetire((await retire()).stdout, 't19')).toBe(true)
})

it('takes a worker by its name as by its address', async () => {
  await worker('t18', 'named')
  await file('t18', { ...JSON.parse(await readFile(join(terminals, 't18.json'), 'utf8')), address: 't18' })
  await writeFile(join(terminals, 'named.json'), await readFile(join(terminals, 't18.json'), 'utf8'))
  const r = await retire(['named'])
  expect(willRetire(r.stdout, 't18'), r.stdout).toBe(true)
})

it('closes only the window when the worktree is already gone', async () => {
  const cwd = await worker('t17', 'gone')
  await git(repo, 'worktree', 'remove', cwd)
  const r = await retire(['--yes'])
  expect([r.code, r.stderr]).toEqual([0, ''])
  expect(killed(r.hc)).toEqual(['t17'])
})

const KEPT: [string, object, (cwd: string, address: string, name: string) => Promise<unknown>, string][] = [
  ['unpushed commits', {}, (cwd) => git(cwd, 'commit', '-q', '--allow-empty', '-m', 'mine'), '没推'],
  ['uncommitted changes', {}, (cwd) => writeFile(join(cwd, 'a.txt'), 'x'), '没提交'],
  ['a draft in the input box', { screen: '────\n❯ 等我想一下\n────\n' }, async () => {}, '输入框'],
  ['a draft under an empty first line', { screen: '────\n❯ \n  第二行\n────\n' }, async () => {}, '输入框'],
  ['a draft under blank lines in the box', { screen: '────\n❯ \n\n  尚未发送的草稿\n────\n' }, async () => {}, '输入框'],
  ['a Codex draft whose blank line looks like the footer gap', { screen: '› \n\n  尚未发送\n\n  GPT · repo\n' }, async () => {}, '输入框'],
  ['an input box nobody can see', { screen: 'compacting' }, async () => {}, '输入框'],
  ['a question on the screen', { screen: '❯ 1. Yes\n  2. No\n' }, async () => {}, '输入框'],
  ['a run in progress', { status: { state: 'working' } }, async () => {}, '在跑'],
  ['waiting on a prompt it blocked on', { status: { state: 'blocked' } }, async () => {}, 'blocked'],
  ['no status to go by', { status: null }, async () => {}, '状态'],
  ['a background task', { records: { b1: { state: 'working' } } }, async () => {}, '后台'],
  ['a ticket it still holds', {}, async (_c, a, n) => claimAs(await ticketOf(n.toUpperCase(), a), profileOf(a)), '还持'],
  ['a ticket kept for it', {}, async (_c, a, n) => { const id = await newTask(n.toUpperCase()); await team.as(null).tasks.assign(id, `board:client+${profileOf(a)}`) }, '排给它'],
  ['a ticket it was dispatched and never claimed', {}, (_c, a, n) => ticketOf(n.toUpperCase(), a), '没认领'],
  ['a ticket waiting on the decision maker', {}, async (_c, a, n) => { const id = await ticketOf(n.toUpperCase(), a); await (await claimAs(id, profileOf(a))).block('要定', { kind: 'needs_input' }) }, '等决策者'],
  ['another live terminal in the same worktree', {}, (cwd, a) => file(`${a}x`, { cwd, argv: ['/bin/zsh', '-l'] }), '还有别的终端'],
  ['another terminal that moved into its worktree later', {}, (cwd, a) => file(`${a}z`, { cwd: repo, argv: ['/bin/zsh', '-l'], foreground: { cwd } }), '还有别的终端'],
  ['a live terminal it started', {}, (_c, a) => file(`${a}y`, { cwd: tmp, parent: a, argv: ['python3', 'serve.py'] }), '它起的'],
]
it.each(KEPT.map((k, i) => [...k, `t2${i}`] as const))('leaves a worker with %s, and says so', async (what, over, make, why, address) => {
  const name = `kept-${address}`
  const cwd = await worker(address, name, over)
  await make(cwd, address, name)
  const r = await retire(['--yes'])
  expect(r.stderr).toBe('')
  expect(reasonFor(r.stdout, address), r.stdout).toContain(why)
  expect(killed(r.hc)).not.toContain(address)
  expect(existsSync(cwd)).toBe(true)
})

it('never closes what dispatch did not start: an orchestrator, a person’s agent in the main checkout or in a worktree, a resident service, a shell', async () => {
  const theirs = await worktreeOf('theirs')
  await worker('t30', 'orch', { labels: { role: 'orchestrator' } })
  await file('t1qr', { cwd: repo, argv: ['/bin/zsh', '-l'], status: { state: 'done' }, labels: { 'revive.agent': 'claude' }, name: null })
  await file('t6p', { cwd: tmp, argv: ['python3', 'serve.py'], name: 'novel-review', status: null })
  await file('t7y', { cwd: tmp, argv: ['python3', 'serve.py'], name: 'novel-pack', parent: 't7w', status: null })
  await file('t1py', { cwd: theirs, argv: ['/bin/zsh', '-l'], status: null })
  await file('t31', { cwd: theirs, argv: ['claude', '--resume', 'x'], status: { state: 'done' }, name: null })
  await file('t32', { cwd: repo, argv: ['claude', '--resume', 'x'], status: { state: 'done' }, name: 'plan', parent: 't30' })
  const r = await retire(['--yes'])
  expect([r.code, r.stderr]).toEqual([0, ''])
  expect(killed(r.hc)).toEqual([])
  for (const a of ['t30', 't1qr', 't6p', 't7y', 't1py', 't31', 't32']) expect(reasonFor(r.stdout, a)).not.toBe('')
  expect(existsSync(theirs)).toBe(true)
})

it('stops at the first window it cannot confirm closed, leaving its worktree and everything after it, with the reason on the ticket', async () => {
  for (const [how, env] of [['fails', { HC_KILL_FAIL: 't41' }], ['is ignored', { HC_KILL_IGNORED: 't41' }]] as const) {
    const suffix = how === 'fails' ? 'a' : 'b'
    const first = await worker('t41', `stop-${suffix}1`)
    const second = await worker('t42', `stop-${suffix}2`)
    const id = await closed(`STOP-${suffix.toUpperCase()}1`, 't41')
    const r = await retire(['--yes'], env)
    expect(r.code).toBe(1)
    expect(r.stderr).toContain('t41')
    expect(killed(r.hc)).toEqual(['t41'])
    expect([existsSync(first), existsSync(second)]).toEqual([true, true])
    expect(await lastNote(id)).toContain('retire: 没收 t41')
    await rm(join(terminals, 't42.json'))
    await rm(log)
  }
}, 40_000)

it('keeps a worktree that turned dirty while its window closed', async () => {
  const cwd = await worker('t43', 'late')
  const r = await retire(['--yes'], { HC_KILL_DIRTIES: 't43' })
  expect(r.code).toBe(1)
  expect(existsSync(join(cwd, 'late.txt'))).toBe(true)
})

const turns = async (address: string, over: object, ms: number) => {
  await new Promise((wake) => setTimeout(wake, ms))
  await file(address, { ...JSON.parse(await readFile(join(terminals, `${address}.json`), 'utf8')), ...over })
}

it.each([
  ['was running', { status: { state: 'working' } }, { status: { state: 'done' } }],
  ['reported no status', { status: null }, { status: { state: 'idle' } }],
  ['hid its input box', { screen: 'compacting' }, { screen: EMPTY_PROMPT }],
])('retires by itself a worker that %s when it looked first, once that passes', async (what, before, after) => {
  const address = `t5${what.length}`
  const cwd = await worker(address, `later-${what.length}`, before)
  const [r] = await Promise.all([retire([address, '--yes', '--wait', '60s']), turns(address, after, 3_000)])
  expect([r.code, r.stderr]).toEqual([0, ''])
  expect(killed(r.hc)).toEqual([address])
  expect(existsSync(cwd)).toBe(false)
}, 90_000)

it('kills again a window whose first kill failed, having looked at it again', async () => {
  const cwd = await worker('t56', 'kill-once')
  const r = await retire(['t56', '--yes', '--wait', '60s'], { HC_KILL_FAILS_ONCE: 't56' })
  expect([r.code, r.stderr]).toEqual([0, ''])
  expect(killed(r.hc)).toEqual(['t56', 't56'])
  expect(existsSync(cwd)).toBe(false)
}, 90_000)

it('looks again when the board fails to answer, until it does', async () => {
  let refusals = 3
  const busy = await listen((request) => (refusals-- > 0 ? Promise.resolve(new Response('busy', { status: 503 })) : team.fetch(request)), 0)
  const cwd = await worker('t57', 'board-busy')
  const r = await retire(['t57', '--yes', '--wait', '60s'], { BOARD_URL: `http://127.0.0.1:${(busy.address() as AddressInfo).port}/api/board` })
  busy.close()
  expect([r.code, r.stderr]).toEqual([0, ''])
  expect(refusals).toBeLessThan(0)
  expect(existsSync(cwd)).toBe(false)
}, 90_000)

it('does not wait for a reason that stays', async () => {
  await worker('t67', 'stays', { screen: '────\n❯ 等我想一下\n────\n' })
  const began = Date.now()
  expect(reasonFor((await retire(['--yes', '--wait', '10m'])).stdout, 't67')).toContain('输入框')
  expect(Date.now() - began).toBeLessThan(60_000)
}, 90_000)

it('gives up on a board that never answers', async () => {
  const silent = await listen(() => new Promise<Response>(() => {}), 0)
  const cwd = await worker('t68', 'board-silent')
  const r = await retire(['t68', '--yes', '--wait', '1s'], { BOARD_URL: `http://127.0.0.1:${(silent.address() as AddressInfo).port}/api/board` })
  silent.closeAllConnections()
  silent.close()
  expect(r.code).toBe(1)
  expect(killed(r.hc)).toEqual([])
  expect(existsSync(cwd)).toBe(true)
}, 150_000)

it('waits no longer than it was told for all the windows together, not that long for each', async () => {
  for (const address of ['t91', 't92', 't93']) await worker(address, `busy-${address}`, { status: { state: 'working' } })
  const started = Date.now()
  const r = await retire(['--wait', '4s'])
  const waited = Date.now() - started
  expect(r.stdout).toMatch(/不收 3 个/)
  expect(waited).toBeGreaterThanOrEqual(4_000)
  expect(waited).toBeLessThan(10_000)
})
