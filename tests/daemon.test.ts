import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const BIN = join(import.meta.dir, '../dist/nawaban')
let dir: string
let repo: string
let env: Record<string, string | undefined>

function runCli(args: string[], stdin?: string, extraEnv: Record<string, string> = {}) {
  const proc = Bun.spawnSync([BIN, ...args], {
    cwd: repo,
    env: { ...env, ...extraEnv },
    stdin: stdin !== undefined ? new TextEncoder().encode(stdin) : undefined,
    stdout: 'pipe',
    stderr: 'pipe',
  })
  return {
    code: proc.exitCode,
    stdout: proc.stdout.toString(),
    stderr: proc.stderr.toString(),
  }
}

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'nawaban-daemon-e2e-'))
  repo = join(dir, 'proj')
  mkdirSync(repo, { recursive: true })
  Bun.spawnSync(['git', 'init', '-q', '-b', 'main', repo])
  writeFileSync(join(dir, 'repos.json'), JSON.stringify({ proj: repo }))
  env = { ...process.env, NAWABAN_BOARD_DIR: dir, HC_TERMINAL_ID: '' }
  delete env.BOARD_URL
  delete env.BOARD_TOKEN
})

afterAll(() => {
  try {
    runCli(['daemon', 'stop'])
  } catch {}
  rmSync(dir, { recursive: true, force: true })
})

describe('Go forwarder + Bun daemon e2e', () => {
  test('auto-spawns daemon, persists claims across processes, and serves json/status/hooks', async () => {
    const create = runCli(['board', 'tasks', 'create', 'proj', '端到端测试票', '--label', 'key=E2E-1', '--json'])
    expect(create.code).toBe(0)
    const created = JSON.parse(create.stdout) as { task?: { id: string }; id?: string }
    const taskId = created.task?.id ?? created.id!
    expect(taskId).toBeTruthy()

    const status = runCli(['status', '--project', 'proj'])
    expect(status.code).toBe(0)
    expect(status.stdout).toContain('E2E-1')

    const jsonBoard = runCli(['json', 'board', '--project', 'proj'])
    expect(jsonBoard.code).toBe(0)
    expect(JSON.parse(jsonBoard.stdout).columns).toBeArray()

    const jsonDb = runCli(['json', 'db'])
    expect(jsonDb.code).toBe(0)
    expect(JSON.parse(jsonDb.stdout).db).toBe(join(dir, 'local.db'))

    const actorEnv = { BOARD_PROFILE: 'cc-e2e00001' }
    const claim = runCli(['board', 'tasks', 'claim', taskId], undefined, actorEnv)
    expect(claim.code).toBe(0)
    expect(existsSync(join(dir, 'claims.json'))).toBe(true)
    expect(readFileSync(join(dir, 'claims.json'), 'utf8')).toContain(taskId)

    const post1 = runCli(['hook', 'claude', 'PostToolUse'], '{}', actorEnv)
    expect(post1.code).toBe(0)
    const post2 = runCli(['hook', 'claude', 'PostToolUse'], '{}', actorEnv)
    expect(post2.code).toBe(0)

    const preDeny = runCli(
      ['hook', 'claude', 'PreToolUse'],
      JSON.stringify({ cwd: repo, tool_name: 'Bash', tool_input: { command: 'vb tasks fail 1 boom' } }),
    )
    expect(preDeny.code).toBe(2)

    const preAllow = runCli(
      ['hook', 'agy', 'PreToolUse'],
      JSON.stringify({ conversationId: 'c1', cwd: repo, toolCall: { name: 'run_command', args: { CommandLine: 'git status' } } }),
    )
    expect(preAllow.code).toBe(0)
    expect(JSON.parse(preAllow.stdout).decision).toBe('allow')

    const complete = runCli(['board', 'tasks', 'complete', taskId], undefined, actorEnv)
    expect(complete.code).toBe(0)

    const oscOk = runCli(['osc', 'working', '--msg', 'e2e'])
    expect(oscOk.code).toBe(0)
    expect(oscOk.stdout).toBe('')
    const oscBad = runCli(['osc', 'bogus'])
    expect(oscBad.code).toBe(2)

    const { sendDaemonRpc } = await import('../board/src/daemon.ts')
    const { socketPathFor } = await import('../board/src/daemon-store.ts')
    const sock = socketPathFor(dir)
    const rpcWorking = await sendDaemonRpc(sock, {
      args: ['hook', 'claude', 'UserPromptSubmit'],
      cwd: repo,
      stdin: JSON.stringify({ session_id: 's-osc', cwd: repo, prompt: 'hi' }),
    })
    expect(rpcWorking.tty).toContain('\x1b]7501;state=working:')
    const rpcDone = await sendDaemonRpc(sock, {
      args: ['hook', 'claude', 'Stop'],
      cwd: repo,
      stdin: JSON.stringify({ session_id: 's-osc', cwd: repo }),
    })
    expect(rpcDone.tty).toContain('\x1b]7501;state=done:')

    const daemonStatus = runCli(['daemon', 'status'])
    expect(daemonStatus.code).toBe(0)
    expect(daemonStatus.stdout).toContain('running')

    const stop = runCli(['daemon', 'stop'])
    expect(stop.code).toBe(0)
    expect(stop.stdout).toContain('stopped')
  })
})
