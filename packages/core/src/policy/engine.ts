import { epochOf } from '../config/load.js'
import type { SentinelConfig } from '../config/schema.js'
import type { ResolvedHost } from '../inventory/types.js'
import type { Principal } from '../principal.js'
import type { Intent } from '../types.js'
import { isAutoAllowed } from './allowlist.js'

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
  const epoch = epochOf(cfg.policy)
  return {
    epoch,
    evaluate(principal, _host, intent): Decision {
      // B-5. 이 분기는 A단계에서 **절대 발생하지 않는다** — principal 은 항상
      // localPrincipal(cfg.tenantId) 이다. 그래도 두는 이유는, 인자를 받고 버리는 것과
      // "발생하면 거부한다는 사실이 코드에 있는 것" 이 다르기 때문이다. 멀티테넌트가
      // 오는 날 "타입은 맞는데 격리는 없는" 코드가 조용히 통과하는 것을 막는다.
      //
      // **allowlist 검사보다 앞에 둔다.** 순서가 뒤집히면 다른 테넌트의 principal 이
      // auto-allow 되는 명령으로 통과한다 — 테스트가 그 순서를 잠근다.
      if (principal.tenantId !== cfg.tenantId) {
        return { kind: 'denied', reason: '테넌트가 일치하지 않는다' }
      }

      // `host` 인자는 B/C 단계 예고다 — 호스트별 정책이 생기면 여기서 쓴다.
      // 지금 쓰지 않는 것을 `_host` 로 명시해 "받고 버린다" 와 구별한다.
      // A단계에서 호스트 결합을 지키는 것은 `vetRecordOf(op, host)` 다.
      //
      // **`isAutoAllowed` 를 직접 부른다.** 여기에 인라인 매처를 쓰면 `cwd`·`env` 처리가
      // 두 곳으로 갈리고, 한쪽만 고쳐진다 — 이 저장소가 반복해서 잡고 있는 형태다.
      if (isAutoAllowed(cfg.policy.autoAllow, intent)) return { kind: 'allow' }

      // 매칭 실패는 거부가 아니라 에스컬레이션이다. A단계에는 Approver 가 없어
      // 파이프라인이 이것을 DENY 로 귀결시키지만, **그 판단은 정책 엔진이 하지 않는다** —
      // B단계에서 Approver 를 주입하면 정책 코드를 고치지 않고 승인이 켜진다.
      return {
        kind: 'needs-approval',
        reason:
          intent.kind === 'shell'
            ? '원시 셸 스크립트는 항상 승인 대상이다'
            : 'allowlist 에 매칭되는 규칙이 없다',
      }
    },
  }
}
