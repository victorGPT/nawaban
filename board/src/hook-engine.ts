import { block, type Board } from '@vercel/board'
import { execFile } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { promisify } from 'node:util'
import { resolveBackend } from './backend.ts'
import {
  atomicWrite,
  claimTokenFor,
  ensureSchemasOnce,
  fastBoardStatus,
  findProjectByPath,
  isClaimLive,
  listAllTasks,
  matchesOrchHint,
  profile,
  readOrchHint,
  registerProjectInRepos,
  resolveTask,
  taskKey,
  taskTitle,
  writeOrchHint,
  type BoardHandle,
  type ProjectConfig,
} from './daemon-store.ts'
import { whyThisGhWriteMustNotRun } from './github-account.ts'
import { syncStalledNote } from './github-sync-status.ts'
import {
  checkGlobalToolGuards,
  checkOrchestratorToolGuard,
  extractAndValidateAskCards,
  extractRetiringTerminals,
  hasGhCommandWord,
  type NormalizedTool,
} from './hook-guards.ts'
import { inboxLine, stillOpenLine } from './orchestrator.ts'
import { formatOsc7501 } from './osc7501.ts'
import { openInboxItems, pageText, webAnswers, type InboxItem, type WebAnswer } from './page.ts'
import { declareRexOrchestrator } from './rex-orchestrator.ts'
import { hcListTerminals, hcTerminalJson } from './terminals.ts'

const execFileAsync = promisify(execFile)

export type Harness = 'claude' | 'agy'

export interface HookInput {
  session_id?: string
  conversationId?: string
  cwd?: string
  workspacePaths?: string[]
  prompt?: string
  lastUserInput?: string
  last_assistant_message?: string
  transcriptPath?: string
  transcript_path?: string
  stop_hook_active?: boolean
  executionNum?: number
  invocationNum?: number
  tool_name?: string
  tool_input?: { file_path?: string; path?: string; command?: string }
  toolCall?: { name?: string; args?: Record<string, string> }
  agent_id?: string
}

export interface HookVerdict {
  exitCode: number
  stdout?: string
  stderr?: string
  tty?: string
}

const DECLARE_RE = /^\s*(?:\/nawaban:orchestrator|\/nwr:orchestrator|\$orchestrator|\$nawaban:orchestrator)\b/
const RENEW_INTERVAL_MS = 30 * 60 * 1000
const ORCHESTRATOR_COMPACT_WINDOW = '250000'
const HC_PROBE_TIMEOUT_MS = 3_000
const HOLDS_THE_DECISION_MAKER_ANSWERS = new Set(['needs_input', 'awaiting_approval'])

const renewedMemory = new Map<string, number>()
const hcRoleCache = new Map<string, { role: string | null; checkedAt: number }>()
const HC_ROLE_CACHE_TTL_MS = 10_000

export function resetHookCaches(): void {
  renewedMemory.clear()
  hcRoleCache.clear()
}

export function invalidateHcRoleCache(terminalId?: string, role?: string | null): void {
  if (!terminalId) {
    hcRoleCache.clear()
    return
  }
  if (role !== undefined) {
    hcRoleCache.set(terminalId, { role, checkedAt: Date.now() })
    return
  }
  hcRoleCache.delete(terminalId)
}

function parseInput(raw: string): HookInput | null {
  try {
    return raw.trim() ? (JSON.parse(raw) as HookInput) : {}
  } catch {
    return null
  }
}

function resolveCwd(input: HookInput, defaultCwd?: string, env?: Record<string, string | undefined>): string {
  return input.cwd || input.workspacePaths?.[0] || defaultCwd || env?.CLAUDE_PROJECT_DIR || process.cwd()
}

function resolveSession(input: HookInput): string | null {
  return input.session_id || input.conversationId || null
}

function normalizeToolCall(input: HookInput): NormalizedTool {
  if (input.toolCall?.name) {
    const args = input.toolCall.args ?? {}
    return {
      name: input.toolCall.name,
      filePath: args.Path ?? args.TargetFile ?? args.AbsolutePath ?? args.SearchPath ?? args.DirectoryPath ?? '',
      command: args.CommandLine ?? '',
    }
  }
  return {
    name: input.tool_name ?? '',
    filePath: input.tool_input?.file_path ?? input.tool_input?.path ?? '',
    command: input.tool_input?.command ?? '',
  }
}

function denyVerdict(harness: Harness, reason: string): HookVerdict {
  return harness === 'agy'
    ? { exitCode: 0, stdout: JSON.stringify({ decision: 'deny', reason }) }
    : { exitCode: 2, stderr: reason }
}

function allowVerdict(harness: Harness, warning?: string): HookVerdict {
  if (harness === 'agy') {
    return { exitCode: 0, stdout: JSON.stringify(warning ? { decision: 'allow', reason: warning } : { decision: 'allow' }) }
  }
  return { exitCode: 0, stdout: warning ? JSON.stringify({ systemMessage: warning }) : '' }
}

function emptyVerdict(harness: Harness): HookVerdict {
  return { exitCode: 0, stdout: harness === 'agy' ? '{}' : '' }
}

function emitContext(harness: Harness, text: string, tty?: string): HookVerdict {
  if (!text) return { exitCode: 0, stdout: harness === 'agy' ? '{}' : '', tty }
  if (harness === 'agy') {
    return { exitCode: 0, stdout: JSON.stringify({ injectSteps: [{ systemMessage: { systemMessage: text } }] }), tty }
  }
  return { exitCode: 0, stdout: JSON.stringify({ hookSpecificOutput: { additionalContext: text } }), tty }
}

function renewStampKey(dir: string, actor: string): string {
  return `${dir}::${actor}`
}

function isRenewThrottled(dir: string, actor: string, now = Date.now()): boolean {
  const memKey = renewStampKey(dir, actor)
  const lastMem = renewedMemory.get(memKey)
  if (lastMem !== undefined && now - lastMem < RENEW_INTERVAL_MS) return true
  const stampFile = join(dir, 'renewed', actor)
  try {
    const mtimeMs = statSync(stampFile).mtimeMs
    renewedMemory.set(memKey, mtimeMs)
    return now - mtimeMs < RENEW_INTERVAL_MS
  } catch {
    return false
  }
}

function markRenewed(dir: string, actor: string, now = Date.now()): void {
  renewedMemory.set(renewStampKey(dir, actor), now)
  try {
    const stampDir = join(dir, 'renewed')
    mkdirSync(stampDir, { recursive: true })
    writeFileSync(join(stampDir, actor), new Date(now).toISOString() + '\n')
  } catch {}
}

function actorForHook(harness: Harness, input: HookInput, env: Record<string, string | undefined>): string {
  if (env.BOARD_PROFILE) return env.BOARD_PROFILE.toLowerCase()
  const sid = resolveSession(input)
  if (sid) return `${harness === 'agy' ? 'agy' : 'cc'}-${sid.slice(0, 8)}`.toLowerCase()
  return profile(env)
}

export function tryFastHook(
  dir: string,
  harness: Harness,
  event: string,
  rawStdin: string,
  opts?: { cwd?: string; env?: Record<string, string | undefined> },
): HookVerdict | null {
  const input = parseInput(rawStdin)
  if (!input) return event === 'PreToolUse' ? allowVerdict(harness) : emptyVerdict(harness)
  const env = opts?.env ?? process.env

  if (event === 'PreToolUse') {
    const tool = normalizeToolCall(input)
    const globalRefusal = checkGlobalToolGuards(tool)
    if (globalRefusal) return denyVerdict(harness, globalRefusal)

    if (tool.command) {
      if (extractRetiringTerminals(tool.command).length > 0) return null
      if (hasGhCommandWord(tool.command)) return null
    }

    const cwd = resolveCwd(input, opts?.cwd, env)
    const proj = findProjectByPath(dir, cwd)
    const sessionId = resolveSession(input)
    if (!input.agent_id && proj) {
      if (env.HC_TERMINAL_ID) {
        const cached = hcRoleCache.get(env.HC_TERMINAL_ID)
        if (!cached || Date.now() - cached.checkedAt >= HC_ROLE_CACHE_TTL_MS) return null
        if (cached.role === 'orchestrator') {
          const refusal = checkOrchestratorToolGuard(proj, cwd, dir, tool)
          if (refusal) return denyVerdict(harness, refusal)
        }
      } else {
        const hint = readOrchHint(dir, proj.name)
        if (matchesOrchHint(hint, sessionId, env)) {
          const refusal = checkOrchestratorToolGuard(proj, cwd, dir, tool)
          if (refusal) return denyVerdict(harness, refusal)
        }
      }
    }
    return allowVerdict(harness)
  }

  if (event === 'PostToolUse') {
    const actor = actorForHook(harness, input, env)
    if (isRenewThrottled(dir, actor)) return emptyVerdict(harness)
    return null
  }

  if (event === 'PreInvocation' && harness === 'agy' && input.invocationNum !== undefined && input.invocationNum > 0) {
    return emptyVerdict(harness)
  }

  return null
}

async function execStdout(cmd: string, args: string[], env: Record<string, string | undefined>, timeout = HC_PROBE_TIMEOUT_MS): Promise<string | null> {
  try {
    const res = await execFileAsync(cmd, args, { env: env as NodeJS.ProcessEnv, timeout })
    return res.stdout.trim()
  } catch {
    return null
  }
}

async function gitMainRoot(cwd: string, env: Record<string, string | undefined>): Promise<string | null> {
  const common = await execStdout('git', ['-C', cwd, 'rev-parse', '--path-format=absolute', '--git-common-dir'], env)
  if (!common) return null
  return dirname(common)
}

async function hcTerminalRole(terminalId: string, env: Record<string, string | undefined>): Promise<string | null> {
  const cached = hcRoleCache.get(terminalId)
  if (cached && Date.now() - cached.checkedAt < HC_ROLE_CACHE_TTL_MS) return cached.role
  const parsed = await hcTerminalJson(terminalId, env)
  const role = parsed?.labels?.role ?? null
  hcRoleCache.set(terminalId, { role, checkedAt: Date.now() })
  return role
}

async function isOrchestratorSession(
  dir: string,
  proj: ProjectConfig,
  sessionId: string | null,
  env: Record<string, string | undefined>,
): Promise<boolean> {
  if (env.HC_TERMINAL_ID) {
    const role = await hcTerminalRole(env.HC_TERMINAL_ID, env)
    return role === 'orchestrator'
  }
  const hint = readOrchHint(dir, proj.name)
  return matchesOrchHint(hint, sessionId, env)
}

async function declareOrchestratorForRepo(
  dir: string,
  cwd: string,
  sessionId: string | null,
  env: Record<string, string | undefined>,
): Promise<{ project: ProjectConfig; notes: string[] }> {
  const root = (await gitMainRoot(cwd, env)) ?? cwd
  const existing = findProjectByPath(dir, root)
  const project = existing ?? registerProjectInRepos(dir, basename(root), root)
  const notes: string[] = []
  const terminalId = env.HC_TERMINAL_ID || null

  if (terminalId) {
    await execStdout('hc', ['label', terminalId, 'role=orchestrator'], env)
    hcRoleCache.set(terminalId, { role: 'orchestrator', checkedAt: Date.now() })
    const list = await hcListTerminals(env)
    for (const t of list) {
      if (!t.address || t.address === terminalId || !t.cwd) continue
      const tRoot = await gitMainRoot(t.cwd, env)
      if (tRoot !== root) continue
      const tRole = await hcTerminalRole(t.address, env)
      if (tRole === 'orchestrator') {
        await execStdout('hc', ['label', t.address, 'role='], env)
        hcRoleCache.set(t.address, { role: null, checkedAt: Date.now() })
        notes.push(`已摘掉同仓库旧编排者 ${t.address} 的标签。`)
      }
    }
  }

  writeOrchHint(dir, project.name, { sessionId, terminalId })
  if (sessionId) notes.push(`已把会话 ${sessionId} 记为 ${project.name} 的编排者。`)
  return { project, notes }
}

async function formatLeaderBrief(
  handle: BoardHandle,
  proj: ProjectConfig,
  env: Record<string, string | undefined>,
  includeRules: boolean,
): Promise<string> {
  const s = await fastBoardStatus(handle, proj.name)
  const lines = [
    `[nawaban:${proj.name}] 等你:${s.waiting.length} 进行中:${s.active.length} 可开工:${s.ready.length}`,
  ]
  for (const t of s.waiting) {
    lines.push(`- 待决 ${taskKey(t)} ${taskTitle(t)}：${t.task?.reason ?? 'waiting'}`)
  }
  for (const t of s.active.slice(0, 10)) {
    lines.push(`- 进行中 ${taskKey(t)} ${taskTitle(t)} (${t.task?.claim?.actor ?? ''})`)
  }
  if (includeRules) {
    if (env.CLAUDECODE && env.CLAUDE_CODE_AUTO_COMPACT_WINDOW !== ORCHESTRATOR_COMPACT_WINDOW) {
      lines.push(
        `编排者的自动压缩窗口要 ${ORCHESTRATOR_COMPACT_WINDOW}，当前 CLAUDE_CODE_AUTO_COMPACT_WINDOW=${env.CLAUDE_CODE_AUTO_COMPACT_WINDOW || '未设'}。`,
      )
    }
    const branch = await execStdout('git', ['-C', proj.path, 'branch', '--show-current'], env)
    if (branch && branch !== 'main') {
      lines.push(`${proj.path} 不在 main（在 ${branch}），下面的规矩可能是旧的：查清谁切的，收拾后切回 main。`)
    }
    const rulesFile = join(proj.path, 'docs', 'agents', 'orchestrator.md')
    if (existsSync(rulesFile)) {
      lines.push(`\n编排者规矩 ${rulesFile}：\n${readFileSync(rulesFile, 'utf8').trim()}`)
    }
  }
  return lines.join('\n')
}

const answeredSeen = (a: Pick<WebAnswer, 'message'>) => `答 ${a.message}`
const inboxSeen = (i: Pick<InboxItem, 'id'>) => `收 ${i.id}`

export async function unseenPageWrites(b: Board, project: string, dir: string, session: string): Promise<string> {
  const [answers, items] = await Promise.all([webAnswers(b, project), openInboxItems(b, project)])
  const file = join(dir, 'page', `shown-${session.replace(/[^\w-]/g, '_')}.json`)
  let shownLast: unknown = null
  if (existsSync(file)) {
    try {
      shownLast = JSON.parse(readFileSync(file, 'utf8'))
    } catch {}
  }
  const shown = new Set(Array.isArray(shownLast) ? shownLast : [])
  const fresh = (id: string) => !shown.has(id)
  const text = [
    pageText(answers.filter((a) => fresh(answeredSeen(a))), items.filter((i) => fresh(inboxSeen(i))), project),
    stillOpenLine(answers.filter((a) => !fresh(answeredSeen(a))), items.filter((i) => !fresh(inboxSeen(i))), project),
  ]
    .filter(Boolean)
    .join('\n\n')
  try {
    atomicWrite(file, JSON.stringify([...answers.map(answeredSeen), ...items.map(inboxSeen)]))
  } catch {}
  return text
}

export async function computePendingLine(handle: BoardHandle, project: string, sessionId: string | null): Promise<string | null> {
  const status = await fastBoardStatus(handle, project)
  const items = status.waiting
    .filter((m) => HOLDS_THE_DECISION_MAKER_ANSWERS.has(m.task?.blocked?.kind ?? ''))
    .map((m) => ({ id: taskKey(m), title: taskTitle(m) }))
  const [answered, open] = await Promise.all([webAnswers(handle.board, project), openInboxItems(handle.board, project)])
  const file = join(handle.dir, 'inbox', `seen-${(sessionId || 'x').replace(/[^\w-]/g, '_')}.json`)
  let shownLast: unknown = null
  if (existsSync(file)) {
    try {
      shownLast = JSON.parse(readFileSync(file, 'utf8'))
    } catch {}
  }
  try {
    atomicWrite(file, JSON.stringify([...items.map((i) => i.id), ...answered.map(answeredSeen), ...open.map(inboxSeen)]))
  } catch {}
  const line = inboxLine(items, Array.isArray(shownLast) ? (shownLast as string[]) : null, { answered, inbox: open })
  const stalled = await syncStalledNote(handle.dir, project)
  const combined = [line, stalled].filter(Boolean).join('｜')
  return combined || null
}

function readLastAgyReply(transcriptPath?: string): string {
  if (!transcriptPath || !existsSync(transcriptPath)) return ''
  try {
    const lines = readFileSync(transcriptPath, 'utf8').split('\n')
    for (let i = lines.length - 1; i >= 0; i--) {
      if (!lines[i]?.trim()) continue
      try {
        const step = JSON.parse(lines[i]!) as { type?: string; content?: string }
        if (step.type === 'PLANNER_RESPONSE' && step.content) return step.content
      } catch {}
    }
  } catch {}
  return ''
}

async function applyAskCards(handle: BoardHandle, lastReply: string, env: Record<string, string | undefined>): Promise<string | null> {
  const parsed = extractAndValidateAskCards(lastReply)
  if (!parsed.ok) return parsed.reason
  if (!parsed.cards.length) return null

  const { board: b, dir } = handle
  await ensureSchemasOnce(b, dir)
  const actorName = profile(env)
  const token = claimTokenFor(dir, actorName)

  for (const card of parsed.cards) {
    const task = await resolveTask(b, card.ticket).catch(() => null)
    if (!task) return `nawaban-ask-request@1 块的 ticket 找不到：${card.ticket}`
    const blockedKind = task.task?.blocked?.kind
    if (blockedKind === 'awaiting_approval' || blockedKind === 'needs_input') continue

    const actor = b.as(actorName)
    await actor.reply(
      task.id,
      block('nawaban-ask@1', {
        decision: card.decision,
        kr: card.kr,
        context: card.context,
        options: card.options,
        recommendation: card.recommendation,
      }),
    )

    if (isClaimLive(task)) {
      await actor.tasks.block(task.id, card.decision, { kind: 'awaiting_approval' }).catch(async () => {
        const held = await actor.tasks.claim(task.id, { lease: 300, token }).catch(() => null)
        if (held) await held.block(card.decision, { kind: 'awaiting_approval' })
      })
    } else {
      const held = await actor.tasks.claim(task.id, { lease: 300, token })
      await held.block(card.decision, { kind: 'awaiting_approval' })
    }
    handle.cache.invalidate()
  }
  return null
}

async function checkRetireGuard(
  b: Board,
  terminals: string[],
  env: Record<string, string | undefined>,
): Promise<{ refuse?: string; warning?: string }> {
  const addresses: string[] = []
  const unread: string[] = []
  for (const t of terminals) {
    const parsed = await hcTerminalJson(t, env)
    if (parsed?.address) addresses.push(parsed.address)
  }
  const held: Array<[string, string]> = []
  for (const addr of addresses) {
    try {
      const claimed = await listAllTasks(b, { state: 'claimed', label: { terminal: addr } })
      for (const t of claimed) {
        if (isClaimLive(t)) held.push([addr, taskKey(t)])
      }
    } catch (error) {
      unread.push(`${addr}:${(error as Error).message}`)
    }
  }
  if (held.length > 0) {
    const lines = [
      ...held.map(([addr, k]) => `终端 ${addr} 还拿着 ${k}(开着、在它名下)`),
      '收 worker 前,票要么关、要么交还,由 worker 自己做(hc send <终端> 让它做):',
      '  做完:nawaban event <ID> link "pr:<url>" 后 nawaban close <ID> --done',
      '  没做完:nawaban event <ID> note "已完成：… / 下一步：… / 卡点：…" 后 nawaban claim <ID> --release',
      'worker 已不动了:等它的认领租约过期(最多 1h)再收。',
    ]
    return { refuse: lines.join('\n') }
  }
  if (unread.length > 0) {
    return { warning: `没查清终端名下的票,放行(只凭确证才拦):${unread.join('; ')}` }
  }
  return {}
}

export async function renewActiveLeases(
  handle: BoardHandle,
  env: Record<string, string | undefined> = process.env,
  explicitActor?: string,
): Promise<number> {
  const actorName = explicitActor ?? profile(env)
  const claimed = await listAllTasks(handle.board, { state: 'claimed' })
  const token = claimTokenFor(handle.dir, actorName)
  let renewed = 0
  for (const t of claimed) {
    const holder = t.task?.claim?.actor
    if (holder === actorName || holder?.endsWith(`+${actorName}`) || holder?.endsWith(`:${actorName}`)) {
      await handle.board.as(actorName).tasks.claim(t.id, { lease: 3600, token }).catch(() => {})
      renewed++
    }
  }
  markRenewed(handle.dir, actorName)
  if (renewed > 0) handle.cache.invalidate()
  return renewed
}

export async function handleHook(
  handle: BoardHandle,
  harness: Harness,
  event: string,
  rawStdin: string,
  opts?: { cwd?: string; env?: Record<string, string | undefined> },
): Promise<HookVerdict> {
  const input = parseInput(rawStdin)
  if (!input) return event === 'PreToolUse' ? allowVerdict(harness) : emptyVerdict(harness)
  const env = opts?.env ?? process.env
  const { board: b, dir } = handle
  const cwd = resolveCwd(input, opts?.cwd, env)
  const proj = findProjectByPath(dir, cwd)
  const sessionId = resolveSession(input)

  if (event === 'PostToolUse') {
    await renewActiveLeases(handle, env, actorForHook(harness, input, env))
    return emptyVerdict(harness)
  }

  if (event === 'SessionStart') {
    if (!proj || !(await isOrchestratorSession(dir, proj, sessionId, env))) return emptyVerdict(harness)
    return emitContext(harness, await formatLeaderBrief(handle, proj, env, true))
  }

  if (event === 'UserPromptSubmit' || event === 'PreInvocation') {
    if (event === 'PreInvocation' && harness === 'agy' && input.invocationNum !== undefined && input.invocationNum > 0) {
      return emptyVerdict(harness)
    }
    const prompt = (input.prompt ?? input.lastUserInput ?? '').trim()
    const messages: string[] = []
    if (DECLARE_RE.test(prompt)) {
      const backend = resolveBackend({ env })
      if (backend === 'rex') {
        const root = (await gitMainRoot(cwd, env)) ?? cwd
        const existing = findProjectByPath(dir, root)
        const project = existing ?? registerProjectInRepos(dir, basename(root), root)
        const res = await declareRexOrchestrator(b, dir, { project: project.name, sessionId, rexBlock: env.REX_BLOCK ?? null, rexHost: env.NAWABAN_HOST ?? env.NWR_HOST ?? null }, undefined, env)
        messages.push(`已声明编排者（rex）：${res.agent.data.id}${res.replaced.length ? `（已替换 ${res.replaced.join(', ')}）` : ''}`)
        messages.push(await formatLeaderBrief(handle, project, env, true))
      } else {
        const { project, notes } = await declareOrchestratorForRepo(dir, cwd, sessionId, env)
        if (notes.length) messages.push(notes.join('\n'))
        messages.push(await formatLeaderBrief(handle, project, env, true))
      }
    } else if (proj && (await isOrchestratorSession(dir, proj, sessionId, env))) {
      if (sessionId) {
        const unseen = await unseenPageWrites(b, proj.name, dir, sessionId)
        if (unseen) messages.push(unseen)
      }
      if (event === 'PreInvocation') {
        const pending = await computePendingLine(handle, proj.name, sessionId)
        if (pending) messages.push(pending)
      }
    }
    const workingTty = formatOsc7501({
      state: 'working',
      app: 'nawaban',
      msg: proj ? `${proj.name} working` : undefined,
    })
    return emitContext(harness, messages.join('\n\n'), workingTty)
  }

  if (event === 'PreToolUse') {
    const tool = normalizeToolCall(input)
    const globalRefusal = checkGlobalToolGuards(tool)
    if (globalRefusal) return denyVerdict(harness, globalRefusal)

    if (!input.agent_id && proj && (await isOrchestratorSession(dir, proj, sessionId, env))) {
      const orchRefusal = checkOrchestratorToolGuard(proj, cwd, dir, tool)
      if (orchRefusal) return denyVerdict(harness, orchRefusal)
    }

    if (tool.command) {
      const retiring = extractRetiringTerminals(tool.command)
      if (retiring.length > 0) {
        const retireVerdict = await checkRetireGuard(b, retiring, env)
        if (retireVerdict.refuse) return denyVerdict(harness, retireVerdict.refuse)
        if (retireVerdict.warning) return allowVerdict(harness, retireVerdict.warning)
      }
      if (hasGhCommandWord(tool.command)) {
        const ghWhy = await whyThisGhWriteMustNotRun(tool.command, cwd, dir).catch(
          (error: Error) => `核不了这次 gh 写操作该用哪个账号：${error.message}`,
        )
        if (ghWhy) return denyVerdict(harness, ghWhy)
      }
    }

    return allowVerdict(harness)
  }

  if (event === 'Stop') {
    const stopActive = Boolean(input.stop_hook_active || (input.executionNum ?? 0) > 0)
    if (!stopActive) {
      const lastReply = input.last_assistant_message ?? readLastAgyReply(input.transcriptPath ?? input.transcript_path)
      const askBlockReason = await applyAskCards(handle, lastReply, env)
      if (askBlockReason) {
        return harness === 'agy'
          ? { exitCode: 0, stdout: JSON.stringify({ decision: 'continue', reason: askBlockReason }) }
          : { exitCode: 0, stdout: JSON.stringify({ decision: 'block', reason: askBlockReason }) }
      }
    }

    if (!proj || !(await isOrchestratorSession(dir, proj, sessionId, env))) {
      return {
        exitCode: 0,
        stdout: harness === 'agy' ? '{}' : '',
        tty: formatOsc7501({ state: 'done', app: 'nawaban' }),
      }
    }
    const status = await fastBoardStatus(handle, proj.name)
    const waiting = status.waiting.filter((m) => HOLDS_THE_DECISION_MAKER_ANSWERS.has(m.task?.blocked?.kind ?? ''))
    const pending = await computePendingLine(handle, proj.name, sessionId)
    const doneOrBlockedTty = waiting.length
      ? formatOsc7501({
          state: 'blocked',
          kind: 'permission',
          app: 'nawaban',
          msg: waiting.map((t) => `${taskKey(t)}(${t.task?.reason ?? 'waiting'})`).join(' | ').slice(0, 120),
        })
      : formatOsc7501({ state: 'done', app: 'nawaban', msg: `${proj.name} ready` })
    if (!pending) return { exitCode: 0, stdout: harness === 'agy' ? '{}' : '', tty: doneOrBlockedTty }
    return harness === 'agy'
      ? emitContext(harness, pending, doneOrBlockedTty)
      : { exitCode: 0, stdout: JSON.stringify({ systemMessage: pending }), tty: doneOrBlockedTty }
  }

  return emptyVerdict(harness)
}
