import { vb } from '@vercel/board/cli'
import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { parseArgs } from 'node:util'
import { backup } from './backup.ts'
import {
  claimsStoreFor,
  defaultBoardDir,
  DomainError,
  ensureSchemasOnce,
  fastBoardStatus,
  findProjectByPath,
  openLocalBoard,
  profile,
  socketPathFor,
  taskKey,
  taskTitle,
  type BoardHandle,
} from './daemon-store.ts'
import { startHcEventWatcher } from './hc-events.ts'
import { handleHook, invalidateHcRoleCache, tryFastHook, type Harness } from './hook-engine.ts'
import { okrData } from './okr.ts'
import { formatOsc7501, type Osc7501Kind, type Osc7501State } from './osc7501.ts'
import { noPullStates } from './pulls.ts'
import { boardData, projectsData, taskDetail } from './views.ts'

const VERSION = '1.0.0'
const DEFAULT_IDLE_MS = 10 * 60 * 1000
const WRITE_BOARD_VERBS = new Set([
  'post',
  'reply',
  'edit',
  'delete',
  'rm',
  'label',
  'react',
  'tasks',
  'create',
  'claim',
  'close',
  'complete',
  'cancel',
  'block',
  'unblock',
])

export const DAEMON_HELP = `nawaban — 基于 @vercel/board 的 Herdr 极速编排看板

用法:
  nawaban status [--project <项目>] [--json]
  nawaban board <vb子命令...>
  nawaban json <projects|db|board|task|okr> [选项]
  nawaban dispatch [<票>] [选项]
  nawaban merge <PR> [选项]
  nawaban retire [终端]... [选项]
  nawaban tell <票> <一句>
  nawaban okr [--json]
  nawaban create|show|list|claim|event|close|block ...
  nawaban backup
  nawaban serve
  nawaban web [--tailnet]
  nawaban osc <idle|working|done|blocked|error|clear> [--kind permission|question|auth] [--id <path>] [--title <t>] [--msg <m>]
  nawaban daemon [status|stop]
  nawaban version [--json]
  nawaban hook <claude|agy> <SessionStart|UserPromptSubmit|PreInvocation|PreToolUse|PostToolUse|Stop>
`

export interface CommandContext {
  cwd: string
  stdin?: string
  env?: Record<string, string | undefined>
}

export interface CommandResult {
  code: number
  stdout: string
  stderr: string
  tty?: string
}

export interface RpcRequest {
  args: string[]
  cwd: string
  stdin?: string
  env?: Record<string, string>
}

function runningDaemonPid(pidPath: string): number | null {
  if (!existsSync(pidPath)) return null
  const pid = Number(readFileSync(pidPath, 'utf8').trim())
  if (!Number.isInteger(pid) || pid <= 0) return null
  try {
    process.kill(pid, 0)
    return pid
  } catch {
    return null
  }
}

function fmtOut(jsonMode: boolean, data: unknown, text: string): string {
  return (jsonMode ? JSON.stringify(data, null, 2) : text) + '\n'
}

function isBoardWrite(rest: string[]): boolean {
  const first = rest[0] ?? ''
  if (!first) return false
  if (first === 'tasks') {
    const sub = rest[1] ?? ''
    return sub !== '' && sub !== 'list' && sub !== 'show' && !sub.startsWith('-')
  }
  return WRITE_BOARD_VERBS.has(first)
}

async function runWithCapturedStdio(
  work: () => Promise<number>,
  envOverrides?: Record<string, string | undefined>,
): Promise<CommandResult> {
  const origOut = process.stdout.write.bind(process.stdout)
  const origErr = process.stderr.write.bind(process.stderr)
  const savedEnv = new Map<string, string | undefined>()
  if (envOverrides) {
    for (const [k, v] of Object.entries(envOverrides)) {
      savedEnv.set(k, process.env[k])
      if (v === undefined) delete process.env[k]
      else process.env[k] = v
    }
  }
  let stdout = ''
  let stderr = ''
  process.stdout.write = ((chunk: string | Uint8Array) => {
    stdout += typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8')
    return true
  }) as typeof process.stdout.write
  process.stderr.write = ((chunk: string | Uint8Array) => {
    stderr += typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8')
    return true
  }) as typeof process.stderr.write
  try {
    const code = await work()
    return { code, stdout, stderr }
  } finally {
    process.stdout.write = origOut
    process.stderr.write = origErr
    for (const [k, v] of savedEnv) {
      if (v === undefined) delete process.env[k]
      else process.env[k] = v
    }
  }
}

export async function executeDaemonCommand(
  handle: BoardHandle,
  args: string[],
  ctx: CommandContext,
): Promise<CommandResult> {
  const [cmd, ...rest] = args
  const { board: b, dir } = handle
  const cwd = ctx.cwd || process.cwd()
  const env = ctx.env ? { ...process.env, ...ctx.env } : process.env

  try {
    if (!cmd || cmd === '-h' || cmd === '--help' || cmd === 'help') {
      return { code: 0, stdout: DAEMON_HELP, stderr: '' }
    }

    if (cmd === 'hook') {
      const [harness, event] = rest
      if ((harness !== 'claude' && harness !== 'agy') || !event) {
        throw new DomainError('用法：nawaban hook <claude|agy> <event>', 2)
      }
      const rawStdin = ctx.stdin ?? ''
      const fast = tryFastHook(dir, harness as Harness, event, rawStdin, { cwd, env })
      if (fast) {
        return {
          code: fast.exitCode,
          stdout: fast.stdout ? fast.stdout + '\n' : '',
          stderr: fast.stderr ? fast.stderr + '\n' : '',
          tty: fast.tty,
        }
      }
      const verdict = await handleHook(handle, harness as Harness, event, rawStdin, { cwd, env })
      return {
        code: verdict.exitCode,
        stdout: verdict.stdout ? verdict.stdout + '\n' : '',
        stderr: verdict.stderr ? verdict.stderr + '\n' : '',
        tty: verdict.tty,
      }
    }

    if (cmd === 'osc') {
      const { values, positionals } = parseArgs({
        args: rest,
        allowPositionals: true,
        options: {
          kind: { type: 'string' },
          id: { type: 'string' },
          title: { type: 'string' },
          msg: { type: 'string' },
          progress: { type: 'string' },
          app: { type: 'string', default: 'nawaban' },
        },
      })
      const state = positionals[0] as Osc7501State | undefined
      if (!state || !['idle', 'working', 'done', 'blocked', 'error', 'clear'].includes(state)) {
        throw new DomainError('用法：nawaban osc <idle|working|done|blocked|error|clear> [--kind ...] [--msg ...]', 2)
      }
      const seq = formatOsc7501({
        state,
        kind: values.kind as Osc7501Kind | undefined,
        id: values.id,
        title: values.title,
        msg: values.msg,
        progress: values.progress !== undefined ? Number(values.progress) : undefined,
        app: values.app,
      })
      return { code: 0, stdout: '', stderr: '', tty: seq }
    }

    if (cmd === 'board') {
      const actor = profile(env)
      const res = await vb(b.as(actor), rest.length ? rest : ['--help'], {
        claims: claimsStoreFor(dir),
        stdin: ctx.stdin,
        signal: AbortSignal.timeout(30_000),
      })
      if (res.code === 0 && isBoardWrite(rest)) handle.cache.invalidate()
      return { code: res.code, stdout: res.stdout ?? '', stderr: res.stderr ?? '' }
    }

    if (cmd === 'status') {
      const { values } = parseArgs({
        args: rest,
        options: {
          project: { type: 'string' },
          json: { type: 'boolean' },
          line: { type: 'boolean' },
          unseen: { type: 'string' },
        },
      })
      if (values.line && values.unseen !== undefined) {
        throw new DomainError('--line 和 --unseen 只用一个', 2)
      }
      const proj = values.project ?? findProjectByPath(dir, cwd)?.name
      if (values.line) {
        const verdict = await handleHook(handle, 'claude', 'Stop', ctx.stdin ?? '{}', { cwd, env })
        return { code: verdict.exitCode, stdout: verdict.stdout ? verdict.stdout + '\n' : '', stderr: verdict.stderr ?? '' }
      }
      const s = await fastBoardStatus(handle, proj)
      if (values.json) {
        return { code: 0, stdout: JSON.stringify(s, null, 2) + '\n', stderr: '' }
      }
      const lines = [
        `看板${proj ? ` (${proj})` : ''}：等你 ${s.waiting.length} · 进行中 ${s.active.length} · 可开工 ${s.ready.length}`,
      ]
      for (const t of s.waiting) lines.push(`  [等你] ${taskKey(t)} ${taskTitle(t)} — ${t.task?.reason ?? 'blocked'}`)
      for (const t of s.active) lines.push(`  [进行中] ${taskKey(t)} ${taskTitle(t)} (${t.task?.claim?.actor ?? ''})`)
      for (const t of s.ready) lines.push(`  [可开工] ${taskKey(t)} [${t.labels.priority ?? 'P2'}] ${taskTitle(t)}`)
      return { code: 0, stdout: lines.join('\n') + '\n', stderr: '' }
    }

    if (cmd === 'json') {
      const [what, ...jsonRest] = rest
      if (what === 'db') {
        return { code: 0, stdout: JSON.stringify({ db: join(dir, 'local.db') }) + '\n', stderr: '' }
      }
      if (what === 'projects') {
        const data = await handle.cache.getOrLoad('json:projects', () => projectsData(b))
        return { code: 0, stdout: JSON.stringify(data) + '\n', stderr: '' }
      }
      if (what === 'board') {
        const { values } = parseArgs({ args: jsonRest, options: { project: { type: 'string' } } })
        const project = values.project || undefined
        const data = await handle.cache.getOrLoad(`json:board:${project ?? '*'}`, () => boardData(b, project, dir))
        return { code: 0, stdout: JSON.stringify(data) + '\n', stderr: '' }
      }
      if (what === 'task' && jsonRest[0]) {
        const data = await taskDetail(b, jsonRest[0], noPullStates)
        return { code: 0, stdout: JSON.stringify(data) + '\n', stderr: '' }
      }
      if (what === 'okr') {
        const { values } = parseArgs({ args: jsonRest, options: { repo: { type: 'string' }, project: { type: 'string' } } })
        const repoPath = values.repo ?? (values.project ? findProjectByPath(dir, cwd)?.path : findProjectByPath(dir, cwd)?.path) ?? cwd
        const data = await okrData(b, dir, repoPath)
        return { code: 0, stdout: JSON.stringify(data) + '\n', stderr: '' }
      }
      throw new DomainError('用法：nawaban json projects|db|board|task|okr', 2)
    }

    if (cmd === 'version') {
      const { values } = parseArgs({ args: rest, options: { json: { type: 'boolean' } } })
      const daemonPid = runningDaemonPid(join(dir, 'nawaban.pid'))
      const info = { version: VERSION, boardDir: dir, daemonPid }
      const text = `nawaban ${info.version}\nboard  ${dir}\ndaemon ${daemonPid ?? '未运行'}`
      return { code: 0, stdout: fmtOut(!!values.json, info, text), stderr: '' }
    }

    if (cmd === 'backup') {
      return runWithCapturedStdio(() => backup(dir), { NAWABAN_BOARD_DIR: dir })
    }

    if (cmd === 'dispatch') {
      const res = await runWithCapturedStdio(async () => {
        if (rest.includes('--native')) {
          return (await import('./native-dispatch.ts')).dispatchNatively(rest.filter((w) => w !== '--native'))
        }
        return (await import('./dispatch.ts')).dispatch(rest)
      }, { ...ctx.env, NAWABAN_BOARD_DIR: dir })
      handle.cache.invalidate()
      return res
    }

    if (cmd === 'merge') {
      const res = await runWithCapturedStdio(async () => {
        if (rest.includes('--native')) {
          return (await import('./native-merge.ts')).mergeNatively(rest.filter((w) => w !== '--native'))
        }
        return (await import('./merge.ts')).merge(rest)
      }, { ...ctx.env, NAWABAN_BOARD_DIR: dir })
      handle.cache.invalidate()
      return res
    }

    if (cmd === 'retire') {
      const res = await runWithCapturedStdio(async () => {
        if (rest.includes('--native')) {
          return (await import('./native-retire.ts')).retireNatively(rest.filter((w) => w !== '--native'))
        }
        return (await import('./retire.ts')).retire(rest)
      }, { ...ctx.env, NAWABAN_BOARD_DIR: dir })
      handle.cache.invalidate()
      return res
    }

    if (cmd === 'tell') {
      return runWithCapturedStdio(async () => (await import('./dispatch.ts')).tell(rest), { ...ctx.env, NAWABAN_BOARD_DIR: dir })
    }

    if (cmd === 'okr') {
      return runWithCapturedStdio(async () => (await import('./okr.ts')).okr(rest, b, dir), { ...ctx.env, NAWABAN_BOARD_DIR: dir })
    }

    if (cmd === 'web') {
      return runWithCapturedStdio(async () => {
        const { web, webOverTailnet } = await import('./server.ts')
        return rest[0] === '--tailnet' ? webOverTailnet(dir) : web()
      }, { ...ctx.env, NAWABAN_BOARD_DIR: dir })
    }

    const actor = profile(env)
    const fallback = await vb(b.as(actor), [cmd, ...rest], {
      claims: claimsStoreFor(dir),
      stdin: ctx.stdin,
      signal: AbortSignal.timeout(30_000),
    })
    if (fallback.code === 0) handle.cache.invalidate()
    return { code: fallback.code, stdout: fallback.stdout ?? '', stderr: fallback.stderr ?? '' }
  } catch (err) {
    const code = err instanceof DomainError ? err.code : 1
    const message = err instanceof Error ? err.message : String(err)
    return { code, stdout: '', stderr: message + '\n' }
  }
}

export async function sendDaemonRpc(
  sockPath: string,
  req: RpcRequest,
  timeoutMs = 5_000,
): Promise<CommandResult> {
  return new Promise<CommandResult>((resolve, reject) => {
    let settled = false
    let buf = ''
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true
        reject(new Error('daemon RPC timeout'))
      }
    }, timeoutMs)

    const finish = (fn: () => void) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      fn()
    }

    Bun.connect({
      unix: sockPath,
      socket: {
        open(socket) {
          socket.write(JSON.stringify(req) + '\n')
        },
        data(socket, chunk) {
          buf += typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8')
          const nl = buf.indexOf('\n')
          if (nl !== -1) {
            const line = buf.slice(0, nl)
            try {
              const parsed = JSON.parse(line) as CommandResult
              finish(() => resolve(parsed))
            } catch (err) {
              finish(() => reject(err))
            }
            socket.end()
          }
        },
        error(_socket, err) {
          finish(() => reject(err))
        },
        close() {
          finish(() => reject(new Error('daemon connection closed before response')))
        },
      },
    }).catch((err) => {
      finish(() => reject(err))
    })
  })
}

export interface DaemonInstance {
  sockPath: string
  dir: string
  stop(): Promise<void>
  closed: Promise<void>
}

export async function startDaemon(opts: { dir?: string; idleMs?: number } = {}): Promise<DaemonInstance> {
  const dir = opts.dir ?? defaultBoardDir()
  mkdirSync(dir, { recursive: true })
  const sockPath = socketPathFor(dir)
  mkdirSync(dirname(sockPath), { recursive: true })
  const pidPath = join(dir, 'nawaban.pid')

  if (existsSync(sockPath)) {
    const alive = await sendDaemonRpc(sockPath, { args: ['__ping'], cwd: dir }, 500)
      .then((r) => r.code === 0)
      .catch(() => false)
    if (alive) {
      throw new DomainError(`daemon 已在运行 (${sockPath})`, 0)
    }
    try {
      unlinkSync(sockPath)
    } catch {}
  }

  const idleMs =
    opts.idleMs ?? (process.env.NAWABAN_DAEMON_IDLE_MS ? Number(process.env.NAWABAN_DAEMON_IDLE_MS) : DEFAULT_IDLE_MS)
  const handle = openLocalBoard({ dir })
  await ensureSchemasOnce(handle.board, dir)
  const hcWatcher = startHcEventWatcher({
    onRoleInvalidated(terminal, role) {
      invalidateHcRoleCache(terminal, role)
    },
    onTerminalSettled() {
      handle.cache.invalidate()
    },
  })

  let stopped = false
  let idleTimer: ReturnType<typeof setTimeout> | null = null
  let resolveClosed!: () => void
  const closed = new Promise<void>((r) => {
    resolveClosed = r
  })

  const bumpIdle = () => {
    if (idleMs <= 0 || stopped) return
    if (idleTimer) clearTimeout(idleTimer)
    idleTimer = setTimeout(() => {
      void stop()
    }, idleMs)
  }

  interface ConnState {
    buf: string
    queue: Uint8Array[]
    closeAfterDrain: boolean
  }

  const encoder = new TextEncoder()

  function flushSocket(socket: Bun.Socket<ConnState>): void {
    const q = socket.data.queue
    while (q.length > 0) {
      const head = q[0]!
      const written = socket.write(head)
      if (written < head.byteLength) {
        q[0] = head.subarray(written)
        return
      }
      q.shift()
    }
    if (socket.data.closeAfterDrain) {
      socket.end()
    }
  }

  function sendResponse(socket: Bun.Socket<ConnState>, payload: string, closeAfter = false): void {
    const bytes = encoder.encode(payload)
    if (closeAfter) socket.data.closeAfterDrain = true
    socket.data.queue.push(bytes)
    flushSocket(socket)
  }

  const server = Bun.listen<ConnState>({
    unix: sockPath,
    socket: {
      open(socket) {
        socket.data = { buf: '', queue: [], closeAfterDrain: false }
      },
      data(socket, chunk) {
        socket.data.buf += typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8')
        let nl: number
        while ((nl = socket.data.buf.indexOf('\n')) !== -1) {
          const line = socket.data.buf.slice(0, nl).trim()
          socket.data.buf = socket.data.buf.slice(nl + 1)
          if (!line) continue
          bumpIdle()
          void handleLine(socket, line)
        }
      },
      drain(socket) {
        flushSocket(socket)
      },
      error() {},
      close() {},
    },
  })

  async function handleLine(socket: Bun.Socket<ConnState>, line: string): Promise<void> {
    let req: RpcRequest
    try {
      req = JSON.parse(line) as RpcRequest
    } catch {
      sendResponse(socket, JSON.stringify({ code: 2, stdout: '', stderr: 'invalid RPC JSON\n' }) + '\n')
      return
    }

    const first = req.args?.[0]
    if (first === '__ping') {
      sendResponse(socket, '{"code":0,"stdout":"pong\\n","stderr":""}\n')
      return
    }
    if (first === '__shutdown') {
      sendResponse(socket, '{"code":0,"stdout":"ok\\n","stderr":""}\n', true)
      void stop()
      return
    }

    const res = await executeDaemonCommand(handle, req.args ?? [], {
      cwd: req.cwd || process.cwd(),
      stdin: req.stdin,
      env: req.env,
    })
    try {
      sendResponse(socket, JSON.stringify(res) + '\n')
    } catch {}
  }

  try {
    writeFileSync(pidPath, `${process.pid}\n`)
  } catch {}

  bumpIdle()

  async function stop(): Promise<void> {
    if (stopped) return
    stopped = true
    if (idleTimer) {
      clearTimeout(idleTimer)
      idleTimer = null
    }
    hcWatcher.stop()
    try {
      server.stop(true)
    } catch {}
    try {
      if (existsSync(sockPath)) unlinkSync(sockPath)
    } catch {}
    try {
      if (existsSync(pidPath) && readFileSync(pidPath, 'utf8').trim() === String(process.pid)) {
        unlinkSync(pidPath)
      }
    } catch {}
    await handle.close().catch(() => {})
    resolveClosed()
  }

  return { sockPath, dir, stop, closed }
}
