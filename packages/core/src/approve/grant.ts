import { createHmac, randomBytes } from 'node:crypto'
import { canonicalJson } from '../config/load.js'

export type GrantScope = {
  readonly tenantId: string
  readonly principalId: string
  readonly hostId: string
  readonly sourceKind: 'exec'
  readonly policyEpoch: string
  readonly inventoryEpoch: string
}

export type GrantRecord = {
  readonly id: string
  readonly scope: GrantScope
  readonly expMs: number
  uses: number
}

export interface GrantStore {
  mint(scope: GrantScope, ttlMs: number): GrantRecord
  find(scope: GrantScope, nowMs: number): GrantRecord | undefined
  use(id: string): number
}

/**
 * 범위를 **정규 JSON 의 HMAC** 으로 키잉한다. 키는 프로세스 시작 시 랜덤이고
 * **메모리 전용**이다 — 재시작이 미결 grant 를 전부 무효화하는 것은 의도된 동작이다
 * (스펙 §3-1). 디스크에 쓰지 않는다.
 *
 * 필드를 빼면 그 축이 grant 를 안 가른다. `policyEpoch`·`inventoryEpoch` 가 여기 있는
 * 이유가 그것이다 — 설정을 리로드해 allowlist 를 조였는데 창이 안 닫히면 조인 의미가 없다.
 */
export function createGrantStore(now: () => number): GrantStore {
  const key = randomBytes(32)
  const byKey = new Map<string, GrantRecord>()
  const byId = new Map<string, GrantRecord>()

  const keyOf = (s: GrantScope): string =>
    createHmac('sha256', key).update(canonicalJson(s)).digest('hex')

  return {
    mint(scope, ttlMs) {
      const k = keyOf(scope)
      const superseded = byKey.get(k)
      if (superseded !== undefined) byId.delete(superseded.id)
      const rec: GrantRecord = {
        id: randomBytes(12).toString('hex'),
        scope,
        expMs: now() + ttlMs,
        uses: 0,
      }
      byKey.set(k, rec)
      byId.set(rec.id, rec)
      return rec
    },
    find(scope, nowMs) {
      const rec = byKey.get(keyOf(scope))
      if (rec === undefined) return undefined
      if (nowMs > rec.expMs) {
        byKey.delete(keyOf(scope))
        byId.delete(rec.id)
        return undefined
      }
      return rec
    },
    use(id) {
      const rec = byId.get(id)
      if (rec === undefined) return 0
      rec.uses += 1
      return rec.uses
    },
  }
}
