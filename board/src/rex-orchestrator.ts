import { block, type Board, type MessageView } from '@vercel/board'
import { execFile } from 'node:child_process'
import { existsSync, symlinkSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { promisify } from 'node:util'
import {
  DomainError,
  ensureSchemasOnce,
  isClaimLive,
  listAllTasks,
  listProjectsCached,
  profile,
  resolveTask,
  taskKey,
  taskTitle,
  writeOrchHint,
} from './daemon-store.ts'
import { workerRulesOfTheInstalledPstackElseNull } from './dispatch.ts'
import { createRexClient, type RexClient } from './rex.ts'

const execFileAsync = promisify(execFile)

export const REX_AGENTS_CHANNEL = 'rex-agents'
export type RexWorkerCli = 'claude' | 'codex' | 'agy'

const CRITERIA_RE = /^ {0,3}#{1,6}\s+(?:acceptance criteria|验收|完成标准|完成)(?:\s|$)/im

export interface RexAgentData {
  id: string
  project: string
  role: 'orchestrator' | 'worker'
  rex_host: string | null
  rex_session: string | null
  rex_block: string | null
  worktree: string | null
  branch: string | null
  task_key: string | null
  agent_cli: string | null
  session_id: string | null
}

export interface RexAgentEntry {
  msgId: string
  status: 'live' | 'retired'
  data: RexAgentData
  updatedAt: string
}

async function ensureRexSchemas(b: Board, dir?: string): Promise<void> {
  await ensureSchemasOnce(b, dir)
  await Promise.all([
    b.createSchema({ name: 'nwr-agent', version: 1, description: 'Rex orchestrator or worker registration.', schema: { type: 'object', required: ['id', 'project', 'role'] } }).catch(() => {}),
    b.createSchema({ name: 'nwr-dispatch', version: 1, description: 'Rex worker dispatch record.', schema: { type: 'object', required: ['worker', 'orchestrator'] } }).catch(() => {}),
    b.createSchema({ name: 'nwr-checks', version: 1, description: 'Custom merge checks.', schema: { type: 'object', required: ['checks'] } }).catch(() => {}),
  ])
}

async function runGit(cwd: string, args: string[], timeout = 15_000): Promise<{ ok: boolean; stdout: string; stderr: string }> {
  try {
    const res = await execFileAsync('git', ['-C', cwd, ...args], { timeout })
    return { ok: true, stdout: res.stdout.trim(), stderr: res.stderr.trim() }
  } catch (err) {
    const e = err as { stdout?: string; stderr?: string; message?: string }
    return { ok: false, stdout: (e.stdout ?? '').trim(), stderr: (e.stderr ?? e.message ?? '').trim() }
  }
}

function parseRexAgent(m: MessageView): RexAgentEntry | null {
  const blk = m.blocks.find((bl) => bl.schema === 'nwr-agent')
  if (!blk) return null
  const status = m.labels.status === 'retired' ? 'retired' : 'live'
  return { msgId: m.id, status, data: blk.data as unknown as RexAgentData, updatedAt: m.createdAt }
}

export async function listRexAgents(
  b: Board,
  filter: { project?: string; role?: 'orchestrator' | 'worker'; status?: 'live' | 'retired' | 'all' } = {},
): Promise<RexAgentEntry[]> {
  const label: Record<string, string> = {}
  if (filter.project) label.project = filter.project.toLowerCase()
  if (filter.role) label.role = filter.role
  if (filter.status && filter.status !== 'all') label.status = filter.status

  const out: RexAgentEntry[] = []
  for (let after: string | undefined; ; ) {
    const page = await b
      .threads({ channel: REX_AGENTS_CHANNEL, label: Object.keys(label).length ? label : undefined, after, limit: 200 })
      .catch(() => ({ threads: [], cursor: undefined }))
    for (const t of page.threads) {
      const parsed = parseRexAgent(t.message)
      if (parsed) out.push(parsed)
    }
    if (page.threads.length < 200 || !page.cursor) return out
    after = page.cursor
  }
}

export async function getRexOrchestrator(b: Board, project: string): Promise<RexAgentEntry | null> {
  const list = await listRexAgents(b, { project, role: 'orchestrator', status: 'live' })
  return list[0] ?? null
}

async function registerRexAgent(b: Board, data: RexAgentData, dir: string): Promise<RexAgentEntry> {
  await ensureRexSchemas(b, dir)
  const labels: Record<string, string> = {
    role: data.role,
    project: data.project.toLowerCase(),
    status: 'live',
    agent: data.id,
  }
  if (data.rex_block) labels.block = data.rex_block
  if (data.rex_host) labels.host = data.rex_host
  if (data.task_key) labels.task = data.task_key

  const summary = `${data.role}:${data.project}${data.task_key ? ` ${data.task_key}` : ''}${data.rex_block ? ` [${data.rex_host ? `${data.rex_host}:` : ''}${data.rex_block}]` : ''}`
  const res = await b.post(REX_AGENTS_CHANNEL, `${summary}\n${block('nwr-agent@1', { ...data })}`)
  await b.label(res.id, { set: labels })
  if (data.role === 'orchestrator') {
    writeOrchHint(dir, data.project, { sessionId: data.session_id, terminalId: null, rexBlock: data.rex_block })
  }
  return { msgId: res.id, status: 'live', data, updatedAt: res.createdAt }
}

export function buildRexWorkerCommand(
  cli: RexWorkerCli,
  brief: string,
  opts: { model?: string; effort?: string; title?: string; poteto?: boolean; pstackWorkerMd?: string | null },
): string[] {
  const usePoteto = opts.poteto !== false
  const workerMd = opts.pstackWorkerMd ?? null
  const effectiveBrief =
    usePoteto && cli === 'claude'
      ? `/pstack:poteto-mode ${workerMd ? `Read ${workerMd} before anything else.\n` : ''}${brief}`
      : usePoteto && workerMd
        ? `Read ${workerMd} before anything else.\n${brief}`
        : brief

  if (cli === 'claude') {
    return [
      'claude',
      ...(opts.title ? ['-n', opts.title] : []),
      ...(opts.model ? ['--model', opts.model] : []),
      ...(opts.effort ? ['--effort', opts.effort] : []),
      effectiveBrief,
    ]
  }
  if (cli === 'codex') {
    return [
      'codex',
      ...(opts.model ? ['-m', opts.model] : []),
      ...(opts.effort ? ['-c', `model_reasoning_effort=${opts.effort}`] : []),
      effectiveBrief,
    ]
  }
  return [
    'agy',
    ...(opts.model ? ['--model', opts.model] : []),
    ...(opts.effort ? ['--effort', opts.effort] : []),
    '-i',
    effectiveBrief,
  ]
}

export async function declareRexOrchestrator(
  b: Board,
  dir: string,
  input: { project: string; sessionId?: string | null; rexBlock?: string | null; rexHost?: string | null },
  rex: RexClient = createRexClient(),
  env: Record<string, string | undefined> = process.env,
): Promise<{ agent: RexAgentEntry; replaced: string[] }> {
  const proj = listProjectsCached(dir).find((p) => p.name === input.project.toLowerCase())
  if (!proj) throw new DomainError(`项目未注册：${input.project}`)

  const rexBlock = input.rexBlock ?? env.REX_BLOCK ?? null
  const who = rexBlock ? await rex.whoami().catch(() => null) : null
  const sessionId =
    input.sessionId ??
    env.ANTIGRAVITY_CONVERSATION_ID ??
    env.CLAUDE_CODE_SESSION_ID ??
    env.CODEX_THREAD_ID ??
    null
  const id = rexBlock ? `orch:${proj.name}:${rexBlock}` : `orch:${proj.name}:${sessionId ?? profile(env)}`
  const replaced: string[] = []

  for (const old of await listRexAgents(b, { project: proj.name, role: 'orchestrator', status: 'live' })) {
    await b.label(old.msgId, { set: { status: 'retired' } })
    replaced.push(old.data.id)
  }

  const agent = await registerRexAgent(
    b,
    {
      id,
      project: proj.name,
      role: 'orchestrator',
      rex_host: input.rexHost ?? env.NAWABAN_HOST ?? env.NWR_HOST ?? null,
      rex_session: who?.session_id ?? null,
      rex_block: rexBlock,
      worktree: proj.path,
      branch: null,
      task_key: null,
      agent_cli: null,
      session_id: sessionId,
    },
    dir,
  )
  return { agent, replaced }
}

async function createRexWorktree(repoRoot: string, key: string, activeWorktrees: Set<string>): Promise<{ path: string; branch: string }> {
  await runGit(repoRoot, ['fetch', '-q', 'origin', 'main'], 10_000).catch(() => {})
  const hasOriginMain = (await runGit(repoRoot, ['rev-parse', '--verify', 'origin/main'], 3_000)).ok
  const baseRef = hasOriginMain ? 'origin/main' : 'HEAD'

  const baseSlug = key.toLowerCase()
  let slug = baseSlug
  let wtPath = join(dirname(repoRoot), `${basename(repoRoot)}-${slug}`)
  for (let n = 2; activeWorktrees.has(wtPath); n++) {
    slug = `${baseSlug}-r${n}`
    wtPath = join(dirname(repoRoot), `${basename(repoRoot)}-${slug}`)
  }
  const branch = `wt/${slug}`

  if (existsSync(wtPath)) return { path: wtPath, branch }
  const branchExists = (await runGit(repoRoot, ['show-ref', '--verify', `refs/heads/${branch}`], 3_000)).ok
  const added = await runGit(
    repoRoot,
    branchExists ? ['worktree', 'add', wtPath, branch] : ['worktree', 'add', '-b', branch, wtPath, baseRef],
    15_000,
  )
  if (!added.ok) throw new DomainError(`建 worktree 失败：${added.stderr || added.stdout}`)

  const parentModules = join(repoRoot, 'node_modules')
  const wtModules = join(wtPath, 'node_modules')
  if (existsSync(parentModules) && !existsSync(wtModules)) {
    try {
      symlinkSync(parentModules, wtModules)
    } catch {}
  }
  return { path: wtPath, branch }
}

export interface RexDispatchOpts {
  taskRef: string
  agentCli?: RexWorkerCli
  model?: string
  effort?: string
  host?: string | null
  remoteCwd?: string
  brief?: string
  checks?: string[]
  toAgentId?: string
  force?: boolean
  noPoteto?: boolean
  pstackWorkerMd?: string | null
}

export async function dispatchRexWorker(
  b: Board,
  dir: string,
  opts: RexDispatchOpts,
  rex: RexClient = createRexClient(),
  env: Record<string, string | undefined> = process.env,
): Promise<{ agent: RexAgentEntry; woken: boolean }> {
  const task = await resolveTask(b, opts.taskRef)
  const st = task.task?.state
  if (st === 'completed' || st === 'canceled') throw new DomainError(`${taskKey(task)} 已关闭（${st}），不能派发`)
  if (!opts.force && !CRITERIA_RE.test(task.text)) {
    throw new DomainError(`${taskKey(task)} 正文缺少验收标准（## Acceptance criteria / ## 验收），补齐后再派或加 --force`)
  }

  const proj = listProjectsCached(dir).find((p) => p.name === task.channel.toLowerCase())
  if (!proj) throw new DomainError(`项目 ${task.channel} 未在 repos.json 注册`)
  const [orch, liveWorkers] = await Promise.all([
    getRexOrchestrator(b, proj.name),
    listRexAgents(b, { project: proj.name, role: 'worker', status: 'live' }),
  ])
  if (!orch) throw new DomainError(`项目 ${proj.name} 没有活着的编排者（先跑 nawaban orchestrator --backend rex）`)

  const key = taskKey(task)
  const title = taskTitle(task)
  const actor = b.as(profile(env))
  await ensureRexSchemas(b, dir)

  if (opts.checks?.length) {
    await actor.reply(task.id, block('nwr-checks@1', { checks: opts.checks }))
  }

  if (opts.toAgentId) {
    const existing = liveWorkers.find((a) => a.data.id === opts.toAgentId || a.data.rex_block === opts.toAgentId)
    if (!existing?.data.rex_block) throw new DomainError(`找不到活着的 worker：${opts.toAgentId}`)
    const openTasks = await listAllTasks(b, { channel: proj.name, state: 'claimed' })
    const busy = openTasks.some((t) => isClaimLive(t) && existing.data.task_key === taskKey(t))
    let woken = false
    if (!busy || opts.force) {
      woken = await rex.send({
        host: existing.data.rex_host,
        session: existing.data.rex_session,
        block: existing.data.rex_block,
        text: `${key} 已指派给你：跑 nawaban board tasks claim ${task.id} --lease 1h && nawaban board read ${task.id}，完成后跑 nawaban tell ${key} --backend rex "<总结>"`,
        enter: true,
      })
    }
    await actor.reply(task.id, block('nwr-dispatch@1', { worker: existing.data.id, orchestrator: orch.data.id, reused: true }))
    return { agent: existing, woken }
  }

  const isRemote = Boolean(opts.host)
  const activeWorktrees = new Set(liveWorkers.map((w) => w.data.worktree).filter((p): p is string => Boolean(p)))
  const wt = isRemote
    ? { path: opts.remoteCwd ?? proj.path, branch: `wt/${key.toLowerCase()}` }
    : await createRexWorktree(proj.path, key, activeWorktrees)

  const cli: RexWorkerCli = opts.agentCli ?? 'claude'
  const workerBrief = [
    `任务：${key} ${title}（#${task.id}）`,
    `worktree：${wt.path}（分支 ${wt.branch}）`,
    `开始前先跑：nawaban board tasks claim ${task.id} --lease 1h && nawaban board read ${task.id}`,
    ...(opts.brief ? [`补充要求：${opts.brief}`] : []),
    `可逆决策自主拍板，票上验收标准即全部门槛；完成后跑 nawaban tell ${key} --backend rex "<一句回报>"。`,
  ].join('\n')

  const pstackMd =
    opts.pstackWorkerMd !== undefined
      ? opts.pstackWorkerMd
      : opts.noPoteto
        ? null
        : await workerRulesOfTheInstalledPstackElseNull()

  const cmd = buildRexWorkerCommand(cli, workerBrief, {
    model: opts.model ?? task.labels.model,
    effort: opts.effort ?? task.labels.effort,
    title: `${key} ${title.slice(0, 24)}`,
    poteto: !opts.noPoteto,
    pstackWorkerMd: pstackMd,
  })

  const spawnEnv: Record<string, string> = {
    NAWABAN_BOARD_DIR: dir,
    NAWABAN_BACKEND: 'rex',
    ...(opts.host ? { NAWABAN_HOST: opts.host } : {}),
  }

  const spawned = await rex.spawn({
    host: opts.host ?? null,
    session: isRemote ? null : orch.data.rex_session,
    cwd: wt.path,
    label: `w-${key.toLowerCase()}`,
    env: spawnEnv,
    cmd,
    focus: false,
  })

  const agent = await registerRexAgent(
    b,
    {
      id: `worker:${key}:${spawned.block}`,
      project: proj.name,
      role: 'worker',
      rex_host: spawned.host,
      rex_session: spawned.session,
      rex_block: spawned.block,
      worktree: wt.path,
      branch: wt.branch,
      task_key: key,
      agent_cli: cli,
      session_id: null,
    },
    dir,
  )

  await actor.reply(task.id, block('nwr-dispatch@1', { worker: agent.data.id, orchestrator: orch.data.id, rex_block: spawned.block, rex_host: spawned.host }))
  return { agent, woken: true }
}

export async function tellRexOrchestrator(
  b: Board,
  taskRef: string,
  message: string,
  rex: RexClient = createRexClient(),
  env: Record<string, string | undefined> = process.env,
): Promise<{ delivered: boolean; target: string | null }> {
  const task = await resolveTask(b, taskRef)
  const orch = await getRexOrchestrator(b, task.channel)
  const line = `回报：${taskKey(task)} ${message}`
  if (orch?.data.rex_block) {
    const localHost = env.NAWABAN_HOST ?? env.NWR_HOST
    const targetHost = orch.data.rex_host && orch.data.rex_host !== localHost ? orch.data.rex_host : null
    const ok = await rex.send({
      host: targetHost,
      session: orch.data.rex_session,
      block: orch.data.rex_block,
      text: line,
      enter: true,
    })
    if (ok) return { delivered: true, target: orch.data.id }
  }
  await b.as(profile(env)).reply(task.id, `回报未送达：${line}`)
  return { delivered: false, target: orch?.data.id ?? null }
}

export async function retireRexWorkers(
  b: Board,
  dir: string,
  opts: { project?: string; force?: boolean } = {},
  rex: RexClient = createRexClient(),
): Promise<{ retired: string[]; kept: string[]; dirtySkipped: string[] }> {
  const workers = await listRexAgents(b, { project: opts.project, role: 'worker', status: 'live' })
  const retired: string[] = []
  const kept: string[] = []
  const dirtySkipped: string[] = []

  for (const w of workers) {
    const task = w.data.task_key ? await resolveTask(b, w.data.task_key).catch(() => null) : null
    const closed = !task || task.task?.state === 'completed' || task.task?.state === 'canceled'
    const alive = w.data.rex_block ? await rex.isAlive({ host: w.data.rex_host, block: w.data.rex_block }) : false

    if (!opts.force && !closed && alive) {
      kept.push(w.data.id)
      continue
    }

    if (!opts.force && !w.data.rex_host && w.data.worktree && existsSync(w.data.worktree)) {
      const st = await runGit(w.data.worktree, ['status', '--porcelain'], 3_000)
      if (st.ok && st.stdout.length > 0) {
        dirtySkipped.push(w.data.id)
        continue
      }
    }

    if (w.data.rex_block && alive) {
      await rex.close({ host: w.data.rex_host, block: w.data.rex_block }).catch(() => false)
    }

    if (!w.data.rex_host && w.data.worktree && existsSync(w.data.worktree)) {
      const proj = listProjectsCached(dir).find((p) => p.name === w.data.project.toLowerCase())
      if (proj && w.data.worktree !== proj.path) {
        await runGit(proj.path, ['worktree', 'remove', '--force', w.data.worktree], 10_000).catch(() => {})
      }
    }

    await b.label(w.msgId, { set: { status: 'retired' } })
    retired.push(w.data.id)
  }

  return { retired, kept, dirtySkipped }
}
