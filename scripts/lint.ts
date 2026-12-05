import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'

const ROOTS = ['board/src', 'board/test', 'cmd', 'scripts', 'tests', 'herdr/mods/nawaban-board']
const EXTENSIONS = new Set(['.ts', '.go', '.js'])
const SKIP_FILES = new Set(['gpui-kit.d.ts'])

function walk(dir: string, out: string[] = []): string[] {
  if (!existsSync(dir)) return out
  for (const entry of readdirSync(dir)) {
    if (entry === 'node_modules' || entry === 'dist' || entry === '__pycache__' || SKIP_FILES.has(entry)) continue
    const full = join(dir, entry)
    const st = statSync(full)
    if (st.isDirectory()) walk(full, out)
    else if ([...EXTENSIONS].some((ext) => full.endsWith(ext))) out.push(full)
  }
  return out
}

function findComments(source: string): Array<{ line: number; sample: string }> {
  const hits: Array<{ line: number; sample: string }> = []
  let line = 1
  let state: 'code' | 'single' | 'double' | 'template' | 'regex' = 'code'
  let prevNonSpace = ''

  let i = 0
  if (source.startsWith('#!')) {
    const firstNl = source.indexOf('\n')
    if (firstNl === -1) return hits
    i = firstNl + 1
    line = 2
  }

  for (; i < source.length; i++) {
    const ch = source[i]!
    const next = source[i + 1] ?? ''

    if (ch === '\n') {
      line++
      if (state === 'single' || state === 'double' || state === 'regex') state = 'code'
      continue
    }

    if (state === 'single') {
      if (ch === '\\') i++
      else if (ch === "'") state = 'code'
      continue
    }
    if (state === 'double') {
      if (ch === '\\') i++
      else if (ch === '"') state = 'code'
      continue
    }
    if (state === 'template') {
      if (ch === '\\') i++
      else if (ch === '`') state = 'code'
      continue
    }
    if (state === 'regex') {
      if (ch === '\\') i++
      else if (ch === '/') state = 'code'
      continue
    }

    if (ch === "'") {
      state = 'single'
      continue
    }
    if (ch === '"') {
      state = 'double'
      continue
    }
    if (ch === '`') {
      state = 'template'
      continue
    }

    if (ch === '/' && next === '/') {
      const end = source.indexOf('\n', i)
      const sample = source.slice(i, end === -1 ? source.length : end).trim().slice(0, 60)
      hits.push({ line, sample })
      if (end === -1) break
      i = end - 1
      continue
    }
    if (ch === '/' && next === '*') {
      const close = source.indexOf('*/', i + 2)
      const sample = source.slice(i, close === -1 ? i + 60 : Math.min(close + 2, i + 60)).replace(/\n/g, ' ')
      hits.push({ line, sample })
      if (close === -1) break
      line += (source.slice(i, close + 2).match(/\n/g) ?? []).length
      i = close + 1
      continue
    }
    if (ch === '/' && '(=,:[!&|?{};\n'.includes(prevNonSpace)) {
      state = 'regex'
      continue
    }
    if (!/\s/.test(ch)) prevNonSpace = ch
  }

  return hits
}

const files = ROOTS.flatMap((r) => walk(join(process.cwd(), r)))
let failed = 0

for (const file of files) {
  const hits = findComments(readFileSync(file, 'utf8'))
  for (const h of hits) {
    console.error(`${file}:${h.line}: forbidden comment: ${h.sample}`)
    failed++
  }
}

if (failed > 0) {
  console.error(`\nFound ${failed} comment(s). Remove comments and express intent via naming and structure.`)
  process.exit(1)
}
console.log(`lint ok: ${files.length} files, 0 comments`)
