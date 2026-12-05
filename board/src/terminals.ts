import { execFile } from 'node:child_process'
import { realpath } from 'node:fs/promises'
import { promisify } from 'node:util'
import { board, type MessageView } from '@vercel/board'
import { mainCheckoutRealPathOf, stdoutOrNullOnFailure } from './host.ts'
import { sessionProfile } from './tasks.ts'

const execFileAsync = promisify(execFile)
const HC_PROBE_TIMEOUT_MS = 3_000

const PROFILE_PREFIX_OF_AGENT = { claude: 'cc', codex: 'cx', agy: 'agy' } as const
export const SITTING_AT_THE_PROMPT = ['done', 'idle']

export type Terminal = {
  address: string
  name?: string
  state?: string
  status?: { state?: string; msg?: string } | null
  status_ms?: number | null
  pid?: number
  parent?: string | null
  cwd?: string
  foreground?: { cwd?: string; pid?: number }
  argv?: string[]
  labels?: Record<string, string>
  records?: Record<string, { state?: string }> | null
}

async function hcJson<T>(args: string[]): Promise<T | null> {
  const out = await stdoutOrNullOnFailure('hc', [...args, '--json'])
  try {
    return out === null ? null : (JSON.parse(out) as T)
  } catch {
    return null
  }
}

export async function hcTerminalJson(target: string, env: Record<string, string | undefined>): Promise<Terminal | null> {
  try {
    const res = await execFileAsync('hc', ['get', target, '--json'], { env: env as NodeJS.ProcessEnv, timeout: HC_PROBE_TIMEOUT_MS })
    return JSON.parse(res.stdout.trim()) as Terminal
  } catch {
    return null
  }
}

export async function hcListTerminals(env: Record<string, string | undefined>): Promise<Terminal[]> {
  try {
    const res = await execFileAsync('hc', ['ls', '--json'], { env: env as NodeJS.ProcessEnv, timeout: HC_PROBE_TIMEOUT_MS })
    return (JSON.parse(res.stdout.trim()) as { terminals?: Terminal[] }).terminals ?? []
  } catch {
    return []
  }
}

export async function terminalOf(address: string): Promise<Terminal | null> {
  const got = await hcJson<Terminal>(['get', address])
  return got && { ...got, address: got.address ?? address }
}

export async function liveTerminalsElseNullUnread(): Promise<Terminal[] | null> {
  const listed = await hcJson<{ terminals?: Terminal[] }>(['ls'])
  return listed?.terminals?.filter((t) => t.state === 'live') ?? null
}

export const screenOf = async (address: string) => (await hcJson<{ text?: string }>(['read', address]))?.text ?? ''

export const sentTo = async (address: string, line: string) => (await stdoutOrNullOnFailure('hc', ['send', address, line])) !== null

export const workerProfileOf = (t: Terminal) => {
  const agent = t.labels?.['revive.agent']
  const session = t.labels?.['revive.session']
  return agent && session && Object.hasOwn(PROFILE_PREFIX_OF_AGENT, agent) ? sessionProfile(PROFILE_PREFIX_OF_AGENT[agent as keyof typeof PROFILE_PREFIX_OF_AGENT], session) : null
}

const isOrchestrator = (t: Terminal | null) => t?.labels?.role === 'orchestrator'

export async function liveOrchestratorInRepository(root: string): Promise<string | null> {
  for (const t of (await liveTerminalsElseNullUnread()) ?? []) {
    const full = await terminalOf(t.address)
    const whereTheAgentRunsNotWhereTheShellStarted = full?.foreground?.cwd ?? t.cwd
    if (isOrchestrator(full) && whereTheAgentRunsNotWhereTheShellStarted && (await mainCheckoutRealPathOf(whereTheAgentRunsNotWhereTheShellStarted)) === root) return t.address
  }
  return null
}

export async function orchestratorFor(root: string): Promise<string | null> {
  const me = process.env.HC_TERMINAL_ID
  return me && isOrchestrator(await terminalOf(me)) ? me : liveOrchestratorInRepository(root)
}

export async function terminalsThatMayBeWorkers(root: string): Promise<(Terminal & { inAWorktree: boolean })[]> {
  const found = []
  for (const t of (await liveTerminalsElseNullUnread()) ?? []) {
    if (!t.cwd || (await mainCheckoutRealPathOf(t.cwd)) !== root) continue
    const full = await terminalOf(t.address)
    if (!isOrchestrator(full)) found.push({ ...t, ...full, inAWorktree: (await realpath(t.cwd)) !== root })
  }
  return found
}

export type Dispatched = { worker: string; terminal: string; accept: string; orchestrator?: string }

const dispatchRepliesOf = (replies: MessageView[]) =>
  replies.flatMap((reply) => reply.blocks.filter((b) => b.schema === 'nawaban-dispatch').map((b) => ({ reply, dispatched: b.data as Dispatched })))

export const everyTerminalDispatchedOn = (replies: MessageView[]) => [...new Set(dispatchRepliesOf(replies).map((d) => d.dispatched.terminal))]

export const lastDispatchReplyOf = (replies: MessageView[]) => dispatchRepliesOf(replies).at(-1) ?? null

export const lastDispatchOf = (replies: MessageView[]) => lastDispatchReplyOf(replies)?.dispatched

export async function orchestratorToReportTo(root: string | null, task: MessageView | null, threadOf = (id: string) => board().thread(id)): Promise<string | null> {
  const recorded = task ? lastDispatchOf((await threadOf(task.id)).replies)?.orchestrator : undefined
  const t = recorded ? await terminalOf(recorded) : null
  if (recorded && t?.state === 'live' && isOrchestrator(t)) return recorded
  return root ? liveOrchestratorInRepository(root) : null
}
