import { epochOf } from '../config/load.js'
import type { SentinelConfig } from '../config/schema.js'
import { SentinelError } from '../errors.js'
import type { Principal } from '../principal.js'
import { deceptiveMatcher } from '../text/deceptive.js'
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
 *
 * **B-39 로 export 됐다.** 원격 출력에서 온 값이 개행 하나로 화면·로그를 위조하는 것을
 * 막는다 — 가짜 "승인됨" 줄을 심을 수 있다.
 *
 * ⚠ **승인 화면은 이 함수를 쓰지 않는다**(라운드80 실측). `approver/elicit.ts` 는
 * `approver/display.ts` 의 `forApprovalDisplay` 를 부른다 — **자르지 않고 안내문을
 * 남기는 다른 계약**이라 그쪽이 별도 함수인 이유도 그 파일이 적는다. 이 함수가 덮는 것은
 * 오류 메시지 · 감사 · stderr 다. 초판 주석은 소비자를 elicit 으로 적었고 **그것은 거짓이
 * 됐다** — 주석이 서술하는 방어는 그 자리에서 참인지 확인한다.
 */
export function forMessage(name: string, maxPoints = NAME_IN_MESSAGE_MAX): string {
  // **코드포인트 단위로 자른다.** `String.prototype.slice` 는 UTF-16 코드유닛 단위라
  // 서로게이트 쌍 한가운데를 자른다 — `'x' + '😀'.repeat(32)`(65 코드유닛)를 64 에서
  // 자르면 반쪽 문자가 남는다. 라운드6 이 와이어에서 닫은 절단 클래스를 라운드11 의
  // 이 함수가 메시지 경로에 다시 들여왔다(Grok 라운드13 M1).
  //
  // `[...name]` 은 코드포인트로 순회하므로 쌍이 쪼개지지 않는다. (결합 문자·이모지
  // 시퀀스는 여전히 나뉠 수 있다 — 그건 표시 문제이지 문자열 손상이 아니다.)
  const points = [...name]
  const clipped =
    points.length > maxPoints
      ? `${points.slice(0, maxPoints).join('')}…`
      : name
  // 위생은 `JSON.stringify` **뒤에** 한 번 더 훑는다 — 앞에서 하면 우리가 넣은 백슬래시를
  // stringify 가 다시 이스케이프해 `\\u202e` 가 된다.
  return JSON.stringify(clipped).replace(DECEPTIVE, escapeCodePoint)
}

/**
 * **`JSON.stringify` 는 C0 까지만 막는다 (R28-02, 라운드28).**
 *
 * 초판은 stringify 하나에 위생을 맡겼고 테스트는 개행과 ESC 만 봤다 — 둘 다 C0 라
 * 초록이었다. 실측하면 **17개 클래스 중 13개가 원문 그대로** 통과한다:
 *
 *     LF · CR · ESC · BEL             이스케이프됨   ← 기존 테스트가 보던 것
 *     DEL · C1 · BiDi · ZW · LS/PS    원문 통과      ← 아무도 안 봤다
 *
 * 이 메시지는 감사·MCP 응답·stderr 로 나가고, B-39 가 이 함수를 **승인 화면 위생의 본**
 * 으로 지목했다. 마지막 게이트가 사람의 눈이라면 그 눈을 속이는 코드포인트는 제어문자와
 * 같은 지위다 — BiDi 오버라이드는 `web1<RLO>gnp.exe` 를 `web1exe.png` 로 보이게 하고,
 * U+009B 는 8비트 CSI 라 터미널에서 `ESC[` 처럼 동작하며, zero-width 는 서로 다른 두
 * 이름을 눈에 같게 만든다.
 *
 * **손목록이 아니라 유니코드 속성으로 센다.** `Cc`(C0 · DEL · C1) · `Cf`(BiDi 제어 ·
 * zero-width · BOM · soft hyphen)에 줄 구분자 U+2028 · U+2029 를 더한다. 손으로 적은
 * 집합은 다음에 생기는 코드포인트를 놓치고, 이 저장소는 그 형태로 이미 무너졌다
 * (`RISKY_ARGV0` 누락 — Grok T5-02).
 *
 * ⚠ **정의는 이미 셋이다** — 여기 · `output/envelope.ts` · `approver/display.ts`.
 * 초판은 "여기 하나뿐" 이라 적고 그 결정을 **B-39 가 가졌다**고 했는데, B-39 는 닫혔고
 * 그 본문에 이 결정이 없었다(라운드80). **닫힌 항목을 결정처로 가리키지 마라.**
 *
 * **라운드80 판정**: 술어 하나만 공용 leaf 모듈로 빼고 **이스케이퍼 셋은 각자 남긴다** —
 * 소비처의 계약이 HTML 엔티티 · 백슬래시-u · JSON 으로 감싼 백슬래시-u 로 서로 다르다.
 * 추출과 `HostSchema` 배선은 [B-129] 가 진다(그 항목이 깨지는 네 가지를 적는다).
 */
const DECEPTIVE = deceptiveMatcher()

/**
 * **감사 레코드용 정제 (B-138).**
 *
 * `forMessage` 와 **같은 술어**(`DECEPTIVE`)를 쓰되 `JSON.stringify` 로 감싸지 않는다 —
 * 감사 레코드는 그 자체가 직렬화되므로 여기서 감싸면 따옴표가 두 겹이 된다. 술어를 이
 * 모듈에 두고 공유하는 이유는, 복사하면 **두 번째 해석기**가 되기 때문이다.
 *
 * 상한은 호출자가 정한다 — 지문(유계)과 라이브러리 원문(무계)은 다른 값이다.
 */
export function forAuditDetail(value: string, maxPoints: number): string {
  const points = [...value]
  const clipped = points.length > maxPoints ? `${points.slice(0, maxPoints).join('')}…` : value
  // **이스케이프 표기는 `escapeCodePoint` 하나가 갖는다** — 여기 다시 적으면 갈린다.
  return clipped.replace(DECEPTIVE, escapeCodePoint)
}

/** 지우지 않고 `\uXXXX` 로 남긴다 — 지우면 서로 다른 두 이름이 **같은 메시지**를 낸다. */
function escapeCodePoint(c: string): string {
  const n = c.codePointAt(0) ?? 0
  return n > 0xffff ? `\\u{${n.toString(16)}}` : `\\u${n.toString(16).padStart(4, '0')}`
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

  /**
   * **테넌트도 스냅샷한다 (R28-01, 라운드28).**
   *
   * 초판은 `hosts` 만 동결 복사하고 격리 술어인 `cfg.tenantId` 는 아래 세 곳에서 원본을
   * 라이브로 읽었다. 그래서 복사·동결이 지키려던 것이 그대로 뒤집혔다(실측):
   *
   *     cfg.tenantId = 'other'
   *     inv.list(otherPrincipal).length     0 → 1
   *     누출된 auth.identityFile             /home/u/.ssh/id_ed25519
   *     cfg.tenantId = '../evil' → 봉투 tenantId '../evil'   ← 스키마 TENANT_ID 우회
   *
   * 마지막 줄이 특히 나쁘다. `tenantId` 는 `trust/<tenantId>.json` 의 조각이 되므로
   * (스펙 §6-3) 스키마가 막은 값이 봉투를 타고 상태 경로로 들어간다 — B-27 이 소비 측
   * 이중 방어를 붙이기로 한 바로 그 자리다.
   */
  const tenantId = cfg.tenantId

  // 인벤토리 자신도 동결한다. `inv.epoch` 를 덮어쓰면 공표값과 봉투가 나르는
  // `inventoryEpoch`(클로저) 가 갈리고, Task 6/11 의 신선도 검사가 무의미해진다(실측).
  const inventory: HostInventory = {
    epoch,

    resolve(principal: Principal, name: string): ResolvedHost {
      // 테넌트 불일치와 미등록 호스트가 **같은 오류**를 내야 한다 — 다른 오류를 내면
      // 다른 테넌트에 그 이름의 호스트가 있는지를 알려주게 된다. 같은 템플릿을 쓴다.
      if (principal.tenantId !== tenantId) {
        throw new SentinelError('HOST_NOT_FOUND', `호스트를 찾을 수 없다: ${forMessage(name)}`)
      }
      const host = byId.get(name.normalize('NFC'))
      if (host === undefined) {
        throw new SentinelError('HOST_NOT_FOUND', `호스트를 찾을 수 없다: ${forMessage(name)}`)
      }
      // **봉투도 동결한다.** config 만 동결하고 봉투를 열어 두면, Task 6/11 이
      // `resolved.inventoryEpoch === 현재 epoch` 로 신선도를 볼 때 호출자가 그 필드만
      // 바꿔 검사를 통과시킬 수 있다 — 검사가 무의미해진다(Grok 라운드13 M3).
      return Object.freeze({ config: host, tenantId, inventoryEpoch: epoch })
    },

    list(principal: Principal) {
      // 배열도 복사한다 — 요소는 이미 동결돼 있다.
      return principal.tenantId === tenantId ? [...hosts] : []
    },
  }
  return Object.freeze(inventory)
}

/** `cfg.hosts` 의 원소 타입. zod 추론 타입을 그대로 쓰면 동결 후 `readonly` 가 어긋난다. */
type HostConfigLike = SentinelConfig['hosts'][number]
