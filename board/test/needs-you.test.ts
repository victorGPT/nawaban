import { expect, it } from 'vitest'
import { block, board } from '@vercel/board'
import { local } from '@vercel/board/backend-local'
import { registerSchemas } from '../src/schemas.ts'
import { boardData } from '../src/views.ts'
import { blockedReasonOf, needsYouText } from '../src/needs-you.ts'

const MINUTE = 60_000
const NOW = 1_800_000_000_000
const secondsAgo = (minutes: number) => Math.floor((NOW - minutes * MINUTE) / 1000)
const row = (id: string, more: object = {}) => ({ id, title: id, session: null, terminal: null, live: null, active_at: secondsAgo(1), waiting: null, pending: null, progress: null, ...more })
const held = (id: string, terminal: string, more: object = {}) => row(id, { session: 'cc-aaaa1111', terminal, ...more })

it('groups what waits on a person by why, one line per ticket, and leaves out tickets that need nobody', () => {
  const rows = [
    row('ASK-1', { waiting: '要不要上生产', pending: { brief: '要不要上生产' } }),
    row('WAIT-1', { waiting: '把放行文件放到 ~/.nawaban/approve' }),
    held('DIALOG-1', 't1', { active_at: secondsAgo(30) }),
    held('SILENT-1', 't2', { active_at: secondsAgo(25), live: { milestone: 'edited', at: secondsAgo(21) } }),
    held('GONE-1', 't3'),
    held('BUSY-1', 't4', { active_at: secondsAgo(25), live: { milestone: 'edited', at: secondsAgo(3) } }),
    row('SAID-1', { progress: { body: '受阻（动手），详情在票上', at: secondsAgo(40) } }),
    row('SAID-2', { progress: { body: '受阻（其他），等上游修 bug', at: secondsAgo(40) } }),
    row('SAID-3', { progress: { body: '受阻（确认），登录弹窗', at: secondsAgo(40) } }),
    held('PROMPT-1', 't9', { active_at: secondsAgo(16) }),
    held('PROMPT-2', 't10', { active_at: secondsAgo(25) }),
    row('QUEUED-ASK-1', { unclaimed_dispatch: { terminal: 't1', at: secondsAgo(3) }, waiting: '要不要部署生产', pending: { brief: '要不要部署生产' } }),
    row('QUEUED-1', { unclaimed_dispatch: { terminal: 't1', at: secondsAgo(3) } }),
    row('TRUST-1', { unclaimed_dispatch: { terminal: 't5', at: secondsAgo(3) } }),
    row('IDLE-1', { progress: { body: '已完成：一半', at: secondsAgo(40) } }),
  ]
  const windows: Record<string, object | null> = {
    t1: { status: { state: 'blocked', msg: 'Allow Bash?' }, status_ms: NOW - 4 * MINUTE },
    t2: { status: { state: 'working' }, status_ms: NOW - 40 * MINUTE },
    t3: null,
    t4: { status: { state: 'working' }, status_ms: NOW - 40 * MINUTE },
    t5: { status: { state: 'blocked', msg: 'Trust this folder?' }, status_ms: NOW - 2 * MINUTE },
    t9: { status: { state: 'done' }, status_ms: NOW - 16 * MINUTE },
    t10: { status: { state: 'idle' }, status_ms: NOW - 1 * MINUTE },
  }
  expect(needsYouText(rows, (t) => windows[t] as never, NOW)).toBe(
    [
      '等你 11 件',
      '等你决定',
      '  ASK-1  要不要上生产',
      '  QUEUED-ASK-1  要不要部署生产',
      '等你点确认',
      '  DIALOG-1  t1 Allow Bash? 4 分钟',
      '  SAID-3  受阻（确认），登录弹窗',
      '  TRUST-1  t5 Trust this folder? 2 分钟',
      '等你动手',
      '  WAIT-1  把放行文件放到 ~/.nawaban/approve',
      '  SAID-1  受阻（动手），详情在票上',
      '停滞的 worker',
      '  SILENT-1  t2 没心跳 21 分钟',
      '  GONE-1  t3 终端已死',
      '  PROMPT-1  t9 卡住 16 分钟',
      '其他受阻',
      '  SAID-2  受阻（其他），等上游修 bug',
    ].join('\n'),
  )
})

it('drops a blocked report once the ticket is claimed or dispatched after it, by the order the board took them in, and keeps one said after', async () => {
  const team = board({ backend: local({ memory: true }) })
  await registerSchemas(team)
  const reportedThen = async (key: string, after: (id: string) => Promise<unknown>) => {
    const { task } = await team.as(null).tasks.create('p', { id: key, text: key, labels: { key } })
    const first = await team.as('cc-aaaa1111').tasks.claim(task.id, { lease: 3600 })
    await team.as('cc-aaaa1111').reply(task.id, '受阻（动手），详情在票上')
    await first.release()
    await after(task.id)
  }
  await reportedThen('RECLAIMED-1', async (id) => (await team.as('cc-bbbb2222').tasks.claim(id, { lease: 3600 })).release())
  await reportedThen('REDISPATCHED-1', (id) => team.reply(id, block('nawaban-dispatch@2', { worker: 'w', terminal: 't7', accept: 'a' })))
  await reportedThen('SAID-AFTER-1', async (id) => {
    await team.reply(id, block('nawaban-dispatch@2', { worker: 'w', terminal: 't8', accept: 'a' }))
    await team.as('cc-cccc3333').reply(id, '受阻（决定），要不要上生产')
  })
  const { task: root } = await team.as(null).tasks.create('elsewhere', { id: 'ROOT-1', text: 'ROOT-1', labels: { key: 'ROOT-1' } })
  const crossThreadTimesAreMilliseconds = () => new Promise((resolve) => setTimeout(resolve, 5))
  const { task: reopened } = await team.as(null).tasks.create('p', { id: 'REOPENED-1', text: 'REOPENED-1', labels: { key: 'REOPENED-1', 'issue-root': root.id } })
  await team.as('cc-aaaa1111').reply(root.id, '受阻（动手），上传文件')
  await crossThreadTimesAreMilliseconds()
  await team.as('cc-dddd4444').tasks.claim(reopened.id, { lease: 3600 })
  const { task: root2 } = await team.as(null).tasks.create('elsewhere', { id: 'ROOT-2', text: 'ROOT-2', labels: { key: 'ROOT-2' } })
  const { task: reopened2 } = await team.as(null).tasks.create('p', { id: 'REOPENED-2', text: 'REOPENED-2', labels: { key: 'REOPENED-2', 'issue-root': root2.id } })
  await team.as('cc-eeee5555').tasks.claim(reopened2.id, { lease: 3600 })
  await crossThreadTimesAreMilliseconds()
  await team.as('cc-eeee5555').reply(root2.id, '受阻（动手），请上传文件')
  const rows = ((await boardData(team, 'p')).columns as { key: string; tasks: never[] }[]).flatMap((c) => c.tasks)
  expect(needsYouText(rows, () => undefined, Date.now())).toBe(['等你 2 件', '等你决定', '  SAID-AFTER-1  受阻（决定），要不要上生产', '等你动手', '  REOPENED-2  受阻（动手），请上传文件'].join('\n'))
})

it('says nothing waits when nothing does, and skips what hc could not read', () => {
  expect(needsYouText([held('UNREAD-1', 't9', { active_at: secondsAgo(60) }), row('OPEN-1')], () => undefined, NOW)).toBe('等你 0 件')
})

it('reads the reason a blocked report names, and calls one that names none 其他', () => {
  expect(['受阻（决定），详情在票上', '受阻(动手)：放文件', '受阻（确认）', '受阻，详情在票上', '受阻（<决定|确认|动手|其他>），详情在票上', '完成 PR #5'].map(blockedReasonOf)).toEqual(['决定', '动手', '确认', '其他', '其他', null])
})
