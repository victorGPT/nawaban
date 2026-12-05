import { DomainError } from './daemon-store.ts'

export type TerminalBackend = 'herdr' | 'rex'

function parseExplicitBackend(raw: string | undefined): TerminalBackend | null {
  if (!raw) return null
  const val = raw.trim().toLowerCase()
  if (val === 'herdr' || val === 'rex') return val
  throw new DomainError(`非法 --backend / NAWABAN_BACKEND 值：${raw}（只支持 herdr 或 rex）`, 2)
}

export function extractBackendFlag(args: string[]): { backend?: string; rest: string[] } {
  const rest: string[] = []
  let backend: string | undefined
  for (let i = 0; i < args.length; i++) {
    const cur = args[i]!
    if (cur === '--backend' && i + 1 < args.length) {
      backend = args[++i]
      continue
    }
    if (cur.startsWith('--backend=')) {
      backend = cur.slice('--backend='.length)
      continue
    }
    rest.push(cur)
  }
  return { backend, rest }
}

export function resolveBackend(opts: { flag?: string; env?: Record<string, string | undefined> } = {}): TerminalBackend {
  const fromFlag = parseExplicitBackend(opts.flag)
  if (fromFlag) return fromFlag

  const env = opts.env ?? process.env
  const fromEnv = parseExplicitBackend(env.NAWABAN_BACKEND || env.NWR_BACKEND)
  if (fromEnv) return fromEnv

  if (env.HC_TERMINAL_ID) return 'herdr'
  if (env.REX_BLOCK) return 'rex'
  return 'herdr'
}
