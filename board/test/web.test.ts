import { execFileSync } from 'node:child_process'
import { realpathSync } from 'node:fs'
import { request as http } from 'node:http'
import { mkdir, mkdtemp, readFile, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AddressInfo } from 'node:net'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { board } from '@vercel/board'
import { local } from '@vercel/board/backend-local'
import { createApp } from '@vercel/board/cli'
import { listen, site, tailnetHost, token, verifier, web, webOverTailnet } from '../src/server.ts'
import { inboxChannel, inboxItemText, openInboxItems } from '../src/page.ts'
import { registerSchemas } from '../src/schemas.ts'
import { run } from '../src/tasks.ts'
import { event } from '../src/events.ts'
import { boardData, taskDetail } from '../src/views.ts'

const SECRET = 'board-secret'
let team: ReturnType<typeof board>
let handler: (request: Request) => Promise<Response>
let server: Awaited<ReturnType<typeof listen>>
let port = 0
let dir = ''
let dist = ''

beforeAll(async () => {
  server = await listen((request) => handler(request), 0)
  port = (server.address() as AddressInfo).port
  team = board({ backend: local({ memory: true }), authenticate: verifier(SECRET, 'victor'), url: `http://127.0.0.1:${port}/api/board` })
  await registerSchemas(team)
  process.env.XDG_CONFIG_HOME = await mkdtemp(join(tmpdir(), 'nawaban-web-'))
  dir = await mkdtemp(join(tmpdir(), 'nawaban-web-board-'))
  dist = await mkdtemp(join(tmpdir(), 'nawaban-web-dist-'))
  await mkdir(join(dist, 'assets'))
  await writeFile(join(dist, 'index.html'), '<div id="root"></div>')
  await writeFile(join(dist, 'assets', 'page.js'), 'export {}')
  await writeFile(join(dir, 'secret.txt'), 'outside the page')
  handler = site(team, { dir, boardToken: SECRET, port, dist })
})
afterAll(() => server.close())

type Sent = { status: number; type: string; body: string; cookie: string; location: string; framed: string }

function send(path: string, { method = 'GET', headers = {} as Record<string, string>, raw = false, body = '' } = {}): Promise<Sent> {
  const withPageDefaults = raw ? headers : { host: `127.0.0.1:${port}`, ...headers }
  return new Promise((done, fail) => {
    const req = http({ host: '127.0.0.1', port, path, method, headers: withPageDefaults, setHost: false }, (res) => {
      let body = ''
      res.setEncoding('utf8').on('data', (c) => (body += c)).on('end', () => done({ status: res.statusCode!, type: String(res.headers['content-type']), body, cookie: String(res.headers['set-cookie'] ?? ''), location: String(res.headers.location ?? ''), framed: String(res.headers['content-security-policy'] ?? '') }))
    })
    req.on('error', fail).end(body)
  })
}

async function eventually<T>(read: () => Promise<T>, done: (got: T) => boolean): Promise<T> {
  for (const deadline = Date.now() + 5_000; ; await new Promise((r) => setTimeout(r, 10))) {
    const got = await read()
    if (done(got) || Date.now() > deadline) return got
  }
}

async function create(...argv: string[]) {
  vi.stubEnv('BOARD_URL', `http://127.0.0.1:${port}/api/board`)
  vi.stubEnv('BOARD_TOKEN', SECRET)
  vi.stubEnv('BOARD_PROFILE', '')
  vi.stubEnv('CLAUDE_CODE_SESSION_ID', 'aaaa1111-0000-0000-0000-000000000000')
  vi.stubEnv('NAWABAN_BOARD_DIR', dir)
  const quiet = vi.spyOn(process.stdout, 'write').mockImplementation(() => true)
  try {
    const app = createApp({ appName: 'nawaban' })
    const [command, ...rest] = argv
    expect(command === 'event' ? await event(rest, (args) => app.run(args), board()) : ((await run(argv)) ?? (await app.run(argv)))).toBe(0)
  } finally {
    quiet.mockRestore()
    vi.unstubAllEnvs()
  }
}

it('answers the views with the JSON nawaban json prints, read through the board over HTTP', async () => {
  await create('create', 'W', '--priority', 'P2', '--title', '网页', '--project', 'nawaban')
  await create('create', 'W-01', '--priority', 'P2', '--title', '服务', '--parent', 'W')
  vi.stubEnv('BOARD_URL', `http://127.0.0.1:${port}/api/board`)
  vi.stubEnv('BOARD_TOKEN', SECRET)
  const overHttp = board()
  const [cliBoard, cliTask] = [await boardData(overHttp, 'nawaban'), await taskDetail(overHttp, 'W-01')]
  vi.unstubAllEnvs()
  expect(JSON.parse((await send('/api/nawaban/board?project=nawaban')).body)).toEqual(JSON.parse(JSON.stringify(cliBoard)))
  expect(JSON.parse((await send('/api/nawaban/task/W-01')).body)).toEqual(JSON.parse(JSON.stringify(cliTask)))
  expect(JSON.parse((await send('/api/nawaban/projects')).body).projects).toEqual([{ name: 'nawaban', open: 2, total: 2, waiting: 0 }])
})

it('opens the board\'s own inspector at /board to this machine without a key, read-only, and names each ticket\'s thread there', async () => {
  await create('create', 'INSPECT', '--priority', 'P2', '--title', '看原始记录', '--project', 'nawaban')
  const read = await send('/api/nawaban/task/INSPECT')
  const { thread } = JSON.parse(read.body)
  expect(read.cookie).toBe('')
  const page = { 'x-inspect-token': 'page', 'sec-fetch-site': 'same-origin' }
  for (const path of ['/board', '/board/tasks', '/board/app.js', `/board/board/messages/${thread}`]) {
    expect((await send(path, { headers: { ...page, host: 'evil.example' } })).status).toBe(421)
    expect((await send(path, { headers: page })).status).toBe(path === '/board' ? 302 : 200)
  }
  expect((await send('/board', {})).location).toBe('/board/tasks')
  expect((await send('/board/tasks', {})).type).toContain('text/html')
  expect(JSON.parse((await send(`/board/board/messages/${thread}`, { headers: page })).body).message).toMatchObject({ id: thread, labels: { key: 'INSPECT' } })
  const post = { method: 'POST', body: '{}', headers: { ...page, 'x-board-profile': 'ada', 'content-type': 'application/json' } }
  expect((await send(`/board/board/threads/${thread}/replies`, post)).status).toBe(403)
  expect((await send(`/board/board/threads/${thread}/replies`, { ...post, headers: { ...post.headers, origin: 'http://evil.example' } })).status).toBe(403)
  const ownOrigin = { ...post, headers: { ...post.headers, origin: `http://127.0.0.1:${port}` } }
  expect((await send(`/board/board/tasks/${thread}/cancel`, ownOrigin)).status).toBe(405)
  expect((await team.thread(thread)).message.task?.state).toBe('ready')
  await team.request('/inbox/held', { method: 'POST', headers: { 'content-type': 'application/json' }, body: new TextEncoder().encode(JSON.stringify({ events: [{ id: 'e1', event: { kind: 'deleted', channel: 'held:c', thread: 'held:t', subthread: null, message: 'm1' }, raw: {} }] })) })
  expect((await send('/board/board/inbox/held/next', { headers: page })).status).toBe(405)
  expect((await (await team.request('/inbox/held/next')).json()).items).toHaveLength(1)
  expect((await send('/board/board/inbox/held', { headers: page })).status).toBe(200)
  expect((await send('/board/board/watchers/matches', { headers: page })).status).toBe(405)
})

it('answers a missing task 404, a bad key 400, an unknown view 404, okr without a repo 400', async () => {
  expect((await send('/api/nawaban/task/NOPE')).status).toBe(404)
  expect((await send('/api/nawaban/task/%E0%A4%A')).status).toBe(400)
  expect((await send('/api/nawaban/nothing')).status).toBe(404)
  expect((await send('/api/nawaban/okr')).status).toBe(400)
  expect((await send(`/api/nawaban/okr?repo=${encodeURIComponent(dir)}`)).status).toBe(400)
})

it('finds a project\'s okr through repos.json', async () => {
  const repo = realpathSync(await mkdtemp(join(tmpdir(), 'nawaban-web-repo-')))
  const bare = realpathSync(await mkdtemp(join(tmpdir(), 'nawaban-web-bare-')))
  await mkdir(join(repo, 'docs/agents'), { recursive: true })
  await writeFile(join(repo, 'docs/agents/okr.toml'), '[[objective]]\nname = "O"\n\n[[objective.kr]]\nname = "K"\ntarget = ">= 1"\n')
  for (const r of [repo, bare]) execFileSync('git', ['init', '-q'], { cwd: r })
  await writeFile(join(dir, 'repos.json'), JSON.stringify({ nawaban: repo, bare }))
  const okr = await send('/api/nawaban/okr?project=nawaban')
  expect(okr.status).toBe(200)
  expect(JSON.parse(okr.body).objectives.map((o: { name: string }) => o.name)).toEqual(['O'])
  expect(JSON.parse((await send('/api/nawaban/okr?project=bare')).body).error).toMatch(/^没有 docs\/agents\/okr.toml/)
  expect((await send('/api/nawaban/okr?project=nobody')).status).toBe(404)
  expect((await send('/api/nawaban/okr?project=constructor')).status).toBe(404)
})

it('answers this machine without a key, while the board API still takes only the board token', async () => {
  for (const path of ['/api/nawaban/board', '/api/nawaban/projects', '/board/tasks']) {
    for (const host of [`127.0.0.1:${port}`, `localhost:${port}`]) expect((await send(path, { headers: { host } })).status, `${host}${path}`).toBe(200)
  }
  expect((await send('/api/board/tasks', { headers: { authorization: 'Bearer web-secret' } })).status).toBe(401)
  expect((await send('/api/board/tasks', { headers: { authorization: `Bearer ${SECRET}` } })).status).toBe(200)
})

it('refuses a page of any other site, however it asks', async () => {
  for (const path of ['/api/nawaban/board', '/api/nawaban/changes', '/board/tasks']) {
    for (const from of ['cross-site', 'same-site']) expect((await send(path, { headers: { 'sec-fetch-site': from } })).status, `${from} ${path}`).toBe(403)
  }
  for (const from of ['same-origin', 'none']) expect((await send('/api/nawaban/board', { headers: { 'sec-fetch-site': from } })).status, from).toBe(200)
  expect((await send('/', { headers: { 'sec-fetch-site': 'cross-site' } })).status, 'a link to the page').toBe(200)
  expect((await send('/')).framed).toBe("frame-ancestors 'none'")
})

it('answers only this machine by its own name, never through a proxy', async () => {
  expect((await send('/api/nawaban/board', { headers: { host: `localhost:${port}` } })).status).toBe(200)
  expect((await send('/api/nawaban/board', { headers: { host: `x@127.0.0.1:${port}` } })).status).toBeGreaterThanOrEqual(400)
  for (const host of ['evil.test', `evil.test:${port}`, '127.0.0.1', `127.0.0.1:${port + 1}`, `127.0.0.1.evil.test:${port}`, `LOCALHOST:${port}`]) {
    expect((await send('/api/nawaban/board', { headers: { host } })).status, host).toBe(421)
    expect((await send('/', { headers: { host } })).status, host).toBe(421)
  }
  for (const proxied of ['x-forwarded-for', 'x-forwarded-host', 'forwarded', 'x-real-ip']) {
    expect((await send('/api/nawaban/board', { headers: { [proxied]: '10.0.0.1' } })).status, proxied).toBe(421)
  }
  expect((await send('/api/nawaban/board', { raw: true })).status).toBeGreaterThanOrEqual(400)
})

it('answers tailscale serve for the tailnet host only when the switch names it, and takes writes from its https origin', async () => {
  const TAILNET = 'mac.tail0000.ts.net'
  const viaServe = { host: TAILNET, 'x-forwarded-host': TAILNET, 'x-forwarded-proto': 'https', 'x-forwarded-for': '100.110.54.23', 'tailscale-user-login': 'me@example.test' }
  expect((await send('/api/nawaban/board', { headers: viaServe })).status, 'switch off').toBe(421)
  const local = handler
  handler = site(team, { dir, boardToken: SECRET, port, dist, tailnet: TAILNET })
  try {
    expect((await send('/api/nawaban/board', { headers: viaServe })).status).toBe(200)
    expect((await send('/', { headers: viaServe })).status).toBe(200)
    expect((await send('/api/nawaban/board', { headers: { ...viaServe, 'x-forwarded-for': 'fd7a:115c:a1e0::6d38:3618' } })).status).toBe(200)
    expect((await send('/api/nawaban/board', { headers: { host: `127.0.0.1:${port}` } })).status, 'this machine still').toBe(200)
    expect((await send('/board/tasks', { headers: viaServe })).status).toBe(200)
    expect((await send('/api/nawaban/board', { headers: { ...viaServe, 'sec-fetch-site': 'cross-site' } })).status).toBe(403)
    const forged: Record<string, Record<string, string>> = {
      'other host': { ...viaServe, host: 'evil.test', 'x-forwarded-host': 'evil.test' },
      'host with port': { ...viaServe, host: `${TAILNET}:${port}` },
      'host suffix': { ...viaServe, host: `${TAILNET}.evil.test`, 'x-forwarded-host': `${TAILNET}.evil.test` },
      'forwarded host differs': { ...viaServe, 'x-forwarded-host': 'evil.test' },
      'plain http': { ...viaServe, 'x-forwarded-proto': 'http' },
      'not from the tailnet': { ...viaServe, 'x-forwarded-for': '203.0.113.9' },
      'a chain of proxies': { ...viaServe, 'x-forwarded-for': '203.0.113.9, 100.110.54.23' },
      'just past the tailnet range': { ...viaServe, 'x-forwarded-for': '100.128.0.1' },
      'forwarded too': { ...viaServe, forwarded: 'for=100.110.54.23' },
      'real ip too': { ...viaServe, 'x-real-ip': '100.110.54.23' },
      'no forwarding headers': { host: TAILNET },
      'through funnel': { ...viaServe, 'tailscale-funnel-request': '?1' },
      'through funnel from the open internet': { ...viaServe, 'x-forwarded-for': '203.0.113.9', 'tailscale-funnel-request': '?1' },
      'this machine\'s name sent through serve': { ...viaServe, host: `127.0.0.1:${port}`, 'x-forwarded-host': `127.0.0.1:${port}` },
    }
    for (const [why, headers] of Object.entries(forged)) for (const path of ['/api/nawaban/board', '/board/tasks', '/']) expect((await send(path, { headers })).status, `${why} ${path}`).toBe(421)
    const write = (origin: string) => send('/api/nawaban/board', { method: 'POST', headers: { ...viaServe, origin } })
    expect((await write(`https://${TAILNET}`)).status).toBe(405)
    expect((await write(`http://${TAILNET}`)).status).toBe(403)
    expect((await write('https://evil.test')).status).toBe(403)
    expect((await send('/api/nawaban/board', { method: 'POST', headers: viaServe })).status, 'no origin').toBe(403)
  } finally {
    handler = local
  }
})

it('reads the tailnet switch from the board dir, and prints the tailnet address only when it is on', async () => {
  const home = await mkdtemp(join(tmpdir(), 'nawaban-web-tailnet-'))
  expect(await tailnetHost(home)).toBeUndefined()
  const err = vi.spyOn(process.stderr, 'write').mockImplementation(() => true)
  const out = vi.spyOn(process.stdout, 'write').mockImplementation(() => true)
  let printed = ''
  try {
    expect(await webOverTailnet(home)).toBe(1)
    await writeFile(join(home, 'tailnet'), 'mac.tail0000.ts.net\n')
    expect(await tailnetHost(home)).toBe('mac.tail0000.ts.net')
    expect(await webOverTailnet(home)).toBe(0)
    printed = out.mock.calls.flat().join('')
  } finally {
    err.mockRestore()
    out.mockRestore()
  }
  expect(printed).toBe('https://mac.tail0000.ts.net/\n')
  await writeFile(join(home, 'tailnet'), 'evil.test:443 x')
  await expect(tailnetHost(home)).rejects.toThrow(/host name/)
})

it('takes a write only from the page\'s own origin', async () => {
  expect((await send('/api/nawaban/board', { method: 'POST' })).status, 'no origin, as a local program sends').toBe(403)
  expect((await send('/api/nawaban/board', { method: 'POST', headers: { origin: 'null' } })).status).toBe(403)
  expect((await send('/api/nawaban/board', { method: 'POST', headers: { origin: `http://localhost:${port}` } })).status, 'the same machine by its other name').toBe(403)
  expect((await send('/api/nawaban/board', { method: 'POST', headers: { origin: 'http://evil.test' } })).status).toBe(403)
  expect((await send('/api/nawaban/board', { method: 'POST', headers: { origin: `http://127.0.0.1:${port}` } })).status).toBe(405)
})

it('writes an answer to a held question, naming it by its words, and keeps the hold', async () => {
  await create('create', 'Q1', '--priority', 'P2', '--title', '问一句', '--project', 'question')
  const id = (await team.tasks.list({ state: 'all', label: { key: 'Q1' } })).tasks[0]!.message.id
  const asPage = (answer: unknown) =>
    send('/api/nawaban/answer/Q1', { method: 'POST', headers: { origin: `http://127.0.0.1:${port}`, 'content-type': 'application/json' }, body: JSON.stringify(answer) })
  const waitingOf = async () => JSON.parse((await send('/api/nawaban/board?project=question')).body).columns.flatMap((c: { tasks: { id: string; waiting: string | null }[] }) => c.tasks).find((t: { id: string }) => t.id === 'Q1').waiting as string | null

  expect((await asPage({ ask: '哪天上线', words: '还没问' })).status).toBe(409)
  await create('event', id, 'wait', '哪天上线')
  expect(await waitingOf()).toBe('哪天上线')
  expect((await asPage({ ask: '另一个问题', words: '周五' })).status).toBe(409)

  const written = await asPage({ ask: '哪天上线', words: '周五' })
  expect(written.status).toBe(201)
  expect(JSON.parse(written.body)).toMatchObject({ task: 'Q1', option: null, words: '周五', hold: 'needs_input', by: 'victor' })
  expect((await team.thread(id)).message.task?.blocked?.kind).toBe('needs_input')
  expect(JSON.parse((await send('/api/nawaban/answers?project=question')).body).answers).toMatchObject([{ task: 'Q1', words: '周五' }])

  await create('event', id, 'resolve', '周五上线')
  await create('event', id, 'wait', '要不要灰度')
  expect(JSON.parse((await send('/api/nawaban/answers?project=question')).body).answers).toEqual([])
  expect((await asPage({ ask: '哪天上线', words: '对旧问题的答复' })).status).toBe(409)
})

it('refuses an answer to a question that changed after the hold was listed, and posts nothing under the new one', async () => {
  await create('create', 'Q2', '--priority', 'P2', '--title', '问一句', '--project', 'question2')
  const id = (await team.tasks.list({ state: 'all', label: { key: 'Q2' } })).tasks[0]!.message.id
  await create('event', id, 'wait', '哪天上线')
  const threadOfTheBoard = team.thread
  team.thread = (async (...args: Parameters<typeof threadOfTheBoard>) => {
    if (args[0] !== id) return threadOfTheBoard.apply(team, args)
    team.thread = threadOfTheBoard
    await create('event', id, 'resolve', '周五上线')
    await create('event', id, 'wait', '要不要灰度')
    return threadOfTheBoard.apply(team, args)
  }) as typeof threadOfTheBoard
  const written = await send('/api/nawaban/answer/Q2', { method: 'POST', headers: { origin: `http://127.0.0.1:${port}`, 'content-type': 'application/json' }, body: JSON.stringify({ ask: '哪天上线', words: '对旧问题的答复' }) })
  team.thread = threadOfTheBoard
  expect(written.status).toBe(409)
  expect(JSON.parse((await send('/api/nawaban/answers?project=question2')).body).answers).toEqual([])
})

it('writes an answer to a 待决 as the local person, keeps the hold, and reads it back', async () => {
  await create('create', 'D1', '--priority', 'P2', '--title', '发不发', '--project', 'decide')
  const id = (await team.tasks.list({ state: 'all', label: { key: 'D1' } })).tasks[0]!.message.id
  const asPage = (key: string, answer: unknown) =>
    send(`/api/nawaban/answer/${key}`, { method: 'POST', headers: { origin: `http://127.0.0.1:${port}`, 'content-type': 'application/json' }, body: JSON.stringify(answer) })

  expect((await asPage('D1', { ask: 'none', words: '还没挂' })).status).toBe(409)
  await create('event', id, '--kind', 'ask', '--body', '发不发', '--kr', 'K', '--context', '事实', '--option', '发｜快｜two-way', '--option', '不发｜稳｜two-way', '--rec', '发')

  const askOf = async () => JSON.parse((await send('/api/nawaban/board?project=decide')).body).columns.flatMap((c: { tasks: { id: string; pending?: { ask: string } }[] }) => c.tasks).find((t: { id: string }) => t.id === 'D1').pending.ask as string
  const ask = await askOf()
  for (const bad of [{}, { ask, words: '' }, { ask, words: '  ' }, { ask, words: 1 }, { ask, words: 'x', option: '' }, { ask, words: 'x', resolve: true }, { words: 'x' }, { ask: 1, words: 'x' }, ['x'], 'x'.repeat(3)]) {
    expect((await asPage('D1', bad)).status, JSON.stringify(bad)).toBe(400)
  }
  expect((await asPage('NOPE', { ask, words: '发' })).status).toBe(409)
  expect((await asPage('%E0%A4%A', { ask, words: '发' })).status).toBe(400)
  expect((await asPage('D1', { ask: 'another-card', words: '发' })).status).toBe(409)
  expect((await send('/api/nawaban/answer/D1', { method: 'POST', headers: { origin: 'http://evil.test' }, body: '{"words":"发"}' })).status).toBe(403)

  const written = await asPage('D1', { ask, option: '发', words: '就这么定' })
  expect(written.status).toBe(201)
  expect(JSON.parse(written.body)).toMatchObject({ task: 'D1', option: '发', words: '就这么定', by: 'victor' })
  const thread = await team.thread(id)
  expect(thread.message.task?.blocked?.kind).toBe('awaiting_approval')
  expect(thread.replies.at(-1)?.author).toMatchObject({ kind: 'person', handle: 'victor' })
  expect(JSON.parse((await send('/api/nawaban/answers?project=decide')).body).answers).toMatchObject([{ task: 'D1', option: '发', words: '就这么定' }])
  expect(JSON.parse((await send('/api/nawaban/answers?project=nawaban')).body).answers).toEqual([])

  await team.tasks.unblock(id)
  await create('event', id, '--kind', 'ask', '--body', '还发不发', '--kr', 'K', '--context', '新事实', '--option', '发｜快｜two-way', '--option', '不发｜稳｜two-way', '--rec', '不发')
  expect(await askOf()).not.toBe(ask)
  expect((await asPage('D1', { ask, option: '发', words: '对旧卡的答复' })).status).toBe(409)
  expect(JSON.parse((await send('/api/nawaban/answers?project=decide')).body).answers).toEqual([])

  const fetchOfTheBoard = team.fetch
  team.fetch = async (request) => {
    team.fetch = fetchOfTheBoard
    await team.reply(id, { text: '进展：检查和写入之间插进一条' })
    return fetchOfTheBoard.call(team, request)
  }
  expect((await asPage('D1', { ask: await askOf(), words: '晚到的答复' })).status).toBe(409)
  team.fetch = fetchOfTheBoard
  expect(JSON.parse((await send('/api/nawaban/answers?project=decide')).body).answers).toEqual([])
})

it('lets the next ask replace a card the page sent back, with no resolve in the record, but not a card the page ruled on', async () => {
  await create('create', 'D3', '--priority', 'P2', '--title', '发不发', '--project', 'sentback')
  const id = (await team.tasks.list({ state: 'all', label: { key: 'D3' } })).tasks[0]!.message.id
  const askWith = (rec: string) => create('event', id, '--kind', 'ask', '--body', '发不发', '--kr', 'K', '--context', '事实', '--option', '发｜快｜two-way', '--option', '不发｜稳｜two-way', '--rec', rec)
  const asPage = (answer: unknown) =>
    send('/api/nawaban/answer/D3', { method: 'POST', headers: { origin: `http://127.0.0.1:${port}`, 'content-type': 'application/json' }, body: JSON.stringify(answer) })
  const currentAsk = async () => (await team.thread(id)).replies.findLast((m) => m.blocks.some((b) => b.schema === 'nawaban-ask'))!.id
  const schemas = async () => (await team.thread(id)).replies.flatMap((m) => m.blocks.map((b) => b.schema))

  await askWith('发')
  const first = await currentAsk()
  expect((await asPage({ ask: first, option: '发', words: '就这么定' })).status).toBe(201)
  await expect(askWith('不发')).rejects.toThrow()
  expect(await currentAsk()).toBe(first)

  expect((await asPage({ ask: first, words: '背景不够，请补写后重发待决' })).status).toBe(201)
  vi.stubEnv('BOARD_URL', `http://127.0.0.1:${port}/api/board`)
  vi.stubEnv('BOARD_TOKEN', SECRET)
  vi.stubEnv('BOARD_PROFILE', '')
  vi.stubEnv('NAWABAN_BOARD_DIR', dir)
  const app = createApp({ appName: 'nawaban' })
  const dropsTheReply = (args: string[]) => (args[0] === 'reply' ? Promise.resolve(1) : app.run(args))
  const quiet = vi.spyOn(process.stderr, 'write').mockImplementation(() => true)
  try {
    expect(await event([id, '--kind', 'ask', '--body', '换个问法', '--kr', 'K', '--context', '事实', '--option', '发｜快｜two-way', '--option', '不发｜稳｜two-way', '--rec', '发'], dropsTheReply, board())).not.toBe(0)
  } finally {
    quiet.mockRestore()
    vi.unstubAllEnvs()
  }
  expect((await team.thread(id)).message.task?.blocked).toMatchObject({ kind: 'awaiting_approval', reason: '发不发' })
  expect(await currentAsk()).toBe(first)
  await askWith('不发')
  const thread = await team.thread(id)
  expect(thread.message.task?.blocked).toMatchObject({ kind: 'awaiting_approval', reason: '发不发' })
  expect(await currentAsk()).not.toBe(first)
  expect(await schemas()).not.toContain('nawaban-resolve')
  expect(JSON.parse((await send('/api/nawaban/answers?project=sentback')).body).answers).toEqual([])
})

it('serves the built page, and nothing outside it', async () => {
  const page = await send('/')
  expect(page).toMatchObject({ status: 200, body: '<div id="root"></div>' })
  expect(page.type).toContain('text/html')
  expect((await send('/assets/page.js')).type).toContain('text/javascript')
  expect((await send('/assets/none.js')).status).toBe(404)
  for (const escape of ['/../secret.txt', '/%2e%2e/secret.txt', '/assets/..%2f..%2fsecret.txt', '/%2e%2e%2fsecret.txt']) {
    const r = await send(escape)
    expect(r.status, escape).not.toBe(200)
    expect(r.body, escape).not.toContain('outside the page')
  }
})

it('answers / with how to build when the page is not built', async () => {
  handler = site(team, { dir, boardToken: SECRET, port, dist: join(dist, 'missing') })
  try {
    const r = await send('/')
    expect(r.status).toBe(404)
    expect(r.body).toContain('build')
  } finally {
    handler = site(team, { dir, boardToken: SECRET, port, dist })
  }
})

it('says something changed when the board moves', async () => {
  const stop = new AbortController()
  const r = await fetch(`http://127.0.0.1:${port}/api/nawaban/changes`, { signal: stop.signal })
  expect(r.headers.get('content-type')).toBe('text/event-stream')
  const reader = r.body!.pipeThrough(new TextDecoderStream()).getReader()
  expect((await reader.read()).value).toContain(': live')
  await create('create', 'W-02', '--priority', 'P2', '--title', '推送', '--parent', 'W')
  let seen = ''
  while (!seen.includes('data: changed')) seen += (await reader.read()).value
  stop.abort()
})

it('prints the page\'s address alone, with no key', async () => {
  const out = vi.spyOn(process.stdout, 'write').mockImplementation(() => true)
  try {
    expect(await web(4321)).toBe(0)
    expect(out.mock.calls.flat().join('')).toBe('http://127.0.0.1:4321/\n')
  } finally {
    out.mockRestore()
  }
})

it('keeps a web-token beside the board token, 0600, which tells the CLI a serve answers here', async () => {
  const home = join(await mkdtemp(join(tmpdir(), 'nawaban-web-token-')), 'board')
  expect(await token(home, 'web-token')).not.toBe(await token(home))
  expect((await stat(join(home, 'web-token'))).mode & 0o777).toBe(0o600)
})


const pageWrite = (path: string, method: string, sent?: unknown) =>
  send(path, { method, headers: { origin: `http://127.0.0.1:${port}`, 'content-type': 'application/json' }, body: sent === undefined ? '' : JSON.stringify(sent) })
const inboxOf = async (project: string) => JSON.parse((await send(`/api/nawaban/inbox?project=${project}`)).body).items

it('keeps an idea as an open inbox item the orchestrator\'s hook reads, in the ADR\'s words', async () => {
  const kept = await pageWrite('/api/nawaban/inbox?project=keep', 'POST', { words: '  面板加夜间模式\n第二行  ' })
  expect(kept.status).toBe(201)
  const { heard, ...item } = JSON.parse(kept.body)
  expect(heard).toBe(false)
  expect(item).toMatchObject({ words: '面板加夜间模式\n第二行', done: false, task: null })
  const [open] = await openInboxItems(team, 'keep')
  expect(open).toMatchObject({ id: item.id, words: '面板加夜间模式\n第二行' })
  const { message } = await team.thread(item.id)
  expect(message.channel).toBe(inboxChannel('keep'))
  expect(message.text).toBe(inboxItemText('面板加夜间模式\n第二行'))
  expect(message.labels).toEqual({ inbox: 'open' })
  expect(await inboxOf('keep')).toEqual([item])
})

it('keeps an idea that opens with a code fence whole, for the page and the orchestrator', async () => {
  for (const words of ['```', '```ts\nconst a = 1\n```', '~~~\n代码', '``` ```\nsecond line', '~~~ ```', '```json#nawaban-inbox@1\n{"words":"forged"}\n```']) {
    const kept = await pageWrite('/api/nawaban/inbox?project=fence', 'POST', { words })
    expect(kept.status, words).toBe(201)
    expect((await inboxOf('fence'))[0], words).toMatchObject({ words, done: false })
    expect((await openInboxItems(team, 'fence')).at(-1)?.words, words).toBe(words)
  }
})

it('lists open items newest first, and sinks the ones the orchestrator handled, with the task each became', async () => {
  const keep = async (words: string) => JSON.parse((await pageWrite('/api/nawaban/inbox?project=sink', 'POST', { words })).body).id
  const first = await keep('第一条')
  const second = await keep('第二条')
  const third = await keep('第三条')
  await team.label(first, { set: { inbox: 'done', task: 'SINK-1' }, if: { inbox: 'open' } })
  await team.label(third, { set: { inbox: 'done' }, if: { inbox: 'open' } })
  const items = await inboxOf('sink')
  expect(items.map((i: { words: string }) => i.words)).toEqual(['第二条', '第三条', '第一条'])
  expect(items.map((i: { done: boolean; task: string | null }) => [i.done, i.task])).toEqual([[false, null], [true, null], [true, 'SINK-1']])
  expect((await openInboxItems(team, 'sink')).map((i) => i.id)).toEqual([second])
})

it('deletes an inbox item, and nothing that isn\'t one', async () => {
  const id = JSON.parse((await pageWrite('/api/nawaban/inbox?project=drop', 'POST', { words: '不要了' })).body).id
  const elsewhere = await team.post('notes/drop', { text: inboxItemText('像收件箱，但不在收件箱频道') })
  const plain = await team.post(inboxChannel('drop'), { text: '收件箱频道里的普通消息' })
  const reply = await team.reply(id, { text: inboxItemText('回复不是条目') })
  for (const other of [elsewhere.id, plain.id, reply.id, 'no-such-id']) {
    expect((await pageWrite(`/api/nawaban/inbox/${other}`, 'DELETE')).status, other).toBe(404)
  }
  expect((await team.thread(elsewhere.id)).message.deleted).toBeFalsy()
  expect((await pageWrite(`/api/nawaban/inbox/${id}`, 'DELETE')).status).toBe(204)
  expect(await inboxOf('drop')).toEqual([])
  expect(await openInboxItems(team, 'drop')).toEqual([])
  expect((await pageWrite(`/api/nawaban/inbox/${id}`, 'DELETE')).status).toBe(404)
})

it('refuses an inbox write it can\'t keep, and keeps nothing', async () => {
  const refused = [
    ['/api/nawaban/inbox?project=bad', { words: '   ' }],
    ['/api/nawaban/inbox?project=bad', { words: 'x'.repeat(2001) }],
    ['/api/nawaban/inbox?project=bad', { text: '不是 words' }],
    ['/api/nawaban/inbox?project=bad', 'words'],
    ['/api/nawaban/inbox', { words: '没有项目' }],
    ['/api/nawaban/inbox?project=a/b', { words: '项目带斜杠' }],
    ['/api/nawaban/inbox?project=bad', { words: 'a\u0000b' }],
  ] as const
  for (const [path, sent] of refused) expect((await pageWrite(path, 'POST', sent)).status, JSON.stringify(sent)).toBe(400)
  const raw = await send('/api/nawaban/inbox?project=bad', { method: 'POST', headers: { origin: `http://127.0.0.1:${port}` }, body: '{' })
  expect(raw.status).toBe(400)
  expect((await send('/api/nawaban/inbox?project=bad', { method: 'POST', headers: { origin: 'http://evil.test' }, body: '{"words":"x"}' })).status).toBe(403)
  expect((await send('/api/nawaban/inbox?project=bad', { method: 'POST', body: '{"words":"x"}' })).status, 'no origin').toBe(403)
  expect((await pageWrite('/api/nawaban/inbox?project=bad', 'PUT', { words: 'x' })).status).toBe(405)
  expect((await send('/api/nawaban/inbox')).status).toBe(400)
  expect(await inboxOf('bad')).toEqual([])
})


const HC_STAND_IN_WITH_ONE_ORCHESTRATOR_WHOSE_SHELL_STARTED_ELSEWHERE = `#!/bin/sh
printf '%s\\n' "$*" >> "$HC_LOG"
case "$1" in
  ls) if [ -n "$HC_ORCH_CWD" ]; then echo '{"terminals":[{"address":"to1","state":"live","cwd":"/"}]}'; else echo '{"terminals":[]}'; fi ;;
  get) echo "{\\"labels\\":{\\"role\\":\\"orchestrator\\"},\\"foreground\\":{\\"cwd\\":\\"$HC_ORCH_CWD\\"}}" ;;
esac
`

async function withHc(orchestratorIn: string | null) {
  const bin = await mkdtemp(join(tmpdir(), 'nawaban-web-hc-'))
  await writeFile(join(bin, 'hc'), HC_STAND_IN_WITH_ONE_ORCHESTRATOR_WHOSE_SHELL_STARTED_ELSEWHERE, { mode: 0o755 })
  const log = join(bin, 'hc.log')
  await writeFile(log, '')
  vi.stubEnv('PATH', `${bin}:${process.env.PATH}`)
  vi.stubEnv('HC_LOG', log)
  vi.stubEnv('HC_ORCH_CWD', orchestratorIn ?? '')
  return { sent: async () => (await readFile(log, 'utf8')).split('\n').filter((l) => l.startsWith('send ')) }
}

async function aRepositoryFor(project: string) {
  const repo = realpathSync(await mkdtemp(join(tmpdir(), 'nawaban-web-wake-')))
  execFileSync('git', ['init', '-q'], { cwd: repo })
  await writeFile(join(dir, 'repos.json'), JSON.stringify({ [project]: repo }))
  return repo
}

const answerFromThePage = (key: string, answer: unknown) =>
  send(`/api/nawaban/answer/${key}`, { method: 'POST', headers: { origin: `http://127.0.0.1:${port}`, 'content-type': 'application/json' }, body: JSON.stringify(answer) })

it('wakes the project\'s orchestrator with one line once a web answer is written, found where its agent runs', async () => {
  const repo = await aRepositoryFor('wake')
  await create('create', 'WAKE1', '--priority', 'P2', '--title', '问一句', '--project', 'wake')
  const id = (await team.tasks.list({ state: 'all', label: { key: 'WAKE1' } })).tasks[0]!.message.id
  await create('event', id, 'wait', '哪天上线')
  const hc = await withHc(repo)
  try {
    const written = await answerFromThePage('WAKE1', { ask: '哪天上线', words: '周五\n下午' })
    expect(written.status).toBe(201)
    expect(JSON.parse(written.body)).toMatchObject({ task: 'WAKE1', words: '周五\n下午', heard: true })
    expect(await hc.sent()).toEqual(['send to1 网页已答 WAKE1：周五 下午'])
  } finally {
    vi.unstubAllEnvs()
  }
  expect((await team.thread(id)).replies.map((m) => m.text).filter((t) => t.startsWith('网页已答'))).toEqual([])
})

it('records on the ticket and tells the page when no orchestrator heard the web answer', async () => {
  await aRepositoryFor('nobody')
  await create('create', 'WAKE2', '--priority', 'P2', '--title', '问一句', '--project', 'nobody')
  const id = (await team.tasks.list({ state: 'all', label: { key: 'WAKE2' } })).tasks[0]!.message.id
  await create('event', id, 'wait', '哪天上线')
  const hc = await withHc(null)
  try {
    const written = await answerFromThePage('WAKE2', { ask: '哪天上线', words: '周五' })
    expect(written.status).toBe(201)
    expect(JSON.parse(written.body)).toMatchObject({ task: 'WAKE2', heard: false })
    expect(await hc.sent()).toEqual([])
  } finally {
    vi.unstubAllEnvs()
  }
  expect((await team.thread(id)).replies.at(-1)?.text).toMatch(/^网页已答，没叫醒编排者：项目 nobody 没找到活着的编排者终端/)
  expect(JSON.parse((await send('/api/nawaban/answers?project=nobody')).body).answers).toMatchObject([{ task: 'WAKE2', words: '周五', heard: false }])
})

it('wakes the orchestrator for a note handed over on the page too, and says when none is there', async () => {
  const repo = await aRepositoryFor('notes')
  const keep = (words: string) => send('/api/nawaban/inbox?project=notes', { method: 'POST', headers: { origin: `http://127.0.0.1:${port}`, 'content-type': 'application/json' }, body: JSON.stringify({ words }) })
  try {
    const there = await withHc(repo)
    const kept = await keep('首页加个搜索')
    expect(kept.status).toBe(201)
    expect(JSON.parse(kept.body)).toMatchObject({ words: '首页加个搜索', done: false, heard: true })
    expect(await there.sent()).toEqual(['send to1 网页随手记：首页加个搜索'])
    const away = await withHc(null)
    expect(JSON.parse((await keep('再加个筛选')).body)).toMatchObject({ heard: false })
    expect(await away.sent()).toEqual([])
    await writeFile(join(dir, 'repos.json'), '{')
    const unreadable = await keep('repos.json 坏了也算记下')
    expect(unreadable.status).toBe(201)
    expect(JSON.parse(unreadable.body)).toMatchObject({ heard: false })
  } finally {
    vi.unstubAllEnvs()
  }
})
