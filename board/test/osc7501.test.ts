import { expect, it } from 'vitest'
import { formatOsc7501 } from '../src/osc7501.ts'

it('formats minimal and full OSC 7501 sequences with base64 text fields', () => {
  expect(formatOsc7501({ state: 'idle' })).toBe('\x1b]7501;state=idle\x1b\\')
  expect(formatOsc7501({ state: 'working', app: 'nawaban', progress: 42, id: 'task/a-1' })).toBe(
    '\x1b]7501;state=working:id=task/a-1:progress=42:app=nawaban\x1b\\',
  )
  const blocked = formatOsc7501({
    state: 'blocked',
    kind: 'permission',
    app: 'nawaban',
    title: '待决\n卡',
    msg: 'NAWABAN-1 等你',
  })
  expect(blocked).toBe(
    `\x1b]7501;state=blocked:kind=permission:app=nawaban:title=${Buffer.from('待决 卡', 'utf8').toString('base64')}:msg=${Buffer.from('NAWABAN-1 等你', 'utf8').toString('base64')}\x1b\\`,
  )
})

it('clamps progress, ignores kind unless blocked, and drops invalid id/app segments', () => {
  expect(formatOsc7501({ state: 'done', kind: 'permission', progress: 50 })).toBe('\x1b]7501;state=done\x1b\\')
  expect(formatOsc7501({ state: 'working', progress: 150, id: 'bad id', app: 'bad app!' })).toBe(
    '\x1b]7501;state=working:progress=100\x1b\\',
  )
  expect(formatOsc7501({ state: 'working', progress: Number.NaN })).toBe('\x1b]7501;state=working\x1b\\')
})
