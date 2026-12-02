import { createReadStream, readdirSync, readFileSync, statSync } from 'node:fs'
import { createInterface } from 'node:readline'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { parseArgs } from 'node:util'
import { NOTE_THAT_RAISES_OR_ENDS_A_HOLD_FOR_A_PERSON } from '../src/page.ts'

const DAY_MS = 86400e3
const PANEL = '[决策者经面板]'
const PANEL_KINDS = [
  ['capture', /^收件箱：/],
  ['incomplete', /^(?:待决未就绪|卡片不全)/],
  ['pick', /^(\S+) 选 /],
  ['reply', /^(\S+) 答复：/],
  ['decided', /^(\S+) 已定，/],
  ['unclear', /^(\S+) 背景不够/],
]
const PANEL_ANSWERS = new Set(['pick', 'reply', 'decided'])
const EXIT_NAMES = { 0: 'done', 1: 'refused', 2: 'misused', 3: 'waiting' }

const { values } = parseArgs({ options: { since: { type: 'string' }, until: { type: 'string' }, days: { type: 'string', default: '7' } } })
const until = values.until ? Date.parse(values.until) : Date.now()
const since = values.since ? Date.parse(values.since) : until - Number(values.days) * DAY_MS
const within = (ms) => ms >= since && ms < until
const dir = process.env.NAWABAN_BOARD_DIR ?? join(homedir(), '.nawaban', 'board')

const carries = (schema) => (m) => new RegExp('^```json#' + schema + '@\\d+$', 'm').test(m.text)
const startsOrEndsAHold = (m) =>
  carries('nawaban-ask')(m) || carries('nawaban-resolve')(m) || (!/^```json#/m.test(m.text) && NOTE_THAT_RAISES_OR_ENDS_A_HOLD_FOR_A_PERSON.test(m.text))
const db = new DatabaseSync(join(dir, 'local.db'), { readOnly: true })
const messages = db
  .prepare('select id, re, channel, created_at, data from board_messages where deleted = 0 and created_at >= ? and created_at < ?')
  .all(since, until)
  .map((row) => ({ ...JSON.parse(row.data), id: row.id, re: row.re, channel: row.channel, at: row.created_at }))
const rootOf = db.prepare('select created_at, data from board_messages where id = ?')
const shownRefOf = (id) => {
  const row = rootOf.get(id)
  return (row && JSON.parse(row.data).labels?.key) || '#' + id
}
const rootCreatedAt = (id) => rootOf.get(id)?.created_at ?? -Infinity
const earlierInTheThread = db.prepare('select created_at, data from board_messages where re = ? and deleted = 0 and id < ? order by id')

function* transcripts(root, from) {
  let names
  try {
    names = readdirSync(root)
  } catch {
    return
  }
  for (const name of names) {
    const path = join(root, name)
    const s = statSync(path, { throwIfNoEntry: false })
    if (s?.isDirectory()) yield* transcripts(path, from)
    else if (name.endsWith('.jsonl') && s && s.mtimeMs >= from) yield path
  }
}

const typedPrompt = (o) => {
  if (o.type === 'event_msg' && o.payload?.type === 'user_message') return o.payload.message
  if (o.type !== 'user' || o.isSidechain) return null
  const c = o.message?.content
  return typeof c === 'string' ? c : Array.isArray(c) ? (c.find((p) => p.type === 'text')?.text ?? null) : null
}

const resolves = messages.filter(carries('nawaban-resolve'))
const holds = resolves.map((resolve) => {
  const earlier = earlierInTheThread.all(resolve.re, resolve.id).map((row) => ({ at: row.created_at, ...JSON.parse(row.data) }))
  const boundary = earlier.findLastIndex(startsOrEndsAHold)
  const openedAfter = earlier[boundary]?.at ?? rootCreatedAt(resolve.re)
  return { resolve, openedAfter, answeredOnTheWeb: earlier.slice(boundary + 1).some(carries('nawaban-web-answer')) }
})
const panelFrom = Math.min(since, ...holds.map((h) => h.openedAfter))

const panelSaid = new Map()
for (const root of [join(homedir(), '.claude', 'projects'), join(homedir(), '.codex', 'sessions'), join(homedir(), '.codex', 'archived_sessions')]) {
  for (const file of transcripts(root, panelFrom)) {
    for await (const line of createInterface({ input: createReadStream(file), crlfDelay: Infinity })) {
      if (!line.includes(PANEL)) continue
      let o
      try {
        o = JSON.parse(line)
      } catch {
        continue
      }
      const text = typedPrompt(o)?.trimStart()
      const at = Date.parse(o.timestamp ?? '')
      if (!text?.startsWith(PANEL) || !(at >= panelFrom && at < until)) continue
      panelSaid.set(o.timestamp + text, { at, text })
    }
  }
}
const panel = [...panelSaid.values()].map(({ at, text }) => {
  const said = text.slice(PANEL.length).trim()
  for (const [kind, shape] of PANEL_KINDS) {
    const m = shape.exec(said)
    if (m) return { at, kind, ref: m[1] ?? null }
  }
  return { at, kind: 'other', ref: null }
})
const panelAnswers = panel.filter((p) => PANEL_ANSWERS.has(p.kind))
const answeredOnThePanel = ({ resolve, openedAfter }) => panelAnswers.some((p) => p.ref === shownRefOf(resolve.re) && p.at > openedAfter && p.at <= resolve.at)

const webAnswers = messages.filter(carries('nawaban-web-answer'))
const resolvedInConversation = holds.filter((h) => !h.answeredOnTheWeb && !answeredOnThePanel(h))
const panelInWindow = panel.filter((p) => within(p.at))
const inbox = messages.filter((m) => m.re === null && m.channel.startsWith('inbox/') && carries('nawaban-inbox')(m))

const logged = (() => {
  try {
    return readFileSync(join(dir, 'counts.jsonl'), 'utf8').split('\n').filter(Boolean).flatMap((line) => {
      try {
        return [JSON.parse(line)]
      } catch {
        return []
      }
    })
  } catch {
    return []
  }
})()
const inWindow = logged.filter((c) => within(Date.parse(c.at)))
const countBy = (rows, keyOf) => rows.reduce((out, row) => ({ ...out, [keyOf(row)]: (out[keyOf(row)] ?? 0) + 1 }), {})
const hooks = {}
for (const c of inWindow.filter((c) => c.hook)) {
  const h = (hooks[c.hook] ??= { fired: 0, blocked: 0, repos: {} })
  h.fired++
  if (c.blocked) h.blocked++
  h.repos[c.repo ?? '?'] = (h.repos[c.repo ?? '?'] ?? 0) + 1
}
const native = {}
for (const c of inWindow.filter((c) => c.native)) {
  const n = (native[c.native] ??= { runs: 0, exits: {} })
  const exit = EXIT_NAMES[c.exit] ?? String(c.exit)
  n.runs++
  n.exits[exit] = (n.exits[exit] ?? 0) + 1
}

console.log(
  JSON.stringify(
    {
      window: { since: new Date(since).toISOString(), until: new Date(until).toISOString() },
      answers: {
        web: webAnswers.length,
        panel: panelInWindow.filter((p) => PANEL_ANSWERS.has(p.kind)).length,
        inspector: 0,
        conversation: resolvedInConversation.length,
      },
      resolves: resolves.length,
      panel: countBy(panelInWindow, (p) => p.kind),
      inbox: { written: inbox.length, toTask: inbox.filter((m) => m.labels?.inbox === 'done' && m.labels?.task).length, stillOpen: inbox.filter((m) => m.labels?.inbox === 'open').length },
      counted: { since: logged[0]?.at ?? null, lines: inWindow.length },
      hooks,
      native,
    },
    null,
    2,
  ),
)