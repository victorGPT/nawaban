import { chmod, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { afterEach, beforeAll, expect, it, vi } from 'vitest'
import { block, board } from '@vercel/board'
import { local } from '@vercel/board/backend-local'
import { registerSchemas } from '../src/schemas.ts'
import { patrolOnce } from '../src/patrol.ts'

const exec = promisify(execFile)
const MINUTE = 60_000
const ORCH = 'to1'

const HC_STAND_IN_ANSWERING_FROM_FILES_IN_HC_DIR_AND_LOGGING_SENDS = `#!/bin/sh
case "$1" in
  ls) cat "$HC_DIR/ls.json" ;;
  get) cat "$HC_DIR/$2.json" 2>/dev/null || exit 1 ;;
  read) cat "$HC_DIR/$2.read.json" 2>/dev/null || echo '{"text":""}' ;;
  send) printf '%s %s\\n' "$2" "$3" >> "$HC_DIR/sent.log" ;;
esac
`

let team: ReturnType<typeof board>
let tmp = ''
let hcDir = ''
let boardDir = ''
let repo = ''

beforeAll(async () => {
  team = board({ backend: local({ memory: true }) })
  await registerSchemas(team)
  tmp = await realpath(await mkdtemp(join(tmpdir(), 'nawaban-patrol-')))
  hcDir = join(tmp, 'hc')
  await mkdir(hcDir)
  await mkdir(join(tmp, 'bin'))
  await writeFile(join(tmp, 'bin', 'hc'), HC_STAND_IN_ANSWERING_FROM_FILES_IN_HC_DIR_AND_LOGGING_SENDS)
  await chmod(join(tmp, 'bin', 'hc'), 0o755)
  process.env.PATH = `${join(tmp, 'bin')}:${process.env.PATH}`
  process.env.HC_DIR = hcDir
  repo = join(tmp, 'repo')
  await exec('git', ['init', '-q', repo])
})

afterEach(async () => {
  await rm(join(hcDir, 'sent.log'), { force: true })
})

async function freshProject(name: string) {
  boardDir = join(tmp, `board-${name}`)
  await mkdir(boardDir, { recursive: true })
  await writeFile(join(boardDir, 'repos.json'), JSON.stringify({ [name]: repo }))
}

async function terminals(live: Record<string, object>, { orchestrator = true } = {}) {
  const all = { ...(orchestrator ? { [ORCH]: { labels: { role: 'orchestrator' } } } : {}), ...live }
  await writeFile(join(hcDir, 'ls.json'), JSON.stringify({ terminals: Object.keys(all).map((address) => ({ address, state: 'live', cwd: repo })) }))
  for (const [address, got] of Object.entries(all)) await writeFile(join(hcDir, `${address}.json`), JSON.stringify(Object.assign({ labels: {} }, got)))
}

const screen = (address: string, text: string) => writeFile(join(hcDir, `${address}.read.json`), JSON.stringify({ text }))
const atThePrompt = (sinceMs: number, msg = '') => ({ status: { app: 'claude-code', state: 'done', msg }, status_ms: sinceMs })
const sent = async () => (existsSync(join(hcDir, 'sent.log')) ? (await readFile(join(hcDir, 'sent.log'), 'utf8')).trim().split('\n') : [])

async function heldBy(project: string, key: string, terminal: string) {
  const { task } = await team.as(null).tasks.create(project, { id: key, text: key, labels: { key } })
  await team.as('cc-bbbb2222').tasks.claim(task.id, { lease: 3600 })
  await team.label(task.id, { set: { terminal } })
  return task.id
}

it('wakes the orchestrator once for a worker sitting idle at the prompt over 15 minutes while it holds a ticket, with its last line', async () => {
  await freshProject('p-stuck')
  await heldBy('p-stuck', 'S-1', 't11')
  const now = Date.now()
  await terminals({ t11: atThePrompt(now - 25 * MINUTE, 'Push, poll CI') })
  await patrolOnce(team, boardDir, now)
  await patrolOnce(team, boardDir, now + 5 * MINUTE)
  expect(await sent()).toEqual([`${ORCH} 巡检：t11 卡住 25 分钟，持 S-1，最后一行：Push, poll CI`])
})

it('leaves alone a worker still working, one idle under 15 minutes, and one that said 受阻 on its ticket', async () => {
  await freshProject('p-fine')
  await heldBy('p-fine', 'F-1', 't21')
  await heldBy('p-fine', 'F-2', 't22')
  const blocked = await heldBy('p-fine', 'F-3', 't23')
  await team.reply(blocked, '受阻：等 token')
  const now = Date.now()
  await terminals({ t21: { status: { state: 'working' }, status_ms: now - 60 * MINUTE }, t22: atThePrompt(now - 10 * MINUTE), t23: atThePrompt(now - 60 * MINUTE) })
  await patrolOnce(team, boardDir, now)
  expect(await sent()).toEqual([])
})

it('reports a live worker assigned a ticket it has not claimed for 10 minutes', async () => {
  await freshProject('p-unclaimed')
  const { task } = await team.as(null).tasks.create('p-unclaimed', { id: 'U-1', text: 'U-1', labels: { key: 'U-1' } })
  await team.reply(task.id, block('nawaban-dispatch@2', { worker: 'w', terminal: 't31', accept: 'a', orchestrator: ORCH }))
  const now = Date.now()
  await terminals({ t31: atThePrompt(now - 30 * MINUTE) })
  await screen('t31', '⏺ 已合 PR #5\n────────\n')
  await patrolOnce(team, boardDir, now + 5 * MINUTE)
  expect(await sent()).toEqual([])
  await patrolOnce(team, boardDir, now + 11 * MINUTE)
  expect(await sent()).toEqual([`${ORCH} 巡检：t31 被指派 U-1 11 分钟没认领，最后一行：⏺ 已合 PR #5`])
})

it('leaves alone a ticket queued for a worker still busy holding another, as dispatch means it to', async () => {
  await freshProject('p-queued')
  await heldBy('p-queued', 'B-1', 't32')
  const { task } = await team.as(null).tasks.create('p-queued', { id: 'B-2', text: 'B-2', labels: { key: 'B-2' } })
  await team.reply(task.id, block('nawaban-dispatch@2', { worker: 'w', terminal: 't32', accept: 'a', orchestrator: ORCH }))
  const now = Date.now()
  await terminals({ t32: { status: { state: 'working' }, status_ms: now } })
  await patrolOnce(team, boardDir, now + 30 * MINUTE)
  expect(await sent()).toEqual([])
})

it('keeps what it already said when hc cannot read the terminal for a round, so the same problem is not said twice', async () => {
  await freshProject('p-flaky')
  await heldBy('p-flaky', 'K-1', 't91')
  const now = Date.now()
  await terminals({ t91: atThePrompt(now - 20 * MINUTE, 'idle') })
  await patrolOnce(team, boardDir, now)
  await writeFile(join(hcDir, 't91.json'), 'not json')
  await patrolOnce(team, boardDir, now + 5 * MINUTE)
  await terminals({ t91: atThePrompt(now - 20 * MINUTE, 'idle') })
  await patrolOnce(team, boardDir, now + 10 * MINUTE)
  expect(await sent()).toEqual([`${ORCH} 巡检：t91 卡住 20 分钟，持 K-1，最后一行：idle`])
})

it('puts back in the pool a ticket kept for a worker no running terminal is, and keeps one moved on to a worker still running', async () => {
  await freshProject('p-orphan')
  const keptFor = async (key: string, session: string, dispatchedTo: string) => {
    const { task } = await team.as(null).tasks.create('p-orphan', { id: key, text: key, labels: { key } })
    await team.tasks.assign(task.id, `${task.task!.owner}+cc-${session}`)
    await team.reply(task.id, block('nawaban-dispatch@2', { worker: 'w', terminal: dispatchedTo, accept: 'a', orchestrator: ORCH }))
    return task.id
  }
  const orphan = await keptFor('O-1', 'gone0000', 't42')
  const movedOn = await keptFor('O-2', 'live0000', 't42')
  await terminals({ t43: { status: { state: 'working' }, status_ms: Date.now(), labels: { 'revive.agent': 'claude', 'revive.session': 'live0000-1111' } } })
  await patrolOnce(team, boardDir, Date.now())
  expect((await team.thread(orphan)).message.task?.for).toBeNull()
  expect((await team.thread(orphan)).replies.at(-1)?.text).toMatch(/^巡检：排给 .*\+cc-gone0000 的 worker 已不在，O-1 放回公共池$/)
  expect((await team.thread(movedOn)).message.task?.for).toMatch(/\+cc-live0000$/)
})

it('reports a ticket still held by a terminal that is gone', async () => {
  await freshProject('p-gone')
  await heldBy('p-gone', 'G-1', 't41')
  await terminals({})
  await patrolOnce(team, boardDir, Date.now())
  expect(await sent()).toEqual([`${ORCH} 巡检：t41 终端已死，还持 G-1`])
})

it('does not report again after a restart, since what it said lives in the board folder', async () => {
  await freshProject('p-restart')
  await heldBy('p-restart', 'R-1', 't61')
  await terminals({})
  await patrolOnce(team, boardDir, Date.now())
  vi.resetModules()
  const { patrolOnce: patrolOnceAfterRestart } = await import('../src/patrol.ts')
  expect(patrolOnceAfterRestart).not.toBe(patrolOnce)
  await patrolOnceAfterRestart(team, boardDir, Date.now())
  expect(await sent()).toEqual([`${ORCH} 巡检：t61 终端已死，还持 R-1`])
})

it('records the finding on the ticket when the repository has no live orchestrator, once', async () => {
  await freshProject('p-alone')
  const id = await heldBy('p-alone', 'A-1', 't71')
  await terminals({}, { orchestrator: false })
  await patrolOnce(team, boardDir, Date.now())
  await patrolOnce(team, boardDir, Date.now())
  expect(await sent()).toEqual([])
  expect((await team.thread(id)).replies.map((r) => r.text)).toEqual(['巡检：t71 终端已死，还持 A-1'])
})

it('skips the round when hc cannot list terminals, rather than calling every holder gone', async () => {
  await freshProject('p-nohc')
  await heldBy('p-nohc', 'N-1', 't81')
  await writeFile(join(hcDir, 'ls.json'), 'not json')
  await patrolOnce(team, boardDir, Date.now())
  expect(await sent()).toEqual([])
})

const working = (sinceMs: number) => ({ status: { app: 'claude-code', state: 'working', msg: 'Run tests' }, status_ms: sinceMs })
const ticketSays = async (id: string) => (await team.thread(id)).replies.map((r) => r.text)

it('records 停滞 on the ticket, once and without waking the orchestrator, for a working worker with no heartbeat for 20 minutes', async () => {
  await freshProject('p-silent')
  const id = await heldBy('p-silent', 'H-1', 't51')
  const now = Date.now() + 25 * MINUTE
  await terminals({ t51: working(now - 30 * MINUTE) })
  await patrolOnce(team, boardDir, now)
  await patrolOnce(team, boardDir, now + 5 * MINUTE)
  expect(await sent()).toEqual([])
  expect(await ticketSays(id)).toEqual(['停滞：没心跳 25 分钟'])
})

it('does not take its own 停滞 note for a heartbeat, so a worker still silent is not recorded again', async () => {
  await freshProject('p-still-silent')
  const now = Date.now()
  vi.useFakeTimers({ toFake: ['Date'] })
  try {
    vi.setSystemTime(now - 25 * MINUTE)
    const id = await heldBy('p-still-silent', 'H-4', 't54')
    await terminals({ t54: working(now - 30 * MINUTE) })
    for (const later of [0, 5, 25]) {
      vi.setSystemTime(now + later * MINUTE)
      await patrolOnce(team, boardDir, now + later * MINUTE)
    }
    expect(await ticketSays(id)).toEqual(['停滞：没心跳 25 分钟'])
  } finally {
    vi.useRealTimers()
  }
})

it('leaves alone a ticket held for a person, though the window that held it still works', async () => {
  await freshProject('p-waiting')
  const { task } = await team.as(null).tasks.create('p-waiting', { id: 'H-5', text: 'H-5', labels: { key: 'H-5' } })
  const id = task.id
  const claim = await team.as('cc-bbbb2222').tasks.claim(id, { lease: 3600 })
  await team.label(id, { set: { terminal: 't55' } })
  await claim.block('要你上传文件', { kind: 'needs_input' })
  const now = Date.now() + 25 * MINUTE
  await terminals({ t55: working(now - 30 * MINUTE) })
  await patrolOnce(team, boardDir, now)
  expect(await ticketSays(id)).toEqual([])
})

it('records 停滞 on the ticket for a dispatched worker stuck at the trust dialog before it could claim', async () => {
  await freshProject('p-trust')
  const { task } = await team.as(null).tasks.create('p-trust', { id: 'H-6', text: 'H-6', labels: { key: 'H-6' } })
  await team.reply(task.id, block('nawaban-dispatch@2', { worker: 'w', terminal: 't56', accept: 'a', orchestrator: ORCH }))
  const now = Date.now()
  await terminals({ t56: { status: { app: 'claude-code', state: 'blocked', msg: 'Trust this folder?' }, status_ms: now - 22 * MINUTE } })
  await patrolOnce(team, boardDir, now)
  expect((await ticketSays(task.id)).slice(1)).toEqual(['停滞：卡在确认弹窗 22 分钟'])
})

it('counts the progress hook as a heartbeat, so a worker it stamped within 20 minutes is not stalled', async () => {
  await freshProject('p-beating')
  const id = await heldBy('p-beating', 'H-2', 't52')
  const now = Date.now() + 25 * MINUTE
  await team.label(id, { set: { progress: 'edited', 'progress.at': String(Math.floor((now - 5 * MINUTE) / 1000)) } })
  await terminals({ t52: working(now - 30 * MINUTE) })
  await patrolOnce(team, boardDir, now)
  expect(await ticketSays(id)).toEqual([])
})

it('records 停滞 on the ticket for a worker stuck at a permission dialog over 20 minutes, and not before', async () => {
  await freshProject('p-dialog')
  const id = await heldBy('p-dialog', 'H-3', 't53')
  const now = Date.now()
  await terminals({ t53: { status: { app: 'claude-code', state: 'blocked', msg: 'Allow Bash?' }, status_ms: now - 15 * MINUTE } })
  await patrolOnce(team, boardDir, now)
  expect(await ticketSays(id)).toEqual([])
  await patrolOnce(team, boardDir, now + 7 * MINUTE)
  expect(await ticketSays(id)).toEqual(['停滞：卡在确认弹窗 22 分钟'])
  expect(await sent()).toEqual([])
})
