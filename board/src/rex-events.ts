import type { Board } from '@vercel/board'
import { spawn, type ChildProcess } from 'node:child_process'
import { createRexClient, resolveRexBin, type RexClient } from './rex.ts'
import { getRexOrchestrator, listRexAgents, retireRexWorkers } from './rex-orchestrator.ts'

export type ParsedRexEvent =
  | { kind: 'block_closed'; blockId: string }
  | { kind: 'child_exited'; blockId: string; exitCode: number }
  | { kind: 'program_status'; blockId: string; state: string; statusKind?: string; msg?: string }

const PROMPT_STALL_RE = /Do you trust the contents|Yes, I trust this folder|Enter to confirm|permission to read, edit/i
const STALL_CHECK_AFTER_MS = 20_000
const STALL_POLL_INTERVAL_MS = 20_000
const RECONNECT_INITIAL_MS = 2_000
const RECONNECT_MAX_MS = 30_000

export function parseRexEventLine(line: string): ParsedRexEvent | null {
  const trimmed = line.trim()
  if (!trimmed.startsWith('{')) return null
  let raw: Record<string, unknown>
  try {
    raw = JSON.parse(trimmed) as Record<string, unknown>
  } catch {
    return null
  }

  const outerPayload = (raw.payload ?? {}) as Record<string, unknown>
  const inner = (typeof outerPayload.event === 'object' && outerPayload.event !== null ? outerPayload.event : raw) as Record<string, unknown>
  const innerType = String(inner.type ?? '')
  const innerPayload = (typeof inner.payload === 'object' && inner.payload !== null ? inner.payload : inner) as Record<string, unknown>

  if (innerType === 'block_closed' && typeof innerPayload.block_id === 'string') {
    return { kind: 'block_closed', blockId: innerPayload.block_id }
  }

  const blockId =
    (typeof innerPayload.block_id === 'string' && innerPayload.block_id) ||
    (typeof outerPayload.block_id === 'string' && outerPayload.block_id) ||
    (typeof raw.block_id === 'string' && raw.block_id) ||
    ''
  if (!blockId) return null

  const blockEventName = String(innerPayload.event ?? innerPayload.name ?? innerType)
  const data = (innerPayload.data ?? innerPayload.payload ?? innerPayload) as Record<string, unknown>

  if (blockEventName.endsWith('child_exited')) {
    return {
      kind: 'child_exited',
      blockId,
      exitCode: typeof data.exit_code === 'number' ? data.exit_code : 0,
    }
  }

  if (blockEventName.endsWith('program_status_changed')) {
    const rec = (data.record ?? data) as Record<string, unknown>
    const state = typeof rec.state === 'string' ? rec.state : ''
    if (!state) return null
    return {
      kind: 'program_status',
      blockId,
      state,
      statusKind: typeof rec.kind === 'string' ? rec.kind : undefined,
      msg: typeof rec.msg === 'string' ? rec.msg : undefined,
    }
  }

  return null
}

async function notifyRexOrchestrator(b: Board, project: string, text: string, rex: RexClient): Promise<boolean> {
  const orch = await getRexOrchestrator(b, project)
  if (!orch?.data.rex_block) return false
  const localHost = process.env.NAWABAN_HOST ?? process.env.NWR_HOST
  const targetHost = orch.data.rex_host && orch.data.rex_host !== localHost ? orch.data.rex_host : null
  return rex.send({
    host: targetHost,
    session: orch.data.rex_session,
    block: orch.data.rex_block,
    text,
    enter: true,
  })
}

export async function handleRexEvent(
  b: Board,
  dir: string,
  ev: ParsedRexEvent,
  rex: RexClient,
  notified: Set<string>,
): Promise<boolean> {
  const workers = await listRexAgents(b, { role: 'worker', status: 'live' })
  const worker = workers.find((w) => w.data.rex_block === ev.blockId)
  if (!worker) return false

  const label = worker.data.task_key ?? worker.data.id

  if (ev.kind === 'program_status') {
    if (ev.state === 'working') {
      notified.add(`${ev.blockId}:stall`)
      return false
    }
    if (!['done', 'blocked', 'error'].includes(ev.state)) return false
    const dedupKey = `${ev.blockId}:status:${ev.state}:${ev.msg ?? ''}`
    if (notified.has(dedupKey)) return false
    notified.add(dedupKey)
    const kindPart = ev.statusKind ? `/${ev.statusKind}` : ''
    const msgPart = ev.msg ? ` — ${ev.msg}` : ''
    return notifyRexOrchestrator(b, worker.data.project, `状态通知：${label} (${ev.blockId}) 变为 ${ev.state}${kindPart}${msgPart}`, rex)
  }

  if (ev.kind === 'child_exited' || ev.kind === 'block_closed') {
    const dedupKey = `${ev.blockId}:exit`
    if (notified.has(dedupKey)) return false
    notified.add(dedupKey)
    const detail = ev.kind === 'child_exited' ? `进程退出 (exit=${ev.exitCode})` : '面板已关闭'
    const sent = await notifyRexOrchestrator(b, worker.data.project, `状态通知：${label} (${ev.blockId}) ${detail}`, rex)
    await retireRexWorkers(b, dir, { project: worker.data.project }, rex).catch(() => {})
    return sent
  }

  return false
}

export async function checkStalledRexWorkers(
  b: Board,
  rex: RexClient,
  notified: Set<string>,
  nowMs = Date.now(),
): Promise<number> {
  const workers = await listRexAgents(b, { role: 'worker', status: 'live' })
  let alerted = 0
  for (const w of workers) {
    if (!w.data.rex_block) continue
    const dedupKey = `${w.data.rex_block}:stall`
    if (notified.has(dedupKey)) continue
    if (nowMs - Date.parse(w.updatedAt) < STALL_CHECK_AFTER_MS) continue

    const screen = await rex.capture({ host: w.data.rex_host, session: w.data.rex_session, block: w.data.rex_block, lines: 15 })
    if (!PROMPT_STALL_RE.test(screen)) continue

    notified.add(dedupKey)
    const label = w.data.task_key ?? w.data.id
    const ok = await notifyRexOrchestrator(b, w.data.project, `卡住告警：${label} (${w.data.rex_block}) 停在交互/信任确认弹窗，请切过去处理`, rex)
    if (ok) alerted++
  }
  return alerted
}

export function startRexEventWatcher(
  b: Board,
  dir: string,
  rex: RexClient = createRexClient(),
): { stop(): void } {
  if (process.env.NAWABAN_DISABLE_REX_EVENTS === '1') {
    return { stop() {} }
  }
  const notified = new Set<string>()
  let stopped = false
  let child: ChildProcess | null = null
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null
  let backoffMs = RECONNECT_INITIAL_MS

  const scheduleReconnect = () => {
    if (stopped || reconnectTimer) return
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null
      connect()
    }, backoffMs)
    reconnectTimer.unref()
    backoffMs = Math.min(RECONNECT_MAX_MS, backoffMs * 2)
  }

  const connect = () => {
    if (stopped) return
    let buf = ''
    try {
      child = spawn(resolveRexBin(), ['events', '--json'], { stdio: ['ignore', 'pipe', 'ignore'] })
      child.stdout?.setEncoding('utf8')
      child.stdout?.on('data', (chunk: string) => {
        backoffMs = RECONNECT_INITIAL_MS
        buf += chunk
        let nl: number
        while ((nl = buf.indexOf('\n')) !== -1) {
          const line = buf.slice(0, nl)
          buf = buf.slice(nl + 1)
          const ev = parseRexEventLine(line)
          if (ev) void handleRexEvent(b, dir, ev, rex, notified).catch(() => {})
        }
      })
      child.on('error', () => {
        child = null
        scheduleReconnect()
      })
      child.on('exit', () => {
        child = null
        scheduleReconnect()
      })
    } catch {
      child = null
    }
  }

  connect()
  const stallTimer = setInterval(() => {
    if (!stopped) void checkStalledRexWorkers(b, rex, notified).catch(() => {})
  }, STALL_POLL_INTERVAL_MS)
  stallTimer.unref()

  return {
    stop() {
      stopped = true
      clearInterval(stallTimer)
      if (reconnectTimer) {
        clearTimeout(reconnectTimer)
        reconnectTimer = null
      }
      if (child && !child.killed) {
        try {
          child.kill('SIGTERM')
        } catch {}
      }
      child = null
    },
  }
}
