import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { boxOn, onlyASuggestionInTheBox } from '../src/input-box.ts'

const paintOf = (name: string) => readFileSync(join(import.meta.dirname, 'fixtures/input-box', name + '.paint'), 'utf8')
const SUGGESTION = paintOf('suggestion')
const TYPED = paintOf('typed')

it('reads the dim text Claude Code paints in an empty box as a suggestion', () => {
  expect(onlyASuggestionInTheBox(SUGGESTION, '看 README')).toBe(true)
})

it('reads the same words painted without dim as typed', () => {
  expect(onlyASuggestionInTheBox(TYPED, '等我想一下再说')).toBe(false)
})

it.each([
  ['a suggestion that came after something typed', SUGGESTION.replace('\x1b[2m看 README', '看\x1b[2m README'), '看 README'],
  ['a second line typed under a dim one', SUGGESTION.replace('\x1b[2m看 README\x1b[0m', '\x1b[2m看 README\x1b[0m\r\n  另一行'), '看 README\n另一行'],
  ['dim turned off before the words', SUGGESTION.replace('\x1b[2m看', '\x1b[2m\x1b[22m看'), '看 README'],
  ['a color whose arguments hold a 2', SUGGESTION.replace('\x1b[2m看', '\x1b[38;5;2m看'), '看 README'],
  ['a true color whose arguments hold a 2', SUGGESTION.replace('\x1b[2m看', '\x1b[38;2;2;2;2m看'), '看 README'],
  ['a paint that shows other words than the screen did', SUGGESTION, '看 README 吧'],
  ['no paint at all', '', '看 README'],
  ['a paint with no box in it', 'compacting', '看 README'],
])('does not take %s for a suggestion', (_what, paint, onTheScreen) => {
  expect(onlyASuggestionInTheBox(paint, onTheScreen)).toBe(false)
})

it.each(['给 dispatch.ts:433 的派单文本另开一张票', '先 nawaban backup，再删 #12178，然后重启 serve'])('reads %s as a suggestion when dim and as typed when not', (words) => {
  expect(onlyASuggestionInTheBox(SUGGESTION.replace('\x1b[2m看 README', '\x1b[2m' + words), words)).toBe(true)
  expect(onlyASuggestionInTheBox(TYPED.replace('等我想一下再说', words), words)).toBe(false)
})

it('sees the words in a Claude Code box and none in an empty one', () => {
  expect(boxOn('────\n❯ 看 README\n────\n  opus')).toEqual({ seen: true, text: '看 README' })
  expect(boxOn('────\n❯ \n────\n  opus')).toEqual({ seen: true, text: '' })
  expect(boxOn('compacting')).toEqual({ seen: false })
})
