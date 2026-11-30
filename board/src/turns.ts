import { setImmediate as requestsWaitingToBeServed } from 'node:timers/promises'

const LONGEST_STRETCH_BEFORE_LETTING_REQUESTS_IN_MS = 25

export function requestsLetInBetweenStretches() {
  let stretchBegan = performance.now()
  return async () => {
    if (performance.now() - stretchBegan < LONGEST_STRETCH_BEFORE_LETTING_REQUESTS_IN_MS) return
    await requestsWaitingToBeServed()
    stretchBegan = performance.now()
  }
}
