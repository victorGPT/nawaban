import { spawn } from 'node:child_process'
import { stdoutOrNullOnFailure } from './dispatch.ts'

const PROMPT_LINE = /^[\s│]*[❯›](?:\s(.*))?$/
const RULE_LINE = /^\s*[─━╌]{3,}/
const PLACEHOLDERS_AN_AGENT_DRAWS_IN_AN_EMPTY_BOX = ['Ask Codex to do anything']
const PAINTED_WHEN_QUIET_FOR_MS = 700
const PAINT_AT_MOST_MS = 8_000
const ESCAPE_SEQUENCE = /^(?:\x1b\[([0-?]*)[ -/]*([@-~])|\x1b[\]P^_X][^\x07\x1b]*(?:\x07|\x1b\\)?|\x1b[ -/]*[0-~])/
const SGR = 'm'
const DIM = 2
const NEITHER_BOLD_NOR_DIM = 22
const COLOR_WITH_ARGUMENTS = [38, 48, 58]
const ARGUMENTS_AFTER_COLOR_KIND = new Map([[5, 1], [2, 3]])

export type Box = { seen: false } | { seen: true; text: string }

function upToAFooterSetOffByABlankLine(below: string[]): string[] {
  const lastText = below.findLastIndex((l) => l.trim())
  const footerStarts = below.slice(0, lastText + 1).findLastIndex((l) => !l.trim()) + 1
  return footerStarts > 0 ? below.slice(0, footerStarts) : below.slice(0, lastText + 1)
}

function lastBoxIn(lines: string[]): { at: number; ends: number } | null {
  const at = lines.findLastIndex((l) => PROMPT_LINE.test(l))
  if (at < 0) return null
  const below = lines.slice(at + 1)
  const rule = below.findIndex((l) => RULE_LINE.test(l))
  return { at, ends: at + 1 + (rule < 0 ? upToAFooterSetOffByABlankLine(below).length : rule) }
}

const textIn = (lines: string[], { at, ends }: { at: number; ends: number }) =>
  [lines[at]!.replace(/^[\s│]*[❯›]/, ''), ...lines.slice(at + 1, ends)].map((l) => l.replaceAll('│', '').trim()).join('\n').trim()

export function boxOn(screen: string): Box {
  const lines = screen.split('\n')
  const box = lastBoxIn(lines)
  if (!box) return { seen: false }
  const text = textIn(lines, box)
  return { seen: true, text: PLACEHOLDERS_AN_AGENT_DRAWS_IN_AN_EMPTY_BOX.includes(text) ? '' : text }
}

function dimAfter(parameters: string, dim: boolean): boolean {
  const codes = parameters.split(';').map((p) => Number(p.split(':')[0]))
  for (let i = 0; i < codes.length; i++) {
    const code = codes[i]!
    if (COLOR_WITH_ARGUMENTS.includes(code) && !parameters.includes(':')) i += 1 + (ARGUMENTS_AFTER_COLOR_KIND.get(codes[i + 1]!) ?? 0)
    else if (code === DIM) dim = true
    else if (code === 0 || code === NEITHER_BOLD_NOR_DIM) dim = false
  }
  return dim
}

type Painted = { plain: string[]; withoutDim: string[] }

function linesPainted(paint: string): Painted {
  let plain = ''
  let withoutDim = ''
  let dim = false
  for (let i = 0; i < paint.length; ) {
    const escape = paint[i] === '\x1b' ? ESCAPE_SEQUENCE.exec(paint.slice(i)) : null
    if (escape) {
      if (escape[2] === SGR) dim = dimAfter(escape[1]!, dim)
      i += escape[0].length
      continue
    }
    const c = paint[i++]!
    if (c < ' ' && c !== '\n') continue
    plain += c
    withoutDim += dim && c !== '\n' ? ' ' : c
  }
  return { plain: plain.split('\n'), withoutDim: withoutDim.split('\n') }
}

export function onlyASuggestionInTheBox(paint: string, textOnTheScreen: string): boolean {
  const { plain, withoutDim } = linesPainted(paint)
  const box = lastBoxIn(plain)
  return !!box && textIn(plain, box) === textOnTheScreen && textIn(withoutDim, box) === ''
}

function firstPaintOf(address: string): Promise<string> {
  return new Promise((painted) => {
    const observer = spawn('hc', ['attach', '--observe', address], { stdio: ['ignore', 'pipe', 'ignore'] })
    const chunks: Buffer[] = []
    let quiet: NodeJS.Timeout | undefined
    const done = () => {
      clearTimeout(quiet)
      clearTimeout(limit)
      observer.kill()
      painted(Buffer.concat(chunks).toString('utf8'))
    }
    const limit = setTimeout(done, PAINT_AT_MOST_MS)
    observer.stdout.on('data', (chunk: Buffer) => {
      chunks.push(chunk)
      clearTimeout(quiet)
      quiet = setTimeout(done, PAINTED_WHEN_QUIET_FOR_MS)
    })
    observer.on('close', done)
    observer.on('error', done)
  })
}

export async function typedInTheBoxOf(address: string): Promise<Box> {
  const screen = await stdoutOrNullOnFailure('hc', ['read', address])
  const box = boxOn(screen ?? '')
  if (!box.seen || !box.text) return box
  return onlyASuggestionInTheBox(await firstPaintOf(address), box.text) ? { seen: true, text: '' } : box
}
