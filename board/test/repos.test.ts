import { expect, it } from 'vitest'
import type { MessageView } from '@vercel/board'
import { tasksThePullRequestNames } from '../src/repos.ts'

const task = (key: string, issue?: string) => ({ labels: { key, ...(issue ? { issue } : {}) } }) as unknown as MessageView
const tasks = [task('NAWABAN-M-01'), task('NAWABAN-M-02'), task('NAWABAN-M-03'), task('ROUBAO-1740', 'acme/roubao#1740')]
const named = (pr: { title?: string; body?: string; headRefName?: string }) => tasksThePullRequestNames({ number: 9, title: 'x', body: '', headRefName: 'x', ...pr }, tasks).map((t) => t.labels.key)

it('names only the tickets a pull request is for, not one its body mentions in passing', () => {
  expect(named({ title: '收尾（NAWABAN-M-01）', body: '删别名另开 NAWABAN-M-02。' })).toEqual(['NAWABAN-M-01'])
  expect(named({ headRefName: 'wt/nawaban-m-01' })).toEqual(['NAWABAN-M-01'])
  expect(named({ body: 'Refs: NAWABAN-M-01, NAWABAN-M-03' })).toEqual(['NAWABAN-M-01', 'NAWABAN-M-03'])
  expect(named({ body: 'Closes NAWABAN-M-01. Follow-up NAWABAN-M-02 will be handled separately.' })).toEqual(['NAWABAN-M-01'])
  expect([named({ body: 'Closes #1740' }), named({ body: 'Closes #17400' })]).toEqual([['ROUBAO-1740'], []])
})
