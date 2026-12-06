import { execFile } from 'node:child_process'
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { block } from '@vercel/board'
import { openLocalBoard, ensureSchemasOnce, type BoardHandle } from '../src/daemon-store.ts'
import { handleHook, resetHookCaches, tryFastHook } from '../src/hook-engine.ts'
import { INBOX_OPEN, inboxChannel, inboxItemText, webAnswerText } from '../src/page.ts'

const ROOT = new URL('../..', import.meta.url).pathname
const sh = promisify(execFile)
const SESSION = 'aaaa1111-0000-0000-0000-000000000000'

let tmp = ''
let repo = ''
let boardDir = ''
let handle: BoardHandle
let baseEnv: Record<string, string> = {}

beforeAll(async () => {
  resetHookCaches()
  tmp = await mkdtemp(join(tmpdir(), 'nawaban-hooks-v2-'))
  repo = join(tmp, 'proj')
  boardDir = join(tmp, 'board')
  await mkdir(join(repo, 'docs', 'agents'), { recursive: true })
  await writeFile(join(repo, 'docs', 'agents', 'orchestrator.md'), '规矩正文\n')
  await sh('git', ['init', '-q', '-b', 'main', repo])
  await mkdir(boardDir, { recursive: true })
  await writeFile(join(boardDir, 'repos.json'), JSON.stringify({ proj: repo }))
  await mkdir(join(tmp, 'bin'), { recursive: true })
  await writeFile(join(tmp, 'bin', 'hc'), `#!/bin/sh\necho '{"labels":{"role":"orchestrator"},"address":"t1"}'\n`)
  await chmod(join(tmp, 'bin', 'hc'), 0o755)
  handle = openLocalBoard({ dir: boardDir, memory: true })
  await ensureSchemasOnce(handle.board, boardDir)
  baseEnv = {
    PATH: `${join(tmp, 'bin')}:${process.env.PATH ?? ''}`,
    HOME: tmp,
    NAWABAN_BOARD_DIR: boardDir,
    CLAUDE_CODE_SESSION_ID: SESSION,
    HC_TERMINAL_ID: '',
    CLAUDE_PROJECT_DIR: repo,
  }
})

afterAll(async () => {
  await handle.close()
  await rm(tmp, { recursive: true, force: true })
})

it('converges both Claude and Antigravity hook manifests to single-command nawaban hook calls', async () => {
  const claude = JSON.parse(await readFile(join(ROOT, 'hooks/hooks.json'), 'utf8'))
  const agy = JSON.parse(await readFile(join(ROOT, 'hooks.json'), 'utf8'))
  const claudeCmds = (event: string) =>
    claude.hooks[event].flatMap((g: { hooks: { command: string }[] }) => g.hooks.map((h) => h.command))
  expect(claudeCmds('SessionStart')).toEqual(['nawaban hook claude SessionStart'])
  expect(claudeCmds('UserPromptSubmit')).toEqual(['nawaban hook claude UserPromptSubmit'])
  expect(claudeCmds('PreToolUse')).toEqual(['nawaban hook claude PreToolUse'])
  expect(claudeCmds('PostToolUse')).toEqual(['nawaban hook claude PostToolUse'])
  expect(claudeCmds('Stop')).toEqual(['nawaban hook claude Stop'])
  expect(agy.nawaban.SessionStart[0].command).toBe('nawaban hook agy SessionStart')
  expect(agy.nawaban.PreInvocation[0].command).toBe('nawaban hook agy PreInvocation')
  expect(agy.nawaban.PreToolUse[0].hooks[0].command).toBe('nawaban hook agy PreToolUse')
  expect(agy.nawaban.PostToolUse[0].hooks[0].command).toBe('nawaban hook agy PostToolUse')
  expect(agy.nawaban.Stop[0].command).toBe('nawaban hook agy Stop')
})

it('declares orchestrator, injects rules on SessionStart, and reports unseen web answers and pending lines', async () => {
  const decl = await handleHook(
    handle,
    'claude',
    'UserPromptSubmit',
    JSON.stringify({ session_id: SESSION, cwd: repo, prompt: '/nawaban:orchestrator' }),
    { cwd: repo, env: baseEnv },
  )
  expect(decl.exitCode).toBe(0)
  const declCtx = JSON.parse(decl.stdout!).hookSpecificOutput.additionalContext as string
  expect(declCtx).toContain(`已把会话 ${SESSION} 记为 proj 的编排者`)
  expect(declCtx).toContain('规矩正文')

  const { task } = await handle.board.tasks.create('proj', { text: '发不发', labels: { key: 'P1', priority: 'P1' } })
  handle.cache.invalidate()

  const start = await handleHook(
    handle,
    'claude',
    'SessionStart',
    JSON.stringify({ session_id: SESSION, cwd: repo }),
    { cwd: repo, env: baseEnv },
  )
  const startCtx = JSON.parse(start.stdout!).hookSpecificOutput.additionalContext as string
  expect(startCtx).toContain('[nawaban:proj]')
  expect(startCtx).toContain('规矩正文')

  const otherStart = await handleHook(
    handle,
    'claude',
    'SessionStart',
    JSON.stringify({ session_id: 'someone-else', cwd: repo }),
    { cwd: repo, env: baseEnv },
  )
  expect(otherStart.stdout).toBe('')

  const stop0 = await handleHook(handle, 'claude', 'Stop', JSON.stringify({ session_id: SESSION, cwd: repo }), { cwd: repo, env: baseEnv })
  expect(JSON.parse(stop0.stdout!).systemMessage).toBe('待决 0 件')

  const askReply = block('nawaban-ask-request@1', {
    ticket: 'P1',
    decision: '发不发',
    kr: 'O1 / KR1',
    context: '事实',
    options: [
      { choice: '发', tradeoff: '快', door: 'two-way' },
      { choice: '不发', tradeoff: '稳', door: 'two-way' },
    ],
    recommendation: '发',
  })
  const stopAsk = await handleHook(
    handle,
    'claude',
    'Stop',
    JSON.stringify({ session_id: SESSION, cwd: repo, last_assistant_message: askReply }),
    { cwd: repo, env: baseEnv },
  )
  expect(JSON.parse(stopAsk.stdout!).systemMessage).toContain('待决 1 件')

  await handle.board.reply(task.id, { text: webAnswerText({ option: '发', words: '发吧，周五前' }) })
  const item = await handle.board.post(inboxChannel('proj'), { text: inboxItemText('面板加夜间模式'), labels: INBOX_OPEN })
  handle.cache.invalidate()

  const prompt1 = await handleHook(
    handle,
    'claude',
    'UserPromptSubmit',
    JSON.stringify({ session_id: SESSION, cwd: repo, prompt: '继续' }),
    { cwd: repo, env: baseEnv },
  )
  const prompt1Ctx = JSON.parse(prompt1.stdout!).hookSpecificOutput.additionalContext as string
  expect(prompt1Ctx).toContain('发吧，周五前')
  expect(prompt1Ctx).toContain(item.id)

  const prompt2 = await handleHook(
    handle,
    'claude',
    'UserPromptSubmit',
    JSON.stringify({ session_id: SESSION, cwd: repo, prompt: '继续' }),
    { cwd: repo, env: baseEnv },
  )
  const prompt2Ctx = JSON.parse(prompt2.stdout!).hookSpecificOutput.additionalContext as string
  expect(prompt2Ctx).toContain('上次已给过全文，还开着')
})

it('refuses tasks fail, role-label tampering, orchestrator code edits, and retiring a terminal holding a claim', async () => {
  const failVerdict = tryFastHook(
    boardDir,
    'claude',
    'PreToolUse',
    JSON.stringify({ cwd: repo, tool_name: 'Bash', tool_input: { command: 'vb tasks fail 5 boom' } }),
    { cwd: repo, env: baseEnv },
  )
  expect(failVerdict?.exitCode).toBe(2)
  expect(failVerdict?.stderr).toContain('vb tasks cancel')

  const roleVerdict = tryFastHook(
    boardDir,
    'claude',
    'PreToolUse',
    JSON.stringify({ cwd: repo, tool_name: 'Bash', tool_input: { command: 'hc label t1 role=orchestrator' } }),
    { cwd: repo, env: baseEnv },
  )
  expect(roleVerdict?.exitCode).toBe(2)

  const editVerdict = tryFastHook(
    boardDir,
    'claude',
    'PreToolUse',
    JSON.stringify({ session_id: SESSION, cwd: repo, tool_name: 'Write', tool_input: { file_path: join(repo, 'src/app.ts') } }),
    { cwd: repo, env: baseEnv },
  )
  expect(editVerdict?.exitCode).toBe(2)
  expect(editVerdict?.stderr).toContain('编排者不直接写文件')

  const agyEdit = tryFastHook(
    boardDir,
    'agy',
    'PreToolUse',
    JSON.stringify({ conversationId: SESSION, cwd: repo, toolCall: { name: 'write_file', args: { Path: join(repo, 'src/app.ts') } } }),
    { cwd: repo, env: baseEnv },
  )
  expect(agyEdit?.exitCode).toBe(0)
  expect(JSON.parse(agyEdit!.stdout!).decision).toBe('deny')

  const { task } = await handle.board.tasks.create('proj', { text: '收之前要交还', labels: { key: 'R1', terminal: 't1' } })
  await handle.board.as('cc-aaaa1111').tasks.claim(task.id, { lease: 3600 })
  const retireVerdict = await handleHook(
    handle,
    'claude',
    'PreToolUse',
    JSON.stringify({ cwd: repo, tool_name: 'Bash', tool_input: { command: 'hc kill w-r1' } }),
    { cwd: repo, env: baseEnv },
  )
  expect(retireVerdict.exitCode).toBe(2)
  expect(retireVerdict.stderr).toContain('终端 t1 还拿着 R1')
})
