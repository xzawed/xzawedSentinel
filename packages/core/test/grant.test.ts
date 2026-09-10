import { describe, expect, it } from 'vitest'
import { createGrantStore, type GrantScope } from '../src/approve/grant.js'

const scope = (over: Partial<GrantScope> = {}): GrantScope => ({
  tenantId: 'local',
  principalId: 'local',
  hostId: 'web1',
  sourceKind: 'exec',
  policyEpoch: 'p1',
  inventoryEpoch: 'i1',
  ...over,
})

describe('grant 저장소', () => {
  it('발급한 grant 를 같은 범위로 찾는다', () => {
    const now = 1_000
    const s = createGrantStore(() => now)
    const g = s.mint(scope(), 5_000)
    expect(s.find(scope(), now)?.id).toBe(g.id)
  })

  it('만료되면 못 찾는다', () => {
    let now = 1_000
    const s = createGrantStore(() => now)
    s.mint(scope(), 5_000)
    now = 6_001
    expect(s.find(scope(), now)).toBeUndefined()
  })

  it('policyEpoch 이 다르면 못 찾는다 — 설정 리로드가 창을 닫는다', () => {
    const s = createGrantStore(() => 1_000)
    s.mint(scope(), 5_000)
    expect(s.find(scope({ policyEpoch: 'p2' }), 1_000)).toBeUndefined()
  })

  it('inventoryEpoch 이 다르면 못 찾는다', () => {
    const s = createGrantStore(() => 1_000)
    s.mint(scope(), 5_000)
    expect(s.find(scope({ inventoryEpoch: 'i2' }), 1_000)).toBeUndefined()
  })

  it.each([['tenantId'], ['principalId'], ['hostId']] as const)(
    '%s 가 다르면 못 찾는다',
    (field) => {
      const s = createGrantStore(() => 1_000)
      s.mint(scope(), 5_000)
      expect(s.find(scope({ [field]: 'other' }), 1_000)).toBeUndefined()
    },
  )

  it('사용 횟수를 센다 — 승인 1회에 실행 N회가 보여야 한다', () => {
    const s = createGrantStore(() => 1_000)
    const g = s.mint(scope(), 5_000)
    expect(s.use(g.id)).toBe(1)
    expect(s.use(g.id)).toBe(2)
  })

  it('같은 범위로 재발급하면 이전 grant 는 id 로도 못 쓴다 — byId 누수 금지', () => {
    const s = createGrantStore(() => 1_000)
    const g1 = s.mint(scope(), 5_000)
    const g2 = s.mint(scope(), 5_000)
    expect(g2.id).not.toBe(g1.id)
    expect(s.use(g1.id)).toBe(0)
    expect(s.use(g2.id)).toBe(1)
  })

  it('만료 경계는 expMs 포함 — expMs 에서는 찾고 expMs+1 에서는 못 찾는다', () => {
    const s = createGrantStore(() => 1_000)
    s.mint(scope(), 5_000)
    expect(s.find(scope(), 6_000)).toBeDefined()
    expect(s.find(scope(), 6_001)).toBeUndefined()
  })
})
