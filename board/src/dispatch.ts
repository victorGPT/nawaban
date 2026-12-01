import { execFile } from 'node:child_process'
import { existsSync, statSync } from 'node:fs'
import { readFile, realpath, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, join, resolve as absolute } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs, promisify } from 'node:util'
import { block, board, type MessageView } from '@vercel/board'
import { checkValue } from '@vercel/board/schemas'
import { accountElseNull, FENCED_OR_COMMENTED_EXAMPLE_UNCLOSED_RUNS_TO_THE_END } from './github-account.ts'
import { githubIssueOfTask } from './github-tasks.ts'
import { projectOfThisRepository, reposReadOnEveryUseSoEditsNeedNoRestart } from './impact.ts'
import { SCHEMAS } from './schemas.ts'
import { boardDirAsConfiguredWhenAsked } from './server.ts'
import { byTier } from './priority.ts'
import { all, everyReplyOf, key, labelTerminalThePanelReadsWhileClaimed, live, profile, resolve, row, sessionProfile, state, tiersAcrossEveryProjectSoATicketBlockingAnotherProjectsRisesToo } from './tasks.ts'
import { answer, EXIT, Refused, type Said } from './said.ts'

const exec = promisify(execFile)
const CLI = fileURLToPath(new URL('./cli.ts', import.meta.url))
const PROBE_TIMEOUT_MS = 10_000
const WORKER_NAME_CHARS = 32
const WORKER_NAME = new RegExp(`^[a-z0-9_-]{1,${WORKER_NAME_CHARS}}$`)
const PARSE_ARGS_MISTAKES = ['ERR_PARSE_ARGS_UNKNOWN_OPTION', 'ERR_PARSE_ARGS_INVALID_OPTION_VALUE']
const CLOSED_STATES = ['completed', 'canceled', 'failed']
const ENV_NAMING_THIS_BOARD_AND_CODEX_CONFIG_NOT_THE_BOARD_TOKEN = ['NAWABAN_BOARD_DIR', 'NAWABAN_BOARD_PORT', 'BOARD_URL', 'CODEX_HOME']
const CLAUDE_MODEL_WHEN_NONE_IS_NAMED = 'opus'
const ENV_LEAVING_THE_INPUT_BOX_EMPTY_UNTIL_SOMEONE_TYPES = { claude: ['CLAUDE_CODE_ENABLE_PROMPT_SUGGESTION=false'], codex: [], agy: [] }
const WORKER_TITLE_TASK_CHARS = 24
const CONVENTIONAL_PREFIX = /^\s*[a-z]+(?:\(([^)]*)\))?!?:\s*/i
const WORKER_ARGV = {
  claude: (model: string | undefined, brief: string, title?: string) => ['claude', ...(title ? ['-n', title] : []), '--model', model ?? CLAUDE_MODEL_WHEN_NONE_IS_NAMED, `/pstack:poteto-mode ${brief}`],
  codex: (model: string | undefined, brief: string) => ['codex', ...(model ? ['-m', model] : []), brief],
  agy: (model: string | undefined, brief: string) => ['agy', ...(model ? ['--model', model] : []), '-i', brief],
}

const DUTY_THEN_TASK = ' | '

export function workerTitle(ticketTitle: string, tag: string, duty?: string | null): string {
  const prefix = ticketTitle.match(CONVENTIONAL_PREFIX)
  const of = duty ?? prefix?.[1]?.trim()
  const chars = Array.from(ticketTitle.slice(prefix?.[0].length ?? 0).trim())
  const task = chars.length > WORKER_TITLE_TASK_CHARS ? `${chars.slice(0, WORKER_TITLE_TASK_CHARS).join('')}…` : chars.join('')
  return `${of ? `${of}${DUTY_THEN_TASK}` : ''}${task} ${tag}`.replace(/[\x00-\x1f\x7f]/g, ' ')
}

export const dutyOfTheTitleItStartedWith = (title: string) =>
  title.includes(DUTY_THEN_TASK) ? title.slice(0, title.indexOf(DUTY_THEN_TASK)) : title.includes(' ') ? title.slice(0, title.lastIndexOf(' ')) : title

const sessionNameOf = (argv: string[] = []) => {
  const at = argv.indexOf('-n')
  return at < 0 ? null : (argv[at + 1] ?? null)
}

const PROFILE_PREFIX_OF_AGENT = { claude: 'cc', codex: 'cx', agy: 'agy' } as const
const CLAIM_LEASE = '1h'
const LANE_NOTE = /^\s*lane:\s*(\S.*?)\s*$/
const BRIEF_NOTE = '派发 brief：'
const NEXT_BRIEF = '照票正文和票上最新的决定'
const ACCEPTED_BY_THE_BODY = '照票正文的完成标准逐条贴证据；做不到的写天花板和原因'
export const NEXT_ACCEPT = '照票上 Acceptance criteria；开 PR 不合并'
const WAITING_FOR_INPUT = ['done', 'idle']
type Agent = keyof typeof WORKER_ARGV
const isAgent = (name: string): name is Agent => Object.hasOwn(WORKER_ARGV, name)
const USAGE = `用法：nawaban dispatch <票 | --name <worker> --brief "<目标、范围>" --accept "<怎样算做完>"> [--brief "<票正文之外的>"] [--check '<验收命令>']... [--agent ${Object.keys(WORKER_ARGV).join('|')}] [--model <m>] [--to <终端>]`
const USAGE_NEXT = 'nawaban dispatch --help 看每个参数'

type Args = { ref: string | undefined; name: string | undefined; brief: string; accept: string; checks: string[]; agent: Agent; model: string | undefined; to: string | undefined }
type Checked = { as: string; task: MessageView | null; root: string; orch: string; name: string; who: string; lane: string | null; body: string; before: Before | null }
type Worktree = { path: string; branch: string; branchIsNew: boolean }
export type Terminal = { address: string; name?: string; state?: string; status?: { state?: string }; status_ms?: number; cwd?: string; foreground?: { cwd?: string; pid?: number }; argv?: string[]; labels?: Record<string, string> }

export async function stdoutOrNullOnFailure(cmd: string, args: string[]): Promise<string | null> {
  try {
    return (await exec(cmd, args, { timeout: PROBE_TIMEOUT_MS })).stdout
  } catch {
    return null
  }
}

export async function mainCheckoutRealPathOf(dir: string): Promise<string | null> {
  const common = await stdoutOrNullOnFailure('git', ['-C', dir, 'rev-parse', '--git-common-dir'])
  return common === null ? null : dirname(await realpath(absolute(dir, common.trim())))
}

export async function repositoryOfProject(project: string): Promise<string | null> {
  const path = (await reposReadOnEveryUseSoEditsNeedNoRestart(boardDirAsConfiguredWhenAsked()))[project]
  return path ? mainCheckoutRealPathOf(path) : null
}

export async function terminalOf(address: string): Promise<Terminal | null> {
  const got = await stdoutOrNullOnFailure('hc', ['get', address, '--json'])
  try {
    return got === null ? null : { address, ...JSON.parse(got) }
  } catch {
    return null
  }
}

const roleLabelOf = async (terminal: string) => (await terminalOf(terminal))?.labels?.role

async function thisTerminalIfOrchestrator(): Promise<string | null> {
  const me = process.env.HC_TERMINAL_ID
  return me && (await roleLabelOf(me)) === 'orchestrator' ? me : null
}

async function liveTerminals(): Promise<Terminal[]> {
  try {
    const listed: Terminal[] = JSON.parse((await stdoutOrNullOnFailure('hc', ['ls', '--json'])) ?? '').terminals ?? []
    return listed.filter((t) => t.state === 'live')
  } catch {
    return []
  }
}

export async function liveTerminalsInRepository(root: string): Promise<Terminal[]> {
  const inRepository: Terminal[] = []
  for (const t of await liveTerminals()) {
    if (t.cwd && (await mainCheckoutRealPathOf(t.cwd)) === root) inRepository.push(t)
  }
  return inRepository
}

export async function liveOrchestratorInRepository(root: string): Promise<string | null> {
  for (const t of await liveTerminals()) {
    const full = await terminalOf(t.address)
    const whereTheAgentRunsNotWhereTheShellStarted = full?.foreground?.cwd ?? t.cwd
    if (full?.labels?.role === 'orchestrator' && whereTheAgentRunsNotWhereTheShellStarted && (await mainCheckoutRealPathOf(whereTheAgentRunsNotWhereTheShellStarted)) === root) return t.address
  }
  return null
}

export async function orchestratorFor(root: string): Promise<string | null> {
  return (await thisTerminalIfOrchestrator()) ?? (await liveOrchestratorInRepository(root))
}

type Dispatched = { worker: string; terminal: string; accept: string; orchestrator?: string }
const CHECKS_NOTE = '验收检查：'
export const checksOf = (replies: MessageView[]): string[] => {
  const latest = replies.map((r) => r.text).findLast((t) => t.startsWith(CHECKS_NOTE))
  return latest ? JSON.parse(latest.slice(CHECKS_NOTE.length)) : []
}

const dispatchRepliesOf = (replies: MessageView[]) =>
  replies.flatMap((reply) => reply.blocks.filter((b) => b.schema === 'nawaban-dispatch').map((b) => ({ reply, dispatched: b.data as Dispatched })))

export const everyTerminalDispatchedOn = (replies: MessageView[]) => [...new Set(dispatchRepliesOf(replies).map((d) => d.dispatched.terminal))]

export const lastDispatchReplyOf = (replies: MessageView[]) => dispatchRepliesOf(replies).at(-1) ?? null

export const lastDispatchOf = (replies: MessageView[]) => lastDispatchReplyOf(replies)?.dispatched

async function stillLiveOrchestrator(address: string): Promise<boolean> {
  const t = await terminalOf(address)
  return t?.state === 'live' && t.labels?.role === 'orchestrator'
}

export async function orchestratorToReportTo(root: string | null, task: MessageView | null, threadOf = (id: string) => board().thread(id)): Promise<string | null> {
  const recorded = task ? lastDispatchOf((await threadOf(task.id)).replies)?.orchestrator : undefined
  if (recorded && (await stillLiveOrchestrator(recorded))) return recorded
  return root ? liveOrchestratorInRepository(root) : null
}

export type TerminalThatMayBeAWorker = Terminal & { inAWorktree: boolean }

export async function terminalsThatMayBeWorkers(root: string): Promise<TerminalThatMayBeAWorker[]> {
  const found: TerminalThatMayBeAWorker[] = []
  for (const t of await liveTerminalsInRepository(root)) {
    const full = await terminalOf(t.address)
    if (full?.labels?.role !== 'orchestrator') found.push({ ...t, ...full, inAWorktree: (await realpath(t.cwd!)) !== root })
  }
  return found
}

function parseDispatchArgs(argv: string[]): Args {
  const { values: a, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      name: { type: 'string' },
      brief: { type: 'string' },
      accept: { type: 'string' },
      check: { type: 'string', multiple: true },
      agent: { type: 'string', default: 'claude' },
      model: { type: 'string' },
      to: { type: 'string' },
      json: { type: 'boolean' },
    },
  })
  const [ref] = positionals
  if (positionals.length > 1 || (ref ? a.accept : !a.name || !a.brief || !a.accept) || !isAgent(a.agent!)) throw new Refused(USAGE, 2, USAGE_NEXT)
  if (a.check?.length && !ref) throw new Refused('--check 记在票上，merge 时跑：不带票的派发没有票可记', 2)
  return { ref, name: a.name, brief: a.brief ?? NEXT_BRIEF, accept: a.accept ?? ACCEPTED_BY_THE_BODY, checks: a.check ?? [], agent: a.agent, model: a.model, to: a.to }
}

async function refuseBeforeAnythingStarts(a: Args): Promise<Checked> {
  const as = profile()
  const task = a.ref ? await resolve(a.ref) : null
  if (task && CLOSED_STATES.includes(task.task?.state ?? '')) throw new Refused(`${a.ref} 已经是 ${task.task?.state}，不开着`)
  const here = await mainCheckoutRealPathOf(process.cwd())
  const root = task ? await repositoryOfProject(task.channel) : here
  if (task && !root) throw new Refused(`${a.ref} 的项目 ${task.channel} 在 ${join(boardDirAsConfiguredWhenAsked(), 'repos.json')} 里没登记 git 仓库，不知道 worktree 建在哪`, 1, `在 repos.json 加 "${task.channel}": "<仓库路径>"`)
  if (!root) throw new Refused('dispatch 要在 worker 改的那个 git 仓库里跑')
  const orch = await orchestratorFor(here ?? root)
  if (!orch) throw new Refused('没有活着的编排者收回报', 1, '在本仓库的编排者终端里跑，或给它打上 role=orchestrator 标签')
  const base = a.name ?? a.ref!.toLowerCase()
  if (!WORKER_NAME.test(base)) throw new Refused(`--name 只收 1 到 ${WORKER_NAME_CHARS} 个 a-z 0-9 - _：${base}`, 2)
  const who = a.ref ?? base
  const body = task ? await bodyOf(task, root) : ''
  if (task && !saysWhatCountsAsDone(body)) throw new Refused(`${a.ref} 的正文没有完成标准`, 1, `在${issueOf(task) ? ' issue ' : '票'}正文加一节「## 验收」（或 Acceptance criteria、完成标准、完成），下面逐条写怎样算做完`)
  const before = task && !a.to ? await beforeThisDispatch(task, root) : null
  const name = a.name || a.to ? base : await firstNameFree(root, base, before?.takeover ?? null)
  return { as, task, root, orch, name, who, lane: task ? await laneOf(task) : null, body, before }
}

const CRITERIA_UNDER_A_HEADING = /^ {0,3}(#{1,6})[ \t]+(?:acceptance criteria|验收|完成标准|完成)[ \t#]*$(?:\s+\1#+(?:[ \t].*)?$)*\s+(?!#{1,6}(?:[ \t]|$))\S/im

export const saysWhatCountsAsDone = (body: string) =>
  CRITERIA_UNDER_A_HEADING.test(body.replace(FENCED_OR_COMMENTED_EXAMPLE_UNCLOSED_RUNS_TO_THE_END, (example) => (example.includes('<!--') ? '' : '```')))

const issueOf = (task: MessageView) => (task.labels.issue ? `https://github.com/${task.labels.issue.replace('#', '/issues/')}` : githubIssueOfTask(task)?.toString())

async function bodyOf(task: MessageView, root: string): Promise<string> {
  const issue = issueOf(task)
  const body = issue ? await ghInRepositoryElseNull(root, ['issue', 'view', issue, '--json', 'body', '--jq', '.body']) : task.text.split('\n').slice(1).join('\n')
  if (body === null) throw new Refused(`读不到 ${key(task)} 的 issue 正文：gh issue view ${issue} 失败`)
  return body
}

async function laneOf(task: MessageView): Promise<string | null> {
  if (task.labels.lane) return task.labels.lane
  const { replies } = await board().thread(task.id)
  return replies.map((r) => r.text.match(LANE_NOTE)?.[1]).findLast((lane) => lane !== undefined) ?? null
}

const PATH_IN_BRIEF = /[\w.@-]+(?:\/[\w.@-]+)+\*?\/?|[\w.@-]+\/(?![\w.@-])|[\w-]+\.[A-Za-z][\w]{0,5}\b/g

const writtenPathsIn = (brief: string) => [...new Set(brief.match(PATH_IN_BRIEF) ?? [])]

const withoutTrailingSlash = (path: string) => path.replace(/\/$/, '')

export const pathsIn = (brief: string) => [...new Set(writtenPathsIn(brief).map(withoutTrailingSlash))]

const isDirectoryIn = (root: string, path: string) => {
  try {
    return statSync(join(root, path)).isDirectory()
  } catch {
    return false
  }
}

const writtenAsADirectory = (root: string, path: string) => path.endsWith('/') || path.endsWith('/*') || isDirectoryIn(root, path)

const filesNamedIn = (root: string, text: string) => {
  const directories = new Set(writtenPathsIn(text).filter((p) => writtenAsADirectory(root, p)).map(withoutTrailingSlash))
  return pathsIn(text).filter((p) => !directories.has(p))
}

const touches = (changed: string, path: string) =>
  path.endsWith('*')
    ? changed.startsWith(path.slice(0, -1)) || changed.includes(`/${path.slice(0, -1)}`)
    : changed === path || changed.startsWith(`${path}/`) || changed.endsWith(`/${path}`)

async function filesChangedIn(worktree: string): Promise<string[]> {
  const committed = (await stdoutOrNullOnFailure('git', ['-C', worktree, 'diff', '--name-only', 'origin/main...HEAD'])) ?? ''
  const uncommitted = (await stdoutOrNullOnFailure('git', ['-C', worktree, 'status', '--porcelain', '-uall'])) ?? ''
  return [...new Set([...committed.split('\n'), ...uncommitted.split('\n').map((l) => l.slice(3).split(' -> ').at(-1)!)].filter(Boolean))]
}

async function ghInRepositoryElseNull(root: string, args: string[]): Promise<string | null> {
  const account = await accountElseNull(root)
  const token = account && (await stdoutOrNullOnFailure('gh', ['auth', 'token', '--user', account]))?.trim()
  if (account && !token) return null
  return exec('gh', args, { cwd: root, timeout: PROBE_TIMEOUT_MS, env: token ? { ...process.env, GH_TOKEN: token } : process.env }).then((r) => r.stdout, () => null)
}

export const removedWorktreeOf = (root: string, cwd: string) => !existsSync(cwd) && dirname(cwd) === dirname(root) && basename(cwd).startsWith(`${basename(root)}-`)

async function workersInAWorktreeOf(root: string): Promise<Terminal[]> {
  return (await terminalsThatMayBeWorkers(root)).filter((t) => t.inAWorktree)
}

type Overlap = { t: Terminal; files: string[] }

const PEERS_HEAD = '正在跑、改动和你重叠的 worker（动这些共用文件前，先 nawaban show <它的票> 读对方票的最新进展；只读，不给对方发消息；要对方配合的写到对方票上，由编排者转）：'

async function peersLines(channel: string | undefined, overlaps: Overlap[]): Promise<string[]> {
  if (!overlaps.length) return []
  const held = await Promise.all((await all({ channel, state: 'open' })).filter((t) => live(t)).map(async (t) => ({ t, terminal: t.labels.terminal ?? lastDispatchOf((await board().thread(t.id)).replies)?.terminal })))
  const keysOf = (address: string) => held.filter((h) => h.terminal === address).map((h) => key(h.t))
  return [PEERS_HEAD, ...overlaps.map(({ t, files }) => `  hc ${t.address}${keysOf(t.address).map((k) => ` ${k}`).join('')}：${files.join('、')}`)]
}

async function workersTouching(root: string, paths: string[]): Promise<Overlap[]> {
  if (!paths.length) return []
  const scored: Overlap[] = []
  for (const t of await workersInAWorktreeOf(root)) {
    const files = (await filesChangedIn(t.cwd!)).filter((f) => paths.some((p) => touches(f, p)))
    if (files.length) scored.push({ t, files })
  }
  return scored
}

const WORKERS_PER_REPOSITORY_BEFORE_A_WARNING = 8

async function crowdedWarning(root: string): Promise<string | null> {
  const workers = (await workersInAWorktreeOf(root)).length
  return workers > WORKERS_PER_REPOSITORY_BEFORE_A_WARNING ? `本仓库已有 ${workers} 个活着的 worker，超过 ${WORKERS_PER_REPOSITORY_BEFORE_A_WARNING} 个：做完的用 nawaban retire 收掉` : null
}

const moreOf = (...lines: (string | null)[]) => (lines.some(Boolean) ? { more: lines.filter(Boolean).join('\n') } : {})

async function runningWorkerAt(to: string, c: Checked): Promise<Terminal> {
  if (!c.task) throw new Refused('--to 把票指派给 worker 去领：不带票时去掉 --to，新开 worker', 2)
  const t = await terminalOf(to)
  if (t?.state !== 'live') throw new Refused(`--to ${to} 不是活着的终端`)
  if (t.labels?.role === 'orchestrator') throw new Refused(`--to ${to} 是编排者：--to 只派给在跑的 worker`, 1, '去掉 --to，新开 worker')
  if (!t.cwd || (await mainCheckoutRealPathOf(t.cwd)) !== c.root) throw new Refused(`--to ${to} 的 worktree 不属于 ${c.root}：${t.cwd ?? '没有 cwd'}`, 1, '去掉 --to，新开 worker')
  return t
}

const worktreePathOf = (root: string, name: string) => `${dirname(root)}/${basename(root)}-${name}`

export const REDISPATCH_SUFFIX = /_r\d+$/

const terminalNameOf = (worker: string) => {
  const suffix = REDISPATCH_SUFFIX.exec(worker)?.[0] ?? ''
  return worker.slice(0, worker.length - suffix.length).slice(0, WORKER_NAME_CHARS - suffix.length) + suffix
}

export const ticketKeyed = (name: string) => resolve(name.toUpperCase()).catch(() => null)

export async function ticketOfTheWorktreeNamed(name: string): Promise<MessageView | null> {
  return (await ticketKeyed(name)) ?? (REDISPATCH_SUFFIX.test(name) ? ticketKeyed(name.replace(REDISPATCH_SUFFIX, '')) : null)
}

const refElseNull = (root: string, ref: string) => stdoutOrNullOnFailure('git', ['-C', root, 'rev-parse', '--verify', '-q', ref])

async function firstNameFree(root: string, base: string, t: Takeover | null): Promise<string> {
  const left = t && !t.standsAt ? t.branch.slice('wt/'.length) : null
  if (left && !existsSync(worktreePathOf(root, left))) return left
  for (let n = 1; ; n++) {
    const name = n === 1 ? base : `${base}_r${n}`
    if (n > 1 && (await ticketKeyed(name))) continue
    if (!existsSync(worktreePathOf(root, name)) && !(await refElseNull(root, `refs/heads/wt/${name}`)) && !(await refElseNull(root, `refs/remotes/origin/wt/${name}`))) return name
  }
}

type PullRequestOfBranch = { number: string; state: string; head: string }
type Takeover = { branch: string; start: string; published: string | null; pr: PullRequestOfBranch | null; standsAt: string | null; forkedFrom: string | null }
type Before = { takeover: Takeover | null; lines: string[]; alive: string | null }

async function pullRequestFrom(root: string, branches: string[]): Promise<PullRequestOfBranch | null> {
  for (const branch of branches) {
    const said = (await ghInRepositoryElseNull(root, ['pr', 'list', '--head', branch, '--state', 'all', '--limit', '1', '--json', 'number,state,headRefOid', '--jq', '.[0] // empty | "\\(.number) \\(.state) \\(.headRefOid)"']))?.trim()
    const [number, state, head = ''] = said?.split(' ') ?? []
    if (number && state) return { number, state, head }
  }
  return null
}

async function worktreeStandingOn(root: string, branch: string): Promise<string | null> {
  const listed = (await stdoutOrNullOnFailure('git', ['-C', root, 'worktree', 'list', '--porcelain'])) ?? ''
  const path = listed.split('\n\n').find((w) => w.split('\n').includes(`branch refs/heads/${branch}`))?.split('\n')[0]!.slice('worktree '.length)
  return path && existsSync(path) ? path : null
}

async function takeoverOf(root: string, branches: string[]): Promise<Takeover | null> {
  const branch = branches[0]!
  const onOrigin = ((await stdoutOrNullOnFailure('git', ['-C', root, 'ls-remote', 'origin', ...branches.map((b) => `refs/heads/${b}`)])) ?? '').split('\n').map((l) => l.split('\t')[1])
  const isIn = async (ancestor: string, of: string) => (await stdoutOrNullOnFailure('git', ['-C', root, 'merge-base', '--is-ancestor', ancestor, of])) !== null
  const local = await refElseNull(root, `refs/heads/${branch}`)
  const newestOnOrigin = branches.find((b) => onOrigin.includes(`refs/heads/${b}`)) ?? null
  if (!newestOnOrigin && !local) return null
  if (newestOnOrigin) await stdoutOrNullOnFailure('git', ['-C', root, 'fetch', '-q', 'origin', `+refs/heads/${newestOnOrigin}:refs/remotes/origin/${newestOnOrigin}`])
  const newestPr = await pullRequestFrom(root, newestOnOrigin ? [newestOnOrigin] : branches)
  const anEarlierBranchMergedWithoutTheseCommits = !!local && newestOnOrigin !== branch && newestPr?.state === 'MERGED' && !(await isIn(branch, newestPr.head))
  const [published, pr] = anEarlierBranchMergedWithoutTheseCommits ? [null, null] : [newestOnOrigin, newestPr]
  const origin = published && `origin/${published}`
  const originIsAhead = !!origin && (!local || (await isIn(branch, origin)))
  const forkedFrom = origin && !originIsAhead && !(await isIn(origin, branch)) ? origin : null
  return { branch: local ? branch : published!, start: originIsAhead ? origin : branch, published, pr, standsAt: await worktreeStandingOn(root, branch), forkedFrom }
}

async function worktreeFor(root: string, name: string, t: Takeover | null): Promise<Worktree> {
  const path = worktreePathOf(root, name)
  const branch = `wt/${name}`
  const branchIsNew = !(t?.branch === branch && (await refElseNull(root, `refs/heads/${branch}`)))
  const add = branchIsNew ? ['worktree', 'add', '-q', '--no-track', '-b', branch, path, t?.start ?? 'origin/main'] : ['worktree', 'add', '-q', path, branch]
  for (const args of [['fetch', '-q', 'origin', 'main'], ...(branchIsNew ? [] : [['worktree', 'prune']]), add]) {
    try {
      await exec('git', ['-C', root, ...args])
    } catch (error) {
      throw new Refused(`git ${args[0]} 失败：${String((error as { stderr?: string }).stderr ?? error).trim()}`)
    }
  }
  if (!branchIsNew) await stdoutOrNullOnFailure('git', ['-C', path, 'merge', '-q', '--ff-only', t!.start])
  return { path, branch, branchIsNew }
}

const MERGE_LINE = `收尾：验收没说不合并时，PR 的 CI 绿、评论里贴了带 head sha 的「Codex review：无挡…」之后，跑 nawaban merge <PR 号>：它合并、关票、收掉 worktree 和终端。票登记了 KR 时，merge 带上 --kr "<KR>=<后值> 实测|预计"`

const MERGE_LINE_WITH_NO_TICKET_FOR_NAWABAN_MERGE_TO_FIND = '收尾：验收没说不合并时，PR 的 CI 绿之后按仓库文档（如 docs/agents/review.md）的合并方式合；这次没有票，别用 nawaban merge'

const OWN_MERGE_SCRIPT = 'scripts/merge.sh'

export async function ownMergeScriptOf(dir: string): Promise<string | null> {
  const listed = await stdoutOrNullOnFailure('git', ['-C', dir, 'ls-tree', '--full-tree', '--name-only', 'origin/main', OWN_MERGE_SCRIPT])
  if (listed === null) throw new Refused(`${dir} 读不到 origin/main，核不了仓库有没有自己的 ${OWN_MERGE_SCRIPT}`, 1, '先 git fetch origin main')
  return listed.trim() || null
}

export const finishAfterOwnScript = (ref: string) => `nawaban event ${ref} link pr:<PR 链接>，再 nawaban close ${ref} --done`

const mergeLineOf = (ref: string, ownScript: string | null) =>
  ownScript
    ? `收尾：验收没说不合并时，PR 过了仓库文档（如 docs/agents/review.md）要的评审之后，跑 ${ownScript} <PR 号>，拒合就照它打印的修法补，不用 nawaban merge。合完 ${finishAfterOwnScript(ref)}（票登记了 KR 时，close 带上 --kr "<KR>=<后值> 实测|预计"）`
    : MERGE_LINE

const freshWorktreeLine = (wt: Worktree, t: Takeover | null, merge: string) =>
  `worktree：${wt.path}（分支 ${wt.branch}，${t ? `从 ${t.start} 接着原票的提交，${t.forkedFrom ? `它和 ${t.forkedFrom} 分叉了，先 git merge ${t.forkedFrom}，` : ''}推用 git push origin HEAD:${t.published ?? wt.branch}，${t.pr?.state === 'OPEN' ? `接着用 PR #${t.pr.number}，不另开` : '没有开着的 PR，自己开'}` : '已从 origin/main 拉好'}；只在这里改，只在 ${wt.branch} 上提交${t ? '' : '和开 PR'}，不另开分支）。${merge}`

const reusedWorktreeLine = (wt: Pick<Worktree, 'path' | 'branch'>, merge: string) =>
  `worktree：接着用 ${wt.path}，先 git fetch origin main && git switch -c ${wt.branch} origin/main，只在这个分支上改、提交和开 PR，不另开分支。${merge}`

const INSTALLED_PLUGINS = () => join(process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), '.claude'), 'plugins', 'installed_plugins.json')

async function workerRulesOfTheInstalledPstackElseNull(): Promise<string | null> {
  try {
    const { plugins } = JSON.parse(await readFile(INSTALLED_PLUGINS(), 'utf8')) as { plugins: Record<string, { scope: string; installPath: string }[]> }
    const installs = Object.entries(plugins).flatMap(([name, at]) => (name.startsWith('pstack@') ? at : []))
    return installs.filter((i) => i.scope === 'user').map((i) => join(i.installPath, 'skills', 'poteto-mode', 'worker.md')).find((path) => existsSync(path)) ?? null
  } catch {
    return null
  }
}

const NO_WORKER_RULES = '没找到装好的 pstack 的 worker.md，派单第一行没写 Read'

const readFirst = (rules: string) => `Read ${rules} before anything else.`

const KICKOFF_OVERRIDES_WORKER_RULES = 'worker.md 和这份派单冲突时以派单为准：收尾写的 CI、评审、验收检查和末尾的回报行就是 bar，不算另加；评审只挡 worker.md 说的两种（这个 head 上跑挂的、用户会碰到的 bug）；产品怎么表现、对外说什么、上不上生产、O 或 KR、权限与密钥、别人的数据、合规、指标口径、超出授权的花费要决策者定，记到票上再回报受阻，其余能撤回的自己定并记 decision'

const REPORT_CHARS_AT_MOST_KEEPING_THE_LATEST = 2000
const BOOKKEEPING_NOTE = /^\s*(?:(?:coord|impact|lane|triage|retire):|派发|验收检查：|巡检：)/

const oldWorkerAlive = (terminal: string) => `旧 worker hc ${terminal} 还活着，它的工作树没动：让它停手，别再推同一个分支`

function branchesItsWorkersStartedOn(replies: MessageView[], ownBranch: string): string[] {
  const dispatches = replies.flatMap((r, at) => r.blocks.filter((b) => b.schema === 'nawaban-dispatch' && (b.data as Dispatched).orchestrator).map((b) => ({ at, worker: (b.data as Dispatched).worker })))
  const startedOn = dispatches.map(({ at, worker }, i) => (replies.slice(at, dispatches[i + 1]?.at).some((r) => r.text.startsWith(BRIEF_NOTE)) ? ownBranch : `wt/${worker}`))
  return [...new Set([...startedOn.reverse(), ownBranch])]
}

async function beforeThisDispatch(task: MessageView, root: string): Promise<Before> {
  const replies = (await everyReplyOf(task.id)).filter((r) => !r.deleted)
  const last = lastDispatchReplyOf(replies)
  const since = last ? replies.slice(replies.indexOf(last.reply) + 1) : []
  const ownBranch = `wt/${key(task).toLowerCase()}`
  const branches = branchesItsWorkersStartedOn(replies, ownBranch)
  const branch = branches[0]!
  const left = await takeoverOf(root, branches)
  const merged = left?.pr?.state === 'MERGED' && (await stdoutOrNullOnFailure('git', ['-C', root, 'merge-base', '--is-ancestor', left.start, left.pr.head])) !== null ? left.pr : null
  const takeover = merged ? null : left
  const terminal = last?.dispatched.terminal
  const alive = terminal && (await terminalOf(terminal))?.state === 'live' ? terminal : null
  const dirty = left?.standsAt && (await stdoutOrNullOnFailure('git', ['-C', left.standsAt, 'status', '--porcelain']))?.trim()
  const reports = since.filter((r) => !r.blocks.length && !BOOKKEEPING_NOTE.test(r.text)).map((r) => r.text)
  const about = [
    last ? `上一个 worker：${last.dispatched.worker}（hc ${terminal}），分支 ${branch}${left ? '' : ' 已不在'}` : left ? `原票已有分支 ${branch}` : null,
    merged ? `它的 PR #${merged.number} 已合，这里从 origin/main 起` : null,
    left?.standsAt ? `旧工作树 ${left.standsAt} 还在${dirty ? '，有没提交的改动' : ''}，只读，不改不删，要的拷过来` : null,
    alive ? oldWorkerAlive(alive) : null,
    last ? (reports.length ? '派它之后票上的报告和指示（最新的在最后）：' : '它没留报告') : null,
  ].filter(Boolean)
  return { takeover, alive, lines: about.length ? [about.join('；'), ...(reports.length ? [reports.join('\n').slice(-REPORT_CHARS_AT_MOST_KEEPING_THE_LATEST)] : [])] : [] }
}

function heldElsewhereWarning(task: MessageView | null): string | null {
  const claim = task && live(task)
  if (!claim) return null
  const as = claim.actor.slice(claim.actor.lastIndexOf('+') + 1)
  return `${key(task)} 还由 ${as} 持着，新 worker 领不到：跑 nawaban board tasks release ${task.id} --as ${as} 交回`
}

type ReportsVia = { ref: string; issue: string | undefined } | { name: string; orch: string }

const CHECKS_HEAD = '验收检查（nawaban merge 合并前用看板的 tasks run 在 PR head 上逐条跑，全过才合并并关票；有一条非 0 就拒合，票记 failed 和输出尾巴。先在本地跑过）：'
const CHECKS_HEAD_WHERE_THE_WORKER_RUNS_THEM = '验收检查（合并前自己在 PR head 上逐条跑，全过才合并，结果记票）：'

const checksLines = (checks: string[], ownScript: string | null) =>
  checks.length ? [ownScript ? CHECKS_HEAD_WHERE_THE_WORKER_RUNS_THEM : CHECKS_HEAD, ...checks.map((c) => `  ${c}`)] : []

const SPEND_ROUND_TRIPS_LINE = '省往返：独立的只读调用一次发完；等结果用一次阻塞等待或完成通知，不隔几轮反复查同一状态，也不 sleep 后再查；先看清一条命令返回的字段再批量写'

function briefReportingTo(via: ReportsVia, brief: string, accept: string, worktreeLine: string, ownScript: string | null, firstSteps: string[] = [], checks: string[] = [], peers: string[] = [], rules: string | null = null): string {
  const [task, reportLines] =
    'ref' in via
      ? [`${via.ref}（nawaban show ${via.ref} --all 看全文和全部历史${via.issue ? `，正文 gh issue view ${via.issue}` : ''}；认领、进展、关闭用 nawaban claim|event|close 记）`, [`  nawaban tell ${via.ref} "完成 PR #<号>"`, `  nawaban tell ${via.ref} "受阻，详情在票上"`]]
      : [via.name, [`  hc send ${via.orch} "回报：${via.name} 完成 PR #<号>"`, `  hc send ${via.orch} "回报：${via.name} 受阻，详情在票上"`]]
  return [
    ...(rules ? [readFirst(rules)] : []),
    `任务：${task}`,
    worktreeLine,
    ...(rules ? [KICKOFF_OVERRIDES_WORKER_RULES] : []),
    ...firstSteps,
    brief,
    ...peers,
    `验收：${accept}`,
    ...checksLines(checks, ownScript),
    SPEND_ROUND_TRIPS_LINE,
    '完成或受阻时只发下面一行，照抄其一，完成的填 PR 号。结论、实测输出、卡在哪、要谁做什么和中途进展都记在票上，不发给编排者（每条消息都会叫醒它）：',
    ...reportLines,
  ].join('\n')
}

const refusalOf = (stderr: string): { reason?: string; said: string } => {
  try {
    const { reason, message } = JSON.parse(stderr)
    return { reason, said: `${reason}: ${message}` }
  } catch {
    return { said: stderr.trim() }
  }
}

async function boardCliElseNothingToClaim(argv: string[], failing: string, nothingWhen: string[] = []): Promise<string | null> {
  try {
    return (await exec('node', [CLI, 'board', ...argv])).stdout
  } catch (error) {
    const { code, stderr } = error as { code?: unknown; stderr?: string }
    const { reason, said } = refusalOf(stderr || (error as Error).message)
    if (code === 1 && reason && nothingWhen.includes(reason)) return null
    throw new Refused(`${failing}：${said}`)
  }
}

async function retitleThisTerminalFor(task: MessageView) {
  const me = process.env.HC_TERMINAL_ID
  const t = me ? await terminalOf(me) : null
  const pid = t?.foreground?.pid
  const tty = pid ? (await stdoutOrNullOnFailure('ps', ['-o', 'tty=', '-p', String(pid)]))?.trim() : null
  if (!t || !tty || tty.startsWith('?')) return
  const startedAs = sessionNameOf(t.argv)
  const duty = startedAs ? dutyOfTheTitleItStartedWith(startedAs) : null
  await writeFile(`/dev/${tty}`, `\x1b]0;${workerTitle(task.text.split('\n')[0]!, key(task), duty)}\x07`)
}

async function labelledForThePanel(claimed: string): Promise<MessageView> {
  const { task } = JSON.parse(claimed) as { task: MessageView }
  await labelTerminalThePanelReadsWhileClaimed(task.id).catch((error) =>
    process.stderr.write(`claimed ${task.labels.key ?? task.id}; its terminal label for the panel failed: ${(error as Error).message}\n`),
  )
  await retitleThisTerminalFor(task).catch((error) => process.stderr.write(`claimed ${key(task)}; retitling its terminal failed: ${(error as Error).message}\n`))
  return task
}

async function readyHighestTierFirst(project: string): Promise<MessageView[]> {
  const [{ tier }, ready] = await Promise.all([tiersAcrossEveryProjectSoATicketBlockingAnotherProjectsRisesToo(), all({ channel: project, state: 'ready' })])
  return ready.sort((a, b) => byTier(tier(a), tier(b)))
}

const DURATION = /^(\d+)(s|m|h)$/
const MS_PER = { s: 1_000, m: 60_000, h: 3_600_000 } as const
const GONE_BETWEEN_LISTING_AND_CLAIMING = ['nothing_ready', 'timeout', 'task_assigned', 'task_claimed', 'task_blocked', 'task_waiting', 'task_finished']

export function msOf(wait: string): number {
  const [, n, unit] = DURATION.exec(wait) ?? []
  if (!n) throw new Refused(`--wait 要写成 30s、10m、1h 这样的时长，不是 ${wait}`, EXIT.misused)
  return Number(n) * MS_PER[unit as keyof typeof MS_PER]
}

export async function principalOfThisBoardToken(failing: string): Promise<string> {
  const said = await boardCliElseNothingToClaim(['whoami', '--json'], `${failing}，查不到看板令牌的身份`)
  return (JSON.parse(said!) as { principal: string }).principal
}

const readyAssignedTo = async (project: string, as: string) => (await readyHighestTierFirst(project)).filter((t) => t.task?.for?.endsWith(`+${as}`))

async function claimAssignedToMe(project: string): Promise<MessageView | null> {
  const as = profile()
  const principal = await principalOfThisBoardToken(`在 ${project} 领指派给自己的票失败`)
  const [next] = await readyAssignedTo(project, as)
  if (!next) return null
  const keptUnderItsOwnersName = next.task?.owner !== principal
  if (keptUnderItsOwnersName) await boardCliElseNothingToClaim(['tasks', 'assign', next.id, '--pool', '--json'], `${next.task?.owner} 替 ${as} 留的 #${next.id} 放回公共池失败`)
  const claimed = await boardCliElseNothingToClaim(['tasks', 'claim', next.id, '--as', as, '--lease', CLAIM_LEASE, '--json'], `领指派给 ${as} 的 #${next.id} 失败`, GONE_BETWEEN_LISTING_AND_CLAIMING)
  if (claimed === null && keptUnderItsOwnersName) await boardCliElseNothingToClaim(['tasks', 'assign', next.id, as, '--json'], `#${next.id} 没领成，交还给 ${as} 失败`, GONE_BETWEEN_LISTING_AND_CLAIMING)
  if (claimed === null) return null
  const { task } = JSON.parse(claimed) as { task: MessageView }
  if (keptUnderItsOwnersName || task.task?.for?.endsWith(`+${as}`)) return labelledForThePanel(claimed)
  await boardCliElseNothingToClaim(['tasks', 'release', task.id, '--as', as, '--json'], `#${task.id} 认领时已回到公共池，交还失败`)
  return null
}

async function pickupBrief(task: MessageView, worktree: string): Promise<string> {
  const ref = task.labels.key ?? task.id
  const { replies } = await board().thread(task.id)
  const brief = replies.map((r) => r.text).findLast((t) => t.startsWith(BRIEF_NOTE))?.slice(BRIEF_NOTE.length) ?? NEXT_BRIEF
  const accept = lastDispatchOf(replies)?.accept ?? NEXT_ACCEPT
  const declareFirst = `这张已替你认领，但认领时没登记 KR 影响：先跑 nawaban event ${ref} impact --o "<O 名>" --kr "<KR>=toward|away|hold"（纯基础设施写 --o 无），不然 merge 会拦`
  const root = await mainCheckoutRealPathOf(worktree)
  const others = root ? (await workersTouching(root, filesNamedIn(root, `${await bodyOf(task, root).catch(() => '')}\n${brief}`))).filter((o) => o.t.address !== process.env.HC_TERMINAL_ID) : []
  await stdoutOrNullOnFailure('git', ['-C', worktree, 'fetch', '-q', 'origin', 'main'])
  const ownScript = await ownMergeScriptOf(worktree).catch(() => null)
  return briefReportingTo({ ref, issue: issueOf(task) }, brief, accept, reusedWorktreeLine({ path: worktree, branch: `wt/${ref.toLowerCase()}` }, mergeLineOf(ref, ownScript)), ownScript, [declareFirst], checksOf(replies), await peersLines(task.channel, others))
}

export async function claimReady(project: string | undefined): Promise<Said> {
  const worktree = (await stdoutOrNullOnFailure('git', ['rev-parse', '--show-toplevel']))?.trim()
  if (!worktree) throw new Refused('claim --ready 要在接票的 worktree 里跑')
  const channel = project ?? (await projectOfThisRepository(boardDirAsConfiguredWhenAsked(), worktree))
  if (!channel) throw new Refused(`${worktree} 不在 repos.json 的任何项目里`, 2, '加 --project <项目>')
  const task = await claimAssignedToMe(channel)
  if (!task) throw new Refused(`${channel} 里没有指派给 ${profile()} 的票`, 1, '收工：编排者会派给新 worker')
  const brief = await pickupBrief(task, worktree)
  return { done: `领到 ${row(task)}`, more: brief, json: { task, brief } }
}

export const envReachingThisBoardWithoutToken = () => ENV_NAMING_THIS_BOARD_AND_CODEX_CONFIG_NOT_THE_BOARD_TOKEN.flatMap((k) => (process.env[k] ? [`${k}=${process.env[k]}`] : []))

async function startWorkerElseRemoveWorktree(c: Checked, a: Args, wt: Worktree, brief: string): Promise<string> {
  const env = [...envReachingThisBoardWithoutToken(), ...ENV_LEAVING_THE_INPUT_BOX_EMPTY_UNTIL_SOMEONE_TYPES[a.agent]]
  try {
    const run = await exec('hc', ['run', '--bg', '--outlive-parent', '--json', '--name', terminalNameOf(c.name), '--cwd', wt.path, ...(env.length ? ['env', ...env] : []), ...WORKER_ARGV[a.agent](a.model, brief, c.task ? workerTitle(c.task.text.split('\n')[0]!, a.ref!, c.lane) : c.name)])
    const address = JSON.parse(run.stdout).address
    if (!address) throw new Error(run.stdout)
    return address
  } catch (error) {
    await stdoutOrNullOnFailure('git', ['-C', c.root, 'worktree', 'remove', '--force', wt.path])
    if (wt.branchIsNew) await stdoutOrNullOnFailure('git', ['-C', c.root, 'branch', '-D', wt.branch])
    throw new Refused(`hc run 失败，worktree 已删：${String((error as { stderr?: string }).stderr || (error as Error).message).trim()}`)
  }
}

export const workerProfileOf = (t: Terminal) => {
  const agent = t.labels?.['revive.agent']
  const session = t.labels?.['revive.session']
  return agent && session && isAgent(agent) ? sessionProfile(PROFILE_PREFIX_OF_AGENT[agent], session) : null
}

async function assignToRunningWorker(task: MessageView, worker: Terminal): Promise<string> {
  const as = workerProfileOf(worker)
  if (!as) throw new Refused(`hc ${worker.address} 没有 revive.agent 和 revive.session 标签，认不出它用哪个身份领票`, 1, '去掉 --to，新开 worker')
  try {
    await exec('node', [CLI, 'board', 'tasks', 'assign', task.id, as])
  } catch (error) {
    throw new Refused(`把 ${key(task)} 指派给 ${as} 失败，什么都没记：${String((error as { stderr?: string }).stderr || (error as Error).message).trim()}`)
  }
  return as
}

const claimableNowByAnIdleWorkerHoldingNothing = async (task: MessageView, worker: Terminal, as: string) =>
  state(task) === 'ready' &&
  WAITING_FOR_INPUT.includes(worker.status?.state ?? '') &&
  !(await all({ channel: task.channel, state: 'open' })).some((t) => live(t)?.actor?.endsWith(`+${as}`))

const wakeToClaim = async (worker: Terminal, who: string) =>
  (await stdoutOrNullOnFailure('hc', ['send', worker.address, `${who} 指派给你了：跑 nawaban claim --ready 领它，照打印的 brief 在这个 worktree 切新分支接着做`])) !== null

async function recordDispatchAndChecksAsThisWindow(c: Checked, a: Args, address: string, worker = c.name) {
  const model = a.model ?? (a.agent === 'claude' ? CLAUDE_MODEL_WHEN_NONE_IS_NAMED : undefined)
  const value = { worker, terminal: address, accept: a.accept, orchestrator: c.orch, agent: a.agent, ...(model ? { model } : {}) }
  await recordAfterTheHandover(c, address, '派发', () => {
    const why = checkValue(SCHEMAS['nawaban-dispatch@2'].schema, value)
    if (why) throw new Error(why)
    return block('nawaban-dispatch@2', value)
  })
  if (a.checks.length) await recordAfterTheHandover(c, address, '验收检查', () => `${CHECKS_NOTE}${JSON.stringify(a.checks)}`)
}

async function recordAfterTheHandover(c: Checked, address: string, what: string, said: () => string) {
  try {
    if (c.task) await board().as(c.as).reply(c.task.id, said())
  } catch (error) {
    throw new Refused(`已派给 hc ${address}，但记${what}到 ${c.who} 上失败：${(error as Error).message}`)
  }
}

const exitCodeOf = (error: unknown) =>
  error instanceof Refused ? error.code : PARSE_ARGS_MISTAKES.includes((error as { code?: string }).code ?? '') ? 2 : 1

export function dispatch(argv: string[]): Promise<number> {
  return answer(argv, async () => {
    const a = parseDispatchArgs(argv)
    const checked = await refuseBeforeAnythingStarts(a)
    const lane = checked.lane ? `（泳道 ${checked.lane}）` : ''
    const crowded = await crowdedWarning(checked.root)
    if (a.to) {
      const worker = await runningWorkerAt(a.to, checked)
      const as = await assignToRunningWorker(checked.task!, worker)
      await recordDispatchAndChecksAsThisWindow(checked, a, worker.address, worker.name ?? worker.address)
      await recordAfterTheHandover(checked, worker.address, ' brief ', () => `${BRIEF_NOTE}${a.brief}`)
      const woken = (await claimableNowByAnIdleWorkerHoldingNothing(checked.task!, worker, as)) && (await wakeToClaim(worker, checked.who))
      const when = woken ? '它空着，已叫它现在领' : '它做完手上那张自己领'
      return {
        ...moreOf(crowded),
        done: `${checked.who} 指派给在跑的 hc ${worker.address}${lane}，${when} · 回报给 ${checked.orch}`,
        json: { ticket: checked.who, terminal: worker.address, profile: as, lane: checked.lane, orchestrator: checked.orch, assigned: true, woken },
      }
    }
    const rules = a.agent === 'claude' ? await workerRulesOfTheInstalledPstackElseNull() : null
    const overlaps = await workersTouching(checked.root, filesNamedIn(checked.root, `${checked.body}\n${a.brief}`))
    const wt = await worktreeFor(checked.root, checked.name, checked.before?.takeover ?? null)
    const peers = await peersLines(checked.task?.channel, overlaps)
    const ownScript = a.ref ? await ownMergeScriptOf(wt.path) : null
    const via = a.ref ? { ref: a.ref, issue: checked.task ? issueOf(checked.task) : undefined } : { name: checked.name, orch: checked.orch }
    const merge = a.ref ? mergeLineOf(a.ref, ownScript) : MERGE_LINE_WITH_NO_TICKET_FOR_NAWABAN_MERGE_TO_FIND
    const brief = briefReportingTo(via, a.brief, a.accept, freshWorktreeLine(wt, checked.before?.takeover ?? null, merge), ownScript, checked.before?.lines, a.checks, peers, rules)
    const address = await startWorkerElseRemoveWorktree(checked, a, wt, brief)
    if (checked.task?.task?.for) await boardCliElseNothingToClaim(['tasks', 'assign', checked.task.id, '--pool', '--json'], `已派给 hc ${address}，但 ${checked.who} 还排给 ${checked.task.task.for}，放回公共池失败，它领不了`)
    await recordDispatchAndChecksAsThisWindow(checked, a, address)
    return {
      ...moreOf(crowded, heldElsewhereWarning(checked.task), checked.before?.alive ? oldWorkerAlive(checked.before.alive) : null, a.agent === 'claude' && !rules ? NO_WORKER_RULES : null),
      done: `派出 ${checked.who} → hc ${address}${lane} · ${wt.path} · 回报给 ${checked.orch}`,
      json: { ticket: checked.who, terminal: address, worktree: wt.path, branch: wt.branch, lane: checked.lane, orchestrator: checked.orch, assigned: false },
    }
  })
}

const TELL_USAGE = 'usage: nawaban tell <票> <一句>'

export async function tell(argv: string[]): Promise<number> {
  const [ref, ...words] = argv
  const line = words.join(' ').trim()
  if (!ref || !line) {
    process.stderr.write(`error: ${TELL_USAGE}\n`)
    return 2
  }
  try {
    const task = await resolve(ref)
    const key = task.labels.key ?? ref
    const orch = await orchestratorToReportTo(await mainCheckoutRealPathOf(process.cwd()), task)
    const sent = orch !== null && (await stdoutOrNullOnFailure('hc', ['send', orch, `回报：${key} ${line}`])) !== null
    if (sent) {
      process.stdout.write(`回报已发给 ${orch}\n`)
      return 0
    }
    await board().as(profile()).reply(task.id, `回报未送达：${line}`)
    process.stderr.write(`${orch ? `hc send ${orch} 失败` : '没找到活着的编排者'}，回报记在 ${key} 上\n`)
    return 0
  } catch (error) {
    process.stderr.write(`error: ${(error as Error).message}\n`)
    return exitCodeOf(error)
  }
}
