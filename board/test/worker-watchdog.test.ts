import { expect, it } from 'vitest'
import { createWorkerWatchdog } from '../src/worker-watchdog.ts'

it('cancels startup watchdog once worker enters working with zero further notifications', async () => {
  const sent: Array<[string, string]> = []
  const wd = createWorkerWatchdog({
    startupTimeoutMs: 40,
    resolveTarget: async () => ({ task: 'NW-1', orchestrator: 't-orch' }),
    notify: async (orch, msg) => (sent.push([orch, msg]), true),
  })

  await wd.onEvent({ kind: 'terminal_started', terminal: 't-w1' })
  await wd.onEvent({ kind: 'terminal_status_changed', terminal: 't-w1', state: 'working' })
  await new Promise((r) => setTimeout(r, 80))

  expect(sent).toEqual([])
  wd.dispose()
})

it('notifies orchestrator when a worker stalls at startup or hits a blocked dialog', async () => {
  const sent: Array<[string, string]> = []
  const wd = createWorkerWatchdog({
    startupTimeoutMs: 30,
    resolveTarget: async () => ({ task: 'NW-2', orchestrator: 't-orch' }),
    notify: async (orch, msg) => (sent.push([orch, msg]), true),
  })

  await wd.onEvent({ kind: 'terminal_started', terminal: 't-w2' })
  await new Promise((r) => setTimeout(r, 60))
  expect(sent).toHaveLength(1)
  expect(sent[0]![0]).toBe('t-orch')
  expect(sent[0]![1]).toContain('启动超时未进入 working')

  await wd.onEvent({ kind: 'terminal_status_changed', terminal: 't-w2', state: 'blocked', msg: 'trust dialog' })
  await wd.onEvent({ kind: 'terminal_status_changed', terminal: 't-w2', state: 'blocked', msg: 'trust dialog' })
  expect(sent).toHaveLength(2)
  expect(sent[1]![1]).toContain('阻塞：t-w2（NW-2）trust dialog')
  wd.dispose()
})

it('reports done once and skips abnormal exit alert after done, but alerts on unexpected exit', async () => {
  const sent: Array<[string, string]> = []
  const wd = createWorkerWatchdog({
    startupTimeoutMs: 50,
    resolveTarget: async (terminal) => ({ task: terminal === 't-w3' ? 'NW-3' : 'NW-4', orchestrator: 't-orch' }),
    notify: async (orch, msg) => (sent.push([orch, msg]), true),
  })

  await wd.onEvent({ kind: 'terminal_done', terminal: 't-w3', msg: 'PR #12 ready' })
  await wd.onEvent({ kind: 'terminal_exited', terminal: 't-w3' })
  expect(sent).toHaveLength(1)
  expect(sent[0]![1]).toContain('完工：t-w3（NW-3）已报 done：PR #12 ready')

  await wd.onEvent({ kind: 'terminal_exited', terminal: 't-w4' })
  expect(sent).toHaveLength(2)
  expect(sent[1]![1]).toContain('退出：t-w4（NW-4）终端已退出')
  wd.dispose()
})
