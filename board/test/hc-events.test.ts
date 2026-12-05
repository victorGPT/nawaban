import { expect, it } from 'vitest'
import { createHcEventDispatcher, parseHcEventLine, type HcEvent } from '../src/hc-events.ts'

it('parses terminal exit, done, label change, and status events from hc events JSON lines', () => {
  expect(parseHcEventLine('{"type":"terminal.exited","terminal":"t1"}')).toEqual({
    kind: 'terminal_exited',
    terminal: 't1',
    state: undefined,
  })
  expect(parseHcEventLine('{"type":"terminal.labels","address":"t2","labels":{"role":"orchestrator"}}')).toEqual({
    kind: 'terminal_labels_changed',
    terminal: 't2',
    role: 'orchestrator',
  })
  expect(parseHcEventLine('{"address":"t3","status":{"state":"done"}}')).toEqual({
    kind: 'terminal_done',
    terminal: 't3',
    state: 'done',
  })
  expect(parseHcEventLine('{"address":"t4","status":{"state":"working"}}')).toEqual({
    kind: 'terminal_status_changed',
    terminal: 't4',
    state: 'working',
  })
  expect(parseHcEventLine('not json')).toBeNull()
})

it('invalidates role cache immediately and debounces terminal settled callbacks', async () => {
  const roleUpdates: Array<[string, string | null | undefined]> = []
  const settled: HcEvent[] = []
  const dispatcher = createHcEventDispatcher({
    debounceMs: 25,
    onRoleInvalidated: (terminal, role) => roleUpdates.push([terminal, role]),
    onTerminalSettled: (ev) => {
      settled.push(ev)
    },
  })

  dispatcher.feedLine('{"type":"terminal.labels","terminal":"t1","labels":{"role":""}}')
  expect(roleUpdates).toEqual([['t1', '']])

  dispatcher.feedLine('{"terminal":"t2","status":{"state":"done"}}')
  dispatcher.feedLine('{"type":"terminal.exited","terminal":"t2"}')
  expect(roleUpdates).toEqual([
    ['t1', ''],
    ['t2', null],
  ])
  expect(settled).toHaveLength(0)

  await new Promise((r) => setTimeout(r, 60))
  expect(settled).toHaveLength(1)
  expect(settled[0]!.kind).toBe('terminal_exited')

  dispatcher.feedLine('{"terminal":"t3","status":{"state":"done"}}')
  dispatcher.dispose()
  await new Promise((r) => setTimeout(r, 60))
  expect(settled).toHaveLength(1)
})
