import { deepFreeze, epochOf } from '../config/load.js'
import type { SentinelConfig } from '../config/schema.js'
import type { ResolvedHost } from '../inventory/types.js'
import type { Principal } from '../principal.js'
import type { Intent } from '../types.js'
import { isAutoAllowed } from './allowlist.js'
import { hasNewline } from './rules.js'

export type Decision =
  | { readonly kind: 'allow' }
  | { readonly kind: 'needs-approval'; readonly reason: string }
  | { readonly kind: 'denied'; readonly reason: string }

export interface PolicyEngine {
  readonly epoch: string
  evaluate(principal: Principal, host: ResolvedHost, intent: Intent): Decision
}

/**
 * `epoch` 은 **`cfg.policy` 만의** 해시다 (스펙 §6-5).
 *
 * 무엇이 안 들어가는지가 중요하다 — `tenantId` · 호스트 정체성(hostname · user · auth ·
 * port) · `transfer` 가 바뀌어도 이 값은 그대로다(T6-05, 실측). 즉 **`policyEpoch` 만으로는
 * "검증 시점의 세계" 를 고정하지 못한다.**
 *
 * 그 축은 `vetRecordOf` 의 `inventoryEpoch` 결합이 담당한다. 여기서 epoch 을 넓히지
 * 않는 이유는 스펙이 정책 epoch 을 정책 내용의 해시로 규정했고, 넓히면 정책이 안 바뀌었는데
 * 승인 캐시가 무효화되기 때문이다. **두 epoch 이 각자 다른 축을 맡는다.**
 */
export function createPolicyEngine(cfg: SentinelConfig): PolicyEngine {
  /**
   * **정책과 테넌트를 생성 시점에 스냅샷한다 (R28-04, 라운드28).**
   *
   * 초판은 `epoch` 만 생성 시 한 번 해시하고 `cfg.tenantId` 와 `cfg.policy.autoAllow` 는
   * 판정할 때마다 원본을 읽었다. 그래서 **공표한 epoch 과 실제 집행되는 정책이 갈렸다**:
   *
   *     변조 전 판정             needs-approval
   *     autoAllow.push 후 판정    allow
   *     eng.epoch 그대로?         true      ← db6f0134… (실제 정책 해시는 24281af0…)
   *
   * epoch 은 승인 캐시(grant)의 무효화 키다. 정책이 넓어졌는데 epoch 이 그대로면
   * **옛 승인이 새 권한에 그대로 적용된다.** 감사가 본 세계와 실행된 세계가 갈리는 것 —
   * 불변조건 8이 와이어에 대해 막는 것과 같은 클래스이고, 여기서는 정책이 그 대상이다.
   *
   * `parseConfig` 가 이미 깊이 동결하므로 정상 경로에서는 변조가 던진다. 그래도 사본을
   * 뜨는 이유는 **팩토리가 호출자의 규율에 기대지 않기 위해서**다 — `createFileInventory`
   * 가 `hosts` 에 대해 이미 세운 선례다(라운드11 M1).
   *
   * `structuredClone` 이면 충분하다: 정책은 문자열·불리언·배열·객체뿐이고
   * (`argPattern` 도 `z.string()` 이다) 함수나 클래스 인스턴스가 없다.
   */
  const policy = deepFreeze(structuredClone(cfg.policy))
  const tenantId = cfg.tenantId
  const epoch = epochOf(policy)

  // 엔진 자신도 동결한다 — `eng.epoch = 'deadbeef'` 가 통과하면 감사에 남는 정책 epoch 을
  // 호출자가 고를 수 있다(실측). 타입을 먼저 붙이고 얼리는 이유는 `Object.freeze({…})` 를
  // 바로 return 하면 문맥 타입이 끊겨 `evaluate` 인자가 암묵 any 가 되기 때문이다(TS7006).
  const engine: PolicyEngine = {
    epoch,
    evaluate(principal, _host, intent): Decision {
      // B-5. 이 분기는 A단계에서 **절대 발생하지 않는다** — principal 은 항상
      // localPrincipal(cfg.tenantId) 이다. 그래도 두는 이유는, 인자를 받고 버리는 것과
      // "발생하면 거부한다는 사실이 코드에 있는 것" 이 다르기 때문이다. 멀티테넌트가
      // 오는 날 "타입은 맞는데 격리는 없는" 코드가 조용히 통과하는 것을 막는다.
      //
      // **allowlist 검사보다 앞에 둔다.** 순서가 뒤집히면 다른 테넌트의 principal 이
      // auto-allow 되는 명령으로 통과한다 — 테스트가 그 순서를 잠근다.
      if (principal.tenantId !== tenantId) {
        return { kind: 'denied', reason: '테넌트가 일치하지 않는다' }
      }

      // `host` 인자는 B/C 단계 예고다 — 호스트별 정책이 생기면 여기서 쓴다.
      // 지금 쓰지 않는 것을 `_host` 로 명시해 "받고 버린다" 와 구별한다.
      // A단계에서 호스트 결합을 지키는 것은 `vetRecordOf(op, host)` 다.
      //
      // **`isAutoAllowed` 를 직접 부른다.** 여기에 인라인 매처를 쓰면 `cwd`·`env` 처리가
      // 두 곳으로 갈리고, 한쪽만 고쳐진다 — 이 저장소가 반복해서 잡고 있는 형태다.
      if (isAutoAllowed(policy.autoAllow, intent)) return { kind: 'allow' }

      // 매칭 실패는 거부가 아니라 에스컬레이션이다. A단계에는 Approver 가 없어
      // 파이프라인이 이것을 DENY 로 귀결시키지만, **그 판단은 정책 엔진이 하지 않는다** —
      // B단계에서 Approver 를 주입하면 정책 코드를 고치지 않고 승인이 켜진다.
      return {
        kind: 'needs-approval',
        reason:
          intent.kind === 'shell'
            ? '원시 셸 스크립트는 항상 승인 대상이다'
            : intent.cwd !== undefined || intent.env !== undefined
              ? // 규칙에 맞는 명령도 여기로 온다(불변조건 5). 「맞는 규칙이 없다」 고 하면 승인자가 엉뚱한 곳을 본다.
                'cwd 나 env 를 지정한 요청은 항상 승인 대상이다'
              : intent.argv.some(hasNewline)
                ? '줄바꿈이 든 인자는 항상 승인 대상이다'
                : 'allowlist 에 매칭되는 규칙이 없다',
      }
    },
  }
  return Object.freeze(engine)
}
