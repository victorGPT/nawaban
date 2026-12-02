import { expect, it } from 'vitest'
import { closeGate } from '../src/guard.ts'

it("stops an agent failing a task with the board's CLI, since what waits for it would wait on", () => {
  for (const cmd of ['vb tasks fail 12 boom', 'cd x && npx vb tasks fail 3 boom', 'nawaban --as cc-1 tasks fail 4 x', 'vercel board tasks fail 5 x', 'pnpm --silent dlx @vercel/board@0.53.0 tasks fail 1 x', 'nawaban board tasks fail 12 x', 'node ~/.nawaban/plugin/board/src/cli.ts board tasks fail 4 x']) {
    expect([cmd, closeGate(cmd)]).toEqual([cmd, expect.stringMatching(/vb tasks cancel/)])
  }
})

it('lets the native complete and cancel the skill teaches run', () => {
  for (const cmd of ['vb tasks complete 812 --as cx-12345678', 'vb tasks cancel 4 cancelled', 'nawaban board tasks complete 12', 'nawaban close NAWABAN-X --done', 'vb tasks list', 'echo "vb tasks fail 1"', 'git commit -m "tasks fail"', 'printf "%s\\n" nawaban tasks fail']) {
    expect([cmd, closeGate(cmd)]).toEqual([cmd, null])
  }
})
