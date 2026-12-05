import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ensureSchemasOnce, openLocalBoard, writeOrchHint } from '../board/src/daemon-store.ts'

const bin = join(import.meta.dir, '../dist/nawaban')
const dir = mkdtempSync(join(tmpdir(), 'nawaban-bench-'))
const repo = join(dir, 'proj')
mkdirSync(repo, { recursive: true })
Bun.spawnSync(['git', 'init', '-q', '-b', 'main', repo])
writeFileSync(join(dir, 'repos.json'), JSON.stringify({ proj: repo }))
writeOrchHint(dir, 'proj', { sessionId: 'bench-sess', terminalId: null })

const env: Record<string, string | undefined> = {
  ...process.env,
  NAWABAN_BOARD_DIR: dir,
  CLAUDE_CODE_SESSION_ID: 'bench-sess',
  HC_TERMINAL_ID: '',
  CLAUDE_PROJECT_DIR: repo,
}
delete env.BOARD_URL
delete env.BOARD_TOKEN

function runOnce(args: string[], stdin?: string): number {
  const t0 = performance.now()
  const proc = Bun.spawnSync([bin, ...args], {
    cwd: repo,
    env,
    stdin: stdin !== undefined ? new TextEncoder().encode(stdin) : undefined,
    stdout: 'pipe',
    stderr: 'pipe',
  })
  const ms = performance.now() - t0
  if (proc.exitCode !== 0) {
    throw new Error(`${args.join(' ')} failed (${proc.exitCode}): ${proc.stderr.toString()}`)
  }
  return ms
}

try {
  const handle = openLocalBoard({ dir })
  await ensureSchemasOnce(handle.board, dir)
  for (let i = 1; i <= 200; i++) {
    await handle.board.tasks.create('proj', {
      text: `任务 #${i}\n\n## Acceptance criteria\n- pass`,
      labels: { key: `BENCH-${i}`, priority: i % 5 === 0 ? 'P1' : 'P2' },
    })
  }
  await Bun.sleep(50)
  await handle.close()

  runOnce(['status', '--project', 'proj'])
  runOnce(['hook', 'claude', 'PostToolUse'], '{}')

  const cases: Array<{ name: string; args: string[]; stdin?: string }> = [
    {
      name: 'NEW hook PreToolUse (Claude)',
      args: ['hook', 'claude', 'PreToolUse'],
      stdin: JSON.stringify({ session_id: 'bench-sess', cwd: repo, tool_name: 'Bash', tool_input: { command: 'git status' } }),
    },
    {
      name: 'NEW hook PreToolUse (agy)',
      args: ['hook', 'agy', 'PreToolUse'],
      stdin: JSON.stringify({ conversationId: 'bench-sess', cwd: repo, toolCall: { name: 'run_command', args: { CommandLine: 'git status' } } }),
    },
    {
      name: 'NEW hook PostToolUse (30m)',
      args: ['hook', 'claude', 'PostToolUse'],
      stdin: '{}',
    },
    { name: 'NEW status (200 tasks, cached)', args: ['status', '--project', 'proj'] },
    { name: 'NEW json board (200, cached)', args: ['json', 'board', '--project', 'proj'] },
    { name: 'NEW board tasks (200, uncached)', args: ['board', 'tasks', 'proj', '--limit', '20'] },
  ]

  const rounds = 10
  for (const c of cases) {
    const times: number[] = []
    for (let i = 0; i < rounds; i++) times.push(runOnce(c.args, c.stdin))
    times.sort((a, b) => a - b)
    const p50 = times[Math.floor(times.length / 2)]!
    const avg = times.reduce((a, b) => a + b, 0) / times.length
    console.log(`${c.name.padEnd(34)} avg=${avg.toFixed(1)}ms  p50=${p50.toFixed(1)}ms  min=${times[0]!.toFixed(1)}ms`)
  }

  async function runConcurrent(name: string, args: string[], concurrency: number, stdin?: string) {
    const t0 = performance.now()
    const procs = Array.from({ length: concurrency }, () =>
      Bun.spawn([bin, ...args], {
        cwd: repo,
        env,
        stdin: stdin !== undefined ? new TextEncoder().encode(stdin) : undefined,
        stdout: 'pipe',
        stderr: 'pipe',
      }),
    )
    const codes = await Promise.all(procs.map((p) => p.exited))
    const wallMs = performance.now() - t0
    if (codes.some((c) => c !== 0)) {
      throw new Error(`${name} failed: exit codes ${codes.join(',')}`)
    }
    console.log(`${name.padEnd(34)} wall=${wallMs.toFixed(1)}ms  (${concurrency}x parallel, ${(wallMs / concurrency).toFixed(2)}ms/req)`)
  }

  await runConcurrent(
    '10x parallel PreToolUse (agy)',
    ['hook', 'agy', 'PreToolUse'],
    10,
    JSON.stringify({ conversationId: 'bench-sess', cwd: repo, toolCall: { name: 'run_command', args: { CommandLine: 'git status' } } }),
  )
  await runConcurrent('10x parallel status (200)', ['status', '--project', 'proj'], 10)
  await runConcurrent('10x parallel json board (200)', ['json', 'board', '--project', 'proj'], 10)
} finally {
  try {
    runOnce(['daemon', 'stop'])
  } catch {}
  rmSync(dir, { recursive: true, force: true })
}
