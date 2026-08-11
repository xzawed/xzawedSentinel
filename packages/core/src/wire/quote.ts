import { SentinelError } from '../errors.js'

/**
 * POSIX sh 작은따옴표 인용.
 *
 * 작은따옴표 구간에서는 `'` 를 제외한 모든 바이트가 리터럴이다. `'` 자체는
 * 구간 안에 넣을 수 없으므로 닫기-이스케이프-열기(`'\''`)로 표현한다.
 * 이 두 규칙만으로 NUL 을 제외한 모든 바이트열에 대해 전역적으로 정의된다.
 *
 * 이 함수가 이 프로젝트의 보안 경계다 — SSH exec 요청은 argv 벡터가 아니라
 * 단일 문자열을 나르고(RFC 4254 §6.5), 원격 sshd 는 그것을 로그인 셸의 -c 로
 * 실행한다. argv 의미 보존은 이 인용의 정확성에만 의존한다.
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

/**
 * "와이어를 건널 수 없는 문자열"의 **단일 정의**.
 *
 * 인용 여부와 무관한 검사이므로 `posixQuote` 안이 아니라 밖에 둔다 — `shell` 스크립트처럼
 * **인용하지 않고 원문 그대로 싣는 경로**도 같은 정의역을 지켜야 하기 때문이다. 정의가
 * 두 군데로 갈라지면 한쪽만 고쳐지고, 그게 이 프로젝트가 반복해서 잡고 있는 결함 클래스다.
 *
 * @param what 오류 메시지에 들어갈 대상 이름 (`'인자'` · `'스크립트'` …)
 */
export function assertWireEncodable(s: string, what: string): void {
  if (s.includes('\0')) {
    throw new SentinelError('UNQUOTABLE_ARG', `NUL 바이트를 포함한 ${what}는 셸로 전달할 수 없다`)
  }
  // JS 문자열은 UTF-16 이고 고립 서로게이트는 UTF-8 로 왕복하지 못한다 — Buffer 인코딩이
  // U+FFFD 로 조용히 바꿔 버린다. 그러면 정책·감사·grant 가 본 문자열과 원격이 받은
  // 바이트가 달라진다(보안 불변조건 8, 스펙 §4-1). 조용한 변조 대신 여기서 거부한다.
  if (LONE_SURROGATE.test(s)) {
    throw new SentinelError(
      'UNQUOTABLE_ARG',
      `고립 서로게이트를 포함한 ${what}는 UTF-8 로 왕복할 수 없다 — 원격에 도달하는 바이트가 검사한 값과 달라진다`,
    )
  }
}

export function posixQuote(s: string): string {
  assertWireEncodable(s, '인자')
  return `'${s.replaceAll("'", "'\\''")}'`
}

export function quoteArgv(argv: readonly string[]): string {
  return argv.map(posixQuote).join(' ')
}
