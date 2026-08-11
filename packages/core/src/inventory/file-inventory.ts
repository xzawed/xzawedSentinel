import { epochOf } from '../config/load.js'
import type { SentinelConfig } from '../config/schema.js'
import { SentinelError } from '../errors.js'
import type { Principal } from '../principal.js'
import type { HostInventory, ResolvedHost } from './types.js'

/**
 * 해석 규칙 (스펙 §5-5):
 *  - Unicode **NFC** 정규화 후 바이트 정확 일치
 *  - 대소문자 폴딩 없음 · 부분 문자열 매칭 없음 · hostname 매칭 없음
 *
 * 레퍼런스 C1 은 정책용 해석기(정확 일치)와 연결용 해석기(부분 매칭)가 따로 있어
 * 결과가 갈렸고, 그래서 정책이 "그런 서버 없음 → 허용" 을 반환하는 동안 연결은 성공했다.
 *
 * **NFC 이지 NFKC 가 아니다.** NFKC 는 호환 분해라 전각·원문자·위첨자를 ASCII 로 접는다:
 * `'ｗｅｂ１'.normalize('NFKC') === 'web1'`. 그러면 서로 다른 문자열이 같은 호스트로
 * 해석되고, 그것이 정확히 C1 이 만든 결함 클래스다. NFC 는 그 접힘을 하지 않는다.
 *
 * 설정 단계(Task 3)가 **NFC 기준 id 중복을 이미 거부**했으므로, 여기서 만드는 색인에는
 * 같은 키로 두 호스트가 들어올 수 없다 — 뒤 항목이 앞을 조용히 덮어쓰는 경로가 없다.
 */
export function createFileInventory(cfg: SentinelConfig): HostInventory {
  const epoch = epochOf(cfg.hosts)
  // **Map 이어야 한다.** 평범한 객체를 색인으로 쓰면 `obj['__proto__']` 가
  // `Object.prototype` 을 돌려주고, 그 값이 HostConfig 인 척 파이프라인으로 흘러간다.
  const byId = new Map(cfg.hosts.map((h) => [h.id.normalize('NFC'), h]))

  return {
    epoch,

    resolve(principal: Principal, name: string): ResolvedHost {
      // 테넌트 불일치와 미등록 호스트가 **같은 오류**를 내야 한다 — 다른 오류를 내면
      // 다른 테넌트에 그 이름의 호스트가 있는지를 알려주게 된다.
      if (principal.tenantId !== cfg.tenantId) {
        throw new SentinelError('HOST_NOT_FOUND', `호스트를 찾을 수 없다: ${name}`)
      }
      const host = byId.get(name.normalize('NFC'))
      if (host === undefined) {
        throw new SentinelError('HOST_NOT_FOUND', `호스트를 찾을 수 없다: ${name}`)
      }
      return { config: host, tenantId: cfg.tenantId, inventoryEpoch: epoch }
    },

    list(principal: Principal) {
      // 복사본을 준다. 내부 배열을 그대로 넘기면 호출자가 인벤토리를 조용히 변조한다.
      return principal.tenantId === cfg.tenantId ? [...cfg.hosts] : []
    },
  }
}
