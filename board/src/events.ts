import { parseArgs } from 'node:util'
import { BoardError, block, type board } from '@vercel/board'
import { checkValue } from '@vercel/board/schemas'
import { charsOfADecisionCard, DECISION_CARD_CHARS_AT_MOST, type DecisionCard, gapsOfADecisionCard, SCHEMAS, type SchemaId } from './schemas.ts'
import { IMPACT_FORMAT, RESULT_FORMAT, whyNotDeclarable } from './impact.ts'
import { registeredReadings } from './okr.ts'
import { claimReady } from './dispatch.ts'
import { boardDirAsConfiguredWhenAsked } from './server.ts'
import { bodyFrom, key, live, profile, resolve, resultsOf, runVerdictOf, title } from './tasks.ts'
import { answer, orRefusal, Refused } from './said.ts'
import { pushLabelArgs } from './github-push.ts'
import { githubRepliesOf } from './github-tasks.ts'
import { answerToTheCurrentHold } from './page.ts'
import { optionWordsBut, pointAt, withBody } from './hint.ts'

type Run = (argv: string[]) => Promise<number>
type Team = ReturnType<typeof board>
type Thread = Awaited<ReturnType<Team['thread']>>
type Newest = { blocks: { schema: string }[]; text: string }

const SENTENCE_NO_KIND_IS_SPELLED_LIKE = /\s|[^\x00-\x7f]/
const KINDS = ['note', 'decision', 'link', 'ask', 'wait', 'resolve', 'impact', 'result'] as const
type Kind = (typeof KINDS)[number]
const WORDS_MEANING_NOTE = ['progress', '进展']
const HOLD_FOR_PERSON = 'needs_input'
const HOLD_FOR_DECISION = 'awaiting_approval'
const ANSWER_THAT_SENDS_THE_CARD_BACK = /重发待决$/
const KR_HEADING = /^(.+)=(toward|away|hold)\s*$/
const TRIAGE_LABEL = /^\s*triage:\s*([\w-]+)/
const QUESTION_AFTER_DENGNI = /等你[：:]/
const WAIT_NOTE = '等你：'
const USAGE = `用法：nawaban event <票> <类> [正文]（类：${KINDS.join(' ')}）`
const DONE_LINE: Record<Kind, string> = { note: '记下进展', decision: '记下决策', link: '记下链接', ask: '记下待决，票挂起等决策者', wait: '记下等你，票挂起等决策者答复', resolve: '记下已决，挂起已解除', impact: '记下 KR 影响声明', result: '记下 KR 结果' }
const THE_OLD_FLAGS_A_POSITIONAL_REPLACES = ['kind', 'body']

const OPTIONS = {
  kind: { type: 'string' },
  body: { type: 'string' },
  'body-file': { type: 'string' },
  by: { type: 'string' },
  kr: { type: 'string', multiple: true },
  o: { type: 'string' },
  change: { type: 'string' },
  context: { type: 'string' },
  option: { type: 'string', multiple: true },
  rec: { type: 'string' },
  as: { type: 'string' },
  json: { type: 'boolean' },
} as const
type Args = ReturnType<typeof parseArgs<{ args: string[]; allowPositionals: true; options: typeof OPTIONS }>>['values']

type Event = {
  id: string
  key: string
  team: Team
  a: Args
  kr: string | undefined
  run: Run
  reply: (text: string) => Promise<number>
  holdFirstThenReply: (reason: string, kind: string, text: string) => Promise<number>
  answerThenLiftIfStillOurs: (kind: string, text: string, ours: (newest: Newest) => boolean, beforeLift?: () => Promise<unknown>) => Promise<number | null>
  holdAndNewest: () => Promise<{ hold: NonNullable<Thread['message']['task']>['blocked']; newest: Thread['message'] }>
  hold: (reason: string, kind: string) => Promise<number>
  liftHold: () => Promise<number>
}

function refuse(headline: string, code = 1, next?: string): never {
  throw new Refused(headline, code, next)
}

function checkedBeforeAnythingLands(id: SchemaId, value: Record<string, unknown>): { text: string } | { why: string } {
  const why = checkValue(SCHEMAS[id].schema, value)
  return why ? { why: `the ${id} block doesn't match its schema: ${why}` } : { text: block(id, value) }
}

const DOOR_AS_THE_SCHEMA_NAMES_IT: Record<string, string> = { 单向门: 'one-way', 双向门: 'two-way', 'one-way door': 'one-way', 'two-way door': 'two-way' }

function cardOption(words: string) {
  const [choice, tradeoff, door] = words.split(/[｜|]/).map((part) => part.trim())
  return { choice, tradeoff, door: door === undefined ? door : (DOOR_AS_THE_SCHEMA_NAMES_IT[door] ?? door) }
}

async function holdAndNewestReply(team: Team, id: string, key: string): Promise<{ hold: NonNullable<Thread['message']['task']>['blocked']; newest: Thread['message'] }> {
  try {
    const { message, replies } = await team.thread(id)
    return { hold: message.task?.blocked ?? null, newest: replies.at(-1) ?? message }
  } catch (error) {
    if (error instanceof BoardError) refuse(`读不到 ${key}：${error.message}`)
    throw error
  }
}

function misuse(kind: Kind, a: Args): string | null {
  if (a.by !== undefined && (kind !== 'decision' || a.by !== 'user')) return '--by user 只跟 decision 一起用'
  if ((a.o !== undefined) !== (kind === 'impact')) return 'impact 要 --o "<O 名>"（纯基础设施写 --o 无），也只有 impact 收 --o'
  if (a.change !== undefined && kind !== 'impact') return '--change 只跟 impact 一起用'
  if (kind !== 'impact' && kind !== 'result' && (a.kr?.length ?? 0) > 1) return '--kr 只给一次，impact 和 result 除外'
  return null
}

function eventOn(id: string, key: string, a: Args, run: Run, team: Team, pushLabel: string[] = []): Event {
  const as = a.as ? ['--as', a.as] : []
  const reply = (text: string) => run(['reply', id, ...as, ...pushLabel, '--', text])
  const hold = (reason: string, kind: string) => run(['tasks', 'block', id, '--kind', kind, ...as, '--', reason])
  const holdAndNewest = () => holdAndNewestReply(team, id, key)

  const unblockAsPersonWhicheverWindowHeld = async () => {
    try {
      await team.as(null).tasks.unblock(id)
    } catch (error) {
      if (error instanceof BoardError) refuse(`解不开 ${key} 的挂起：${error.message}`)
      throw error
    }
    return 0
  }

  const answerThenLiftIfStillOurs = async (kind: string, text: string, ours: (newest: Newest) => boolean, beforeLift = async () => undefined as unknown) => {
    const before = await holdAndNewest()
    if (before.hold?.kind !== kind) return null
    const posted = await run(['reply', id, '--after', before.newest.id, ...as, ...pushLabel, '--', text])
    if (posted) return posted
    const after = await holdAndNewest()
    const holdRaisedMeanwhile = after.hold?.kind !== kind || !ours(after.newest)
    if (holdRaisedMeanwhile) refuse(`${key} 在答的时候变了：答复记下了，挂起没动`)
    await beforeLift()
    return unblockAsPersonWhicheverWindowHeld()
  }

  const holdFirstThenReply = async (reason: string, kind: string, text: string) => {
    const held = await hold(reason, kind)
    if (held) return held
    const posted = await reply(text).catch((error: unknown) => error)
    const liftHoldThatWouldWaitOnNothing = posted !== 0
    if (liftHoldThatWouldWaitOnNothing) await unblockAsPersonWhicheverWindowHeld().catch(() => undefined)
    if (posted instanceof Error) throw posted
    return posted as number
  }

  return { id, key, team, a, kr: a.kr?.[0], run, reply, holdFirstThenReply, answerThenLiftIfStillOurs, holdAndNewest, hold, liftHold: unblockAsPersonWhicheverWindowHeld }
}

async function note(e: Event): Promise<number> {
  const { a } = e
  if (!a.body) return refuse('note 要有正文', 2)
  const body = a.body
  const triage = TRIAGE_LABEL.exec(body)?.[1]
  if (triage === 'needs-info') {
    const question = body.split(QUESTION_AFTER_DENGNI)[1]?.trim() || body
    return e.holdFirstThenReply(question, HOLD_FOR_PERSON, body)
  }
  if (triage === 'ready-for-agent') {
    const held = await e.holdAndNewest()
    if (held.hold && held.hold.kind !== HOLD_FOR_PERSON) return refuse(`${e.key} 挂着等决策`, 1, `用 nawaban event ${e.key} resolve <正文> 记已决`)
    if (!held.hold) return e.reply(body)
    return (await e.answerThenLiftIfStillOurs(HOLD_FOR_PERSON, body, (newest) => newest.text === body)) ?? e.reply(body)
  }
  return e.reply(body)
}

const oldBodyLines = (body: string | undefined, key: string) => [...(body ?? '').matchAll(new RegExp(`^\\s*(?:${key})\\s*[:：]\\s*(.+)$`, 'gm'))].map((m) => m[1]!.trim())

const verdictWithItsConsequences = (verdict: string | undefined, consequences: string | undefined) =>
  verdict && consequences ? `${verdict}\n影响：${consequences}` : verdict

const CHINESE_LABEL_AFTER_A_BREAK = /(?<=[。；;！!？?\s])(背景|决定|否决方案|影响)(?=[:：])/g
const SAYS_WHICH_PART_IS_THE_VERDICT = /^\s*(?:决定|Decision|Verdict)\s*[:：]/m
const STARTS_WITH_A_LABEL = /^\s*(?:背景|否决方案|影响|Context|Question|Rejected|Consequences)\s*[:：]/

function eachPartOnItsOwnLine(body: string): string {
  const labelsWrittenOnce = [...` ${body}`.matchAll(CHINESE_LABEL_AFTER_A_BREAK)].map((m) => m[1]).filter((label) => label !== '否决方案')
  const alreadyInLinesOrQuotesALabel = body.trim().includes('\n') || new Set(labelsWrittenOnce).size < labelsWrittenOnce.length
  const parts = alreadyInLinesOrQuotesALabel ? body : body.replace(CHINESE_LABEL_AFTER_A_BREAK, '\n$1')
  return SAYS_WHICH_PART_IS_THE_VERDICT.test(parts) || STARTS_WITH_A_LABEL.test(parts) ? parts : `决定：${parts}`
}

async function decision(e: Event): Promise<number> {
  const a = { ...e.a, body: eachPartOnItsOwnLine(e.a.body ?? '') }
  const verdict = oldBodyLines(a.body, '决定|Decision|Verdict')[0]
  if (!verdict) refuse('decision 正文缺 决定：写成 决定：… 背景：… 否决方案：…（可选 影响：…）')
  const titleOfTheTicket = async () => title((await e.team.thread(e.id, { limit: 1 })).message)
  const value = checkedBeforeAnythingLands('nawaban-decision@1', {
    question: oldBodyLines(a.body, '背景|Context|Question')[0] ?? (await titleOfTheTicket()),
    verdict: verdictWithItsConsequences(verdict, oldBodyLines(a.body, '影响|Consequences')[0]),
    rejected: oldBodyLines(a.body, '否决方案|Rejected'),
    by: a.by === 'user' ? 'user' : 'agent',
    ...(e.kr ? { kr: e.kr } : {}),
  })
  return 'why' in value ? refuse(`${value.why} (正文写 决定：、背景：、否决方案：，可选 影响：；Decision:/Context:/Rejected:、Question:/Verdict: 照样收)`) : e.reply(value.text)
}

const PR_URL_ALONE_OR_AFTER_THE_WORD_PR = /^(?:\S{0,4}\s?PR[:：\s]*(?:#?\d+)?[:：\s]*)?(https:\/\/github\.com\/[^\s/]+\/[^\s/]+\/pull\/\d+)$/i
const URL_ALONE = /^https?:\/\/\S+$/
const COMMIT_ALONE = /^[0-9a-f]{7,40}$/

function withThePrefixItsShapeImplies(body: string): string {
  const pr = PR_URL_ALONE_OR_AFTER_THE_WORD_PR.exec(body)?.[1]
  if (pr) return `pr:${pr}`
  if (URL_ALONE.test(body)) return `artifact:${body}`
  return COMMIT_ALONE.test(body) ? `commit:${body}` : body
}

async function link(e: Event): Promise<number> {
  const [, linkKind, ref] = /^(\w+):(.+)$/s.exec(withThePrefixItsShapeImplies((e.a.body ?? '').trim())) ?? []
  const value = checkedBeforeAnythingLands('nawaban-link@1', { kind: linkKind, ref })
  return 'why' in value ? refuse(`${value.why} (正文 pr:<url>, commit:<sha>, artifact:<ref>, adr:<ref>)`) : e.reply(value.text)
}

async function reasonOfAHoldWhoseCardThePageSentBack(team: Team, id: string): Promise<string | null> {
  const { message, replies } = await team.thread(id)
  const hold = message.task?.blocked
  if (hold?.kind !== HOLD_FOR_DECISION) return null
  const answer = answerToTheCurrentHold(message, replies, await githubRepliesOf(team, message, replies))
  return answer && answer.option === null && ANSWER_THAT_SENDS_THE_CARD_BACK.test(answer.words) ? hold.reason : null
}

async function replaceTheCardSentBack(e: Event, sentBack: string, reason: string, text: string): Promise<number> {
  await e.liftHold()
  const putTheOldHoldBack = () => e.hold(sentBack, HOLD_FOR_DECISION)
  const code = await e.holdFirstThenReply(reason, HOLD_FOR_DECISION, text).catch(async (error: unknown) => {
    await putTheOldHoldBack().catch(() => undefined)
    throw error
  })
  if (code) await putTheOldHoldBack()
  return code
}

async function holdForDecision(e: Event, value: DecisionCard): Promise<number> {
  const gaps = gapsOfADecisionCard(value)
  if (gaps.length) return refuse(`待决策项未就绪（不满足就绪标准），缺 ${gaps.join('、')}；- / none / 无 / 待定 这类占位算缺（--option 写成 方案｜代价｜单向门 或 双向门）`)
  const chars = charsOfADecisionCard(value)
  if (chars > DECISION_CARD_CHARS_AT_MOST) return refuse(`决策卡 ${chars} 字，上限 ${DECISION_CARD_CHARS_AT_MOST}：卡上只留要定的事、选项、代价和建议，证据和过程用 nawaban event <票> note 记到票上`)
  const card = checkedBeforeAnythingLands('nawaban-ask@1', value as Record<string, unknown>)
  if ('why' in card) return refuse(card.why)
  const sentBack = await reasonOfAHoldWhoseCardThePageSentBack(e.team, e.id)
  if (sentBack !== null) return replaceTheCardSentBack(e, sentBack, String(value.decision), card.text)
  return e.holdFirstThenReply(String(value.decision), HOLD_FOR_DECISION, card.text)
}

async function ask(e: Event): Promise<number> {
  const { a } = e
  return holdForDecision(e, { decision: a.body, kr: e.kr, context: a.context, options: (a.option ?? []).map(cardOption), recommendation: a.rec })
}

export const askOn = async (id: string, card: DecisionCard, as: string | undefined, run: Run, team: Team) =>
  holdForDecision(eventOn(id, id, { as }, run, team, await pushLabelArgs(boardDirAsConfiguredWhenAsked(), (await team.thread(id, { limit: 1 })).message, 'ask')), card)

export async function registration(team: Team, id: string, o: string | undefined, specs: string[], change = 'product'): Promise<string> {
  const headings = []
  for (const spec of specs) {
    const [, name, heading] = KR_HEADING.exec(spec) ?? []
    if (!name) refuse(`--kr 写成 ${IMPACT_FORMAT}：${spec}`, 2)
    headings.push({ name: name.trim(), heading: heading! })
  }
  const { channel } = (await team.thread(id, { limit: 1 })).message
  const why = await whyNotDeclarable(boardDirAsConfiguredWhenAsked(), channel, { objective: o ?? '', krs: headings })
  if (why) refuse(why)
  const readings = await registeredReadings(team, channel, headings.map((k) => k.name))
  const value = checkedBeforeAnythingLands('nawaban-impact@2', { objective: o, change, krs: headings.map((k) => ({ ...k, ...readings[k.name] })) })
  return 'why' in value ? refuse(`${value.why}（--change product|measure|gold）`, 2) : value.text
}

async function impactShapeHereNamesAtTheBoard(e: Event): Promise<number> {
  const { a } = e
  if (a.body || a.context || a.option || a.rec) return refuse('impact 只收 --o、--kr、--change', 2)
  return e.reply(await registration(e.team, e.id, a.o, a.kr ?? [], a.change))
}

async function krResultsBeforeTheMerge(e: Event): Promise<number> {
  const { a } = e
  if (a.body || a.context || a.option || a.rec || !a.kr?.length) return refuse(`result 只收 --kr "${RESULT_FORMAT}"（可重复）`, 2)
  return e.reply(resultsOf(a.kr))
}

async function wait(e: Event): Promise<number> {
  const question = e.a.body?.trim()
  if (!question) return refuse('wait 要有一行问题', 2)
  return e.holdFirstThenReply(question, HOLD_FOR_PERSON, `${WAIT_NOTE}${question}`)
}

async function profileThatRaisedTheHold(team: Team, id: string): Promise<string | null> {
  const { channel } = (await team.thread(id, { limit: 1 })).message
  let raisedBy: string | null = null
  for (let after = id; ; ) {
    const { events, cursor } = await team.poll({ channel, after })
    for (const ev of events) {
      const p = ev.payload as { id?: string | number; by?: { profile: string | null } }
      if (ev.type === 'task.blocked' && String(p.id) === id) raisedBy = p.by?.profile ?? null
    }
    if (cursor === after) return raisedBy
    after = cursor
  }
}

async function resolveHold(e: Event): Promise<number | string> {
  const words = checkedBeforeAnythingLands('nawaban-resolve@1', { words: e.a.body })
  if ('why' in words) return refuse(words.why)
  const ours = (newest: Newest) => newest.blocks.some((b) => b.schema === 'nawaban-resolve')
  const { hold } = await e.holdAndNewest()
  if (hold?.kind !== HOLD_FOR_PERSON) return (await e.answerThenLiftIfStillOurs(HOLD_FOR_DECISION, words.text, ours)) ?? refuse(`${e.key} 没有挂着等决策或等你的事`)
  const holder = await profileThatRaisedTheHold(e.team, e.id)
  let back: string | null = null
  const assignBackBeforeTheLiftSoNoOtherClaimSlipsIn = async () => {
    if (holder) back = await e.run(['tasks', 'assign', e.id, holder]).then((code) => (code ? null : holder), () => null)
  }
  const code = await e.answerThenLiftIfStillOurs(HOLD_FOR_PERSON, words.text, ours, assignBackBeforeTheLiftSoNoOtherClaimSlipsIn)
  if (code === null) return refuse(`${e.key} 没有挂着等决策或等你的事`)
  if (code) return code
  return back ? `，指回 ${back}` : '，留在池里'
}

const BY_KIND: Record<Kind, (e: Event) => Promise<number | string>> = {
  note,
  decision,
  link,
  ask,
  impact: impactShapeHereNamesAtTheBoard,
  result: krResultsBeforeTheMerge,
  wait,
  resolve: resolveHold,
}

const FINISHED_STATES = new Set(['completed', 'canceled', 'failed'])

function whatToDoWhenTheBoardRefused(task: Awaited<ReturnType<typeof resolve>>): string | undefined {
  if (FINISHED_STATES.has(task.task?.state ?? '')) return `${key(task)} 已关：新开一张票再记`
  if (live(task)) return `${key(task)} 有窗口认领着：让持票的窗口来记，或它先跑 nawaban claim ${key(task)} --release`
  return undefined
}

export function event(argv: string[], run: Run, team: Team): Promise<number> {
  return answer(argv, async () => {
    const { values, positionals, tokens } = parseArgs({ args: argv, allowPositionals: true, options: OPTIONS, tokens: true })
    const [ref, first, second, ...extra] = positionals
    const onlyWordAfterTheTicket = second === undefined && values.body === undefined && values['body-file'] === undefined ? first : undefined
    const isABody = onlyWordAfterTheTicket !== undefined && !WORDS_MEANING_NOTE.includes(onlyWordAfterTheTicket) && (values.kind === undefined ? SENTENCE_NO_KIND_IS_SPELLED_LIKE.test(onlyWordAfterTheTicket) : !KINDS.includes(onlyWordAfterTheTicket as Kind))
    const bodyWord = isABody ? onlyWordAfterTheTicket : second
    const kindWord = isABody ? undefined : first
    if (kindWord !== undefined && values.kind !== undefined && kindWord !== values.kind) {
      refuse(`类给了两次且不一致：位置参数 ${kindWord}，--kind ${values.kind}`, 2)
    }
    const spelled = kindWord ?? values.kind ?? (isABody ? 'note' : undefined)
    const body = await bodyFrom(bodyWord, values.body, values['body-file'])
    const kind = ((spelled === 'result' && body !== undefined && !values.kr) || WORDS_MEANING_NOTE.includes(spelled ?? '') ? 'note' : spelled) as Kind
    if (!ref || extra.length || !KINDS.includes(kind)) refuse(USAGE, 2)
    if (values.kind !== undefined || values.body !== undefined) {
      pointAt(withBody(['event', ref, kind], values.body ?? bodyWord, optionWordsBut(tokens, THE_OLD_FLAGS_A_POSITIONAL_REPLACES)))
    }
    const task = await resolve(ref)
    const holderWaitsWithItsClaimSinceOnlyTheClaimMayHoldAClaimedTask = (kind === 'wait' || kind === 'ask') && values.as === undefined && live(task)
    const signedByTheSessionThatRanItSoMergeKnowsWhoItIs = kind === 'note' && runVerdictOf(body ?? '') !== null
    if (signedByTheSessionThatRanItSoMergeKnowsWhoItIs && values.as !== undefined) refuse('真跑结论记在跑它的会话名下，不收 --as', 2)
    const a: Args = { ...values, kind, body, ...(holderWaitsWithItsClaimSinceOnlyTheClaimMayHoldAClaimedTask || signedByTheSessionThatRanItSoMergeKnowsWhoItIs ? { as: profile() } : {}) }
    const why = misuse(kind, a)
    if (why) refuse(why, 2)
    const pushLabel = kind === 'wait' || kind === 'result' ? [] : await pushLabelArgs(boardDirAsConfiguredWhenAsked(), task, kind)
    const got = await BY_KIND[kind](eventOn(task.id, key(task), a, run, team, pushLabel))
    if (typeof got === 'number' && got) refuse(`看板没记下 ${key(task)} 的 ${kind}`, got, whatToDoWhenTheBoardRefused(task))
    return { done: `${key(task)} ${DONE_LINE[kind]}${typeof got === 'string' ? got : ''}`, json: { key: key(task), id: task.id, kind } }
  })
}

export function claimRegistering(argv: string[], claim: Run, run: Run, team: Team): Promise<number> {
  return orRefusal(argv, async () => {
    const parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      options: { o: { type: 'string' }, kr: { type: 'string', multiple: true }, change: { type: 'string' }, release: { type: 'boolean' }, json: { type: 'boolean' }, ready: { type: 'boolean' }, project: { type: 'string' } },
    })
    const { o, kr, change, release, json, ready, project } = parsed.values
    if (ready) {
      if (parsed.positionals.length || o !== undefined || kr || change || release) refuse('--ready 领指派给你的票：不带 <票>，也不跟 --o、--kr、--change、--release 一起用', 2)
      return answer(argv, () => claimReady(project))
    }
    if (project !== undefined) refuse('--project 只跟 --ready 一起用', 2)
    const plain = [...parsed.positionals, ...(release ? ['--release'] : []), ...(json ? ['--json'] : [])]
    if (o === undefined) return kr || change ? refuse('--kr 和 --change 登记 KR 影响，要跟 --o "<O 名>" 一起用', 2) : claim(plain)
    if (release) refuse('--o 在认领时登记 KR 影响，不跟 --release 一起用', 2)
    const task = await resolve(parsed.positionals[0] ?? '')
    const registered = await registration(team, task.id, o, kr ?? [], change)
    return (await claim(plain)) || run(['reply', task.id, ...(await pushLabelArgs(boardDirAsConfiguredWhenAsked(), task, 'impact')), '--', registered])
  })
}
