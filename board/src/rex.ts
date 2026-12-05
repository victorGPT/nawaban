import { execFile } from 'node:child_process'
import { existsSync, readdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)

export interface RexSpawnOpts {
  host?: string | null
  session?: string | null
  cwd?: string
  label: string
  env?: Record<string, string>
  cmd: string[]
  focus?: boolean
}

export interface RexSpawnResult {
  host: string | null
  session: string | null
  block: string
}

export interface RexSendOpts {
  host?: string | null
  session?: string | null
  block: string
  text: string
  enter?: boolean
}

export interface RexExecResult {
  ok: boolean
  stdout: string
  stderr: string
}

export interface RexClient {
  whoami(): Promise<{ session_id?: string; block_id?: string } | null>
  spawn(opts: RexSpawnOpts): Promise<RexSpawnResult>
  send(opts: RexSendOpts): Promise<boolean>
  capture(opts: { host?: string | null; session?: string | null; block: string; lines?: number }): Promise<string>
  isAlive(opts: { host?: string | null; block: string }): Promise<boolean>
  close(opts: { host?: string | null; block: string }): Promise<boolean>
  execRemote(opts: { host: string; cmd: string[]; timeoutMs?: number }): Promise<RexExecResult>
}

let cachedRexBin: string | null = null

export function resetRexBinCache(): void {
  cachedRexBin = null
}

export function resolveRexBin(env: Record<string, string | undefined> = process.env): string {
  if (env.REX_BIN && existsSync(env.REX_BIN)) return env.REX_BIN
  if (cachedRexBin) return cachedRexBin
  for (const dir of (env.PATH ?? '').split(':')) {
    if (!dir) continue
    const candidate = join(dir, 'rex')
    if (existsSync(candidate)) return (cachedRexBin = candidate)
  }
  const versionsDir = join(homedir(), 'Library', 'Application Support', 'com.superlogical.rex', 'RexServer', 'Versions')
  if (existsSync(versionsDir)) {
    const versions = readdirSync(versionsDir)
      .filter((v) => /^\d+$/.test(v))
      .sort((a, b) => Number(b) - Number(a))
    for (const v of versions) {
      const bin = join(versionsDir, v, 'Rex Server.app', 'Contents', 'MacOS', 'rex')
      if (existsSync(bin)) return (cachedRexBin = bin)
    }
  }
  return (cachedRexBin = 'rex')
}

export function buildRexHostArgs(host?: string | null): string[] {
  return host ? ['-S', host] : []
}

export function buildRexSpawnArgs(opts: RexSpawnOpts): string[] {
  const args = [...buildRexHostArgs(opts.host), 'run']
  if (opts.session) args.push('-s', opts.session)
  if (opts.cwd && !opts.host) args.push('-c', opts.cwd)
  args.push('--label', opts.label)
  if (opts.focus === false) args.push('--focus=false')
  for (const [k, v] of Object.entries(opts.env ?? {})) {
    args.push('--env', `${k}=${v}`)
  }
  args.push('--json', '--')
  if (opts.host && opts.cwd) {
    const quoted = opts.cmd.map((s) => `'${s.replaceAll("'", "'\\''")}'`).join(' ')
    const cwdQuoted = `'${opts.cwd.replaceAll("'", "'\\''")}'`
    args.push('sh', '-c', `cd -- ${cwdQuoted} && exec ${quoted}`)
  } else {
    args.push(...opts.cmd)
  }
  return args
}

async function execRex(args: string[], timeoutMs = 15_000, env: Record<string, string | undefined> = process.env): Promise<RexExecResult> {
  try {
    const res = await execFileAsync(resolveRexBin(env), args, { timeout: timeoutMs, env: env as NodeJS.ProcessEnv })
    return { ok: true, stdout: res.stdout.trim(), stderr: res.stderr.trim() }
  } catch (err) {
    const e = err as { stdout?: string; stderr?: string; message?: string }
    return { ok: false, stdout: (e.stdout ?? '').trim(), stderr: (e.stderr ?? e.message ?? '').trim() }
  }
}

export function createRexClient(env: Record<string, string | undefined> = process.env): RexClient {
  return {
    async whoami() {
      const res = await execRex(['whoami', '--json'], 5_000, env)
      if (!res.ok) return null
      try {
        return JSON.parse(res.stdout) as { session_id?: string; block_id?: string }
      } catch {
        return null
      }
    },

    async spawn(opts) {
      const res = await execRex(buildRexSpawnArgs(opts), 20_000, env)
      if (!res.ok) throw new Error(`rex run 失败：${res.stderr || res.stdout}`)
      const parsed = JSON.parse(res.stdout) as { block_ids?: string[]; session_id?: string; window_id?: string }
      const blk = parsed.block_ids?.[0]
      if (!blk) throw new Error(`rex run 未返回 block_id：${res.stdout}`)
      if (parsed.window_id) {
        await execRex([...buildRexHostArgs(opts.host), 'window', 'rename', parsed.window_id, opts.label], 5_000, env).catch(() => {})
      }
      return { host: opts.host ?? null, session: parsed.session_id ?? opts.session ?? null, block: blk }
    },

    async send(opts) {
      const base = buildRexHostArgs(opts.host)
      const sendArgs = [...base, 'send']
      if (opts.session) sendArgs.push('-s', opts.session)
      sendArgs.push('-b', opts.block, opts.text)
      const sent = await execRex(sendArgs, 10_000, env)
      if (!sent.ok) return false
      if (opts.enter !== false) {
        const keyArgs = [...base, 'send-key']
        if (opts.session) keyArgs.push('-s', opts.session)
        keyArgs.push('-b', opts.block, 'enter')
        return (await execRex(keyArgs, 10_000, env)).ok
      }
      return true
    },

    async capture(opts) {
      const args = [...buildRexHostArgs(opts.host), 'capture']
      if (opts.session) args.push('-s', opts.session)
      args.push('-b', opts.block, '--trim', '--unwrap')
      const res = await execRex(args, 10_000, env)
      if (!res.ok) return ''
      if (!opts.lines) return res.stdout
      return res.stdout.split('\n').slice(-opts.lines).join('\n')
    },

    async isAlive(opts) {
      return (await execRex([...buildRexHostArgs(opts.host), 'block', 'inspect', opts.block, '--json'], 5_000, env)).ok
    },

    async close(opts) {
      return (await execRex([...buildRexHostArgs(opts.host), 'block', 'close', opts.block], 5_000, env)).ok
    },

    async execRemote(opts) {
      return execRex(
        [...buildRexHostArgs(opts.host), 'run', '--focus=false', '--wait', '--json', '--', ...opts.cmd],
        opts.timeoutMs ?? 20_000,
        env,
      )
    },
  }
}
