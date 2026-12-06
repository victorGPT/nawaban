import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { realpath } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { parseArgs, promisify } from 'node:util'
import { block, board, type MessageView } from '@vercel/board'
import { accountElseNull } from './github-account.ts'
import { assigneesOf } from './github-push.ts'
import { ticketOfTheWorktreeNamed } from './dispatch.ts'
import { typedInTheBoxOf } from './input-box.ts'
import { ignoredFilesNotMadeAgainElseNullUnread, named } from './keep-files.ts'
import { RETIRE_OFF_FILE, retiringByItselfIsOff } from './owed.ts'
import { reposReadOnEveryUseSoEditsNeedNoRestart } from './repos.ts'
import { answer, EXIT, Refused, upstreamAnswer, type Said } from './said.ts'
import { lastDispatchOf, liveTerminalsElseNullUnread, SITTING_AT_THE_PROMPT, terminalOf, workerProfileOf, type Terminal } from './terminals.ts'
import { all, closeDone, everyReplyOf, forgetTheClaimOf, key, live, profile, resolve } from './tasks.ts'
import { boardDirAsConfiguredWhenAsked, mainCheckoutRealPathOf, stdoutOrNullOnFailure } from './host.ts'

const exec = promisify(execFile)
const USAGE = '用法：nawaban retire --native [--json]'
const WORKER_BRANCH = 'refs/heads/wt/'
const ENDED_FOR_GOOD = ['completed', 'canceled']
const ONE_COMMAND_AT_MOST_MS = 60_000
const A_KILLED_WINDOW_CLOSES_WITHIN_MS = 15_000
const CLOSE_CONFIRM_PAUSE_MS = 500
const NOT_AN_ANCESTOR = 1

type Worktree = { root: string; path: string; name: string }
type MergedPullRequest = { number: number; url: string; headRefOid: string }

async function closedWithItsLinkElseWhyNot(task: MessageView, pr: Pick<MergedPullRequest, 'number' | 'url'>): Promise<string | null> {
  try {
    const linked = (await everyReplyOf(task.id)).some((r) => r.blocks.some((b) => b.schema === 'nawaban-link' && (b.data as { ref?: string }).ref === pr.url))
    if (!linked) await board().as(profile()).reply(task.id, block('nawaban-link@1', { kind: 'pr', ref: pr.url }))
    if ((await resolve(task.id)).task?.state === 'completed') await forgetTheClaimOf(task.id)
    else await closeDone(task.id, `PR #${pr.number}`)
    return null
  } catch (error) {
    return `关票失败：${String((error as { stderr?: string }).stderr || (error as Error).message).trim()}`
  }
}
type Looked = { worktree: string; ticket: string | null; retired?: string; kept?: string; closed?: string }
type Round = { principal: string }

const git = (dir: string, ...args: string[]) => stdoutOrNullOnFailure('git', ['-C', dir, ...args])
const pause = (ms: number) => new Promise((wake) => setTimeout(wake, ms))

async function dispatchedWorktreesOf(root: string): Promise<Worktree[]> {
  const listed = await git(root, 'worktree', 'list', '--porcelain', '-z')
  if (listed === null) throw new Refused(`${root} 里 git worktree list 失败，什么都没收`)
  const found: Worktree[] = []
  for (const entry of listed.split('\0\0')) {
    const fields = entry.split('\0')
    const path = fields.find((f) => f.startsWith('worktree '))?.slice('worktree '.length)
    const name = fields.find((f) => f.startsWith(`branch ${WORKER_BRANCH}`))?.slice(`branch ${WORKER_BRANCH}`.length)
    if (path && name && existsSync(path) && (await realpath(path)) === join(dirname(root), `${basename(root)}-${name}`)) found.push({ root, path: await realpath(path), name })
  }
  return found
}

async function ghEnvElseNullUnread(root: string): Promise<NodeJS.ProcessEnv | null> {
  const account = await accountElseNull(root)
  const token = account && (await stdoutOrNullOnFailure('gh', ['auth', 'token', '--user', account]))?.trim()
  if (account && !token) return null
  return token ? { ...process.env, GH_TOKEN: token } : process.env
}

async function mergedPullRequestOf(w: Worktree): Promise<MergedPullRequest | null> {
  const env = await ghEnvElseNullUnread(w.root)
  const listed = env && (await exec('gh', ['pr', 'list', '--head', `wt/${w.name}`, '--state', 'merged', '--limit', '1', '--json', 'number,url,headRefOid'], { cwd: w.root, env, timeout: ONE_COMMAND_AT_MOST_MS }).then((r) => r.stdout, () => null))
  if (!listed) throw new Error('读不到它的 PR 合没合')
  return (JSON.parse(listed) as MergedPullRequest[])[0] ?? null
}

async function notOursElseNull(task: MessageView, w: Worktree, principal: string): Promise<string | null> {
  const dispatchedHere = (await everyReplyOf(task.id)).some((r) => !r.deleted && r.by.principal === principal && r.blocks.some((b) => b.schema === 'nawaban-dispatch' && (b.data as { worker: string }).worker === w.name))
  if (!dispatchedHere) return `没有本机派它的记录：${key(task)}`
  const account = (await accountElseNull(w.root))?.toLowerCase()
  const others = assigneesOf(task).filter((login) => login.toLowerCase() !== account)
  if (others.length) return `票在别人名下：${key(task)} 归 ${others.join('、')}`
  const openedOnGithubBy = task.author?.kind === 'external' ? task.author.handle : null
  return openedOnGithubBy && openedOnGithubBy.toLowerCase() !== account ? `票是别人开的：${key(task)} 由 ${openedOnGithubBy} 开` : null
}

async function workNotInThePullRequestElseNull(w: Worktree, pr: MergedPullRequest): Promise<string | null> {
  const status = await git(w.path, 'status', '--porcelain')
  if (status === null) return '读不到有没有没提交的改动'
  if (status.trim()) return '有没提交的改动'
  const inIt = await exec('git', ['-C', w.path, 'merge-base', '--is-ancestor', 'HEAD', pr.headRefOid], { timeout: ONE_COMMAND_AT_MOST_MS }).then(() => true, (error) => (error.code === NOT_AN_ANCESTOR ? false : null))
  if (inIt === null) return `本地没有 PR #${pr.number} 的 head ${pr.headRefOid.slice(0, 7)}，核不了提交合没合`
  return inIt ? null : `有 PR #${pr.number} 之外没合的提交`
}

async function ignoredFilesElseNull(w: Worktree, task: MessageView): Promise<string | null> {
  const files = await ignoredFilesNotMadeAgainElseNullUnread(w.path)
  if (files === null) return '读不到有没有被忽略的文件'
  return files.length ? `有被忽略、说不准还要不要的文件 ${files.length} 个：${named(files)}（拷到 retire-before/${key(task)}/ 再删：nawaban retire --worktree ${w.path} --yes）` : null
}

async function sitsIn(t: Terminal, path: string): Promise<boolean> {
  for (const dir of [t.cwd, t.foreground?.cwd]) if (dir && existsSync(dir) && `${await realpath(dir)}/`.startsWith(`${path}/`)) return true
  return false
}

async function liveWindowsElseNull(): Promise<Terminal[] | null> {
  const live = await liveTerminalsElseNullUnread()
  return live && Promise.all(live.map(async (t) => ({ ...t, ...(await terminalOf(t.address)) })))
}

async function windowsInside(w: Worktree, windows: Terminal[]): Promise<Terminal[]> {
  const inside: Terminal[] = []
  for (const t of windows) if (await sitsIn(t, w.path)) inside.push(t)
  return inside
}

async function windowBusyElseNull(t: Terminal, windows: Terminal[]): Promise<string | null> {
  if (t.address === process.env.HC_TERMINAL_ID) return `${t.address} 是跑这条命令的终端`
  if (t.labels?.role === 'orchestrator') return `${t.address} 是编排者`
  const status = t.status?.state
  if (status === 'working') return `${t.address} 在跑`
  if (!status) return `${t.address} 没报状态`
  if (!SITTING_AT_THE_PROMPT.includes(status)) return `${t.address} 状态是 ${status}`
  if (Object.values(t.records ?? {}).some((r) => r.state === 'working')) return `${t.address} 有后台任务在跑`
  const child = windows.find((x) => x.parent === t.address)
  if (child) return `${t.address} 起的 ${child.address} 还开着`
  const as = workerProfileOf(t)
  const itsProfile = (actor: string | null | undefined) => !!as && !!actor?.endsWith(`+${as}`)
  const holding = (await all({ state: 'open' })).find((o) => o.labels.terminal === t.address || itsProfile(live(o)?.actor) || itsProfile(o.task?.for))
  return holding ? `${t.address} 还持或排着 ${key(holding)}` : null
}

async function draftElseNull(t: Terminal): Promise<string | null> {
  const box = await typedInTheBoxOf(t.address)
  if (!box.seen) return `看不到 ${t.address} 的输入框，认不出有没有草稿`
  return box.text ? `${t.address} 输入框里有字：${box.text.split('\n')[0]!.slice(0, 40)}` : null
}

async function changedSinceTheLookElseNull(looked: Terminal): Promise<string | null> {
  const windows = await liveWindowsElseNull()
  const now = windows?.find((t) => t.address === looked.address)
  if (!windows || !now) return `核过之后读不到 ${looked.address}`
  if (now.pid !== looked.pid) return `${looked.address} 核过之后换了进程`
  return windowBusyElseNull(now, windows)
}

async function closedElseWhyNot(address: string): Promise<string | null> {
  const unkilled = await exec('hc', ['kill', address], { timeout: ONE_COMMAND_AT_MOST_MS }).then(() => null, (error) => String(error.stderr || error.message).trim())
  for (const until = Date.now() + A_KILLED_WINDOW_CLOSES_WITHIN_MS; Date.now() < until; await pause(CLOSE_CONFIRM_PAUSE_MS)) {
    const t = await terminalOf(address)
    if (t?.state && t.state !== 'live') return null
  }
  return unkilled ? `hc kill ${address} 失败：${unkilled}` : `发了 hc kill ${address}，窗口没确认关上`
}

async function processInsideElseNull(path: string): Promise<string | null> {
  const listed = await exec('lsof', ['-a', '-d', 'cwd', '-Fpn'], { timeout: ONE_COMMAND_AT_MOST_MS, maxBuffer: 16 * 1024 * 1024 }).then((r) => r.stdout, (error) => (error.killed ? null : (error.stdout as string) || null))
  if (!listed) return '读不到有没有进程在里面'
  let pid = ''
  for (const line of listed.split('\n')) {
    if (line.startsWith('p')) pid = line.slice(1)
    else if (line.startsWith('n') && `${line.slice(1)}/`.startsWith(`${path}/`)) return `里面有进程在跑：pid ${pid}`
  }
  return null
}

async function retiredElseWhyNot(w: Worktree, task: MessageView, pr: MergedPullRequest, round: Round, said: string[]): Promise<string | null> {
  const leftBehind = async () => (await workNotInThePullRequestElseNull(w, pr)) ?? (await ignoredFilesElseNull(w, task))
  const kept = await leftBehind()
  if (kept) return kept
  const windows = await liveWindowsElseNull()
  if (!windows) return 'hc ls 读不到'
  const inside = await windowsInside(w, windows)
  const mine = lastDispatchOf(await everyReplyOf(task.id))?.terminal
  const others = inside.filter((t) => t.address !== mine)
  if (others.length) return `worktree 里还有别的终端 ${others.map((t) => t.address).join('、')}`
  const window = inside.find((t) => t.address === mine)
  const busy = window && ((await windowBusyElseNull(window, windows)) ?? (await changedSinceTheLookElseNull(window)) ?? (await draftElseNull(window)))
  if (busy) return busy
  if (retiringByItselfIsOff(boardDirAsConfiguredWhenAsked())) return '收窗刚被关掉'
  if (window) {
    const open = await closedElseWhyNot(window.address)
    if (open) return open
    said.push(`关了 ${window.address}`)
  }
  const left = (await leftBehind()) ?? (await processInsideElseNull(w.path))
  if (left) return `窗口关了，worktree 留着：${left}`
  const unremoved = await exec('git', ['-C', w.root, 'worktree', 'remove', w.path], { timeout: ONE_COMMAND_AT_MOST_MS }).then(() => null, (error) => String(error.stderr || error.message).trim())
  if (unremoved && existsSync(w.path)) return `git worktree remove 没删成：${unremoved}`
  said.push(`删了 ${w.path}`)
  return null
}

async function noteOnce(task: MessageView, line: string) {
  if ((await everyReplyOf(task.id)).some((r) => r.text === line)) return
  await board().as(profile()).reply(task.id, line).catch((error) => process.stderr.write(`${key(task)} 上没记成（${(error as Error).message}）：${line}\n`))
}

async function closedAfterItsMergeElseWhyNot(task: MessageView, pr: MergedPullRequest): Promise<string | null> {
  if (ENDED_FOR_GOOD.includes(task.task?.state ?? '')) return null
  const kept = task.task?.for
  if (kept && !live(task) && !kept.endsWith(`+${profile()}`)) await upstreamAnswer(['tasks', 'assign', task.id, '--pool'])
  return closedWithItsLinkElseWhyNot(task, pr)
}

async function looked(w: Worktree, round: Round): Promise<Looked | null> {
  const task = await ticketOfTheWorktreeNamed(w.name)
  if (!task) return { worktree: w.path, ticket: null, kept: '认不出它的票' }
  const at = { worktree: w.path, ticket: key(task) }
  const pr = await mergedPullRequestOf(w).catch((error: Error) => error)
  if (pr instanceof Error) return { ...at, kept: pr.message }
  if (!pr) return null
  const notOurs = await notOursElseNull(task, w, round.principal)
  const unclosed = notOurs ? null : await closedAfterItsMergeElseWhyNot(task, pr).catch((error: Error) => `关票失败：${error.message}`)
  const closed = notOurs || unclosed || ENDED_FOR_GOOD.includes(task.task?.state ?? '') ? undefined : `补关 ${key(task)}：PR #${pr.number}`
  const said: string[] = []
  const why = notOurs ?? unclosed ?? (await retiredElseWhyNot(w, task, pr, round, said))
  await noteOnce(task, why ? `retire: 没收 ${w.path} — ${why}` : `retire: PR #${pr.number} 已合，${said.join('，')}`)
  return { ...at, ...(closed ? { closed } : {}), ...(why ? { kept: why } : { retired: said.join('，') }) }
}

const lineOf = (l: Looked) => `  ${l.worktree}${l.ticket ? `（${l.ticket}）` : ''}：${[l.closed, l.retired ?? `没收 — ${l.kept}`].filter(Boolean).join('；')}`

export function retireNatively(argv: string[]): Promise<number> {
  return answer(argv, async (): Promise<Said> => {
    try {
      parseArgs({ args: argv, options: { json: { type: 'boolean' } } })
    } catch {
      throw new Refused(USAGE, EXIT.misused)
    }
    const dir = boardDirAsConfiguredWhenAsked()
    if (retiringByItselfIsOff(dir)) return { shown: `收窗关着，什么都没收：删掉 ${join(dir, RETIRE_OFF_FILE)} 就再开`, json: { off: true, looked: [] } }
    if ((await liveTerminalsElseNullUnread()) === null) throw new Refused('hc ls 读不到，什么都没收')
    const { principal } = (await upstreamAnswer(['whoami'])) as { principal: string }
    const round: Round = { principal }
    const roots = new Set((await Promise.all(Object.values(await reposReadOnEveryUseSoEditsNeedNoRestart(dir)).map(mainCheckoutRealPathOf))).filter((root): root is string => !!root))
    const all: Looked[] = []
    for (const root of roots) {
      for (const w of await dispatchedWorktreesOf(root)) {
        if (retiringByItselfIsOff(dir)) break
        const l = await looked(w, round)
        if (l) all.push(l)
      }
    }
    return { shown: all.length ? all.map(lineOf).join('\n') : '没有 PR 已合的 worktree', json: { looked: all } }
  })
}
