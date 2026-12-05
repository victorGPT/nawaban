import { board, type Board, type MessageView } from '@vercel/board'
import { local, type LocalBackend } from '@vercel/board/backend-local'
import type { Claims, HeldClaim } from '@vercel/board/cli'
import { createHash, createHmac, randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { homedir, userInfo } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { registerSchemas } from './schemas.ts'

const SCHEMA_MARKER_VERSION = 'v1'
const DEFAULT_CACHE_TTL_MS = 30_000

export class DomainError extends Error {
  readonly code: number
  constructor(message: string, code = 1) {
    super(message)
    this.code = code
  }
}

export interface ProjectConfig {
  name: string
  path: string
}

export interface OrchHint {
  sessionId: string | null
  terminalId: string | null
  rexBlock?: string | null
}

export interface BoardHandle {
  board: Board
  dir: string
  remote: boolean
  cache: BoardReadCache
  close(): Promise<void>
}

export class BoardReadCache {
  private readonly entries = new Map<string, { value: unknown; expiresAt: number }>()
  private generation = 0

  get<T>(key: string): T | undefined {
    const hit = this.entries.get(key)
    if (!hit) return undefined
    if (Date.now() > hit.expiresAt) {
      this.entries.delete(key)
      return undefined
    }
    return hit.value as T
  }

  set<T>(key: string, value: T, ttlMs = DEFAULT_CACHE_TTL_MS): T {
    this.entries.set(key, { value, expiresAt: Date.now() + ttlMs })
    return value
  }

  async getOrLoad<T>(key: string, load: () => Promise<T>, ttlMs = DEFAULT_CACHE_TTL_MS): Promise<T> {
    const hit = this.get<T>(key)
    if (hit !== undefined) return hit
    const gen = this.generation
    const value = await load()
    if (this.generation === gen) this.set(key, value, ttlMs)
    return value
  }

  invalidate(): void {
    this.generation++
    this.entries.clear()
  }
}

export function defaultBoardDir(env: Record<string, string | undefined> = process.env): string {
  return env.NAWABAN_BOARD_DIR || join(homedir(), '.nawaban', 'board')
}

export function normalizePath(p: string): string {
  const expanded = resolve(p.replace(/^~(?=\/|$)/, homedir()))
  try {
    return realpathSync(expanded)
  } catch {
    const tail: string[] = []
    let cur = expanded
    while (true) {
      const parent = dirname(cur)
      if (parent === cur) return expanded
      tail.unshift(cur.slice(parent.length + (parent.endsWith('/') ? 0 : 1)))
      cur = parent
      try {
        return join(realpathSync(cur), ...tail)
      } catch {}
    }
  }
}

export function atomicWrite(file: string, content: string): void {
  mkdirSync(dirname(file), { recursive: true })
  const tmp = `${file}.tmp.${process.pid}.${Date.now()}.${Math.random().toString(16).slice(2, 8)}`
  writeFileSync(tmp, content)
  renameSync(tmp, file)
}

export function socketPathFor(dir: string): string {
  const primary = join(dir, 'nawaban.sock')
  if (Buffer.byteLength(primary) <= 100) return primary
  const hash = createHash('sha256').update(dir).digest('hex').slice(0, 12)
  return `/tmp/nawaban-${hash}.sock`
}

export function profile(env: Record<string, string | undefined> = process.env): string {
  if (env.BOARD_PROFILE) return env.BOARD_PROFILE.toLowerCase()
  if (env.CODEX_THREAD_ID) return `cx-${env.CODEX_THREAD_ID.slice(0, 8)}`.toLowerCase()
  if (env.ANTIGRAVITY_CONVERSATION_ID) return `agy-${env.ANTIGRAVITY_CONVERSATION_ID.slice(0, 8)}`.toLowerCase()
  if (env.CLAUDE_CODE_SESSION_ID) return `cc-${env.CLAUDE_CODE_SESSION_ID.slice(0, 8)}`.toLowerCase()
  return (env.NAWABAN_OWNER || userInfo().username).toLowerCase()
}

export function readBoardToken(dir: string, env: Record<string, string | undefined> = process.env): string | undefined {
  if (env.BOARD_TOKEN) return env.BOARD_TOKEN
  const tokPath = join(dir, 'token')
  if (existsSync(tokPath)) return readFileSync(tokPath, 'utf8').trim()
  return undefined
}

const ensuredBoards = new WeakSet<Board>()

export async function ensureSchemasOnce(b: Board, dir?: string): Promise<void> {
  if (ensuredBoards.has(b)) return
  const marker = dir ? join(dir, `.nawaban-schemas-${SCHEMA_MARKER_VERSION}`) : null
  if (marker && existsSync(marker)) {
    ensuredBoards.add(b)
    return
  }
  await registerSchemas(b).catch(() => {})
  ensuredBoards.add(b)
  if (marker) {
    try {
      atomicWrite(marker, new Date().toISOString() + '\n')
    } catch {}
  }
}

const claimSecretCache = new Map<string, string>()

export function claimTokenFor(dir: string, actor: string): string {
  let secret = claimSecretCache.get(dir)
  if (!secret) {
    const secretPath = join(dir, '.claim-secret')
    if (existsSync(secretPath)) {
      secret = readFileSync(secretPath, 'utf8').trim()
    } else {
      secret = randomBytes(32).toString('hex')
      try {
        atomicWrite(secretPath, secret + '\n')
      } catch {}
    }
    claimSecretCache.set(dir, secret)
  }
  return createHmac('sha256', secret).update(actor.toLowerCase()).digest('base64url')
}

const claimsMemory = new Map<string, { mtimeMs: number; data: Record<string, Record<string, HeldClaim>> }>()

function loadClaimsFile(dir: string): Record<string, Record<string, HeldClaim>> {
  const file = join(dir, 'claims.json')
  let mtimeMs = -1
  try {
    mtimeMs = statSync(file).mtimeMs
  } catch {}
  const cached = claimsMemory.get(dir)
  if (cached && cached.mtimeMs === mtimeMs) return cached.data
  let data: Record<string, Record<string, HeldClaim>> = {}
  if (mtimeMs >= 0) {
    try {
      data = JSON.parse(readFileSync(file, 'utf8')) as Record<string, Record<string, HeldClaim>>
    } catch {}
  }
  claimsMemory.set(dir, { mtimeMs, data })
  return data
}

function saveClaimsFile(dir: string, data: Record<string, Record<string, HeldClaim>>): void {
  const file = join(dir, 'claims.json')
  try {
    atomicWrite(file, JSON.stringify(data) + '\n')
    claimsMemory.set(dir, { mtimeMs: statSync(file).mtimeMs, data })
  } catch {}
}

export function clearClaimsMemory(dir?: string): void {
  if (dir) claimsMemory.delete(dir)
  else claimsMemory.clear()
}

export function claimsStoreFor(dir: string): (actor: string | null) => Claims {
  return (actor) => {
    const bucketKey = (actor ?? '_default').toLowerCase()
    return {
      async get(task) {
        return loadClaimsFile(dir)[bucketKey]?.[task] ?? null
      },
      async put(task, claim) {
        const data = loadClaimsFile(dir)
        data[bucketKey] ??= {}
        data[bucketKey][task] = claim
        saveClaimsFile(dir, data)
      },
      async drop(task) {
        const data = loadClaimsFile(dir)
        if (data[bucketKey] && task in data[bucketKey]) {
          delete data[bucketKey][task]
          saveClaimsFile(dir, data)
        }
      },
    }
  }
}

export function openLocalBoard(opts: { dir?: string; memory?: boolean; env?: Record<string, string | undefined> } = {}): BoardHandle {
  const env = opts.env ?? process.env
  const dir = opts.dir ?? defaultBoardDir(env)
  const cache = new BoardReadCache()
  if (!opts.memory && env.BOARD_URL) {
    const token = readBoardToken(dir, env)
    const b = board({
      url: env.BOARD_URL,
      ...(token ? { token } : {}),
    } as Parameters<typeof board>[0])
    return { board: b, dir, remote: true, cache, async close() {} }
  }
  let backend: LocalBackend
  if (opts.memory) {
    backend = local({ memory: true })
  } else {
    mkdirSync(dir, { recursive: true })
    backend = local({ dir })
  }
  return {
    board: board({ backend }),
    dir,
    remote: false,
    cache,
    close: () => backend.close(),
  }
}

function orchHintPath(dir: string, project: string): string {
  return join(dir, 'orchestrator', project.toLowerCase().replace(/[^a-z0-9._-]/g, '_'))
}

const orchHintCache = new Map<string, { mtimeMs: number; hint: OrchHint | null }>()

export function writeOrchHint(dir: string, project: string, hint: OrchHint): void {
  const file = orchHintPath(dir, project)
  try {
    atomicWrite(file, JSON.stringify(hint) + '\n')
    const st = statSync(file)
    orchHintCache.set(file, { mtimeMs: st.mtimeMs, hint })
  } catch {}
}

export function readOrchHint(dir: string, project: string): OrchHint | null {
  const file = orchHintPath(dir, project)
  let mtimeMs: number
  try {
    mtimeMs = statSync(file).mtimeMs
  } catch {
    orchHintCache.delete(file)
    return null
  }
  const cached = orchHintCache.get(file)
  if (cached && cached.mtimeMs === mtimeMs) return cached.hint
  try {
    const raw = readFileSync(file, 'utf8').trim()
    if (!raw) return null
    let hint: OrchHint
    if (raw.startsWith('{')) {
      const parsed = JSON.parse(raw) as Partial<OrchHint>
      hint = { sessionId: parsed.sessionId ?? null, terminalId: parsed.terminalId ?? null, rexBlock: parsed.rexBlock ?? null }
    } else {
      hint = { sessionId: raw, terminalId: null, rexBlock: null }
    }
    orchHintCache.set(file, { mtimeMs, hint })
    return hint
  } catch {
    return null
  }
}

export function matchesOrchHint(
  hint: OrchHint | null,
  sessionId: string | null,
  env: Record<string, string | undefined> = process.env,
): boolean {
  if (!hint) return false
  if (env.HC_TERMINAL_ID && hint.terminalId && hint.terminalId === env.HC_TERMINAL_ID) return true
  if (env.REX_BLOCK && hint.rexBlock && hint.rexBlock === env.REX_BLOCK) return true
  if (sessionId && hint.sessionId && hint.sessionId === sessionId) return true
  return false
}

const reposCache = new Map<string, { mtimeMs: number; projects: ProjectConfig[] }>()

export function listProjectsCached(dir: string): ProjectConfig[] {
  const file = join(dir, 'repos.json')
  let mtimeMs: number
  try {
    mtimeMs = statSync(file).mtimeMs
  } catch {
    reposCache.delete(file)
    return []
  }
  const cached = reposCache.get(file)
  if (cached && cached.mtimeMs === mtimeMs) return cached.projects
  try {
    const raw = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>
    const projects: ProjectConfig[] = []
    for (const [name, val] of Object.entries(raw)) {
      if (typeof val === 'string') {
        projects.push({ name, path: normalizePath(val) })
      } else if (val && typeof val === 'object' && typeof (val as { path?: unknown }).path === 'string') {
        projects.push({ name, path: normalizePath((val as { path: string }).path) })
      }
    }
    projects.sort((a, b) => a.name.localeCompare(b.name))
    reposCache.set(file, { mtimeMs, projects })
    return projects
  } catch {
    return []
  }
}

export function findProjectByPath(dir: string, cwd: string): ProjectConfig | null {
  const norm = normalizePath(cwd)
  let best: ProjectConfig | null = null
  for (const p of listProjectsCached(dir)) {
    if (norm === p.path || norm.startsWith(p.path + '/')) {
      if (!best || p.path.length > best.path.length) best = p
    }
  }
  return best
}

export function registerProjectInRepos(dir: string, name: string, repoPath: string): ProjectConfig {
  const normalizedName = name.trim().toLowerCase()
  const file = join(dir, 'repos.json')
  let raw: Record<string, unknown> = {}
  if (existsSync(file)) {
    try {
      raw = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>
    } catch {}
  }
  const normPath = normalizePath(repoPath)
  if (!(normalizedName in raw)) {
    raw[normalizedName] = normPath
    atomicWrite(file, JSON.stringify(raw, null, 2) + '\n')
    reposCache.delete(file)
  }
  return { name: normalizedName, path: normPath }
}

export const taskKey = (m: MessageView) => m.labels.key ?? m.id
export const taskTitle = (m: MessageView) => m.text.split('\n')[0] ?? ''
export const isClaimLive = (m: MessageView, now = Date.now()) => {
  const claim = m.task?.claim
  return Boolean(claim && Date.parse(claim.until) > now)
}
export const taskState = (m: MessageView) =>
  m.task?.state === 'claimed' && !isClaimLive(m) ? 'ready' : (m.task?.state ?? 'none')

export async function listAllTasks(
  b: Board,
  query: Parameters<Board['tasks']['list']>[0] = {},
): Promise<MessageView[]> {
  const out: MessageView[] = []
  for (let after: string | undefined; ; ) {
    const page = await b.tasks.list({ ...query, after, limit: 500 })
    out.push(...page.tasks.map((t) => t.message))
    if (page.tasks.length < 500 || !page.cursor) return out
    after = page.cursor
  }
}

export async function resolveTask(b: Board, ref: string): Promise<MessageView> {
  const byKey = await listAllTasks(b, { state: 'all', label: { key: ref.toUpperCase() } })
  const openFirst = byKey.find((t) => t.task?.state !== 'completed' && t.task?.state !== 'canceled') ?? byKey.at(-1)
  if (openFirst) return openFirst
  const exact = await listAllTasks(b, { state: 'all', label: { key: ref } })
  if (exact[0]) return exact[0]
  const direct = await b
    .thread(ref, { limit: 1 })
    .then((t) => t.message)
    .catch(() => null)
  if (direct?.task) return direct
  throw new DomainError(`找不到票：${ref}`)
}

export interface FastBoardStatus {
  waiting: MessageView[]
  active: MessageView[]
  ready: MessageView[]
  blockedByDeps: MessageView[]
}

export async function fastBoardStatus(handle: BoardHandle, project?: string): Promise<FastBoardStatus> {
  const key = `status:${project?.toLowerCase() ?? '*'}`
  return handle.cache.getOrLoad(key, async () => {
    const open = await listAllTasks(handle.board, { channel: project?.toLowerCase(), state: 'open' })
    const waiting: MessageView[] = []
    const active: MessageView[] = []
    const ready: MessageView[] = []
    const blockedByDeps: MessageView[] = []
    for (const m of open) {
      const st = taskState(m)
      if (st === 'blocked') waiting.push(m)
      else if (st === 'claimed') active.push(m)
      else if (st === 'ready') ready.push(m)
      else blockedByDeps.push(m)
    }
    return { waiting, active, ready, blockedByDeps }
  })
}
