import { createApp } from '@vercel/board/cli'
import { shellWord } from './hint.ts'
import { NativeRefused, upstreamAnswer, withJson } from './said.ts'

export type Step = (argv: string[]) => Promise<void>
export type Say = (argv: string[]) => void

export const vbLine = (argv: string[]) => ['vb', ...argv.map(shellWord)].join(' ')
export const said: Say = (argv) => void process.stderr.write(vbLine(argv) + '\n')
export const unsaid: Say = () => undefined

export const quietly =
  (say: Say): Step =>
  async (argv) => {
    say(argv)
    await upstreamAnswer(argv)
  }

export const shown =
  (json: boolean): Step =>
  async (argv) => {
    said(argv)
    const code = await createApp({ appName: 'vb' }).run(json ? withJson(argv) : argv)
    if (code) throw new NativeRefused(code)
  }
