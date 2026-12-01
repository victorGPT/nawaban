import { text } from 'node:stream/consumers'
import { whyThisGhWriteMustNotRun } from './github-account.ts'

type BashCall = { cwd?: string; tool_input?: { command?: string } }

const LET_IT_RUN = 0
const HOOK_REFUSES_TOOL_CALL = 2
const BOARD_CLI_CLOSING_TASK_IN_COMMAND_POSITION =
  /(?:^|[;&|(\n])\s*(?:\w+=\S*\s+)*(?:(?:npx|bunx|pnpm|yarn|exec|dlx|node|vercel)(?:\s+-\S+)*\s+)*(?:\S*\/)?(?:vb|board|nawaban|cli\.ts|@vercel\/board(?:@\S*)?)\s+(?:[^;&|\n)]*\s)?tasks\s+(?:complete|fail|cancel)(?=[\s;&|)]|$)/

const quotedStringsBlankedSoAMentionIsNeverACommand = (cmd: string) => cmd.replace(/'[^']*'|"(?:\\.|[^"\\])*"/g, (q) => "'" + 'x'.repeat(q.length - 2) + "'")

export function closeGate(cmd: string): string | null {
  return BOARD_CLI_CLOSING_TASK_IN_COMMAND_POSITION.test(quotedStringsBlankedSoAMentionIsNeverACommand(cmd))
    ? 'agent 不直接调 tasks complete|fail|cancel:关单用 nawaban close <key> --done|--cancelled'
    : null
}

export async function ghAccountGuard(dir: string): Promise<number> {
  const call = JSON.parse(await text(process.stdin)) as BashCall
  const why = await whyThisGhWriteMustNotRun(call.tool_input?.command ?? '', call.cwd || process.cwd(), dir).catch((error: Error) => `核不了这次 gh 写操作该用哪个账号：${error.message}`)
  if (!why) return LET_IT_RUN
  process.stderr.write(why + '\n')
  return HOOK_REFUSES_TOOL_CALL
}

export async function guard(): Promise<number> {
  const call = JSON.parse(await text(process.stdin)) as BashCall
  const why = closeGate(call.tool_input?.command ?? '')
  if (!why) return LET_IT_RUN
  process.stderr.write(why + '\n')
  return HOOK_REFUSES_TOOL_CALL
}
