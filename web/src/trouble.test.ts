import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { read } from './api'
import { troubleOf } from './trouble'

const boardAnswers = (...answers: (() => Response | Promise<never>)[]) => vi.stubGlobal('fetch', async () => answers.shift()!())
const failureOf = (asked: Promise<unknown>) => asked.then(() => null, (e: Error) => e)
const failsToConnect = () => Promise.reject(new TypeError('Failed to fetch'))

beforeEach(() => void vi.stubGlobal('sessionStorage', { getItem: () => null }))
afterEach(() => void vi.unstubAllGlobals())

describe('what the page says while the board gives it nothing to show', () => {
  it('says the board cannot be reached', async () => {
    boardAnswers(failsToConnect)
    expect(troubleOf(await failureOf(read('projects')), false)).toMatchObject({ kind: 'unreachable', title: '连不上看板' })
  })
  it('says which error the board answered, with the reason when it gave one', async () => {
    boardAnswers(() => new Response('oops', { status: 500 }), () => Response.json({ error: '还在从 GitHub 读' }, { status: 503 }))
    expect(troubleOf(await failureOf(read('projects')), false)).toMatchObject({ kind: 'board-error', title: '看板这会儿答不了', says: '看板答 500' })
    expect(troubleOf(await failureOf(read('projects')), false)!.says).toBe('看板答 503：还在从 GitHub 读')
  })
  it('says the board is slow once it has kept the page waiting, and not before', () => {
    expect(troubleOf(null, false)).toBeNull()
    expect(troubleOf(null, true)).toMatchObject({ kind: 'slow', title: '看板答得慢' })
  })
  it('puts a failure before slowness', async () => {
    boardAnswers(failsToConnect)
    expect(troubleOf(await failureOf(read('projects')), true)).toMatchObject({ kind: 'unreachable' })
  })
  it('has no trouble once asking again is answered', async () => {
    boardAnswers(failsToConnect, () => Response.json({ projects: [] }))
    expect(troubleOf(await failureOf(read('projects')), false)).not.toBeNull()
    expect(troubleOf(await failureOf(read('projects')), false)).toBeNull()
  })
  it('leaves a missing key and a refusal of this one request to their own words', async () => {
    boardAnswers(() => Response.json({ error: 'x' }, { status: 401 }), () => Response.json({ error: '没有这张票' }, { status: 400 }))
    const [noKey, refused] = [await failureOf(read('projects')), await failureOf(read('task/X'))]
    expect([noKey!.message, troubleOf(noKey, false)]).toEqual(['用 nawaban web 打开这一页', null])
    expect([refused!.message, troubleOf(refused, true)]).toEqual(['没有这张票', null])
  })
})
