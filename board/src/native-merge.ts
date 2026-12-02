import { execFile, spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { readFile, realpath } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { parseArgs, promisify } from 'node:util'
import { block, board, type MessageView } from '@vercel/board'
import { checksOf, ownMergeScriptOf, finishAfterOwnScript, ticketOfTheWorktreeNamed } from './dispatch.ts'
import { everyTerminalDispatchedOn, terminalOf, workerProfileOf } from './terminals.ts'
import { githubTokenOf } from './github-account.ts'
import { repositoryOfProject } from './repos.ts'
import { checkName, checkPassed, checkPending, checkSucceeded, type Check } from './pulls.ts'
import { copyOfTheBoardIn } from './backup.ts'
import { closeDone, everyActorWhoClaimed, everyReplyOf, forgetTheClaimOf, key, profile, reclaimedIfItLapsedInMyHands, resolve, runVerdictOf, sayNothingIsRegistered } from './tasks.ts'
import { answer, EXIT, Refused, type Said } from './said.ts'
import { DIR, mainCheckoutRealPathOf, stdoutOrNullOnFailure } from './host.ts'

const exec = promisify(execFile)
const USAGE = '用法：nawaban merge <PR 号> --native [--dry-run]'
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
const LOCKFILE = 'pnpm-lock.yaml'
const PNPM_INSTALLED_LOCKFILE = 'node_modules/.pnpm/lock.yaml'
const UPSTREAM_MANIFEST = 'board/package.json'
const UPSTREAM_VERSION_MOVED = /^[-+]\s*"@vercel\/board":/m
const CHECK_OUTPUT_TAIL_CHARS = 2000
export const pluginDir = () => process.env.NAWABAN_PLUGIN_DIR ?? join(homedir(), '.nawaban', 'plugin')

export type PullRequest = {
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
export type Outcome =
  | { kind: 'waiting'; on: string }
  | { kind: 'refused'; why: string; next?: string }
  | { kind: 'mergedButUnfinished'; left: string }
  | { kind: 'done'; did: string[] }

export const failureOf = (error: unknown) => String((error as { stderr?: string }).stderr || (error as Error).message).trim()

export async function viewOf(n: string): Promise<PullRequest> {
  return JSON.parse((await exec('gh', ['pr', 'view', n, '--json', PR_FIELDS])).stdout)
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
  return { kind: 'waiting', on: `head ${pr.headRefOid.slice(0, 7)} 带 workflow，还没有一次 run` }
}

export function heldByThisSession(task: MessageView): string | null {
  const claim = task.task?.claim
  const me = profile()
  const live = claim && Date.parse(claim.until) > Date.now()
  return live && claim.actor.endsWith(`+${me}`) ? null : `${task.labels.key ?? task.id} 不在 ${me} 手里：持票的 worker 才能合并（先 claim）`
}

export async function gateBeforeTheIrreversibleMerge(pr: PullRequest, task: MessageView): Promise<Outcome | null> {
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
  return notRunByAnAgentThatDidNotWriteIt(pr, task)
}

export async function mergedAtHead(pr: PullRequest): Promise<boolean> {
  const again = await viewOf(String(pr.number)).catch(() => null)
  return again?.state === 'MERGED' && again.headRefOid === pr.headRefOid
}

export async function mergeElseWhyNot(pr: PullRequest): Promise<string | null> {
  try {
    await exec('gh', ['pr', 'merge', String(pr.number), '--squash', '--match-head-commit', pr.headRefOid])
    return null
  } catch (error) {
    return (await mergedAtHead(pr)) ? null : `gh pr merge 失败：${failureOf(error)}`
  }
}

export async function headCheckedOutCleanElseWhyNot(pr: PullRequest): Promise<string | null> {
  const head = (await stdoutOrNullOnFailure('git', ['rev-parse', 'HEAD']))?.trim()
  if (head !== pr.headRefOid) return `验收检查要在 PR head ${pr.headRefOid.slice(0, 7)} 上跑，这里是 ${head?.slice(0, 7) ?? '读不到的 HEAD'}：切到 PR 分支、pull 到 head 再跑`
  const status = await stdoutOrNullOnFailure('git', ['status', '--porcelain'])
  return status === null || status.trim() ? '工作区有没提交的改动，跑出来的不是 PR head：先提交或清掉' : null
}

export async function failureElseNull(cmd: string, args: string[]): Promise<string | null> {
  try {
    await exec(cmd, args)
    return null
  } catch (error) {
    return failureOf(error)
  }
}

const sameText = async (a: string, b: string) => (await readFile(a, 'utf8').catch(() => null)) === (await readFile(b, 'utf8').catch(() => undefined))

const originOf = async (dir: string) => (await stdoutOrNullOnFailure('git', ['-C', dir, 'remote', 'get-url', 'origin']))?.trim() || null

export async function pluginHoldElsePull(did: string[], backupFirstElseNull: (plugin: string, incoming: string[]) => Promise<string | null>): Promise<Outcome | null> {
  const plugin = pluginDir()
  const ours = await originOf(process.cwd())
  if (!ours || ours !== (await originOf(plugin))) return null
  const unfetched = await failureElseNull('git', ['-C', plugin, 'fetch', '-q', 'origin', 'main'])
  if (unfetched) return { kind: 'mergedButUnfinished', left: `插件 fetch 失败：${unfetched}` }
  const incoming = await stdoutOrNullOnFailure('git', ['-C', plugin, 'diff', '--name-only', 'HEAD', 'origin/main'])
  if (incoming === null) return { kind: 'mergedButUnfinished', left: '读不到插件要拉进来的改动' }
  const why = await backupFirstElseNull(plugin, incoming.split('\n'))
  if (why) {
    try {
      did.push(`插件改动里有 ${why}，已备份到 ${await copyOfTheBoardIn(DIR)}`)
    } catch (error) {
      return { kind: 'mergedButUnfinished', left: `插件要拉进来的改动里有 ${why}，备份失败：${failureOf(error)}` }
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

export async function refusedWhereTheRepositoryHasItsOwnMergeScript(pr: PullRequest, task: MessageView): Promise<Outcome | null> {
  const stale = await failureElseNull('git', ['fetch', '-q', 'origin', 'main'])
  if (stale) return { kind: 'refused', why: `git fetch origin main 失败，核不了仓库有没有自己的合并脚本：${stale}` }
  const script = await ownMergeScriptOf(process.cwd())
  return script ? { kind: 'refused', why: `这个仓库用 ${script} 合并，nawaban merge 不跑它的闸`, next: `跑 ${script} ${pr.number}，合完 ${finishAfterOwnScript(task.labels.key ?? task.id)}` } : null
}

const merged = (pr: PullRequest) => pr.state === 'MERGED' && !!pr.mergeCommit

async function upstreamVersionMovesElseNull(plugin: string, incoming: string[]): Promise<string | null> {
  if (!incoming.includes(UPSTREAM_MANIFEST)) return null
  const diff = await stdoutOrNullOnFailure('git', ['-C', plugin, 'diff', 'HEAD', 'origin/main', '--', UPSTREAM_MANIFEST])
  return diff === null || UPSTREAM_VERSION_MOVED.test(diff) ? '@vercel/board 升版本' : null
}

const tailOfAFailedCheckElseNull = (check: string, cwd: string | undefined) =>
  new Promise<string | null>((done) => {
    const child = spawn('sh', ['-c', check], { cwd, stdio: ['ignore', 'pipe', 'pipe'] })
    let tail = ''
    const keepTheTail = (chunk: Buffer) => void (tail = (tail + chunk).slice(-CHECK_OUTPUT_TAIL_CHARS))
    child.stdout.on('data', keepTheTail)
    child.stderr.on('data', keepTheTail)
    child.on('close', (code) => done(code === 0 ? null : tail.trim() || `退出码 ${code}`))
    child.on('error', (error) => done(error.message))
  })

async function checksPassedElseWhyNot(pr: PullRequest, task: MessageView): Promise<string | null> {
  const checks = checksOf(await everyReplyOf(task.id))
  if (!checks.length) return null
  const off = await headCheckedOutCleanElseWhyNot(pr)
  if (off) return off
  const top = (await stdoutOrNullOnFailure('git', ['rev-parse', '--show-toplevel']))?.trim()
  for (const check of checks) {
    const failed = await tailOfAFailedCheckElseNull(check, top)
    if (failed !== null) return `验收检查没过：${check}\n${failed}`
  }
  return null
}

export async function closedWithItsLinkElseWhyNot(task: MessageView, pr: Pick<PullRequest, 'number' | 'url'>): Promise<string | null> {
  try {
    const linked = (await everyReplyOf(task.id)).some((r) => r.blocks.some((b) => b.schema === 'nawaban-link' && (b.data as { ref?: string }).ref === pr.url))
    if (!linked) await board().as(profile()).reply(task.id, block('nawaban-link@1', { kind: 'pr', ref: pr.url }))
    if ((await resolve(task.id)).task?.state === 'completed') await forgetTheClaimOf(task.id)
    else await closeDone(task.id, `PR #${pr.number}`)
    return null
  } catch (error) {
    return `关票失败：${failureOf(error)}`
  }
}

async function mainCheckoutPulledElseWhyNot(root: string, did: string[]): Promise<string | null> {
  if ((await realpath(pluginDir()).catch(() => null)) === root) return null
  const failed = await failureElseNull('git', ['-C', root, 'pull', '--ff-only'])
  if (failed) return `主检出 pull 失败：${failed}`
  did.push('主检出已 pull')
  return null
}

const gatesHeld = async (pr: PullRequest, task: MessageView, heldAs: (task: MessageView) => Promise<MessageView>) =>
  (await refusedWhereTheRepositoryHasItsOwnMergeScript(pr, task)) ?? (await gateBeforeTheIrreversibleMerge(pr, await heldAs(task)))

async function rehearsed(pr: PullRequest, task: MessageView): Promise<Said> {
  const close = `vb tasks complete ${task.id} "PR #${pr.number}"`
  const refused = merged(pr) ? null : await gatesHeld(pr, task, async (t) => t)
  if (refused?.kind === 'waiting') throw new Refused(`演练：PR #${pr.number} 还在等：${refused.on}`, EXIT.waiting)
  if (refused?.kind === 'refused') throw new Refused(`演练：拒合 PR #${pr.number}：${refused.why}`, EXIT.refused, refused.next)
  const checks = checksOf(await everyReplyOf(task.id)).length
  const unrun = checks ? `，验收检查 ${checks} 条演练不跑` : ''
  const would = merged(pr) ? `PR #${pr.number} 已合，会补关：${close}` : `闸都过了${unrun}，会 gh pr merge ${pr.number} --squash --match-head-commit ${pr.headRefOid}，再 ${close}`
  return { done: `演练：${would}`, json: { pr: pr.number, ticket: key(task), dryRun: true } }
}

async function outcomeOf(pr: PullRequest, task: MessageView, root: string): Promise<Outcome> {
  if (!merged(pr)) {
    const refused = await gatesHeld(pr, task, reclaimedIfItLapsedInMyHands)
    if (refused) return refused
    const failed = await checksPassedElseWhyNot(pr, task)
    if (failed) return { kind: 'refused', why: failed }
    const lostWhileTheChecksRan = heldByThisSession(await reclaimedIfItLapsedInMyHands(await resolve(task.id)))
    if (lostWhileTheChecksRan) return { kind: 'refused', why: `验收检查跑完时 ${lostWhileTheChecksRan}` }
    const unmerged = await mergeElseWhyNot(pr)
    if (unmerged) return { kind: 'refused', why: unmerged }
  }
  const did = [`PR #${pr.number} 已合`]
  const unclosed = await closedWithItsLinkElseWhyNot(task, pr)
  if (unclosed) return { kind: 'mergedButUnfinished', left: unclosed }
  did.push(`${key(task)} 已关`)
  const pluginHold = await pluginHoldElsePull(did, upstreamVersionMovesElseNull)
  if (pluginHold) return pluginHold
  const unpulled = await mainCheckoutPulledElseWhyNot(root, did)
  return unpulled ? { kind: 'mergedButUnfinished', left: unpulled } : { kind: 'done', did }
}

type Settled = Exclude<Outcome, { kind: 'waiting' }>

const noteOf = (o: Settled, n: number) =>
  o.kind === 'done' ? `merge: 已合 PR #${n}，${o.did.slice(1).join('，')}` : o.kind === 'refused' ? `merge: 拒合 — ${o.why}` : `merge: 已合未收完 — ${o.left}`

const lineOf = (o: Settled, n: number) =>
  o.kind === 'done' ? `已合 PR #${n}，${o.did.slice(1).join('，')}` : o.kind === 'refused' ? `拒合 PR #${n}：${o.why}` : `已合 PR #${n}，没收完：${o.left}`

async function reported(o: Outcome, pr: PullRequest, task: MessageView): Promise<Said> {
  const rerun = `nawaban merge ${pr.number} --native`
  if (o.kind === 'waiting') throw new Refused(`PR #${pr.number} 还在等：${o.on}`, EXIT.waiting, `过一会儿再跑 ${rerun}`)
  const unrecorded = await board()
    .as(profile())
    .reply(task.id, noteOf(o, pr.number))
    .then(
      () => '',
      (error) => `（票上记不下：${failureOf(error)}）`,
    )
  if (o.kind === 'done' && !unrecorded) return { done: lineOf(o, pr.number), json: { pr: pr.number, ticket: key(task), did: o.did } }
  throw new Refused(lineOf(o, pr.number) + unrecorded, EXIT.refused, (o.kind === 'refused' && o.next) || `修好后重跑 ${rerun}`)
}

export function mergeNatively(argv: string[]): Promise<number> {
  return answer(argv, async () => {
    let positionals: string[]
    let values: { 'dry-run'?: boolean; kr?: string[] }
    try {
      ;({ positionals, values } = parseArgs({ args: argv, allowPositionals: true, options: { json: { type: 'boolean' }, 'dry-run': { type: 'boolean' }, kr: { type: 'string', multiple: true } } }))
    } catch {
      throw new Refused(USAGE, EXIT.misused)
    }
    const [n] = positionals
    if (positionals.length !== 1 || !/^\d+$/.test(n!)) throw new Refused(USAGE, EXIT.misused)
    if (values.kr) sayNothingIsRegistered()
    profile()
    process.env.GH_TOKEN = await githubTokenOf(process.cwd())
    const here = await mainCheckoutRealPathOf(process.cwd())
    if (!here) throw new Refused('在本仓库的 worktree 里跑 merge')
    const pr = await viewOf(n!)
    const name = WORKTREE_BRANCH.exec(pr.headRefName)?.[1]
    const task = name ? await ticketOfTheWorktreeNamed(name) : null
    if (!task) throw new Refused(`分支 ${pr.headRefName} 找不到票：--native 只认 wt/<票号小写>`, EXIT.refused, `换分支名重开 PR，或去掉 --native`)
    if (values['dry-run']) return rehearsed(pr, task)
    return reported(await outcomeOf(pr, task, (await repositoryOfProject(task.channel)) ?? here), pr, task)
  })
}
