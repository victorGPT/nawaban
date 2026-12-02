import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { realpath } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { block, board, type MessageView } from '@vercel/board'
import { checksOf, ticketOfTheWorktreeNamed } from './dispatch.ts'
import { orchestratorToReportTo } from './terminals.ts'
import { githubTokenOf } from './github-account.ts'
import { projectOf, repositoryOfProject, tasksThePullRequestNames } from './repos.ts'
import { all, closeDone, forgetTheClaimOf, profile, reclaimedIfItLapsedInMyHands, resolve } from './tasks.ts'
import { answer, EXIT, Refused, upstreamAnswer, type Said } from './said.ts'
import { DIR, mainCheckoutRealPathOf, stdoutOrNullOnFailure } from './host.ts'
import { failureElseNull, failureOf, gateBeforeTheIrreversibleMerge, headCheckedOutCleanElseWhyNot, mergedAtHead, mergeElseWhyNot, pluginDir, pluginHoldElsePull, refusedWhereTheRepositoryHasItsOwnMergeScript, viewOf, type Outcome, type PullRequest } from './native-merge.ts'

const USAGE = '用法：nawaban merge <PR 号>'
const WORKTREE_BRANCH = /^wt\/(.+)$/
const SCHEMA_FILE = 'board/src/schemas.ts'
const EXIT_CODE = { waiting: EXIT.waiting, refused: EXIT.refused, mergedButUnfinished: EXIT.refused, done: EXIT.done } as const
const CLI = fileURLToPath(new URL('./cli.ts', import.meta.url))
const CHECK_OUTPUT_TAIL_CHARS = 2000
const MERGE_RETRY_PAUSES_S = [2, 4, 8]
const GITHUB_HICCUP = 'GraphQL|HTTP 5[0-9][0-9]'
const mergeFailedMarkNoCheckCanForge = () => `nawaban: gh pr merge 没成 ${randomUUID()}`

type Run = { n: string; task: MessageView | null; root: string | null }

const schemaIncomingElseNull = async (_plugin: string, incoming: string[]) => (incoming.some((path) => path === SCHEMA_FILE || path.includes('migrat')) ? 'schema' : null)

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

async function linkThenClose(task: MessageView, pr: PullRequest, did: string[]): Promise<Outcome | null> {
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

async function theOneTicketOfThisProjectThePullRequestNames(pr: PullRequest, root: string): Promise<MessageView | null> {
  const project = await projectOf(DIR, root)
  if (!project) return null
  const [only, ...more] = tasksThePullRequestNames(pr, (await all({ channel: project, state: 'all' })).filter((t) => t.task?.state !== 'canceled'))
  return more.length ? null : (only ?? null)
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
    const gate = await gateBeforeTheIrreversibleMerge(pr, r.task)
    if (gate) return gate
    const checks = checksOf((await board().thread(r.task.id)).replies)
    const failed = checks.length ? await checksThenMergeAsOneTasksRunElseWhyNot(pr, r.task, checks) : await mergeElseWhyNot(pr)
    if (failed) return { kind: 'refused', why: failed }
  }
  const did = [`PR #${pr.number} 已合`]
  const pluginHold = await pluginHoldElsePull(did, schemaIncomingElseNull)
  const mainCheckoutIsThePlugin = (await realpath(pluginDir()).catch(() => null)) === r.root
  if (!mainCheckoutIsThePlugin) {
    const pulled = await failureElseNull('git', ['-C', r.root, 'pull', '--ff-only'])
    if (pulled) return { kind: 'mergedButUnfinished', left: `主检出 pull 失败：${pulled}` }
    did.push('主检出已 pull')
  }
  const unclosed = await linkThenClose(r.task, pr, did)
  if (pluginHold ?? unclosed) return (pluginHold ?? unclosed)!
  const given = (await all({ channel: r.task.channel, state: 'open' })).find((t) => t.task?.for?.endsWith(`+${profile()}`))
  return { kind: 'done', did: given ? [...did, `${given.labels.key ?? given.id} 指派给你：跑 nawaban claim --ready 领`] : did }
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
  if (unrecorded) return unfinished(r, { kind: 'mergedButUnfinished', left: unrecorded })
  return { done: lineOf(o, r.n), json: { pr: Number(r.n), ticket: r.task?.labels.key ?? null, did: o.did } }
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
    const r: Run = { n: n!, task: null, root: await mainCheckoutRealPathOf(process.cwd()) }
    profile()
    return report(await outcomeOf(r), r)
  })
}
