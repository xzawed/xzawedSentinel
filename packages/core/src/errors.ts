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
