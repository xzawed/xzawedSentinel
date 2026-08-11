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
export function posixQuote(s: string): string {
  if (s.includes('\0')) {
    throw new SentinelError('UNQUOTABLE_ARG', 'NUL 바이트를 포함한 인자는 셸로 전달할 수 없다')
  }
  return `'${s.replaceAll("'", "'\\''")}'`
}

export function quoteArgv(argv: readonly string[]): string {
  return argv.map(posixQuote).join(' ')
}
