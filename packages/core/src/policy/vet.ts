import { SentinelError } from '../errors.js'
import type { ResolvedHost } from '../inventory/types.js'
import type { Principal } from '../principal.js'
import type { Operation } from '../types.js'

export type VetRecord = {
  readonly principal: Principal
  readonly hostId: string
  readonly tenantId: string
  readonly decision: 'allow' | 'approved'
  readonly policyEpoch: string
  readonly inventoryEpoch: string
}

declare const VettedBrand: unique symbol
export type Vetted = Operation & { readonly [VettedBrand]: true }

/**
 * 모듈 private. 이 파일 밖에서는 접근할 수 없으므로 `as Vetted` 캐스트로
 * 멤버십을 위조할 수 없다. **타입 브랜드는 마찰이고, 이 맵이 경계다.**
 *
 * 패키지 **밖**에서 `vet` 에 닿는 것을 막는 것은 `package.json` 의 `exports` 가
 * `"."` 하나뿐이라는 사실이다 — "index.ts 에서 re-export 하지 않는다" 만으로는
 * `@sentinel-ssh/core/dist/policy/vet.js` 를 막지 못한다(T6-01). 그 필드에
 * `"./dist/*"` 를 추가하는 순간 조용히 열린다. 회귀 테스트가 `vet.test.ts` 에 있다.
 *
 * 패키지 **안**에서는 누구나 `import { vet }` 할 수 있다 — 그건 신뢰 코드 영역이고,
 * 스펙 §9 도 패키지 내부를 신뢰 경계로 주장하지 않는다.
 */
const vetted = new WeakMap<Operation, VetRecord>()

/**
 * `Vetted` 를 만드는 유일한 함수. **다른 생성 경로를 추가하지 말 것.**
 *
 * 두 가지를 강제한다. 둘 다 Grok 사전 검증(T6-02 · T6-04)이 실측으로 잡은 것이다.
 *
 * 1. **동결 확인.** 토큰이 객체 동일성이므로, 바이트가 고정되지 않은 값을 받으면
 *    이중 경계 전체가 무의미해진다 — vet 이후 `op.wire.text` 를 갈아끼워도 멤버십이
 *    유지되고 `hash` 는 옛날 값 그대로다(실측). 동결의 주인은 `assemble` 이지만,
 *    다른 경로로 만든 `Operation` 유사 객체가 들어오는 것은 여기서 막는다.
 * 2. **재-vet 금지.** `WeakMap.set` 은 덮어쓴다. 같은 객체를 `'allow'` 로 vet 한 뒤
 *    다른 `hostId`·`'approved'` 로 다시 vet 하면 마지막이 이긴다(실측). 파이프라인은
 *    승인 후 한 번만 vet 하므로 A단계에서 발현하지 않지만, 공유된 `op` · 재시도 ·
 *    테스트 헬퍼에서 열린다. **한 Operation 은 한 번만 검증된다.**
 *
 * 기록은 **동결한 사본**으로 저장한다. 참조를 그대로 들고 있으면 호출자가 나중에
 * `rec.decision` 을 `'approved'` 로 바꾸는 것이 조회 결과에 반영된다(실측).
 */
export function vet(op: Operation, rec: VetRecord): Vetted {
  if (!Object.isFrozen(op) || !Object.isFrozen(op.wire)) {
    throw new SentinelError(
      'NOT_VETTED',
      '동결되지 않은 Operation 은 검증할 수 없다 — 검증 이후 바이트가 바뀌면 정책·감사가 본 것과 실행되는 것이 갈린다',
    )
  }
  if (vetted.has(op)) {
    throw new SentinelError(
      'NOT_VETTED',
      '이미 검증된 Operation 을 다시 검증하려 했다 — 덮어쓰면 승인 등급과 대상 호스트가 사후에 바뀐다',
    )
  }
  vetted.set(op, Object.freeze({ ...rec, principal: Object.freeze({ ...rec.principal }) }))
  return op as Vetted
}

/**
 * 검증 기록을 꺼내면서 **실행 대상과의 결합**을 함께 검사한다.
 *
 * 1인자 오버로드를 두지 않는 것이 이 API 의 요점이다. 초판은 존재 확인만 했고,
 * 라운드19 P2-01 이 실측했듯 Task 8 어댑터는 반환값을 버렸다 — `VetRecord` 의
 * 범위 필드 3개(`hostId`·`tenantId`·`decision`)가 **설계상 죽은 필드**였다.
 * `host` 를 필수 인자로 받으면 **호출자가 검사를 건너뛸 방법 자체가 없다.**
 *
 * `policyEpoch` 은 여기서 보지 않는다 — 파이프라인이 자기 엔진의 epoch 과 대조한다.
 * 여기서 볼 수 있는 것은 `host` 로부터 오는 것뿐이다.
 */
export function vetRecordOf(op: Operation, host: ResolvedHost): VetRecord {
  const rec = vetted.get(op)
  if (rec === undefined) {
    throw new SentinelError('NOT_VETTED', '검증되지 않은 Operation 을 실행하려 했다')
  }
  if (rec.hostId !== host.config.id || rec.tenantId !== host.tenantId) {
    throw new SentinelError('NOT_VETTED', '검증 기록이 실행 대상과 맞지 않는다', {
      vettedFor: `${rec.tenantId}/${rec.hostId}`,
      executingOn: `${host.tenantId}/${host.config.id}`,
    })
  }
  if (rec.inventoryEpoch !== host.inventoryEpoch) {
    throw new SentinelError(
      'EPOCH_MISMATCH',
      '검증 시점 이후 호스트 인벤토리가 바뀌었다 — 다시 해석해야 한다',
    )
  }
  return rec
}
