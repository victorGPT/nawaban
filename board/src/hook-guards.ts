import { block } from '@vercel/board'
import { checkValue, findBlocks } from '@vercel/board/schemas'
import { homedir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { normalizePath, type ProjectConfig } from './daemon-store.ts'
import { closeGate } from './guard.ts'
import { gapsOfADecisionCard, SCHEMAS } from './schemas.ts'

const PLUGIN_ROOT = normalizePath(process.env.NAWABAN_PLUGIN_DIR || join(dirname(fileURLToPath(import.meta.url)), '../..'))
const PLUGIN_SKILLS_DIR = normalizePath(join(PLUGIN_ROOT, 'skills'))

const WRITE_TOOLS = new Set([
  'Edit',
  'Write',
  'MultiEdit',
  'NotebookEdit',
  'apply_patch',
  'write_file',
  'edit_file',
  'write_to_file',
  'replace_file_content',
  'multi_replace_file_content',
])

const READ_TOOLS = new Set(['Read', 'Grep', 'Glob', 'read_file', 'view_file', 'grep_search', 'find_by_name', 'list_dir'])
const SHELL_TOOLS = new Set(['Bash', 'run_command'])

const INSTRUCTION_FILES = new Set(['AGENTS.md', 'CLAUDE.md'])
const ALLOWED_PROGRAMS = new Set(['nawaban', 'nwr', 'vb', 'hc', 'nmem', 'cd', 'echo', 'printf', 'true', 'sleep'])
const ALLOWED_REX = new Set(['ls', 'whoami', 'capture', 'hosts', 'window', 'block', 'session', 'client'])
const ALLOWED_REX_WRITE_SUBS = new Set(['close', 'kill', 'new', 'rename', 'call'])
const STDIN_FILTERS = new Set(['cat', 'head', 'tail', 'wc', 'sort', 'uniq', 'grep', 'jq'])
const FORBIDDEN_FILTER_FLAGS = new Set(['-f', '--file', '--from-file'])
const ALLOWED_GH = new Set([
  'issue view',
  'issue list',
  'issue comment',
  'pr view',
  'pr list',
  'pr checks',
  'pr merge',
  'auth token',
])
const ALLOWED_GIT = new Set(['status', 'log', 'fetch', 'pull', 'worktree'])
const ALLOWED_SCRIPTS = /(?:^|\/)(?:scripts\/(?:merge\.sh|accept\.ts|release\.ts)|herdr\/install-mod\.sh|board\/src\/cli\.ts)$/

const ROLE_LABEL_RE = /(?:^|[;&|(\n])\s*(?:\w+=\S*\s+)*(?:\S*\/)?hc\s+[^;&|\n]*\blabel\b[^;&|\n]*\brole\b/m
const GH_ISSUE_COMMENT_RE = /(?:^|[;&|(\n])\s*(?:\w+=\S*\s+)*(?:\S*\/)?gh\s+(?:(?:-R|--repo)\s+\S+\s+|--repo=\S+\s+)*issue\s+comment\b/m
const STATE_PREFIX_RE = /(?:^|[\s'"(=])(?:#{1,6}\s*)?\**(?:认领|进展|待决|已决|决定|需要你定)\**\s*(?:[（(][^）)\n]*[）)])?\**\s*[：:]/m
const GH_AS_WORD_RE = /(?:^|[^\w.-])gh\s/
const HC_RETIRE_HINT_RE = /\bhc\b[\s\S]*\b(?:kill|rm)\b/
const WORDS_BEFORE_COMMAND = new Set(['then', 'do', 'else', 'elif', 'if', 'while', 'until', '!', 'time', 'exec', 'command', '{'])

const ROLE_LABEL_REFUSAL = '编排者标签只能由决策者手敲 /nawaban:orchestrator 设置，或用 ! hc label <窗口> role= 摘掉。'
const COMMENT_REFUSAL = `认领、进展、待决、已决、决定由 nawaban 写，板推到 GitHub 时带机读标记。改用：
  nawaban claim <项目>-<N>
  nawaban event <项目>-<N> note|decision|link|ask|resolve "…"
（<项目>-<N> 是 issue #N 在板上的票号；note=进展 ask=待决 resolve=已决 decision=决定 link=PR）`

const REQUEST_SCHEMA_ID = 'nawaban-ask-request@1'
const REQUEST_SCHEMA_NAME = 'nawaban-ask-request'
const REQUEST_SAMPLE = block(REQUEST_SCHEMA_ID, {
  ticket: '<票>',
  decision: '<要决策者定的事>',
  kr: '<O / KR>',
  context: '<影响这次决策的事实>',
  options: [
    { choice: '<方案 A>', tradeoff: '<代价>', door: 'two-way' },
    { choice: '<方案 B>', tradeoff: '<代价>', door: 'one-way' },
  ],
  recommendation: '<建议选哪个、为什么>',
})

export interface NormalizedTool {
  name: string
  filePath: string
  command: string
}

export interface AskCard {
  ticket: string
  decision: string
  kr: string
  context: string
  options: Array<{ choice: string; tradeoff: string; door: 'one-way' | 'two-way' }>
  recommendation: string
}

function freeDirs(boardDir: string): string[] {
  return [boardDir, join(homedir(), '.claude'), join(homedir(), '.agents'), PLUGIN_SKILLS_DIR].map(normalizePath)
}

function isAllowedDocPath(path: string, cwd: string, boardDir: string): boolean {
  const abs = normalizePath(resolve(cwd, path.replace(/^~(?=\/|$)/, homedir())))
  if (INSTRUCTION_FILES.has(basename(abs))) return true
  if (abs.includes('/docs/agents/') || abs.endsWith('/docs/agents')) return true
  return freeDirs(boardDir).some((d) => abs === d || abs.startsWith(d + '/'))
}

function isInsideRepo(path: string, cwd: string, proj: ProjectConfig): boolean {
  if (!path) return false
  const abs = normalizePath(resolve(cwd, path.replace(/^~(?=\/|$)/, homedir())))
  const repo = normalizePath(proj.path)
  return abs === repo || abs.startsWith(repo + '/')
}

function stripQuotedText(cmd: string): string {
  return cmd.replace(/'[^']*'|"(?:\\.|[^"\\])*"/g, "''")
}

function unquotedHeredocDelimiter(line: string): string | null {
  let quote: "'" | '"' | null = null
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!
    if (quote === "'") {
      if (ch === "'") quote = null
      continue
    }
    if (ch === '\\' && i + 1 < line.length) {
      i++
      continue
    }
    if (ch === '"') {
      quote = quote === '"' ? null : '"'
      continue
    }
    if (ch === "'" && !quote) {
      quote = "'"
      continue
    }
    if (!quote && ch === '<' && line[i + 1] === '<') {
      const m = /^<<-?\s*['"]?([A-Za-z0-9_]+)['"]?/.exec(line.slice(i))
      if (m?.[1]) return m[1]
    }
  }
  return null
}

function stripHeredocs(cmd: string): string {
  const lines = cmd.split('\n')
  const out: string[] = []
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!
    out.push(line)
    const delim = unquotedHeredocDelimiter(line)
    if (delim) {
      while (i + 1 < lines.length) {
        i++
        if (lines[i]!.trim() === delim) break
      }
    }
  }
  return out.join('\n')
}

function hasUnsafeShellConstruct(cmd: string): string | null {
  let quote: "'" | '"' | null = null
  for (let i = 0; i < cmd.length; i++) {
    const ch = cmd[i]!
    if (quote === "'") {
      if (ch === "'") quote = null
      continue
    }
    if (ch === '\\' && i + 1 < cmd.length) {
      i++
      continue
    }
    if (ch === '"') {
      quote = quote === '"' ? null : '"'
      continue
    }
    if (ch === "'" && !quote) {
      quote = "'"
      continue
    }
    if (ch === '`' || (ch === '$' && cmd[i + 1] === '(')) {
      return '命令替换 $(...) / `...`'
    }
    if (!quote) {
      if (ch === '(' || ch === ')') return '子 shell (...)'
      if (ch === '&' && cmd[i + 1] !== '&' && cmd[i - 1] !== '&' && cmd[i - 1] !== '>') {
        return '后台分隔符 &'
      }
      if (ch === '<' && cmd[i + 1] !== '<' && cmd[i - 1] !== '<') return '输入重定向 <'
      if (ch === '>') {
        const slice = cmd.slice(Math.max(0, i - 1), i + 12)
        if (!/^2>(?:\/dev\/null|&1)(?:\s|$|;|\||&)/.test(slice)) {
          return '输出重定向 >'
        }
      }
    }
  }
  return null
}

function splitShellSegments(cmd: string): string[] {
  const segments: string[] = []
  let cur = ''
  let quote: "'" | '"' | null = null
  for (let i = 0; i < cmd.length; i++) {
    const ch = cmd[i]!
    if (quote) {
      cur += ch
      if (ch === '\\' && quote === '"' && i + 1 < cmd.length) cur += cmd[++i]
      else if (ch === quote) quote = null
      continue
    }
    if (ch === "'" || ch === '"') {
      quote = ch
      cur += ch
    } else if (ch === ';' || ch === '\n' || ch === '|') {
      if (cmd[i + 1] === '|') i++
      if (cur.trim()) segments.push(cur.trim())
      cur = ''
    } else if (ch === '&' && cmd[i + 1] === '&') {
      i++
      if (cur.trim()) segments.push(cur.trim())
      cur = ''
    } else {
      cur += ch
    }
  }
  if (cur.trim()) segments.push(cur.trim())
  return segments
}

function stripEnvPrefix(tokens: string[]): string[] {
  let i = 0
  while (i < tokens.length && (/^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[i]!) || WORDS_BEFORE_COMMAND.has(tokens[i]!))) i++
  return tokens.slice(i)
}

function isTrustedScript(scriptPath: string, cwd: string, proj: ProjectConfig): boolean {
  if (!ALLOWED_SCRIPTS.test(scriptPath)) return false
  const abs = normalizePath(resolve(cwd, scriptPath.replace(/^~(?=\/|$)/, homedir())))
  const repo = normalizePath(proj.path)
  return abs.startsWith(repo + '/') || abs.startsWith(PLUGIN_ROOT + '/')
}

function isSegmentAllowed(segment: string, cwd: string, proj: ProjectConfig): boolean {
  const cleaned = segment.replace(/<<-?\s*['"]?[A-Za-z0-9_]+['"]?/g, '').replace(/\b2>(?:\/dev\/null|&1)/g, '')
  const rawTokens = cleaned.match(/(?:'[^']*'|"[^"]*"|\S)+/g) ?? []
  const tokens = stripEnvPrefix(rawTokens).map((t) => t.replace(/^['"]|['"]$/g, ''))
  const prog = tokens[0]
  if (!prog) return true
  const base = basename(prog)

  if (ALLOWED_PROGRAMS.has(base)) return true

  if (base === 'rex') {
    let idx = 1
    while (idx < tokens.length && tokens[idx]!.startsWith('-')) {
      idx += ['-S', '-s', '-b', '-C'].includes(tokens[idx]!) ? 2 : 1
    }
    const sub = tokens[idx] ?? ''
    const sub2 = tokens[idx + 1] ?? ''
    if (!ALLOWED_REX.has(sub)) return false
    if (ALLOWED_REX_WRITE_SUBS.has(sub2)) return false
    return true
  }

  if (STDIN_FILTERS.has(base)) {
    for (const t of tokens.slice(1)) {
      if (FORBIDDEN_FILTER_FLAGS.has(t) || t.startsWith('-f') || t.startsWith('--file=')) return false
    }
    const nonFlags = tokens.slice(1).filter((t) => !t.startsWith('-'))
    return nonFlags.length <= (base === 'grep' || base === 'jq' ? 1 : 0)
  }

  if (base === 'gh') {
    const args = tokens.slice(1)
    let idx = 0
    while (idx < args.length && (args[idx] === '-R' || args[idx] === '--repo' || args[idx]!.startsWith('--repo='))) {
      idx += args[idx]!.startsWith('--repo=') ? 1 : 2
    }
    const pair = `${args[idx] ?? ''} ${args[idx + 1] ?? ''}`.trim()
    return ALLOWED_GH.has(pair)
  }

  if (base === 'git') {
    let idx = 1
    while (idx < tokens.length && tokens[idx]!.startsWith('-')) {
      if (tokens[idx] === '-c' || tokens[idx]!.startsWith('-c')) return false
      idx += ['-C', '--git-dir', '--work-tree'].includes(tokens[idx]!) ? 2 : 1
    }
    const sub = tokens[idx] ?? ''
    if (!ALLOWED_GIT.has(sub)) return false
    if (sub === 'pull') return tokens.includes('--ff-only')
    if (sub === 'worktree') return ['list', 'remove', 'prune'].includes(tokens[idx + 1] ?? '')
    return true
  }

  if ((base === 'node' || base === 'bun' || base === 'sh') && tokens[1] && isTrustedScript(tokens[1], cwd, proj)) {
    return true
  }
  if (isTrustedScript(prog, cwd, proj)) return true
  return false
}

export function checkGlobalToolGuards(tool: NormalizedTool): string | null {
  if (!SHELL_TOOLS.has(tool.name) || !tool.command) return null
  if (ROLE_LABEL_RE.test(stripQuotedText(tool.command))) {
    return ROLE_LABEL_REFUSAL
  }
  if (GH_ISSUE_COMMENT_RE.test(tool.command) && STATE_PREFIX_RE.test(tool.command)) {
    return COMMENT_REFUSAL
  }
  if (tool.command.includes('tasks')) {
    const closeRefusal = closeGate(tool.command)
    if (closeRefusal) return closeRefusal
  }
  return null
}

export function hasGhCommandWord(command: string): boolean {
  return GH_AS_WORD_RE.test(command)
}

export function extractRetiringTerminals(command: string): string[] {
  if (!HC_RETIRE_HINT_RE.test(command)) return []
  const named: string[] = []
  for (const seg of splitShellSegments(command.replace(/\\\n/g, ' '))) {
    const rawTokens = seg.match(/(?:'[^']*'|"[^"]*"|\S)+/g) ?? []
    const tokens = stripEnvPrefix(rawTokens).map((t) => t.replace(/^['"]|['"]$/g, ''))
    if (tokens[0] && basename(tokens[0]) === 'hc' && (tokens[1] === 'kill' || tokens[1] === 'rm')) {
      for (const w of tokens.slice(2)) {
        if (!w.startsWith('-') && !/[$`*]/.test(w)) named.push(w)
      }
    }
  }
  return named
}

export function checkOrchestratorToolGuard(
  proj: ProjectConfig,
  cwd: string,
  boardDir: string,
  tool: NormalizedTool,
): string | null {
  if (WRITE_TOOLS.has(tool.name) && tool.filePath) {
    if (!isInsideRepo(tool.filePath, cwd, proj) || isAllowedDocPath(tool.filePath, cwd, boardDir)) return null
    return `编排者不写代码：这一步会改仓库文件（${tool.filePath}）。交给 worker（nawaban dispatch）或 subagent。`
  }

  if (READ_TOOLS.has(tool.name)) {
    const target = tool.filePath || cwd
    if (!isInsideRepo(target, cwd, proj) || isAllowedDocPath(target, cwd, boardDir)) return null
    return `编排者只做编排：这一步查的是代码或数据（${target}），派 worker 查（nawaban dispatch）或派 subagent。编排者能用 nawaban、vb、hc、gh issue/pr 的 view 和 list、git log/status，能读 docs/agents/、AGENTS.md、CLAUDE.md。`
  }

  if (SHELL_TOOLS.has(tool.name) && tool.command) {
    const stripped = stripHeredocs(tool.command)
    const unsafe = hasUnsafeShellConstruct(stripped)
    if (unsafe) {
      return `编排者只做编排：禁止使用 ${unsafe}，查改代码请派 worker 或 subagent。`
    }
    for (const seg of splitShellSegments(stripped)) {
      if (!isSegmentAllowed(seg, cwd, proj)) {
        return `编排者只做编排：禁止直接跑「${seg.slice(0, 60)}」。允许 nawaban/vb/hc/nmem、gh view/list/merge、git status/log/worktree，查改代码请派 worker 或 subagent。`
      }
    }
  }

  return null
}

export function extractAndValidateAskCards(
  lastAssistantMessage: string,
): { ok: true; cards: AskCard[] } | { ok: false; reason: string } {
  if (!lastAssistantMessage.trim()) return { ok: true, cards: [] }
  const blocks = findBlocks(lastAssistantMessage).filter((bl) => (bl.name ?? bl.id.split('@')[0]) === REQUEST_SCHEMA_NAME)
  if (!blocks.length) return { ok: true, cards: [] }

  const cards: AskCard[] = []
  for (const found of blocks) {
    if (found.id !== REQUEST_SCHEMA_ID) {
      return { ok: false, reason: `回复里的 ${REQUEST_SCHEMA_ID} 块不合 schema：${found.problem ?? `${found.id} 不是 ${REQUEST_SCHEMA_ID}`}\n照这个样子写（字段名不变，只换尖括号里的内容）：\n${REQUEST_SAMPLE}` }
    }
    if (!found.data || typeof found.data !== 'object') {
      return { ok: false, reason: `回复里的 ${REQUEST_SCHEMA_ID} 块不合 schema：${found.problem ?? '块里不是 JSON 对象'}\n照这个样子写（字段名不变，只换尖括号里的内容）：\n${REQUEST_SAMPLE}` }
    }
    const schemaErr = checkValue(SCHEMAS[REQUEST_SCHEMA_ID].schema, found.data)
    if (schemaErr) {
      return { ok: false, reason: `回复里的 ${REQUEST_SCHEMA_ID} 块不合 schema：${schemaErr}\n照这个样子写（字段名不变，只换尖括号里的内容）：\n${REQUEST_SAMPLE}` }
    }
    const req = found.data as unknown as AskCard
    const gaps = gapsOfADecisionCard(req)
    if (gaps.length) {
      return { ok: false, reason: `${REQUEST_SCHEMA_ID} 块未就绪，缺 ${gaps.join('、')}；- / none / 无 / 待定 这类占位算缺` }
    }
    cards.push(req)
  }
  return { ok: true, cards }
}
