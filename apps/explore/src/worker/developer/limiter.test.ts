import { expect, test } from 'bun:test'
import { makeBindingLimiter, makeMemoryLimiter, type RateLimitBinding } from './adapters'
import { ANONYMOUS_LIMIT, RATE_LIMITS } from './limits'

/** The binding as it behaved on the live API: it says yes long after the limit has passed. */
function laxBinding(): RateLimitBinding & { asked: number } {
  return {
    asked: 0,
    async limit() {
      this.asked += 1
      return { success: true }
    },
  }
}

test('a key is refused at its limit even while the binding still says yes', async () => {
  const binding = laxBinding()
  const limiter = makeBindingLimiter({ development: binding }, makeMemoryLimiter(() => 0))
  const { limit } = RATE_LIMITS.development
  for (let call = 1; call <= limit; call += 1) expect((await limiter.admit('alpha', 'development')).allowed).toBe(true)
  const over = await limiter.admit('alpha', 'development')
  expect(over).toEqual({ allowed: false, limit, windowSeconds: 60 })
  expect(binding.asked).toBe(limit)
  expect((await limiter.admit('bravo', 'development')).allowed).toBe(true)
})

test('the next window lets the key through again', async () => {
  let clock = 0
  const limiter = makeBindingLimiter({ development: laxBinding() }, makeMemoryLimiter(() => clock))
  for (let call = 0; call <= RATE_LIMITS.development.limit; call += 1) await limiter.admit('alpha', 'development')
  expect((await limiter.admit('alpha', 'development')).allowed).toBe(false)
  clock = 60_000
  expect((await limiter.admit('alpha', 'development')).allowed).toBe(true)
})

test('calls without a valid key are refused at their limit per address', async () => {
  const limiter = makeBindingLimiter({ anonymous: laxBinding() }, makeMemoryLimiter(() => 0))
  for (let call = 1; call <= ANONYMOUS_LIMIT.limit; call += 1) expect((await limiter.admitAnonymous('203.0.113.7')).allowed).toBe(true)
  expect((await limiter.admitAnonymous('203.0.113.7')).allowed).toBe(false)
  expect((await limiter.admitAnonymous('203.0.113.8')).allowed).toBe(true)
})

test('the binding can still refuse a call the counter would allow', async () => {
  const limiter = makeBindingLimiter({ production: { limit: async () => ({ success: false }) } }, makeMemoryLimiter(() => 0))
  expect((await limiter.admit('alpha', 'production')).allowed).toBe(false)
})

test('a failing binding lets the call through, and the counter still holds the limit', async () => {
  const failing: RateLimitBinding = { limit: async () => Promise.reject(new Error('down')) }
  const limiter = makeBindingLimiter({ development: failing }, makeMemoryLimiter(() => 0))
  const logged = console.error
  console.error = () => {}
  try {
    for (let call = 1; call <= RATE_LIMITS.development.limit; call += 1) expect((await limiter.admit('alpha', 'development')).allowed).toBe(true)
    expect((await limiter.admit('alpha', 'development')).allowed).toBe(false)
  } finally {
    console.error = logged
  }
})
