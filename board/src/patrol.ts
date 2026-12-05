import { execFile } from 'node:child_process'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import type { board } from '@vercel/board'
import { liveOrchestratorInRepository, liveTerminalsElseNullUnread, screenOf, sentTo, SITTING_AT_THE_PROMPT, terminalOf, workerProfileOf } from './terminals.ts'
import { reposReadOnEveryUseSoEditsNeedNoRestart } from './repos.ts'
import { retiringByItselfIsOff } from './owed.ts'
import { short } from './orchestrator.ts'
import { boardData, tasksOf } from './views.ts'
import { mainCheckoutRealPathOf } from './host.ts'
import { AT_A_DIALOG, stallOf, type Stall } from './needs-you.ts'
import type { Live } from './progress.ts'

const exec = promisify(execFile)
const CLI = fileURLToPath(new URL('./cli.ts', import.meta.url))
type Team = ReturnType<typeof board>
type Row = {
  id: string
  status: string
  session: string | null
  terminal: string | null
  active_at: number
  live?: Live | null
  waiting?: string | null
  progress?: { body: string } | null
  unclaimed_dispatch?: { terminal: string; at: number } | null
}
type Kind = '卡住' | '没领' | '掉线' | Stall['why']
const STALLS_GO_ON_THE_TICKET: Kind[] = ['没心跳', '卡在确认弹窗']
type Finding = { project: string; task: string; terminal: string; kind: Kind; minutes: number; last: string }
type Reported = Record<string, Kind>
type Unread = { unread: string }
type Look = Finding | Unread | null

const { heldTicketState } = (await import(new URL('../../herdr/mods/nawaban-board/logic.js', import.meta.url).href)) as {
  heldTicketState: (t: Row, window: { status: string } | null | undefined) => string
}

export const PATROL_EVERY_MS = 5 * 60_000
const MINUTE_MS = 60_000
const RETIRING_ONE_REPOSITORY_AT_MOST_MS = 8 * MINUTE_MS
const STUCK_AFTER_IDLE_MINUTES = 15
const UNCLAIMED_AFTER_MINUTES = 10
const SAID_BLOCKED_ON_THE_TICKET = /受阻/
const LAST_LINE_CHARS = 80
const SAYS_SOMETHING = /[\p{L}\p{N}]/u
const REPORTED_FILE = 'patrol-reported.json'

const screenTail = async (terminal: string) => (await screenOf(terminal)).split('\n').filter((l) => SAYS_SOMETHING.test(l))

async function findingOf(project: string, row: Row, live: Set<string>, holding: Set<string>, now: number): Promise<Look> {
  const at = (terminal: string, kind: Kind, minutes: number, last = '') => ({ project, task: row.id, terminal, kind, minutes, last })
  const unclaimed = row.unclaimed_dispatch
  if (!row.session) {
    if (!unclaimed || !live.has(unclaimed.terminal) || holding.has(unclaimed.terminal)) return null
    const starting = await terminalOf(unclaimed.terminal)
    const atTheTrustDialog = starting?.status?.state === AT_A_DIALOG ? stallOf(row, starting, now) : null
    if (atTheTrustDialog) return at(unclaimed.terminal, atTheTrustDialog.why, atTheTrustDialog.minutes)
    const minutes = Math.floor((now - unclaimed.at * 1000) / MINUTE_MS)
    return minutes >= UNCLAIMED_AFTER_MINUTES ? at(unclaimed.terminal, '没领', minutes, await lastLineOf(unclaimed.terminal)) : null
  }
  if (!row.terminal) return null
  if (!live.has(row.terminal)) return heldTicketState(row, null) === 'stopped' ? at(row.terminal, '掉线', 0) : null
  const seen = await terminalOf(row.terminal)
  if (!seen) return { unread: problemKey({ project, task: row.id, terminal: row.terminal }) }
  const word = seen.status?.state ?? ''
  const minutes = seen.status_ms ? Math.floor((now - seen.status_ms) / MINUTE_MS) : 0
  const saidBlocked = SAID_BLOCKED_ON_THE_TICKET.test(row.progress?.body ?? '')
  if (!SITTING_AT_THE_PROMPT.includes(word)) {
    const stall = saidBlocked || row.waiting ? null : stallOf(row, seen, now)
    return stall ? at(row.terminal, stall.why, stall.minutes) : null
  }
  const stuck = heldTicketState(row, { status: 'idle' }) === 'stopped' && minutes >= STUCK_AFTER_IDLE_MINUTES && !saidBlocked
  return stuck ? at(row.terminal, '卡住', minutes, short(seen.status?.msg || (await screenTail(row.terminal)).at(-1) || '', LAST_LINE_CHARS)) : null
}

async function lastLineOf(terminal: string): Promise<string> {
  const seen = await terminalOf(terminal)
  return short(seen?.status?.msg || (await screenTail(terminal)).at(-1) || '', LAST_LINE_CHARS)
}

export function patrolLine(f: Finding): string {
  if (STALLS_GO_ON_THE_TICKET.includes(f.kind)) return `停滞：${f.kind} ${f.minutes} 分钟`
  const last = f.last ? `，最后一行：${f.last}` : ''
  if (f.kind === '卡住') return `巡检：${f.terminal} 卡住 ${f.minutes} 分钟，持 ${f.task}${last}`
  if (f.kind === '没领') return `巡检：${f.terminal} 被指派 ${f.task} ${f.minutes} 分钟没认领${last}`
  return `巡检：${f.terminal} 终端已死，还持 ${f.task}`
}

const problemKey = (f: Pick<Finding, 'project' | 'task' | 'terminal'>) => `${f.project}|${f.task}|${f.terminal}`
const ofProject = (project: string) => (k: string) => k.startsWith(`${project}|`)

async function reportedBefore(dir: string): Promise<Reported> {
  return readFile(join(dir, REPORTED_FILE), 'utf8').then((s) => JSON.parse(s) as Reported, () => ({}))
}

async function rememberWhole(dir: string, reported: Reported) {
  await mkdir(dir, { recursive: true })
  const file = join(dir, REPORTED_FILE)
  await writeFile(`${file}.${process.pid}`, JSON.stringify(reported))
  await rename(`${file}.${process.pid}`, file)
}

async function delivered(team: Team, f: Finding, orch: string | null): Promise<boolean> {
  const line = patrolLine(f)
  if (orch && !STALLS_GO_ON_THE_TICKET.includes(f.kind) && (await sentTo(orch, line))) return true
  const task = (await tasksOf(team, f.project)).find((m) => (m.labels.key ?? `#${m.id}`) === f.task)
  if (!task) return false
  await team.reply(task.id, line)
  return true
}

async function assignmentsOfGoneWorkersBackToThePool(team: Team, project: string, rows: Row[], live: Set<string>, log: (line: string) => void) {
  const leftBehind = new Set(rows.filter((r) => !r.session && r.unclaimed_dispatch && !live.has(r.unclaimed_dispatch.terminal)).map((r) => r.id))
  if (!leftBehind.size) return
  const running = await Promise.all([...live].map((address) => terminalOf(address)))
  if (running.includes(null)) return log(`巡检：${project} 有终端读不到，这一轮不把指派放回池子`)
  const profilesStillRunning = new Set(running.map((t) => workerProfileOf(t!)))
  for (const task of await tasksOf(team, project)) {
    const kept = task.task?.for
    if (!kept || !leftBehind.has(task.labels.key ?? `#${task.id}`) || profilesStillRunning.has(kept.slice(kept.lastIndexOf('+') + 1))) continue
    await team.tasks.assign(task.id, null)
    const line = `巡检：排给 ${kept} 的 worker 已不在，${task.labels.key ?? `#${task.id}`} 放回公共池`
    await team.reply(task.id, line)
    log(line)
  }
}

export async function patrolOnce(team: Team, dir: string, now = Date.now(), log: (line: string) => void = () => {}) {
  const listed = await liveTerminalsElseNullUnread()
  if (!listed) return log('巡检：hc ls 读不到，这一轮跳过')
  const live = new Set(listed.map((t) => t.address))
  const before = await reportedBefore(dir)
  const after: Reported = {}
  for (const [project, checkout] of Object.entries(await reposReadOnEveryUseSoEditsNeedNoRestart(dir))) {
    try {
      const rows = ((await boardData(team, project)).columns as { key: string; tasks: Row[] }[]).filter((c) => c.key !== 'done').flatMap((c) => c.tasks)
      const holding = new Set(rows.filter((r) => r.session && r.terminal).map((r) => r.terminal!))
      await assignmentsOfGoneWorkersBackToThePool(team, project, rows, live, log)
      const looks = await Promise.all(rows.map((r) => findingOf(project, r, live, holding, now)))
      for (const { unread } of looks.filter((l): l is Unread => l !== null && 'unread' in l)) if (before[unread]) after[unread] = before[unread]
      const findings = looks.filter((l): l is Finding => l !== null && !('unread' in l))
      const fresh = findings.filter((f) => before[problemKey(f)] !== f.kind)
      const root = fresh.length ? await mainCheckoutRealPathOf(checkout) : null
      const orch = root ? await liveOrchestratorInRepository(root) : null
      for (const f of findings) {
        if (!fresh.includes(f) || (await delivered(team, f, orch))) after[problemKey(f)] = f.kind
      }
    } catch (error) {
      log(`巡检：${project} 这一轮没看完（${(error as Error).message}）`)
      for (const k of Object.keys(before).filter(ofProject(project))) after[k] = before[k]!
    }
  }
  await rememberWhole(dir, after)
}

export async function retireDueInEveryRepository(dir: string, boardUrl: string, log: (line: string) => void = () => {}) {
  const checkouts = Object.values(await reposReadOnEveryUseSoEditsNeedNoRestart(dir))
  const roots = new Set(await Promise.all(checkouts.map((checkout) => mainCheckoutRealPathOf(checkout))))
  for (const root of roots) {
    if (retiringByItselfIsOff(dir)) return
    if (!root) continue
    const env = { ...process.env, BOARD_URL: boardUrl, NAWABAN_BOARD_DIR: dir }
    await exec(process.execPath, [CLI, 'retire', '--due', '--yes'], { cwd: root, env, timeout: RETIRING_ONE_REPOSITORY_AT_MOST_MS }).then(
      ({ stdout }) => stdout.includes('收了') && log(`自动收 ${root}：${stdout.trim()}`),
      (error) => log(`自动收 ${root} 这一轮没跑完，下一轮再试：${String(error.stderr || error.message).trim()}`),
    )
  }
}

export function patrolForever(team: Team, dir: string, boardUrl: string, log: (line: string) => void) {
  const sweep = () => patrolOnce(team, dir, Date.now(), log).catch((error) => log(`巡检出错：${(error as Error).message}`))
  let retiring = false
  const retireUnlessTheLastRoundStillRuns = async () => {
    if (retiring) return
    retiring = true
    await retireDueInEveryRepository(dir, boardUrl, log).catch((error) => log(`自动收出错：${(error as Error).message}`))
    retiring = false
  }
  setInterval(sweep, PATROL_EVERY_MS).unref()
  setInterval(retireUnlessTheLastRoundStillRuns, PATROL_EVERY_MS).unref()
  void sweep()
}
