import { execFile } from 'node:child_process'
import { mkdir, mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AddressInfo } from 'node:net'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { board } from '@vercel/board'
import { local } from '@vercel/board/backend-local'
import { listen, verifier } from '../src/server.ts'
import { registerSchemas } from '../src/schemas.ts'
import { stable } from './stable.ts'

const CLI = new URL('../src/cli.ts', import.meta.url).pathname
const SECRET = 'test-secret'
const A_SESSION = 'aaaa1111-0000-0000-0000-000000000000'
const B_SESSION = 'bbbb2222-0000-0000-0000-000000000000'
const EVERY_STEP_STARTS_A_NODE = { timeout: 60_000 }
let team: ReturnType<typeof board>
let server: Awaited<ReturnType<typeof listen>>
let env: Record<string, string> = {}
let outside = ''

beforeAll(async () => {
  server = await listen((request) => team.fetch(request), 0)
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/board`
  team = board({ backend: local({ memory: true }), authenticate: verifier(SECRET, 'victor'), url })
  await registerSchemas(team)
  const tmp = await mkdtemp(join(tmpdir(), 'nawaban-output-'))
  outside = join(tmp, 'outside')
  await mkdir(join(tmp, 'board'))
  await mkdir(outside)
  env = {
    PATH: process.env.PATH!,
    HOME: tmp,
    BOARD_URL: url,
    BOARD_TOKEN: SECRET,
    NAWABAN_BOARD_DIR: join(tmp, 'board'),
    XDG_CONFIG_HOME: join(tmp, 'config'),
    CLAUDE_CODE_SESSION_ID: A_SESSION,
    HC_TERMINAL_ID: '',
  }
})
afterAll(() => server.close())

function nawaban(argv: string[], session = A_SESSION) {
  return new Promise<{ code: number; out: string; err: string }>((resolve) => {
    execFile('node', [CLI, ...argv], { env: { ...env, CLAUDE_CODE_SESSION_ID: session }, cwd: outside }, (error, out, err) =>
      resolve({ code: error ? Number(error.code) : 0, out: stable(out), err: stable(err) }),
    )
  })
}

it('names on stderr the vb line each write runs, shows what the board answered, and refuses its own checks with what to do next', EVERY_STEP_STARTS_A_NODE, async () => {
  expect(await nawaban(['create', 'OUT-1', '--priority', 'P2', '--title', '一张票', '--project', 'p-out'])).toMatchInlineSnapshot(`
    {
      "code": 0,
      "err": "vb tasks create p-out --label key=OUT-1 --label priority=P2 --idempotency-key OUT-1 -- '一张票'
    ",
      "out": "2
    ",
    }
  `)
  expect(await nawaban(['create', 'OUT-2', '--priority', 'P2', '--title', '挂在没有的票下', '--parent', 'NOPE'])).toMatchInlineSnapshot(`
    {
      "code": 1,
      "err": "✗ 没有票 NOPE
      票号照 nawaban list 里的写
    ",
      "out": "",
    }
  `)
  await nawaban(['create', 'OUT-2', '--priority', 'P2', '--title', '别人的票', '--project', 'p-out'])
  await nawaban(['claim', 'OUT-2'], B_SESSION)

  expect(await nawaban(['claim', 'OUT-1'])).toMatchInlineSnapshot(`
    {
      "code": 0,
      "err": "vb tasks --state all --label key=OUT-1
    vb tasks claim 2 --as cc-aaaa1111 --lease 1h
    vb label 2 --unset terminal
    ",
      "out": "#2  yours for 1h  一张票
    ",
    }
  `)
  expect(await nawaban(['claim', 'OUT-2'])).toMatchInlineSnapshot(`
    {
      "code": 1,
      "err": "vb tasks --state all --label key=OUT-2
    ✗ OUT-2 在 cc-bbbb2222 via victor 手里，租约到 <时:分>
      等它交还，或让编排者改派
    ",
      "out": "",
    }
  `)

  expect(await nawaban(['event', 'OUT-1', 'note', '已完成：建票 / 下一步：关票'])).toMatchInlineSnapshot(`
    {
      "code": 0,
      "err": "vb tasks --state all --label key=OUT-1
    vb reply 2 -- '已完成：建票 / 下一步：关票'
    ",
      "out": "12
    ✓ OUT-1 记下进展
    ",
    }
  `)
  expect(await nawaban(['event', 'OUT-1', 'resolve', '定了'])).toMatchInlineSnapshot(`
    {
      "code": 1,
      "err": "vb tasks --state all --label key=OUT-1
    ✗ OUT-1 没有挂着等决策或等你的事
    ",
      "out": "",
    }
  `)

  expect(await nawaban(['close', 'OUT-2', '--done'])).toMatchInlineSnapshot(`
    {
      "code": 1,
      "err": "vb tasks --state all --label key=OUT-2
    ✗ OUT-2 在 cc-bbbb2222 via victor 手里，租约到 <时:分>
      等持票的 worker 自己关，或等它的租约过期
    ",
      "out": "",
    }
  `)
  expect(await nawaban(['close', 'OUT-1', '--done'])).toMatchInlineSnapshot(`
    {
      "code": 0,
      "err": "vb tasks --state all --label key=OUT-1
    vb tasks complete 2 --as cc-aaaa1111
    vb label 2 --unset terminal --unset progress --unset progress.at
    ",
      "out": "completed 2
    ",
    }
  `)
})

it('names on stderr the vb line each read runs, the KEY lookup first, and refuses with what to do next', EVERY_STEP_STARTS_A_NODE, async () => {
  await nawaban(['create', 'OUT-3', '--priority', 'P2', '--title', '列出来的票', '--project', 'p-list'])
  await nawaban(['create', 'OUT-4', '--priority', 'P2', '--title', '被挡的票', '--project', 'p-list', '--blocked-by', 'OUT-3'])

  expect(await nawaban(['list', '--project', 'p-list'])).toMatchInlineSnapshot(`
    {
      "code": 0,
      "err": "vb tasks p-list --state open --limit 500
    ",
      "out": "#15  ready      列出来的票                           key=OUT-3 priority=P2
    #17  waiting    被挡的票                            key=OUT-4 priority=P2  needs #15
    ",
    }
  `)
  expect(await nawaban(['list', 'p-list'])).toMatchInlineSnapshot(`
    {
      "code": 2,
      "err": "✗ 多出来的位置参数：p-list
    用法：nawaban list
    票，一行一张
      --project <项目>  只列这个项目；不带就列全部
      --parent <票>     只列这张票下的
      --frontier        只列可开工的
      --json            输出 JSON
    ",
      "out": "",
    }
  `)

  expect(await nawaban(['show', 'OUT-4'])).toMatchInlineSnapshot(`
    {
      "code": 0,
      "err": "vb tasks --state all --label key=OUT-4
    vb read 17 --limit 500
    ",
      "out": "#17  victor · <多久>  [key=OUT-4 priority=P2 board.task=waiting]
          被挡的票
          task  waiting · needs #15
    ",
    }
  `)
  expect(await nawaban(['show', 'NOPE'])).toMatchInlineSnapshot(`
    {
      "code": 1,
      "err": "✗ 没有票 NOPE
      票号照 nawaban list 里的写
    ",
      "out": "",
    }
  `)

  await nawaban(['create', 'OUT-6', '--priority', 'P2', '--title', '待办的票', '--project', 'p-status'])
  expect(await nawaban(['status', '--project', 'p-status'])).toMatchInlineSnapshot(`
    {
      "code": 0,
      "err": "vb tasks p-status --limit 500
    ",
      "out": "等你 0 件

    #19  ready      待办的票                            key=OUT-6 priority=P2
    ",
    }
  `)
  expect(await nawaban(['status', 'p-list'])).toMatchInlineSnapshot(`
    {
      "code": 2,
      "err": "✗ 多出来的位置参数：p-list
    用法：nawaban status
    现在要管的：待决、停滞、进行中、可开工
      --project <项目>  只看这个项目，末尾接上网页已答和收件箱；缺省是当前仓库的，不在仓库里看全部
      --line            只打印待决提示行，从标准输入读 Stop 钩子输入，Stop 钩子用
      --unseen <会话>   只打印这个会话没见过的网页已答和收件箱，提示词钩子用
      --json            输出 JSON
    ",
      "out": "",
    }
  `)
})

it('prints one object for --json, a refusal too', EVERY_STEP_STARTS_A_NODE, async () => {
  const made = await nawaban(['create', 'OUT-5', '--priority', 'P2', '--title', 'json', '--project', 'p-json', '--json'])
  expect([made.code, JSON.parse(made.out).task.labels.key, made.err]).toEqual([0, 'OUT-5', 'vb tasks create p-json --label key=OUT-5 --label priority=P2 --idempotency-key OUT-5 -- json\n'])
  const refused = await nawaban(['show', 'NOPE', '--json'])
  expect([refused.code, refused.out, JSON.parse(refused.err)]).toEqual([1, '', { error: '没有票 NOPE', next: '票号照 nawaban list 里的写', code: 1 }])
  for (const argv of [['status', '--project', 'p-json'], ['list', '--project', 'p-json'], ['show', 'OUT-5'], ['claim', 'OUT-5'], ['event', 'OUT-5', 'note', 'x'], ['close', 'OUT-5', '--cancelled']]) {
    const r = await nawaban([...argv, '--json'])
    expect([argv.join(' '), r.code, typeof JSON.parse(r.out)]).toEqual([argv.join(' '), 0, 'object'])
  }
})

it('takes a ticket with no KEY by its board number, with no KEY lookup', EVERY_STEP_STARTS_A_NODE, async () => {
  const { task } = await team.as(null).tasks.create('p-keyless', { text: '没有 KEY 的票' })
  const r = await nawaban(['show', task.id])
  expect([r.code, r.err, r.out]).toEqual([0, `vb read ${task.id} --limit 500\n`, expect.stringContaining('没有 KEY 的票')])
})
