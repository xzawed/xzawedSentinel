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
  /**
   * 저장소를 **읽었고** 이 호스트가 **정말 없다** (B-130 · 라운드79).
   *
   * ⚠ 예전에는 셋이 이 코드를 공유했다 — 미등록 · 저장소 못 읽음 · 기형 키.
   * 문안은 달랐지만 **자동화와 모델은 코드를 본다.** 이제 이것은 **`trust add`
   * 하면 풀리는 것 하나**만 뜻한다.
   */
  | 'HOST_KEY_UNKNOWN'
  | 'HOST_KEY_MISMATCH'
  /**
   * 신뢰 저장소를 **읽지 못했다** — 등록 여부를 **모른다** (B-130 F2 · 라운드79).
   *
   * ⚠ **미등록이 아니다.** 섞으면 운영자가 `trust add` 를 하게 되는데, 그것은
   * 손상된 상태 위에 새 키를 얹는 조치다. 고칠 것은 **파일이지 신뢰가 아니다.**
   *
   * ⚠ **재시도 가능이 아니다.** `APPROVAL_UNAVAILABLE`(사람이 없었다 → 나중에
   * 되기도 한다)과 **이름이 닮지 않게** `UNREADABLE` 로 짓는다 — 저장소를 못
   * 읽는 동안 이 호스트는 **하드 실패**이고 그게 불변조건 2 다. 자동 TOFU 로
   * 강등하는 경로를 만들지 마라.
   */
  | 'TRUST_STORE_UNREADABLE'
  /**
   * 호스트가 **해석할 수 없는 키 blob** 을 제시했다 (B-130 · 라운드79).
   *
   * ⚠ `SSH_CONNECT_FAILED` 로 접지 않는다 — 그 코드의 조치는 "에이전트·주소·
   * 방화벽을 고쳐라" 인데 **KEX 가 이미 바이트를 내놓은 뒤**다. 중간자가 쓰레기를
   * 보내는 것이 정확히 이 모양이고, 연결 문제로 읽으면 **재시도**가 된다.
   * ⚠ `HOST_KEY_UNKNOWN` 으로도 접지 않는다 — `trust add` 를 시키면 harvest 가
   * 그 blob 을 **다시 거부**해서 운영자가 두 번 헛돈다.
   * 지문은 **없다** — `parseKeyType` 이 실패한 뒤라 해시할 대상이 없다. 만들지 마라.
   */
  | 'HOST_KEY_MALFORMED'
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
