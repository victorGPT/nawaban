import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { chmod, copyFile, lstat, mkdir, readdir, readlink, rename, symlink } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { stdoutOrNullOnFailure } from './dispatch.ts'

const INSTALLED_OR_CACHED_SO_MADE_AGAIN = new Set(['node_modules', '.next', 'dist', '__pycache__', '.venv', '.pytest_cache', '.mypy_cache', '.ruff_cache'])
const HUSKY_INSTALLED = join('.husky', '_')
const NAMES_SHOWN = 5
const THIS_USER_ONLY = { dir: 0o700, file: 0o600 }

const madeAgain = (path: string) => INSTALLED_OR_CACHED_SO_MADE_AGAIN.has(basename(path)) || path === HUSKY_INSTALLED || path.endsWith(`/${HUSKY_INSTALLED}`)

async function filesUnder(root: string, path: string): Promise<string[]> {
  const stat = await lstat(join(root, path))
  if ((stat.isDirectory() || stat.isSymbolicLink()) && madeAgain(path)) return []
  if (!stat.isDirectory()) return [path]
  const inside: string[] = []
  for (const name of await readdir(join(root, path))) inside.push(...(await filesUnder(root, join(path, name))))
  return inside
}

export async function ignoredFilesNotMadeAgainElseNullUnread(worktree: string): Promise<string[] | null> {
  const status = await stdoutOrNullOnFailure('git', ['-C', worktree, 'status', '--porcelain', '--ignored', '--untracked-files=normal', '-z'])
  if (status === null) return null
  try {
    const files: string[] = []
    for (const entry of status.split('\0')) if (entry.startsWith('!! ')) files.push(...(await filesUnder(worktree, entry.slice('!! '.length).replace(/\/$/, ''))))
    return files
  } catch {
    return null
  }
}

export const named = (files: string[]) => `${files.slice(0, NAMES_SHOWN).join('、')}${files.length > NAMES_SHOWN ? ' 等' : ''}`

async function contentOf(path: string): Promise<string | null> {
  const stat = await lstat(path).catch(() => null)
  if (stat?.isSymbolicLink()) return `link ${await readlink(path)}`
  if (!stat?.isFile()) return null
  const hash = createHash('sha256')
  await pipeline(createReadStream(path), hash)
  return `${stat.size} ${hash.digest('hex')}`
}

export async function notCopied(from: string, to: string, files: string[]): Promise<string[]> {
  const missing: string[] = []
  for (const file of files) {
    const original = await contentOf(join(from, file)).catch(() => null)
    const copy = await contentOf(join(to, file)).catch(() => null)
    if (original === null || original !== copy) missing.push(file)
  }
  return missing
}

async function copyOne(from: string, to: string) {
  if (await lstat(to).catch(() => null)) return
  await mkdir(dirname(to), { recursive: true, mode: THIS_USER_ONLY.dir })
  const stat = await lstat(from)
  if (stat.isSymbolicLink()) return symlink(await readlink(from), to)
  if (!stat.isFile()) return
  const part = `${to}.${process.pid}.part`
  await copyFile(from, part)
  await chmod(part, THIS_USER_ONLY.file)
  await rename(part, to)
}

export async function copyElseWhyNot(from: string, to: string, files: string[]): Promise<string | null> {
  try {
    await mkdir(to, { recursive: true, mode: THIS_USER_ONLY.dir })
    for (const dir of [dirname(to), to]) await chmod(dir, THIS_USER_ONLY.dir)
    for (const file of files) await copyOne(join(from, file), join(to, file))
  } catch (error) {
    return `拷到 ${to} 没成：${(error as Error).message}`
  }
  const missing = await notCopied(from, to, files)
  return missing.length ? `${to} 里有 ${missing.length} 个和原文件对不上：${named(missing)}` : null
}
