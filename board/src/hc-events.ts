import { spawn, type ChildProcess } from 'node:child_process'

export type HcEventKind =
  | 'terminal_started'
  | 'terminal_exited'
  | 'terminal_done'
  | 'terminal_labels_changed'
  | 'terminal_status_changed'

export interface HcEvent {
  kind: HcEventKind
  terminal: string
  role?: string | null
  state?: string
  msg?: string
}

interface RawHcEvent {
  type?: string
  kind?: string
  event?: string
  terminal?: string
  address?: string
  id?: string
  state?: string
  status?: { state?: string; msg?: string } | string | null
  labels?: Record<string, string | null> | null
}

const START_HINT = /(?:create|start|spawn|open)/i
const EXIT_HINT = /(?:exit|close|kill|remove|dead|gone)/i
const LABEL_HINT = /label/i
const DEFAULT_DEBOUNCE_MS = 1_500

export function parseHcEventLine(line: string): HcEvent | null {
  const trimmed = line.trim()
  if (!trimmed || !trimmed.startsWith('{')) return null
  let raw: RawHcEvent
  try {
    raw = JSON.parse(trimmed) as RawHcEvent
  } catch {
    return null
  }
  const terminal = raw.terminal ?? raw.address ?? raw.id
  if (!terminal || typeof terminal !== 'string') return null

  const typeName = String(raw.type ?? raw.kind ?? raw.event ?? '')
  const statusState =
    typeof raw.status === 'string'
      ? raw.status
      : raw.status && typeof raw.status === 'object'
        ? raw.status.state
        : undefined
  const msg = raw.status && typeof raw.status === 'object' ? raw.status.msg : undefined
  const state = statusState ?? raw.state

  if (EXIT_HINT.test(typeName) || state === 'exited' || state === 'dead' || state === 'closed') {
    return { kind: 'terminal_exited', terminal, state, msg }
  }
  if (START_HINT.test(typeName)) {
    return { kind: 'terminal_started', terminal, state, msg }
  }
  if (LABEL_HINT.test(typeName) || (raw.labels && typeof raw.labels === 'object')) {
    const role = raw.labels && 'role' in raw.labels ? (raw.labels.role ?? null) : undefined
    return { kind: 'terminal_labels_changed', terminal, role }
  }
  if (state === 'done') {
    return { kind: 'terminal_done', terminal, state, msg }
  }
  if (state) {
    return { kind: 'terminal_status_changed', terminal, state, msg }
  }
  return null
}

export interface HcEventCallbacks {
  onRoleInvalidated?: (terminal: string, role?: string | null) => void
  onTerminalSettled?: (event: HcEvent) => void | Promise<void>
  onEvent?: (event: HcEvent) => void | Promise<void>
  debounceMs?: number
}

export interface HcEventDispatcher {
  feedLine(line: string): void
  dispose(): void
}

export function createHcEventDispatcher(callbacks: HcEventCallbacks): HcEventDispatcher {
  const debounceMs = callbacks.debounceMs ?? DEFAULT_DEBOUNCE_MS
  const timers = new Map<string, ReturnType<typeof setTimeout>>()
  let disposed = false

  return {
    feedLine(line: string) {
      if (disposed) return
      const ev = parseHcEventLine(line)
      if (!ev) return
      if (ev.kind === 'terminal_labels_changed' || ev.kind === 'terminal_exited') {
        callbacks.onRoleInvalidated?.(ev.terminal, ev.kind === 'terminal_exited' ? null : ev.role)
      }
      if (callbacks.onEvent) {
        void callbacks.onEvent(ev)
      }
      if ((ev.kind === 'terminal_exited' || ev.kind === 'terminal_done') && callbacks.onTerminalSettled) {
        const prev = timers.get(ev.terminal)
        if (prev) clearTimeout(prev)
        const timer = setTimeout(() => {
          timers.delete(ev.terminal)
          if (!disposed) void callbacks.onTerminalSettled?.(ev)
        }, debounceMs)
        timers.set(ev.terminal, timer)
      }
    },
    dispose() {
      disposed = true
      for (const timer of timers.values()) clearTimeout(timer)
      timers.clear()
    },
  }
}

export interface HcEventWatcher {
  stop(): void
}

const RECONNECT_INITIAL_MS = 1_000
const RECONNECT_MAX_MS = 30_000

export function startHcEventWatcher(callbacks: HcEventCallbacks): HcEventWatcher {
  if (process.env.NAWABAN_DISABLE_HC_EVENTS === '1') {
    return { stop() {} }
  }
  const dispatcher = createHcEventDispatcher(callbacks)
  let child: ChildProcess | null = null
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null
  let stopped = false
  let backoffMs = RECONNECT_INITIAL_MS

  const scheduleReconnect = () => {
    if (stopped || reconnectTimer) return
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null
      connect()
    }, backoffMs)
    backoffMs = Math.min(RECONNECT_MAX_MS, backoffMs * 2)
  }

  const connect = () => {
    if (stopped) return
    let buf = ''
    try {
      child = spawn('hc', ['events', '--json'], { stdio: ['ignore', 'pipe', 'ignore'] })
      child.stdout?.setEncoding('utf8')
      child.stdout?.on('data', (chunk: string) => {
        backoffMs = RECONNECT_INITIAL_MS
        buf += chunk
        let nl: number
        while ((nl = buf.indexOf('\n')) !== -1) {
          const line = buf.slice(0, nl)
          buf = buf.slice(nl + 1)
          dispatcher.feedLine(line)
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

  return {
    stop() {
      stopped = true
      dispatcher.dispose()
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
