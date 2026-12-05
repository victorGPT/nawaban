import { listAllTasks, listProjectsCached, taskKey, type BoardHandle } from './daemon-store.ts'
import type { HcEvent } from './hc-events.ts'
import { mainCheckoutRealPathOf } from './host.ts'
import { liveOrchestratorInRepository, sentTo } from './terminals.ts'

export const DEFAULT_STARTUP_WATCHDOG_MS = 30_000

export interface WorkerTarget {
  task: string
  orchestrator: string
}

export interface WorkerWatchdogDeps {
  resolveTarget(terminal: string): Promise<WorkerTarget | null>
  notify(orchestrator: string, message: string): Promise<boolean>
  startupTimeoutMs?: number
}

interface TrackedWorker {
  startupTimer: ReturnType<typeof setTimeout> | null
  enteredWorking: boolean
  reportedDone: boolean
  lastBlockedMsg: string | null
}

export interface WorkerWatchdog {
  onEvent(ev: HcEvent): Promise<void>
  watchStartup(terminal: string): void
  dispose(): void
}

export function createWorkerWatchdog(deps: WorkerWatchdogDeps): WorkerWatchdog {
  const timeoutMs = deps.startupTimeoutMs ?? DEFAULT_STARTUP_WATCHDOG_MS
  const tracked = new Map<string, TrackedWorker>()
  let disposed = false

  const getOrCreate = (terminal: string): TrackedWorker => {
    let entry = tracked.get(terminal)
    if (!entry) {
      entry = { startupTimer: null, enteredWorking: false, reportedDone: false, lastBlockedMsg: null }
      tracked.set(terminal, entry)
    }
    return entry
  }

  const clearStartupTimer = (entry: TrackedWorker) => {
    if (entry.startupTimer) {
      clearTimeout(entry.startupTimer)
      entry.startupTimer = null
    }
  }

  const sendForTerminal = async (terminal: string, build: (t: WorkerTarget) => string) => {
    if (disposed) return
    const target = await deps.resolveTarget(terminal).catch(() => null)
    if (!target || target.orchestrator === terminal || disposed) return
    await deps.notify(target.orchestrator, build(target)).catch(() => false)
  }

  const watchStartup = (terminal: string) => {
    if (disposed) return
    const entry = getOrCreate(terminal)
    if (entry.enteredWorking) return
    clearStartupTimer(entry)
    entry.startupTimer = setTimeout(() => {
      entry.startupTimer = null
      if (disposed || entry.enteredWorking || entry.reportedDone) return
      void sendForTerminal(
        terminal,
        (t) => `看门狗：${terminal}（${t.task}）启动超时未进入 working，可能卡在信任/权限弹窗（hc read ${terminal}）`,
      )
    }, timeoutMs)
  }

  const onEvent = async (ev: HcEvent): Promise<void> => {
    if (disposed) return
    if (ev.kind === 'terminal_started') {
      watchStartup(ev.terminal)
      return
    }

    if (ev.kind === 'terminal_status_changed') {
      const entry = getOrCreate(ev.terminal)
      if (ev.state === 'working') {
        entry.enteredWorking = true
        entry.lastBlockedMsg = null
        clearStartupTimer(entry)
        return
      }
      if (ev.state === 'blocked') {
        clearStartupTimer(entry)
        const detail = ev.msg?.trim() || '等待确认/权限'
        if (entry.lastBlockedMsg === detail) return
        entry.lastBlockedMsg = detail
        await sendForTerminal(
          ev.terminal,
          (t) => `阻塞：${ev.terminal}（${t.task}）${detail}（hc read ${ev.terminal}）`,
        )
      }
      return
    }

    if (ev.kind === 'terminal_done') {
      const entry = getOrCreate(ev.terminal)
      clearStartupTimer(entry)
      entry.lastBlockedMsg = null
      if (entry.reportedDone) return
      entry.reportedDone = true
      const detail = ev.msg?.trim() ? `：${ev.msg.trim()}` : ''
      await sendForTerminal(ev.terminal, (t) => `完工：${ev.terminal}（${t.task}）已报 done${detail}`)
      return
    }

    if (ev.kind === 'terminal_exited') {
      const entry = tracked.get(ev.terminal)
      if (entry) clearStartupTimer(entry)
      const alreadyDone = entry?.reportedDone ?? false
      tracked.delete(ev.terminal)
      if (!alreadyDone) {
        await sendForTerminal(ev.terminal, (t) => `退出：${ev.terminal}（${t.task}）终端已退出，请核查票状态`)
      }
    }
  }

  const dispose = () => {
    disposed = true
    for (const entry of tracked.values()) clearStartupTimer(entry)
    tracked.clear()
  }

  return { onEvent, watchStartup, dispose }
}

export function createBoardWorkerWatchdog(handle: BoardHandle): WorkerWatchdog {
  return createWorkerWatchdog({
    async resolveTarget(terminal: string) {
      const tasks = await listAllTasks(handle.board, { state: 'open', label: { terminal } }).catch(() => [])
      const held = tasks[0]
      if (!held) return null
      const proj = listProjectsCached(handle.dir).find((p) => p.name === held.channel.toLowerCase())
      if (!proj) return null
      const root = (await mainCheckoutRealPathOf(proj.path)) ?? proj.path
      const orchestrator = await liveOrchestratorInRepository(root).catch(() => null)
      if (!orchestrator || orchestrator === terminal) return null
      return { task: taskKey(held), orchestrator }
    },
    notify: (orchestrator, message) => sentTo(orchestrator, message),
  })
}
