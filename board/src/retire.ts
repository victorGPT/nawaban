import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { realpath } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { parseArgs, promisify } from 'node:util'
import { board, type MessageView } from '@vercel/board'
import { accountElseNull } from './github-account.ts'
import { mainCheckoutRealPathOf, msOf, REDISPATCH_SUFFIX, removedWorktreeOf, stdoutOrNullOnFailure, terminalOf, workerProfileOf, type Terminal } from './dispatch.ts'
import { all, everyReplyOf, key, live, profile, resolve, state } from './tasks.ts'
import { answer, EXIT, Refused, type Said } from './said.ts'
import { boardDirAsConfiguredWhenAsked } from './server.ts'
import { boardKeptByServe, EVENTS_THAT_END_A_CLAIM } from './views.ts'

const exec = promisify(execFile)
const AGENT_PROGRAMS = ['claude', 'codex', 'agy']
const BRIEF_DISPATCH_STARTS_A_WORKER_WITH = /^(?:\/pstack:poteto-mode )?(?:Read .+ before anything else\.\n)?任务：([^\s（]+)/
const SITTING_AT_THE_PROMPT = ['done', 'idle']
const PROMPT_LINE = /^[\s│]*[❯›](?:\s(.*))?$/
const RULE_LINE = /^\s*[─━╌]{3,}/
const PLACEHOLDERS_AN_AGENT_DRAWS_IN_AN_EMPTY_BOX = ['Ask Codex to do anything']
const CLOSE_CONFIRM_TRIES = 30
const CLOSE_CONFIRM_PAUSE_MS = 500
const WAIT_LOOK_PAUSE_MS = 5_000

type Window = Terminal & { parent?: string | null; records?: Record<string, { state?: string }> | null }
type Open = { task: MessageView; dispatch: { terminal: string; at: string } | null }
type Surroundings = { root: string; windows: Window[]; open: Open[] }
type Verdict = { window: Window; kept: string | null; worktree: string | null; ticketsSettled: boolean }

const pause = (ms: number) => new Promise((wake) => setTimeout(wake, ms))
const git = (dir: string, ...args: string[]) => stdoutOrNullOnFailure('git', ['-C', dir, ...args])
const failureElseNull = (cmd: string, args: string[]) => exec(cmd, args).then(() => null, (error) => String(error.stderr || error.message).trim())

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

async function surroundings(root: string): Promise<Surroundings> {
  const [windows, open] = await Promise.all([liveWindows(), openTickets()])
  return { root, windows, open }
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

function upToAFooterSetOffByABlankLine(below: string[]): string[] {
  const lastText = below.findLastIndex((l) => l.trim())
  const footerStarts = below.slice(0, lastText + 1).findLastIndex((l) => !l.trim()) + 1
  return footerStarts > 0 ? below.slice(0, footerStarts) : below.slice(0, lastText + 1)
}

async function draftElseNull(address: string): Promise<string | null> {
  const screen = await stdoutOrNullOnFailure('hc', ['read', address])
  const lines = screen?.split('\n') ?? []
  const at = lines.findLastIndex((l) => PROMPT_LINE.test(l))
  if (at < 0) return '看不到输入框，认不出有没有草稿'
  const first = PROMPT_LINE.exec(lines[at]!)![1] ?? ''
  const below = lines.slice(at + 1)
  const boxEnds = below.findIndex((l) => RULE_LINE.test(l))
  const inTheBox = boxEnds < 0 ? upToAFooterSetOffByABlankLine(below) : below.slice(0, boxEnds)
  const typed = [first, ...inTheBox].join('\n').replaceAll('│', '').trim()
  return typed && !PLACEHOLDERS_AN_AGENT_DRAWS_IN_AN_EMPTY_BOX.includes(typed) ? `输入框里有字：${typed.split('\n')[0]!.slice(0, 40)}` : null
}

async function notPushedElseNull(worktree: string, root: string): Promise<string | null> {
  const ahead = await git(worktree, 'log', 'HEAD', '--not', '--remotes', '--format=%h')
  if (ahead === null) return '读不到提交有没有推'
  if (!ahead.trim()) return null
  const branch = (await git(worktree, 'rev-parse', '--abbrev-ref', 'HEAD'))?.trim()
  const head = (await git(worktree, 'rev-parse', 'HEAD'))?.trim()
  for (const pushedTo of branch && branch !== 'HEAD' ? new Set([branch, branch.replace(REDISPATCH_SUFFIX, '')]) : []) {
    const merged = await headOfTheMergedPullRequestFrom(root, pushedTo)
    if (merged && (merged === head || (await failureElseNull('git', ['-C', worktree, 'merge-base', '--is-ancestor', 'HEAD', merged])) === null)) return null
  }
  return `有没推的提交：${ahead.trim().split('\n').join(' ')}`
}

async function headOfTheMergedPullRequestFrom(root: string, branch: string): Promise<string | null> {
  const account = await accountElseNull(root)
  const token = account && (await stdoutOrNullOnFailure('gh', ['auth', 'token', '--user', account]))?.trim()
  if (account && !token) return null
  try {
    const { stdout } = await exec('gh', ['pr', 'list', '--head', branch, '--state', 'merged', '--limit', '1', '--json', 'headRefOid', '--jq', '.[0].headRefOid'], { cwd: root, env: token ? { ...process.env, GH_TOKEN: token } : process.env })
    return stdout.trim() || null
  } catch {
    return null
  }
}

async function worktreeNotDisposableElseNull(worktree: string, root: string): Promise<string | null> {
  const status = await git(worktree, 'status', '--porcelain')
  if (status === null) return '读不到有没有没提交的改动'
  return status.trim() ? '有没提交的改动' : notPushedElseNull(worktree, root)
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
  const keep = (kept: string, worktree: string | null = null, ticketsSettled = false): Verdict => ({ window, kept, worktree, ticketsSettled })
  if (!full || window.state !== 'live') return keep('不是在跑的终端，或者 hc 读不到它')
  if (window.labels?.role === 'orchestrator') return keep('编排者')
  if (address === process.env.HC_TERMINAL_ID) return keep('是跑这条命令的终端')
  if (!agentStartedBy(window.argv)) return keep(`不是 worker：它跑的是 ${basename(window.argv?.[0] ?? '?')}`)
  const place = await worktreeOf(window, s.root)
  if (!place) return keep(`不是 worker：不在 ${basename(s.root)} 的 worktree 里`)
  const { worktree } = place
  if (!briefedTicketOf(window) && !inTheWorktreeDispatchNamedAfterIt(window, s.root)) return keep('不是 worker：不是 dispatch 起的', worktree)
  const unsettled = await ticketNotSettledElseNull(window, s.open)
  if (unsettled) return keep(unsettled, worktree)
  const settled = (kept: string) => keep(kept, worktree, true)
  const status = window.status?.state
  if (status === 'working') return settled('在跑')
  if (!status) return settled('没报状态')
  if (!SITTING_AT_THE_PROMPT.includes(status)) return settled(`状态是 ${status}`)
  if (Object.values(window.records ?? {}).some((r) => r.state === 'working')) return settled('有后台任务在跑')
  const child = s.windows.find((x) => x.parent === address)
  if (child) return settled(`它起的 ${child.address} 还开着`)
  if (worktree) {
    for (const other of s.windows) {
      if (other.address !== address && (await sitsIn(other, worktree))) return settled(`worktree 里还有别的终端 ${other.address}`)
    }
    const undisposable = await worktreeNotDisposableElseNull(worktree, s.root)
    if (undisposable) return settled(undisposable)
  }
  const draft = await draftElseNull(address)
  return draft ? settled(draft) : { window, kept: null, worktree, ticketsSettled: true }
}

async function ticketItsReasonGoesOn(v: Verdict): Promise<MessageView | null> {
  const branch = v.worktree && existsSync(v.worktree) ? (await git(v.worktree, 'rev-parse', '--abbrev-ref', 'HEAD'))?.trim().replace(/^wt\//, '').toUpperCase() : null
  for (const ref of [branch, briefedTicketOf(v.window), v.window.name?.toUpperCase()]) {
    const task = ref && ref !== 'HEAD' ? await resolve(ref).catch(() => null) : null
    if (task) return task
  }
  return null
}

async function noteOnce(task: MessageView | null, line: string) {
  if (!task) return
  if ((await everyReplyOf(task.id)).some((r) => r.text === line)) return
  await board().as(profile()).reply(task.id, line)
}

async function confirmedClosed(address: string): Promise<boolean> {
  for (let i = 0; i < CLOSE_CONFIRM_TRIES; i++) {
    const t = await terminalOf(address)
    if (t?.state && t.state !== 'live') return true
    await pause(CLOSE_CONFIRM_PAUSE_MS)
  }
  return false
}

async function closeThenRemoveElseWhyNot(v: Verdict, root: string): Promise<string | null> {
  const { address } = v.window
  const unkilled = await failureElseNull('hc', ['kill', address])
  if (unkilled) return `hc kill 失败：${unkilled}`
  if (!(await confirmedClosed(address))) return '发了 hc kill，窗口没确认关上'
  if (!v.worktree) return null
  const changed = await worktreeNotDisposableElseNull(v.worktree, root)
  if (changed) return `窗口已关，worktree ${v.worktree} 留着：${changed}`
  const unremoved = await failureElseNull('git', ['-C', root, 'worktree', 'remove', v.worktree])
  return unremoved ? `窗口已关，worktree ${v.worktree} 没删成：${unremoved}` : null
}

async function verdictOnceItSettles(address: string, root: string, until: number): Promise<Verdict> {
  for (;;) {
    const v = await verdictOn(address, await surroundings(root))
    if (!v.kept || Date.now() >= until) return v
    await pause(Math.min(WAIT_LOOK_PAUSE_MS, until - Date.now()))
  }
}

const lineOf = (v: Verdict) =>
  `  ${v.window.address} ${v.window.name ?? '-'}：${v.kept ?? (v.worktree ? `关窗，删 ${v.worktree}` : '只关窗，worktree 已不在')}`

export function retire(argv: string[]): Promise<number> {
  return answer(argv, async (): Promise<Said> => {
    const { values, positionals } = parseArgs({ args: argv, allowPositionals: true, options: { yes: { type: 'boolean' }, wait: { type: 'string', default: '0s' }, json: { type: 'boolean' } } })
    const root = await mainCheckoutRealPathOf(process.cwd())
    if (!root) throw new Refused('retire 要在 worker 所属的那个 git 仓库里跑')
    const waitMs = msOf(values.wait)
    const addresses = positionals.length ? positionals : (await liveWindows()).map((w) => w.address)
    const verdicts: Verdict[] = []
    const allWaitUntil = Date.now() + waitMs
    if (waitMs) for (const a of addresses) verdicts.push(await verdictOnceItSettles(a, root, allWaitUntil))
    else {
      const s = await surroundings(root)
      for (const a of addresses) verdicts.push(await verdictOn(a, s))
    }
    const leaving = verdicts.filter((v) => !v.kept)
    const kept = verdicts.filter((v) => v.kept)
    const table = [`${values.yes ? '收' : '将收'} ${leaving.length} 个${leaving.length ? '：' : ''}`, ...leaving.map(lineOf), `不收 ${kept.length} 个${kept.length ? '：' : ''}`, ...kept.map(lineOf)]
    const listed = { retire: leaving.map((v) => ({ terminal: v.window.address, worktree: v.worktree })), kept: kept.map((v) => ({ terminal: v.window.address, reason: v.kept })) }
    if (!values.yes) return { shown: [...table, leaving.length ? '要收加 --yes' : ''].filter(Boolean).join('\n'), json: listed }
    for (const v of kept.filter((k) => k.ticketsSettled || positionals.length)) await noteOnce(await ticketItsReasonGoesOn(v), `retire: 没收 ${v.window.address} — ${v.kept}`)
    for (const v of leaving) await retireOne(v, root)
    return { shown: table.join('\n'), json: listed }
  })
}

async function retireOne(before: Verdict, root: string) {
  const { address } = before.window
  const v = await verdictOn(address, await surroundings(root))
  if (v.kept) throw new Refused(`${address} 没收，后面的也没动：刚变成${v.kept}`)
  const task = await ticketItsReasonGoesOn(v)
  const why = await closeThenRemoveElseWhyNot(v, root)
  await noteOnce(task, why ? `retire: 没收 ${address} — ${why}` : `retire: 收了 ${address}，${v.worktree ? 'worktree 已删' : 'worktree 早已不在'}`)
  if (why) throw new Refused(`${address} ${why}。后面的没动`, EXIT.refused, '查清再跑 nawaban retire')
}
