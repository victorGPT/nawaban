import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { realpath } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { parseArgs, promisify } from 'node:util'
import { board, type MessageView } from '@vercel/board'
import { accountElseNull } from './github-account.ts'
import { mainCheckoutRealPathOf, msOf, principalOfThisBoardToken, REDISPATCH_SUFFIX, removedWorktreeOf, stdoutOrNullOnFailure, terminalOf, ticketOfTheWorktreeNamed, workerProfileOf, type Terminal } from './dispatch.ts'
import { all, everyReplyOf, key, live, profile, resolve, state } from './tasks.ts'
import { answer, EXIT, Refused, type Said } from './said.ts'
import { typedInTheBoxOf } from './input-box.ts'
import { assigneesOf } from './github-push.ts'
import { copyElseWhyNot, ignoredFilesNotMadeAgainElseNullUnread, named, notCopied } from './keep-files.ts'
import { gaveUpOn, owedIn, rememberOwed, RETIRE_OFF_FILE, retiringByItselfIsOff, type Owed } from './owed.ts'
import { boardDirAsConfiguredWhenAsked } from './server.ts'
import { boardKeptByServe, EVENTS_THAT_END_A_CLAIM } from './views.ts'

const exec = promisify(execFile)
const AGENT_PROGRAMS = ['claude', 'codex', 'agy']
const BRIEF_DISPATCH_STARTS_A_WORKER_WITH = /^(?:\/pstack:poteto-mode )?(?:Read .+ before anything else\.\n)?任务：([^\s（]+)/
const SITTING_AT_THE_PROMPT = ['done', 'idle']
const CLOSE_CONFIRM_TRIES = 30
const CLOSE_CONFIRM_PAUSE_MS = 500
const RETRY_PAUSES_MS = [1_000, 2_000, 4_000, 8_000, 16_000]
const LONGEST_RETRY_PAUSE_MS = 30_000
const ONE_BOARD_REQUEST_AT_MOST_MS = 20_000
const ALL_BOARD_REQUESTS_PAST_THE_WAIT_AT_MOST_MS = 5 * 60_000
const ONE_COMMAND_AT_MOST_MS = 60_000
const EVERY_PROCESS_LISTED_AT_MOST_BYTES = 16 * 1024 * 1024
const A_CLOSED_WINDOWS_PROCESSES_END_WITHIN_MS = 15_000
const EVERY_PULL_REQUEST_AT_MOST = 10_000
const EVERY_PULL_REQUEST_LISTED_WITHIN_MS = 4 * 60_000
const EVERY_PULL_REQUEST_LISTED_AT_MOST_BYTES = 16 * 1024 * 1024
const NOT_AN_ANCESTOR = 1
const CLOSED_FOR_GOOD = ['completed', 'canceled']

type Window = Terminal & { pid?: number; parent?: string | null; records?: Record<string, { state?: string }> | null }
type Open = { task: MessageView; dispatch: { terminal: string; at: string } | null }
type Surroundings = { root: string; windows: Window[]; open: Open[]; discardDraft: boolean }
type Reason = { why: string; mayPass: boolean; onlyIgnoredFiles?: true }
type Standing = 'notAWorker' | 'holdsTickets' | 'settled'
type Verdict = { window: Window; kept: Reason | null; worktree: string | null; standing: Standing; leaves?: string }

const lasting = (why: string): Reason => ({ why, mayPass: false })
const passing = (why: string): Reason => ({ why, mayPass: true })

const UNREAD = Symbol('gh did not answer')
const pause = (ms: number) => new Promise((wake) => setTimeout(wake, ms))
const git = (dir: string, ...args: string[]) => stdoutOrNullOnFailure('git', ['-C', dir, ...args])
const failureElseNull = (cmd: string, args: string[]) => exec(cmd, args, { timeout: ONE_COMMAND_AT_MOST_MS }).then(() => null, (error) => String(error.stderr || error.message).trim())

async function liveWindows(): Promise<Window[]> {
  const listed = await stdoutOrNullOnFailure('hc', ['ls', '--json'])
  if (listed === null) throw new Refused('hc ls 读不到，什么都没收')
  const live = (JSON.parse(listed).terminals as Window[]).filter((t) => t.state === 'live')
  return Promise.all(live.map(async (t) => ({ ...t, ...(await terminalOf(t.address)) })))
}

async function openTickets(): Promise<Open[]> {
  const open = await all({ state: 'open' })
  const { columns } = await boardKeptByServe(board(), boardDirAsConfiguredWhenAsked())
  const dispatched = new Map((columns as { tasks: { thread?: string; dispatched?: Open['dispatch'] }[] }[]).flatMap((c) => c.tasks).map((t) => [t.thread, t.dispatched ?? null]))
  return open.map((task) => ({ task, dispatch: dispatched.get(task.id) ?? null }))
}

async function surroundings(root: string, discardDraft = false): Promise<Surroundings> {
  const [windows, open] = await Promise.all([liveWindows(), openTickets()])
  return { root, windows, open, discardDraft }
}

const agentStartedBy = (argv: string[] = []) => {
  const program = argv[0] === 'env' ? argv.slice(1).find((a) => !a.includes('=')) : argv[0]
  return program && AGENT_PROGRAMS.includes(basename(program)) ? basename(program) : null
}
const briefedTicketOf = (w: Window) => BRIEF_DISPATCH_STARTS_A_WORKER_WITH.exec(w.argv?.at(-1) ?? '')?.[1] ?? null
const inTheWorktreeDispatchNamedAfterIt = (w: Window, root: string) => !!w.name && w.cwd === join(dirname(root), `${basename(root)}-${w.name}`)

async function worktreeOf(w: Window, root: string): Promise<{ worktree: string | null } | null> {
  if (!w.cwd) return null
  if (removedWorktreeOf(root, w.cwd)) return { worktree: null }
  if (!existsSync(w.cwd) || (await mainCheckoutRealPathOf(w.cwd)) !== root) return null
  const top = (await git(w.cwd, 'rev-parse', '--show-toplevel'))?.trim()
  return top && (await realpath(top)) !== root ? { worktree: await realpath(top) } : null
}

async function draftElseNull(address: string, discardDraft: boolean): Promise<Reason | null> {
  const box = await typedInTheBoxOf(address)
  if (!box.seen) return passing('看不到输入框，认不出有没有草稿')
  if (!box.text || discardDraft) return null
  return lasting(`输入框里有字：${box.text.split('\n')[0]!.slice(0, 40)}（确认不要了：nawaban retire ${address} --yes --discard-draft）`)
}

type InMergedPullRequest = 'yes' | 'no' | 'unread'

async function inAMergedPullRequest(worktree: string, root: string): Promise<InMergedPullRequest> {
  const branch = (await git(worktree, 'rev-parse', '--abbrev-ref', 'HEAD'))?.trim()
  const head = (await git(worktree, 'rev-parse', 'HEAD'))?.trim()
  if (!branch || !head) return 'unread'
  for (const pushedTo of branch !== 'HEAD' ? new Set([branch, branch.replace(REDISPATCH_SUFFIX, '')]) : []) {
    const merged = await headOfTheMergedPullRequestFrom(root, pushedTo)
    if (merged === UNREAD) return 'unread'
    if (merged && (merged === head || (await failureElseNull('git', ['-C', worktree, 'merge-base', '--is-ancestor', 'HEAD', merged])) === null)) return 'yes'
  }
  return 'no'
}

async function notMergedElseNull(worktree: string, root: string): Promise<Reason | null> {
  const ahead = await git(worktree, 'log', 'HEAD', '--not', 'origin/main', '--format=%h')
  if (ahead === null) return passing('读不到提交合没合进 main')
  if (!ahead.trim()) return null
  const merged = await inAMergedPullRequest(worktree, root)
  return merged === 'yes' ? null : merged === 'unread' ? passing('读不到它的 PR 合没合') : lasting('PR 没合')
}

type Running = { pid: string; dir: string }

async function everyProcessElseNullUnread(): Promise<Running[] | null> {
  const listed = await exec('lsof', ['-a', '-d', 'cwd', '-Fpn'], { timeout: ONE_COMMAND_AT_MOST_MS, maxBuffer: EVERY_PROCESS_LISTED_AT_MOST_BYTES }).then((r) => r.stdout, (error) => (error.killed ? null : (error.stdout as string)))
  if (!listed) return null
  const running: Running[] = []
  let pid = ''
  for (const line of listed.split('\n')) {
    if (line.startsWith('p')) pid = line.slice(1)
    else if (line.startsWith('n')) running.push({ pid, dir: line.slice(1) })
  }
  return running
}

const pidsIn = (worktree: string, running: Running[]) => running.filter(({ dir }) => `${dir}/`.startsWith(`${worktree}/`)).map(({ pid }) => pid)

async function processInsideElseNull(worktree: string): Promise<Reason | null> {
  const running = await everyProcessElseNullUnread()
  if (!running) return passing('读不到有没有进程在里面')
  const [pid] = pidsIn(worktree, running)
  return pid ? passing(`里面有进程在跑：pid ${pid}`) : null
}

async function notPushedElseNull(worktree: string, root: string): Promise<Reason | null> {
  const ahead = await git(worktree, 'log', 'HEAD', '--not', '--remotes', '--format=%h')
  if (ahead === null) return passing('读不到提交有没有推')
  if (!ahead.trim()) return null
  const unpushed = `有没推的提交：${ahead.trim().split('\n').join(' ')}`
  const merged = await inAMergedPullRequest(worktree, root)
  if (merged === 'yes') return null
  if (merged === 'unread') return passing(`${unpushed}，读不到它的 PR 合没合`)
  return lasting(unpushed)
}

async function envOfGhElseNullUnread(root: string): Promise<NodeJS.ProcessEnv | null> {
  const account = await accountElseNull(root)
  const token = account && (await stdoutOrNullOnFailure('gh', ['auth', 'token', '--user', account]))?.trim()
  if (account && !token) return null
  return token ? { ...process.env, GH_TOKEN: token } : process.env
}

async function headOfTheMergedPullRequestFrom(root: string, branch: string): Promise<string | typeof UNREAD | null> {
  const env = await envOfGhElseNullUnread(root)
  if (!env) return UNREAD
  try {
    const { stdout } = await exec('gh', ['pr', 'list', '--head', branch, '--state', 'merged', '--limit', '1', '--json', 'headRefOid', '--jq', '.[0].headRefOid'], { cwd: root, timeout: ONE_COMMAND_AT_MOST_MS, env })
    return stdout.trim() || null
  } catch {
    return UNREAD
  }
}

async function worktreeNotDisposableElseNull(worktree: string, root: string): Promise<Reason | null> {
  const status = await git(worktree, 'status', '--porcelain')
  if (status === null) return passing('读不到有没有没提交的改动')
  return status.trim() ? lasting('有没提交的改动') : notPushedElseNull(worktree, root)
}

async function ignoredFilesElseNull(worktree: string, copiedTo: string | null): Promise<Reason | null> {
  const files = await ignoredFilesNotMadeAgainElseNullUnread(worktree)
  if (files === null) return passing('读不到有没有被忽略的文件')
  const atRisk = copiedTo ? await notCopied(worktree, copiedTo, files) : files
  if (!atRisk.length) return null
  return { ...lasting(`有被忽略、说不准还要不要的文件 ${atRisk.length} 个：${named(atRisk)}（拷走再删：nawaban retire --worktree ${worktree} --yes）`), onlyIgnoredFiles: true }
}

async function claimEndsSinceDispatch(o: Open): Promise<string | null> {
  let after = o.task.id
  let last: string | null = null
  for (;;) {
    const { events, cursor } = await board().as(null).poll({ channel: o.task.channel, after })
    for (const e of events) {
      const p = e.payload as { id?: string }
      if (p.id === o.task.id && EVENTS_THAT_END_A_CLAIM.has(e.type) && (!o.dispatch || e.createdAt >= o.dispatch.at)) last = e.type
    }
    if (cursor === after) return last
    after = cursor
  }
}

async function ticketNotSettledElseNull(w: Window, open: Open[]): Promise<string | null> {
  const as = workerProfileOf(w)
  const itsProfile = (actor: string | null | undefined) => !!as && actor?.split(/[+:]/).at(-1) === as
  const briefed = briefedTicketOf(w)
  for (const o of open) {
    const { task } = o
    const claim = live(task)
    const dispatchedToIt = o.dispatch ? o.dispatch.terminal === w.address : key(task) === briefed
    if (claim && (itsProfile(claim.actor) || task.labels.terminal === w.address)) return `还持 ${key(task)}`
    if (itsProfile(task.task?.for)) return `${key(task)} 排给它了`
    if (!dispatchedToIt) continue
    if (claim) {
      if (!as) return `${key(task)} 有人持着，认不出是不是它`
      continue
    }
    if (task.task?.for) continue
    if (state(task) === 'blocked') return `${key(task)} 在等决策者`
    if (task.task?.claim) return `${key(task)} 认领过期，没交还`
    const ended = await claimEndsSinceDispatch(o)
    if (ended !== 'task.released') return ended === null ? `${key(task)} 派给它还没认领` : `${key(task)} 没交还（最后一次：${ended}）`
  }
  return null
}

async function sitsIn(w: Window, worktree: string): Promise<boolean> {
  for (const dir of [w.cwd, w.foreground?.cwd]) {
    if (dir && existsSync(dir) && `${await realpath(dir)}/`.startsWith(`${worktree}/`)) return true
  }
  return false
}

async function verdictOn(named: string, s: Surroundings): Promise<Verdict> {
  const full = (await terminalOf(named)) as Window | null
  const address = full?.address ?? named
  const window: Window = { ...(s.windows.find((x) => x.address === address) ?? { address }), ...full }
  const keep = (kept: string | Reason, worktree: string | null = null, standing: Standing = 'notAWorker'): Verdict => ({ window, kept: typeof kept === 'string' ? lasting(kept) : kept, worktree, standing })
  if (!full && s.windows.some((x) => x.address === address || x.name === named)) return keep(passing('hc 读不到它'))
  if (!full || window.state !== 'live') return keep('不是在跑的终端')
  if (window.labels?.role === 'orchestrator') return keep('编排者')
  if (address === process.env.HC_TERMINAL_ID) return keep('是跑这条命令的终端')
  if (!agentStartedBy(window.argv)) return keep(`不是 worker：它跑的是 ${basename(window.argv?.[0] ?? '?')}`)
  const place = await worktreeOf(window, s.root)
  if (!place) return keep({ why: `不是 worker：不在 ${basename(s.root)} 的 worktree 里`, mayPass: inTheWorktreeDispatchNamedAfterIt(window, s.root) })
  const { worktree } = place
  if (!briefedTicketOf(window) && !inTheWorktreeDispatchNamedAfterIt(window, s.root)) return keep('不是 worker：不是 dispatch 起的', worktree)
  const unsettled = await ticketNotSettledElseNull(window, s.open)
  if (unsettled) return keep(unsettled, worktree, 'holdsTickets')
  const settled = (kept: Reason) => keep(kept, worktree, 'settled')
  const status = window.status?.state
  if (status === 'working') return settled(passing('在跑'))
  if (!status) return settled(passing('没报状态'))
  if (!SITTING_AT_THE_PROMPT.includes(status)) return settled(passing(`状态是 ${status}`))
  if (Object.values(window.records ?? {}).some((r) => r.state === 'working')) return settled(passing('有后台任务在跑'))
  const child = s.windows.find((x) => x.parent === address)
  if (child) return settled(passing(`它起的 ${child.address} 还开着`))
  if (worktree) {
    for (const other of s.windows) {
      if (other.address !== address && (await sitsIn(other, worktree))) return settled(passing(`worktree 里还有别的终端 ${other.address}`))
    }
    const undisposable = await worktreeNotDisposableElseNull(worktree, s.root)
    if (undisposable) return settled(undisposable)
  }
  const draft = await draftElseNull(address, s.discardDraft)
  if (draft) return settled(draft)
  const leaves = worktree ? (await ignoredFilesElseNull(worktree, null))?.why : undefined
  return { window, kept: null, worktree, standing: 'settled', leaves }
}

async function namesOfItsTicket(v: Verdict): Promise<string[]> {
  const branch = v.worktree && existsSync(v.worktree) ? (await git(v.worktree, 'rev-parse', '--abbrev-ref', 'HEAD'))?.trim().replace(/^wt\//, '') : null
  return [...new Set([branch, briefedTicketOf(v.window), v.window.name].filter((ref): ref is string => !!ref && ref !== 'HEAD'))]
}

async function ticketItsReasonGoesOn(v: Verdict): Promise<MessageView | null> {
  for (const name of await namesOfItsTicket(v)) {
    const task = await ticketOfTheWorktreeNamed(name)
    if (task) return task
  }
  return null
}

type Tickets = () => Promise<Map<string, MessageView>>

function everyTicketReadAtMostOnce(): Tickets {
  let read: ReturnType<Tickets> | undefined
  return () => (read ??= all({ state: 'all' }).then((tasks) => new Map(tasks.flatMap((t) => [[t.id, t], [key(t).toUpperCase(), t]] as const))))
}

async function itsTicket(v: Verdict, tickets: Tickets): Promise<MessageView | null> {
  const byName = await tickets()
  for (const name of await namesOfItsTicket(v)) {
    const task = byName.get(name.toUpperCase()) ?? byName.get(name.replace(REDISPATCH_SUFFIX, '').toUpperCase())
    if (task) return task
  }
  return null
}

async function noteOnce(task: MessageView | null, line: string) {
  if (!task) return
  try {
    if ((await everyReplyOf(task.id)).some((r) => r.text === line)) return
    await board().as(profile()).reply(task.id, line)
  } catch (error) {
    process.stderr.write(`${key(task)} 上没记成（${(error as Error).message}）：${line}\n`)
  }
}

async function confirmedClosed(address: string, until: number): Promise<boolean> {
  for (let i = 0; i < CLOSE_CONFIRM_TRIES || Date.now() < until; i++) {
    const t = await terminalOf(address)
    if (t?.state && t.state !== 'live') return true
    await pause(CLOSE_CONFIRM_PAUSE_MS)
  }
  return false
}

const pauseAfter = (tries: number, until: number) => pause(Math.max(0, Math.min(RETRY_PAUSES_MS[tries] ?? LONGEST_RETRY_PAUSE_MS, until - Date.now())))

async function worktreeLeftElseNull(worktree: string, root: string, ignoredFilesCopiedTo: string | null = null): Promise<Reason | null> {
  const left = (r: Reason): Reason => ({ ...r, why: `窗口已关，worktree ${worktree} ${r.why}` })
  const changed = await worktreeNotDisposableElseNull(worktree, root)
  if (changed) return left({ ...changed, why: `留着：${changed.why}` })
  const process = await processInsideElseNull(worktree)
  if (process) return left({ ...process, why: `留着：${process.why}` })
  const ignored = await ignoredFilesElseNull(worktree, ignoredFilesCopiedTo)
  if (ignored) return ignored
  const unremoved = await failureElseNull('git', ['-C', root, 'worktree', 'remove', worktree])
  return unremoved && existsSync(worktree) ? left(passing(`没删成：${unremoved}`)) : null
}

async function worktreeLeftOnceRetriedElseNull(worktree: string, root: string, until: number): Promise<Reason | null> {
  for (let tries = 0; ; tries++) {
    const lastTry = Date.now() >= until
    const left = await worktreeLeftElseNull(worktree, root)
    if (!left?.mayPass || lastTry) return left
    await pauseAfter(tries, until)
  }
}

async function closeThenRemoveElseWhyNot(v: Verdict, root: string, until: number): Promise<Reason | null> {
  const { address } = v.window
  const now = (await terminalOf(address)) as Window | null
  if (!now || now.pid !== v.window.pid) return passing('核过之后终端里换了进程')
  const unkilled = await failureElseNull('hc', ['kill', address])
  const stillOpen = unkilled && (await terminalOf(address))?.state !== 'finished'
  if (stillOpen) return passing(`hc kill 失败：${unkilled}`)
  if (!(await confirmedClosed(address, until))) return lasting('发了 hc kill，窗口没确认关上')
  if (!v.worktree) return null
  const left = await worktreeLeftOnceRetriedElseNull(v.worktree, root, Math.max(until, Date.now() + A_CLOSED_WINDOWS_PROCESSES_END_WITHIN_MS))
  return left && { ...left, mayPass: false }
}

const lineOf = (v: Verdict) =>
  `  ${v.window.address} ${v.window.name ?? '-'}：${v.kept?.why ?? (v.leaves ? `关窗，worktree 留着：${v.leaves}` : v.worktree ? `关窗，删 ${v.worktree}` : '只关窗，worktree 已不在')}`

function everyBoardRequestEndsBy(until: number) {
  const fetchOnce = globalThis.fetch
  const allOver = AbortSignal.timeout(until - Date.now() + ALL_BOARD_REQUESTS_PAST_THE_WAIT_AT_MOST_MS)
  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    const own = init?.signal ?? (input instanceof Request ? input.signal : null)
    return fetchOnce(input, { ...init, signal: AbortSignal.any([allOver, AbortSignal.timeout(ONE_BOARD_REQUEST_AT_MOST_MS), ...(own ? [own] : [])]) })
  }) as typeof fetch
}

type Round = { addresses: string[]; root: string; yes: boolean; discardDraft: boolean; lastTry: boolean; until: number }

async function verdictsOf({ addresses, root, discardDraft }: Round): Promise<Verdict[]> {
  const s = await surroundings(root, discardDraft)
  const verdicts: Verdict[] = []
  for (const a of addresses) verdicts.push(await verdictOn(a, s))
  return verdicts
}

async function actedOn(v: Verdict, r: Round): Promise<Verdict | null> {
  if (v.kept) return v.kept.mayPass && !r.lastTry ? null : v
  if (!r.yes) return v
  const retired = await retiredElseKept(v, r)
  if (!retired.kept) return retired
  if (retired.kept.mayPass && !r.lastTry) return null
  throw new Refused(`${v.window.address} ${retired.kept.why}。后面的没动`, EXIT.refused, '查清再跑 nawaban retire')
}

async function roundElseNullToRetry(r: Round): Promise<{ done: Verdict[]; again: string[] } | null> {
  const verdicts = await verdictsOf(r).catch((error) => {
    if (r.lastTry) throw error
    return null
  })
  if (!verdicts) return null
  const done: Verdict[] = []
  const again: string[] = []
  for (const v of verdicts) {
    const acted = await actedOn(v, r)
    if (acted) done.push(acted)
    else again.push(v.window.address)
  }
  return { done, again }
}

async function retriedUntil(all: string[], r: Pick<Round, 'root' | 'yes' | 'discardDraft' | 'until'>): Promise<Verdict[]> {
  const { until } = r
  const done: Verdict[] = []
  let addresses = all
  for (let tries = 0; addresses.length; tries++) {
    const lastTry = Date.now() >= until
    const round = await roundElseNullToRetry({ ...r, addresses, lastTry })
    if (round) {
      done.push(...round.done)
      addresses = round.again
    }
    if (addresses.length) await pauseAfter(tries, until)
  }
  return done
}

async function retiredElseKept(before: Verdict, r: Pick<Round, 'root' | 'discardDraft' | 'until'>): Promise<Verdict> {
  const { address } = before.window
  const v = await surroundings(r.root, r.discardDraft).then((s) => verdictOn(address, s), (error: Error) => ({ ...before, kept: passing(`看板读不到：${error.message}`) }))
  if (v.kept) return { ...v, kept: { ...v.kept, why: `没收：刚变成${v.kept.why}` } }
  const task = await ticketItsReasonGoesOn(v)
  const left = await closeThenRemoveElseWhyNot(v, r.root, r.until)
  const kept = left?.onlyIgnoredFiles ? null : left
  const leaves = left?.onlyIgnoredFiles ? left.why : undefined
  const retrying = kept?.mayPass && Date.now() < r.until
  if (!retrying) await noteOnce(task, kept ? `retire: 没收 ${address} — ${kept.why}` : `retire: 收了 ${address}，${leaves ? `worktree 留着：${leaves}` : v.worktree ? 'worktree 已删' : 'worktree 早已不在'}`)
  return { ...v, kept, leaves }
}

async function dispatchedWorktrees(root: string): Promise<string[]> {
  const listed = await git(root, 'worktree', 'list', '--porcelain', '-z')
  const paths = (listed ?? '').split('\0').flatMap((f) => (f.startsWith('worktree ') ? [f.slice('worktree '.length)] : []))
  const dispatched: string[] = []
  for (const listedPath of paths) {
    if (!existsSync(listedPath)) continue
    const path = await realpath(listedPath)
    if (dirname(path) === dirname(root) && basename(path).startsWith(`${basename(root)}-`)) dispatched.push(path)
  }
  return dispatched
}

async function dispatchedWorktreesNobodySitsIn(root: string, windows: Window[]): Promise<string[]> {
  const empty: string[] = []
  for (const path of await dispatchedWorktrees(root)) {
    const sits = await Promise.all(windows.map((w) => sitsIn(w, path)))
    if (!sits.includes(true)) empty.push(path)
  }
  return empty
}

async function notOursElseNull(task: MessageView, worktreeName: string, root: string): Promise<Reason | null> {
  const me = await principalOfThisBoardToken('认 worktree 是不是本机派的')
  const dispatchedHere = (await everyReplyOf(task.id)).some((r) => !r.deleted && r.by.principal === me && r.blocks.some((b) => b.schema === 'nawaban-dispatch' && (b.data as { worker: string }).worker === worktreeName))
  if (!dispatchedHere) return lasting(`没有本机派它的记录：${key(task)}`)
  const account = (await accountElseNull(root))?.toLowerCase()
  const others = assigneesOf(task).filter((login) => login.toLowerCase() !== account)
  if (others.length) return lasting(`票在别人名下：${key(task)} 归 ${others.join('、')}`)
  const openedOnGithubBy = task.author?.kind === 'external' ? task.author.handle : null
  return openedOnGithubBy && openedOnGithubBy.toLowerCase() !== account ? lasting(`票是别人开的：${key(task)} 由 ${openedOnGithubBy} 开`) : null
}

const verdictToSettle = (path: string, root: string): Verdict => ({ window: { address: path, name: basename(path).slice(basename(root).length + 1) }, kept: null, worktree: path, standing: 'settled' })

const closedForGood = (task: MessageView) => CLOSED_FOR_GOOD.includes(task.task?.state ?? '')

async function windowlessVerdictElseNullWhileItsTicketIsOpen(path: string, root: string, tickets: Tickets, ignoredFilesWillBeCopied = false): Promise<Verdict | null> {
  const v = verdictToSettle(path, root)
  const task = await itsTicket(v, tickets)
  if (task && !closedForGood(task)) return null
  const kept = task ? ((await worktreeNotDisposableElseNull(path, root)) ?? (await notMergedElseNull(path, root)) ?? (await notOursElseNull(task, v.window.name!, root)) ?? (ignoredFilesWillBeCopied ? null : await ignoredFilesElseNull(path, null)) ?? (await processInsideElseNull(path))) : lasting('认不出它的票，核不了关没关')
  return { ...v, kept }
}

async function removedWindowlessElseWhyNot(v: Verdict, root: string, ignoredFilesCopiedTo: string | null = null): Promise<Reason | null> {
  const stillNobody = (await dispatchedWorktreesNobodySitsIn(root, await liveWindows())).includes(v.worktree!)
  if (!stillNobody) return passing('刚有终端进去')
  const left = await worktreeLeftElseNull(v.worktree!, root, ignoredFilesCopiedTo)
  if (!left) await noteOnce(await ticketItsReasonGoesOn(v), `retire: 删了没窗口的 worktree ${v.worktree}${ignoredFilesCopiedTo ? `，被忽略的文件拷到 ${ignoredFilesCopiedTo}` : ''}`)
  return left
}

async function windowlessVerdicts(paths: string[], root: string, yes: boolean, tickets = everyTicketReadAtMostOnce(), toldToStop = () => false): Promise<Verdict[]> {
  const verdicts: Verdict[] = []
  for (const path of paths) {
    if (toldToStop()) break
    const v = await windowlessVerdictElseNullWhileItsTicketIsOpen(path, root, tickets)
    if (v) verdicts.push(yes && !v.kept ? { ...v, kept: await removedWindowlessElseWhyNot(v, root) } : v)
  }
  return verdicts
}

async function dueElseNull(v: Verdict, root: string, tickets: Tickets): Promise<Verdict | null> {
  if (v.standing === 'notAWorker') return null
  const task = await itsTicket(v, tickets)
  if (!task || !closedForGood(task)) return null
  return v.kept || !v.worktree ? v : { ...v, kept: await notMergedElseNull(v.worktree, root) }
}

async function dueVerdicts(windows: Window[], s: Surroundings, yes: boolean, tickets: Tickets, toldToStop: () => boolean): Promise<Verdict[]> {
  const verdicts: Verdict[] = []
  for (const w of windows) {
    if (toldToStop()) break
    const v = await dueElseNull(await verdictOn(w.address, s), s.root, tickets)
    if (v) verdicts.push(yes && !v.kept ? await retiredElseKept(v, { root: s.root, discardDraft: false, until: Date.now() }) : v)
  }
  return verdicts
}

const worktreeItLeaves = (v: Verdict): Verdict[] =>
  v.kept || !v.leaves || !v.worktree ? [] : [{ ...v, window: { address: v.worktree, name: v.window.name }, kept: lasting(v.leaves), leaves: undefined }]

async function owedAfter(v: Verdict, before: Owed | undefined, yes: boolean): Promise<Owed> {
  const { why, mayPass } = v.kept!
  const sameReason = before?.reason === why
  if (yes && !sameReason && !mayPass) await noteOnce(await ticketItsReasonGoesOn(v), `retire: 没收 ${v.window.address} — ${why}`)
  return { at: v.window.address, name: v.window.name ?? null, reason: why, since: before?.since ?? Date.now(), tries: sameReason ? before.tries + 1 : 1 }
}

async function retireDue(root: string, yes: boolean): Promise<Said> {
  const dir = boardDirAsConfiguredWhenAsked()
  const toldToStop = () => yes && retiringByItselfIsOff(dir)
  if (toldToStop()) return { shown: `自动收关着，什么都没收：删掉 ${join(dir, RETIRE_OFF_FILE)} 就再开`, json: { retired: [], owed: [], off: true } }
  const before = new Map((await owedIn(dir, root)).items.map((o) => [o.at, o]))
  const windows = await liveWindows()
  const inWorktrees = windows.filter((w) => w.cwd?.startsWith(`${root}-`))
  const paths = await dispatchedWorktreesNobodySitsIn(root, windows)
  const gaveUp = (at: string) => gaveUpOn(before.get(at))
  const tried = inWorktrees.filter((w) => !gaveUp(w.address))
  const s: Surroundings | null = tried.length ? { root, windows, open: await openTickets(), discardDraft: false } : null
  const tickets = everyTicketReadAtMostOnce()
  const verdicts = [...(s ? await dueVerdicts(tried, s, yes, tickets, toldToStop) : []), ...(await windowlessVerdicts(paths.filter((p) => !gaveUp(p)), root, yes, tickets, toldToStop))]
  const owed = [...inWorktrees.map((w) => w.address), ...paths].filter(gaveUp).map((at) => before.get(at)!)
  for (const v of verdicts.flatMap((v) => (v.kept ? [v] : worktreeItLeaves(v)))) owed.push(await owedAfter(v, before.get(v.window.address), yes))
  if (yes && !toldToStop()) await rememberOwed(dir, root, owed)
  const gone = verdicts.filter((v) => !v.kept)
  return { shown: [...(gone.length ? [`${yes ? '收了' : '将收'} ${gone.length} 个：`, ...gone.map(lineOf)] : []), ...(owed.length ? [`该收没收 ${owed.length} 个：`, ...owed.map((o) => `  ${o.at} ${o.name ?? '-'}：${o.reason}`)] : [])].join('\n'), json: { retired: gone.map((v) => v.window.address), owed } }
}

async function retireNamedWorktree(named: string, root: string, yes: boolean): Promise<Said> {
  const path = await realpath(named).catch(() => named)
  const refused = (why: string) => new Refused(`${path} ${why}，没删`)
  if (!(await dispatchedWorktreesNobodySitsIn(root, await liveWindows())).includes(path)) throw refused(`不是 ${basename(root)} 派出的 worktree，或者还有终端在里面`)
  const v = await windowlessVerdictElseNullWhileItsTicketIsOpen(path, root, everyTicketReadAtMostOnce(), true)
  if (!v) throw refused('的票没关')
  if (v.kept) throw refused(v.kept.why)
  const files = await ignoredFilesNotMadeAgainElseNullUnread(path)
  if (files === null) throw refused('读不到有没有被忽略的文件')
  const to = join(dirname(boardDirAsConfiguredWhenAsked()), 'retire-before', key((await ticketItsReasonGoesOn(v))!), basename(path))
  const json = { worktree: path, copiedTo: to, files }
  if (!yes) return { shown: `将拷 ${files.length} 个到 ${to}：${files.join('、')}\n再删 ${path}。要做加 --yes`, json }
  const uncopied = files.length ? await copyElseWhyNot(path, to, files) : null
  if (uncopied) throw refused(uncopied)
  const left = await removedWindowlessElseWhyNot(v, root, files.length ? to : null)
  if (left) throw refused(left.why)
  return { done: `删了 ${path}，${files.length} 个被忽略的文件在 ${to}`, json }
}

type PullRequest = { number: number; state: 'OPEN' | 'CLOSED' | 'MERGED'; headRefOid: string; headRefName: string }
type Unticketed = { path: string; branch: string | null; head: string | null; pr: number | null; inMain: boolean | null; dirty: string[] | null; ignored: string[] | null; pids: string[] | null; unmatched: string | null }

async function everyPullRequestElseNullUnread(root: string): Promise<PullRequest[] | null> {
  const env = await envOfGhElseNullUnread(root)
  if (!env) return null
  try {
    const { stdout } = await exec('gh', ['pr', 'list', '--state', 'all', '--limit', String(EVERY_PULL_REQUEST_AT_MOST), '--json', 'number,state,headRefOid,headRefName'], { cwd: root, timeout: EVERY_PULL_REQUEST_LISTED_WITHIN_MS, maxBuffer: EVERY_PULL_REQUEST_LISTED_AT_MOST_BYTES, env })
    const listed = JSON.parse(stdout) as PullRequest[]
    return listed.length < EVERY_PULL_REQUEST_AT_MOST ? listed : null
  } catch {
    return null
  }
}

const inMainElseNullUnread = (worktree: string): Promise<boolean | null> =>
  exec('git', ['-C', worktree, 'merge-base', '--is-ancestor', 'HEAD', 'origin/main'], { timeout: ONE_COMMAND_AT_MOST_MS }).then(() => true, (error) => (error.code === NOT_AN_ANCESTOR ? false : null))

const PR_STANDS = { OPEN: '开着', CLOSED: '关了没合', MERGED: '合了' }

function whyUnmatched(branch: string | null, head: string | null, inMain: boolean | null, pulls: PullRequest[] | null): string {
  if (!head) return '读不到 HEAD'
  const main = inMain === null ? '读不到 origin/main 有没有它' : 'origin/main 里没有它'
  if (!pulls) return `读不到 PR，${main}`
  const ofHead = pulls.filter((p) => p.headRefOid === head)
  if (ofHead.length) return `${main}，HEAD 是 PR ${ofHead.map((p) => `#${p.number} 的 head，它${PR_STANDS[p.state]}`).join('、')}`
  const ofBranch = branch ? pulls.filter((p) => p.headRefName === branch) : []
  if (ofBranch.length) return `${main}，这个分支的 PR ${ofBranch.map((p) => `#${p.number} ${PR_STANDS[p.state]}，head 是 ${p.headRefOid.slice(0, 7)}`).join('、')}`
  return `${main}，${branch ? '没有从这个分支开的 PR' : '游离 HEAD，没有 PR 的 head 是它'}`
}

async function unticketedAt(path: string, pulls: PullRequest[] | null, running: Running[] | null): Promise<Unticketed> {
  const head = (await git(path, 'rev-parse', 'HEAD'))?.trim() ?? null
  const branch = (await git(path, 'symbolic-ref', '--short', '-q', 'HEAD'))?.trim() || null
  const inMain = await inMainElseNullUnread(path)
  const status = await git(path, 'status', '--porcelain', '-z', '--no-renames')
  const pr = pulls?.find((p) => p.state === 'MERGED' && p.headRefOid === head)?.number ?? null
  return {
    path,
    branch,
    head,
    pr,
    inMain,
    dirty: status === null ? null : status.split('\0').filter(Boolean).map((entry) => entry.slice(3)),
    ignored: await ignoredFilesNotMadeAgainElseNullUnread(path),
    pids: running && pidsIn(path, running),
    unmatched: pr !== null || inMain ? null : whyUnmatched(branch, head, inMain, pulls),
  }
}

const unreadOr = <T>(read: T | null, say: (it: T) => string) => (read === null ? '读不到' : say(read))

const unticketedLine = (u: Unticketed) =>
  [
    `  ${u.path}：分支 ${u.branch ?? '无（游离）'}`,
    `HEAD ${unreadOr(u.head, (h) => h.slice(0, 7))}`,
    `已合 PR ${u.pr === null ? '无' : `#${u.pr}`}`,
    `在 origin/main 里 ${unreadOr(u.inMain, (is) => (is ? '是' : '否'))}`,
    `工作树 ${unreadOr(u.dirty, (d) => (d.length ? `有改动 ${d.length} 个：${named(d)}` : '干净'))}`,
    `忽略文件 ${unreadOr(u.ignored, (files) => (files.length ? `${files.length} 个：${files.join('、')}` : '无'))}`,
    `进程 ${unreadOr(u.pids, (p) => (p.length ? `pid ${p.join('、')}` : '无'))}`,
    ...(u.unmatched ? [`原因 ${u.unmatched}`] : []),
  ].join('；')

async function listUnticketed(root: string): Promise<Said> {
  const tickets = everyTicketReadAtMostOnce()
  const paths: string[] = []
  for (const path of await dispatchedWorktrees(root)) if (!(await itsTicket(verdictToSettle(path, root), tickets))) paths.push(path)
  const pulls = paths.length ? await everyPullRequestElseNullUnread(root) : []
  const running = await everyProcessElseNullUnread()
  const unticketed: Unticketed[] = []
  for (const path of paths) unticketed.push(await unticketedAt(path, pulls, running))
  const matched = unticketed.filter((u) => !u.unmatched)
  const unmatched = unticketed.filter((u) => u.unmatched)
  return {
    shown: [`认不出票的 worktree ${unticketed.length} 个，只列不删`, `对上 ${matched.length} 个：`, ...matched.map(unticketedLine), `对不上 ${unmatched.length} 个：`, ...unmatched.map(unticketedLine)].join('\n'),
    json: { unticketed },
  }
}

const asListed = (v: Verdict) => (v.kept ? { terminal: v.window.address, reason: v.kept.why } : { terminal: v.window.address, worktree: v.worktree, ...(v.leaves ? { leaves: v.leaves } : {}) })

export function retire(argv: string[]): Promise<number> {
  return answer(argv, async (): Promise<Said> => {
    const { values, positionals } = parseArgs({ args: argv, allowPositionals: true, options: { yes: { type: 'boolean' }, wait: { type: 'string', default: '0s' }, due: { type: 'boolean' }, worktree: { type: 'string' }, unticketed: { type: 'boolean' }, 'discard-draft': { type: 'boolean' }, json: { type: 'boolean' } } })
    const discardDraft = !!values['discard-draft']
    const yes = !!values.yes
    if (discardDraft && !positionals.length) throw new Refused('--discard-draft 要点名终端：nawaban retire <终端> --yes --discard-draft', EXIT.misused)
    if (values.due && positionals.length) throw new Refused('--due 自己找该收的，不点名', EXIT.misused)
    if (values.worktree !== undefined && (positionals.length || values.due || discardDraft)) throw new Refused('--worktree 只点名一个没窗口的 worktree，不和终端、--due、--discard-draft 一起用', EXIT.misused)
    if (values.unticketed && (positionals.length || yes || values.due || values.worktree !== undefined || discardDraft)) throw new Refused('--unticketed 只列不删，只和 --json 一起用', EXIT.misused)
    const until = Date.now() + msOf(values.wait)
    everyBoardRequestEndsBy(until)
    const root = await mainCheckoutRealPathOf(process.cwd())
    if (!root) throw new Refused('retire 要在 worker 所属的那个 git 仓库里跑')
    if (values.unticketed) return listUnticketed(root)
    if (values.due) return retireDue(root, yes)
    if (values.worktree !== undefined) return retireNamedWorktree(values.worktree, root, yes)
    const addresses = positionals.length ? positionals : (await liveWindows()).map((w) => w.address)
    const verdicts = await retriedUntil(addresses, { root, yes, discardDraft, until })
    const windowless = positionals.length ? [] : await windowlessVerdicts(await dispatchedWorktreesNobodySitsIn(root, await liveWindows()), root, yes)
    const leaving = verdicts.filter((v) => !v.kept)
    const kept = verdicts.filter((v) => v.kept)
    const table = [
      `${yes ? '收了' : '将收'} ${leaving.length} 个${leaving.length ? '：' : ''}`,
      ...leaving.map(lineOf),
      `不收 ${kept.length} 个${kept.length ? '：' : ''}`,
      ...kept.map(lineOf),
      ...(windowless.length ? [`没窗口的 worktree ${windowless.length} 个：`, ...windowless.map((v) => (v.kept ? lineOf(v) : `  ${v.worktree}：${yes ? '删了' : '将删'}`))] : []),
    ]
    const listed = { retire: leaving.map(asListed), kept: kept.map(asListed), worktrees: windowless.map(asListed) }
    if (!yes) return { shown: [...table, leaving.length || windowless.some((v) => !v.kept) ? '要收加 --yes' : ''].filter(Boolean).join('\n'), json: listed }
    for (const v of kept.filter((k) => k.standing === 'settled' || positionals.length)) await noteOnce(await ticketItsReasonGoesOn(v), `retire: 没收 ${v.window.address} — ${v.kept!.why}`)
    return { shown: table.join('\n'), json: listed }
  })
}
