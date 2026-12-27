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
  /**
   * 동시에 다루는 수가 상한에 닿았다 — 종류마다 따로 센다(`in-flight.ts`). 묻지도 실행하지도 않았다.
   * **모델이 고친다** — 하나가 끝난 뒤 다시 보낸다. 무엇이 찼는지는 문장이 말한다.
   */
  | 'TOO_MANY_IN_FLIGHT'
  | 'TRANSFER_DISABLED'
  | 'PATH_OUTSIDE_ROOT'
  /**
   * 경로가 **어휘 판정을 통과하지 못했다** (설계 §4-1 · §4-2). 원격이면 정규형 절대 경로가 아니고, 로컬이면 루트
   * 기준 상대 경로의 조각 규칙을 어긴다. 다운로드할 **로컬 디렉터리가 없을 때도** 이 코드다 — 디렉터리를
   * 만들어 주지 않는다.
   *
   * **모델이 고친다** — 쓰임을 바로잡아 다시 보낸다. 루트 밖(`PATH_OUTSIDE_ROOT`)이나 천장(`PATH_PROTECTED`)과
   * 다르다: 이쪽은 "경로가 잘못 쓰였다" 다.
   */
  | 'PATH_INVALID'
  /**
   * 로컬 경로가 **천장**에 닿는다 — 설정 디렉터리 전체(상태 · 감사 · 신뢰 저장소 포함)와 설정된 모든
   * `identityFile` (설계 §4-4). 정체 판정이 걷는 설정 디렉터리 트리가 `CEILING_MAX_ENTRIES` 를 넘어 판정을
   * 못 할 때도 이 코드다 — 크게 실패하는 쪽이 조용히 느려지는 쪽보다 낫다.
   *
   * ⚠ **승인으로 열리지 않는다** — 화면을 띄우지 않고 `security` 레코드만 남긴다.
   *
   * **누가 고치나는 둘로 갈린다.** 경로나 열린 파일의 정체가 천장에 닿았으면 **모델이 다른 파일이나 이름을 고른다.**
   * 천장을 **판정할 수 없었으면** — 트리 상한 초과 · 설정 디렉터리나 `identityFile` 을 풀거나 읽지 못함 · 설정한
   * `identityFile` 이 대상 없는 링크이거나 그 이름을 볼 수 없음(다운로드만 거부한다) · 다운로드가 만든 것이 천장에서 보였는데
   * 그것인지 확인할 수 없음 · 만든 것이 없는 `identityFile` 자리에 있음 — **운영자만** 고친다(설정 디렉터리를 줄인다 · 경로와
   * 권한을 고친다 · 키 링크를 고치거나 지운다 · `localLeft` 를 확인하고 치운다). 모델이 다시 불러도 같은 답이다.
   * 그래서 이쪽은 `detail.operator` 에 까닭의 이름을 싣고, 통보기가 그것을 보고 운영자에게 알린다.
   */
  | 'PATH_PROTECTED'
  /**
   * 파일이 전송 상한(`MAX_TRANSFER_BYTES`)을 **넘는다** (설계 §10). 읽기 전 `fstat` 이 넘는 경우와 읽는 중에
   * 자라 넘는 경우 둘 다다 — 후자는 놓지도 만들지도 않는다.
   *
   * 상한은 상수라 설정으로 올릴 수 없다. **모델이 파일을 나눈다.**
   */
  | 'TRANSFER_TOO_LARGE'
  /**
   * 다운로드의 **로컬 대상 이름이 이미 있다** — 파일 · 정션 · 하드 링크를 가리지 않는다 (설계 §3-4).
   *
   * 다운로드는 `wx` 로 **새 파일만** 만든다. 있는 이름을 덮지도 지우지도 않는다. **모델이 새 이름을 고른다** —
   * 있는 파일을 치우는 것은 사람의 일이다.
   */
  | 'TRANSFER_TARGET_EXISTS'
  /**
   * 전송의 **원본 또는 원격 대상이 일반 파일이 아니다** (설계 §9). 로컬 업로드 원본이 디렉터리 · 장치이거나
   * `nlink` ≠ 1 인 하드 링크일 때, 그리고 원격 대상(또는 다운로드 원본)이 디렉터리 · 링크 · 장치일 때다.
   *
   * `nlink` 규칙은 천장만이 아니라 **루트 밖의 모든 파일**의 하드 링크를 막는다(설계 §4-4). 쓰기 전에 거부하므로
   * 원격에 임시 파일이 남지 않는다. **모델이 일반 파일을 가리킨다.**
   */
  | 'TRANSFER_SOURCE_INVALID'
  /**
   * 서버가 전송에 필요한 SFTP 능력을 **갖고 있지 않다** — SFTP 서브시스템이 없거나 `posix-rename@openssh.com`
   * 확장이 없다(설계 §3-3). 판정은 **첫 쓰기 전**이라 원격에 아무것도 만들지 않았다. 폴백은 없다.
   *
   * ⚠ **운영자가 서버를 고쳐야 풀린다** — 모델의 재시도로는 안 풀리므로 운영자에게 알려야 하는 코드다.
   */
  | 'SFTP_UNSUPPORTED'
  /**
   * 전송이 **도중에 틀어졌다** — 원격 단계(`realpath` 의 원격 중간 디렉터리 없음 · 쓰기 · rename 등 — 설계 §9)이거나, 다운로드한
   * 바이트를 로컬 새 파일에 놓는 단계(`stage: 'local'` — 만들지 못함 · 쓰기 · 닫기 실패 · 만든 뒤의 판정 실패)다. 연결과
   * 호스트키 실패는 `SSH_CONNECT_FAILED` · `HOST_KEY_*` 로 따로 간다.
   *
   * 어느 단계였는지는 `transfer.end` 의 `stage` 가 말한다. 재시도는 없다 — 모델이 다시 부르면 **새 전송**이다.
   * **누가 고치나는 단계가 말한다** — 원격 디렉터리가 없으면 모델이 경로를 고치고, 디스크 · 권한 · 서버는 운영자다.
   * 로컬에 남긴 이름(`localLeft`)은 사람이 치운다(모델이 고른 이름으로 지우지 않는다 — 설계 §3-4).
   */
  | 'TRANSFER_FAILED'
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
