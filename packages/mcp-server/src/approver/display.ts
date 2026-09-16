/**
 * **승인 화면 전용 표시 헬퍼 (F1, whole-branch 리뷰).**
 *
 * `core` 의 `forMessage`(`packages/core/src/inventory/file-inventory.ts`)는 64
 * 코드포인트에서 자른다 — 오류 메시지에 실리는 호스트 이름 같은 값을 위한 상한이다.
 * `elicit.ts` 는 `script`·`argvCanonical`·`reason` 을 그 함수에 그대로 태웠는데,
 * `ssh_exec_shell` 은 **항상 승인** 경로라서 64자 넘는 스크립트는 사람이 **보지 못한
 * 꼬리**를 승인하게 된다 — 승인 화면은 `forMessage` 가 겨냥한 계약과 다르다.
 *
 * 그래서 이 파일은 승인 화면만을 위한 별도 정책을 갖는다:
 *   - 위생(제어문자·BiDi·zero-width 무력화)은 `forMessage` 와 같은 집합을 쓴다
 *     (라운드28 R28-02 가 세운 `\p{Cc}\p{Cf}` + 줄 구분자 — 손목록이 아니라
 *     유니코드 속성으로 센다).
 *   - **64자에서 자르지 않는다.**
 *   - 4000 코드포인트(관대한 상한)를 넘을 때만 자르고, 그때는 **잘렸다는 사실 · 원래
 *     길이 · 위에 실제로 표시된 `wireHash` 값으로 전체를 식별할 수 있다는 것**을
 *     화면에 명시한다 — 조용한 절단을 만들지 않는다.
 *
 *     **Grok 라운드48 (HIGH) 이전에는** 이 안내문이 "wireHash 로 식별된다" 고만
 *     말했는데, `elicit.ts` 는 `req.wireHash` 를 화면 어디에도 렌더링하지 않았다 —
 *     안내문이 가리키는 대상이 존재하지 않았다. 지금은 `elicit.ts` 가 메시지 맨 위에
 *     `wireHash` 를 항상 싣고(호출부 계약), 이 안내문은 "위" 라는 말로 **실제로 그
 *     자리에 있는 값**을 가리킨다 — `forApprovalDisplay` 를 이 계약 밖에서 단독으로
 *     쓰면 그 말이 거짓이 된다는 뜻이므로, 반드시 `elicit.ts` 의 메시지 조립 안에서만
 *     쓴다.
 *
 * `forMessage` 자체은 건드리지 않는다 — 다른 호출부(`file-inventory.ts` 의
 * `HOST_NOT_FOUND` 메시지 등)는 64자 상한에 기대고 있다.
 */

import { deceptiveMatcher } from '@sentinel-ssh/core'

const DISPLAY_MAX = 4000

/** `forMessage`(라운드28 R28-02)와 같은 집합. **세 번째 복제다**
 * (`output/envelope.ts` 의 `DECEPTIVE` 가 두 번째).
 *
 * **라운드80 이 이 배치를 정했다**: 이스케이퍼는 각자 남기고 **술어만** 공용으로 뺀다.
 * 소비처의 계약이 다르기 때문이다 — 여기와 `forMessage` 는 JSON 으로 감싼 백슬래시-u,
 * `forAuditDetail` 은 감싸지 않은 백슬래시-u, 봉투는 HTML 엔티티다. **통째로 합치면
 * 봉투의 표기 계약이 깨진다**(그 테스트가 잠그고 있다). 추출은 [B-129] 가 진다. */
const DECEPTIVE = deceptiveMatcher()

function escapeCodePoint(c: string): string {
  const n = c.codePointAt(0) ?? 0
  return n > 0xffff ? `\\u{${n.toString(16)}}` : `\\u${n.toString(16).padStart(4, '0')}`
}

/**
 * 승인 화면에 실을 값을 위생 처리한다. **절대 조용히 자르지 않는다** — 자를 때는
 * 그 사실과 원래 길이를 텍스트에 남긴다.
 */
export function forApprovalDisplay(value: string): string {
  // `forMessage` 와 같은 이유로 코드포인트 단위로 센다 — UTF-16 코드유닛 단위 슬라이스는
  // 서로게이트 쌍 한가운데를 자른다.
  const points = [...value]
  const overLimit = points.length > DISPLAY_MAX
  const shown = overLimit ? points.slice(0, DISPLAY_MAX).join('') : value
  // 위생은 `JSON.stringify` 뒤에 한 번 더 훑는다 — 앞에서 하면 우리가 넣은 백슬래시를
  // stringify 가 다시 이스케이프한다.
  const sanitized = JSON.stringify(shown).replace(DECEPTIVE, escapeCodePoint)
  if (!overLimit) return sanitized
  return (
    `${sanitized} …[전체 ${String(points.length)}자 중 ${String(DISPLAY_MAX)}자만 표시 — ` +
    `잘림. 전체 바이트는 위 wireHash 로 식별된다]`
  )
}
