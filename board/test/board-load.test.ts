import { createServer } from 'node:net'
import { execFile } from 'node:child_process'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AddressInfo, Socket } from 'node:net'
import { beforeEach, expect, it } from 'vitest'
import { board } from '@vercel/board'
import { local } from '@vercel/board/backend-local'
import { registerSchemas } from '../src/schemas.ts'
import { boardData, tasksOf } from '../src/views.ts'

const CLI = new URL('../src/cli.ts', import.meta.url).pathname
const LONGER_THAN_THE_HOOK_MAY_TAKE = { timeout: 40_000 }
const TASKS = 60
let team: ReturnType<typeof board>

beforeEach(async () => {
  team = board({ backend: local({ memory: true }), url: 'http://127.0.0.1:1/api/board' })
  await registerSchemas(team)
  for (let n = 0; n < TASKS; n++) await team.tasks.create('proj', { text: `第 ${n} 张`, labels: { key: `T-${n}` } })
})

function countingCalls() {
  const seen = { listed: 0, events: 0 }
  const tasks = { ...team.tasks, list: (...args: Parameters<typeof team.tasks.list>) => (seen.listed++, team.tasks.list(...args)) }
  const poll = async (...args: Parameters<typeof team.poll>) => {
    const page = await team.poll(...args)
    seen.events += page.events.length
    return page
  }
  return { seen, counted: new Proxy(team, { get: (t, name) => (name === 'tasks' ? tasks : name === 'poll' ? poll : Reflect.get(t, name, t)) }) }
}
const rowOf = async (from: typeof team, id: string) => {
  const data = await boardData(from, 'proj')
  return (data.columns as { tasks: { id: string }[] }[]).flatMap((c) => c.tasks).find((t) => t.id === id)
}

it('reads only the events written since it last drew the board, and draws what a first read draws', async () => {
  const { seen, counted } = countingCalls()
  await boardData(counted, 'proj')
  const firstRead = seen.events
  const [first] = (await team.tasks.list({ channel: 'proj', label: { key: 'T-0' } })).tasks
  const note = await team.reply(first!.message.id, '进展：写了一半')
  await boardData(counted, 'proj')
  expect(firstRead).toBeGreaterThan(TASKS / 2)
  expect(seen.events - firstRead).toBeLessThan(5)
  await team.edit(note.id, '进展：改过')
  expect(await rowOf(counted, 'T-0')).toEqual(await rowOf(team, 'T-0'))
  expect(await rowOf(counted, 'T-0')).toMatchObject({ progress: { body: '进展：改过' } })
})

it('lists every task without asking the board to scan them once per page', async () => {
  const { seen, counted } = countingCalls()
  expect(await tasksOf(counted, 'proj')).toHaveLength(TASKS)
  expect(seen.listed).toBe(1)
})

it('lets a waiting request in while it draws the board', async () => {
  let served = false
  setImmediate(() => (served = true))
  await boardData(team, 'proj')
  expect(served).toBe(true)
})

it('ends a background hook on its own when the board takes the connection and never answers', LONGER_THAN_THE_HOOK_MAY_TAKE, async () => {
  const held: Socket[] = []
  const stalled = createServer((socket) => void held.push(socket))
  await new Promise<void>((up) => stalled.listen(0, '127.0.0.1', up))
  const dir = await mkdtemp(join(tmpdir(), 'nawaban-stalled-'))
  const env = { ...process.env, BOARD_URL: `http://127.0.0.1:${(stalled.address() as AddressInfo).port}/api/board`, BOARD_TOKEN: 't', NAWABAN_BOARD_DIR: dir, CLAUDE_CODE_SESSION_ID: 'aaaa1111-0000-0000-0000-000000000000' }
  const killedAfterMs = 30_000
  const ended = (argv: string[], input: string) =>
    new Promise<boolean>((done) => {
      const child = execFile('node', [CLI, 'hook', ...argv], { env, timeout: killedAfterMs, killSignal: 'SIGKILL' }, (error) => done(!error?.killed))
      child.stdin!.end(input)
    })
  const onItsOwn = await Promise.all([
    ended(['progress'], JSON.stringify({ session_id: 'aaaa1111-0000-0000-0000-000000000000', cwd: dir })),
    ended(['renew', '--session', 'aaaa1111-0000-0000-0000-000000000000'], ''),
  ])
  expect(held.length).toBeGreaterThan(0)
  for (const socket of held) socket.destroy()
  stalled.close()
  expect(onItsOwn).toEqual([true, true])
})
