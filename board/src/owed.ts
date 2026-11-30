import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

export type Owed = { at: string; name: string | null; reason: string; since: number; tries: number }
type Looked = { looked: number | null; items: Owed[] }

const TRIES_FOR_ONE_REASON_BEFORE_A_PERSON_MUST_LOOK = 100
const OWED_FILE = 'retire-owed.json'
const MINUTE_MS = 60_000
const HOURS_SHOWN_FROM_MINUTES = 120
const NOT_LOOKED_AT_FOR_LONG_MS = 20 * MINUTE_MS

export const gaveUpOn = (o: Owed | undefined) => !!o && o.tries >= TRIES_FOR_ONE_REASON_BEFORE_A_PERSON_MUST_LOOK

const everyRepository = (dir: string): Promise<Record<string, Looked>> =>
  readFile(join(dir, OWED_FILE), 'utf8').then((s) => JSON.parse(s) as Record<string, Looked>).catch(() => ({}))

export const owedIn = async (dir: string, root: string): Promise<Looked> => (await everyRepository(dir))[root] ?? { looked: null, items: [] }

export async function owedEverywhere(dir: string): Promise<Looked> {
  const repositories = Object.values(await everyRepository(dir))
  const looks = repositories.flatMap((r) => (r.items.length && r.looked !== null ? [r.looked] : []))
  return { looked: looks.length ? Math.min(...looks) : null, items: repositories.flatMap((r) => r.items) }
}

export async function rememberOwed(dir: string, root: string, items: Owed[]) {
  await mkdir(dir, { recursive: true, mode: 0o700 })
  const path = join(dir, OWED_FILE)
  await writeFile(`${path}.${process.pid}`, JSON.stringify({ ...(await everyRepository(dir)), [root]: { looked: Date.now(), items } }))
  await rename(`${path}.${process.pid}`, path)
}

const forHowLong = (ms: number) => {
  const minutes = Math.floor(ms / MINUTE_MS)
  return minutes < HOURS_SHOWN_FROM_MINUTES ? `${minutes} 分钟` : `${Math.floor(minutes / 60)} 小时`
}

export function owedText({ looked, items }: Looked, now = Date.now()): string {
  if (!items.length) return ''
  const stale = looked !== null && now - looked > NOT_LOOKED_AT_FOR_LONG_MS ? `（${forHowLong(now - looked)}前看的）` : ''
  const gaveUp = (o: Owed) => (gaveUpOn(o) ? `，试满 ${o.tries} 次不再自动试，点名跑 nawaban retire` : '')
  return [`## 该收没收 ${items.length}${stale}`, ...items.map((o) => `- ${[o.at, o.name].filter(Boolean).join(' ')} 等了 ${forHowLong(now - o.since)}：${o.reason}${gaveUp(o)}`)].join('\n')
}
