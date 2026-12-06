import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { readCursor, readTaskDelta } from '../src/cursor.ts'
import { ensureSchemasOnce, openLocalBoard, type BoardHandle } from '../src/daemon-store.ts'

let tmp: string
let dir: string
let handle: BoardHandle

beforeEach(async () => {
  tmp = mkdtempSync(join(tmpdir(), 'nawaban-cursor-'))
  dir = join(tmp, 'board')
  mkdirSync(dir, { recursive: true })
  handle = openLocalBoard({ dir, memory: true })
  await ensureSchemasOnce(handle.board, dir)
})

afterEach(async () => {
  await handle.close()
  rmSync(tmp, { recursive: true, force: true })
})

it('returns full thread on first --delta read, 1-line empty delta when unchanged, and only new replies after updates', async () => {
  const { task } = await handle.board.tasks.create('demo', { text: 'Delta task\n\n## Acceptance criteria\n- fast', labels: { key: 'D-10' } })
  const r1 = await handle.board.as('cc-w1').reply(task.id, '进展：第一步完成')
  const r2 = await handle.board.as('cc-w1').reply(task.id, '进展：第二步完成')

  const first = await readTaskDelta(handle.board, dir, 'cc-orch', task, { delta: true })
  expect(first.incremental).toBe(false)
  expect(first.replies.map((r) => r.id)).toEqual([r1.id, r2.id])
  expect(first.text).toContain('Delta task')
  expect(first.text).toContain('第一步完成')
  expect(readCursor(dir, 'cc-orch', task.id)).toBe(r2.id)

  const second = await readTaskDelta(handle.board, dir, 'cc-orch', task, { delta: true })
  expect(second.incremental).toBe(true)
  expect(second.replies).toEqual([])
  expect(second.text).toBe(`✓ D-10 无新增事件（游标 #${r2.id}）`)

  const r3 = await handle.board.as('cc-w1').reply(task.id, '进展：第三步完成')
  const third = await readTaskDelta(handle.board, dir, 'cc-orch', task, { delta: true })
  expect(third.incremental).toBe(true)
  expect(third.replies.map((r) => r.id)).toEqual([r3.id])
  expect(third.text).toContain('第三步完成')
  expect(third.text).not.toContain('第一步完成')
  expect(readCursor(dir, 'cc-orch', task.id)).toBe(r3.id)
})

it('isolates cursors per actor and supports explicit --since without mutating stored cursor', async () => {
  const { task } = await handle.board.tasks.create('demo', { text: 'Multi actor\n\n## 验收\n- ok', labels: { key: 'D-11' } })
  const r1 = await handle.board.as('cc-w1').reply(task.id, '第一条')
  const r2 = await handle.board.as('cc-w1').reply(task.id, '第二条')

  await readTaskDelta(handle.board, dir, 'cc-a', task, { delta: true })
  const bFirst = await readTaskDelta(handle.board, dir, 'cc-b', task, { delta: true })
  expect(bFirst.incremental).toBe(false)
  expect(bFirst.replies).toHaveLength(2)

  const explicit = await readTaskDelta(handle.board, dir, 'cc-a', task, { since: `#${r1.id}` })
  expect(explicit.incremental).toBe(true)
  expect(explicit.replies.map((r) => r.id)).toEqual([r2.id])
  expect(readCursor(dir, 'cc-a', task.id)).toBe(r2.id)
})
