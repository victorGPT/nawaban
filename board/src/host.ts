import { execFile } from 'node:child_process'
import { realpath } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { promisify } from 'node:util'

const exec = promisify(execFile)
const DEFAULT_PORT = 4100
export const PROBE_TIMEOUT_MS = 10_000

export const boardDirAsConfiguredWhenAsked = () => process.env.NAWABAN_BOARD_DIR ?? join(homedir(), '.nawaban', 'board')
export const DIR = boardDirAsConfiguredWhenAsked()
export const PORT = Number(process.env.NAWABAN_BOARD_PORT ?? DEFAULT_PORT)
export const urlFor = (port: number) => `http://127.0.0.1:${port}/api/board`

export async function stdoutOrNullOnFailure(cmd: string, args: string[]): Promise<string | null> {
  try {
    return (await exec(cmd, args, { timeout: PROBE_TIMEOUT_MS })).stdout
  } catch {
    return null
  }
}

export async function mainCheckoutRealPathOf(dir: string): Promise<string | null> {
  const common = await stdoutOrNullOnFailure('git', ['-C', dir, 'rev-parse', '--git-common-dir'])
  return common === null ? null : dirname(await realpath(resolve(dir, common.trim())))
}
