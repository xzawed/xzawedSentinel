import { epochOf } from '../config/load.js'
import { SentinelError } from '../errors.js'
import type { ResolvedHost } from '../inventory/types.js'
import type { Principal } from '../principal.js'
import type { Operation } from '../types.js'
import { wireHashOf } from '../wire/hash.js'

/** 호출자가 정하는 부분. 호스트 결합 필드는 여기 없다 — `vet` 이 `host` 에서 파생한다. */
export type VetInput = {
  readonly principal: Principal
  readonly decision: 'allow' | 'approved'
  readonly policyEpoch: string
}

export type VetRecord = VetInput & {
  readonly hostId: string
  readonly tenantId: string
  readonly inventoryEpoch: string
  /** 호스트 **정체성**의 해시. `inventoryEpoch`(버전)과 다른 축이다 — 아래 참조. */
  readonly hostIdentity: string
}

declare const VettedBrand: unique symbol
export type Vetted = Operation & { readonly [VettedBrand]: true }

/**
 * 모듈 private. 이 파일 밖에서는 접근할 수 없으므로 `as Vetted` 캐스트로
 * 멤버십을 위조할 수 없다. **타입 브랜드는 마찰이고, 이 맵이 경계다.**
 *
 * 패키지 **밖**에서 `vet` 에 닿는 것을 막는 것은 `package.json` 의 `exports` 가
 * `"."` 하나뿐이라는 사실이다 — "index.ts 에서 re-export 하지 않는다" 만으로는
 * `@sentinel-ssh/core/dist/policy/vet.js` 를 막지 못한다(T6-01). 회귀 테스트가 있다.
 */
const vetted = new WeakMap<Operation, VetRecord>()

/**
 * 호스트 **정체성** digest.
 *
 * `inventoryEpoch` 은 인벤토리 **전체의 버전**이지 이 호스트가 누구인지가 아니다.
 * 그래서 호출자가 A의 `tenantId`·`inventoryEpoch` 에 B의 `config` 를 끼운 봉투를
 * 만들면 결합 검사를 통과했다(R21-03, 실측):
 *
 *     forged = { config: hostB.config, tenantId: A.tenantId, inventoryEpoch: A.inventoryEpoch }
 *     vetRecordOf(op, forged) → 통과. 기록상 web1, 실제 접속 evil.example root:2222
 *
 * `config` 전체를 해싱하므로 hostname · port · user · auth · shellFamily · 상한이
 * 하나라도 다르면 걸린다. **두 축이 각자 다른 것을 잡는다** — 정체성(이 digest)과
 * 버전(`inventoryEpoch`).
 */
function hostIdentityOf(host: ResolvedHost): string {
  return epochOf(host.config)
}

/**
 * `assemble` 이 내보내는 **모양**을 요구한다 — `Object.isFrozen` 만으로는 부족하다.
 *
 * 동결된 객체도 **접근자 프로퍼티**를 가질 수 있다. `get wire()` 가 호출마다 다른
 * 객체를 돌려주면 `vet` 은 정상 wire 를 보고 통과시키고 어댑터는 악성 wire 를 읽는다
 * (R21-01, 실측). 그리고 `Object.isFrozen(undefined) === true` 라서 `{wire: undefined}`
 * 도 통과했다(R21-02).
 *
 * 그래서 세 가지를 본다: **데이터 프로퍼티일 것** · **객체일 것** · **3단 다 동결일 것**.
 */
function isDataProp(o: object, key: string): boolean {
  const d = Object.getOwnPropertyDescriptor(o, key)
  return d !== undefined && 'value' in d
}

function frozenShapeIssue(op: Operation): string | undefined {
  if (!Object.isFrozen(op)) return 'Operation 이 동결되지 않았다'
  if (!isDataProp(op, 'wire')) return 'wire 가 데이터 프로퍼티가 아니다 — 접근자는 호출마다 다른 값을 줄 수 있다'
  const w: unknown = op.wire
  if (typeof w !== 'object' || w === null) return 'wire 가 객체가 아니다'
  if (!Object.isFrozen(w)) return 'wire 가 동결되지 않았다'
  if (!isDataProp(w, 'text')) return 'wire.text 가 데이터 프로퍼티가 아니다'
  /**
   * **문자열이어야 한다 (라운드62 S1-1).**
   *
   * 동결은 **프로퍼티 재할당**만 막는다 — 값이 `Buffer` 면 `Object.freeze` 를 통과하고도
   * `buf.write(...)` 로 **바이트가 바뀐다.** 그러면 검증 뒤에 와이어를 갈아끼울 수 있고,
   * 그것이 정확히 `assemble` 의 3단 동결이 막으려던 것이다(B-52). 동결만으로는 부족했다.
   *
   * `assemble` 은 언제나 문자열을 만들므로 제품 경로는 영향이 없다 — 이 검사는
   * **`Operation` 을 손으로 만드는 코어 내부 호출자**에 대한 심도방어다.
   * `vet` 은 공개 표면에 없으므로(`index.ts`) 오늘 외부에서는 닿지 않는다.
   */
  /**
   * **한 번만 읽는다 (라운드71).** 초판은 여기서 한 번, 아래 해시 대조에서 또 한 번
   * 읽었다(실측: `wire.text` GET 2회). 오늘 그것이 안전한 이유는 **위의 동결 검사가
   * 먼저**여서다 — 동결 대상 위의 Proxy 는 값을 바꿔 줄 수 없고(JS 불변식) 비동결
   * 이면 동결 검사에서 먼저 걸린다(둘 다 실측으로 확인했다).
   *
   * 그러나 그것은 **검사 순서에 대한 의존**이다. 누가 순서를 바꾸면 두 번 읽기가
   * 그대로 구멍이 된다. 한 번 읽어 붙잡으면 그 의존이 사라진다 —
   * `wire-and-vet.md` §1-b 가 `Intent` 에 대해 세운 것과 같은 규율이다.
   */
  const text: unknown = (w as { text: unknown }).text
  if (typeof text !== 'string') return 'wire.text 가 문자열이 아니다'
  if (!isDataProp(w, 'argvCanonical')) return 'wire.argvCanonical 이 데이터 프로퍼티가 아니다'
  if (!Object.isFrozen(op.wire.argvCanonical)) return 'wire.argvCanonical 이 동결되지 않았다'
  // 같은 이유 — 배열이 동결돼도 원소가 가변 객체면 그 안은 계속 바뀐다.
  if (!op.wire.argvCanonical.every((a) => typeof a === 'string')) {
    return 'wire.argvCanonical 에 문자열이 아닌 원소가 있다'
  }
  /**
   * **해시 정의역의 두 필드도 데이터여야 한다 (라운드70 W1-2·W3-1).**
   *
   * 라운드62 가 `wire`·`text`·`argvCanonical` 에 `isDataProp` 를 걸었는데 `hash` 와
   * `sourceKind` 는 빠져 있었다. 접근자면 **검사 시점과 사용 시점에 다른 값**을 주므로
   * 아래 해시 대조가 통째로 무의미해진다 — 실측으로 재현했다(첫 읽기는 정직한 해시,
   * 이후 읽기는 다른 해시).
   */
  if (!isDataProp(op, 'sourceKind')) return 'sourceKind 가 데이터 프로퍼티가 아니다'
  if (op.sourceKind !== 'exec' && op.sourceKind !== 'shell') return 'sourceKind 가 exec·shell 이 아니다'
  if (!isDataProp(op, 'hash')) return 'hash 가 데이터 프로퍼티가 아니다'
  if (typeof op.hash !== 'string') return 'hash 가 문자열이 아니다'
  /**
   * **해시가 실제로 그 와이어를 서술하는가 (B-127).**
   *
   * 모양만 보던 초판은 hash 와 text 가 **서로 다른 명령을 말해도** 통과했다. 실측:
   * df 의 해시를 단 채 `rm -rf /` 를 담은 동결 Operation 이 `VETTED` 였다. 감사와
   * 봉투는 `op.hash` 를 싣고 어댑터는 `wire.text` 를 보내므로, **증적이 실행된
   * 바이트를 서술하지 않게 된다** — 불변조건 8 의 출력 쪽이다.
   *
   * 식을 여기 다시 적지 않는다. `wire/hash.ts` 의 술어를 `assemble` 과 **같이** 부른다.
   */
  if (op.hash !== wireHashOf(op.sourceKind, text)) {
    return 'hash 가 wire.text 를 서술하지 않는다'
  }
  return undefined
}

/**
 * `Vetted` 를 만드는 유일한 함수. **다른 생성 경로를 추가하지 말 것.**
 *
 * 호스트 결합 필드(`hostId`·`tenantId`·`inventoryEpoch`·`hostIdentity`)는 **`host`
 * 인자에서 파생**한다. 호출자가 넘기게 두면 기록과 실제 접속 대상이 갈릴 수 있다.
 *
 * 세 가지를 강제한다:
 *
 * 1. **모양 확인** — 토큰이 객체 동일성이므로, 바이트가 고정되지 않은 값을 받으면
 *    이중 경계 전체가 무의미해진다. 동결의 주인은 `assemble` 이지만 다른 경로로 만든
 *    `Operation` 유사 객체가 들어오는 것은 여기서 막는다(R21-01·R21-02).
 * 2. **재-vet 금지** — `WeakMap.set` 은 덮어쓴다. 같은 객체를 다시 vet 하면 마지막이
 *    이겨서 승인 등급과 대상 호스트가 사후에 바뀐다(T6-04, 실측).
 * 3. **기록은 동결 사본** — 참조를 저장하면 호출자가 나중에 `decision` 을 바꾸는 것이
 *    조회 결과에 반영된다(실측).
 */
export function vet(op: Operation, host: ResolvedHost, input: VetInput): Vetted {
  const issue = frozenShapeIssue(op)
  if (issue !== undefined) {
    throw new SentinelError(
      'NOT_VETTED',
      `동결된 Operation 만 검증할 수 있다 (${issue}) — 검증 이후 바이트가 바뀌면 정책·감사가 본 것과 실행되는 것이 갈린다`,
    )
  }
  if (vetted.has(op)) {
    throw new SentinelError(
      'NOT_VETTED',
      '이미 검증된 Operation 을 다시 검증하려 했다 — 덮어쓰면 승인 등급과 대상 호스트가 사후에 바뀐다',
    )
  }
  vetted.set(
    op,
    Object.freeze({
      principal: Object.freeze({ ...input.principal }),
      decision: input.decision,
      policyEpoch: input.policyEpoch,
      hostId: host.config.id,
      tenantId: host.tenantId,
      inventoryEpoch: host.inventoryEpoch,
      hostIdentity: hostIdentityOf(host),
    }),
  )
  return op as Vetted
}

/**
 * 검증 기록을 꺼내면서 **실행 대상과의 결합**을 함께 검사한다.
 *
 * 1인자 오버로드를 두지 않는 것이 이 API 의 요점이다. 초판은 존재 확인만 했고,
 * 라운드19 P2-01 이 실측했듯 Task 8 어댑터는 반환값을 버렸다 — `VetRecord` 의
 * 범위 필드가 **설계상 죽은 필드**였다. `host` 를 필수 인자로 받으면 **호출자가
 * 검사를 건너뛸 방법 자체가 없다.**
 *
 * 검사 순서는 계약이다(테스트가 잠근다): 이름 결합 → 정체성 → 버전.
 * `policyEpoch` 은 여기서 보지 않는다 — 파이프라인이 자기 엔진의 epoch 과 대조한다.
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
  if (rec.hostIdentity !== hostIdentityOf(host)) {
    throw new SentinelError(
      'NOT_VETTED',
      '검증 시점과 접속 대상의 호스트 정체성이 다르다 — id 는 같지만 hostname·user·port·auth 중 무언가가 바뀌었다',
    )
  }
  if (rec.inventoryEpoch !== host.inventoryEpoch) {
    throw new SentinelError(
      'EPOCH_MISMATCH',
      '검증 시점 이후 호스트 인벤토리가 바뀌었다 — 다시 해석해야 한다',
    )
  }
  return rec
}
