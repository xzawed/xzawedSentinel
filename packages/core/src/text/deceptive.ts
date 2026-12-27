/**
 * **기만 코드포인트 술어 — 정의는 여기 하나다 (B-129 · 라운드80·82).**
 *
 * 이 집합은 세 곳에서 쓰인다. 셋의 **계약이 서로 다르다**:
 *
 *     output/envelope.ts        HTML 엔티티(`&#x…;`)로 이스케이프 — 모델이 보는 봉투
 *     inventory/file-inventory  백슬래시-u. `forMessage` 는 JSON 으로 감싸고
 *                               `forAuditDetail` 은 감싸지 않는다(감사가 이미 직렬화한다)
 *     approver/display.ts       JSON 으로 감싼 백슬래시-u. 자르지 않는다
 *
 * 그래서 **이스케이퍼는 합치지 않는다** — 합치면 봉투의 표기 계약이 깨지고 그 테스트가
 * 그것을 잠그고 있다. 공유하는 것은 **집합**이지 표현이 아니다(라운드80 결정).
 *
 * ⚠ **`/g` 정규식을 공유하지 마라.** `lastIndex` 가 호출자 사이로 샌다 — 실측:
 * 같은 문자열에 `.test()` 를 두 번 하면 `true` 다음 `false` 다. 그래서 술어는
 * 플래그 없는 사본을 쓰고, 이스케이퍼는 `deceptiveMatcher()` 로 **자기 사본**을 받는다.
 *
 * ⚠ **`\u2028`·`\u2029` 는 `\p{Cf}` 가 아니다** — 각각 `Zl`·`Zp` 다(실측). 줄을 끊는
 * 것은 화면 위조의 핵심이므로 명시적으로 더한다.
 *
 * ⚠ **NFKC 가 아니다.** 이 파일은 정규화를 하지 않는다 — 전각·합자를 접으면 서로 다른
 * 두 이름이 한 슬롯에 들어간다(레퍼런스 C1). 정규화의 주인은 `config/schema.ts` 의
 * `canonicalHostId` 이고 `resolver-singleton.test.ts` 의 가드가 그 자리를 지킨다.
 *
 * 이 모듈은 **아무것도 import 하지 않는다** — 설정 게이트·인벤토리·봉투가 전부 쓰므로
 * 무엇이든 끌어오면 순환이 된다(`schema → inventory → load → schema` 가 이미 있다).
 */

/**
 * `Cc`(C0 · DEL · C1) · `Cf`(BiDi 제어 · zero-width · BOM · soft hyphen) + 줄 구분자 + 그려지지 않는 글자.
 *
 * 마지막 것은 `Default_Ignorable_Code_Point` 다 — 한글 채움(U+3164) · 변이 선택자(U+FE0F)처럼 분류는 글자나 결합
 * 문자인데 화면에는 아무것도 없다. 빈 점자 U+2800 은 거기 없어서 따로 더한다. `Cf` 를 지우지 않는 까닭은 아랍 수 기호처럼
 * 한쪽에만 있는 것이 있어서다.
 *
 * ⚠ **U+FE0F 가 붙은 이모지(하트 · 경고 표시)도 문다.** 설정과 전송 경로는 그것을 거부한다 — 있는 이름과 없는 이름이
 * 눈에 같고, IDNA 는 그것을 지워 두 `hostname` 을 한 곳으로 보낸다. 나머지 소비처는 이스케이프로 보일 뿐이다.
 * 원격 출력의 **본문**은 이 술어를 지나지 않는다.
 *
 * **손목록이 아니라 유니코드 속성으로 센다** — 손으로 적은 집합은 다음에 생기는
 * 코드포인트를 놓치고, 이 저장소는 그 형태로 이미 무너졌다(`RISKY_ARGV0` 누락).
 */
/**
 * 정규식 **리터럴**이다 — 소스를 문자열로 적으면 백슬래시가 한 겹 더 필요하고,
 * 그것을 틀리면 술어가 `p` 같은 평범한 글자를 문다(실측: 정상 설정 261건이 거부됐다).
 */
const PREDICATE = /[\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}\u2028\u2029\u2800]/u

/** 소비처가 자기 사본을 만들 때 쓰는 소스. **진실원은 위 리터럴 하나다.** */
export const DECEPTIVE_SOURCE = PREDICATE.source

/** 이 문자열에 기만 코드포인트가 있는가. **판정용**이고 이스케이프는 하지 않는다. */
export function hasDeceptive(value: string): boolean {
  return PREDICATE.test(value)
}

/**
 * 이스케이퍼용 `/gu` 사본을 **새로** 만든다.
 *
 * 호출마다 새 객체인 것이 요점이다 — 모듈 하나를 공유하면 `lastIndex` 가 섞인다.
 * 소비처는 이것을 모듈 레벨에서 한 번 받아 자기 상수로 쓴다.
 */
export function deceptiveMatcher(): RegExp {
  return new RegExp(DECEPTIVE_SOURCE, 'gu')
}
