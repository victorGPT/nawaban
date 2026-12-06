import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import {
  BoardReadCache,
  claimsStoreFor,
  claimTokenFor,
  clearClaimsMemory,
  ensureSchemasOnce,
  fastBoardStatus,
  openLocalBoard,
  writeOrchHint,
  type BoardHandle,
} from '../src/daemon-store.ts'
import { handleHook, renewActiveLeases, resetHookCaches, tryFastHook } from '../src/hook-engine.ts'
import { checkGlobalToolGuards, checkOrchestratorToolGuard, extractAndValidateAskCards, extractRetiringTerminals } from '../src/hook-guards.ts'

let rootTmp: string
let dir: string
let repo: string
let handle: BoardHandle

beforeEach(async () => {
  resetHookCaches()
  rootTmp = mkdtempSync(join(tmpdir(), 'nawaban-engine-'))
  dir = join(rootTmp, 'board')
  repo = join(rootTmp, 'repo')
  mkdirSync(dir, { recursive: true })
  mkdirSync(repo, { recursive: true })
  writeFileSync(join(dir, 'repos.json'), JSON.stringify({ demo: repo }))
  handle = openLocalBoard({ dir, memory: true })
  await ensureSchemasOnce(handle.board, dir)
})

afterEach(async () => {
  await handle.close()
  clearClaimsMemory(dir)
  rmSync(rootTmp, { recursive: true, force: true })
})

it('persists claims across memory clears and derives deterministic HMAC claim tokens', async () => {
  const storeA = claimsStoreFor(dir)('cc-11111111')
  await storeA.put('t-1', { epoch: 1, token: 'tok-1', until: '2099-01-01T00:00:00Z' })
  clearClaimsMemory(dir)
  const storeB = claimsStoreFor(dir)('cc-11111111')
  expect(await storeB.get('t-1')).toEqual({ epoch: 1, token: 'tok-1', until: '2099-01-01T00:00:00Z' })
  await storeB.drop('t-1')
  clearClaimsMemory(dir)
  expect(await claimsStoreFor(dir)('cc-11111111').get('t-1')).toBeNull()

  const t1 = claimTokenFor(dir, 'cc-11111111')
  const t2 = claimTokenFor(dir, 'CC-11111111')
  const t3 = claimTokenFor(dir, 'cc-22222222')
  expect(t1).toBe(t2)
  expect(t1).not.toBe(t3)
})

it('caches board status reads and invalidates cleanly on writes', async () => {
  const cache = new BoardReadCache()
  let loads = 0
  const v1 = await cache.getOrLoad('k', async () => ++loads)
  const v2 = await cache.getOrLoad('k', async () => ++loads)
  expect([v1, v2, loads]).toEqual([1, 1, 1])
  cache.invalidate()
  const v3 = await cache.getOrLoad('k', async () => ++loads)
  expect([v3, loads]).toEqual([2, 2])

  await handle.board.tasks.create('demo', { text: 'first', labels: { key: 'D-1' } })
  const s1 = await fastBoardStatus(handle, 'demo')
  expect(s1.ready).toHaveLength(1)
  await handle.board.tasks.create('demo', { text: 'second', labels: { key: 'D-2' } })
  handle.cache.invalidate()
  const s2 = await fastBoardStatus(handle, 'demo')
  expect(s2.ready).toHaveLength(2)
})

it('throttles PostToolUse lease renewals for 30 minutes via in-memory fast path', async () => {
  const env = { BOARD_PROFILE: 'cc-renew01', NAWABAN_BOARD_DIR: dir }
  const { task } = await handle.board.tasks.create('demo', { text: 'hold me', labels: { key: 'D-9' } })
  await handle.board.as('cc-renew01').tasks.claim(task.id, { lease: 600, token: claimTokenFor(dir, 'cc-renew01') })

  expect(tryFastHook(dir, 'claude', 'PostToolUse', '{}', { cwd: repo, env })).toBeNull()
  const renewed = await renewActiveLeases(handle, env)
  expect(renewed).toBe(1)

  const fast = tryFastHook(dir, 'claude', 'PostToolUse', '{}', { cwd: repo, env })
  expect(fast).toEqual({ exitCode: 0, stdout: '' })

  const fastAgy = tryFastHook(dir, 'agy', 'PostToolUse', '{}', { cwd: repo, env })
  expect(fastAgy).toEqual({ exitCode: 0, stdout: '{}' })
})

it('validates global guards, orchestrator allowlist, retiring terminals, and ask cards', () => {
  expect(checkGlobalToolGuards({ name: 'Bash', filePath: '', command: 'gh issue comment 1 -b "进展：ok"' })).toContain('nawaban')
  expect(checkGlobalToolGuards({ name: 'Bash', filePath: '', command: 'gh -R acme/repo issue comment 1 -b "进展：ok"' })).toContain('nawaban')
  expect(checkGlobalToolGuards({ name: 'Bash', filePath: '', command: 'vb tasks fail 1 x' })).toContain('vb tasks cancel')
  expect(checkGlobalToolGuards({ name: 'Bash', filePath: '', command: 'nawaban event T-1 note "修复 hc label role 误拦"' })).toBeNull()
  expect(checkGlobalToolGuards({ name: 'Bash', filePath: '', command: 'hc label t1 role=orchestrator' })).toContain('编排者标签')
  expect(checkGlobalToolGuards({ name: 'Bash', filePath: '', command: 'git status' })).toBeNull()

  expect(extractRetiringTerminals('hc kill w-1 && /opt/homebrew/bin/hc rm --force w-2')).toEqual(['w-1', 'w-2'])
  expect(extractRetiringTerminals('hc ls --json')).toEqual([])

  const proj = { name: 'demo', path: repo }
  expect(checkOrchestratorToolGuard(proj, repo, dir, { name: 'Write', filePath: join(repo, 'CLAUDE.md'), command: '' })).toBeNull()
  expect(checkOrchestratorToolGuard(proj, repo, dir, { name: 'Write', filePath: join(dir, 'state.json'), command: '' })).toBeNull()
  expect(checkOrchestratorToolGuard(proj, repo, dir, { name: 'Write', filePath: join(repo, 'src/index.ts'), command: '' })).toContain('编排者不直接写文件')
  expect(checkOrchestratorToolGuard(proj, repo, dir, { name: 'write_file', filePath: '/tmp/wireframe.html', command: '' })).toContain('编排者不直接写文件')
  expect(checkOrchestratorToolGuard(proj, repo, dir, { name: 'write_file', filePath: '/tmp/notes.txt', command: '' })).toContain('编排者不直接写文件')
  expect(checkOrchestratorToolGuard(proj, repo, dir, { name: 'Bash', filePath: '', command: 'git status && nawaban status' })).toBeNull()
  expect(checkOrchestratorToolGuard(proj, repo, dir, { name: 'Bash', filePath: '', command: 'echo "<<EOF"\nrm -rf src' })).toContain('禁止直接跑')
  expect(checkOrchestratorToolGuard(proj, repo, dir, { name: 'Bash', filePath: '', command: '/tmp/scripts/merge.sh 1' })).toContain('禁止直接跑')
  expect(checkOrchestratorToolGuard(proj, repo, dir, { name: 'Bash', filePath: '', command: 'echo $(cat src/a.ts)' })).toContain('命令替换')
  expect(checkOrchestratorToolGuard(proj, repo, dir, { name: 'Bash', filePath: '', command: 'rm -rf src' })).toContain('禁止直接跑')

  const badAsk = extractAndValidateAskCards('```json#nawaban-ask-request@1\n{"ticket":"D-1"}\n```')
  expect(badAsk.ok).toBe(false)
})

it('uses fast-path PreToolUse for orchestrator hints without touching SQLite', async () => {
  writeOrchHint(dir, 'demo', { sessionId: 'orch-1', terminalId: null })
  const env = { NAWABAN_BOARD_DIR: dir, HC_TERMINAL_ID: '' }
  const allowed = tryFastHook(
    dir,
    'agy',
    'PreToolUse',
    JSON.stringify({ conversationId: 'orch-1', cwd: repo, toolCall: { name: 'run_command', args: { CommandLine: 'git status' } } }),
    { cwd: repo, env },
  )
  expect(allowed?.exitCode).toBe(0)
  expect(JSON.parse(allowed!.stdout!).decision).toBe('allow')

  const denied = tryFastHook(
    dir,
    'agy',
    'PreToolUse',
    JSON.stringify({ conversationId: 'orch-1', cwd: repo, toolCall: { name: 'write_file', args: { Path: join(repo, 'a.ts') } } }),
    { cwd: repo, env },
  )
  expect(denied?.exitCode).toBe(0)
  expect(JSON.parse(denied!.stdout!).decision).toBe('deny')

  const agyStopBad = await handleHook(
    handle,
    'agy',
    'Stop',
    JSON.stringify({ conversationId: 'orch-1', cwd: repo, last_assistant_message: '```json#nawaban-ask-request@1\n{"ticket":"D-1"}\n```' }),
    { cwd: repo, env },
  )
  expect(JSON.parse(agyStopBad.stdout!).decision).toBe('continue')
})
