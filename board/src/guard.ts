import { text } from 'node:stream/consumers'
import { whyThisGhWriteMustNotRun } from './github-account.ts'

type BashCall = { cwd?: string; tool_input?: { command?: string } }

const LET_IT_RUN = 0
const HOOK_REFUSES_TOOL_CALL = 2
const BOARD_CLI_FAILING_TASK_IN_COMMAND_POSITION =
  /(?:^|[;&|(\n])\s*(?:\w+=\S*\s+)*(?:(?:npx|bunx|pnpm|yarn|exec|dlx|node|vercel)(?:\s+-\S+)*\s+)*(?:\S*\/)?(?:vb|board|nawaban|cli\.ts|@vercel\/board(?:@\S*)?)\s+(?:[^;&|\n)]*\s)?tasks\s+fail(?=[\s;&|)]|$)/

const quotedStringsBlankedSoAMentionIsNeverACommand = (cmd: string) => cmd.replace(/'[^']*'|"(?:\\.|[^"\\])*"/g, (q) => "'" + 'x'.repeat(q.length - 2) + "'")

export function closeGate(cmd: string): string | null {
  return BOARD_CLI_FAILING_TASK_IN_COMMAND_POSITION.test(quotedStringsBlankedSoAMentionIsNeverACommand(cmd))
    ? 'agent 不调 tasks fail：等它的票会一直等着。做完用 vb tasks complete，不做了用 vb tasks cancel，再照 nawaban 技能 events.md 的「作废」放行下游'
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
