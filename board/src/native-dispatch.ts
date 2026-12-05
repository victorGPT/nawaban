import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { basename, dirname } from 'node:path'
import { parseArgs, promisify } from 'node:util'
import { block, board, type MessageView } from '@vercel/board'
import { ACCEPTED_BY_THE_BODY, CHECKS_HEAD, CHECKS_NOTE, KICKOFF_OVERRIDES_WORKER_RULES, MERGE_LINE, NEXT_BRIEF, readFirst, REPORT_ONE_LINE_ONLY, reportLinesOf, saysWhatCountsAsDone, SPEND_ROUND_TRIPS_LINE, workerRulesOfTheInstalledPstackElseNull, workerTitle } from './dispatch.ts'
import { stdoutOrNullOnFailure } from './host.ts'
import { quietly, said } from './native.ts'
import { repositoryOfProject } from './repos.ts'
import { answer, Refused, upstreamAnswer } from './said.ts'
import { orchestratorFor } from './terminals.ts'
import { key, live, profile, resolve, sessionProfile } from './tasks.ts'

const PROJECTS_ON_THE_NATIVE_DISPATCH = ['nawaban']
const CLOSED_STATES = ['completed', 'canceled', 'failed']
const TERMINAL_NAME_CHARS = 32
const MERGE_LINE_OF_THE_NATIVE_MERGE = MERGE_LINE.replace('nawaban merge <PR 号>', 'nawaban merge <PR 号> --native')
const MODEL_WHEN_NONE_IS_NAMED = 'opus'
const ENV_NAMING_THIS_BOARD_NOT_ITS_TOKEN = ['NAWABAN_BOARD_DIR', 'NAWABAN_BOARD_PORT', 'BOARD_URL']
const INPUT_BOX_EMPTY_UNTIL_SOMEONE_TYPES = 'CLAUDE_CODE_ENABLE_PROMPT_SUGGESTION=false'
const USAGE = '用法：nawaban dispatch <票> --native [--brief "<票正文之外的>"] [--check \'<验收命令>\']... [--model <m>] [--no-poteto]'

type Worktree = { path: string; branch: string; from: string; branchIsNew: boolean }

const git = async (root: string, ...args: string[]) => {
  if ((await stdoutOrNullOnFailure('git', ['-C', root, ...args])) === null) throw new Refused(`git ${args.join(' ')} 失败`)
}

async function worktreeFor(root: string, name: string): Promise<Worktree> {
  const path = `${dirname(root)}/${basename(root)}-${name}`
  const branch = `wt/${name}`
  if (existsSync(path)) throw new Refused(`${path} 还在`, 1, '先收掉旧 worker：nawaban retire --yes <它的终端>，再派')
  await git(root, 'fetch', '-q', 'origin', 'main')
  await git(root, 'worktree', 'prune')
  const kept = (await stdoutOrNullOnFailure('git', ['-C', root, 'rev-parse', '--verify', '-q', `refs/heads/${branch}`])) !== null
  await git(root, 'worktree', 'add', '-q', ...(kept ? [path, branch] : ['--no-track', '-b', branch, path, 'origin/main']))
  return { path, branch, from: kept ? `接着 ${branch} 上已有的提交` : '已从 origin/main 拉好', branchIsNew: !kept }
}

const briefFor = (ref: string, id: string, as: string, wt: Worktree, brief: string, checks: string[], rules: string | null) =>
  [
    ...(rules ? [readFirst(rules)] : []),
    `任务：${ref}（vb read ${id} --limit 500 看全文和全部历史。环境里 BOARD_PROFILE=${as} 是你的看板身份，票已指派给它：先 vb tasks claim ${id} --lease 1h，进展 vb reply ${id} -- '<一句>'，决定和链接照 nawaban 技能记）`,
    `worktree：${wt.path}（分支 ${wt.branch}，${wt.from}；只在这里改，只在 ${wt.branch} 上提交和开 PR，不另开分支）。${MERGE_LINE_OF_THE_NATIVE_MERGE}`,
    ...(rules ? [KICKOFF_OVERRIDES_WORKER_RULES] : []),
    brief,
    `验收：${ACCEPTED_BY_THE_BODY}`,
    ...(checks.length ? [CHECKS_HEAD, ...checks.map((c) => `  ${c}`)] : []),
    SPEND_ROUND_TRIPS_LINE,
    REPORT_ONE_LINE_ONLY,
    ...reportLinesOf(ref),
  ].join('\n')

async function removed(root: string, wt: Worktree) {
  await stdoutOrNullOnFailure('git', ['-C', root, 'worktree', 'remove', '--force', wt.path])
  if (wt.branchIsNew) await stdoutOrNullOnFailure('git', ['-C', root, 'branch', '-D', wt.branch])
}

async function assignedBeforeTheWorkerCanClaim(task: MessageView, as: string, principal: string, root: string, wt: Worktree): Promise<string[]> {
  const keptFor = task.task?.for
  try {
    await quietly(said)(['tasks', 'assign', task.id, ...(task.task?.owner === principal ? [as] : ['--pool'])])
  } catch (error) {
    await removed(root, wt)
    throw error
  }
  return ['tasks', 'assign', task.id, ...(keptFor ? [keptFor.slice(keptFor.lastIndexOf('+') + 1)] : ['--pool'])]
}

async function startedElseUndone(root: string, wt: Worktree, name: string, argv: string[], assignedAsBefore: string[]): Promise<string> {
  try {
    const address = JSON.parse((await promisify(execFile)('hc', ['run', '--bg', '--outlive-parent', '--json', '--name', name.slice(0, TERMINAL_NAME_CHARS), '--cwd', wt.path, ...argv])).stdout).address
    if (!address) throw new Error('hc run 没给地址')
    return address
  } catch (error) {
    await upstreamAnswer(assignedAsBefore).catch(() => undefined)
    await removed(root, wt)
    throw new Refused(`hc run 失败，worktree 已删，指派已还原：${String((error as { stderr?: string }).stderr || (error as Error).message).trim()}`)
  }
}

async function recordedAfterTheHandover(address: string, ref: string, work: () => Promise<unknown>) {
  try {
    await work()
  } catch (error) {
    throw new Refused(`已派给 hc ${address}，但记到 ${ref} 上失败：${(error as Error).message}`)
  }
}

export function dispatchNatively(argv: string[]): Promise<number> {
  return answer(argv, async () => {
    const { values: a, positionals } = parseArgs({ args: argv, allowPositionals: true, options: { brief: { type: 'string' }, check: { type: 'string', multiple: true }, model: { type: 'string' }, 'no-poteto': { type: 'boolean' }, json: { type: 'boolean' } } })
    const [ref] = positionals
    if (!ref || positionals.length > 1) throw new Refused(USAGE, 2)
    const task = await resolve(ref)
    if (!PROJECTS_ON_THE_NATIVE_DISPATCH.includes(task.channel)) throw new Refused(`--native 先只派 ${PROJECTS_ON_THE_NATIVE_DISPATCH.join('、')} 的票，${ref} 在 ${task.channel}`, 1, '去掉 --native')
    if (CLOSED_STATES.includes(task.task?.state ?? '')) throw new Refused(`${ref} 已经是 ${task.task?.state}，不开着`)
    const held = live(task)?.actor.split('+').at(-1)
    if (held) throw new Refused(`${ref} 还由 ${held} 持着，新 worker 领不到`, 1, `让它停手后交还：vb tasks release ${task.id} --as ${held}，再派`)
    if (!saysWhatCountsAsDone(task.text.split('\n').slice(1).join('\n'))) throw new Refused(`${ref} 的正文没有完成标准`, 1, '在票正文加一节「## Acceptance criteria」（或 验收、完成标准），逐条写怎样算做完')
    const root = await repositoryOfProject(task.channel)
    if (!root) throw new Refused(`项目 ${task.channel} 在 repos.json 里没登记 git 仓库`)
    const orch = await orchestratorFor(root)
    if (!orch) throw new Refused('没有活着的编排者收回报', 1, '在本仓库的编排者终端里跑，或给它打上 role=orchestrator 标签')
    const name = key(task).toLowerCase()
    const session = randomUUID()
    const as = sessionProfile('cc', session)
    const model = a.model ?? task.labels.model ?? MODEL_WHEN_NONE_IS_NAMED
    const effort = task.labels.effort
    const checks = a.check ?? []
    const { principal } = (await upstreamAnswer(['whoami'])) as { principal: string }
    const wt = await worktreeFor(root, name)
    const poteto = !a['no-poteto']
    const brief = briefFor(key(task), task.id, as, wt, a.brief ?? NEXT_BRIEF, checks, poteto ? await workerRulesOfTheInstalledPstackElseNull() : null)
    const env = [`BOARD_PROFILE=${as}`, ...ENV_NAMING_THIS_BOARD_NOT_ITS_TOKEN.flatMap((k) => (process.env[k] ? [`${k}=${process.env[k]}`] : [])), INPUT_BOX_EMPTY_UNTIL_SOMEONE_TYPES]
    const assignedAsBefore = await assignedBeforeTheWorkerCanClaim(task, as, principal, root, wt)
    const address = await startedElseUndone(root, wt, name, ['env', ...env, 'claude', '-n', workerTitle(task.text.split('\n')[0]!, key(task)), '--session-id', session, '--model', model, ...(effort ? ['--effort', effort] : []), poteto ? `/pstack:poteto-mode ${brief}` : brief], assignedAsBefore)
    await recordedAfterTheHandover(address, key(task), async () => {
      await quietly(said)(['label', task.id, `terminal=${address}`])
      await board().as(profile()).reply(task.id, block('nawaban-dispatch@2', { worker: name, terminal: address, accept: ACCEPTED_BY_THE_BODY, orchestrator: orch, agent: 'claude', model }))
      if (checks.length) await board().as(profile()).reply(task.id, `${CHECKS_NOTE}${JSON.stringify(checks)}`)
    })
    return {
      done: `派出 ${key(task)} → hc ${address} · ${wt.path} · 指派给 ${as} · 回报给 ${orch}`,
      json: { ticket: key(task), terminal: address, worktree: wt.path, branch: wt.branch, profile: as, orchestrator: orch },
    }
  })
}
