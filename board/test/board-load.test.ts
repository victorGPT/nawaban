import { createServer } from 'node:net'
import { execFile } from 'node:child_process'
import { chmod, mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AddressInfo, Socket } from 'node:net'
import { beforeEach, expect, it } from 'vitest'
import { board } from '@vercel/board'
import { local } from '@vercel/board/backend-local'
import { registerSchemas } from '../src/schemas.ts'
import { pushRepo, type Poster } from '../src/github-push.ts'
import { settleIssueTasks } from '../src/github-tasks.ts'
import { listen, site, verifier } from '../src/server.ts'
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

const REQUESTS_ONE_COMMAND_MAY_MAKE = 20
const OPEN_TICKETS = 120

it('answers json, status and retire from one read of the kept board, however many tickets are open', { timeout: 60_000 }, async () => {
  const dir = await mkdtemp(join(tmpdir(), 'nawaban-kept-cli-'))
  await writeFile(join(dir, 'web-token'), 'web-secret\n')
  let handler: ReturnType<typeof site>
  const asked: string[] = []
  let open = 0
  let mostOpen = 0
  const server = await listen(async (request) => {
    asked.push(new URL(request.url).pathname)
    mostOpen = Math.max(mostOpen, ++open)
    return handler(request).finally(() => open--)
  }, 0)
  const port = (server.address() as AddressInfo).port
  const url = `http://127.0.0.1:${port}/api/board`
  const kept = board({ backend: local({ memory: true }), authenticate: verifier('t', 'victor'), url })
  await registerSchemas(kept)
  for (let n = 0; n < OPEN_TICKETS; n++) await kept.tasks.create('proj', { text: `第 ${n} 张`, labels: { key: `K-${n}` } })
  handler = site(kept, { dir, webToken: 'web-secret', boardToken: 't', port })
  const bin = join(dir, 'bin')
  await mkdir(bin)
  await writeFile(join(bin, 'hc'), '#!/bin/sh\necho \'{"terminals":[]}\'\n')
  await chmod(join(bin, 'hc'), 0o755)
  const env = { ...process.env, PATH: `${bin}:${process.env.PATH}`, BOARD_URL: url, BOARD_TOKEN: 't', NAWABAN_BOARD_DIR: dir, CLAUDE_CODE_SESSION_ID: 'aaaa1111-0000-0000-0000-000000000000' }
  const ran = (...argv: string[]) => new Promise<{ code: number; out: string }>((done) => execFile('node', [CLI, ...argv], { env }, (error, out, err) => done({ code: error ? Number(error.code) : 0, out: out + err })))
  for (const argv of [['json', 'board', '--project', 'proj'], ['status', '--project', 'proj'], ['retire']]) {
    asked.length = 0
    mostOpen = 0
    const r = await ran(...argv)
    expect([argv[0], r.code], r.out).toEqual([argv[0], 0])
    expect(asked.length, argv.join(' ')).toBeLessThan(REQUESTS_ONE_COMMAND_MAY_MAKE)
    expect(mostOpen, argv.join(' ')).toBeLessThan(REQUESTS_ONE_COMMAND_MAY_MAKE)
  }
  expect(JSON.parse((await ran('json', 'board', '--project', 'proj')).out).columns[0].tasks).toHaveLength(OPEN_TICKETS)
  server.close()
})

const REPO = 'acme/proj'
const ISSUES = 30
const refusesEveryCall = (name: string) => async () => {
  throw new Error(`${name} must not be asked`)
}
const posterThatMustNotBeAsked = new Proxy({} as Poster, { get: (_, name) => refusesEveryCall(String(name)) })
const issueThreads = async () => {
  const roots = []
  for (let n = 1; n <= ISSUES; n++) roots.push(await team.post('proj', { text: `issue ${n}`, labels: { issue: `${REPO}#${n}`, state: 'open' } }))
  return roots
}
async function turnsGivenToWaitingRequestsDuring(work: () => Promise<unknown>) {
  let turns = 0
  let working = true
  const turn = () => {
    turns++
    if (working) setImmediate(turn)
  }
  setImmediate(turn)
  await work()
  working = false
  return turns
}

const ONE_ISSUE_TAKES_MS = 30
const readingSlowly = () => {
  const slowly = <A extends unknown[], R>(read: (...args: A) => R) => (...args: A) => {
    const until = performance.now() + ONE_ISSUE_TAKES_MS
    while (performance.now() < until);
    return read(...args)
  }
  return new Proxy(team, { get: (t, name) => (name === 'thread' ? slowly(t.thread) : Reflect.get(t, name, t)) })
}

it('lets waiting requests in between the issues of a push round and of a settle round', async () => {
  const known = Array.from({ length: ISSUES }, (_, n) => ({ number: n + 1 }))
  for (const root of await issueThreads()) await team.reply(root.id, '岳说的一句话')
  expect(await turnsGivenToWaitingRequestsDuring(() => settleIssueTasks(readingSlowly(), 'proj', REPO, known))).toBeGreaterThanOrEqual(ISSUES - 1)
  expect(await turnsGivenToWaitingRequestsDuring(() => pushRepo(readingSlowly(), 'proj', REPO, posterThatMustNotBeAsked))).toBeGreaterThanOrEqual(ISSUES - 1)
})

it('finishes a push round in few turns when little is to be read, however busy the board is', async () => {
  for (const root of await issueThreads()) await team.reply(root.id, '岳说的一句话')
  expect(await turnsGivenToWaitingRequestsDuring(() => pushRepo(team, 'proj', REPO, posterThatMustNotBeAsked))).toBeLessThan(ISSUES / 2)
})

it('lists no tasks, and reads only threads someone replied in, to find what a push round sends', async () => {
  const [talked] = await issueThreads()
  await team.reply(talked!.id, '岳说的一句话')
  const { task: reopened } = await team.tasks.create('proj', { text: '重开的', labels: { 'issue-root': talked!.id } })
  await team.reply(reopened.id, '重开后的一句话')
  const read: string[] = []
  let listed = 0
  const counted = new Proxy(team, {
    get: (t, name) =>
      name === 'tasks'
        ? { ...t.tasks, list: (...args: Parameters<typeof t.tasks.list>) => (listed++, t.tasks.list(...args)) }
        : name === 'thread'
          ? (...args: Parameters<typeof t.thread>) => (read.push(args[0]), t.thread(...args))
          : Reflect.get(t, name, t),
  })
  expect(await pushRepo(counted, 'proj', REPO, posterThatMustNotBeAsked)).toEqual({ unpushed: 0 })
  expect({ read: read.sort(), listed }).toEqual({ read: [talked!.id, reopened.id].sort(), listed: 0 })
})
