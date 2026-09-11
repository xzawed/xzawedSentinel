export type SentinelErrorCode =
  | 'CONFIG_INVALID'
  | 'HOST_NOT_FOUND'
  | 'SHELL_FAMILY_UNSUPPORTED'
  | 'EPOCH_MISMATCH'
  | 'UNQUOTABLE_ARG'
  | 'INVALID_ENV_KEY'
  | 'POLICY_DENIED'
  | 'APPROVAL_DENIED'
  | 'APPROVAL_UNAVAILABLE'
  | 'AUDIT_WRITE_FAILED'
  | 'NOT_VETTED'
  | 'HOST_KEY_UNKNOWN'
  | 'HOST_KEY_MISMATCH'
  | 'SSH_CONNECT_FAILED'
  | 'TIMEOUT'
  /** 요청의 `timeoutMs` 가 정의역 밖이다 (B-24). 설정의 `defaultTimeoutMs` 와 같은 범위다. */
  | 'TIMEOUT_OUT_OF_RANGE'
  | 'ABORTED'
  | 'TRANSFER_DISABLED'
  | 'PATH_OUTSIDE_ROOT'
  /**
   * 요청한 터널 자원이 `tunnels.allowOpen` 에 **없다** (B-113).
   *
   * ⚠ **에스컬레이션이 아니라 거부다** — 불변조건 4 둘째 문장이 말하는 **천장**이다.
   * allowlist 미스는 사람에게 묻지만 미등재 자원은 **승인해도 열 수 없으므로** 승인
   * 화면을 띄우지 않는다. 승인자 부재(`APPROVAL_UNAVAILABLE`)와 **구별해야** 운영자가
   * 무엇을 고쳐야 하는지 안다 — 전자는 설정, 후자는 사람이다.
   */
  | 'TUNNEL_NOT_ALLOWED'
  /**
   * 그 `tunnelId` 의 터널이 없다 — **또는 남의 것이다** (B-119).
   *
   * ⚠ **둘을 구별하지 않는 것이 요점이다.** 다르게 답하면 그 차이가 **열거 오라클**이
   * 되어 "이 id 는 존재한다" 를 알려 주고, 목록으로 얻은 id 가 곧 절단 도구가 된다.
   * 레지스트리도 같은 이유로 한 술어로 판정한다(`closeNow` 가 `false` 하나만 준다).
   */
  | 'TUNNEL_NOT_FOUND'
  /**
   * 우리 쪽 불변식이 깨졌다 — 사용자 입력이 아니라 **코드의 버그**다 (B-2).
   *
   * 코드 없는 bare `Error` 로 새면 파이프라인의 `SentinelError` 매핑과 감사
   * `securityEvent(e.code)` 가 둘 다 깨진다. 봉투 nonce 고갈이 첫 사용처이고,
   * 그 예외는 **execute 이후**에 던져진다는 것이 이 코드가 필요한 이유다.
   */
  | 'INTERNAL'

export class SentinelError extends Error {
  constructor(
    readonly code: SentinelErrorCode,
    message: string,
    readonly detail?: Record<string, unknown>,
  ) {
    super(message)
    this.name = 'SentinelError'
  }
}
