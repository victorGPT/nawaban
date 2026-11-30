import { existsSync } from 'node:fs'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

export type Owed = { at: string; name: string | null; reason: string; since: number; tries: number }
type Looked = { looked: number | null; items: Owed[] }

const TRIES_FOR_ONE_REASON_BEFORE_A_PERSON_MUST_LOOK = 100
const OWED_FILE = 'retire-owed.json'
export const RETIRE_OFF_FILE = 'retire-off'
const LISTED_ONE_BY_ONE_AT_MOST = 10
const REASONS_SHOWN = 5
const NAMES_SHOWN_PER_REASON = 3
const MINUTE_MS = 60_000
const HOURS_SHOWN_FROM_MINUTES = 120
const NOT_LOOKED_AT_FOR_LONG_MS = 20 * MINUTE_MS

export const retiringByItselfIsOff = (dir: string) => existsSync(join(dir, RETIRE_OFF_FILE))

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

const kindOf = (reason: string) => reason.split('：')[0]!.replace(/worktree \S+/, 'worktree').replace(/ \d+ 个$/, '')

function byReason(items: Owed[]): string[] {
  const groups = [...Map.groupBy(items, (o) => kindOf(o.reason))].sort(([, a], [, b]) => b.length - a.length)
  const lines = groups.slice(0, REASONS_SHOWN).map(([kind, of]) => `- ${kind} ${of.length}：${of.slice(0, NAMES_SHOWN_PER_REASON).map((o) => o.name ?? o.at).join('、')}${of.length > NAMES_SHOWN_PER_REASON ? ' 等' : ''}`)
  return [...lines, `- ${groups.length > REASONS_SHOWN ? `另有 ${groups.length - REASONS_SHOWN} 种原因，` : ''}逐条看跑 nawaban retire --due`]
}

export function owedText({ looked, items }: Looked, now = Date.now()): string {
  if (!items.length) return ''
  const stale = looked !== null && now - looked > NOT_LOOKED_AT_FOR_LONG_MS ? `（${forHowLong(now - looked)}前看的）` : ''
  const gaveUp = (o: Owed) => (gaveUpOn(o) ? `，试满 ${o.tries} 次不再自动试，点名跑 nawaban retire` : '')
  const gaveUpCount = items.filter(gaveUpOn).length
  if (items.length > LISTED_ONE_BY_ONE_AT_MOST) return [`## 该收没收 ${items.length}${stale}${gaveUpCount ? `，${gaveUpCount} 个试满不再自动试` : ''}`, ...byReason(items)].join('\n')
  return [`## 该收没收 ${items.length}${stale}`, ...items.map((o) => `- ${[o.at, o.name].filter(Boolean).join(' ')} 等了 ${forHowLong(now - o.since)}：${o.reason}${gaveUp(o)}`)].join('\n')
}
