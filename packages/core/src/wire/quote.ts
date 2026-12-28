import { SentinelError } from '../errors.js'

/**
 * POSIX sh 작은따옴표 인용.
 *
 * 작은따옴표 구간에서는 `'` 를 제외한 모든 바이트가 리터럴이다. `'` 자체는
 * 구간 안에 넣을 수 없으므로 닫기-이스케이프-열기(`'\''`)로 표현한다.
 * 이 두 규칙만으로 NUL 을 제외한 모든 바이트열에 대해 전역적으로 정의된다.
 *
 * 역슬래시는 POSIX 에서는 그대로 둬도 되지만 `'"\\"'` 로 낸다(B-192). fish 는 작은따옴표 안의 역슬래시를 해석해
 * 인자 뒤에 붙인 명령이 돈다. 따옴표 없는 `\\` 로 내면 안 된다 — fish 3.1 까지는 그 뒤의 따옴표를 이스케이프로 읽어
 * 괄호 속을 실행한다(실측).
 *
 * 이 함수가 이 프로젝트의 보안 경계다 — SSH exec 요청은 argv 벡터가 아니라
 * 단일 문자열을 나르고(RFC 4254 §6.5), 원격 sshd 는 그것을 로그인 셸의 -c 로
 * 실행한다.
 *
 * **"argv 의미 보존이 이 인용의 정확성에만 의존한다" 고 읽으면 안 된다.** 초안 주석이
 * 그렇게 적었고 스펙 §4-1 이 그것을 "과장이다" 로 철회했다. 보증은 다섯 조건에 걸린다:
 *
 *   1. 이 인용기가 정확하다 (여기서 책임진다)
 *   2. 인자가 UTF-8 로 왕복 가능하다 (`assertWireEncodable` — NUL·고립 서로게이트 거부)
 *   3. 원격 로그인 셸이 POSIX sh 계열이다 (설정 스키마가 `posix-sh` 리터럴만 받는다;
 *      원격 셸을 프로브하지는 않으므로 잘못 적힌 설정은 막지 못한다 — 스펙 §9-10). csh 계열은 줄바꿈과 `!` 를
 *      담을 인용이 없다 — 줄바꿈이 든 인자를 자동 허용하지 않는 것은 그 피해를 줄일 뿐이다
 *   4. 원격 셸이 `argv[0]` 이나 `cd` 를 함수로 재정의하지 않는다 (통제 불가 — §9-17)
 *   5. `ForceCommand` · `authorized_keys command=` 가 없다 (통제 불가 — §9-2)
 *
 * 3~5 는 이 코드가 막을 수 없는 조건이고, 그래서 스펙 §9 에 한계로 공개돼 있다.
 */
/**
 * 고립 서로게이트 탐지.
 *
 * `u` 플래그 정규식은 코드포인트 단위로 동작한다. 올바르게 짝지어진 서로게이트 쌍은
 * 하나의 astral 코드포인트로 합쳐져 범주가 `Cs`가 아니므로 매칭되지 않고, 짝 없는
 * 서로게이트만 `\p{Surrogate}`에 걸린다. (`String.prototype.isWellFormed`는 ES2024라
 * `lib: ES2023`에서 타입이 없다 — 같은 판정을 lib 의존 없이 한다.)
 */
const LONE_SURROGATE = /\p{Surrogate}/u

const NUL_ISSUE = 'NUL 바이트를 포함한다'

/**
 * **와이어 정의역의 단일 서술 (라운드68 A1).**
 *
 * 던지지 않고 **사유를 반환**한다. 던지는 쪽(`assertWireEncodable`)과 **부팅 게이트**
 * (`config/schema.ts` 의 `pathUnderIssue`·`deadRuleIssue`)가 둘 다 이것을 태운다.
 *
 * 초판은 게이트가 `\p{Surrogate}` 정규식의 **자기 사본**을 갖고 있었다. 오늘 둘은 같은
 * 답을 주지만 그것은 **유지보수의 우연**이다 — 한쪽만 고쳐지는 순간 "부팅이 죽었다고
 * 판정한 규칙" 과 "와이어가 실제로 거부하는 값" 이 갈린다. 그 형태가 이 저장소가
 * 반복해서 잡고 있는 결함 클래스이고, `deadRuleIssue` 가 판정 근거를
 * `policy/rules.js` 에서 가져오는 것과 같은 이유다.
 */
export function wireEncodableIssue(s: string): string | undefined {
  if (s.includes('\0')) return NUL_ISSUE
  if (LONE_SURROGATE.test(s)) return '고립 서로게이트를 포함한다 — UTF-8 로 왕복할 수 없다'
  return undefined
}

/**
 * 와이어에 실을 수 없으면 던진다. 판정은 `wireEncodableIssue` 하나가 하고 여기는 문장만 고른다.
 *
 * 인용 여부와 무관한 검사이므로 `posixQuote` 안이 아니라 밖에 둔다 — `shell` 스크립트처럼
 * **인용하지 않고 원문 그대로 싣는 경로**도 같은 정의역을 지켜야 하기 때문이다.
 *
 * @param what 오류 메시지에 들어갈 대상 이름 (`'인자'` · `'스크립트'` …)
 */
export function assertWireEncodable(s: string, what: string): void {
  const issue = wireEncodableIssue(s)
  if (issue === undefined) return
  if (issue === NUL_ISSUE) {
    throw new SentinelError('UNQUOTABLE_ARG', `NUL 바이트를 포함한 ${what}는 셸로 전달할 수 없다`)
  }
  // JS 문자열은 UTF-16 이고 고립 서로게이트는 UTF-8 로 왕복하지 못한다 — Buffer 인코딩이
  // U+FFFD 로 조용히 바꿔 버린다. 그러면 정책·감사·grant 가 본 문자열과 원격이 받은
  // 바이트가 달라진다(보안 불변조건 8, 스펙 §4-1). 조용한 변조 대신 여기서 거부한다.
  throw new SentinelError(
    'UNQUOTABLE_ARG',
    `고립 서로게이트를 포함한 ${what}는 UTF-8 로 왕복할 수 없다 — 원격에 도달하는 바이트가 검사한 값과 달라진다`,
  )
}

export function posixQuote(s: string): string {
  assertWireEncodable(s, '인자')
  return `'${s.replace(/['\\]/gu, (c) => (c === "'" ? "'\\''" : `'"\\\\"'`))}'`
}

export function quoteArgv(argv: readonly string[]): string {
  return argv.map(posixQuote).join(' ')
}
