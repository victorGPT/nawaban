import { readFile, realpath } from 'node:fs/promises'
import { currentGithubAsk, githubAskIn, githubRepliesOf, HELD_FOR_A_GITHUB_ASK, inGithubFormat, PUSHED_AS } from './github-tasks.ts'
import { cardFromAGithubAsk } from './github-card.ts'
import { syncStalledNote } from './github-sync-status.ts'
import { join } from 'node:path'
import { setImmediate as requestsWaitingToBeServed } from 'node:timers/promises'
import { parseArgs } from 'node:util'
import type { board, BoardEventView, MessageView } from '@vercel/board'
import { narrationOf, type Hold } from './narrate.ts'
import { LIVE_LABELS, liveOfLabels } from './progress.ts'
import { noPullStates, type PullStateOf } from './pulls.ts'
import { gapsOfADecisionCard, type DecisionCard } from './schemas.ts'
import { Refused } from './said.ts'
import { tierOf } from './priority.ts'

type Team = ReturnType<typeof board>
type Task = NonNullable<MessageView['task']>

const HOUR = 3600
const DONE_ALWAYS_SHOWN_LATEST = 12
const DONE_ALSO_SHOWN_WITHIN = 24 * HOUR
const DECISIONS_SHOWN_WITHIN_OPEN_OR_CLOSED = 48 * HOUR
const NOTES_CARRIED_BY_A_PENDING_DECISION = 3
const AS_MANY_AS_THE_BOARD_SCANS_FOR_ONE_PAGE = 500
const HOLDS_THE_DECISION_MAKER_ANSWERS = new Set(['needs_input', 'awaiting_approval'])
export const EVENTS_THAT_END_A_CLAIM = new Set(['task.claimed', 'task.released', 'task.blocked', 'task.completed', 'task.canceled', 'task.failed', 'task.expired'])

const secs = (iso: string) => Math.floor(Date.parse(iso) / 1000)
const key = (m: MessageView) => m.labels.key ?? `#${m.id}`
const title = (m: MessageView) => m.text.split('\n')[0]!
const body = (m: MessageView) => m.text.split('\n').slice(2).join('\n').trim()
const windowProfileElseName = (actor: string) => (actor.includes('+') ? actor.slice(actor.lastIndexOf('+') + 1) : actor.slice(actor.lastIndexOf(':') + 1))
const live = (t: Task | undefined) => (t?.claim && Date.parse(t.claim.until) > Date.now() ? t.claim : null)
const closed = (t: Task | undefined) => t?.state === 'completed' || t?.state === 'canceled' || t?.state === 'failed'
const movesOnlyTheLiveProgress = (e: BoardEventView) => {
  if (e.type !== 'labels.changed') return false
  const { set, unset } = e.payload as { set: Record<string, string>; unset: string[] }
  return [...Object.keys(set), ...unset].every((k) => LIVE_LABELS.includes(k))
}
const WRITTEN_BY_THE_PATROL = /^\s*(?:巡检：|停滞：)/
const writtenByThePatrol = (e: BoardEventView) => e.type === 'message.posted' && WRITTEN_BY_THE_PATROL.test(e.message?.text ?? '')
const data = (m: MessageView, name: string) =>
  m.blocks.find((b) => b.schema === name && b.data)?.data as Record<string, unknown> | undefined

export async function tasksOf(team: Team, channel?: string, state: 'all' | 'blocked' = 'all') {
  const out: MessageView[] = []
  for (let after: string | undefined; ; ) {
    const page = await team.tasks.list({ channel, state, after, limit: AS_MANY_AS_THE_BOARD_SCANS_FOR_ONE_PAGE })
    out.push(...page.tasks.map((t) => t.message))
    if (page.tasks.length < AS_MANY_AS_THE_BOARD_SCANS_FOR_ONE_PAGE) return out
    after = page.cursor
    await requestsWaitingToBeServed()
  }
}

type Reply = { message: MessageView; at: number; by: string; order?: number }
type History = { replies: Reply[]; holds: Hold[]; done: number | null; active: number; claimedAtOrder: number }
type Feed = { taken: number; since: string; cursor: string; histories: Map<string, History>; seen: Set<string>; replyOf: Map<string, { h: History; reply: Reply }>; reading: Promise<void> }

const EVERY_CHANNEL = ''
const feedsOf = new WeakMap<Team, Map<string, Feed>>()

function feedReachingBackTo(team: Team, channel: string, since: string): Feed {
  const feeds = feedsOf.get(team) ?? new Map<string, Feed>()
  feedsOf.set(team, feeds)
  const kept = feeds.get(channel)
  if (kept && Number(kept.since) <= Number(since)) return kept
  const feed: Feed = { taken: 0, since, cursor: since, histories: new Map(), seen: new Set(), replyOf: new Map(), reading: Promise.resolve() }
  feeds.set(channel, feed)
  return feed
}

function takeIn(feed: Feed, e: BoardEventView) {
  const p = e.payload as { id?: string; by?: { actor: string }; text?: string; set?: Record<string, string>; unset?: string[] }
  const changed = p.id ? feed.replyOf.get(p.id) : undefined
  if (changed && e.type === 'message.edited') changed.reply.message = { ...changed.reply.message, text: p.text ?? changed.reply.message.text }
  if (changed && e.type === 'message.deleted') changed.h.replies = changed.h.replies.filter((r) => r !== changed.reply)
  if (changed && e.type === 'labels.changed') {
    const labels = Object.fromEntries(Object.entries({ ...changed.reply.message.labels, ...p.set }).filter(([name]) => !p.unset?.includes(name)))
    changed.reply.message = { ...changed.reply.message, labels }
  }
  const at = secs(e.createdAt)
  const m = e.message
  const thread = e.type === 'message.posted' ? m?.re : p.id
  if (!thread) return
  const h = feed.histories.get(thread) ?? { replies: [], holds: [], done: null, active: 0, claimedAtOrder: 0 }
  const order = ++feed.taken
  feed.histories.set(thread, h)
  if (!movesOnlyTheLiveProgress(e) && !writtenByThePatrol(e)) h.active = Math.max(h.active, at)
  if (e.type === 'message.posted' && m && !m.deleted && !feed.seen.has(m.id)) {
    feed.seen.add(m.id)
    const reply = { message: m, at, by: windowProfileElseName(p.by?.actor ?? ''), order }
    h.replies.push(reply)
    feed.replyOf.set(m.id, { h, reply })
  }
  const held = h.holds.at(-1)
  if (EVENTS_THAT_END_A_CLAIM.has(e.type) && held?.to === null) held.to = Date.parse(e.createdAt) / 1000
  if (e.type === 'task.claimed') h.claimedAtOrder = order
  if (e.type === 'task.claimed') h.holds.push({ by: windowProfileElseName(p.by!.actor), from: Date.parse(e.createdAt) / 1000, to: null })
  if (e.type === 'task.completed') h.done = at
}

async function readOnToTheFeedsEnd(team: Team, channel: string | undefined, feed: Feed) {
  for (;;) {
    const { events, cursor } = await team.poll({ channel, after: feed.cursor })
    const feedEndsWhereTheCursorStaysNotAtAnEmptyPage = cursor === feed.cursor
    if (feedEndsWhereTheCursorStaysNotAtAnEmptyPage) return
    feed.cursor = cursor
    for (const e of events as BoardEventView[]) takeIn(feed, e)
    await requestsWaitingToBeServed()
  }
}

async function historiesFromTheFeedSinceTheOldestTask(team: Team, tasks: MessageView[], channel?: string) {
  if (!tasks.length) return new Map<string, History>()
  const oldest = tasks.reduce((a, t) => (Number(t.id) < Number(a) ? t.id : a), tasks[0]!.id)
  const feed = feedReachingBackTo(team, channel ?? EVERY_CHANNEL, oldest)
  const oneReaderAtATimeSoNoEventIsTakenInTwice = feed.reading.catch(() => {}).then(() => readOnToTheFeedsEnd(team, channel, feed))
  feed.reading = oneReaderAtATimeSoNoEventIsTakenInTwice
  await feed.reading
  return new Map<string, History>(
    tasks.map((t) => {
      const h = feed.histories.get(t.id) ?? { replies: [], holds: [], done: null, active: 0, claimedAtOrder: 0 }
      return [t.id, { ...h, replies: [...h.replies], holds: h.holds.map((hold) => ({ ...hold })), active: Math.max(h.active, secs(t.createdAt)) }]
    }),
  )
}

function completeCardElseNull(ask: DecisionCard | undefined) {
  if (!ask || gapsOfADecisionCard(ask).length) return null
  return {
    decision: String(ask.decision),
    kr: String(ask.kr),
    context: String(ask.context),
    options: ask.options!.map((o, i) => ({ key: `第 ${i + 1} 项`, text: String(o.choice), note: [o.tradeoff, o.door].filter(Boolean).join('｜') })),
    rec: String(ask.recommendation),
  }
}

const orchestratorAsTheGlossaryDefinesIt = (latestDispatch: Reply | undefined, holder: string | null, lastClaimer: string | null) =>
  latestDispatch?.by ?? holder ?? lastClaimer

const GITHUB_PROGRESS_PREFIX = /^\s*(?:#{1,6}\s*)?\**进展\**\s*(?:[（(][^）)\n]*[）)])?\**\s*[：:]\**\s*/
const TRAILING_NAWABAN_MARKER = /\n*<!-- nawaban \{[^\n]*\} -->\s*$/
const fromGithub = (r: Reply) => inGithubFormat(r.message)
const visibleOnGithub = (r: Reply) => r.message.text.replace(TRAILING_NAWABAN_MARKER, '')
const isNote = (r: Reply) => r.message.blocks.length === 0 && (!fromGithub(r) || GITHUB_PROGRESS_PREFIX.test(visibleOnGithub(r)))
const progress = (r: Reply | undefined) => (r ? { body: fromGithub(r) ? visibleOnGithub(r).replace(GITHUB_PROGRESS_PREFIX, '') : r.message.text, at: r.at } : null)

const ON_GITHUB_YET = 0
const NOT_ON_GITHUB_YET = 1
const githubIdElseNone = (r: Reply) => Number(r.message.from === 'github' ? r.message.origin?.message : r.message.labels[PUSHED_AS])
const placeOf = (r: Reply): [number, number] => {
  const id = githubIdElseNone(r)
  return fromGithub(r) && Number.isFinite(id) ? [ON_GITHUB_YET, id] : [NOT_ON_GITHUB_YET, r.at]
}
const asGithubOrdersThemElseWhenWritten = (a: Reply, b: Reply) => {
  const [x, y] = [placeOf(a), placeOf(b)]
  return x[0] - y[0] || x[1] - y[1] || a.at - b.at
}

function row(m: MessageView, h: History, byId: Map<string, MessageView>, githubReplies: MessageView[] = h.replies.map((r) => r.message)) {
  const t = m.task!
  const claim = live(t)
  const ask = t.blocked && HOLDS_THE_DECISION_MAKER_ANSWERS.has(t.blocked.kind ?? '') ? t.blocked : null
  const lastClaimer = h.holds.at(-1)?.by ?? null
  const holderElseTheWindowThatAskedSinceAHoldEndsTheClaim = claim ? windowProfileElseName(claim.actor) : ask ? lastClaimer : null
  const session = holderElseTheWindowThatAskedSinceAHoldEndsTheClaim
  const done = t.state === 'completed'
  const inTheIssueThreadSinceReopened = m.labels['issue-root'] ? githubReplies.filter((r) => !r.deleted && r.createdAt >= m.createdAt).map((message): Reply => ({ message, at: secs(message.createdAt), by: '' })) : []
  const notes = [...h.replies, ...inTheIssueThreadSinceReopened].filter(isNote).sort(asGithubOrdersThemElseWhenWritten)
  const latest = (name: string) => h.replies.findLast((r) => data(r.message, name))
  const dispatch = latest('nawaban-dispatch')
  const decision = latest('nawaban-decision')
  const ruling = h.replies.findLast((r) => data(r.message, 'nawaban-decision')?.by === 'user')
  const card = latest('nawaban-ask')
  const heldForAGithubAsk = t.blocked?.reason.startsWith(HELD_FOR_A_GITHUB_ASK) ?? false
  const githubAsk = heldForAGithubAsk ? currentGithubAsk(githubReplies) : null
  const asked = githubAsk ? { message: githubAsk, at: secs(githubAsk.createdAt) } : card
  const open = (t.needs ?? []).filter((id) => byId.get(id)?.task?.state !== 'completed')
  const out = {
    id: key(m),
    title: title(m),
    status: done ? 'done' : session ? 'in_progress' : 'open',
    project: m.channel,
    parent: m.labels.parent ?? null,
    priority: tierOf(m.labels),
    priority_kr: m.labels['priority-kr'] ?? null,
    session,
    created_at: secs(m.createdAt),
    active_at: h.active,
    open_blockers: open.length,
    terminal: session ? (m.labels.terminal ?? null) : null,
    leader: orchestratorAsTheGlossaryDefinesIt(dispatch, session, lastClaimer),
    claimed_at: h.holds[0] ? Math.floor(h.holds[0].from) : null,
  }
  if (done) return { ...out, done_at: h.done }
  const pickedUpAt = Math.max(h.holds.at(-1)?.from ?? 0, dispatch ? Date.parse(dispatch.message.createdAt) / 1000 : 0)
  const predatesTheLastPickup = (r: Reply) =>
    r.order === undefined ? Date.parse(r.message.createdAt) / 1000 < pickedUpAt : r.order < Math.max(h.claimedAtOrder, dispatch?.order ?? 0)
  const latestNote = notes.findLast((r) => !/^\s*(?:(?:coord|impact|lane):|派发 brief：|巡检：|停滞：)/.test(r.message.text))
  return {
    ...out,
    live: session ? liveOfLabels(m.labels) : null,
    ruling: ruling ? { at: ruling.at, verdict: String(data(ruling.message, 'nawaban-decision')!.verdict) } : null,
    progress: progress(latestNote),
    progress_predates_pickup: !!latestNote && predatesTheLastPickup(latestNote),
    thread: m.id,
    dispatched: dispatch ? { terminal: String(data(dispatch.message, 'nawaban-dispatch')!.terminal), at: dispatch.message.createdAt } : null,
    blocked_by: open.map((id) => (byId.get(id) ? key(byId.get(id)!) : `#${id}`)).sort(),
    waiting: ask?.reason ?? null,
    unclaimed_dispatch: dispatch && dispatch.at > (h.holds.at(-1)?.from ?? 0) ? { terminal: String(data(dispatch.message, 'nawaban-dispatch')!.terminal), at: dispatch.at } : null,
    decision: decision ? { at: decision.at, verdict: String(data(decision.message, 'nawaban-decision')!.verdict) } : null,
    pending:
      t.blocked?.kind === 'awaiting_approval'
        ? {
            brief: String(asked && githubAskIn(asked.message) !== null ? githubAskIn(asked.message) : card ? data(card.message, 'nawaban-ask')!.decision : t.blocked.reason),
            at: asked?.at ?? h.active,
            progress: notes.slice(-NOTES_CARRIED_BY_A_PENDING_DECISION).map(progress),
            card: asked && githubAskIn(asked.message) !== null ? cardFromAGithubAsk(githubAskIn(asked.message)!) : completeCardElseNull(card && data(card.message, 'nawaban-ask')),
            ask: asked?.message.id ?? null,
          }
        : null,
  }
}

async function withNeedsOfOtherProjectsSoABlockerReadsItsRealState(team: Team, tasks: MessageView[]) {
  const byId = new Map(tasks.map((t) => [t.id, t]))
  const missing = [...new Set(tasks.flatMap((t) => t.task?.needs ?? []))].filter((id) => !byId.has(id))
  for (const m of await Promise.all(missing.map((id) => team.thread(id, { limit: 1 }).then((t) => t.message)))) byId.set(m.id, m)
  return byId
}

const VIEWS_PATH = '/api/nawaban/'

async function webTokenElseNullWhereNoServeHasRun(dir: string): Promise<string | null> {
  try {
    return (await readFile(join(dir, 'web-token'), 'utf8')).trim()
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw error
  }
}

export async function keptByServeElse<T>(dir: string, path: string, readItAllHere: () => Promise<T>): Promise<T> {
  const token = await webTokenElseNullWhereNoServeHasRun(dir)
  if (token === null) return readItAllHere()
  const answered = await fetch(new URL(VIEWS_PATH + path, process.env.BOARD_URL), { headers: { authorization: `Bearer ${token}` } })
  const said = (await answered.json()) as T & { error?: string }
  if (!answered.ok) throw new Refused(said.error ?? `看板回了 ${answered.status}`)
  return said
}

const boardPath = (project?: string) => (project ? `board?project=${encodeURIComponent(project)}` : 'board')
export const boardKeptByServe = (team: Team, dir: string, project?: string): Promise<Awaited<ReturnType<typeof boardData>>> =>
  keptByServeElse(dir, boardPath(project), () => boardData(team, project, dir))

const underAnOpenSpecThePanelTicks = (parent: MessageView | undefined) => !!parent && !closed(parent.task)

export async function boardData(team: Team, project?: string, dir: string | null = null, now = Date.now() / 1000) {
  const tasks = (await tasksOf(team, project)).filter((m) => m.task && m.task.state !== 'canceled' && m.task.state !== 'failed')
  const [byId, hist] = await Promise.all([withNeedsOfOtherProjectsSoABlockerReadsItsRealState(team, tasks), historiesFromTheFeedSinceTheOldestTask(team, tasks, project)])
  const byKey = new Map(tasks.map((t) => [key(t), t]))
  const reopenedOnGithub = new Map(await Promise.all(tasks.filter((t) => t.labels['issue-root'] && !closed(t.task)).map(async (t) => [t.id, await githubRepliesOf(team, t, [])] as const)))
  const rows = tasks
    .map((m) => ({ m, h: hist.get(m.id)! }))
    .sort((a, b) => b.h.active - a.h.active || (key(a.m) < key(b.m) ? -1 : 1))
  const columns: Record<string, unknown[]> = { open: [], in_progress: [], done: [] }
  for (const { m, h } of rows) {
    const r = row(m, h, byId, reopenedOnGithub.get(m.id))
    const parent = m.labels.parent ? byKey.get(m.labels.parent) : undefined
    const doneStillShown = columns.done!.length < DONE_ALWAYS_SHOWN_LATEST || underAnOpenSpecThePanelTicks(parent) || (h.done ?? 0) >= now - DONE_ALSO_SHOWN_WITHIN
    if (r.status === 'done' && !doneStillShown) continue
    columns[r.status]!.push(r)
  }
  const decisions = rows
    .flatMap(({ m, h }) =>
      h.replies.flatMap((r) => {
        const d = data(r.message, 'nawaban-decision')
        return d && r.at >= now - DECISIONS_SHOWN_WITHIN_OPEN_OR_CLOSED ? [{ task: key(m), at: r.at, verdict: String(d.verdict), owner: d.by === 'user' }] : []
      }),
    )
    .sort((a, b) => b.at - a.at)
  const syncNote = dir && project ? await syncStalledNote(dir, project) : null
  return { columns: Object.entries(columns).map(([k, v]) => ({ key: k, tasks: v })), decisions, ...(syncNote ? { syncNote } : {}) }
}

export async function projectsData(team: Team) {
  const counts = new Map<string, { name: string; open: number; total: number; waiting: number }>()
  for (const m of await tasksOf(team)) {
    const p = counts.get(m.channel) ?? { name: m.channel, open: 0, total: 0, waiting: 0 }
    p.total++
    if (!closed(m.task)) {
      p.open++
      if (HOLDS_THE_DECISION_MAKER_ANSWERS.has(m.task?.blocked?.kind ?? '')) p.waiting++
    }
    counts.set(m.channel, p)
  }
  return { projects: [...counts.values()].sort((a, b) => (a.name < b.name ? -1 : 1)) }
}

function eventAsTheOldCliWroteIt(r: Reply) {
  const [b] = r.message.blocks
  const kind = b ? b.schema.replace(/^nawaban-/, '') : 'note'
  const d = (b?.data ?? {}) as Record<string, unknown>
  const text =
    kind === 'note'
      ? r.message.text
      : kind === 'decision'
        ? [`决定：${d.verdict}`, `背景：${d.question}`, ...((d.rejected as string[]) ?? []).map((x) => `否决方案：${x}`)].join('\n')
        : kind === 'link'
          ? `${d.kind}:${d.ref}`
          : JSON.stringify(d)
  return { kind, body: text, author: d.by === 'user' ? 'user' : r.by, at: r.at }
}

const PULL_LINK = /^pr:(\S+)/

export async function taskDetail(team: Team, ref: string, pullStateOf: PullStateOf = noPullStates) {
  const [m] = await team.tasks.list({ state: 'all', label: { key: ref } }).then((p) => p.tasks.map((t) => t.message))
  const task = m ?? (await team.thread(ref.replace(/^#/, ''), { limit: 1 }).then((t) => t.message, () => null))
  if (!task?.task) throw new Refused(`任务不存在:${ref}`)
  const all = await tasksOf(team)
  const byId = await withNeedsOfOtherProjectsSoABlockerReadsItsRealState(team, all)
  const status = (x: MessageView) => (x.task!.state === 'completed' ? 'done' : x.task!.state === 'canceled' ? 'cancelled' : live(x.task) ? 'in_progress' : 'open')
  const ref_ = (x: MessageView) => ({ id: key(x), title: title(x), status: status(x) })
  const h = (await historiesFromTheFeedSinceTheOldestTask(team, [task], task.channel)).get(task.id)!
  const events = h.replies.map(eventAsTheOldCliWroteIt).reverse()
  const parent = all.find((x) => key(x) === task.labels.parent)
  const pullUrls = [...new Set(events.flatMap((e) => (e.kind === 'link' ? (PULL_LINK.exec(e.body)?.[1] ?? []) : [])))]
  const pullStates = await Promise.all(pullUrls.map(pullStateOf))
  return {
    id: key(task),
    thread: task.id,
    title: title(task),
    body: body(task),
    status: status(task),
    project: task.channel,
    session: live(task.task) ? windowProfileElseName(task.task.claim!.actor) : null,
    created_at: secs(task.createdAt),
    parent: parent ? ref_(parent) : null,
    children: all.filter((x) => x.labels.parent === key(task)).map(ref_),
    blocked_by: (task.task.needs ?? []).flatMap((id) => (byId.get(id) ? [ref_(byId.get(id)!)] : [])),
    dependents: all.filter((x) => x.task?.needs?.includes(task.id)).map(ref_),
    latest_note: events.find((e) => e.kind === 'note') ?? null,
    decisions: events.filter((e) => e.kind === 'decision'),
    links: events.filter((e) => e.kind === 'link'),
    pulls: Object.fromEntries(pullUrls.flatMap((url, i) => (pullStates[i] ? [[url, pullStates[i]]] : []))),
    events,
    narration: await narrationOf(h.holds),
  }
}

export async function json(argv: string[], team: Team, dir: string): Promise<number> {
  let out
  try {
    const { values, positionals } = parseArgs({ args: argv, allowPositionals: true, options: { project: { type: 'string' } } })
    const [what, id] = positionals
    if (what === 'db' && positionals.length === 1) out = { db: await realpath(join(dir, 'local.db')) }
    else if (what === 'projects' && positionals.length === 1) out = await keptByServeElse(dir, 'projects', () => projectsData(team))
    else if (what === 'board' && positionals.length === 1) out = await boardKeptByServe(team, dir, values.project)
    else if (what === 'task' && id && positionals.length === 2) out = await keptByServeElse(dir, `task/${encodeURIComponent(id)}`, () => taskDetail(team, id))
    else throw new Refused('usage: nawaban json projects|db|board [--project <p>]|task <id>|okr [--repo <path>]', 2)
  } catch (error) {
    process.stdout.write(JSON.stringify({ error: (error as Error).message }) + '\n')
    return error instanceof Refused ? error.code : 1
  }
  process.stdout.write(JSON.stringify(out) + '\n')
  return 0
}
