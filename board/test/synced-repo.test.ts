import { execFile } from 'node:child_process'
import { chmod, mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import type { AddressInfo } from 'node:net'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { block, board } from '@vercel/board'
import { local } from '@vercel/board/backend-local'
import { deliverAsSignedWebhook, importOnlySync, pollRepo, recordRound, refusingGithubWrites, switchOnceEveryOpenIssueHasATask, type Reader } from '../src/github-sync.ts'
import { markerOf, openIssuesWithoutAnOpenTask, settleIssueTasks } from '../src/github-tasks.ts'
import { pushRepo, writtenHereFirst, type Poster } from '../src/github-push.ts'
import { editingAsTheRootsAuthor, listen, verifier } from '../src/server.ts'
import { BoardReadCache, findProjectByPath, type BoardHandle } from '../src/daemon-store.ts'
import { handleHook, resetHookCaches } from '../src/hook-engine.ts'
import { registerSchemas } from '../src/schemas.ts'

const ROOT = new URL('../..', import.meta.url).pathname
const HOOKS = join(ROOT, 'hooks')
const CLI = join(ROOT, 'board/src/cli.ts')
const REPO = 'acme/roubao'
const SECRET = 'test-secret'
const WEBHOOK = 'webhook-secret'
const SESSION = 'aaaa1111-0000-0000-0000-000000000000'
const EVERY_STEP_STARTS_A_NODE_OR_A_SHELL = { timeout: 120_000 }
const OKR = '[[objective]]\nname = "听得懂需求"\n\n[[objective.kr]]\nname = "意图准确率"\ntarget = ">= 95"\n'
const yue = { id: 42, login: 'yuebutong', type: 'User' }
const sh = promisify(execFile)

type Issue = Record<string, unknown> & { number: number; state: string; updated_at: string }
const world: { issues: Issue[]; comments: Record<string, unknown>[] } = { issues: [], comments: [] }
let clock = Date.parse('2026-11-24T10:00:00Z')
const tick = () => new Date((clock += 60_000)).toISOString().replace('.000', '')
const issue = (number: number): Issue => ({
  id: 5000 + number, number, title: `issue ${number}`, body: 'x', state: 'open', user: yue, labels: [], assignees: [],
  html_url: `https://github.com/${REPO}/issues/${number}`, created_at: '2026-11-24T00:00:00Z', updated_at: tick(),
})
let commentsEverMade = 0
function commentOn(number: number, body: string) {
  const at = tick()
  world.comments.push({ id: 9000 + commentsEverMade++, body, user: yue, created_at: at, updated_at: at,
    html_url: `https://github.com/${REPO}/issues/${number}#c`, issue_url: `https://api.github.com/repos/${REPO}/issues/${number}` })
  world.issues.find((i) => i.number === number)!.updated_at = at
}
const reader: Reader = {
  list: async (path) => {
    const n = /issues\/(\d+)\/comments/.exec(path)?.[1]
    if (n) return world.comments.filter((c) => (c.issue_url as string).endsWith(`/${n}`))
    return path.includes('/issues/comments') ? world.comments : world.issues
  },
  one: async (path) => {
    const n = Number(/issues\/(\d+)$/.exec(path)?.[1])
    return n ? world.issues.find((i) => i.number === n) : { id: 7, name: 'roubao', full_name: REPO, owner: { login: 'acme', id: 9 } }
  },
  now: async () => new Date(clock + 60_000).toISOString(),
}

let team: ReturnType<typeof board>
let server: Awaited<ReturnType<typeof listen>>
let env: Record<string, string> = {}
let tmp = ''
let dir = ''
let url = ''
const checkouts: Record<string, string> = {}
const githubWrites: string[] = []

beforeAll(async () => {
  globalThis.fetch = refusingGithubWrites(async (input, init) => {
    const request = new Request(input, init)
    if (request.method !== 'GET') githubWrites.push(`${request.method} ${request.url}`)
    return new Response('{}', { status: 404 })
  })
  server = await listen((request) => team.fetch(request), 0)
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/board`
  const sync = { github: importOnlySync({ repos: { [REPO]: 'roubao' }, reader: 'x' }, 'ghp_test', WEBHOOK) }
  team = board({ backend: local({ memory: true }), authenticate: verifier(SECRET, 'victor'), url, sync })
  await registerSchemas(team)
  tmp = await mkdtemp(join(tmpdir(), 'nawaban-synced-'))
  await mkdir(join(tmp, 'bin'))
  await writeFile(join(tmp, 'bin/hc'), `#!/bin/sh\necho "{\\"labels\\":{\\"role\\":\\"orchestrator\\"},\\"pid\\":${process.pid}}"\n`)
  await writeFile(join(tmp, 'bin/gh'), `#!/bin/sh\necho "$(pwd) $@" >> ${tmp}/gh.log\nif [ "$1 $2" = "pr view" ]; then cat ${tmp}/pr.json; exit 0; fi\necho gh down >&2\nexit 1\n`)
  await Promise.all(['hc', 'gh'].map((b) => chmod(join(tmp, 'bin', b), 0o755)))
  for (const project of ['nawaban', 'roubao']) {
    const checkout = join(tmp, project)
    await mkdir(join(checkout, 'docs/agents'), { recursive: true })
    await writeFile(join(checkout, 'docs/agents/orchestrator.md'), '规矩正文\n')
    await sh('git', ['init', '-q', '-b', 'main', checkout])
    checkouts[project] = checkout
  }
  await writeFile(join(checkouts.roubao!, 'docs/agents/issue-tracker.md'), '# Issue tracker: GitHub\n')
  await writeFile(join(checkouts.roubao!, 'docs/agents/okr.toml'), OKR)
  dir = join(tmp, 'board')
  await mkdir(dir)
  await writeFile(join(dir, 'repos.json'), JSON.stringify(checkouts))
  await writeFile(join(dir, 'github-sync.json'), JSON.stringify({ repos: { [REPO]: 'roubao' }, reader: 'x' }))
  env = {
    PATH: `${join(tmp, 'bin')}:${process.env.PATH}`,
    HOME: tmp,
    BOARD_URL: url,
    BOARD_TOKEN: SECRET,
    NAWABAN_BOARD_DIR: dir,
    XDG_CONFIG_HOME: join(tmp, 'config'),
    CLAUDE_CODE_SESSION_ID: SESSION,
    HC_TERMINAL_ID: 't1',
  }
  world.issues.push(issue(1730))
  await poll()
})
afterAll(() => server.close())

async function poll() {
  const deliver = deliverAsSignedWebhook((request) => team.fetch(request), url, WEBHOOK)
  for (let round = 0; round < 2; round++) {
    await pollRepo(REPO, dir, reader, deliver, clock, (known) => settleIssueTasks(team, 'roubao', REPO, known, editingAsTheRootsAuthor(team, url, SECRET, 'victor')))
    await recordRound(dir, REPO)
    await switchOnceEveryOpenIssueHasATask(dir, REPO, (issues) => openIssuesWithoutAnOpenTask(team, 'roubao', issues))
    await new Promise((done) => setTimeout(done, 300))
  }
}

function run(what: string[], cwd: string, input = '') {
  return new Promise<{ code: number; out: string; err: string }>((resolve) => {
    const child = execFile(what[0]!, what.slice(1), { cwd, env }, (error, out, err) => resolve({ code: error ? Number(error.code) : 0, out, err }))
    child.stdin!.end(input)
  })
}
const hook = async (event: string, checkout: string, input: Record<string, unknown> = {}) => {
  resetHookCaches()
  const handle: BoardHandle = { board: team, dir, remote: false, cache: new BoardReadCache(), close: async () => {} }
  const v = await handleHook(handle, 'claude', event, JSON.stringify({ session_id: SESSION, cwd: checkout, ...input }), { cwd: checkout, env })
  return { code: v.exitCode, out: v.stdout ?? '', err: v.stderr ?? '' }
}
const nawaban = async (checkout: string, ...argv: string[]) => {
  const r = await run(['node', CLI, ...argv], checkout)
  expect(r.code, `${argv.join(' ')}: ${r.err}`).toBe(0)
  return r.out
}
const shownAt = async (checkout: string, ref: string) =>
  JSON.parse(await nawaban(checkout, 'show', ref, '--json')) as { message: { text: string; task: { state: string; claim: { actor: string } } }; replies: { text: string }[] }
async function pendingLine(checkout: string, session: string) {
  const r = await hook('Stop', checkout, { session_id: session, stop_hook_active: false })
  expect(r.code, r.err).toBe(0)
  return r.out.trim() ? (JSON.parse(r.out).systemMessage as string) : null
}

const orchestratorScenarios = [
  {
    project: 'nawaban',
    key: 'NW-1',
    title: '要密钥',
    raise: async () => {
      await nawaban(checkouts.nawaban!, 'create', 'NW-1', '--priority', 'P2', '--title', '要密钥', '--project', 'nawaban')
      await nawaban(checkouts.nawaban!, 'event', 'NW-1', 'wait', '给密钥')
    },
    settle: () => nawaban(checkouts.nawaban!, 'event', 'NW-1', 'resolve', '给了'),
  },
  {
    project: 'roubao',
    key: 'ROUBAO-1730',
    title: 'issue 1730',
    raise: async () => {
      commentOn(1730, '待决：片源接入走哪条？')
      await poll()
    },
    settle: async () => {
      commentOn(1730, '已决：走 A')
      await poll()
    },
  },
]

describe('编排者窗口：GitHub 同步仓库和板上项目结果相同', () => {
  for (const { project, key, title, raise, settle } of orchestratorScenarios) {
    it(`${project}：开工打出索引，记一件待决后提示行列出它，再一轮说无变化，答了以后归零`, EVERY_STEP_STARTS_A_NODE_OR_A_SHELL, async () => {
      const checkout = checkouts[project]!
      expect(findProjectByPath(dir, checkout)?.name).toBe(project)
      const start = await hook('SessionStart', checkout)
      expect(start.code, start.err).toBe(0)
      const startCtx = JSON.parse(start.out).hookSpecificOutput.additionalContext as string
      expect(startCtx).toContain(`[nawaban:${project}]`)
      expect(startCtx).toContain('规矩正文')
      const session = `s-${project}`
      expect(await pendingLine(checkout, session)).toBe('待决 0 件')
      expect(await pendingLine(checkout, session)).toBeNull()

      await raise()
      expect(await pendingLine(checkout, session)).toMatch(new RegExp(`^待决 1 件：${key} \\S.*｜说「同步」看待决$`))
      expect(await pendingLine(checkout, session)).toBe('待决 1 件（无变化）')
      const afterRaise = JSON.parse((await hook('SessionStart', checkout)).out).hookSpecificOutput.additionalContext as string
      expect(afterRaise).toContain(title)

      await settle()
      expect(await pendingLine(checkout, session)).toBe('待决 0 件')
      expect(githubWrites).toEqual([])
    })
  }
})

async function placeholderThread(number: number) {
  const root = await team.post('roubao', {
    id: `issue-root-${number}`,
    text: `Issue #${number}\nhttps://github.com/${REPO}/issues/${number}`,
    labels: { issue: `${REPO}#${number}`, key: `ROUBAO-${number}`, 'title-awaits-github': 'yes' },
  })
  await team.sync(root.id, `github:${REPO}:issue:${number}`)
  await team.reply(root.id, { text: '早先记的' })
}

it('还没拉到的 issue 先挂占位线程，轮询拉到后同一条线程变成票、换上标题，回复还在上面', EVERY_STEP_STARTS_A_NODE_OR_A_SHELL, async () => {
  await placeholderThread(1740)
  world.issues.push(issue(1740))
  await poll()
  const roots = (await team.channel('roubao').messages()).messages.filter((m) => m.labels.issue === `${REPO}#1740`)
  expect(roots).toHaveLength(1)
  expect(roots[0]!.labels['title-awaits-github']).toBeUndefined()
  expect([roots[0]!.text.split('\n')[0], roots[0]!.task?.state]).toEqual(['issue 1740', 'ready'])
  expect((await team.thread(roots[0]!.id)).replies.map((r) => r.text)).toContain('早先记的')
})

describe('同步仓库的待决', () => {

  it('切过去以后同步仓库的待决记在板上的票上，不再经旧 CLI 写 GitHub', EVERY_STEP_STARTS_A_NODE_OR_A_SHELL, async () => {
    const card = {
      ticket: 'ROUBAO-1730', decision: '先合 A 还是先合 B', kr: '听得懂需求 / 意图准确率', context: 'A 改了接口',
      options: [{ choice: 'A', tradeoff: '快', door: 'two-way' }, { choice: 'B', tradeoff: '稳', door: 'one-way' }], recommendation: 'A',
    }
    const id = (await team.tasks.list({ state: 'all', label: { key: 'ROUBAO-1730' } })).tasks[0]!.message.id
    await writeFile(join(tmp, 'gh.log'), '')
    const r = await hook('Stop', checkouts.roubao!, { stop_hook_active: false, last_assistant_message: `你定。\n\n${block('nawaban-ask-request@1', card)}\n` })
    expect([r.code, r.err]).toEqual([0, ''])
    expect(await readFile(join(tmp, 'gh.log'), 'utf8')).toBe('')
    const { ticket, ...asked } = card
    expect((await team.thread(id)).replies.flatMap((m) => m.blocks).filter((b) => b.schema === 'nawaban-ask').map((b) => b.data)).toEqual([asked])
  })
})

describe('切过去以后板 CLI 是唯一写路径：每种写入经发件箱推到 GitHub 恰好一条', () => {
  it('ask、resolve、claim、note、decision、link、release、close 各推一条，再推一轮不重发', EVERY_STEP_STARTS_A_NODE_OR_A_SHELL, async () => {
    const config = join(dir, 'github-sync.json')
    const without = await readFile(config, 'utf8')
    await writeFile(config, JSON.stringify({ ...JSON.parse(without), push: [REPO] }))
    try {
      world.issues.push(issue(1795))
      await poll()
      const roubao = checkouts.roubao!
      const say = (...argv: string[]) => nawaban(roubao, ...argv)
      await say('event', 'ROUBAO-1795', 'ask', '先合哪个', '--kr', '听得懂需求 / 意图准确率', '--context', 'A 改了接口', '--option', 'A｜快｜双向门', '--option', 'B｜稳｜单向门', '--rec', 'A')
      await say('event', 'ROUBAO-1795', 'resolve', '选 A。吴献忠原话：「A」')
      await say('claim', 'ROUBAO-1795', '--o', '无')
      await say('event', 'ROUBAO-1795', 'note', '已完成：改完；下一步：开 PR')
      await say('event', 'ROUBAO-1795', 'decision', '决定：先合 A\n背景：两个都能合\n否决方案：先合 B')
      await say('event', 'ROUBAO-1795', 'link', `pr:https://github.com/${REPO}/pull/9`)
      await say('claim', 'ROUBAO-1795', '--release')
      await say('close', 'ROUBAO-1795', '--done')
      const posted: { issue: number; body: string }[] = []
      const states: string[] = []
      const assigned: boolean[] = []
      const poster: Poster = {
        login: 'wuxianzhong-gpt',
        userId: async () => 1,
        commentsSince: async () => posted.map((p, i) => ({ id: i + 1, body: p.body })),
        post: async (_repo, n, body) => (posted.push({ issue: n, body }), { id: posted.length, body }),
        assign: async (_repo, _n, yes) => void assigned.push(yes),
        setState: async (_repo, _n, wanted) => void states.push(wanted),
        openedSince: async () => [],
        open: async () => { throw new Error('不该开 issue') },
      }
      expect(await pushRepo(team, 'roubao', REPO, poster)).toEqual({ unpushed: 0 })
      const kinds = posted.map((p) => [p.issue, p.body.split('：')[0], markerOf(p.body)?.kind])
      expect(kinds).toEqual([
        [1795, '待决', 'ask'],
        [1795, '已决', 'resolve'],
        [1795, '认领', 'claim'],
        [1795, '进展', 'note'],
        [1795, '决定', 'decision'],
        [1795, 'PR', 'link'],
        [1795, '交还', 'release'],
      ])
      expect(posted[0]!.body).toContain('备选方案：\n- A｜快｜双向门\n- B｜稳｜单向门\n建议：A')
      expect(posted[5]!.body.startsWith(`PR：https://github.com/${REPO}/pull/9\n`)).toBe(true)
      expect([assigned, states]).toEqual([[true, false], ['completed']])
      expect(await pushRepo(team, 'roubao', REPO, poster)).toEqual({ unpushed: 0 })
      expect([posted.length, states.length]).toEqual([7, 1])
      for (const p of posted) commentOn(1795, p.body)
      await poll()
      const thread = (await team.thread((await team.tasks.list({ state: 'all', label: { key: 'ROUBAO-1795' } })).tasks[0]!.message.id)).replies
      expect(thread.filter((r) => r.from === 'github' && markerOf(r.text))).toEqual([])
      await say('close', 'ROUBAO-1795', '--reopen')
      await pushRepo(team, 'roubao', REPO, poster)
      expect([posted.length, states]).toEqual([7, ['completed', 'open']])
    } finally {
      await writeFile(config, without)
    }
    const notPushed = await run(['node', CLI, 'close', 'ROUBAO-1795', '--reopen'], checkouts.roubao!)
    expect([notPushed.code, notPushed.err]).toEqual([1, expect.stringContaining('✗ ROUBAO-1795 不是推到 GitHub 的 issue 票：板上的票关了不重开，要接着做就新开一张\n')])
  })
})

describe('切到板上后 roubao worker 照旧的写法', () => {
  it('切过去后用板上票号 ROUBAO-N：show、event、claim 都通，标题就是 issue 原标题，旧写法 #N 板不认', EVERY_STEP_STARTS_A_NODE_OR_A_SHELL, async () => {
    world.issues.push(issue(1770))
    await poll()
    const roubao = checkouts.roubao!
    expect(await shownAt(roubao, 'ROUBAO-1770')).toMatchObject({ message: { text: expect.stringMatching(/^issue 1770\n/), task: { state: 'ready' } } })
    await nawaban(roubao, 'event', 'ROUBAO-1770', 'note', '用板上票号')
    await nawaban(roubao, 'claim', 'ROUBAO-1770', '--o', '无')
    const { message, replies } = await shownAt(roubao, 'ROUBAO-1770')
    expect(replies.map((r) => r.text)).toContain('用板上票号')
    expect(message.task.claim.actor).toMatch(/\+cc-aaaa1111$/)
    const old = await run(['node', CLI, 'show', '#1770'], roubao)
    expect([old.code, old.err.split('\n')[0]]).toEqual([1, '✗ 没有票 #1770'])
  })

  it('GitHub 上改了标题，板上的票跟着换成新标题，不带 Issue #N 前缀', EVERY_STEP_STARTS_A_NODE_OR_A_SHELL, async () => {
    const renamed = world.issues.find((i) => i.number === 1770)!
    Object.assign(renamed, { title: '换了名字', updated_at: tick() })
    await poll()
    expect((await shownAt(checkouts.roubao!, 'ROUBAO-1770')).message.text).toMatch(/^换了名字\n/)
  })

  it('带 Issue #N 前缀入站过的同步状态，下一轮给每个 open issue 补一次改标题，之后不再补', EVERY_STEP_STARTS_A_NODE_OR_A_SHELL, async () => {
    const path = join(dir, 'github-sync', `${encodeURIComponent(REPO)}.json`)
    const { titledAsOnGithub, ...before } = JSON.parse(await readFile(path, 'utf8'))
    expect(titledAsOnGithub).toBe(true)
    await writeFile(path, JSON.stringify(before))
    const delivered: string[] = []
    const deliver = deliverAsSignedWebhook((request) => team.fetch(request), url, WEBHOOK)
    const counting: typeof deliver = async (event, payload) => {
      if (payload.action === 'edited' && event === 'issues') delivered.push(String((payload.issue as Issue).number))
      return deliver(event, payload)
    }
    await pollRepo(REPO, dir, reader, counting, clock)
    const open = Object.entries(before.issues as Record<string, { state: string }>).filter(([, s]) => s.state === 'open').map(([n]) => n)
    expect(delivered.sort()).toEqual(open.sort())
    delivered.length = 0
    await pollRepo(REPO, dir, reader, counting, clock)
    expect(delivered).toEqual([])
  })

  it('GitHub 上的待决被板上的 resolve 答了，下一轮结算不再挂起这张票', EVERY_STEP_STARTS_A_NODE_OR_A_SHELL, async () => {
    world.issues.push(issue(1798))
    await poll()
    commentOn(1798, '待决：走 A 还是 B？')
    await poll()
    const held = async () => (await team.tasks.list({ state: 'all', label: { key: 'ROUBAO-1798' } })).tasks[0]!.message.task?.blocked ?? null
    expect((await held())?.reason).toContain('GitHub 待决')
    await nawaban(checkouts.roubao!, 'event', 'ROUBAO-1798', 'resolve', '走 A')
    expect(await held()).toBeNull()
    await poll()
    expect(await held()).toBeNull()
    commentOn(1798, '待决：那 C 呢？')
    await poll()
    expect((await held())?.reason).toContain('那 C 呢？')
  })

  it('重开过两次的票，前一张票上记的回复推出去以后读回来也认得是回声', EVERY_STEP_STARTS_A_NODE_OR_A_SHELL, async () => {
    const { task: root } = await team.tasks.create('roubao', { text: '原 issue', labels: { issue: `${REPO}#1799` } })
    const { task: first } = await team.tasks.create('roubao', { text: '第一次重开，key 已经交出去', labels: { 'issue-root': root.id } })
    await team.tasks.create('roubao', { text: '第二次重开', labels: { key: 'ROUBAO-1799', 'issue-root': root.id } })
    const said = await team.reply(first.id, { text: '进展一句', labels: { 'github-push': 'note' } })
    const echo = `进展：进展一句\n\n<!-- nawaban ${JSON.stringify({ v: 1, uid: said.id, kind: 'note', body: '进展一句' })} -->`
    expect(await writtenHereFirst(team, 'roubao', REPO, 1799, echo)).toBe(true)
  })

  it('GitHub 待决挂住的票在 GitHub 上关了又重开，板上在新票上答了，下一轮不再挂起', EVERY_STEP_STARTS_A_NODE_OR_A_SHELL, async () => {
    world.issues.push(issue(1801))
    await poll()
    commentOn(1801, '待决：走 A 还是 B？')
    await poll()
    const it1801 = world.issues.find((i) => i.number === 1801)!
    Object.assign(it1801, { state: 'closed', state_reason: 'completed', updated_at: tick() })
    await poll()
    Object.assign(it1801, { state: 'open', state_reason: null, updated_at: tick() })
    await poll()
    const current = async () => (await team.tasks.list({ state: 'all', label: { key: 'ROUBAO-1801' } })).tasks[0]!.message
    expect((await current()).labels['issue-root']).toBeDefined()
    expect((await current()).task?.blocked?.reason).toContain('GitHub 待决')
    await nawaban(checkouts.roubao!, 'event', 'ROUBAO-1801', 'resolve', '走 A')
    await poll()
    expect((await current()).task?.blocked ?? null).toBeNull()
  })
})
