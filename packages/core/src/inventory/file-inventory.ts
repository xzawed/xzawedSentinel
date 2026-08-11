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
/** 오류 메시지에 실을 수 있는 이름의 최대 길이. */
const NAME_IN_MESSAGE_MAX = 64

/**
 * 모델이 보낸 이름을 오류 메시지에 실을 수 있게 만든다.
 *
 * 메시지는 감사·MCP 응답·stderr 로 나간다. 원문을 그대로 넣으면
 * **로그 라인 위조**(`"a\nb: 승인됨"`)와 **터미널 제어열 주입**(`\x1b[2J`)이 되고,
 * 10만 자 이름이 그대로 로그를 채운다(Grok 라운드11 M2).
 *
 * `JSON.stringify` 가 따옴표 + 제어문자 이스케이프를 한 번에 한다.
 */
function forMessage(name: string): string {
  // **코드포인트 단위로 자른다.** `String.prototype.slice` 는 UTF-16 코드유닛 단위라
  // 서로게이트 쌍 한가운데를 자른다 — `'x' + '😀'.repeat(32)`(65 코드유닛)를 64 에서
  // 자르면 반쪽 문자가 남는다. 라운드6 이 와이어에서 닫은 절단 클래스를 라운드11 의
  // 이 함수가 메시지 경로에 다시 들여왔다(Grok 라운드13 M1).
  //
  // `[...name]` 은 코드포인트로 순회하므로 쌍이 쪼개지지 않는다. (결합 문자·이모지
  // 시퀀스는 여전히 나뉠 수 있다 — 그건 표시 문제이지 문자열 손상이 아니다.)
  const points = [...name]
  const clipped =
    points.length > NAME_IN_MESSAGE_MAX
      ? `${points.slice(0, NAME_IN_MESSAGE_MAX).join('')}…`
      : name
  return JSON.stringify(clipped)
}

export function createFileInventory(cfg: SentinelConfig): HostInventory {
  const epoch = epochOf(cfg.hosts)

  // **동결한 복사본을 만든다.** 원래는 `cfg.hosts` 의 객체를 그대로 넘겼는데, 그러면
  // 호출자가 `resolve(...).config.auth.identityFile` 을 바꾸는 것만으로 인벤토리가
  // 영구 오염되고 이후 모든 연결이 그 키를 쓴다(Grok 라운드11 M1). `list()` 가 배열을
  // 복사해도 **요소가 같은 참조**라 소용이 없었다.
  //
  // vet 시점에 본 호스트와 execute 시점에 연결하는 호스트가 달라지는 것 — C1 과 같은
  // 클래스다. 복사본을 쓰는 이유는 입력 `cfg` 를 건드리지 않기 위해서고, 동결하는 이유는
  // 변조 시도가 strict mode 에서 **조용히 무시되지 않고 throw** 되게 하기 위해서다.
  const hosts: readonly HostConfigLike[] = cfg.hosts.map((h) =>
    Object.freeze({ ...h, auth: Object.freeze({ ...h.auth }) }),
  )

  // **Map 이어야 한다.** 평범한 객체를 색인으로 쓰면 `obj['__proto__']` 가
  // `Object.prototype` 을 돌려주고, 그 값이 HostConfig 인 척 파이프라인으로 흘러간다.
  const byId = new Map(hosts.map((h) => [h.id.normalize('NFC'), h]))

  return {
    epoch,

    resolve(principal: Principal, name: string): ResolvedHost {
      // 테넌트 불일치와 미등록 호스트가 **같은 오류**를 내야 한다 — 다른 오류를 내면
      // 다른 테넌트에 그 이름의 호스트가 있는지를 알려주게 된다. 같은 템플릿을 쓴다.
      if (principal.tenantId !== cfg.tenantId) {
        throw new SentinelError('HOST_NOT_FOUND', `호스트를 찾을 수 없다: ${forMessage(name)}`)
      }
      const host = byId.get(name.normalize('NFC'))
      if (host === undefined) {
        throw new SentinelError('HOST_NOT_FOUND', `호스트를 찾을 수 없다: ${forMessage(name)}`)
      }
      // **봉투도 동결한다.** config 만 동결하고 봉투를 열어 두면, Task 6/11 이
      // `resolved.inventoryEpoch === 현재 epoch` 로 신선도를 볼 때 호출자가 그 필드만
      // 바꿔 검사를 통과시킬 수 있다 — 검사가 무의미해진다(Grok 라운드13 M3).
      return Object.freeze({ config: host, tenantId: cfg.tenantId, inventoryEpoch: epoch })
    },

    list(principal: Principal) {
      // 배열도 복사한다 — 요소는 이미 동결돼 있다.
      return principal.tenantId === cfg.tenantId ? [...hosts] : []
    },
  }
}

/** `cfg.hosts` 의 원소 타입. zod 추론 타입을 그대로 쓰면 동결 후 `readonly` 가 어긋난다. */
type HostConfigLike = SentinelConfig['hosts'][number]
