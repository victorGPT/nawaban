#!/usr/bin/env bun
import { writeFileSync } from 'node:fs'
import { defaultBoardDir, DomainError, openLocalBoard, socketPathFor } from './daemon-store.ts'
import { DAEMON_HELP, executeDaemonCommand, sendDaemonRpc, startDaemon } from './daemon.ts'
import { handleHook, tryFastHook, type Harness } from './hook-engine.ts'

async function main(): Promise<number> {
  const [cmd, ...rest] = process.argv.slice(2)
  if (!cmd || cmd === '-h' || cmd === '--help' || cmd === 'help') {
    process.stdout.write(DAEMON_HELP)
    return 0
  }

  if (cmd === 'daemon') {
    const sub = rest[0]
    const dir = defaultBoardDir()
    const sockPath = socketPathFor(dir)
    if (sub === 'status') {
      const res = await sendDaemonRpc(sockPath, { args: ['__ping'], cwd: process.cwd() }, 1_000).catch(() => null)
      if (res && res.code === 0) {
        process.stdout.write(`running (${sockPath})\n`)
        return 0
      }
      process.stdout.write(`stopped (${sockPath})\n`)
      return 1
    }
    if (sub === 'stop') {
      const res = await sendDaemonRpc(sockPath, { args: ['__shutdown'], cwd: process.cwd() }, 2_000).catch(() => null)
      process.stdout.write(res && res.code === 0 ? 'stopped\n' : 'not running\n')
      return 0
    }
    const inst = await startDaemon({ dir })
    const onSig = () => {
      void inst.stop()
    }
    process.on('SIGINT', onSig)
    process.on('SIGTERM', onSig)
    await inst.closed
    return 0
  }

  if (cmd === 'serve') {
    const { serve } = await import('./server.ts')
    await serve()
    await new Promise(() => {})
  }

  if (cmd === 'hook') {
    const [harness, event] = rest
    if ((harness !== 'claude' && harness !== 'agy') || !event) {
      throw new DomainError('用法：nawaban hook <claude|agy> <event>', 2)
    }
    const stdin = await Bun.stdin.text()
    const fast = tryFastHook(defaultBoardDir(), harness as Harness, event, stdin)
    if (fast) {
      if (fast.tty) {
        try {
          writeFileSync('/dev/tty', fast.tty)
        } catch {}
      }
      if (fast.stdout) process.stdout.write(fast.stdout + '\n')
      if (fast.stderr) process.stderr.write(fast.stderr + '\n')
      return fast.exitCode
    }
    const handle = openLocalBoard()
    try {
      const verdict = await handleHook(handle, harness as Harness, event, stdin)
      if (verdict.tty) {
        try {
          writeFileSync('/dev/tty', verdict.tty)
        } catch {}
      }
      if (verdict.stdout) process.stdout.write(verdict.stdout + '\n')
      if (verdict.stderr) process.stderr.write(verdict.stderr + '\n')
      return verdict.exitCode
    } finally {
      await handle.close()
    }
  }

  const handle = openLocalBoard()
  try {
    const res = await executeDaemonCommand(handle, [cmd, ...rest], { cwd: process.cwd() })
    if (res.tty) {
      try {
        writeFileSync('/dev/tty', res.tty)
      } catch {}
    }
    if (res.stdout) process.stdout.write(res.stdout)
    if (res.stderr) process.stderr.write(res.stderr)
    return res.code
  } finally {
    await handle.close()
  }
}

main().then(
  (code) => process.exit(code),
  (err) => {
    const code = err instanceof DomainError ? err.code : 1
    process.stderr.write((err instanceof Error ? err.message : String(err)) + '\n')
    process.exit(code)
  },
)
