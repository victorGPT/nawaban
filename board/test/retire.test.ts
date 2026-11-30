import { execFile } from 'node:child_process'
import { chmod, mkdir, mkdtemp, readFile, realpath, rm, stat, symlink, writeFile } from 'node:fs/promises'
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
import { retireDueInEveryRepository } from '../src/patrol.ts'

const exec = promisify(execFile)
const CLI = join(import.meta.dirname, '../src/cli.ts')
const SECRET = 'test-secret'
const EMPTY_PROMPT = '⏺ 做完了\n────────\n❯ \n────────\n  opus'
let team: ReturnType<typeof board>
let thisMachinesUser: ReturnType<typeof board>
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
else if (verb === 'get') {
  const t = read(address)
  console.log(JSON.stringify(t))
  if (t.pidAfterTheLook && fs.readFileSync(process.env.HC_LOG, 'utf8').split('get ' + address + ' --json\\n').length > 4) fs.writeFileSync(fileOf(address), JSON.stringify({ ...t, pid: t.pidAfterTheLook }))
}
else if (verb === 'read') console.log(read(address).screen)
else if (verb === 'attach') process.stdout.write(read(process.argv[4]).paint ?? '')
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
const LSOF_STAND_IN = '#!/bin/sh\nprintf "p1\\nfcwd\\nn/\\n"\n[ -z "$LSOF_INSIDE" ] || printf "p4242\\nfcwd\\nn%s/sub\\n" "$LSOF_INSIDE"\n'
const GH_STAND_IN_ANSWERING_THE_MERGED_HEAD = '#!/bin/sh\n[ "$1 $2 $3 $4" = "pr list --state all" ] && { [ "$GH_PULLS" = unread ] && exit 1; printf %s "${GH_PULLS:-[]}"; exit 0; }\n[ "$1 $2" = "pr list" ] && case "$4" in ${GH_MERGED_BRANCH:-*}) printf %s "$GH_MERGED_HEAD" ;; esac\nexit 0\n'

const git = (cwd: string, ...args: string[]) => exec('git', ['-C', cwd, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args])

beforeAll(async () => {
  server = await listen((request) => team.fetch(request), 0)
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/board`
  team = board({ backend: local({ memory: true }), authenticate: verifier(SECRET, 'victor'), url })
  await registerSchemas(team)
  Object.assign(process.env, { BOARD_URL: url, BOARD_TOKEN: SECRET })
  thisMachinesUser = board()
  tmp = await realpath(await mkdtemp(join(tmpdir(), 'nawaban-retire-')))
  for (const [name, script] of [['hc', HC_STAND_IN_KEEPING_EACH_TERMINAL_IN_A_FILE], ['gh', GH_STAND_IN_ANSWERING_THE_MERGED_HEAD], ['lsof', LSOF_STAND_IN]] as const) {
    await writeFile(join(tmp, name), script)
    await chmod(join(tmp, name), 0o755)
  }
  await exec('git', ['init', '-q', '--bare', '-b', 'main', join(tmp, 'origin.git')])
  repo = join(tmp, 'repo')
  await exec('git', ['clone', '-q', join(tmp, 'origin.git'), repo])
  await git(repo, 'commit', '-q', '--allow-empty', '-m', 'init')
  await git(repo, 'push', '-q', '-u', 'origin', 'HEAD:main')
  await writeFile(join(repo, '.git/info/exclude'), 'node_modules\n.next/\ndist\n__pycache__/\n.venv/\n.husky/_/\n.env\n.local/\nreports/\n*.log\n')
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
const dispatchedTo = (id: string, terminal: string, worker = 'w', by = thisMachinesUser) => by.as('cc-orch0000').reply(id, block('nawaban-dispatch@2', { worker, terminal, accept: 'a', orchestrator: 'to1', agent: 'claude' }))
const ticketOf = async (key: string, terminal: string) => {
  const id = await newTask(key)
  await dispatchedTo(id, terminal, key.toLowerCase())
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

const paintOf = (name: string) => readFile(join(import.meta.dirname, 'fixtures/input-box', name + '.paint'), 'utf8')
const boxHolding = (words: string) => ({ screen: '────\n❯ ' + words + '\n────\n  opus' })

it('retires a worker whose box holds only a suggestion, and leaves one with the same words typed or with no styles to go by', async () => {
  const words = '给 dispatch.ts:433 的派单文本另开一张票'
  const suggestion = (await paintOf('suggestion')).replace('\x1b[2m看 README', '\x1b[2m' + words)
  await worker('t70', 'ghost', { ...boxHolding(words), paint: suggestion })
  await worker('t71', 'typed', { ...boxHolding(words), paint: (await paintOf('typed')).replace('等我想一下再说', words) })
  await worker('t72', 'no-styles', boxHolding(words))
  const r = await retire(['--yes'])
  expect(killed(r.hc)).toEqual(['t70'])
  for (const a of ['t71', 't72']) expect(reasonFor(r.stdout, a)).toContain('--discard-draft')
})

it('closes a window with typed words when told to let them go by name, and only by name', async () => {
  await worker('t73', 'let-go', boxHolding('等我想一下'))
  expect((await retire(['--yes', '--discard-draft'])).code).toBe(2)
  expect(killed((await retire(['t73', '--yes', '--discard-draft'])).hc)).toEqual(['t73'])
})

it('never kills a terminal whose program is no longer the one it looked at', async () => {
  await worker('t74', 'other-pid', { pid: 1, pidAfterTheLook: 2 })
  const r = await retire(['t74', '--yes'])
  expect([r.code, killed(r.hc)]).toEqual([1, []])
})

const due = async (extra: Record<string, string> = {}) => retire(['--due', '--yes'], extra)
const owedFor = (out: string, at: string) => (out.split('该收没收')[1] ?? '').split('\n').find((l) => l.trim().startsWith(at)) ?? ''
const status = (args = ['--project', 'repo'], cwd = repo) =>
  exec('node', [CLI, 'status', ...args], { cwd, env: { ...process.env, PATH: tmp + ':' + process.env.PATH, BOARD_URL: url, BOARD_TOKEN: SECRET, NAWABAN_BOARD_DIR: join(tmp, 'board'), HC_TERMINALS: terminals, HC_LOG: log } })

async function forgetOwedBut(...kept: string[]) {
  const path = join(tmp, 'board', 'retire-owed.json')
  const owed = JSON.parse(await readFile(path, 'utf8'))
  owed[repo].items = owed[repo].items.filter((o: { at: string }) => kept.includes(o.at))
  await writeFile(path, JSON.stringify(owed))
}

it('closes by itself only what its ticket says is over: closed, merged, clean and idle', async () => {
  const over = await worker('t80', 'due-over')
  await closed('DUE-OVER', 't80')
  const noTicket = await worker('t81', 'due-noticket')
  const unmerged = await worker('t82', 'due-unmerged')
  await closed('DUE-UNMERGED', 't82')
  await git(unmerged, 'commit', '-q', '--allow-empty', '-m', 'work')
  await git(unmerged, 'push', '-q', 'origin', 'HEAD')
  const r = await due()
  expect([r.code, r.stderr]).toEqual([0, ''])
  expect(killed(r.hc)).toEqual(['t80'])
  expect([over, noTicket, unmerged].map((p) => existsSync(p))).toEqual([false, true, true])
  expect(owedFor(r.stdout, 't82')).toContain('PR 没合')
  expect(owedFor(r.stdout, 't81')).toBe('')
})

it('leaves one with work uncommitted, unpushed, a ticket held, or a run going, and status says which and for how long', async () => {
  const dirty = await worker('t83', 'due-dirty')
  await writeFile(join(dirty, 'a.txt'), 'x')
  const ahead = await worker('t84', 'due-ahead')
  await git(ahead, 'commit', '-q', '--allow-empty', '-m', 'mine')
  await worker('t85', 'due-holds')
  await worker('t86', 'due-runs', { status: { state: 'working' } })
  for (const [k, t] of [['DUE-DIRTY', 't83'], ['DUE-AHEAD', 't84'], ['DUE-HOLDS', 't85'], ['DUE-RUNS', 't86']] as const) await closed(k, t)
  await claimAs(await newTask('DUE-OTHER'), profileOf('t85'))
  const r = await due()
  expect(killed(r.hc)).toEqual([])
  await forgetOwedBut('t83', 't84', 't85', 't86')
  const { stdout } = await status()
  for (const [a, why] of [['t83', '没提交'], ['t84', '没推'], ['t85', '还持 DUE-OTHER'], ['t86', '在跑']] as const) expect(stdout).toMatch(new RegExp('^- ' + a + ' .*等了 0 分钟：.*' + why, 'm'))
  expect((await status([], tmp)).stdout).toMatch(/^- t83 .*没提交/m)
  await rm(join(dirty, 'a.txt'))
  const later = await due()
  expect(killed(later.hc)).toEqual(['t83'])
  expect(owedFor(later.stdout, 't83')).toBe('')
}, 60_000)

it('stops trying by itself after as many tries on one reason as it is allowed, still listing it', async () => {
  const cwd = await worker('t87', 'due-cap')
  await writeFile(join(cwd, 'a.txt'), 'x')
  await closed('DUE-CAP', 't87')
  await due()
  const path = join(tmp, 'board', 'retire-owed.json')
  const owed = JSON.parse(await readFile(path, 'utf8'))
  for (const o of owed[repo].items) if (o.at === 't87') o.tries = 100
  await writeFile(path, JSON.stringify(owed))
  await rm(join(cwd, 'a.txt'))
  const r = await due()
  expect(killed(r.hc)).toEqual([])
  await forgetOwedBut('t87')
  expect((await status()).stdout).toMatch(/^- t87 .*试满 100 次不再自动试/m)
}, 60_000)

it('removes a worktree whose window is gone once its ticket is closed, its pull request merged and nothing in it would be lost', async () => {
  const gone = await worktreeOf('wl-gone')
  await closed('WL-GONE', 't990')
  await git(gone, 'commit', '-q', '--allow-empty', '-m', 'squashed')
  const head = (await git(gone, 'rev-parse', 'HEAD')).stdout.trim()
  const open = await worktreeOf('wl-open')
  await ticketOf('WL-OPEN', 't991')
  const unknown = await worktreeOf('wl-unknown')
  const dirty = await worktreeOf('wl-dirty')
  await closed('WL-DIRTY', 't992')
  await writeFile(join(dirty, 'a.txt'), 'x')
  const unmerged = await worktreeOf('wl-unmerged')
  await closed('WL-UNMERGED', 't993')
  await git(unmerged, 'commit', '-q', '--allow-empty', '-m', 'work')
  await git(unmerged, 'push', '-q', 'origin', 'HEAD')
  const busy = await worktreeOf('wl-busy')
  await closed('WL-BUSY', 't994')
  const r = await due({ GH_MERGED_HEAD: head, GH_MERGED_BRANCH: 'wt/wl-gone', LSOF_INSIDE: busy })
  expect([r.code, r.stderr]).toEqual([0, ''])
  expect([gone, open, unknown, dirty, unmerged, busy].map((p) => existsSync(p))).toEqual([false, true, true, true, true, true])
  for (const [p, why] of [[unknown, '认不出它的票'], [dirty, '没提交'], [unmerged, 'PR 没合'], [busy, 'pid 4242']] as const) expect(owedFor(r.stdout, p)).toContain(why)
  expect(owedFor(r.stdout, open)).toBe('')
  expect((await retire()).stdout).toContain(busy + '：将删')
}, 60_000)

async function asServeRunsIt(boardUrl: string) {
  const dir = join(tmp, 'board-of-serve')
  await mkdir(dir, { recursive: true })
  await writeFile(join(dir, 'repos.json'), JSON.stringify({ repo }))
  const before = { ...process.env }
  const said: string[] = []
  Object.assign(process.env, { PATH: tmp + ':' + process.env.PATH, BOARD_URL: 'http://127.0.0.1:1/api/board', BOARD_TOKEN: SECRET, HC_TERMINALS: terminals, HC_LOG: log, GH_MERGED_HEAD: '' })
  delete process.env.NAWABAN_BOARD_PORT
  await retireDueInEveryRepository(dir, boardUrl, (line) => said.push(line))
  for (const name of Object.keys(process.env)) if (!(name in before)) delete process.env[name]
  Object.assign(process.env, before)
  return said.join('\n')
}

it('is run by serve on its own board for every repository, saying what it closed, and leaves the next round to try again when the board is down', async () => {
  const cwd = await worker('t88', 'due-serve')
  await closed('DUE-SERVE', 't88')
  expect(await asServeRunsIt('http://127.0.0.1:1/api/board')).toContain('下一轮再试')
  expect(existsSync(cwd)).toBe(true)
  expect(await asServeRunsIt(url)).toContain('t88')
  expect(existsSync(cwd)).toBe(false)
}, 60_000)

it('reads the tickets once however many worktrees have no window', async () => {
  let asked = 0
  const counting = await listen((request) => (asked++, team.fetch(request)), 0)
  const boardUrl = { BOARD_URL: 'http://127.0.0.1:' + (counting.address() as AddressInfo).port + '/api/board' }
  for (let n = 0; n < 12; n++) await worktreeOf(`many-${n}`)
  const r = await retire([], boardUrl)
  counting.close()
  expect(r.stdout).toContain('认不出它的票')
  expect(asked).toBeLessThan(12)
}, 60_000)

async function put(dir: string, files: Record<string, string>) {
  for (const [path, text] of Object.entries(files)) {
    await mkdir(join(dir, path, '..'), { recursive: true })
    await writeFile(join(dir, path), text)
  }
}
const KEEPABLE = { '.env': 'SECRET=1', 'reports/deep/a.png': 'png', 'run.log': 'line' }
const INSTALLED_OR_CACHED = { 'node_modules/a/index.js': 'x', 'web/node_modules/b.log': 'x', '.next/c': 'x', 'web/dist/d.js': 'x', 'py/__pycache__/e.pyc': 'x', '.venv/bin/f': 'x', '.husky/_/h': 'x' }

it('closes the window but leaves a worktree holding ignored files it cannot rule out, naming them and not what they say, and lists it as owed', async () => {
  const keeps = await worker('t100', 'keep-win')
  await put(keeps, { ...KEEPABLE, ...INSTALLED_OR_CACHED })
  const id = await closed('KEEP-WIN', 't100')
  const clean = await worker('t101', 'keep-clean')
  await put(clean, INSTALLED_OR_CACHED)
  await closed('KEEP-CLEAN', 't101')
  const r = await due()
  expect([r.code, r.stderr]).toEqual([0, ''])
  expect(killed(r.hc).sort()).toEqual(['t100', 't101'])
  expect([keeps, clean].map((p) => existsSync(p))).toEqual([true, false])
  for (const name of Object.keys(KEEPABLE)) expect(owedFor(r.stdout, keeps)).toContain(name)
  expect(owedFor(r.stdout, keeps)).not.toMatch(/node_modules|dist|SECRET/)
  expect(await lastNote(id)).toContain('.env')
  expect(JSON.parse((await status(['--project', 'repo', '--json'])).stdout).notRetired).toContainEqual(expect.objectContaining({ at: keeps, reason: expect.stringContaining('run.log') }))
  expect(owedFor((await due()).stdout, keeps)).toContain('.env')
}, 60_000)

it('goes on to the next window when one worktree is left for its ignored files', async () => {
  const keeps = await worker('t102', 'keep-bare')
  await put(keeps, KEEPABLE)
  const next = await worker('t103', 'keep-bare-next')
  expect(reasonFor((await retire()).stdout, 't102')).toBe('')
  expect((await retire()).stdout).toMatch(/t102 .*worktree 留着.*\.env/)
  const r = await retire(['t102', 't103', '--yes'])
  expect([r.code, r.stderr]).toEqual([0, ''])
  expect(killed(r.hc)).toEqual(['t102', 't103'])
  expect([keeps, next].map((p) => existsSync(p))).toEqual([true, false])
}, 60_000)

it('counts a plain file or a named directory outside the list as worth keeping, and a linked node_modules as not', async () => {
  const plain = await worktreeOf('keep-plain')
  await put(plain, { dist: 'not a directory' })
  const local = await worktreeOf('keep-local')
  await put(local, { '.local/shots/a.png': 'x', '.local/node_modules/b': 'x' })
  const linked = await worktreeOf('keep-linked')
  await symlink(tmp, join(linked, 'node_modules'))
  for (const [k, t] of [['KEEP-PLAIN', 't995'], ['KEEP-LOCAL', 't996'], ['KEEP-LINKED', 't997']] as const) await closed(k, t)
  const r = await due()
  expect([plain, local, linked].map((p) => existsSync(p))).toEqual([true, true, false])
  expect(owedFor(r.stdout, plain)).toContain('dist')
  expect(owedFor(r.stdout, local)).toMatch(/1 个.*\.local\/shots\/a\.png/)
}, 60_000)

const saved = (key: string, name: string, ...path: string[]) => join(tmp, 'retire-before', key, name, ...path)

it('removes a named worktree after copying its ignored files, kept for this user only', async () => {
  const cwd = await worktreeOf('keep-save')
  await put(cwd, { ...KEEPABLE, ...INSTALLED_OR_CACHED })
  await chmod(join(cwd, '.env'), 0o644)
  await symlink('run.log', join(cwd, 'again.log'))
  await closed('KEEP-SAVE', 't998')
  const look = await retire(['--worktree', cwd])
  expect([look.code, existsSync(cwd), existsSync(saved('KEEP-SAVE', 'repo-keep-save'))]).toEqual([0, true, false])
  expect(look.stdout).toContain('.env')
  const r = await retire(['--worktree', cwd, '--yes'])
  expect([r.code, r.stderr]).toEqual([0, ''])
  expect(existsSync(cwd)).toBe(false)
  for (const [path, text] of Object.entries(KEEPABLE)) expect(await readFile(saved('KEEP-SAVE', 'repo-keep-save', path), 'utf8')).toBe(text)
  expect(existsSync(saved('KEEP-SAVE', 'repo-keep-save', 'node_modules'))).toBe(false)
  expect(await readFile(saved('KEEP-SAVE', 'repo-keep-save', 'again.log'), 'utf8')).toBe('line')
  expect((await stat(saved('KEEP-SAVE', 'repo-keep-save', '.env'))).mode & 0o777).toBe(0o600)
  for (const dir of [saved('KEEP-SAVE', ''), saved('KEEP-SAVE', 'repo-keep-save'), saved('KEEP-SAVE', 'repo-keep-save', 'reports')]) expect((await stat(dir)).mode & 0o777).toBe(0o700)
}, 60_000)

it('removes nothing when a copy cannot be made or does not match, and finishes a copy cut short', async () => {
  const cwd = await worktreeOf('keep-fail')
  await put(cwd, KEEPABLE)
  await closed('KEEP-FAIL', 't999')
  await put(saved('KEEP-FAIL', 'repo-keep-fail'), { '.env': 'SECRET=2' })
  const clash = await retire(['--worktree', cwd, '--yes'])
  expect([clash.code, existsSync(cwd), await readFile(saved('KEEP-FAIL', 'repo-keep-fail', '.env'), 'utf8')]).toEqual([1, true, 'SECRET=2'])
  expect(clash.stderr).toContain('.env')
  await writeFile(saved('KEEP-FAIL', 'repo-keep-fail', '.env'), 'SECRET=1')
  await chmod(join(cwd, 'run.log'), 0)
  expect([(await retire(['--worktree', cwd, '--yes'])).code, existsSync(cwd)]).toEqual([1, true])
  await chmod(join(cwd, 'run.log'), 0o600)
  expect([(await retire(['--worktree', cwd, '--yes'])).code, existsSync(cwd)]).toEqual([0, false])
}, 60_000)

it('refuses to let a named worktree go for anything but its ignored files', async () => {
  const dirty = await worktreeOf('keep-named-dirty')
  await put(dirty, { ...KEEPABLE, 'a.txt': 'x' })
  await closed('KEEP-NAMED-DIRTY', 't1000')
  const open = await worktreeOf('keep-named-open')
  await ticketOf('KEEP-NAMED-OPEN', 't1001')
  const sat = await worker('t1002', 'keep-named-sat')
  await closed('KEEP-NAMED-SAT', 't1002')
  for (const [path, why] of [[dirty, '没提交'], [open, '没关'], [sat, '有终端'], [repo, 'worktree']] as const) {
    const r = await retire(['--worktree', path, '--yes'])
    expect([r.code, existsSync(path)], path).toEqual([1, true])
    expect(r.stderr).toContain(why)
  }
}, 60_000)

it('removes a worktree with no window only when this machine’s user dispatched it and nobody else has its ticket', async () => {
  const mine = await worktreeOf('own-mine')
  await closed('OWN-MINE', 't1010')
  const theirs = await worktreeOf('own-theirs')
  const theirTask = await newTask('OWN-THEIRS')
  await dispatchedTo(theirTask, 't1011', 'own-theirs', team)
  const never = await worktreeOf('own-never')
  const neverTask = await newTask('OWN-NEVER')
  const another = await worktreeOf('own-another')
  const anotherTask = await newTask('OWN-ANOTHER')
  await dispatchedTo(anotherTask, 't1012', 'own-somethingelse')
  const assigned = await worktreeOf('own-assigned')
  const assignedTask = await ticketOf('OWN-ASSIGNED', 't1013')
  await team.as(null).label(assignedTask, { set: { 'assignee.yue': 'yue' } })
  for (const id of [theirTask, neverTask, anotherTask, assignedTask]) await (await claimAs(id, 'cc-closer00')).complete()
  const r = await due()
  expect([mine, theirs, never, another, assigned].map((p) => existsSync(p))).toEqual([false, true, true, true, true])
  for (const p of [theirs, never, another]) expect(owedFor(r.stdout, p)).toContain('没有本机派它的记录')
  expect(owedFor(r.stdout, assigned)).toContain('yue')
}, 60_000)

it('stops retiring by itself while the switch file is there, and starts again once it is gone', async () => {
  const cwd = await worker('t1020', 'off-switch')
  await closed('OFF-SWITCH', 't1020')
  for (const dir of ['board', 'board-of-serve']) {
    await mkdir(join(tmp, dir), { recursive: true })
    await writeFile(join(tmp, dir, 'retire-off'), '')
  }
  const r = await due()
  expect([r.code, killed(r.hc), existsSync(cwd)]).toEqual([0, [], true])
  expect(r.stdout).toContain('retire-off')
  expect(await asServeRunsIt(url)).toBe('')
  expect(existsSync(cwd)).toBe(true)
  for (const dir of ['board', 'board-of-serve']) await rm(join(tmp, dir, 'retire-off'))
  expect(await asServeRunsIt(url)).toContain('t1020')
  expect(existsSync(cwd)).toBe(false)
}, 60_000)

it('writes nothing, on the ticket or on disk, when it only looks', async () => {
  const cwd = await worktreeOf('look-only')
  await put(cwd, KEEPABLE)
  const id = await closed('LOOK-ONLY', 't1030')
  const before = [await lastNote(id), await readFile(join(tmp, 'board', 'retire-owed.json'), 'utf8')]
  const r = await retire(['--due'])
  expect(owedFor(r.stdout, cwd)).toContain('.env')
  expect([await lastNote(id), await readFile(join(tmp, 'board', 'retire-owed.json'), 'utf8')]).toEqual(before)
})

it('folds a long list of what is owed into how many for which reason', async () => {
  const path = join(tmp, 'board', 'retire-owed.json')
  const was = await readFile(path, 'utf8')
  const owed = (n: number, reason: (i: number) => string) => Array.from({ length: n }, (_, i) => ({ at: '/w/' + reason(i).slice(0, 2) + i, name: 'n' + i, reason: reason(i), since: Date.now(), tries: 1 }))
  await writeFile(path, JSON.stringify({ [repo]: { looked: Date.now(), items: [...owed(30, () => '认不出它的票，核不了关没关'), ...owed(8, (i) => '有没推的提交：' + i), ...owed(3, () => 'PR 没合')] } }))
  const { stdout } = await status()
  await writeFile(path, was)
  const lines = stdout.slice(stdout.indexOf('## 该收没收')).split('\n\n')[0]!.split('\n')
  expect(lines[0]).toContain('41')
  expect(lines.length).toBeLessThan(8)
  expect(lines[1]).toMatch(/认不出它的票.* 30/)
  expect(lines[2]).toMatch(/有没推的提交.* 8/)
  expect(lines[3]).toMatch(/PR 没合.* 3/)
})

type Unticketed = { path: string; branch: string | null; head: string; pr: number | null; inMain: boolean; dirty: string[]; ignored: string[]; pids: string[]; unmatched: string | null }
const unticketed = async (extra: Record<string, string> = {}) => {
  const r = await retire(['--unticketed', '--json'], extra)
  expect([r.code, r.stderr]).toEqual([0, ''])
  const listed = JSON.parse(r.stdout).unticketed as Unticketed[]
  return (path: string) => listed.find((u) => u.path === path)
}
const commitIn = async (worktree: string) => {
  await git(worktree, 'commit', '-q', '--allow-empty', '-m', `work ${Math.random()}`)
  return (await git(worktree, 'rev-parse', 'HEAD')).stdout.trim()
}

it('lists every worktree whose ticket it cannot tell by the pull request merged from its head, or by main, and deletes none', async () => {
  const byPr = await worktreeOf('old-pr')
  const merged = await commitIn(byPr)
  const inMain = await worktreeOf('old-main')
  const never = await worktreeOf('old-never')
  await commitIn(never)
  const ahead = await worktreeOf('old-ahead')
  const mergedBefore = await commitIn(ahead)
  await commitIn(ahead)
  const open = await worktreeOf('old-open')
  const openHead = await commitIn(open)
  const ticketed = await worktreeOf('old-ticketed')
  await closed('OLD-TICKETED', 't998')
  const pulls = [
    { number: 7, state: 'MERGED', headRefOid: merged, headRefName: 'elsewhere' },
    { number: 8, state: 'MERGED', headRefOid: mergedBefore, headRefName: 'wt/old-ahead' },
    { number: 9, state: 'OPEN', headRefOid: openHead, headRefName: 'wt/old-open' },
  ]
  const extra = { GH_PULLS: JSON.stringify(pulls) }
  const of = await unticketed(extra)
  expect(of(byPr)).toMatchObject({ branch: 'wt/old-pr', head: merged, pr: 7, inMain: false, dirty: [], ignored: [], pids: [], unmatched: null })
  expect(of(inMain)).toMatchObject({ pr: null, inMain: true, unmatched: null })
  expect(of(never)).toMatchObject({ pr: null, inMain: false, unmatched: expect.stringContaining('没有从这个分支开的 PR') })
  expect(of(ahead)).toMatchObject({ pr: null, unmatched: expect.stringContaining('#8') })
  expect(of(open)).toMatchObject({ pr: null, unmatched: expect.stringContaining('#9') })
  expect(of(ticketed)).toBeUndefined()
  const { stdout, hc } = await retire(['--unticketed'], extra)
  const [matchedPart, unmatchedPart] = stdout.split('对不上')
  expect(matchedPart).toContain(byPr)
  expect(matchedPart).toContain(inMain)
  expect(unmatchedPart).toContain(never)
  expect(killed(hc)).toEqual([])
  expect([byPr, inMain, never, ahead, open, ticketed].map((p) => existsSync(p))).toEqual([true, true, true, true, true, true])
}, 60_000)

it('says of each what would be lost with it: changes, ignored files by name, processes inside, and what it could not read', async () => {
  const path = await worktreeOf('old-lost')
  await put(path, { ...KEEPABLE, ...INSTALLED_OR_CACHED, 'new.txt': 'SECRET=2' })
  const of = await unticketed({ LSOF_INSIDE: path })
  expect(of(path)).toMatchObject({ dirty: ['new.txt'], pids: ['4242'] })
  expect(of(path)!.ignored.sort()).toEqual(Object.keys(KEEPABLE).sort())
  const shown = (await retire(['--unticketed'], { LSOF_INSIDE: path })).stdout
  expect(shown).toMatch(/\.env/)
  expect(shown).not.toMatch(/SECRET|node_modules/)
  const unread = await worktreeOf('old-unread')
  await commitIn(unread)
  expect((await unticketed({ GH_PULLS: 'unread' }))(unread)!.unmatched).toContain('读不到')
  expect((await retire(['--unticketed', '--yes'])).code).toBe(2)
  expect(existsSync(path)).toBe(true)
}, 60_000)
