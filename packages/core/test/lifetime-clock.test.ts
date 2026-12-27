import { afterEach, describe, expect, it, vi } from 'vitest'
import { createLifetimeClock, lifetimeNow } from '../src/approve/lifetime-clock.js'
import { createGrantStore, type GrantScope } from '../src/approve/grant.js'

/**
 * **사람이 준 5분은 시계가 어떻게 뛰어도 5분을 넘지 않는다 (B-202).**
 *
 * 벽시계만 보면 뒤로 간 시계가 창을 늘리고, 단조 시계만 보면 절전한 시간이 빠진다(리눅스 · macOS 에서는 멈춘다).
 * 둘 가운데 더 많이 간 쪽을 따른다 — 틀려도 창은 일찍 닫힌다.
 */
const clockAt = () => {
  let wall = 1_000_000
  let mono = 50
  const now = createLifetimeClock(() => wall, () => mono)
  return {
    now,
    /** 진짜로 흐른 시간. */
    pass: (ms: number) => { wall += ms; mono += ms },
    setWall: (ms: number) => { wall += ms },
  }
}

describe('createLifetimeClock', () => {
  it('평소에는 벽시계와 같다', () => {
    const c = clockAt()
    expect(c.now()).toBe(1_000_000)
    c.pass(300)
    expect(c.now()).toBe(1_000_300)
  })

  it('벽시계가 하루 뒤로 가도 흐른 시간을 그대로 센다', () => {
    const c = clockAt()
    const t = c.now()
    c.setWall(-86_400_000)
    c.pass(300)
    expect(c.now() - t).toBe(300)
  })

  it('절전으로 단조 시계가 멈췄으면 벽시계를 따른다', () => {
    const c = clockAt()
    const t = c.now()
    c.setWall(3_600_000)
    expect(c.now() - t).toBe(3_600_000)
  })

  it('앞으로 뛰었다 돌아와도 뒤로 가지 않는다', () => {
    const c = clockAt()
    c.setWall(5_000)
    const t = c.now()
    c.setWall(-9_000)
    expect(c.now()).toBe(t)
  })
})

describe('lifetimeNow — 창이 실제로 쓰는 시계', () => {
  afterEach(() => vi.useRealTimers())
  it('벽시계를 하루 되돌려도 5분짜리 창은 5분에 닫힌다', () => {
    vi.useFakeTimers({ now: 2_000_000_000_000 })
    const grants = createGrantStore(lifetimeNow)
    const scope: GrantScope = { tenantId: 't', principalId: 'p', hostId: 'h', sourceKind: 'exec', policyEpoch: 'p1', inventoryEpoch: 'i1' }
    grants.mint(scope, 300_000)
    vi.setSystemTime(2_000_000_000_000 - 86_400_000)
    vi.advanceTimersByTime(299_000)
    expect(grants.find(scope, lifetimeNow())).toBeDefined()
    vi.advanceTimersByTime(2_000)
    expect(grants.find(scope, lifetimeNow())).toBeUndefined()
  })
})
