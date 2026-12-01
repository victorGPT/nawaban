import { execFile, spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { readFile, realpath } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs, promisify } from 'node:util'
import { block, board, type MessageView } from '@vercel/board'
import { parse as parseYaml } from 'yaml'
import { checksOf, envReachingThisBoardWithoutToken, everyTerminalDispatchedOn, finishAfterOwnScript, lastDispatchOf, mainCheckoutRealPathOf, NEXT_ACCEPT, orchestratorToReportTo, ownMergeScriptOf, repositoryOfProject, stdoutOrNullOnFailure, terminalOf, ticketOfTheWorktreeNamed, workerProfileOf } from './dispatch.ts'
import { githubTokenOf } from './github-account.ts'
import { mergeGate, projectOf, tasksThePullRequestNames } from './impact.ts'
import { checkName, checkPassed, checkPending, checkSucceeded, type Check } from './pulls.ts'
import { copyOfTheBoardIn } from './backup.ts'
import { DIR } from './server.ts'
import { all, closeDone, everyActorWhoClaimed, everyReplyOf, forgetTheClaimOf, live, profile, reclaimedIfItLapsedInMyHands, resolve, resultsOf, runVerdictOf, whyNotCloseable } from './tasks.ts'
import { answer, EXIT, Refused, upstreamAnswer, type Said } from './said.ts'

const exec = promisify(execFile)
const RETIRE_RETRIES_WHILE_THE_WORKER_OR_THE_MACHINE_IS_BUSY_FOR = '30m'
const USAGE = `用法：nawaban merge <PR 号> [--kr "<KR 名>=<后值> 实测|预计"]...`
const PR_FIELDS = 'number,state,url,title,body,createdAt,headRefName,headRefOid,files,statusCheckRollup,comments,mergeCommit'
const NO_BLOCKER_REVIEW_LINE = /(?:review|评审结论)[:：]\s*无挡/i
const SHA_PREFIX_A_REVIEW_NAMES = /\b[0-9a-f]{7,40}\b/gi
const PROJECT_WHOSE_PULL_REQUESTS_NEED_A_RUN = 'nawaban'
const PULL_REQUESTS_OPENED_BEFORE_NEED_NO_RUN = '2026-12-01T00:00:00Z'
const PATH_USERS_SEE = /^(?:web|herdr)\/(?!.*(?:\.md|\.test\.[jt]sx?)$)|^install\.sh$/
const CLOUD_CODEX = 'chatgpt-codex-connector'
const CLOUD_CODEX_STATE = /<!-- codex-review-state:\S+ (.*) -->/
const WHY_IT_DOES_NOT_BLOCK = /^不挡[:：][ \t]*\S/m
const AGENT_SESSION_PROFILE = /^(?:cc|cx|agy)-/
const WORKTREE_BRANCH = /^wt\/(.+)$/
const PULL_REQUEST_EVENTS = ['pull_request', 'pull_request_target']
const PULL_REQUEST_TYPES_A_PUSH_FIRES = ['opened', 'synchronize', 'reopened']
const SCHEMA_FILE = 'board/src/schemas.ts'
const LOCKFILE = 'pnpm-lock.yaml'
const PNPM_INSTALLED_LOCKFILE = 'node_modules/.pnpm/lock.yaml'
const EXIT_CODE = { waiting: EXIT.waiting, refused: EXIT.refused, mergedButUnfinished: EXIT.refused, done: EXIT.done } as const
const CLI = fileURLToPath(new URL('./cli.ts', import.meta.url))
const CHECK_OUTPUT_TAIL_CHARS = 2000
const MERGE_RETRY_PAUSES_S = [2, 4, 8]
const GITHUB_HICCUP = 'GraphQL|HTTP 5[0-9][0-9]'
const mergeFailedMarkNoCheckCanForge = () => `nawaban: gh pr merge 没成 ${randomUUID()}`
const pluginDir = () => process.env.NAWABAN_PLUGIN_DIR ?? join(homedir(), '.nawaban', 'plugin')

type PullRequest = {
  number: number
  state: string
  url: string
  title: string
  body: string
  createdAt: string
  headRefName: string
  headRefOid: string
  files: { path: string }[]
  statusCheckRollup: Check[]
  comments: { author?: { login: string }; body: string }[]
  mergeCommit: { oid: string } | null
}
type Outcome =
  | { kind: 'waiting'; on: string }
  | { kind: 'refused'; why: string; next?: string }
  | { kind: 'mergedButUnfinished'; left: string }
  | { kind: 'done'; did: string[]; thenRetire: string | null }
type Run = { n: string; kr: string[]; task: MessageView | null; root: string | null }
type Seen = { task: MessageView; terminal: string | null }

const failureOf = (error: unknown) => String((error as { stderr?: string }).stderr || (error as Error).message).trim()

async function viewOf(n: string): Promise<PullRequest> {
  return JSON.parse((await exec('gh', ['pr', 'view', n, '--json', PR_FIELDS])).stdout)
}

const lastDispatchedTerminal = (replies: MessageView[]) => lastDispatchOf(replies)?.terminal
const claimLive = (task: MessageView) => !!task.task?.claim && Date.parse(task.task.claim.until) > Date.now()
const terminalWhileClaimed = (task: MessageView) => (claimLive(task) ? task.labels.terminal : undefined)

export async function seenOf(task: MessageView): Promise<Seen> {
  const { replies } = await board().thread(task.id)
  return { task, terminal: terminalWhileClaimed(task) ?? lastDispatchedTerminal(replies) ?? null }
}

function ciVerdict(checks: Check[]): Outcome | null {
  if (!checks.length) return null
  const pending = checks.filter(checkPending)
  const failed = checks.filter((c) => !checkPending(c) && !checkPassed(c))
  if (failed.length) return { kind: 'refused', why: `CI 没过：${failed.map(checkName).join('、')}` }
  if (pending.length) return { kind: 'waiting', on: `CI 还在跑：${pending.map(checkName).join('、')}` }
  if (!checks.some(checkSucceeded)) return { kind: 'waiting', on: 'CI 只有跳过的 check，还没有跑过的' }
  return null
}

const onlyDocs = (pr: PullRequest) => pr.files.length > 0 && pr.files.every((f) => f.path.endsWith('.md'))
const reviewLineNamesHead = (line: string, head: string) =>
  NO_BLOCKER_REVIEW_LINE.test(line) && (line.match(SHA_PREFIX_A_REVIEW_NAMES) ?? []).some((sha) => head.startsWith(sha.toLowerCase()))
const reviewedAtHead = (pr: PullRequest) => pr.comments.some((c) => c.body.split('\n').some((line) => reviewLineNamesHead(line, pr.headRefOid)))

type CloudReview = { commit_sha: string | null; has_unresolved_findings: boolean | null }
type ReviewComment = { id: number; in_reply_to_id: number | null; original_commit_id: string; login: string; body: string }

function cloudCodexStatesOf(pr: PullRequest): CloudReview[] | null {
  const states = pr.comments.flatMap((c) => (c.author?.login === CLOUD_CODEX ? (CLOUD_CODEX_STATE.exec(c.body)?.[1] ?? []) : []))
  try {
    return states.flatMap((state) => Object.values(JSON.parse(state) as Record<string, CloudReview>))
  } catch {
    return null
  }
}

async function cloudCodexFindingsNotAnswered(pr: PullRequest): Promise<Outcome | null> {
  const states = cloudCodexStatesOf(pr)
  if (!states) return { kind: 'refused', why: '读不懂云端 Codex 评论里的 state，核不了它有没有没解决的发现', next: `在 PR 上评论 @codex review 让它重审，再跑 nawaban merge ${pr.number}` }
  const reviewed = states.filter((s) => s.has_unresolved_findings).map((s) => s.commit_sha)
  if (!reviewed.length) return null
  const listed = await stdoutOrNullOnFailure('gh', ['api', '--paginate', `repos/{owner}/{repo}/pulls/${pr.number}/comments?per_page=100`, '--jq', '.[] | {id, in_reply_to_id, original_commit_id, login: .user.login, body}'])
  if (listed === null) return { kind: 'waiting', on: '云端 Codex 有没解决的发现，但查不到是哪几条（gh api 失败）' }
  const comments: ReviewComment[] = listed.split('\n').filter(Boolean).map((line) => JSON.parse(line))
  const byCodex = (c: ReviewComment) => c.login === `${CLOUD_CODEX}[bot]`
  const findings = comments.filter((c) => byCodex(c) && !c.in_reply_to_id && reviewed.includes(c.original_commit_id))
  const unanswered = findings.filter((f) => !comments.some((c) => c.in_reply_to_id === f.id && !byCodex(c) && WHY_IT_DOES_NOT_BLOCK.test(c.body)))
  if (!findings.length) return { kind: 'refused', why: '云端 Codex 有没解决的发现，在它审的 commit 上找不到是哪几条', next: `在 PR 上评论 @codex review 让它重审，再跑 nawaban merge ${pr.number}` }
  if (!unanswered.length) return null
  return {
    kind: 'refused',
    why: `云端 Codex 有没解决的发现，${unanswered.length} 条没写为什么不挡`,
    next: [`逐条回复（修了就写修在哪个 commit），再跑 nawaban merge ${pr.number}：`, ...unanswered.map((f) => `gh api repos/{owner}/{repo}/pulls/${pr.number}/comments/${f.id}/replies -f body='不挡：<理由>'`)].join('\n  '),
  }
}

const needsNoRunWhateverItChanges = (pr: PullRequest, task: MessageView) =>
  task.channel !== PROJECT_WHOSE_PULL_REQUESTS_NEED_A_RUN || Date.parse(pr.createdAt) < Date.parse(PULL_REQUESTS_OPENED_BEFORE_NEED_NO_RUN)

async function whatUsersSeeChangedElseNull(pr: PullRequest): Promise<string | null> {
  const listedWithBothEndsOfARename = await stdoutOrNullOnFailure('git', ['diff', '-z', '--name-only', '--no-renames', `origin/main...${pr.headRefOid}`])
  const paths = listedWithBothEndsOfARename?.split('\0').filter(Boolean) ?? []
  if (!paths.length) return '核不出改了哪些文件，按用户能看到算'
  const seen = paths.find((path) => PATH_USERS_SEE.test(path))
  return seen ? `改了用户能看到的 ${seen}` : null
}

async function profilesThatWroteIt(task: MessageView, replies: MessageView[]): Promise<{ wrote: Set<string | null>; unrecognised: string[] }> {
  const terminals = everyTerminalDispatchedOn(replies).filter((address) => address !== process.env.HC_TERMINAL_ID)
  const dispatched = await Promise.all(terminals.map(terminalOf))
  const profiles = dispatched.map((t) => t && workerProfileOf(t))
  const claimed = await everyActorWhoClaimed(task)
  return {
    wrote: new Set([profile(), ...claimed.map((actor) => actor.slice(actor.lastIndexOf('+') + 1)), ...profiles]),
    unrecognised: terminals.filter((_, i) => !profiles[i]),
  }
}

async function notRunByAnAgentThatDidNotWriteIt(pr: PullRequest, task: MessageView): Promise<Outcome | null> {
  if (needsNoRunWhateverItChanges(pr, task)) return null
  const seen = await whatUsersSeeChangedElseNull(pr)
  if (!seen) return null
  const replies = (await everyReplyOf(task.id)).filter((r) => !r.deleted)
  const { wrote, unrecognised } = await profilesThatWroteIt(task, replies)
  if (unrecognised.length) {
    return {
      kind: 'refused',
      why: `${seen}，派过的终端 ${unrecognised.join('、')} 认不出是哪个会话，分不清真跑的是不是写的人`,
      next: `hc 一时读不到就重跑 nawaban merge ${pr.number}；hc get 里已没有它或它的 revive 标签，就新建一张票、换分支重开 PR`,
    }
  }
  const latestOfEachVerifier = new Map<string, string>()
  for (const { text, by } of replies) {
    const run = runVerdictOf(text)
    const verifier = by.profile
    if (run && verifier && AGENT_SESSION_PROFILE.test(verifier) && !wrote.has(verifier) && pr.headRefOid.startsWith(run.sha)) latestOfEachVerifier.set(verifier, run.verdict)
  }
  const head = pr.headRefOid.slice(0, 7)
  const key = task.labels.key ?? task.id
  const failedBy = [...latestOfEachVerifier].find(([, verdict]) => verdict === 'FAIL')?.[0]
  if (failedBy) return { kind: 'refused', why: `head ${head} 真跑 FAIL（${failedBy}）：修好再推，或由它重跑出 PASS` }
  if (latestOfEachVerifier.size) return null
  return {
    kind: 'refused',
    why: `${seen}，没有对 head ${head} 的真跑结论`,
    next: `叫没写过这张票的另一个会话真跑，由它自己记：nawaban event ${key} note $'真跑：PASS ${head}\\n改前：<证据>\\n改后：<证据>'（或 PASS+NOTES、FAIL），再跑 nawaban merge ${pr.number}`,
  }
}

type TriggerFilter = { types?: string | string[]; branches?: string | string[]; 'branches-ignore'?: string | string[]; tags?: unknown; 'tags-ignore'?: unknown } | null
const listOf = (v: string | string[]) => (Array.isArray(v) ? v : [v]).map(String)

const regExpEscaped = (c: string) => c.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')

function actionsFilterAsRegExp(glob: string) {
  let out = ''
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i]!
    const classEnd = c === '[' ? glob.indexOf(']', i) : -1
    if (c === '*' && glob[i + 1] === '*' && glob[i + 2] === '/') {
      out += '(?:.*/)?'
      i += 2
    } else if (c === '*' && glob[i + 1] === '*') {
      out += '.*'
      i++
    } else if (c === '*') out += '[^/]*'
    else if (c === '?' || c === '+') out += c
    else if (classEnd > i) {
      out += glob.slice(i, classEnd + 1)
      i = classEnd
    } else if (c === '\\' && i + 1 < glob.length) out += regExpEscaped(glob[++i]!)
    else out += regExpEscaped(c)
  }
  return new RegExp(`^${out}$`)
}

const globMatches = (glob: string, branch: string) => {
  try {
    return actionsFilterAsRegExp(glob).test(branch)
  } catch {
    return true
  }
}

const branchListMatches = (globs: string | string[], branch: string) =>
  listOf(globs).reduce((matched, glob) => (glob.startsWith('!') ? matched && !globMatches(glob.slice(1), branch) : matched || globMatches(glob, branch)), false)

function pushFiresOn(filter: TriggerFilter, branch: string) {
  if (!filter) return true
  if (filter.branches !== undefined) return branchListMatches(filter.branches, branch)
  if (filter['branches-ignore'] !== undefined) return !branchListMatches(filter['branches-ignore'], branch)
  return filter.tags === undefined && filter['tags-ignore'] === undefined
}

function runsOnThePullRequestHead(workflow: string, branch: string) {
  let on: unknown
  try {
    on = (parseYaml(workflow) as { on?: unknown } | null)?.on
  } catch {
    return true
  }
  if (!on) return true
  const triggers: Record<string, TriggerFilter> = typeof on === 'string' ? { [on]: null } : Array.isArray(on) ? Object.fromEntries(on.map((e) => [String(e), null])) : (on as Record<string, TriggerFilter>)
  return Object.entries(triggers).some(([event, filter]) =>
    PULL_REQUEST_EVENTS.includes(event)
      ? !filter?.types || listOf(filter.types).some((t) => PULL_REQUEST_TYPES_A_PUSH_FIRES.includes(t))
      : event === 'push' && pushFiresOn(filter, branch),
  )
}

async function workflowsOfHeadElseNull(pr: PullRequest): Promise<Outcome | null> {
  await stdoutOrNullOnFailure('git', ['fetch', '-q', 'origin', `pull/${pr.number}/head`])
  const workflows = await stdoutOrNullOnFailure('git', ['ls-tree', '--name-only', pr.headRefOid, '.github/workflows/'])
  if (workflows === null) return { kind: 'refused', why: `本地读不到 head ${pr.headRefOid.slice(0, 7)}，核不了它带不带 workflow：先 git fetch 再跑` }
  if (!workflows.trim()) return null
  const listed = await stdoutOrNullOnFailure('gh', ['run', 'list', '--commit', pr.headRefOid, '--json', 'name,status,conclusion'])
  if (listed === null) return { kind: 'waiting', on: `查不到 head ${pr.headRefOid.slice(0, 7)} 的 workflow run（gh run list 失败）` }
  const runs: { name: string; status: string; conclusion: string }[] = JSON.parse(listed)
  const failed = runs.filter((r) => r.status === 'completed' && r.conclusion !== 'success' && r.conclusion !== 'skipped')
  if (failed.length) return { kind: 'refused', why: `CI 没过：${failed.map((r) => r.name).join('、')}` }
  const running = runs.filter((r) => r.status !== 'completed')
  if (running.length) return { kind: 'waiting', on: `CI 还在跑：${running.map((r) => r.name).join('、')}` }
  if (runs.length) return null
  for (const path of workflows.split('\n').filter(Boolean)) {
    const text = await stdoutOrNullOnFailure('git', ['show', `${pr.headRefOid}:${path}`])
    if (text === null || runsOnThePullRequestHead(text, pr.headRefName)) return { kind: 'waiting', on: `${path} 会在 ${pr.headRefName} 上跑，head ${pr.headRefOid.slice(0, 7)} 还没有一次 run` }
  }
  return null
}

function heldByThisSession(task: MessageView): string | null {
  const claim = task.task?.claim
  const me = profile()
  const live = claim && Date.parse(claim.until) > Date.now()
  return live && claim.actor.endsWith(`+${me}`) ? null : `${task.labels.key ?? task.id} 不在 ${me} 手里：持票的 worker 才能合并（先 claim）`
}

async function gateBeforeTheIrreversibleMerge(pr: PullRequest, task: MessageView, kr: string[]): Promise<Outcome | null> {
  const notMine = heldByThisSession(task)
  if (notMine) return { kind: 'refused', why: notMine }
  if (pr.state !== 'OPEN') return { kind: 'refused', why: `PR #${pr.number} 是 ${pr.state}，不是 OPEN` }
  const ci = ciVerdict(pr.statusCheckRollup) ?? (await workflowsOfHeadElseNull(pr))
  if (ci) return ci
  if (!onlyDocs(pr) && !reviewedAtHead(pr)) {
    return { kind: 'refused', why: `没有对 head ${pr.headRefOid.slice(0, 7)} 的 review 无挡结论：评审无挡后跑 gh pr comment ${pr.number} --body "<评审者> review：无挡合并 ${pr.headRefOid}"（结论和 sha 写在同一行）` }
  }
  const unanswered = await cloudCodexFindingsNotAnswered(pr)
  if (unanswered) return unanswered
  const notRun = await notRunByAnAgentThatDidNotWriteIt(pr, task)
  if (notRun) return notRun
  if (kr.length) await board().as(profile()).reply(task.id, resultsOf(kr))
  const why = await mergeGate(`gh pr merge ${pr.number}`, process.cwd(), board(), DIR)
  if (why) return { kind: 'refused', why }
  const unreported = await whyNotCloseable(task.id)
  return unreported ? { kind: 'refused', why: `${unreported.split('\n')[0]}：合并前就要报，nawaban merge ${pr.number} ${unreportedKrFlags(unreported)}` } : null
}

const unreportedKrFlags = (why: string) => why.split('\n').slice(1).join(' ').match(/--kr "[^"]*"/g)?.join(' ') ?? '--kr "<KR 名>=<后值> 实测|预计"'

async function mergedAtHead(pr: PullRequest): Promise<boolean> {
  const again = await viewOf(String(pr.number)).catch(() => null)
  return again?.state === 'MERGED' && again.headRefOid === pr.headRefOid
}

async function mergeElseWhyNot(pr: PullRequest): Promise<string | null> {
  try {
    await exec('gh', ['pr', 'merge', String(pr.number), '--squash', '--match-head-commit', pr.headRefOid])
    return null
  } catch (error) {
    return (await mergedAtHead(pr)) ? null : `gh pr merge 失败：${failureOf(error)}`
  }
}

async function headCheckedOutCleanElseWhyNot(pr: PullRequest): Promise<string | null> {
  const head = (await stdoutOrNullOnFailure('git', ['rev-parse', 'HEAD']))?.trim()
  if (head !== pr.headRefOid) return `验收检查要在 PR head ${pr.headRefOid.slice(0, 7)} 上跑，这里是 ${head?.slice(0, 7) ?? '读不到的 HEAD'}：切到 PR 分支、pull 到 head 再跑`
  const status = await stdoutOrNullOnFailure('git', ['status', '--porcelain'])
  return status === null || status.trim() ? '工作区有没提交的改动，跑出来的不是 PR head：先提交或清掉' : null
}

const shQuoted = (s: string) => `'${s.replaceAll("'", `'\\''`)}'`

const mergeRetryingGithubHiccups = (pr: PullRequest, failedMark: string) => [
  `for pause in ${MERGE_RETRY_PAUSES_S.join(' ')} last; do`,
  `  out=$(gh pr merge ${pr.number} --squash --match-head-commit ${pr.headRefOid} 2>&1) && { printf '%s\\n' "$out"; exit 0; }`,
  `  printf '%s\\n' "$out" >&2`,
  `  [ "$pause" != last ] && printf '%s\\n' "$out" | grep -qE ${shQuoted(GITHUB_HICCUP)} || break`,
  `  sleep "$pause"`,
  'done',
  `printf '%s\\n' ${shQuoted(failedMark)} >&2`,
  'exit 1',
]

const eachCheckThenTheMerge = (checks: string[], pr: PullRequest, failedMark: string) =>
  [...checks.flatMap((c) => [`printf '%s\\n' ${shQuoted(`$ ${c}`)}`, `sh -c ${shQuoted(c)} || exit $?`]), ...mergeRetryingGithubHiccups(pr, failedMark)].join('\n')

function boardTasksRun(argv: string[], cwd: string): Promise<{ settled: { outcome?: string; task?: MessageView } | null; tail: string }> {
  return new Promise((done) => {
    const child = spawn('node', [CLI, 'board', 'tasks', 'run', ...argv], { cwd, stdio: ['ignore', 'pipe', 'pipe'] })
    let out = ''
    let tail = ''
    child.stdout.on('data', (chunk) => (out += chunk))
    child.stderr.on('data', (chunk) => (tail = (tail + chunk).slice(-CHECK_OUTPUT_TAIL_CHARS)))
    const settle = () => {
      try {
        done({ settled: JSON.parse(out), tail })
      } catch {
        done({ settled: null, tail })
      }
    }
    child.on('close', settle)
    child.on('error', (error) => done({ settled: null, tail: error.message }))
  })
}

async function checksThenMergeAsOneTasksRunElseWhyNot(pr: PullRequest, task: MessageView, checks: string[]): Promise<string | null> {
  const off = await headCheckedOutCleanElseWhyNot(pr)
  if (off) return off
  const top = (await stdoutOrNullOnFailure('git', ['rev-parse', '--show-toplevel']))?.trim()
  if (!top) return '读不到仓库根目录，验收检查要在那里跑'
  const as = profile()
  const failedMark = mergeFailedMarkNoCheckCanForge()
  await upstreamAnswer(['tasks', 'release', task.id, '--as', as])
  const { settled, tail } = await boardTasksRun([task.id, '--as', as, '--result', `验收检查全过，已合 PR #${pr.number}`, '--json', '--', 'sh', '-c', eachCheckThenTheMerge(checks, pr, failedMark)], top)
  if (settled?.outcome === 'completed') return null
  const shown = tail.trim() || '（没有输出）'
  if (settled?.outcome === 'failed' && tail.includes(failedMark)) {
    await reclaimedIfItLapsedInMyHands(await resolve(task.labels.key ?? task.id))
    if (await mergedAtHead(pr)) return null
    return `合并失败（GitHub），验收检查全过，票没记 failed、仍由你认领：GitHub 恢复后直接重跑 nawaban merge ${pr.number}：\n${shown}`
  }
  if (settled?.outcome === 'failed') return `验收检查没过，票记 failed（${settled.task?.task?.reason ?? '?'}），修好后重跑 merge 会重开它：\n${shown}`
  return `tasks run 没跑成，票已交还：先 nawaban claim ${task.labels.key ?? task.id} 再重跑 merge：\n${shown}`
}

async function failureElseNull(cmd: string, args: string[]): Promise<string | null> {
  try {
    await exec(cmd, args)
    return null
  } catch (error) {
    return failureOf(error)
  }
}

const sameText = async (a: string, b: string) => (await readFile(a, 'utf8').catch(() => null)) === (await readFile(b, 'utf8').catch(() => undefined))

const originOf = async (dir: string) => (await stdoutOrNullOnFailure('git', ['-C', dir, 'remote', 'get-url', 'origin']))?.trim() || null

async function pluginHoldElsePull(did: string[]): Promise<Outcome | null> {
  const plugin = pluginDir()
  const ours = await originOf(process.cwd())
  if (!ours || ours !== (await originOf(plugin))) return null
  const unfetched = await failureElseNull('git', ['-C', plugin, 'fetch', '-q', 'origin', 'main'])
  if (unfetched) return { kind: 'mergedButUnfinished', left: `插件 fetch 失败：${unfetched}` }
  const incoming = await stdoutOrNullOnFailure('git', ['-C', plugin, 'diff', '--name-only', 'HEAD', 'origin/main'])
  if (incoming === null) return { kind: 'mergedButUnfinished', left: '读不到插件要拉进来的改动' }
  if (incoming.split('\n').some((path) => path === SCHEMA_FILE || path.includes('migrat'))) {
    try {
      did.push(`插件改动里有 schema，已备份到 ${await copyOfTheBoardIn(DIR)}`)
    } catch (error) {
      return { kind: 'mergedButUnfinished', left: `插件要拉进来的改动里有 schema，备份失败：${failureOf(error)}` }
    }
  }
  const failed = await failureElseNull('git', ['-C', plugin, 'merge', '-q', '--ff-only', 'origin/main'])
  if (failed) return { kind: 'mergedButUnfinished', left: `插件 pull 失败：${failed}` }
  did.push('插件已 pull')
  const lockfiles = (await stdoutOrNullOnFailure('git', ['-C', plugin, 'ls-files', `*${LOCKFILE}`]))?.split('\n').filter(Boolean) ?? []
  for (const lockfile of lockfiles) {
    const dir = join(plugin, dirname(lockfile))
    if (await sameText(join(plugin, lockfile), join(dir, PNPM_INSTALLED_LOCKFILE))) continue
    const uninstalled = await failureElseNull('pnpm', ['--dir', dir, 'install', '--frozen-lockfile'])
    if (uninstalled) return { kind: 'mergedButUnfinished', left: `插件 ${lockfile} 和装好的依赖不一致，装依赖失败：${uninstalled}` }
    did.push(`插件 ${dirname(lockfile)} 依赖已装`)
  }
  const modInstaller = join(plugin, 'herdr', 'install-mod.sh')
  const unsynced = existsSync(modInstaller) ? await failureElseNull('sh', [modInstaller]) : null
  if (unsynced) return { kind: 'mergedButUnfinished', left: `Herdr mod 同步失败：${unsynced}` }
  return null
}

async function recordTheWorkerBeforeCloseUnsetsItsLabel(task: MessageView): Promise<Outcome | null> {
  const holder = terminalWhileClaimed(task)
  if (!holder) return null
  if (lastDispatchedTerminal((await board().thread(task.id)).replies) === holder) return null
  try {
    await board().as(profile()).reply(task.id, block('nawaban-dispatch@2', { worker: (await terminalOf(holder))?.name ?? holder, terminal: holder, accept: NEXT_ACCEPT }))
    return null
  } catch (error) {
    return { kind: 'mergedButUnfinished', left: `记 worker ${holder} 失败：${failureOf(error)}` }
  }
}

async function linkThenClose(task: MessageView, pr: PullRequest, did: string[]): Promise<Outcome | null> {
  const unrecorded = await recordTheWorkerBeforeCloseUnsetsItsLabel(task)
  if (unrecorded) return unrecorded
  const { replies } = await board().thread(task.id)
  const linked = replies.some((r) => r.blocks.some((b) => b.schema === 'nawaban-link' && (b.data as { kind: string; ref: string }).kind === 'pr' && (b.data as { ref: string }).ref === pr.url))
  try {
    if (!linked) await board().as(profile()).reply(task.id, block('nawaban-link@1', { kind: 'pr', ref: pr.url }))
  } catch (error) {
    return { kind: 'mergedButUnfinished', left: `补 pr link 失败：${failureOf(error)}` }
  }
  const key = task.labels.key ?? task.id
  const unclosed = (await resolve(key)).task?.state === 'completed'
    ? await forgetTheClaimOf(task.id).then(() => null, (error: Error) => error.message)
    : await closeDone(key).then(() => null, (error: Error) => error.message)
  if (unclosed) return { kind: 'mergedButUnfinished', left: `close ${key} --done 失败：${unclosed}` }
  did.push(`${key} 已关`)
  return null
}

async function whyNotRetirable(terminal: string, root: string): Promise<string | null> {
  const t = await terminalOf(terminal)
  if (t?.state !== 'live' || !t.cwd) return `worker ${terminal} 不是在跑的终端`
  if (t.labels?.role === 'orchestrator') return `${terminal} 是编排者，不收`
  if (!existsSync(t.cwd)) return null
  if ((await mainCheckoutRealPathOf(t.cwd)) !== root) return `worker ${terminal} 不在本仓库`
  if ((await realpath(t.cwd)) === root) return `${terminal} 的 cwd 是主检出，不删`
  const status = await stdoutOrNullOnFailure('git', ['-C', t.cwd, 'status', '--porcelain'])
  return status === null || status.trim() ? `${t.cwd} 有没提交的改动，worktree 留着` : null
}

async function terminalStartedInThisWorktree(root: string): Promise<string | null> {
  const me = process.env.HC_TERMINAL_ID
  const cwd = me ? (await terminalOf(me))?.cwd : null
  const here = (await stdoutOrNullOnFailure('git', ['rev-parse', '--show-toplevel']))?.trim()
  const samePlace = !!cwd && !!here && existsSync(cwd) && (await realpath(cwd)) === (await realpath(here))
  return samePlace && (await realpath(here)) !== root ? me! : null
}

async function keepTheWorkerElseRetire(closed: MessageView, root: string, did: string[]): Promise<Outcome> {
  const terminal = (await seenOf(closed)).terminal ?? (await terminalStartedInThisWorktree(root))
  if (!terminal) return { kind: 'done', did, thenRetire: null }
  const kept = (why: string): Outcome => ({ kind: 'done', did: [...did, why], thenRetire: null })
  const worker = await terminalOf(terminal)
  const theWorkerItselfMerges = process.env.HC_TERMINAL_ID === terminal
  const as = theWorkerItselfMerges ? profile() : worker ? workerProfileOf(worker) : null
  const ofTheWorker = (actor: string | null | undefined) => !!as && !!actor?.endsWith(`+${as}`)
  const others = (await all({ channel: closed.channel, state: 'open' })).filter((t) => t.id !== closed.id)
  const held = others.find((t) => terminalWhileClaimed(t) === terminal || ofTheWorker(live(t)?.actor))
  if (held) return kept(`${terminal} 还有 ${held.labels.key ?? held.id}，留着`)
  if (worker?.state !== 'live') return kept(`worker ${terminal} 已不在`)
  const inItsWorktree = !!worker.cwd && existsSync(worker.cwd)
  if (inItsWorktree && !theWorkerItselfMerges) return kept(`worker ${terminal} 留着：merge 不在它的终端里跑，由编排者收`)
  const given = inItsWorktree ? others.find((t) => ofTheWorker(t.task?.for)) : undefined
  if (given) return kept(`${given.labels.key ?? given.id} 指派给它，留着：跑 nawaban claim --ready 领`)
  const whyNot = await whyNotRetirable(terminal, root)
  if (whyNot) return { kind: 'mergedButUnfinished', left: whyNot }
  return { kind: 'done', did: [...did, `叫外面的 retire 收 worker ${terminal}`], thenRetire: terminal }
}

async function theOneTicketOfThisProjectThePullRequestNames(pr: PullRequest, root: string): Promise<MessageView | null> {
  const project = await projectOf(DIR, root)
  if (!project) return null
  const [only, ...more] = tasksThePullRequestNames(pr, (await all({ channel: project, state: 'all' })).filter((t) => t.task?.state !== 'canceled'))
  return more.length ? null : (only ?? null)
}

async function refusedWhereTheRepositoryHasItsOwnMergeScript(pr: PullRequest, task: MessageView): Promise<Outcome | null> {
  const stale = await failureElseNull('git', ['fetch', '-q', 'origin', 'main'])
  if (stale) return { kind: 'refused', why: `git fetch origin main 失败，核不了仓库有没有自己的合并脚本：${stale}` }
  const script = await ownMergeScriptOf(process.cwd())
  return script ? { kind: 'refused', why: `这个仓库用 ${script} 合并，nawaban merge 不跑它的闸`, next: `跑 ${script} ${pr.number}，合完 ${finishAfterOwnScript(task.labels.key ?? task.id)}` } : null
}

async function outcomeOf(r: Run): Promise<Outcome> {
  const pr = await viewOf(r.n)
  if (!r.root) return { kind: 'refused', why: '在本仓库的 worktree 里跑 merge' }
  const name = WORKTREE_BRANCH.exec(pr.headRefName)?.[1]
  r.task = (name ? await ticketOfTheWorktreeNamed(name) : null) ?? (await theOneTicketOfThisProjectThePullRequestNames(pr, r.root))
  if (!r.task) return { kind: 'refused', why: `分支 ${pr.headRefName} 找不到票（要 wt/<票号小写>），PR 标题和正文的 Closes/Fixes/Refs 也没认出本项目唯一一张票` }
  r.root = (await repositoryOfProject(r.task.channel)) ?? r.root
  const alreadyMerged = pr.state === 'MERGED' && !!pr.mergeCommit
  if (!alreadyMerged) {
    const ownScript = await refusedWhereTheRepositoryHasItsOwnMergeScript(pr, r.task)
    if (ownScript) return ownScript
    r.task = await reclaimedIfItLapsedInMyHands(r.task)
    const gate = await gateBeforeTheIrreversibleMerge(pr, r.task, r.kr)
    if (gate) return gate
    const checks = checksOf((await board().thread(r.task.id)).replies)
    const failed = checks.length ? await checksThenMergeAsOneTasksRunElseWhyNot(pr, r.task, checks) : await mergeElseWhyNot(pr)
    if (failed) return { kind: 'refused', why: failed }
  }
  const did = [`PR #${pr.number} 已合`]
  const pluginHold = await pluginHoldElsePull(did)
  const mainCheckoutIsThePlugin = (await realpath(pluginDir()).catch(() => null)) === r.root
  if (!mainCheckoutIsThePlugin) {
    const pulled = await failureElseNull('git', ['-C', r.root, 'pull', '--ff-only'])
    if (pulled) return { kind: 'mergedButUnfinished', left: `主检出 pull 失败：${pulled}` }
    did.push('主检出已 pull')
  }
  const unclosed = await linkThenClose(r.task, pr, did)
  return pluginHold ?? unclosed ?? keepTheWorkerElseRetire(r.task, r.root, did)
}

const noteOf = (o: Exclude<Outcome, { kind: 'waiting' }>, n: string) =>
  o.kind === 'done' ? `merge: 已合 PR #${n}，${o.did.slice(1).join('，')}` : o.kind === 'refused' ? `merge: 拒合 — ${o.why}` : `merge: 已合未收完 — ${o.left}`

const lineOf = (o: Exclude<Outcome, { kind: 'waiting' }>, n: string) =>
  o.kind === 'done' ? `已合 PR #${n}，${o.did.slice(1).join('，')}` : o.kind === 'refused' ? `拒合 PR #${n}：${o.why}` : `已合 PR #${n}，没收完：${o.left}`

async function tellOrchestrator(r: Run, line: string) {
  const orch = await orchestratorToReportTo(r.root, r.task)
  if (!orch) return process.stderr.write(`没有活着的编排者可告知：${line}\n`)
  const failed = await failureElseNull('hc', ['send', orch, line])
  if (failed) process.stderr.write(`hc send ${orch} 失败（${failed}）：${line}\n`)
}

async function noteElseWhyNot(r: Run, note: string): Promise<string | null> {
  try {
    if (r.task) await board().as(profile()).reply(r.task.id, note)
    return null
  } catch (error) {
    return `票上记不下：${failureOf(error)}`
  }
}

async function unfinished(r: Run, o: Exclude<Outcome, { kind: 'waiting' | 'done' }>): Promise<never> {
  const note = noteOf(o, r.n)
  const unrecorded = await noteElseWhyNot(r, note)
  await tellOrchestrator(r, `${r.task?.labels.key ?? ''} PR #${r.n} ${note}${unrecorded ? `（${unrecorded}）` : ''}`.replace(/\s*\n\s*/g, ' ').trim())
  throw new Refused(lineOf(o, r.n) + (unrecorded ? `（${unrecorded}）` : ''), EXIT_CODE[o.kind], (o.kind === 'refused' && o.next) || `修好后重跑 nawaban merge ${r.n}`)
}

async function report(o: Outcome, r: Run): Promise<Said> {
  if (o.kind === 'waiting') throw new Refused(`PR #${r.n} 还在等：${o.on}`, EXIT_CODE.waiting, `过一会儿再跑 nawaban merge ${r.n}`)
  if (o.kind !== 'done') return unfinished(r, o)
  const unrecorded = await noteElseWhyNot(r, noteOf(o, r.n))
  if (unrecorded) return unfinished(r, { kind: 'mergedButUnfinished', left: `${unrecorded}，worker 没收` })
  const said = { done: lineOf(o, r.n), json: { pr: Number(r.n), ticket: r.task?.labels.key ?? null, did: o.did, retired: o.thenRetire } }
  if (!o.thenRetire) return said
  const notStarted = await failureElseNull('hc', ['run', '--bg', '--rm', '--no-notify', '--no-parent', '--cwd', r.root!, 'env', ...envReachingThisBoardWithoutToken(), 'node', CLI, 'retire', o.thenRetire, '--yes', '--wait', RETIRE_RETRIES_WHILE_THE_WORKER_OR_THE_MACHINE_IS_BUSY_FOR])
  return notStarted ? unfinished(r, { kind: 'mergedButUnfinished', left: `起不来收 worker 的 retire：${notStarted}，重跑 merge 会再收` }) : said
}

export function merge(argv: string[]): Promise<number> {
  return answer(argv, async () => {
    let parsed
    try {
      parsed = parseArgs({ args: argv, allowPositionals: true, options: { kr: { type: 'string', multiple: true }, json: { type: 'boolean' } } })
    } catch {
      throw new Refused(USAGE, EXIT.misused)
    }
    const [n] = parsed.positionals
    if (parsed.positionals.length !== 1 || !/^\d+$/.test(n!)) throw new Refused(USAGE, EXIT.misused)
    process.env.GH_TOKEN = await githubTokenOf(process.cwd())
    const r: Run = { n: n!, kr: parsed.values.kr ?? [], task: null, root: await mainCheckoutRealPathOf(process.cwd()) }
    profile()
    return report(await outcomeOf(r), r)
  })
}
