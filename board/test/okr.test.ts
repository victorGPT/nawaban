import { execFileSync } from 'node:child_process'
import { existsSync, realpathSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { board } from '@vercel/board'
import { local } from '@vercel/board/backend-local'
import { registerSchemas } from '../src/schemas.ts'
import { stable } from './stable.ts'
import { judge, jsonOkr, okr, run, sampleOf, weekText, type KeptReading, type Kr, type Objective } from '../src/okr.ts'

const OKR_PORTED_FROM_THE_OLD_TEST_OKR_PY = `
[[objective]]
name = "听得懂需求"

[[objective.kr]]
name = "意图准确率"
target = ">= 95"
unit = "%"
measure = "echo '进度日志'; echo '100.0 2026-11-17'"

[[objective.kr]]
name = "L1 首位"
target = ">= 95"
unit = "%"
measure = "echo '89 2026-11-17'"

[[objective.kr]]
name = "边界难例"
target = ">= 80"

[[objective]]
name = "推荐能减少筛选"

[[objective.kr]]
name = "硬条件违反"
target = "<= 0"
measure = "echo 'missing data' >&2; exit 3"

[[objective.kr]]
name = "没写日期"
target = ">= 1"
measure = "echo 5"

[[objective.kr]]
name = "不是数"
target = ">= 1"
measure = "echo 'n/a 2026-11-17'"
`

type Team = ReturnType<typeof board>
let team: Team
beforeAll(async () => {
  team = board({ backend: local({ memory: true }) })
  await registerSchemas(team)
})

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd, stdio: 'pipe' }).toString().trim()
const okrFile = (root: string) => join(root, 'docs/agents/okr.toml')

async function repo(text: string | Buffer = OKR_PORTED_FROM_THE_OLD_TEST_OKR_PY) {
  const root = realpathSync(await mkdtemp(join(tmpdir(), 'nawaban-okr-')))
  await mkdir(join(root, 'docs/agents'), { recursive: true })
  await writeFile(okrFile(root), text)
  git(root, 'init', '-q')
  git(root, 'add', '.')
  git(root, 'commit', '-qm', 'okr')
  return root
}
const write = (root: string, text: string | Buffer) => writeFile(okrFile(root), text)
const define = (root: string, krs: [string, string, string?][]) =>
  write(root, '[[objective]]\nname = "O"\n' + krs.map(([n, t, x = '']) => `[[objective.kr]]\nname = "${n}"\ntarget = "${t}"\n${x}\n`).join(''))
const line = (out: string, name: string) => out.split('\n').find((l) => l.includes(name)) ?? ''
const text = async (root: string, timeout?: number) => (await run(root, timeout)).text

type Project = { root: string; dir: string; name: string }
let projects = 0

async function projectOnItsOwnBoardWithItsOwnReposJson(text: string = OKR_PORTED_FROM_THE_OLD_TEST_OKR_PY): Promise<Project> {
  const root = await repo(text)
  const dir = await mkdtemp(join(tmpdir(), 'nawaban-okr-board-'))
  const name = `p${++projects}`
  await writeFile(join(dir, 'repos.json'), JSON.stringify({ [name]: root }))
  return { root, dir, name }
}

async function capture(fn: () => Promise<number>) {
  let out = ''
  let err = ''
  const spies = [
    vi.spyOn(process.stdout, 'write').mockImplementation((c) => ((out += String(c)), true)),
    vi.spyOn(process.stderr, 'write').mockImplementation((c) => ((err += String(c)), true)),
  ]
  try {
    return { code: await fn(), out, err }
  } finally {
    for (const spy of spies) spy.mockRestore()
  }
}
const nawabanOkr = (p: Project, ...argv: string[]) => capture(() => okr(argv, team, p.dir, { cwd: p.root }))
async function jokr(p: Project, ...argv: string[]) {
  const { code, out } = await capture(() => jsonOkr(argv, team, p.dir, p.root))
  return { code, data: JSON.parse(out) }
}

const day = (n: number) => {
  const d = new Date()
  d.setDate(d.getDate() - n)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

describe('okr measures each KR and never narrates', () => {
  it('counts a KR as met only when its measured value meets the target', async () => {
    const out = await text(await repo())
    expect(out).toContain('听得懂需求 · 1/3 达标')
    expect(out).toContain('推荐能减少筛选 · 0/3 达标')
    expect(line(out, '意图准确率')).toMatch(/ · 绿 · /)
    expect(out).toContain('100.0% / 目标 >= 95%')
    expect(out).toContain('截至 11-17')
    expect(line(out, 'L1 首位')).toMatch(/ \/ 目标 .* · 偏差 -[\d.]+ .*· 红 · 截至 /)
    expect(out).toContain('89.0% / 目标 >= 95%')
  })

  it('calls no measure untested, and says why a broken one failed', async () => {
    const out = await text(await repo())
    expect(line(out, '边界难例')).toBe('  边界难例  未测 / 目标 >= 80')
    expect(line(out, '硬条件违反')).toMatch(/测量失败.*missing data/)
    expect(line(out, '没写日期')).toContain('测量失败')
    expect(line(out, '不是数')).toContain('测量失败')
  })

  it('names the error line of a crash, not the runtime footer', async () => {
    const root = await repo(`[[objective]]\nname = "O"\n[[objective.kr]]\nname = "崩"\ntarget = ">= 1"\nmeasure = '''printf '  at x\nError [ERR_MODULE_NOT_FOUND]: no pkg\n  at y\n\nNode.js v26\n' >&2; exit 1'''\n`)
    expect(line(await text(root), '崩')).toContain('ERR_MODULE_NOT_FOUND')
  })

  it('names the exception of a Python crash, not a traceback path', async () => {
    const root = await repo(`[[objective]]\nname = "O"\n[[objective.kr]]\nname = "崩"\ntarget = ">= 1"\nmeasure = '''python3 -c 'exec(compile("1/0", "errors.py", "exec"))' '''\n`)
    expect(line(await text(root), '崩')).toContain('ZeroDivisionError')
  })

  it('fails a slow measure instead of hanging', async () => {
    const root = await repo('[[objective]]\nname = "O"\n[[objective.kr]]\nname = "慢"\ntarget = ">= 1"\nmeasure = "sleep 5"\n')
    expect(line(await text(root, 500), '慢')).toMatch(/测量失败.*超时/)
  })

  it("names the definitions' commit and flags uncommitted edits", async () => {
    const root = await repo()
    const head = git(root, 'rev-parse', '--short', 'HEAD')
    const first = (await text(root)).split('\n')[0]!
    expect(first).toContain(head)
    expect(first).not.toContain('未提交')
    await write(root, OKR_PORTED_FROM_THE_OLD_TEST_OKR_PY.replace('>= 95', '>= 90'))
    expect((await text(root)).split('\n')[0]).toContain('未提交')
  })

  it.each(['95', '=> 95', '>= abc', ''])('refuses the whole file for the target %j', async (target) => {
    await expect(run(await repo(OKR_PORTED_FROM_THE_OLD_TEST_OKR_PY.replace('target = ">= 80"', `target = "${target}"`)))).rejects.toThrow(/边界难例.*target/)
  })

  it('refuses a repository with no definitions', async () => {
    const root = realpathSync(await mkdtemp(join(tmpdir(), 'nawaban-okr-')))
    git(root, 'init', '-q')
    await expect(run(root)).rejects.toThrow(/docs\/agents\/okr.toml/)
  })

  it('refuses a KR without a name, or with a numeric target', async () => {
    const root = await repo('[[objective]]\nname = "O"\n[[objective.kr]]\ntarget = ">= 95"\n')
    await expect(run(root)).rejects.toThrow(/没写 name/)
    await write(root, '[[objective]]\nname = "O"\n[[objective.kr]]\nname = "K"\ntarget = 95\n')
    await expect(run(root)).rejects.toThrow(/target/)
  })

  it('fails only the KR whose measure prints bad bytes', async () => {
    const root = await repo(`[[objective]]\nname = "O"\n[[objective.kr]]\nname = "坏字节"\ntarget = ">= 1"\nmeasure = '''printf '\\377' '''\n[[objective.kr]]\nname = "好的"\ntarget = ">= 1"\nmeasure = "echo '2 today'"\n`)
    const out = await text(root)
    expect(line(out, '坏字节')).toContain('测量失败')
    expect(line(out, '好的')).toBe('  好的  2.0 / 目标 >= 1 · 偏差 +1.0 · 绿 · 截至 today')
  })

  it.each([
    Buffer.from([0xff]),
    'objective = 5\n',
    '[[objective]]\nname = "O"\nkr = [1]\n',
    '[[objective]]\nname = "O"\n[[objective.kr]]\nname = "K"\ntarget = ">= 1"\nmeasure = true\n',
    '[[objective]]\nname = "O"\n[[objective.kr]]\nname = 3\ntarget = ">= 1"\n',
    '[[objective]]\nname = "O"\n[[objective.kr]]\nname = "K"\ntarget = ">= 1"\nmax_age_days = 1' + '0'.repeat(5000) + '\n',
  ])('refuses a definitions file of the wrong shape (%#)', async (body) => {
    await expect(run(await repo(body))).rejects.toThrow(/okr\.toml/)
  })

  it('misses a reading just below the target, however many digits', async () => {
    const root = await repo(
      '[[objective]]\nname = "O"\n[[objective.kr]]\nname = "K"\ntarget = ">= 9007199254740993"\nmeasure = "echo 9007199254740992 today"\n' +
        '[[objective.kr]]\nname = "J"\ntarget = ">= 1.0000000000000001"\nmeasure = "echo 1 today"\n',
    )
    expect(await text(root)).toContain('0/2 达标')
  })

  it('calls a reading older than max_age_days stale, not met', async () => {
    const root = await repo(
      '[[objective]]\nname = "O"\n' +
        `[[objective.kr]]\nname = "新"\ntarget = ">= 1"\nmax_age_days = 7\nmeasure = "echo '5 ${day(2)} report.md'"\n` +
        `[[objective.kr]]\nname = "旧"\ntarget = ">= 1"\nmax_age_days = 7\nmeasure = "echo '5 ${day(10)}'"\n` +
        `[[objective.kr]]\nname = "无日期"\ntarget = ">= 1"\nmax_age_days = 7\nmeasure = "echo '5 latest'"\n`,
    )
    const out = await text(root)
    expect(out).toContain('1/3 达标')
    expect(line(out, '新')).toMatch(/ · 绿 · /)
    expect(line(out, '旧')).toMatch(/ · 黄 · 截至 .*测量过期/)
    expect(line(out, '无日期')).toContain('测量失败')
  })

  it.each(['-1', 'true', '"7"', '1.5', '1.0'])('refuses the file for max_age_days = %s', async (age) => {
    await expect(run(await repo(`[[objective]]\nname = "O"\n[[objective.kr]]\nname = "K"\ntarget = ">= 1"\nmax_age_days = ${age}\n`))).rejects.toThrow(/max_age_days/)
  })

  it('never counts a reading with bad bytes or a compact date', async () => {
    const root = await repo(
      '[[objective]]\nname = "O"\n' +
        `[[objective.kr]]\nname = "坏截至"\ntarget = ">= 1"\nmeasure = '''printf '2 \\377' '''\n` +
        '[[objective.kr]]\nname = "紧凑日期"\ntarget = ">= 1"\nmax_age_days = 7\nmeasure = "echo 2 $(date +%Y%m%d)"\n',
    )
    const out = await text(root)
    expect(out).toContain('0/2 达标')
    expect(line(out, '坏截至')).toContain('测量失败')
    expect(line(out, '紧凑日期')).toContain('测量失败')
  })

  it('refuses the file for a NUL in a measure', async () => {
    const tomlEscapeForNul = '\\' + 'u0000'
    await expect(run(await repo(`[[objective]]\nname = "O"\n[[objective.kr]]\nname = "K"\ntarget = ">= 1"\nmeasure = "echo ${tomlEscapeForNul}"\n`))).rejects.toThrow(/measure/)
  })

  it('reads a reading in scientific notation', async () => {
    expect(await text(await repo('[[objective]]\nname = "O"\n[[objective.kr]]\nname = "K"\ntarget = "> 0"\nmeasure = "echo 1e-05 today"\n'))).toContain('1/1 达标')
  })
})

async function readingsTheBoardKeepsKrValueAsOfSource(p: Project) {
  const out: string[][] = []
  for (const { message } of (await team.threads({ channel: `okr/${p.name}` })).threads) {
    for (const reply of (await team.thread(message.id)).replies) {
      for (const b of reply.blocks) if (b.schema === 'nawaban-kr-reading') out.push(['kr', 'value', 'as_of', 'source'].map((k) => (b.data as Record<string, string>)[k]!))
    }
  }
  return out.sort()
}

describe('readings kept on the board', () => {
  it('keeps each reading once, and none from a failed or untested measure', async () => {
    const p = await projectOnItsOwnBoardWithItsOwnReposJson()
    const first = await nawabanOkr(p)
    expect([first.code, first.err]).toEqual([0, ''])
    expect(first.out).toContain('读数新记 2 条')
    expect(await readingsTheBoardKeepsKrValueAsOfSource(p)).toEqual([
      ['L1 首位', '89', '2026-11-17', ''],
      ['意图准确率', '100.0', '2026-11-17', ''],
    ])
    expect((await nawabanOkr(p)).out).toContain('读数新记 0 条')
    expect(await readingsTheBoardKeepsKrValueAsOfSource(p)).toHaveLength(2)
  })

  it('keeps the as-of as the date and the source as the rest', async () => {
    const p = await projectOnItsOwnBoardWithItsOwnReposJson('[[objective]]\nname = "O"\n[[objective.kr]]\nname = "K"\ntarget = ">= 1"\nmeasure = "echo 3 2026-11-18 a/b.md"\n')
    await nawabanOkr(p)
    expect(await readingsTheBoardKeepsKrValueAsOfSource(p)).toEqual([['K', '3', '2026-11-18', 'a/b.md']])
  })

  it('keeps the readings of a worktree under its main checkout', async () => {
    const p = await projectOnItsOwnBoardWithItsOwnReposJson()
    const wt = join(p.root, '..', `${p.name}-wt-${Date.now()}`)
    git(p.root, 'worktree', 'add', '-q', wt)
    expect((await capture(() => okr([], team, p.dir, { cwd: wt }))).code).toBe(0)
    expect(await readingsTheBoardKeepsKrValueAsOfSource(p)).toHaveLength(2)
  })

  it('prints and keeps nothing for a repository the board has no project for', async () => {
    const p = await projectOnItsOwnBoardWithItsOwnReposJson()
    await writeFile(join(p.dir, 'repos.json'), '{}')
    const { code, out, err } = await nawabanOkr(p)
    expect(code).toBe(0)
    expect(out).toContain('1/3 达标')
    expect(err).toContain('读数没记')
    expect(await readingsTheBoardKeepsKrValueAsOfSource(p)).toEqual([])
  })

  it('reads json okr off the board and never runs a measure', async () => {
    const p = await projectOnItsOwnBoardWithItsOwnReposJson()
    await define(p.root, [['意图准确率', '>= 95', 'measure = "cat k.txt"'], ['边界难例', '>= 80']])
    await writeFile(join(p.root, 'k.txt'), '90 2026-11-10')
    await nawabanOkr(p)
    await writeFile(join(p.root, 'k.txt'), '97.5 2026-11-18')
    await nawabanOkr(p)
    await define(p.root, [['意图准确率', '>= 95', 'measure = "touch ran; echo 1 2026-11-19"'], ['边界难例', '>= 80']])
    const { code, data } = await jokr(p)
    expect(existsSync(join(p.root, 'ran'))).toBe(false)
    expect(code).toBe(0)
    expect(data.repo).toBe(p.root)
    expect(data.def_commit).toBe(git(p.root, 'rev-parse', '--short', 'HEAD'))
    const [k, untested] = data.objectives[0].krs
    expect([k.status, k.value, k.as_of, k.trend]).toEqual(['met', 97.5, '2026-11-18', null])
    expect(k.history).toEqual([
      { value: 90, as_of: '2026-11-10' },
      { value: 97.5, as_of: '2026-11-18' },
    ])
    expect([k.target, k.target_op, k.target_value]).toEqual(['>= 95', '>=', 95])
    expect(untested.status).toBe('untested')
    expect([data.met, data.total]).toEqual([1, 2])
  })

  it('answers json okr in a repository with no okr.toml with a JSON error', async () => {
    const p = await projectOnItsOwnBoardWithItsOwnReposJson()
    const bare = realpathSync(await mkdtemp(join(tmpdir(), 'nawaban-okr-bare-')))
    git(bare, 'init', '-q')
    const { code, data } = await jokr(p, '--repo', bare)
    expect(code).toBe(1)
    expect(data.error).toContain('okr.toml')
  })
})

const objectives = (krs: [string, string, Partial<Kr>?][]): Objective[] => [{ name: 'O', kr: krs.map(([name, target, more]) => ({ name, target, ...more })) }]

const reading = (kr: string, value: number, at: string, as_of = at.slice(0, 10)): KeptReading => ({ kr, value: String(value), as_of, source: '', measured_at: at, def_hash: '' })

const judged = (objs: Objective[], rows: KeptReading[], now = Date.parse('2026-11-30T00:00:00Z')) => judge(objs, rows, '/repo', 'abc1234', now)

type KrOut = ReturnType<typeof judge>['objectives'][number]['krs'][number]

const krOf = (data: ReturnType<typeof judge>, name: string) => data.objectives[0]!.krs.find((k) => k.name === name)!

describe("json okr's judgement on rows with their rounds given", () => {
  it.each([
    ['>= 95', [80, 85], 'closer'],
    ['>= 95', [85, 80], 'away'],
    ['>= 95', [80, 80], 'flat'],
    ['<= 5', [9, 7], 'closer'],
    ['<= 5', [7, 9], 'away'],
    ['== 0', [-3, 2], 'closer'],
    ['== 0', [2, -3], 'away'],
    ['== 0', [2, -2], 'flat'],
  ] as const)('moves against a week ago %s: %j is %s', (target, [then, now], trend) => {
    const k = krOf(judged(objectives([['K', target]]), [reading('K', then, '2026-11-20T00:00:00Z'), reading('K', now, '2026-11-29T00:00:00Z')]), 'K')
    expect([k.week_ago, k.trend]).toEqual([then, trend])
  })

  it('compares with the last reading at least a week old, and says nothing under a week', () => {
    const rows = [reading('K', 80, '2026-11-10T00:00:00Z'), reading('K', 82, '2026-11-22T00:00:00Z'), reading('K', 90, '2026-11-28T00:00:00Z'), reading('K', 85, '2026-11-29T00:00:00Z')]
    const k = krOf(judged(objectives([['K', '>= 95']]), rows), 'K')
    expect([k.week_ago, k.trend]).toEqual([82, 'closer'])
    const fresh = krOf(judged(objectives([['K', '>= 95']]), rows.slice(2)), 'K')
    expect([fresh.week_ago, fresh.trend]).toEqual([null, null])
  })

  it('starts over when okr.toml bumps the version, and never when a file the measure reads changes', async () => {
    const p = await projectOnItsOwnBoardWithItsOwnReposJson()
    const measuring = async (value: number, more = '') => {
      await writeFile(join(p.root, 'k.txt'), `${value} 2026-11-17`)
      await define(p.root, [['K', '<= 3', `measure = "cat k.txt # e3.ts"\n${more}`]])
      await nawabanOkr(p)
      return (await jokr(p)).data.objectives[0].krs[0]
    }
    await measuring(12)
    await writeFile(join(p.root, 'e3.ts'), 'changed')
    expect((await measuring(11)).series.version).toBe(1)
    await define(p.root, [['K', '<= 3', 'measure = "cat k.txt"\nversion = 2']])
    expect((await jokr(p)).data.objectives[0].krs[0]).toMatchObject({ status: 'untested', value: null, series: null })
    const bumped = await measuring(5, 'version = 2')
    expect([bumped.series.version, bumped.history]).toEqual([2, [{ value: 5, as_of: '2026-11-17' }]])
  })

  it('judges nothing on fewer people than min_n, or on a source that names none', async () => {
    const few = (source: string, min_n?: number) => krOf(judged(objectives([['K', '>= 30', { min_n }]]), [{ ...reading('K', 43, '2026-11-29T00:00:00Z'), source }]), 'K').status
    expect([few('v_retention，3/7 人', 30), few('v_retention，30/70 人', 30), few('x n=29', 30), few('x n=30', 30), few('x', 30), few('v_retention，3/7 人')]).toEqual(['undecided', 'met', 'undecided', 'met', 'undecided', 'met'])
    expect([sampleOf('3/7 人'), sampleOf('a n=12 b'), sampleOf('')]).toEqual([7, 12, null])
    const p = await projectOnItsOwnBoardWithItsOwnReposJson()
    await define(p.root, [['K', '>= 30', 'measure = "echo 43 2026-11-29 v，3/7 人"\nmin_n = 30']])
    const { out } = await nawabanOkr(p)
    expect(out).toContain('O O · 0/1 达标')
    expect(out).toContain('人数不够（7 人，要 30）')
  })

  it('keeps the readings hashed before versions as version 1, and takes the old --accept and --resume', async () => {
    const hashed = { ...reading('K', 96, '2026-11-29T00:00:00Z'), def_hash: '5383ad5b5354835d' }
    const status = (version?: number) => krOf(judged(objectives([['K', '>= 95', { version }]]), [hashed]), 'K').status
    expect([status(), status(1), status(2)]).toEqual(['met', 'met', 'untested'])
    const p = await projectOnItsOwnBoardWithItsOwnReposJson()
    for (const old of ['--accept', '--resume']) expect(await nawabanOkr(p, old, '听得懂需求')).toMatchObject({ code: 0, err: expect.stringContaining('没记') })
  })

  it('prints what moved since a week ago', () => {
    const data = judged(objectives([['K', '>= 95', { unit: '%' }], ['J', '>= 1']]), [reading('K', 80, '2026-11-20T00:00:00Z'), reading('K', 90, '2026-11-29T00:00:00Z'), reading('J', 1, '2026-11-20T00:00:00Z')])
    expect(weekText(data)).toBe('比一周前：\n  K  80% → 90% · 离目标更近')
  })


  it('flags wait: a KR waiting on the decision-maker, with no measure', () => {
    const data = judged(objectives([['要批', '>= 1', { wait: '批读生产数据' }], ['有量', '>= 1', { wait: 'x', measure: 'echo 1 2026-11-18' }]]), [])
    expect(data.attention).toEqual([{ kind: 'wait', objective: 'O', kr: '要批', text: '批读生产数据' }])
    expect(krOf(data, '要批').wait).toBe('批读生产数据')
  })

  it('answers json okr with a JSON error for a wait that is not a string', async () => {
    const p = await projectOnItsOwnBoardWithItsOwnReposJson('[[objective]]\nname = "O"\n[[objective.kr]]\nname = "K"\ntarget = ">= 1"\nwait = 3\n')
    const { code, data } = await jokr(p)
    expect(code).toBe(1)
    expect(data.error).toContain('wait')
  })

  it('judges a kept value in json okr as okr judged it', async () => {
    const p = await projectOnItsOwnBoardWithItsOwnReposJson()
    await define(p.root, [['等于', '== 1', 'measure = "echo 1.0000000000000001 2026-11-18"'], ['大数', '>= 9007199254740993', 'measure = "echo 9007199254740992 2026-11-18"']])
    expect((await nawabanOkr(p)).out).toContain('0/2 达标')
    expect((await jokr(p)).data.objectives[0].krs.map((k: KrOut) => k.status)).toEqual(['missed', 'missed'])
  })
})

describe('a reading is judged within the series of the measure it was read under', () => {
  const krOf = async (p: Project, name: string) => (await jokr(p)).data.objectives[0].krs.find((k: { name: string }) => k.name === name)

  it('keeps a value that comes back on the same as-of and shows the latest', async () => {
    const p = await projectOnItsOwnBoardWithItsOwnReposJson('[[objective]]\nname = "O"\n[[objective.kr]]\nname = "K"\ntarget = "<= 3"\nmeasure = "cat k.txt"\n')
    for (const v of ['2.1', '3.4', '2.1']) {
      await writeFile(join(p.root, 'k.txt'), `${v} 2026-11-17 e3`)
      await nawabanOkr(p)
    }
    expect((await readingsTheBoardKeepsKrValueAsOfSource(p)).map((r) => r[1])).toEqual(['2.1', '2.1', '3.4'])
    const k = await krOf(p, 'K')
    expect([k.value, k.status]).toEqual([2.1, 'met'])
  })

  it('reads 量不了 while the measure fails, and reads again once it does', async () => {
    const p = await projectOnItsOwnBoardWithItsOwnReposJson('[[objective]]\nname = "O"\n[[objective.kr]]\nname = "K"\ntarget = "== 0"\nmeasure = "cat k.txt"\n')
    await writeFile(join(p.root, 'k.txt'), '0 2026-11-17 ci')
    await nawabanOkr(p)
    await rm(join(p.root, 'k.txt'))
    expect((await nawabanOkr(p)).out).toContain('K  量不了 / 目标 == 0 · 测量失败：退出码 1')
    const failed = await krOf(p, 'K')
    expect([failed.status, failed.value]).toEqual(['unmeasurable', 0])
    expect(failed.failure).toMatch(/^退出码 1/)
    await writeFile(join(p.root, 'k.txt'), '0 2026-11-17 ci')
    await nawabanOkr(p)
    const k = await krOf(p, 'K')
    expect([k.status, k.failure, k.trend, k.history]).toEqual(['met', null, null, [{ value: 0, as_of: '2026-11-17' }]])
  })
})

const INPUTS_HASH = '053c677dcdb3c251'

it('shows the round it ran, and refuses outside a git repository', async () => {
  const p = await projectOnItsOwnBoardWithItsOwnReposJson('[[objective]]\nname = "O"\n[[objective.kr]]\nname = "K"\ntarget = ">= 1"\nmeasure = "echo \'2 2026-11-17\'"\n')
  const ran = await nawabanOkr(p)
  expect({ ...ran, out: stable(ran.out) }).toMatchInlineSnapshot(`
    {
      "code": 0,
      "err": "",
      "out": "OKR · 定义 docs/agents/okr.toml @ <提交> <日期>
    O O · 1/1 达标
      K  2.0 / 目标 >= 1 · 偏差 +1.0 · 绿 · 截至 11-17
    读数新记 1 条
    比一周前：没有 KR 变化，或还没满一周的读数
    ",
    }
  `)
  const asJson = await nawabanOkr(p, '--json')
  expect([asJson.code, JSON.parse(asJson.out).kept]).toEqual([0, 0])
  const notARepository = await mkdtemp(join(tmpdir(), 'nawaban-okr-outside-'))
  expect(await capture(() => okr([], team, p.dir, { cwd: notARepository }))).toMatchInlineSnapshot(`
    {
      "code": 1,
      "err": "✗ okr 要在 git 仓库里跑
    ",
      "out": "",
    }
  `)
})
