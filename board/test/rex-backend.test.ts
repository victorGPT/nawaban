import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { extractBackendFlag, resolveBackend } from '../src/backend.ts'
import { ensureSchemasOnce, openLocalBoard, type BoardHandle } from '../src/daemon-store.ts'
import { buildRexSpawnArgs, type RexClient, type RexSendOpts, type RexSpawnOpts } from '../src/rex.ts'
import { checkStalledRexWorkers, handleRexEvent, parseRexEventLine } from '../src/rex-events.ts'
import { buildRexWorkerCommand, declareRexOrchestrator, dispatchRexWorker, retireRexWorkers, tellRexOrchestrator } from '../src/rex-orchestrator.ts'

let rootTmp: string
let dir: string
let repo: string
let handle: BoardHandle

beforeEach(async () => {
  rootTmp = mkdtempSync(join(tmpdir(), 'nawaban-rex-unit-'))
  dir = join(rootTmp, 'board')
  repo = join(rootTmp, 'repo')
  mkdirSync(dir, { recursive: true })
  mkdirSync(repo, { recursive: true })
  execFileSync('git', ['init', '-q', '-b', 'main', repo])
  execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'init'])
  writeFileSync(join(dir, 'repos.json'), JSON.stringify({ demo: repo }))
  handle = openLocalBoard({ dir, memory: true })
  await ensureSchemasOnce(handle.board, dir)
})

afterEach(async () => {
  await handle.close()
  rmSync(rootTmp, { recursive: true, force: true })
})

it('auto-detects Herdr vs Rex and honors explicit flag and env overrides', () => {
  expect(resolveBackend({ env: { HC_TERMINAL_ID: 't1' } })).toBe('herdr')
  expect(resolveBackend({ env: { REX_BLOCK: 'block:01a24673-30f3-7426-bf44-de533c4e882a' } })).toBe('rex')
  expect(resolveBackend({ env: { HC_TERMINAL_ID: 't1', REX_BLOCK: 'block:1' } })).toBe('herdr')
  expect(resolveBackend({ env: { HC_TERMINAL_ID: 't1', NAWABAN_BACKEND: 'rex' } })).toBe('rex')
  expect(resolveBackend({ env: { HC_TERMINAL_ID: 't1', NWR_BACKEND: 'rex' } })).toBe('rex')
  expect(resolveBackend({ flag: 'rex', env: { HC_TERMINAL_ID: 't1' } })).toBe('rex')
  expect(resolveBackend({ flag: 'herdr', env: { REX_BLOCK: 'block:1', NAWABAN_BACKEND: 'rex' } })).toBe('herdr')
  expect(() => resolveBackend({ flag: 'bogus', env: {} })).toThrow()

  expect(extractBackendFlag(['dispatch', 'T-1', '--backend', 'rex'])).toEqual({ backend: 'rex', rest: ['dispatch', 'T-1'] })
  expect(extractBackendFlag(['--backend=herdr', 'status'])).toEqual({ backend: 'herdr', rest: ['status'] })
})

it('builds local and remote (-S) rex spawn args and poteto-mode worker commands', () => {
  const localArgs = buildRexSpawnArgs({ cwd: '/tmp/wt', label: 'w-1', env: { A: '1' }, cmd: ['claude', 'hi'], focus: false })
  expect(localArgs).toEqual(['run', '-c', '/tmp/wt', '--label', 'w-1', '--focus=false', '--env', 'A=1', '--json', '--', 'claude', 'hi'])

  const remoteArgs = buildRexSpawnArgs({ host: 'gpu-1', cwd: '/srv/repo', label: 'w-2', cmd: ['codex', 'hi'], focus: false })
  expect(remoteArgs.slice(0, 6)).toEqual(['-S', 'gpu-1', 'run', '--label', 'w-2', '--focus=false'])
  expect(remoteArgs.at(-1)).toContain("cd -- '/srv/repo' && exec 'codex' 'hi'")

  const cc = buildRexWorkerCommand('claude', 'do work', { pstackWorkerMd: '/p/worker.md' })
  expect(cc.at(-1)).toBe('/pstack:poteto-mode Read /p/worker.md before anything else.\ndo work')

  const cx = buildRexWorkerCommand('codex', 'do work', { pstackWorkerMd: '/p/worker.md' })
  expect(cx.at(-1)).toBe('Read /p/worker.md before anything else.\ndo work')

  const noPot = buildRexWorkerCommand('claude', 'do work', { poteto: false, pstackWorkerMd: '/p/worker.md' })
  expect(noPot.at(-1)).toBe('do work')
})

it('runs full Rex orchestrator -> dispatch (local & -S remote) -> tell -> events -> stall watchdog -> retire flow', async () => {
  const spawns: RexSpawnOpts[] = []
  const sends: RexSendOpts[] = []
  const closedBlocks: string[] = []
  let aliveBlocks = new Set<string>(['block:orch-1'])
  let screenText = ''
  let seq = 0

  const mockRex: RexClient = {
    async whoami() {
      return { session_id: 'sess-orch', block_id: 'block:orch-1' }
    },
    async spawn(opts) {
      spawns.push(opts)
      const blk = `block:w-${++seq}`
      aliveBlocks.add(blk)
      return { host: opts.host ?? null, session: opts.session ?? 'sess-w', block: blk }
    },
    async send(opts) {
      sends.push(opts)
      return true
    },
    async capture() {
      return screenText
    },
    async isAlive({ block }) {
      return aliveBlocks.has(block)
    },
    async close({ block }) {
      closedBlocks.push(block)
      aliveBlocks.delete(block)
      return true
    },
    async execRemote() {
      return { ok: true, stdout: '', stderr: '' }
    },
  }

  const decl = await declareRexOrchestrator(handle.board, dir, { project: 'demo', rexBlock: 'block:orch-1', rexHost: 'mac-main' }, mockRex)
  expect(decl.agent.data.rex_block).toBe('block:orch-1')

  const { task: t1 } = await handle.board.tasks.create('demo', { text: '本地任务\n\n## Acceptance criteria\n- pass', labels: { key: 'RX-1' } })
  const d1 = await dispatchRexWorker(handle.board, dir, { taskRef: 'RX-1', agentCli: 'claude', pstackWorkerMd: '/p/worker.md' }, mockRex)
  expect(d1.agent.data.rex_block).toBe('block:w-1')
  expect(spawns[0]!.cmd.at(-1)).toContain('/pstack:poteto-mode Read /p/worker.md before anything else.')

  await handle.board.tasks.create('demo', { text: '跨机任务\n\n## Acceptance criteria\n- pass', labels: { key: 'RX-2' } })
  const d2 = await dispatchRexWorker(
    handle.board,
    dir,
    { taskRef: 'RX-2', agentCli: 'codex', host: 'linux-box', remoteCwd: '/srv/demo', noPoteto: true },
    mockRex,
  )
  expect(d2.agent.data.rex_host).toBe('linux-box')
  expect(spawns[1]!.host).toBe('linux-box')
  expect(spawns[1]!.cmd.at(-1)).not.toContain('worker.md')

  const told = await tellRexOrchestrator(handle.board, 'RX-1', 'PR #99 ready', mockRex, { NAWABAN_HOST: 'mac-main' })
  expect(told.delivered).toBe(true)
  expect(sends.at(-1)!.text).toContain('回报：RX-1 PR #99 ready')

  const notified = new Set<string>()
  screenText = 'Do you trust the contents of this folder? Enter to confirm'
  const alerted = await checkStalledRexWorkers(handle.board, mockRex, notified, Date.now() + 60_000)
  expect(alerted).toBe(2)

  const parsedDone = parseRexEventLine(
    JSON.stringify({ payload: { block_id: 'block:w-1', event: { type: 'program_status_changed', payload: { record: { state: 'done', msg: 'ok' } } } } }),
  )
  expect(parsedDone).toEqual({ kind: 'program_status', blockId: 'block:w-1', state: 'done', statusKind: undefined, msg: 'ok' })
  expect(await handleRexEvent(handle.board, dir, parsedDone!, mockRex, notified)).toBe(true)

  const held = await handle.board.as('cc-w1').tasks.claim(t1.id, { lease: 300 })
  await held.complete()
  const parsedExit = parseRexEventLine(JSON.stringify({ type: 'block_closed', block_id: 'block:w-1' }))
  expect(parsedExit).toEqual({ kind: 'block_closed', blockId: 'block:w-1' })
  await handleRexEvent(handle.board, dir, parsedExit!, mockRex, notified)

  const ret = await retireRexWorkers(handle.board, dir, { project: 'demo', force: true }, mockRex)
  expect(ret.retired).toContain(d2.agent.data.id)
  expect(closedBlocks).toContain('block:w-2')
})
