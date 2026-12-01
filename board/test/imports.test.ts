import { readdirSync, readFileSync } from 'node:fs'
import { expect, it } from 'vitest'

const SRC = new URL('../src/', import.meta.url)
const TYPES_VANISH_AT_RUNTIME = /^import type .*$/gm
const imported = (file: string) => [...readFileSync(new URL(file, SRC), 'utf8').replace(TYPES_VANISH_AT_RUNTIME, '').matchAll(/from '\.\/([\w-]+\.ts)'/g)].map((m) => m[1]!)

it('has no module that imports itself back through others', () => {
  const imports = new Map(readdirSync(SRC).filter((f) => f.endsWith('.ts')).map((f) => [f, imported(f)]))
  const done = new Set<string>()
  const cycleFrom = (file: string, path: string[]): string[] | null => {
    if (path.includes(file)) return [...path.slice(path.indexOf(file)), file]
    if (done.has(file)) return null
    for (const next of imports.get(file) ?? []) {
      const cycle = cycleFrom(next, [...path, file])
      if (cycle) return cycle
    }
    done.add(file)
    return null
  }
  expect(imports.get('server.ts')).toContain('schemas.ts')
  for (const file of imports.keys()) expect(cycleFrom(file, [])).toBeNull()
})

it('asks the terminal program which terminals there are in one file only', () => {
  const asksWhich = readdirSync(SRC).filter((f) => /'hc', \['(?:ls|get)'|hcJson/.test(readFileSync(new URL(f, SRC), 'utf8')))
  expect(asksWhich).toEqual(['terminals.ts'])
})
