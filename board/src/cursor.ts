import type { Board, MessageView } from '@vercel/board'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { atomicWrite, taskKey, taskTitle } from './daemon-store.ts'

const CURSORS_FILE = 'read-cursors.json'
const PAGE_LIMIT = 500

type CursorMap = Record<string, Record<string, string>>

function loadCursors(dir: string): CursorMap {
  try {
    const raw = JSON.parse(readFileSync(join(dir, CURSORS_FILE), 'utf8'))
    return raw && typeof raw === 'object' ? (raw as CursorMap) : {}
  } catch {
    return {}
  }
}

export function readCursor(dir: string, actor: string, taskId: string): string | null {
  return loadCursors(dir)[actor]?.[taskId] ?? null
}

export function writeCursor(dir: string, actor: string, taskId: string, cursorId: string): void {
  const all = loadCursors(dir)
  all[actor] = { ...(all[actor] ?? {}), [taskId]: cursorId }
  atomicWrite(join(dir, CURSORS_FILE), JSON.stringify(all, null, 2) + '\n')
}

export interface DeltaReadResult {
  task: MessageView
  replies: MessageView[]
  since: string | null
  cursor: string
  incremental: boolean
  text: string
}

function formatReply(r: MessageView): string {
  const who = r.author?.handle ?? 'unknown'
  const at = r.createdAt ? ` · ${r.createdAt}` : ''
  return `#${r.id} ${who}${at}\n${r.text}`
}

export async function readTaskDelta(
  b: Board,
  dir: string,
  actor: string,
  task: MessageView,
  opts: { delta?: boolean; since?: string } = {},
): Promise<DeltaReadResult> {
  const explicit = opts.since?.replace(/^#/, '') || null
  const since = explicit ?? (opts.delta ? readCursor(dir, actor, task.id) : null)
  const replies: MessageView[] = []
  let after = since ?? task.id
  for (;;) {
    const page = await b.thread(task.id, { after, limit: PAGE_LIMIT })
    replies.push(...page.replies)
    if (page.replies.length < PAGE_LIMIT) break
    after = page.replies.at(-1)!.id
  }
  const latest = replies.at(-1)?.id ?? since ?? task.id
  if (opts.delta && !explicit) {
    writeCursor(dir, actor, task.id, latest)
  }
  const key = taskKey(task)
  const title = taskTitle(task)
  if (since !== null) {
    if (replies.length === 0) {
      return {
        task,
        replies,
        since,
        cursor: latest,
        incremental: true,
        text: `✓ ${key} 无新增事件（游标 #${since}）`,
      }
    }
    const header = `${key} · ${title}（自 #${since} 起新增 ${replies.length} 条，游标 → #${latest}）`
    return {
      task,
      replies,
      since,
      cursor: latest,
      incremental: true,
      text: [header, '', ...replies.map(formatReply)].join('\n'),
    }
  }
  const head = `#${task.id} ${key} · ${title} [${task.task?.state ?? 'open'}]`
  const body = task.text
  const lines = [head, body, ...(replies.length ? ['', ...replies.map(formatReply)] : [])]
  return {
    task,
    replies,
    since: null,
    cursor: latest,
    incremental: false,
    text: lines.join('\n'),
  }
}
