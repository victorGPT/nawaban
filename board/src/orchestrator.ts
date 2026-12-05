import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { syncStalledNote } from './github-sync-status.ts'
import { join } from 'node:path'
import { text } from 'node:stream/consumers'
import { parseArgs } from 'node:util'
import type { board } from '@vercel/board'
import { projectOfThisRepository } from './repos.ts'
import { key } from './tasks.ts'
import { orRefusal, Refused } from './said.ts'
import { shown } from './native.ts'
import { tasksOf } from './views.ts'
import { openInboxItems, pageText, webAnswers, type InboxItem, type WebAnswer } from './page.ts'
import { boardDirAsConfiguredWhenAsked } from './host.ts'

type Team = ReturnType<typeof board>
const TASKS_LISTED_AT_MOST = 500
const INBOX_TITLE_WIDTH = 24
const INBOX_LINE_WIDTH = 90
const LINK_UNTIL_WHITESPACE_OR_CJK_OR_FULL_WIDTH = /https?:\/\/[^\s\u{3000}-\u{303f}\u{ff00}-\u{ffef}\u{4e00}-\u{9fff}]+/gu
const HOLDS_THE_DECISION_MAKER_ANSWERS = new Set(['needs_input', 'awaiting_approval'])

export function short(s: string, n: number): string {
  const one = s.replace(LINK_UNTIL_WHITESPACE_OR_CJK_OR_FULL_WIDTH, '(链接)').replace(/\*\*|`/g, '').replace(/\s+/g, ' ').trim()
  const chars = [...one]
  return chars.length <= n ? one : chars.slice(0, n).join('') + '…'
}

export function status(argv: string[], team: Team, dir: string): Promise<number> {
  return orRefusal(argv, async () => {
    const { values } = parseArgs({
      args: argv,
      options: { project: { type: 'string' }, json: { type: 'boolean' }, line: { type: 'boolean' }, unseen: { type: 'string' } },
    })
    if (values.line && values.unseen !== undefined) throw new Refused('--line 和 --unseen 只用一个', 2)
    const project = values.project ?? (await projectOfThisRepository(boardDirAsConfiguredWhenAsked()))
    if (values.line) return pendingLine(team, dir, project)
    if (values.unseen !== undefined) {
      if (!project) throw new Refused(`不知道看哪个项目：${process.cwd()} 不在 repos.json 的任何仓库里`, 2, '加 --project <项目>')
      return whatThisSessionHasNotSeenPrinted(team, project, dir, values.unseen)
    }
    if (!values.json) process.stdout.write(`${await (await import('./needs-you.ts')).needsYouNow(team, dir, project)}\n\n`)
    await shown(!!values.json)(['tasks', ...(project ? [project] : []), '--limit', String(TASKS_LISTED_AT_MOST)])
    const fromThePage = values.json ? '' : await whatThePageWrote(team, project)
    if (fromThePage) process.stdout.write(`\n${fromThePage}\n`)
    return 0
  })
}

const answeredSeen = (a: Pick<WebAnswer, 'message'>) => `答 ${a.message}`
const inboxSeen = (i: Pick<InboxItem, 'id'>) => `收 ${i.id}`

export function inboxLine(
  items: { id: string; title: string }[],
  shownLast: string[] | null,
  page: { answered: Pick<WebAnswer, 'task' | 'message'>[]; inbox: Pick<InboxItem, 'id'>[] } = { answered: [], inbox: [] },
): string | null {
  const alreadySaidNothingWaits = !!shownLast && !shownLast.length
  if (!items.length && !page.inbox.length) return alreadySaidNothingWaits ? null : '待决 0 件'
  const seen = [...items.map((i) => i.id), ...page.answered.map(answeredSeen), ...page.inbox.map(inboxSeen)]
  const head = `待决 ${items.length} 件${page.answered.length ? `，网页已答 ${page.answered.length} 件` : ''}`
  const inbox = page.inbox.length ? `；收件箱 ${page.inbox.length} 条` : ''
  const sameSetAsShownLast = !!shownLast && shownLast.length === seen.length && seen.every((id) => shownLast.includes(id))
  if (sameSetAsShownLast) return `${head}${inbox}（无变化）`
  const answeredTasks = new Set(page.answered.map((a) => a.task))
  const freshlyAnswered = new Set(page.answered.filter((a) => !shownLast?.includes(answeredSeen(a))).map((a) => a.task))
  const fresh = items.filter((i) => !shownLast?.includes(i.id) || freshlyAnswered.has(i.id))
  const shown = fresh.length ? fresh : items
  const listed = short(shown.map((i) => `${i.id} ${short(i.title, INBOX_TITLE_WIDTH)}${answeredTasks.has(i.id) ? '（网页已答）' : ''}`).join(' · '), INBOX_LINE_WIDTH)
  return `${head}${listed ? `：${listed}` : ''}${inbox}｜说「同步」看待决`
}

async function whatThePageWrote(team: Team, project?: string) {
  if (!project) return ''
  const [answers, items] = await Promise.all([webAnswers(team, project), openInboxItems(team, project)])
  return pageText(answers, items, project)
}

export function stillOpenLine(answers: Pick<WebAnswer, 'task'>[], items: Pick<InboxItem, 'id'>[], project: string): string {
  if (!answers.length && !items.length) return ''
  const parts = [
    answers.length ? `网页已答 ${answers.length} 件（${answers.map((a) => a.task).join('、')}）` : '',
    items.length ? `收件箱 ${items.length} 条（${items.map((i) => i.id).join('、')}）` : '',
  ].filter(Boolean)
  return `${parts.join('，')}上次已给过全文，还开着；要全文跑 nawaban status --project ${project}`
}

async function whatThisSessionHasNotSeen(team: Team, project: string, dir: string, session: string) {
  const [answers, items] = await Promise.all([webAnswers(team, project), openInboxItems(team, project)])
  const file = join(dir, 'page', `shown-${session.replace(/[^\w-]/g, '_')}.json`)
  const shownLast = await readFile(file, 'utf8').then((s) => JSON.parse(s) as unknown).catch(() => null)
  const shown = new Set(Array.isArray(shownLast) ? shownLast : [])
  const fresh = (seen: string) => !shown.has(seen)
  const text = [
    pageText(answers.filter((a) => fresh(answeredSeen(a))), items.filter((i) => fresh(inboxSeen(i))), project),
    stillOpenLine(answers.filter((a) => !fresh(answeredSeen(a))), items.filter((i) => !fresh(inboxSeen(i))), project),
  ].filter(Boolean).join('\n\n')
  const remember = () => mkdir(join(dir, 'page'), { recursive: true })
    .then(() => writeWholeSoAReaderNeverSeesHalf(file, JSON.stringify([...answers.map(answeredSeen), ...items.map(inboxSeen)])))
    .catch(() => undefined)
  return { text, remember }
}

async function whatThisSessionHasNotSeenPrinted(team: Team, project: string, dir: string, session: string): Promise<number> {
  const { text, remember } = await whatThisSessionHasNotSeen(team, project, dir, session)
  if (text) process.stdout.write(text + '\n')
  await remember()
  return 0
}

async function writeWholeSoAReaderNeverSeesHalf(file: string, content: string) {
  await writeFile(`${file}.${process.pid}`, content)
  await rename(`${file}.${process.pid}`, file)
}

async function pendingLine(team: Team, dir: string, project: string | undefined): Promise<number> {
  const stop = JSON.parse((await text(process.stdin)) || '{}') as { session_id?: string }
  const items = (await tasksOf(team, project, 'blocked'))
    .filter((m) => HOLDS_THE_DECISION_MAKER_ANSWERS.has(m.task?.blocked?.kind ?? ''))
    .map((m) => ({ id: key(m), title: m.text.split('\n')[0]! }))
  const [answered, open] = project ? await Promise.all([webAnswers(team, project), openInboxItems(team, project)]) : [[], []]
  const file = join(dir, 'inbox', `seen-${(stop.session_id || 'x').replace(/[^\w-]/g, '_')}.json`)
  const shownLast = await readFile(file, 'utf8').then((s) => JSON.parse(s) as unknown, () => null)
  await mkdir(join(dir, 'inbox'), { recursive: true })
  await writeWholeSoAReaderNeverSeesHalf(file, JSON.stringify([...items.map((i) => i.id), ...answered.map(answeredSeen), ...open.map(inboxSeen)]))
  const line = inboxLine(items, Array.isArray(shownLast) ? shownLast : null, { answered, inbox: open })
  const stalled = project ? await syncStalledNote(dir, project) : null
  const shown = [line, stalled].filter(Boolean).join('｜')
  if (shown) process.stdout.write(JSON.stringify({ systemMessage: shown }) + '\n')
  return 0
}
