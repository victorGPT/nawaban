import type { board } from '@vercel/board'
import { short } from './orchestrator.ts'
import type { Live } from './progress.ts'
import { liveTerminalsElseNullUnread, SITTING_AT_THE_PROMPT, terminalOf, type Terminal } from './terminals.ts'
import { boardKeptByServe } from './views.ts'

type Team = ReturnType<typeof board>
export type Window = Pick<Terminal, 'status' | 'status_ms'>
export type Row = {
  id: string
  session: string | null
  terminal: string | null
  active_at: number
  live?: Live | null
  waiting?: string | null
  pending?: { brief: string } | null
  progress?: { body: string; at: number } | null
  held_since?: number | null
  dispatched?: { at: string } | null
  unclaimed_dispatch?: { terminal: string } | null
}
export type Stall = { why: '没心跳' | '卡在确认弹窗'; minutes: number }

const MINUTE_MS = 60_000
export const STALLED_AFTER_MINUTES = 20
export const STUCK_AFTER_IDLE_MINUTES = 15
const LINE_CHARS = 60
export const AT_A_DIALOG = 'blocked'
const REASONS = ['决定', '确认', '动手', '其他'] as const
type Reason = (typeof REASONS)[number]
const REPORT_OF_A_BLOCK = /^受阻(?:\s*[（(]\s*([^）)]*?)\s*[）)])?/
const GROUPS = ['等你决定', '等你点确认', '等你动手', '停滞的 worker', '其他受阻'] as const
type Group = (typeof GROUPS)[number]
const GROUP_OF_REASON: Record<Reason, Group> = { 决定: '等你决定', 确认: '等你点确认', 动手: '等你动手', 其他: '其他受阻' }

export function blockedReasonOf(line: string): Reason | null {
  const said = REPORT_OF_A_BLOCK.exec(line.trim())
  if (!said) return null
  return REASONS.find((r) => r === said[1]) ?? '其他'
}

export const blockedReportWithItsReason = (line: string) => {
  const reason = blockedReasonOf(line)
  return reason ? `受阻（${reason}）${line.trim().replace(REPORT_OF_A_BLOCK, '')}` : null
}

export const saidBeforeTheTicketWasTakenOnAgain = (row: Pick<Row, 'progress' | 'held_since' | 'dispatched'>) =>
  !!row.progress && Math.max(row.held_since ?? 0, row.dispatched ? Date.parse(row.dispatched.at) / 1000 : 0) > row.progress.at

const blockedReasonStillStanding = (row: Row) => (row.progress && !saidBeforeTheTicketWasTakenOnAgain(row) ? blockedReasonOf(row.progress.body) : null)

const minutesSince = (ms: number, now: number) => Math.floor((now - ms) / MINUTE_MS)

export function stallOf(row: Pick<Row, 'live' | 'active_at'>, window: Window, now: number): Stall | null {
  if (window.status?.state === AT_A_DIALOG) {
    const minutes = minutesSince(window.status_ms ?? now, now)
    return minutes >= STALLED_AFTER_MINUTES ? { why: '卡在确认弹窗', minutes } : null
  }
  const minutes = minutesSince(Math.max(row.live?.at ?? 0, row.active_at) * 1000, now)
  return minutes >= STALLED_AFTER_MINUTES ? { why: '没心跳', minutes } : null
}

const watchedTerminalOf = (row: Row) => (row.session ? row.terminal : row.unclaimed_dispatch?.terminal) ?? null

export function needsYouOf(row: Row, window: Window | null | undefined, now: number): { group: Group; line: string } | null {
  if (row.pending) return { group: '等你决定', line: row.pending.brief }
  if (row.waiting) return { group: '等你动手', line: row.waiting }
  const watched = watchedTerminalOf(row)
  const held = row.session ? watched : null
  if (watched && window?.status?.state === AT_A_DIALOG) return { group: '等你点确认', line: `${watched} ${window.status.msg || '等确认'} ${minutesSince(window.status_ms ?? now, now)} 分钟` }
  const reason = blockedReasonStillStanding(row)
  if (reason) return { group: GROUP_OF_REASON[reason], line: row.progress!.body }
  if (held && window === null) return { group: '停滞的 worker', line: `${held} 终端已死` }
  if (held && window && SITTING_AT_THE_PROMPT.includes(window.status?.state ?? '')) {
    const idle = minutesSince(window.status_ms ?? now, now)
    return idle >= STUCK_AFTER_IDLE_MINUTES ? { group: '停滞的 worker', line: `${held} 卡住 ${idle} 分钟` } : null
  }
  const stall = held && window ? stallOf(row, window, now) : null
  return stall ? { group: '停滞的 worker', line: `${held} ${stall.why} ${stall.minutes} 分钟` } : null
}

export function needsYouText(rows: Row[], windowOf: (terminal: string) => Window | null | undefined, now: number): string {
  const holding = new Set(rows.flatMap((r) => (r.session && r.terminal ? [r.terminal] : [])))
  const queuedBehindAnother = (r: Row) => !r.session && holding.has(r.unclaimed_dispatch?.terminal ?? '')
  const found = rows.filter((r) => !queuedBehindAnother(r)).flatMap((r) => {
    const watched = watchedTerminalOf(r)
    const needs = needsYouOf(r, watched ? windowOf(watched) : undefined, now)
    return needs ? [{ ...needs, id: r.id }] : []
  })
  return [
    `等你 ${found.length} 件`,
    ...GROUPS.flatMap((group) => {
      const inIt = found.filter((f) => f.group === group)
      return inIt.length ? [group, ...inIt.map((f) => `  ${f.id}  ${short(f.line, LINE_CHARS)}`)] : []
    }),
  ].join('\n')
}

export async function needsYouNow(team: Team, dir: string, project: string | undefined, now = Date.now()): Promise<string> {
  const board = await boardKeptByServe(team, dir, project)
  const rows = (board.columns as { key: string; tasks: Row[] }[]).filter((c) => c.key !== 'done').flatMap((c) => c.tasks)
  const listed = await liveTerminalsElseNullUnread()
  const live = listed ? new Set(listed.map((t) => t.address)) : null
  const watched = [...new Set(rows.flatMap((r) => watchedTerminalOf(r) ?? []))]
  const windows = new Map(await Promise.all(watched.map(async (t) => [t, !live ? undefined : live.has(t) ? ((await terminalOf(t)) ?? undefined) : null] as const)))
  return needsYouText(rows, (t) => windows.get(t), now)
}

