export type Trouble = { kind: 'unreachable' | 'board-error' | 'slow'; title: string; says: string }
export type Failure = Error & { status?: number }

const NEVER_ANSWERED = 0
const LOWEST_BOARD_ERROR = 500

const UNREACHABLE: Trouble = { kind: 'unreachable', title: '连不上看板', says: 'nawaban serve 可能没在跑；手机和别的电脑还要连着 tailnet。' }
const SLOW: Trouble = { kind: 'slow', title: '看板答得慢', says: '已经等了几秒，还在等。可以再等等，也可以重试。' }

function boardError(status: number, message: string): Trouble {
  const answered = `看板答 ${status}`
  return { kind: 'board-error', title: '看板这会儿答不了', says: message === answered ? answered : `${answered}：${message}` }
}

export function troubleOf(failure: Failure | null, slow: boolean): Trouble | null {
  if (!failure) return slow ? SLOW : null
  if (failure.status === NEVER_ANSWERED) return UNREACHABLE
  return failure.status !== undefined && failure.status >= LOWEST_BOARD_ERROR ? boardError(failure.status, failure.message) : null
}
