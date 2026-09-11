import { createHmac, randomBytes } from 'node:crypto'
import { canonicalJson } from '../config/load.js'

/** 두 변종이 공유하는 축. 여기 있는 것은 **누가·어디서·어느 설정 세대**인가다. */
type GrantScopeBase = {
  readonly tenantId: string
  readonly principalId: string
  readonly hostId: string
  readonly policyEpoch: string
  readonly inventoryEpoch: string
}

/**
 * **판별 유니온이다. optional 필드로 만들지 마라 (B-111 · 라운드52 A2).**
 *
 * 한 타입에 `resource?` 를 optional 로 얹는 안이 있었고 그것이 함정이었다 —
 * `canonicalJson` 이 **`undefined` 키를 버리므로**(실측: `{r:{h:undefined,p:5432}}` →
 * `{"r":{"p":5432}}`) `{...execScope, resource: undefined}` 는 execScope 와 **바이트로
 * 같은 JSON** 이고 따라서 **같은 HMAC** 이다. 즉 `resource` 를 빠뜨린 터널 조회가
 * **exec 세션 grant 를 찾아내고**, 같은 키로 `mint` 하면 그것을 지운다.
 *
 * 터널 변종은 **튜플 없이는 만들 수 없는 모양**이어야 한다. 그것이 이 유니온의 전부다.
 *
 * **판별자 이름을 `kind` 로 바꾸지 않았다** — `pipeline.ts` 가 `sourceKind:'exec'` 를
 * 리터럴로 박고 있어서, 이름을 바꾸면 기존 exec grant 의 HMAC 이 갈리고 이주 비용만
 * 생긴다(라운드53 A1). 얻는 것이 없다.
 */
export type GrantScope =
  | (GrantScopeBase & { readonly sourceKind: 'exec' })
  | (GrantScopeBase & {
      readonly sourceKind: 'tunnel'
      /** 원격이 해석하는 목적지. **설정에서 온 값**이지 툴 인자가 아니다(설계 §4-1). */
      readonly remoteHost: string
      readonly remotePort: number
      /**
       * **터널 천장의 세대 (B-118 · 라운드55).**
       *
       * `policyEpoch`·`inventoryEpoch` 는 **`tunnels.allowOpen` 을 보지 않는다**(실측:
       * `allowOpen` 을 바꿔도 둘 다 같다). 즉 아래 주석이 exec 에 대해 약속하는 것 —
       * *"조였는데 창이 안 닫히면 조인 의미가 없다"* — 이 터널에는 참이 아니었다.
       *
       * 새 open 은 배선이 `resolve` 를 `find` **앞**에 두므로 살아남지만 그것은
       * **순서에만 기댄 안전**이다. 누가 `find` 를 앞으로 옮기면 조인 `allowOpen` 이
       * grant 로 뚫린다. 이 축이 그 의존을 없앤다. 값은 `tunnelEpochOf(cfg)` 다.
       */
      readonly tunnelEpoch: string
    })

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
  /**
   * **민트를 되돌린다 (B-121 · 라운드56 A4).**
   *
   * 없던 기능이다. 그래서 mint-before-open 이 **되돌릴 수 없었고**, 첫 open 이
   * `HOST_KEY_UNKNOWN` 으로 실패한 뒤 운영자가 `trust add` 를 하면 **두 번째 open 이
   * grant 를 타고 승인 화면을 건너뛰었다.**
   *
   * 없는 id 는 **조용히 무시한다** — 실패 경로에서 불리므로, 여기서 던지면 원래의
   * 실패가 이것에 가려진다.
   */
  revoke(id: string): void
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
    revoke(id) {
      const rec = byId.get(id)
      if (rec === undefined) return
      byId.delete(id)
      /**
       * ⚠ **키를 지우기 전에 동일성을 본다.** `mint` 가 같은 키를 덮으면 `byKey` 는 새
       * 레코드를 가리키는데, 그때 옛 id 로 revoke 가 오면 확인 없이는 **살아 있는 새
       * grant 가 같이 닫힌다.**
       *
       * **지금 이 줄은 도달하지 않는다** — `mint` 가 덮을 때 옛 레코드를 `byId` 에서도
       * 지우므로 위의 early return 이 먼저 걸린다(mutation 으로 확인: 이 확인을 지워도
       * 초록이다). 두 자료구조의 그 결합이 깨지는 날을 위한 이중 방어로 남긴다.
       */
      const k = keyOf(rec.scope)
      if (byKey.get(k) === rec) byKey.delete(k)
    },
  }
}
