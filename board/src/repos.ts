import { execFile } from 'node:child_process'
import { readFile, realpath } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { promisify } from 'node:util'
import type { MessageView } from '@vercel/board'
import { githubIssueOfTask } from './github-tasks.ts'

type PullRequest = { number: number; title: string; body: string; headRefName: string }

export const OKR_FILE = 'docs/agents/okr.toml'
const run = promisify(execFile)

const missing = (error: unknown) => (error as NodeJS.ErrnoException).code === 'ENOENT'

export async function reposReadOnEveryUseSoEditsNeedNoRestart(dir: string): Promise<Record<string, string>> {
  try {
    const map = JSON.parse(await readFile(join(dir, 'repos.json'), 'utf8'))
    return Object.fromEntries(Object.entries(map).filter(([, path]) => typeof path === 'string').map(([k, path]) => [k, resolve((path as string).replace(/^~(?=\/|$)/, homedir()))]))
  } catch (error) {
    if (missing(error)) return {}
    throw new Error(`${join(dir, 'repos.json')} isn't a JSON object of project to repository path: ${(error as Error).message}`)
  }
}

export async function projectOf(dir: string, top: string) {
  const real = (path: string) => realpath(path).catch(() => path)
  const here = await real(top)
  let project
  for (const [name, path] of Object.entries(await reposReadOnEveryUseSoEditsNeedNoRestart(dir))) if ((await real(path)) === here) project = name
  return project
}

export const words = (s: string) => s.match(/'[^']*'|"(?:\\.|[^"\\])*"|\S+/g)?.map((w) => w.replace(/^(['"])(.*)\1$/s, '$2')) ?? []

async function mainCheckoutOfSessionCwd(cwd: string): Promise<string | null> {
  const common = (await run('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'], { cwd }).catch(() => null))?.stdout.trim()
  return common ? resolve(common, '..') : null
}

export async function projectOfThisRepository(boardDir: string, cwd = process.cwd()): Promise<string | undefined> {
  const top = await mainCheckoutOfSessionCwd(cwd)
  return top ? projectOf(boardDir, top) : undefined
}

const namesKeyAsWholeWord = (text: string, key: string) => new RegExp(`(?<![\\w-])${key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\w-])`, 'i').test(text)

const WHAT_A_CLOSES_OR_REFS_LINE_POINTS_AT = /\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?|refs?)\b[:：]?[ \t]+([\w#-]+(?:[ \t]*(?:[,，、]|\band\b)[ \t]*[\w#-]+)*)/gi

const ticketsThePullRequestIsFor = (pr: PullRequest) =>
  [pr.title, pr.headRefName, ...[...(pr.body ?? '').matchAll(WHAT_A_CLOSES_OR_REFS_LINE_POINTS_AT)].map((m) => m[1]!)].join(' ')

export function tasksThePullRequestNames(pr: PullRequest, tasks: MessageView[]) {
  const text = ticketsThePullRequestIsFor(pr)
  return tasks.filter((t) => {
    const key = t.labels.key
    const issue = githubIssueOfTask(t)
    return !!key && (namesKeyAsWholeWord(text, key) || (issue !== null && namesKeyAsWholeWord(text, `#${issue}`)))
  })
}
