import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, readFile, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { expect, it } from 'vitest'

const SCRIPT = new URL('../scripts/usage-week.mjs', import.meta.url).pathname
const IN = Date.parse('2026-12-03T00:00:00Z')
const BEFORE = Date.parse('2026-11-20T00:00:00Z')
const fenced = (schema: string, data: object) => '```json#' + schema + '\n' + JSON.stringify(data) + '\n```'

it('counts where the decision-maker answered, the inbox, every guard and every native verb in the window, reading only', async () => {
  const home = await mkdtemp(join(tmpdir(), 'nawaban-usage-'))
  const dir = join(home, 'board')
  await mkdir(dir)
  const db = new DatabaseSync(join(dir, 'local.db'))
  db.exec('create table board_messages (id integer primary key, re integer, channel text, deleted integer, created_at integer, data text)')
  const put = db.prepare('insert into board_messages values (?, ?, ?, 0, ?, ?)')
  const message = (id: number, re: number | null, channel: string, at: number, text: string, labels: object = {}) =>
    put.run(id, re, channel, at, JSON.stringify({ text, labels, createdAt: new Date(at).toISOString() }))
  message(1, null, 'shop', BEFORE, 'web', { key: 'SHOP-1' })
  message(2, null, 'shop', BEFORE, 'panel', { key: 'SHOP-2' })
  message(3, null, 'shop', BEFORE, 'talk', { key: 'SHOP-3' })
  message(4, 1, 'shop', IN, fenced('nawaban-web-answer@1', { words: 'A' }))
  message(5, 1, 'shop', IN + 1, fenced('nawaban-resolve@1', { words: 'A' }))
  message(6, 2, 'shop', IN + 2, fenced('nawaban-resolve@1', { words: 'B' }))
  message(7, 3, 'shop', IN + 3, fenced('nawaban-resolve@1', { words: 'C' }))
  message(8, 3, 'shop', BEFORE, fenced('nawaban-resolve@1', { words: 'old' }))
  message(12, null, 'shop', BEFORE, 'native, no key')
  message(13, 12, 'shop', IN + 2, fenced('nawaban-resolve@1', { words: 'D' }))
  message(14, 1, 'shop', IN + 9, fenced('nawaban-resolve@1', { words: 'next round, in talk' }))
  message(15, null, 'shop', BEFORE, 'answered on the panel before the window', { key: 'SHOP-5' })
  message(16, 15, 'shop', IN + 3, fenced('nawaban-resolve@1', { words: 'E' }))
  message(17, null, 'shop', BEFORE, 'the old round ended without a resolve', { key: 'SHOP-6' })
  message(18, 17, 'shop', BEFORE + 1, fenced('nawaban-ask@1', { decision: 'old' }))
  message(19, 17, 'shop', BEFORE + 2, fenced('nawaban-web-answer@1', { words: 'old' }))
  message(20, 17, 'shop', BEFORE + 3, 'triage: ready-for-agent')
  message(21, 17, 'shop', BEFORE + 4, fenced('nawaban-ask@1', { decision: 'new' }))
  message(22, 17, 'shop', IN + 4, fenced('nawaban-resolve@1', { words: 'new, in talk' }))
  message(23, null, 'shop', BEFORE, 'answered and resolved in the same millisecond', { key: 'SHOP-7' })
  message(24, 23, 'shop', IN + 6, fenced('nawaban-web-answer@1', { words: 'F' }))
  message(25, 23, 'shop', IN + 6, fenced('nawaban-resolve@1', { words: 'F' }))
  message(9, 3, 'shop', IN, 'prose naming json#nawaban-resolve@1 is no answer')
  message(10, null, 'inbox/shop', IN, 'x\n\n' + fenced('nawaban-inbox@1', { words: 'x' }), { inbox: 'done', task: 'SHOP-4' })
  message(11, null, 'inbox/shop', IN, 'y\n\n' + fenced('nawaban-inbox@1', { words: 'y' }), { inbox: 'open' })
  db.close()
  const at = (ms: number) => new Date(ms).toISOString()
  await writeFile(
    join(dir, 'counts.jsonl'),
    [
      { at: at(BEFORE), hook: 'retire-guard', blocked: true, repo: 'shop' },
      { at: at(IN), hook: 'retire-guard', blocked: false, repo: 'shop' },
      { at: at(IN), hook: 'retire-guard', blocked: true, repo: 'shop' },
      { at: at(IN), hook: 'gh-account-guard', blocked: false, repo: 'roubao' },
      { at: at(IN), native: 'merge', exit: 3 },
      { at: at(IN), native: 'merge', exit: 0 },
      { at: at(IN), native: 'dispatch', exit: 'crash' },
    ].map((c) => JSON.stringify(c)).join('\n') + '\nnot json\n',
  )
  const session = join(home, '.claude', 'projects', 'shop')
  await mkdir(session, { recursive: true })
  const typed = (ms: number, content: string, more: object = {}) => JSON.stringify({ type: 'user', timestamp: at(ms), message: { role: 'user', content }, ...more })
  await writeFile(
    join(session, 's.jsonl'),
    [
      typed(IN, '[决策者经面板] SHOP-2 选 A'),
      typed(IN, '[决策者经面板] SHOP-2 选 A'),
      typed(IN, '[决策者经面板] #12 答复：D'),
      typed(IN, '[决策者经面板] SHOP-9 答复：我 选 A'),
      typed(IN, '[决策者经面板] 收件箱：明天 选 个名字。请转成任务或命令，回我结果'),
      typed(IN, '[决策者经面板] 待决未就绪（不满足就绪标准），请按待决策项格式重写：SHOP-3'),
      typed(IN, '[决策者经面板] SHOP-3 选 A', { isSidechain: true }),
      typed(BEFORE, '[决策者经面板] SHOP-3 选 A'),
      typed(IN - 5000, '[决策者经面板] SHOP-5 选 E'),
      JSON.stringify({ type: 'user', timestamp: at(IN), message: { content: [{ type: 'tool_result', content: '[决策者经面板] SHOP-3 选 A' }] } }),
    ].join('\n'),
  )
  await utimes(join(session, 's.jsonl'), IN / 1000, IN / 1000)
  const archived = join(home, '.codex', 'archived_sessions')
  await mkdir(archived, { recursive: true })
  await writeFile(join(archived, 'rollout.jsonl'), JSON.stringify({ type: 'event_msg', timestamp: at(IN), payload: { type: 'user_message', message: '[决策者经面板] SHOP-8 已定，请核实后记已决（决策记录）' } }))
  await utimes(join(archived, 'rollout.jsonl'), IN / 1000, IN / 1000)
  const out = await new Promise<string>((resolve, reject) =>
    execFile('node', [SCRIPT, '--since', at(IN - 1000), '--until', at(IN + 86400e3)], { env: { ...process.env, HOME: home, NAWABAN_BOARD_DIR: dir } }, (error, stdout) =>
      error ? reject(error) : resolve(stdout),
    ),
  )
  const counted = JSON.parse(out)
  expect(counted.answers).toEqual({ web: 2, panel: 4, inspector: 0, conversation: 3 })
  expect(counted.resolves).toBe(8)
  expect(counted.panel).toEqual({ pick: 1, reply: 2, decided: 1, incomplete: 1, capture: 1 })
  expect(counted.inbox).toEqual({ written: 2, toTask: 1, stillOpen: 1 })
  expect(counted.counted).toEqual({ since: at(BEFORE), lines: 6 })
  expect(counted.hooks).toEqual({ 'retire-guard': { fired: 2, blocked: 1, repos: { shop: 2 } }, 'gh-account-guard': { fired: 1, blocked: 0, repos: { roubao: 1 } } })
  expect(counted.native).toEqual({ merge: { runs: 2, exits: { waiting: 1, done: 1 } }, dispatch: { runs: 1, exits: { crash: 1 } } })
})

it('a native verb leaves one count line with its exit code, and the code it exits with is unchanged', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'nawaban-usage-native-'))
  const cli = new URL('../src/cli.ts', import.meta.url).pathname
  const code = await new Promise<number>((resolve) =>
    execFile('node', [cli, 'dispatch', '--native'], { env: { ...process.env, NAWABAN_BOARD_DIR: dir } }, (error) => resolve(error ? Number(error.code) : 0)),
  )
  expect(code).toBe(2)
  const [line] = (await readFile(join(dir, 'counts.jsonl'), 'utf8')).trim().split('\n').map((l) => JSON.parse(l))
  expect(line).toMatchObject({ native: 'dispatch', exit: 2 })
})
