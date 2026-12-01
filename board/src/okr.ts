import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFile, realpath } from 'node:fs/promises'
import { join } from 'node:path'
import { parseArgs, promisify } from 'node:util'
import { block, BoardError, type board, type MessageView } from '@vercel/board'
import { parse } from 'smol-toml'
import { OKR_FILE, projectOf } from './repos.ts'
import { answer, Refused } from './said.ts'

type Team = ReturnType<typeof board>
export type Kr = { name: string; target: string; unit?: string; measure?: string; wait?: string; max_age_days?: number; min_n?: number; version?: number }
export type Objective = { name: string; kr?: Kr[] }
export type KeptReading = { kr: string; value: string; as_of: string; source: string; measured_at: Round; def_hash: string }
export type Reading = { objective: string; kr: string; value: string; as_of: string; source: string; def_hash?: string }
type Round = string
type Movement = 'closer' | 'away' | 'flat'

export const MEASURE_READS_RESULTS_NEVER_RUNS_AN_EVAL_TIMEOUT = 60_000
const MEASURE_STDOUT_MAX = 64 << 20
const FAILURE_LINE_MAX = 120
const UNREADABLE_LAST_LINE_SHOWN = 60
const UNDATED_AS_OF_SHOWN = 30
const EXPONENT_CAP_KEEPING_POW10_CHEAP = 1000
const READINGS_SHOWN = 3
const DAY_MS = 86_400_000
const WEEK_MS = 7 * DAY_MS
const MESSAGES_PAGE = 500
const ID_HASH_LENGTH = 32
const NOT_COMMITTED = '未提交'
export const FAILED = ''
const BOARD_ID_WIDTH_SO_LOG_INDEX_SORTS_AS_TEXT = 20

const TARGET = /^(>=|<=|>|<|==)\s*(-?\d+(?:\.\d+)?)$/
const READING = /^(-?\d+(?:\.\d+)?(?:[eE][-+]?\d+)?)\s+(\S.*)$/
const DATED_AS_OF = /^(\d{4}-\d\d-\d\d\S*)\s*(.*)$/s
const ERROR_HEADER_NOT_RUNTIME_FOOTER = /^\s*[\w.]*(?:Error|Exception)(?:\s*\[[^\]]*\])?:/
const LINES = /\r\n|[\n\r\v\f\x1c-\x1e\x85\u{2028}\u{2029}]/u
const REPLACED = '\u{fffd}'
const exec = promisify(execFile)

type ExactDecimalAsTheOldClisDecimal = { n: bigint; e: number }
export function dec(s: string): ExactDecimalAsTheOldClisDecimal {
  const m = /^(-?)(\d+)(?:\.(\d+))?(?:[eE]([-+]?\d+))?$/.exec(s.trim())
  const e = Number(m?.[4] ?? 0) - (m?.[3] ?? '').length
  if (!m || Math.abs(e) > EXPONENT_CAP_KEEPING_POW10_CHEAP) throw new Refused(`不是数值:${s}`)
  return { n: BigInt(m[1]! + m[2]! + (m[3] ?? '')), e }
}
const align = (a: ExactDecimalAsTheOldClisDecimal, b: ExactDecimalAsTheOldClisDecimal): [bigint, bigint, number] => {
  const e = Math.min(a.e, b.e)
  return [a.n * 10n ** BigInt(a.e - e), b.n * 10n ** BigInt(b.e - e), e]
}
const cmp = (a: ExactDecimalAsTheOldClisDecimal, b: ExactDecimalAsTheOldClisDecimal) => {
  const [x, y] = align(a, b)
  return x < y ? -1 : x > y ? 1 : 0
}
const meets = (op: string, v: ExactDecimalAsTheOldClisDecimal, goal: ExactDecimalAsTheOldClisDecimal) => {
  const c = cmp(v, goal)
  return op === '>=' ? c >= 0 : op === '<=' ? c <= 0 : op === '>' ? c > 0 : op === '<' ? c < 0 : c === 0
}

function distanceToTarget(op: string, goal: ExactDecimalAsTheOldClisDecimal, v: ExactDecimalAsTheOldClisDecimal): ExactDecimalAsTheOldClisDecimal {
  const wantsMore = op === '>=' || op === '>'
  const wantsLess = op === '<=' || op === '<'
  if (wantsMore) return { n: -v.n, e: v.e }
  if (wantsLess) return v
  const [x, y, e] = align(v, goal)
  return { n: x > y ? x - y : y - x, e }
}

function movementTowardTarget(op: string, goal: ExactDecimalAsTheOldClisDecimal, prev: ExactDecimalAsTheOldClisDecimal, cur: ExactDecimalAsTheOldClisDecimal): Movement {
  const c = cmp(distanceToTarget(op, goal, cur), distanceToTarget(op, goal, prev))
  return c < 0 ? 'closer' : c > 0 ? 'away' : 'flat'
}
const target = (kr: Kr) => TARGET.exec(kr.target.trim())!.slice(1) as [string, string]

const plain = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x) && !(x instanceof Date)

function refuseWholeFileNeverSkipAKr(objectives: unknown): asserts objectives is Objective[] {
  if (!Array.isArray(objectives) || !objectives.every((o) => plain(o) && Array.isArray(o.kr ?? []) && ((o.kr ?? []) as unknown[]).every(plain))) {
    throw new Refused(`${OKR_FILE} 要写成 [[objective]] 下挂 [[objective.kr]]`)
  }
  for (const o of objectives as Record<string, unknown>[]) {
    for (const kr of (o.kr ?? []) as Record<string, unknown>[]) {
      if (typeof kr.name !== 'string' || !kr.name) throw new Refused(`${OKR_FILE}:${o.name} 下有一条 KR 没写 name`)
      if (!['measure', 'unit', 'wait'].every((k) => kr[k] === undefined || (typeof kr[k] === 'string' && !kr[k].includes('\0')))) {
        throw new Refused(`${OKR_FILE}:${o.name} / ${kr.name} 的 measure、unit、wait 要写成字符串`)
      }
      for (const field of ['max_age_days', 'min_n', 'version']) {
        const n = kr[field]
        if (n === undefined) continue
        if (typeof n !== 'bigint' || n < 0n || n > BigInt(Number.MAX_SAFE_INTEGER)) throw new Refused(`${OKR_FILE}:${o.name} / ${kr.name} 的 ${field} 要写成非负整数`)
        kr[field] = Number(n)
      }
      if (typeof kr.target !== 'string' || !TARGET.test(kr.target.trim())) throw new Refused(`${OKR_FILE}:${o.name} / ${kr.name} 的 target 要写成「>= 95」这样`)
    }
  }
}

export async function defs(root: string): Promise<Objective[]> {
  let bytes
  try {
    bytes = await readFile(join(root, OKR_FILE))
  } catch {
    throw new Refused(`没有 ${OKR_FILE}:KR 定义写在仓库里,O 由决策者定、KR 由决策者点头`)
  }
  let doc
  try {
    doc = parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes), { integersAsBigInt: true })
  } catch (error) {
    throw new Refused(`${OKR_FILE} 不是合法的 UTF-8 TOML:${(error as Error).message.split('\n')[0]}`)
  }
  const objectives = doc.objective ?? []
  refuseWholeFileNeverSkipAKr(objectives)
  return objectives
}

const utf8 = (b: Buffer) => new TextDecoder().decode(b)

function failureLine(code: unknown, stderr: Buffer | undefined) {
  const err = utf8(stderr ?? Buffer.alloc(0)).trim().split(LINES)
  return `退出码 ${code}：` + (err.find((l) => ERROR_HEADER_NOT_RUNTIME_FOOTER.test(l)) ?? err.at(-1)!).trim().slice(0, FAILURE_LINE_MAX)
}

export async function measure(root: string, cmd: string, timeout = MEASURE_READS_RESULTS_NEVER_RUNS_AN_EVAL_TIMEOUT): Promise<[string, string] | string> {
  let stdout: string
  try {
    stdout = utf8((await exec('/bin/sh', ['-c', cmd], { cwd: root, timeout, encoding: 'buffer', maxBuffer: MEASURE_STDOUT_MAX })).stdout)
  } catch (error) {
    const e = error as { killed?: boolean; code?: unknown; signal?: string; stderr?: Buffer }
    if (e.killed) return `超时（${timeout / 1000}s）`
    if (typeof e.code !== 'number' && !e.signal) throw error
    return failureLine(e.code ?? e.signal, e.stderr)
  }
  if (stdout.includes(REPLACED)) return '输出不是 UTF-8'
  const last = stdout.trim().split(LINES).at(-1)!.trim()
  const m = READING.exec(last)
  if (!m) return `最后一行不是「数值 截至」：'${last.slice(0, UNREADABLE_LAST_LINE_SHOWN)}'`
  try {
    dec(m[1]!)
  } catch (error) {
    return (error as Error).message
  }
  return [m[1]!, m[2]!]
}

const ymd = (d: Date) => Date.UTC(d.getFullYear(), d.getMonth(), d.getDate())

function whyTooOldByLocalDate(asOf: string, maxDays: number) {
  const m = /^(\d{4})-(\d\d)-(\d\d)/.exec(asOf)
  const day = m && new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]))
  if (!m || !day || day.getFullYear() !== Number(m[1]) || day.getMonth() !== Number(m[2]) - 1 || day.getDate() !== Number(m[3])) {
    return `测量失败：设了 max_age_days，截至要以 YYYY-MM-DD 开头：'${asOf.slice(0, UNDATED_AS_OF_SHOWN)}'`
  }
  const old = (ymd(new Date()) - ymd(day)) / DAY_MS
  return old > maxDays ? `测量过期：截至 ${asOf.slice(0, 10)}，已 ${old} 天，超过 ${maxDays} 天` : ''
}

const git = (cwd: string, ...args: string[]) => exec('git', args, { cwd }).then((r) => r.stdout.trim(), () => '')

const measureVersionOf = (kr: Kr) => `v${kr.version ?? 1}`
const HASHED_BEFORE_VERSIONS = /^(?!v\d+$)/
const measuredUnderTheVersionOf = (kr: Kr) => (r: KeptReading) => r.def_hash === measureVersionOf(kr) || ((kr.version ?? 1) === 1 && HASHED_BEFORE_VERSIONS.test(r.def_hash))

function keptReadingOrFailure(o: Objective, kr: Kr, got: [string, string] | string | null): Reading | null {
  const def_hash = measureVersionOf(kr)
  if (typeof got === 'string') return { objective: o.name, kr: kr.name, value: FAILED, as_of: '', source: got, def_hash }
  const d = got ? DATED_AS_OF.exec(got[1]) : null
  return got && d ? { objective: o.name, kr: kr.name, value: got[0], as_of: d[1]!, source: d[2]!, def_hash } : null
}

const SAMPLE_SIZE = /(?:^|\s)n=(\d+)(?=\s|$)|\d+\/(\d+) 人/

export function sampleOf(source: string): number | null {
  const [, n, people] = SAMPLE_SIZE.exec(source) ?? []
  return n ?? people ? Number(n ?? people) : null
}

function tooFewToJudge(kr: Kr, source: string): string {
  const n = sampleOf(source)
  return kr.min_n !== undefined && (n === null || n < kr.min_n) ? `人数不够（${n === null ? '量法没报人数' : `${n} 人`}，要 ${kr.min_n}）` : ''
}

const shownRoundedHalfUpForDisplayOnly = (v: string, unit: string) => `${Number(v).toFixed(1)}${unit}`
const UNITS_COUNTED_IN_POINTS = new Set(['%', '百分点', '个百分点'])
const ISO_DAY = /^\d{4}-(\d\d-\d\d)/
const monthDayElseAsWritten = (asOf: string) => ISO_DAY.exec(asOf)?.[1] ?? asOf

function varianceText(op: string, value: string, goal: string, unit: string) {
  const v = Number(value), g = Number(goal)
  const variance = op === '==' ? -Math.abs(v - g) : op === '<=' || op === '<' ? g - v : v - g
  const shownUnit = UNITS_COUNTED_IN_POINTS.has(unit) ? '点' : unit
  return `${variance < 0 ? '-' : '+'}${Math.abs(variance).toFixed(1)}${shownUnit ? ' ' + shownUnit : ''}`
}

function measuredRow(kr: Kr, got: [string, string] | string | null): { row: string; met: boolean } {
  const [op, goal] = target(kr)
  const unit = kr.unit ?? ''
  const want = `${op} ${goal}${unit}`
  if (got === null) return { row: `  ${kr.name}  未测 / 目标 ${want}`, met: false }
  if (typeof got === 'string') return { row: `  ${kr.name}  量不了 / 目标 ${want} · 测量失败：${got}`, met: false }
  const line = (rag: string) =>
    `  ${kr.name}  ${shownRoundedHalfUpForDisplayOnly(got[0], unit)} / 目标 ${want} · 偏差 ${varianceText(op, got[0], goal, unit)} · ${rag} · 截至 ${monthDayElseAsWritten(got[1])}`
  const why = kr.max_age_days !== undefined ? whyTooOldByLocalDate(got[1], kr.max_age_days) : ''
  if (why) return { row: `${line('黄')}  ${why}`, met: false }
  const few = tooFewToJudge(kr, got[1])
  if (few) return { row: line(few), met: false }
  const met = meets(op, dec(got[0]), dec(goal))
  return { row: line(met ? '绿' : '红'), met }
}

export async function run(root: string, timeout = MEASURE_READS_RESULTS_NEVER_RUNS_AN_EVAL_TIMEOUT) {
  const objectives = await defs(root)
  const head = (await git(root, 'log', '-1', '--format=%h %cs', '--', OKR_FILE)) || NOT_COMMITTED
  const dirty = (await git(root, 'status', '--porcelain', '--', OKR_FILE)) ? '（有未提交改动）' : ''
  const out = [`OKR · 定义 ${OKR_FILE} @ ${head}${dirty}`]
  const readings: Reading[] = []
  for (const o of objectives) {
    const rows = []
    let met = 0
    for (const kr of o.kr ?? []) {
      const got = kr.measure ? await measure(root, kr.measure, timeout) : null
      const kept = keptReadingOrFailure(o, kr, got)
      if (kept) readings.push(kept)
      const r = measuredRow(kr, got)
      met += Number(r.met)
      rows.push(r.row)
    }
    out.push(`O ${o.name} · ${met}/${rows.length} 达标`, ...rows)
  }
  return { text: out.join('\n'), readings, commit: head === NOT_COMMITTED ? undefined : head.split(' ')[0] }
}

type Attention = { kind: 'wait'; objective: string; kr: string; text: string }
const order = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0)
const withoutTieBreak = (at: string) => at.split('~')[0]!

const sameReading = (a: KeptReading, b: KeptReading) => a.value === b.value && a.as_of === b.as_of && a.source === b.source && a.def_hash === b.def_hash

function roundsOf(kept: KeptReading[]) {
  const readings = kept.filter((r) => r.value !== FAILED)
  return readings.filter((r, i) => i === 0 || !sameReading(readings[i - 1]!, r))
}

function currentSeries(kept: KeptReading[]) {
  const starts = kept.flatMap((r, i) => (i === 0 || kept[i - 1]!.def_hash !== r.def_hash ? [i] : []))
  return starts.length ? roundsOf(kept.slice(starts.at(-1))) : []
}

function statusOf(kr: Kr, last: KeptReading | undefined) {
  if (!last) return 'untested'
  if (kr.max_age_days !== undefined && whyTooOldByLocalDate(last.as_of, kr.max_age_days)) return 'stale'
  if (tooFewToJudge(kr, last.source)) return 'undecided'
  const [op, goal] = target(kr)
  return meets(op, dec(last.value), dec(goal)) ? 'met' : 'missed'
}

const measuredBy = (cutoff: number) => (r: KeptReading) => Date.parse(withoutTieBreak(r.measured_at)) <= cutoff

export function judge(objectives: Objective[], rows: KeptReading[], repo: string, defCommit: string | null, now = Date.now()) {
  rows = [...rows].sort((a, b) => order(a.measured_at, b.measured_at) || order(a.as_of, b.as_of))
  const byKr = Map.groupBy(rows, (r) => r.kr)
  const attention: Attention[] = []
  const judged = objectives.map((o) => {
    const krs = (o.kr ?? []).map((kr) => {
      const [op, goalText] = target(kr)
      const kept = (byKr.get(kr.name) ?? []).filter(measuredUnderTheVersionOf(kr))
      const rs = currentSeries(kept)
      const failure = kept.at(-1)?.value === FAILED ? kept.at(-1)!.source : null
      const last = rs.at(-1)
      const weekAgo = rs.findLast(measuredBy(now - WEEK_MS))
      if (kr.wait && !kr.measure) attention.push({ kind: 'wait', objective: o.name, kr: kr.name, text: kr.wait })
      return {
        name: kr.name,
        target: `${op} ${goalText}`,
        target_op: op,
        target_value: Number(goalText),
        unit: kr.unit ?? '',
        status: failure !== null ? 'unmeasurable' : statusOf(kr, last),
        n: last ? sampleOf(last.source) : null,
        min_n: kr.min_n ?? null,
        value: last ? Number(last.value) : null,
        as_of: last?.as_of ?? null,
        source: last?.source ?? null,
        history: rs.slice(-READINGS_SHOWN).map((r) => ({ value: Number(r.value), as_of: r.as_of })),
        week_ago: weekAgo ? Number(weekAgo.value) : null,
        trend: weekAgo && last ? movementTowardTarget(op, dec(goalText), dec(weekAgo.value), dec(last.value)) : null,
        wait: kr.wait ?? null,
        failure,
        series: last ? { version: kr.version ?? 1, since: withoutTieBreak(rs[0]!.measured_at).slice(0, 10) } : null,
      }
    })
    return { name: o.name, met: krs.filter((k) => k.status === 'met').length, total: krs.length, krs }
  })
  return {
    repo,
    def_commit: defCommit,
    last_measured_at: rows.length ? withoutTieBreak(rows.at(-1)!.measured_at) : null,
    met: judged.reduce((n, o) => n + o.met, 0),
    total: judged.reduce((n, o) => n + o.total, 0),
    objectives: judged,
    attention,
  }
}

const UNMEASURED_STATUSES = new Set(['untested', 'unmeasurable', 'stale'])

export function gapToTargetOf(kr: { status: string; value: number | null; target_value: number }): number {
  if (kr.value === null || UNMEASURED_STATUSES.has(kr.status)) return Infinity
  if (kr.status === 'met') return 0
  return Math.abs(kr.target_value - kr.value) / (Math.abs(kr.target_value) || 1)
}

const MOVEMENT_WORDS: Record<Movement, string> = { closer: '离目标更近', away: '离目标更远', flat: '没动' }

export function weekText(data: ReturnType<typeof judge>) {
  const moved = data.objectives.flatMap((o) => o.krs.filter((k) => k.trend && k.trend !== 'flat').map((k) => `  ${k.name}  ${k.week_ago}${k.unit} → ${k.value}${k.unit} · ${MOVEMENT_WORDS[k.trend!]}`))
  return moved.length ? ['比一周前：', ...moved].join('\n') : '比一周前：没有 KR 变化，或还没满一周的读数'
}

export const okrChannel = (project: string) => `okr/${project}`

export const key = (...parts: string[]) => 'okr-' + createHash('sha256').update(parts.join('\0')).digest('hex').slice(0, ID_HASH_LENGTH)
const blocksOf = (m: MessageView, schema: string, version = 1) =>
  m.deleted ? [] : m.blocks.filter((b) => b.schema === schema && b.version === version && b.data).map((b) => b.data as Record<string, unknown>)

function keptOf(m: MessageView): KeptReading[] {
  const measured_at = `${m.createdAt}~${m.id.padStart(BOARD_ID_WIDTH_SO_LOG_INDEX_SORTS_AS_TEXT, '0')}`
  return [
    ...blocksOf(m, 'nawaban-kr-reading').map((d) => ({ kr: d.kr, value: d.value, as_of: d.as_of, source: d.source, measured_at, def_hash: '' }) as KeptReading),
    ...blocksOf(m, 'nawaban-kr-reading', 2).map((d) => ({ kr: d.kr, value: d.value, as_of: d.as_of, source: d.source, measured_at, def_hash: d.def_hash }) as KeptReading),
    ...blocksOf(m, 'nawaban-kr-failure').map((d) => ({ kr: d.kr, value: FAILED, as_of: '', source: d.failure, measured_at, def_hash: d.def_hash }) as KeptReading),
  ]
}

const BEFORE_EVERY_MESSAGE = '0'

async function wholeThreadsRootFirst(team: Team, channel: string) {
  const threads = new Map<string, MessageView[]>()
  for (let after = BEFORE_EVERY_MESSAGE; ; ) {
    const { messages, cursor } = await team.channel(channel).messages({ after, limit: MESSAGES_PAGE })
    for (const m of messages) {
      const root = m.re ?? m.id
      threads.set(root, [...(threads.get(root) ?? []), m])
    }
    if (messages.length < MESSAGES_PAGE) break
    after = cursor
  }
  return [...threads.values()]
}

export async function load(team: Team, project: string): Promise<KeptReading[]> {
  return (await wholeThreadsRootFirst(team, okrChannel(project))).flat().flatMap(keptOf)
}

async function latestKept(team: Team, clientId: string) {
  const root = await team.posted(clientId).catch((error) => {
    if (error instanceof BoardError && error.code === 'post_not_found') return null
    throw error
  })
  const found = root ? await team.thread(root.id).then((t) => [t.message, ...t.replies]) : []
  const kept = found.flatMap((m) => keptOf(m).map((r) => ({ ...r, id: m.id })))
  return kept.sort((a, b) => order(a.measured_at, b.measured_at)).at(-1) ?? null
}

export async function keepEachNewReadingOnce(team: Team, project: string, readings: Reading[], commit?: string) {
  let kept = 0
  for (const r of readings) {
    const thread = key(project, r.kr)
    const def_hash = r.def_hash ?? ''
    const latest = await latestKept(team, thread)
    if (latest && sameReading(latest, { ...r, def_hash, measured_at: '' })) continue
    await keepAs(team, project, r, key(project, r.kr, latest?.id ?? '', r.value, r.as_of, r.source, def_hash), commit)
    if (r.value !== FAILED) kept++
  }
  return kept
}

export async function keepAs(team: Team, project: string, r: Reading, id: string, commit?: string) {
  const data = { objective: r.objective, kr: r.kr, ...(commit ? { commit } : {}) }
  const def_hash = r.def_hash ?? ''
  const text =
    r.value === FAILED
      ? block('nawaban-kr-failure@1', { ...data, failure: r.source, def_hash })
      : r.def_hash === undefined
        ? block('nawaban-kr-reading@1', { ...data, value: r.value, as_of: r.as_of, source: r.source })
        : block('nawaban-kr-reading@2', { ...data, value: r.value, as_of: r.as_of, source: r.source, def_hash })
  const oneThreadPerKr = await team.post(okrChannel(project), { id: key(project, r.kr), text: r.kr })
  await team.reply(oneThreadPerKr.id, { id, text })
}

export async function mainCheckout(cwd: string) {
  const common = await git(cwd, 'rev-parse', '--path-format=absolute', '--git-common-dir')
  return common ? realpath(join(common, '..')) : null
}

export function okr(argv: string[], team: Team, dir: string, { cwd = process.cwd(), timeout = MEASURE_READS_RESULTS_NEVER_RUNS_AN_EVAL_TIMEOUT } = {}): Promise<number> {
  return answer(argv, async () => {
    const { values, positionals } = parseArgs({ args: argv, allowPositionals: true, options: { json: { type: 'boolean' }, accept: { type: 'string' }, resume: { type: 'string' } } })
    if (positionals.length) throw new Refused('用法：nawaban okr', 2)
    if (values.accept !== undefined || values.resume !== undefined) process.stderr.write('（不再有验收和硬停，--accept、--resume 没记）\n')
    const top = await git(cwd, 'rev-parse', '--show-toplevel')
    if (!top) throw new Refused('okr 要在 git 仓库里跑')
    const repo = (await mainCheckout(top))!
    const project = await projectOf(dir, repo)
    const { text, readings, commit } = await run(top, timeout)
    if (!values.json) process.stdout.write(text + '\n')
    if (!project) {
      process.stderr.write(`(仓库 ${repo} 不在 ${join(dir, 'repos.json')},读数没记)\n`)
      return { shown: '', json: { repo, readings } }
    }
    const kept = await keepEachNewReadingOnce(team, project, readings, commit)
    const data = judge(await defs(repo), await load(team, project), repo, null)
    return { shown: `读数新记 ${kept} 条\n${weekText(data)}`, json: { kept, ...data } }
  })
}

export async function okrData(team: Team, dir: string, inRepo: string) {
  const repo = await mainCheckout(inRepo)
  if (!repo) throw new Refused('json okr 要在 git 仓库里跑,或给 --repo')
  const objectives = await defs(repo)
  const project = await projectOf(dir, repo)
  if (!project) throw new Refused(`仓库 ${repo} 不在 ${join(dir, 'repos.json')}`)
  return judge(objectives, await load(team, project), repo, (await git(repo, 'log', '-1', '--format=%h', '--', OKR_FILE)) || null)
}

export async function jsonOkr(argv: string[], team: Team, dir: string, cwd = process.cwd()): Promise<number> {
  let out
  try {
    const { values, positionals } = parseArgs({ args: argv, allowPositionals: true, options: { repo: { type: 'string' } } })
    if (positionals.length) throw new Refused('usage: nawaban json okr [--repo <path>]', 2)
    out = await okrData(team, dir, values.repo ?? cwd)
  } catch (error) {
    process.stdout.write(JSON.stringify({ error: (error as Error).message }) + '\n')
    return error instanceof Refused ? error.code : 1
  }
  process.stdout.write(JSON.stringify(out) + '\n')
  return 0
}
