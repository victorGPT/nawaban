import { parseArgs } from 'node:util'
import { readFile } from 'node:fs/promises'
import { text } from 'node:stream/consumers'
import { userInfo } from 'node:os'
import { board, type MessageView } from '@vercel/board'
import { createApp } from '@vercel/board/cli'
import { upstreamAnswer, orRefusal, Refused } from './said.ts'
import { quietly, said, shown, unsaid, type Say, type Step } from './native.ts'
import { projectOfThisRepository } from './repos.ts'
import { isTier, TIER_MEANING, tierOf, tiersRaisedToWhatTheyBlock, type Tier } from './priority.ts'
import { labelsOfLive, LIVE_LABELS, liveOfLabels, type Held, type Live } from './progress.ts'
import { INBOX_DONE, markInboxItemTurnedInto, openInboxItem } from './page.ts'
import { EVENTS_THAT_END_A_CLAIM } from './views.ts'
import { refuseAClaimGithubAssignedToSomeoneElse, sayOnGithubToo, wantStateOnGithubToo } from './github-push.ts'
import { boardDirAsConfiguredWhenAsked } from './host.ts'
import { readTaskDelta } from './cursor.ts'

const LEASE = '1h'
const PAGE = 500
const PROFILE_NAME = /^[A-Za-z][A-Za-z0-9-]{0,31}$/
const SESSION_PREFIX_LENGTH = 8
export const BODY_FROM_STDIN = '-'
const NEWLINE_A_FILE_ENDS_WITH_AS_BOARD_REPLY_DROPS_IT = /\n$/
const personOwningEveryTaskTheirProfilesMade = () => board().as(null)
const cliWhoseClaimsTheRenewHookFinds = (argv: string[]) => createApp({ appName: 'nawaban' }).run(argv)

const boardKeepsProfileNamesLowercase = (name: string) => name.toLowerCase()

export const sessionProfile = (agent: 'cx' | 'agy' | 'cc', session: string) =>
  boardKeepsProfileNamesLowercase(`${agent}-${session.slice(0, SESSION_PREFIX_LENGTH)}`)

export function profile(): string {
  const { CODEX_THREAD_ID: codexThread, ANTIGRAVITY_CONVERSATION_ID: antigravity, CLAUDE_CODE_SESSION_ID: claudeCode, NAWABAN_OWNER: owner = '' } = process.env
  if (codexThread) return sessionProfile('cx', codexThread)
  if (antigravity) return sessionProfile('agy', antigravity)
  if (claudeCode) return sessionProfile('cc', claudeCode)
  const named = owner || userInfo().username
  if (!PROFILE_NAME.test(named)) throw new Refused(`身份 ${named} 不是身份名：字母开头，后面最多 31 个字母、数字或连字符；设 NAWABAN_OWNER`, 2)
  return boardKeepsProfileNamesLowercase(named)
}

export const key = (m: MessageView) => m.labels.key ?? m.id
export const title = (m: MessageView) => m.text.split('\n')[0]!
const clock = (iso: string) => new Date(iso).toTimeString().slice(0, 5)
export const live = (m: MessageView) => {
  const claim = m.task?.claim
  return claim && Date.parse(claim.until) > Date.now() ? claim : null
}
const profileViaUser = (actor: string) => {
  const [who, as] = actor.slice(actor.lastIndexOf(':') + 1).split('+')
  return as ? `${as} via ${who}` : who
}
export const state = (m: MessageView) => (m.task?.state === 'claimed' && !live(m) ? 'ready' : m.task?.state ?? 'not a task')

export async function all(query: Parameters<ReturnType<typeof board>['tasks']['list']>[0]) {
  const team = personOwningEveryTaskTheirProfilesMade()
  const out: MessageView[] = []
  for (let after: string | undefined; ; ) {
    const page = await team.tasks.list({ ...query, after, limit: PAGE })
    out.push(...page.tasks.map((t) => t.message))
    if (page.tasks.length < PAGE) return out
    after = page.cursor
  }
}

export async function tiersAcrossEveryProjectSoATicketBlockingAnotherProjectsRisesToo(): Promise<{ open: MessageView[]; tier: (m: MessageView) => Tier }> {
  const open = await all({ state: 'open' })
  const tiers = tiersRaisedToWhatTheyBlock(open.map((m) => ({ id: m.id, tier: tierOf(m.labels), needs: m.task?.needs ?? [] })))
  return { open, tier: (m) => tiers.get(m.id) ?? tierOf(m.labels) }
}

export async function resolve(keyElseBoardId: string): Promise<MessageView> {
  const [found] = await all({ state: 'all', label: { key: keyElseBoardId } })
  if (found) return found
  const message = await personOwningEveryTaskTheirProfilesMade()
    .thread(keyElseBoardId, { limit: 1 })
    .then((t) => t.message)
    .catch(() => null)
  if (!message?.task) throw new Refused(`没有票 ${keyElseBoardId}`, 1, '票号照 nawaban list 里的写')
  return message
}

export async function bodyFrom(positional: string | undefined, flag: string | undefined, file: string | undefined): Promise<string | undefined> {
  const given = Object.entries({ 位置参数: positional, '--body': flag, '--body-file': file }).filter(([, v]) => v !== undefined)
  if (given.length > 1) throw new Refused(`正文给了 ${given.length} 处：${given.map(([where]) => where).join('、')}，只留一处`, 2)
  if (file !== undefined) return (await readFile(file, 'utf8')).replace(NEWLINE_A_FILE_ENDS_WITH_AS_BOARD_REPLY_DROPS_IT, '')
  if (positional === BODY_FROM_STDIN) return (await text(process.stdin)).replace(NEWLINE_A_FILE_ENDS_WITH_AS_BOARD_REPLY_DROPS_IT, '')
  return positional ?? flag
}

export const row = (m: MessageView) => `${key(m)}  ${state(m).padEnd(9)}  ${title(m)}`

type Alias = (argv: string[]) => Promise<void>

async function found(ref: string) {
  const task = await resolve(ref)
  if (task.labels.key === ref) said(['tasks', '--state', 'all', '--label', `key=${ref}`])
  return task
}

const asLabels = (labels: Record<string, string>) => Object.entries(labels).flatMap(([name, value]) => ['--label', `${name}=${value}`])

const answeredAlready = (json: boolean, task: MessageView, line: string) => void process.stdout.write(`${json ? JSON.stringify({ task }) : line}\n`)

const create: Alias = async (argv) => {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      title: { type: 'string' },
      body: { type: 'string' },
      'body-file': { type: 'string' },
      parent: { type: 'string' },
      project: { type: 'string' },
      'blocked-by': { type: 'string', multiple: true },
      lane: { type: 'string' },
      inbox: { type: 'string' },
      priority: { type: 'string' },
      kr: { type: 'string' },
      json: { type: 'boolean' },
    },
  })
  const [ticket, bodyWord, ...extra] = positionals
  if (!ticket || extra.length || !values.title) {
    throw new Refused('用法：nawaban create <票> --title <标题> --priority P0|P1|P2 [--kr <KR>] [正文] [--parent <票>] [--project <项目>] [--blocked-by <票>]… [--lane <泳道>] [--inbox <条目>]', 2)
  }
  const priority = values.priority?.toUpperCase()
  if (!isTier(priority)) throw new Refused(`--priority 必填，写 P0、P1 或 P2${values.priority ? `，不是 ${values.priority}` : ''}`, 2, TIER_MEANING)
  if (priority !== 'P1' && values.kr !== undefined) throw new Refused(`--kr 只跟 P1 一起用，${priority} 不写 KR`, 2, TIER_MEANING)
  const team = personOwningEveryTaskTheirProfilesMade()
  const item = values.inbox === undefined ? null : await openInboxItem(team, values.inbox)
  const [made] = await all({ state: 'all', label: { key: ticket } })
  if (item && made) throw new Refused(`已经有票 ${ticket}，收件箱条目不转进旧票`, 1, '换一个没用过的票号')
  if (made) {
    said(['tasks', '--state', 'all', '--label', `key=${ticket}`])
    return answeredAlready(!!values.json, made, `#${made.id}  ${ticket} 已经建过`)
  }
  const body = (await bodyFrom(bodyWord, values.body, values['body-file'])) ?? item?.words
  const parent = values.parent ? await found(values.parent) : null
  const project = values.project ?? parent?.channel ?? item?.project ?? (await projectOfThisRepository(boardDirAsConfiguredWhenAsked()))
  if (!project) throw new Refused(`不知道建在哪个项目：${process.cwd()} 不在 repos.json 的任何仓库里`, 2, '加 --project <项目>，或给一个有项目的 --parent')
  const needs = await Promise.all((values['blocked-by'] ?? []).map(async (b) => (await found(b)).id))
  const labels = { key: ticket, priority, ...(values.kr ? { 'priority-kr': values.kr.trim() } : {}), ...(parent ? { parent: key(parent) } : {}), ...(values.lane ? { lane: values.lane } : {}) }
  const text = body ? `${values.title}\n\n${body}` : values.title
  await shown(!!values.json)(['tasks', 'create', project, ...asLabels(labels), ...needs.flatMap((id) => ['--needs', id]), '--idempotency-key', ticket, '--', text])
  if (!item) return
  said(['label', item.id, ...asLabels({ ...INBOX_DONE, task: ticket }).filter((word) => word !== '--label'), '--if', 'inbox=open'])
  await markInboxItemTurnedInto(team, item.id, ticket)
}

const block: Alias = async (argv) => {
  const { values, positionals } = parseArgs({ args: argv, allowPositionals: true, options: { json: { type: 'boolean' } } })
  const [ref, by] = positionals
  if (!ref || !by || positionals.length !== 2) throw new Refused('用法：nawaban block <票> <挡它的票>', 2)
  const task = await found(ref)
  const blocker = await found(by)
  await shown(!!values.json)(['tasks', 'needs', task.id, ...new Set([...(task.task?.needs ?? []), blocker.id])])
}

const list: Alias = async (argv) => {
  const { values } = parseArgs({
    args: argv,
    options: { project: { type: 'string' }, parent: { type: 'string' }, frontier: { type: 'boolean' }, json: { type: 'boolean' } },
  })
  const parent = values.parent ? ['--label', `parent=${values.parent}`] : []
  await shown(!!values.json)(['tasks', ...(values.project ? [values.project] : []), '--state', values.frontier ? 'ready' : 'open', ...parent, '--limit', String(PAGE)])
}

const REPLIES_PAGE = 500

export async function everyReplyOf(id: string): Promise<MessageView[]> {
  const team = personOwningEveryTaskTheirProfilesMade()
  const out: MessageView[] = []
  for (let afterTheRootTheBoardPagesFromTheOldest = id; ; ) {
    const { replies } = await team.thread(id, { after: afterTheRootTheBoardPagesFromTheOldest, limit: REPLIES_PAGE })
    out.push(...replies)
    if (replies.length < REPLIES_PAGE) return out
    afterTheRootTheBoardPagesFromTheOldest = replies.at(-1)!.id
  }
}

const show: Alias = async (argv) => {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: { all: { type: 'boolean' }, delta: { type: 'boolean' }, since: { type: 'string' }, json: { type: 'boolean' } },
  })
  const [ref] = positionals
  if (!ref || positionals.length !== 1) throw new Refused('用法：nawaban show <票> [--delta | --since <回复ID>]', 2)
  const task = await found(ref)
  if (values.delta || values.since) {
    const res = await readTaskDelta(personOwningEveryTaskTheirProfilesMade(), boardDirAsConfiguredWhenAsked(), profile(), task, {
      delta: !!values.delta,
      since: values.since,
    })
    process.stdout.write(
      values.json
        ? JSON.stringify({ task: res.task, replies: res.replies, since: res.since, cursor: res.cursor, incremental: res.incremental }, null, 2) + '\n'
        : res.text + '\n',
    )
    return
  }
  await shown(!!values.json)(['read', task.id, '--limit', String(REPLIES_PAGE)])
}

const terminal = () => (process.env.CLAUDE_CODE_SESSION_ID ? process.env.HC_TERMINAL_ID : undefined)

export async function labelTerminalThePanelReadsWhileClaimed(taskId: string, say: Say = unsaid) {
  const t = terminal()
  say(['label', taskId, ...(t ? [`terminal=${t}`] : ['--unset', 'terminal'])])
  await personOwningEveryTaskTheirProfilesMade().label(taskId, t ? { set: { terminal: t } } : { unset: ['terminal'] })
}

export async function forgetTheClaimOf(taskId: string, say: Say = unsaid) {
  const labels = ['terminal', ...LIVE_LABELS]
  say(['label', taskId, ...labels.flatMap((label) => ['--unset', label])])
  await personOwningEveryTaskTheirProfilesMade().label(taskId, { unset: labels })
}

function refuseHeldByAnother(task: MessageView, as: string, next: string) {
  const held = live(task)
  if (held && !held.actor.endsWith(`+${as}`)) throw new Refused(`${key(task)} 在 ${profileViaUser(held.actor)} 手里，租约到 ${clock(held.until)}`, 1, next)
  return held
}

async function claimUpstream(task: MessageView, as: string, say: Say = unsaid, claimed: Step = quietly(say)) {
  const owner = task.task?.owner
  const keptForMe = task.task?.for === `${owner}+${as}`
  const keptUnderAnotherPrincipalsNameNoClaimOfMineMatches = keptForMe && owner !== ((await upstreamAnswer(['whoami'])) as { principal: string }).principal
  if (keptUnderAnotherPrincipalsNameNoClaimOfMineMatches) await quietly(say)(['tasks', 'assign', task.id, '--pool'])
  try {
    await claimed(['tasks', 'claim', task.id, '--as', as, '--lease', LEASE])
  } catch (error) {
    if (keptUnderAnotherPrincipalsNameNoClaimOfMineMatches) await quietly(say)(['tasks', 'assign', task.id, as]).catch(() => undefined)
    throw error
  }
}

const claim: Alias = async (argv) => {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: { release: { type: 'boolean' }, json: { type: 'boolean' } },
  })
  const [ref] = positionals
  if (!ref || positionals.length !== 1) throw new Refused('用法：nawaban claim <票> [--release]', 2)
  const task = await found(ref)
  const as = profile()
  if (values.release) {
    await shown(!!values.json)(['tasks', 'release', task.id, '--as', as])
    await forgetTheClaimOf(task.id, said)
    await sayOnGithubToo(personOwningEveryTaskTheirProfilesMade(), boardDirAsConfiguredWhenAsked(), task, 'release', as, said)
    return
  }
  const held = refuseHeldByAnother(task, as, '等它交还，或让编排者改派')
  await refuseAClaimGithubAssignedToSomeoneElse(personOwningEveryTaskTheirProfilesMade(), boardDirAsConfiguredWhenAsked(), task)
  await claimUpstream(task, as, said, shown(!!values.json))
  await labelTerminalThePanelReadsWhileClaimed(task.id, said)
  if (!held) await sayOnGithubToo(personOwningEveryTaskTheirProfilesMade(), boardDirAsConfiguredWhenAsked(), task, 'claim', as + (terminal() ? `（hc ${terminal()}）` : ''), said)
}

async function completeAsItsHolder(task: MessageView, say: Say = unsaid, completed: Step = quietly(say), result?: string) {
  const as = profile()
  const held = refuseHeldByAnother(task, as, '等持票的 worker 自己关，或等它的租约过期')
  if (!held) await claimUpstream(task, as, say)
  await completed(['tasks', 'complete', task.id, ...(result ? [result] : []), '--as', as])
  await forgetTheClaimOf(task.id, say)
  await wantStateOnGithubToo(personOwningEveryTaskTheirProfilesMade(), boardDirAsConfiguredWhenAsked(), task, 'completed', say)
}

async function needsWithoutAnyCanceledSinceBoardTakesNone(team: ReturnType<typeof personOwningEveryTaskTheirProfilesMade>, down: MessageView, canceled: MessageView) {
  const kept = await Promise.all(
    (down.task?.needs ?? []).map(async (id) =>
      id === canceled.id || (await team.thread(id, { limit: 1 })).message.task?.state === 'canceled' ? null : id,
    ),
  )
  return kept.filter((id) => id !== null)
}

async function cancelThenUnblockDownstreamSoACutRunNeverReadiesEarly(task: MessageView, json: boolean) {
  const team = personOwningEveryTaskTheirProfilesMade()
  if (task.task?.state === 'canceled') answeredAlready(json, task, `canceled ${task.id}`)
  else await shown(json)(['tasks', 'cancel', task.id, 'cancelled'])
  await forgetTheClaimOf(task.id, said)
  await wantStateOnGithubToo(team, boardDirAsConfiguredWhenAsked(), task, 'not_planned', said)
  const stillWaitingRerunFinishesThem: string[] = []
  for (const down of await all({ state: 'open', needs: task.id })) {
    try {
      const needs = await needsWithoutAnyCanceledSinceBoardTakesNone(team, down, task)
      await quietly(said)(['tasks', 'needs', down.id, ...(needs.length ? needs : ['--none'])])
    } catch (error) {
      stillWaitingRerunFinishesThem.push(`${key(down)}（${(error as Error).message}）`)
    }
  }
  if (stillWaitingRerunFinishesThem.length) {
    throw new Refused(`作废了 ${key(task)}，但这些还在等它：${stillWaitingRerunFinishesThem.join('、')}`, 1, '等没人拿着它们时再跑一次')
  }
}

async function reopenOnGithub(task: MessageView, json: boolean) {
  if (!(await wantStateOnGithubToo(personOwningEveryTaskTheirProfilesMade(), boardDirAsConfiguredWhenAsked(), task, 'open', said))) throw new Refused(`${key(task)} 不是推到 GitHub 的 issue 票：板上的票关了不重开，要接着做就新开一张`)
  process.stdout.write(json ? `${JSON.stringify({ reopen: task.id })}\n` : `✓ 记下：联网时在 GitHub 上重开 ${key(task)}，轮询拉回来后开一张新票接过票号\n`)
}

export const NOTHING_REGISTERED = 'KR 影响不再登记'
export const sayNothingIsRegistered = () => process.stderr.write(`（${NOTHING_REGISTERED}，--o、--kr、--change 没记）\n`)

const close: Alias = async (argv) => {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: { done: { type: 'boolean' }, cancelled: { type: 'boolean' }, reopen: { type: 'boolean' }, kr: { type: 'string', multiple: true }, json: { type: 'boolean' } },
  })
  const [ref] = positionals
  const ways = [values.done, values.cancelled, values.reopen].filter(Boolean).length
  if (!ref || positionals.length !== 1 || ways !== 1) throw new Refused('用法：nawaban close <票> (--done | --cancelled | --reopen)', 2)
  if (values.kr) sayNothingIsRegistered()
  const task = await found(ref)
  if (values.reopen) return reopenOnGithub(task, !!values.json)
  if (values.done) return completeAsItsHolder(task, said, shown(!!values.json))
  return cancelThenUnblockDownstreamSoACutRunNeverReadiesEarly(task, !!values.json)
}

export const closeDone = async (ref: string, result?: string) => completeAsItsHolder(await resolve(ref), unsaid, quietly(unsaid), result)

export const profilesTheHookSessionMayHold = (session: string) => (['cx', 'agy', 'cc'] as const).map((agent) => sessionProfile(agent, session))

async function heldByAnyOf(profiles: string[]): Promise<{ id: string; channel: string; as: string; labels: Record<string, string> }[]> {
  return (await all({ state: 'claimed' })).flatMap((task) => {
    const claim = live(task)
    const as = profiles.find((p) => claim?.actor.endsWith(`+${p}`))
    return as ? [{ id: task.id, channel: task.channel, as, labels: task.labels }] : []
  })
}

type ClaimEvent = { type: string; actor: string | undefined; at: number }

async function claimEventsOf(task: { id: string; channel: string }): Promise<ClaimEvent[]> {
  const team = personOwningEveryTaskTheirProfilesMade()
  const found: ClaimEvent[] = []
  for (let after = task.id; ; ) {
    const { events, cursor } = await team.poll({ channel: task.channel, after })
    for (const e of events) {
      const p = e.payload as { id?: string; by?: { actor: string } }
      if (p.id === task.id && EVENTS_THAT_END_A_CLAIM.has(e.type)) found.push({ type: e.type, actor: p.by?.actor, at: Date.parse(e.createdAt) / 1000 })
    }
    const feedEndsWhereTheCursorStays = cursor === after
    if (feedEndsWhereTheCursorStays) return found
    after = cursor
  }
}

const RUN_VERDICT_LINE = /^真跑：(PASS\+NOTES|PASS|FAIL) ([0-9a-f]{7,40})\s*$/i
const BEFORE_AND_AFTER_EVIDENCE = [/^改前：[ \t]*\S/m, /^改后：[ \t]*\S/m]

export function runVerdictOf(text: string): { verdict: string; sha: string } | null {
  const [, word, sha] = RUN_VERDICT_LINE.exec(text.split('\n')[0]!) ?? []
  const verdict = word?.toUpperCase()
  return verdict && sha && (verdict === 'FAIL' || BEFORE_AND_AFTER_EVIDENCE.every((evidence) => evidence.test(text))) ? { verdict, sha: sha.toLowerCase() } : null
}

export const everyActorWhoClaimed = async (task: { id: string; channel: string }) =>
  (await claimEventsOf(task)).flatMap((e) => (e.type === 'task.claimed' && e.actor ? [e.actor] : []))

const claimedBy = (e: ClaimEvent | undefined, as: string) => e?.type === 'task.claimed' && !!e.actor?.endsWith(`+${as}`)

async function lastClaimedAt(task: { id: string; channel: string }, as: string): Promise<number> {
  return (await claimEventsOf(task)).findLast((e) => claimedBy(e, as))?.at ?? 0
}

const CLAIM_ENDED_BY_ITS_LEASE_OR_A_FAILED_CHECK_RUN = new Set(['task.claimed', 'task.expired', 'task.failed'])

export async function reclaimedIfItLapsedInMyHands(task: MessageView): Promise<MessageView> {
  if (live(task)) return task
  const as = profile()
  const events = await claimEventsOf(task)
  const ended = events.at(-1)?.type ?? ''
  const lapsedUntaken = CLAIM_ENDED_BY_ITS_LEASE_OR_A_FAILED_CHECK_RUN.has(ended) && claimedBy(events.findLast((e) => e.type === 'task.claimed'), as)
  if (!lapsedUntaken) return task
  if (ended === 'task.failed') await personOwningEveryTaskTheirProfilesMade().tasks.reopen(task.id)
  await claimUpstream(task, as)
  await labelTerminalThePanelReadsWhileClaimed(task.id)
  return resolve(key(task))
}

const STALE_HEARTBEAT = 'label_conflict'

async function keptOnlyWhileStillHeldAsRead(taskId: string, read: Record<string, string>, live: Live) {
  const stillAsRead = { 'board.task': 'claimed', terminal: read.terminal ?? null, 'progress.at': read['progress.at'] ?? null }
  await personOwningEveryTaskTheirProfilesMade()
    .label(taskId, { set: labelsOfLive(live), if: stillAsRead })
    .catch((error: { code?: string }) => {
      if (error.code !== STALE_HEARTBEAT) throw error
    })
}

export const heldBy = async (session: string): Promise<Held[]> =>
  Promise.all(
    (await heldByAnyOf(profilesTheHookSessionMayHold(session))).map(async (t) => ({
      id: t.id,
      claimedAt: await lastClaimedAt(t, t.as),
      live: liveOfLabels(t.labels),
      keep: (live: Live) => keptOnlyWhileStillHeldAsRead(t.id, t.labels, live),
    })),
  )

const renew = async (argv: string[]): Promise<number> => {
  const { values } = parseArgs({ args: argv, options: { session: { type: 'string' }, json: { type: 'boolean' } } })
  const held = await heldByAnyOf(values.session ? profilesTheHookSessionMayHold(values.session) : [profile()])
  let lastFailureWhileEveryClaimStillGetsItsRenewal = 0
  for (const { id, as } of held) {
    lastFailureWhileEveryClaimStillGetsItsRenewal =
      (await cliWhoseClaimsTheRenewHookFinds(['tasks', 'renew', id, '--as', as, '--lease', LEASE, ...(values.json ? ['--json'] : [])])) || lastFailureWhileEveryClaimStillGetsItsRenewal
  }
  return lastFailureWhileEveryClaimStillGetsItsRenewal
}

const ALIASES: Record<string, Alias> = { create, block, list, show, claim, close }

const LEFT_TO_THE_BOARDS_CLI = undefined

export async function run(argv: string[]): Promise<number | undefined> {
  const [word, ...rest] = argv
  if (word === 'renew') return orRefusal(rest, () => renew(rest))
  if (word === undefined || !Object.hasOwn(ALIASES, word)) return LEFT_TO_THE_BOARDS_CLI
  return orRefusal(rest, () => ALIASES[word]!(rest).then(() => 0))
}
