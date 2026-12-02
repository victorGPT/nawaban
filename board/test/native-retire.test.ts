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
import { upstreamAnswer } from '../src/said.ts'

const exec = promisify(execFile)
const CLI = join(import.meta.dirname, '../src/cli.ts')
const SECRET = 'test-secret'
const EMPTY_PROMPT = '⏺ 做完了\n────────\n❯ \n────────\n  opus'
const PR = 7
let team: ReturnType<typeof board>
let thisMachinesUser: ReturnType<typeof board>
let server: Awaited<ReturnType<typeof listen>>
let url = ''
let tmp = ''
let repo = ''
let terminals = ''
let merged = ''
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
  const gets = (t.gets ?? 0) + 1
  fs.writeFileSync(fileOf(address), JSON.stringify({ ...t, gets, ...(t.changesAfterGets === gets ? t.changesTo : {}) }))
}
else if (verb === 'read') console.log(read(address).screen)
else if (verb === 'attach') process.stdout.write(read(process.argv[4]).paint ?? '')
else if (verb === 'kill') {
  const t = read(address)
  if (process.env.HC_KILL_WRITES) fs.writeFileSync(path.join(t.cwd, process.env.HC_KILL_WRITES), 'x')
  fs.writeFileSync(fileOf(address), JSON.stringify({ ...t, state: 'finished' }))
}
`
const GH_STAND_IN_ANSWERING_MERGED_PULL_REQUESTS_FROM_FILES = '#!/bin/sh\n[ "$1 $2 $3" = "pr list --head" ] || exit 0\nf="$GH_MERGED/$(echo "$4" | tr / _)"\n[ -f "$f" ] && cat "$f" || echo "[]"\n'
const LSOF_STAND_IN = '#!/bin/sh\nprintf "p1\\nfcwd\\nn/\\n"\n[ -z "$LSOF_INSIDE" ] || printf "p4242\\nfcwd\\nn%s/sub\\n" "$LSOF_INSIDE"\n'

const git = (cwd: string, ...args: string[]) => exec('git', ['-C', cwd, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args])

beforeAll(async () => {
  server = await listen((request) => team.fetch(request), 0)
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/board`
  team = board({ backend: local({ memory: true }), authenticate: verifier(SECRET, 'victor'), url })
  await registerSchemas(team)
  Object.assign(process.env, { BOARD_URL: url, BOARD_TOKEN: SECRET })
  thisMachinesUser = board()
  tmp = await realpath(await mkdtemp(join(tmpdir(), 'nawaban-native-retire-')))
  for (const [name, script] of [['hc', HC_STAND_IN_KEEPING_EACH_TERMINAL_IN_A_FILE], ['gh', GH_STAND_IN_ANSWERING_MERGED_PULL_REQUESTS_FROM_FILES], ['lsof', LSOF_STAND_IN]] as const) {
    await writeFile(join(tmp, name), script.replaceAll('&', '&'))
    await chmod(join(tmp, name), 0o755)
  }
  await exec('git', ['init', '-q', '--bare', '-b', 'main', join(tmp, 'origin.git')])
  repo = join(tmp, 'repo')
  await exec('git', ['clone', '-q', join(tmp, 'origin.git'), repo])
  await git(repo, 'commit', '-q', '--allow-empty', '-m', 'init')
  await git(repo, 'push', '-q', '-u', 'origin', 'HEAD:main')
  await writeFile(join(repo, '.git/info/exclude'), 'node_modules\n.env\n')
  await mkdir(join(tmp, 'board'))
  await writeFile(join(tmp, 'board', 'repos.json'), JSON.stringify({ repo }))
})
afterAll(() => server.close())
beforeEach(async () => {
  terminals = join(tmp, `terminals-${Math.random()}`)
  merged = join(tmp, `merged-${Math.random()}`)
  await mkdir(terminals)
  await mkdir(merged)
  await rm(join(tmp, 'board', 'retire-off'), { force: true })
})

const terminal = (address: string, over: object) => writeFile(join(terminals, `${address}.json`), JSON.stringify({ address, state: 'live', screen: EMPTY_PROMPT, status: { state: 'done' }, ...over }))
const windowOf = async (address: string) => JSON.parse(await readFile(join(terminals, `${address}.json`), 'utf8')) as { state: string }
const workerProfile = (address: string) => `cc-${address.padEnd(8, '0')}`

type Worker = { id: string; key: string; address: string; worktree: string; head: string }

async function dispatchedAndMerged(key: string, address: string, { by = thisMachinesUser, window = {} }: { by?: ReturnType<typeof board>; window?: object } = {}): Promise<Worker> {
  const name = key.toLowerCase()
  const id = (await thisMachinesUser.tasks.create('repo', { text: key, labels: { key } })).task.id
  const worktree = join(tmp, `repo-${name}`)
  await git(repo, 'worktree', 'add', '-q', '-b', `wt/${name}`, worktree, 'main')
  await git(worktree, 'commit', '-q', '--allow-empty', '-m', key)
  const head = (await git(worktree, 'rev-parse', 'HEAD')).stdout.trim()
  await by.as('cc-orch0000').reply(id, block('nawaban-dispatch@2', { worker: name, terminal: address, accept: 'a', orchestrator: 'to1', agent: 'claude' }))
  await upstreamAnswer(['tasks', 'assign', id, workerProfile(address)])
  await terminal(address, { name, cwd: worktree, labels: { 'revive.agent': 'claude', 'revive.session': `${address.padEnd(8, '0')}-0000` }, ...window })
  await writeFile(join(merged, `wt_${name}`), JSON.stringify([{ number: PR, url: `https://github.com/o/r/pull/${key}`, headRefOid: head }]))
  return { id, key, address, worktree, head }
}

async function retire(extra: Record<string, string> = {}) {
  log = join(tmp, `hc-${Math.random()}.log`)
  const env: NodeJS.ProcessEnv = { ...process.env, PATH: `${tmp}:${process.env.PATH}`, BOARD_URL: url, BOARD_TOKEN: SECRET, XDG_CONFIG_HOME: tmp, NAWABAN_BOARD_DIR: join(tmp, 'board'), CLAUDE_CODE_SESSION_ID: 'orch0000-0000', HC_TERMINAL_ID: 'to1', HC_TERMINALS: terminals, HC_LOG: log, GH_MERGED: merged, ...extra }
  delete env.NAWABAN_BOARD_PORT
  const r = await exec('node', [CLI, 'retire', '--native'], { cwd: tmp, env }).then(
    (ok) => ({ code: 0, ...ok }),
    (error) => ({ code: error.code as number, stdout: error.stdout as string, stderr: error.stderr as string }),
  )
  return { ...r, hc: existsSync(log) ? await readFile(log, 'utf8') : '' }
}

const thread = (id: string) => team.thread(id, { limit: 500 })
const notes = async (id: string) => (await thread(id)).replies.map((r) => r.text)
const killed = (hc: string) => [...hc.matchAll(/^kill (\S+)/gm)].map((m) => m[1])

it('closes the window and removes the worktree of a merged pull request, closing its ticket with the PR as result and link', async () => {
  const w = await dispatchedAndMerged('N-GO', 'tg1')
  const r = await retire()
  expect([r.code, r.stderr]).toEqual([0, ''])
  expect(r.stdout).toBe(`  ${w.worktree}（N-GO）：补关 N-GO：PR #${PR}；关了 tg1，删了 ${w.worktree}\n`)
  expect(killed(r.hc)).toEqual(['tg1'])
  expect((await windowOf('tg1')).state).toBe('finished')
  expect(existsSync(w.worktree)).toBe(false)
  const { message, replies } = await thread(w.id)
  expect([message.task?.state, message.task?.result]).toEqual(['completed', `PR #${PR}`])
  expect(replies.some((x) => x.blocks.some((b) => b.schema === 'nawaban-link' && (b.data as { ref: string }).ref === `https://github.com/o/r/pull/N-GO`))).toBe(true)
  expect(replies.at(-1)?.text).toBe(`retire: PR #${PR} 已合，关了 tg1，删了 ${w.worktree}`)
})

it('gives the same result on a second round, without errors or new notes', async () => {
  const w = await dispatchedAndMerged('N-TWICE', 'tw1')
  const first = await retire()
  const before = await notes(w.id)
  const second = await retire()
  expect([first.code, second.code, second.stderr]).toEqual([0, 0, ''])
  expect(second.stdout).toBe('没有 PR 已合的 worktree\n')
  expect(killed(second.hc)).toEqual([])
  expect(await notes(w.id)).toEqual(before)
  expect(existsSync(w.worktree)).toBe(false)
})

it('closes the ticket a merge was killed before closing once the claim it left ends, and keeps the window meanwhile', async () => {
  const w = await dispatchedAndMerged('N-KILLED', 'tk1')
  const claim = await thisMachinesUser.as(workerProfile('tk1')).tasks.claim(w.id, { lease: 3600 })
  const held = await retire()
  expect(held.code).toBe(0)
  expect(killed(held.hc)).toEqual([])
  expect(existsSync(w.worktree)).toBe(true)
  expect((await thread(w.id)).message.task?.state).toBe('claimed')
  expect((await notes(w.id)).at(-1)).toContain(`retire: 没收 ${w.worktree} — 关票失败`)
  await claim.release()
  const lapsed = await retire()
  expect([lapsed.code, lapsed.stderr]).toEqual([0, ''])
  expect((await thread(w.id)).message.task?.state).toBe('completed')
  expect(existsSync(w.worktree)).toBe(false)
})

it('leaves a worktree whose pull request has not merged alone, saying nothing', async () => {
  const w = await dispatchedAndMerged('N-OPEN', 'to2')
  await rm(join(merged, 'wt_n-open'))
  const r = await retire()
  expect([r.code, r.stdout, r.stderr]).toEqual([0, '没有 PR 已合的 worktree\n', ''])
  expect(existsSync(w.worktree)).toBe(true)
  expect((await notes(w.id)).some((n) => n.startsWith('retire:'))).toBe(false)
})

type Kept = { check: string; arrange: (w: Worker) => Promise<Record<string, string> | void>; window?: object; by?: () => ReturnType<typeof board>; reason: string; windowClosed?: true }

const KEPT: Kept[] = [
  { check: 'unmerged commit', arrange: (w) => git(w.worktree, 'commit', '-q', '--allow-empty', '-m', 'after the merge'), reason: '之外没合的提交' },
  { check: 'uncommitted change', arrange: (w) => writeFile(join(w.worktree, 'a.txt'), 'x'), reason: '有没提交的改动' },
  { check: 'draft', arrange: async () => {}, window: { screen: '────\n❯ 等我想一下\n────\n' }, reason: '输入框里有字：等我想一下' },
  { check: 'ignored file', arrange: (w) => writeFile(join(w.worktree, '.env'), 'SECRET=1'), reason: '有被忽略、说不准还要不要的文件 1 个：.env（拷到 retire-before/' },
  { check: 'other terminal', arrange: (w) => terminal(`${w.address}b`, { cwd: w.worktree }), reason: '还有别的终端' },
  { check: 'another ticket held', arrange: async (w) => void (await thisMachinesUser.as(workerProfile(w.address)).tasks.claim((await thisMachinesUser.tasks.create('repo', { text: `${w.key}-NEXT`, labels: { key: `${w.key}-NEXT` } })).task.id, { lease: 3600 })), window: {}, reason: '还持或排着 K-ANOTHER-TICKET-HELD-NEXT' },
  { check: 'another ticket assigned', arrange: async (w) => void (await upstreamAnswer(['tasks', 'assign', (await thisMachinesUser.tasks.create('repo', { text: `${w.key}-NEXT`, labels: { key: `${w.key}-NEXT` } })).task.id, workerProfile(w.address)])), reason: '还持或排着 K-ANOTHER-TICKET-ASSIGNED-NEXT' },
  { check: 'turned to work after the look', arrange: async () => {}, window: { changesAfterGets: 1, changesTo: { status: { state: 'working' } } }, reason: '在跑' },
  { check: 'draft typed during the recheck', arrange: async () => {}, window: { changesAfterGets: 2, changesTo: { screen: '────\n❯ 新草稿\n────\n' } }, reason: '输入框里有字：新草稿' },
  { check: 'the terminal running retire', arrange: async (w) => ({ HC_TERMINAL_ID: w.address }), reason: '是跑这条命令的终端' },
  { check: 'orchestrator', arrange: async () => {}, window: { labels: { role: 'orchestrator' } }, reason: '是编排者' },
  { check: 'not dispatched here', arrange: async () => {}, by: () => team, reason: '没有本机派它的记录' },
  { check: 'process inside', arrange: async (w) => ({ LSOF_INSIDE: w.worktree }), reason: '窗口关了，worktree 留着：里面有进程在跑：pid 4242', windowClosed: true },
  { check: 'ignored file written as the window closed', arrange: async () => ({ HC_KILL_WRITES: '.env' }), reason: '窗口关了，worktree 留着：有被忽略、说不准还要不要的文件 1 个：.env', windowClosed: true },
]

it.each(KEPT)('keeps the worktree and says why on the ticket: $check', async ({ check, arrange, window, by, reason, windowClosed }) => {
  const key = `K-${check.replaceAll(' ', '-').toUpperCase()}`
  const address = `tk${KEPT.findIndex((k) => k.check === check)}x`
  const w = await dispatchedAndMerged(key, address, { window, ...(by ? { by: by() } : {}) })
  const r = await retire((await arrange(w)) ?? {})
  expect([r.code, r.stderr]).toEqual([0, ''])
  expect(existsSync(w.worktree)).toBe(true)
  expect((await windowOf(address)).state).toBe(windowClosed ? 'finished' : 'live')
  expect(r.stdout).toContain(reason)
  expect((await notes(w.id)).filter((n) => n.startsWith(`retire: 没收 ${w.worktree} — `) && n.includes(reason))).toHaveLength(1)
})

it('does nothing at all while retire-off is there', async () => {
  const w = await dispatchedAndMerged('K-OFF', 'tf1')
  await writeFile(join(tmp, 'board', 'retire-off'), '')
  const r = await retire()
  expect([r.code, r.stderr]).toEqual([0, ''])
  expect(r.stdout).toContain('收窗关着，什么都没收')
  expect(r.hc).toBe('')
  expect(existsSync(w.worktree)).toBe(true)
  expect((await thread(w.id)).message.task?.state).not.toBe('completed')
})
