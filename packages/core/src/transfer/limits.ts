/**
 * **전송 상수 (설계 §10) — 설정이 아니다.**
 *
 * 운영자가 만지는 손잡이로 만들지 않는다. 값 하나하나가 아래 근거에 기대 서 있고, 설정으로 열면 그 근거가
 * 운영자의 선택에 달린다. 값을 바꾸는 diff 는 `transfer-ticket.test.ts` 의 상수 시험도 건드린다.
 */

/**
 * 64 MiB. 업로드는 한 번 읽은 버퍼를 메모리에 **통째로** 담으므로(설계 §3-2) 이 상한이 하중을 받는다 —
 * 넘는 것은 스트리밍이 필요한데 스트리밍은 "한 번 읽은 버퍼" 와 양립하지 않는다.
 */
export const MAX_TRANSFER_BYTES = 67_108_864

/**
 * 천장 정체 판정이 걷는 설정 디렉터리 **트리**의 항목 상한(설계 §4-4). 넘으면 그 전송을 `PATH_PROTECTED`
 * 로 거부한다 — 넓은 설정 디렉터리(예: 홈)가 조용히 느려지지 않고 크게 실패한다. 부팅 실패가 아니다.
 */
export const CEILING_MAX_ENTRIES = 4_096

/**
 * 모델이 주는 경로(원격 · 로컬)의 길이 상한, UTF-16 코드 유닛 기준.
 *
 * 툴 스키마의 `.max` 와 core 의 판정이 **이 하나를 같이 쓴다** — 리터럴을 두 군데 적으면 하나만 고쳐진다
 * (`MAX_TIMEOUT_MS` 와 같은 이유). 승인 화면의 `forApprovalDisplay` 는 4,000 코드포인트에서 자르고 그
 * 안내문이 "위 wireHash" 를 가리키는데 **전송 화면에는 `wireHash` 가 없다.** 잘린 경로를 승인하게 하지 않는다.
 */
export const MAX_TRANSFER_PATH_CHARS = 1_024

/** 한 요청에 싣는 바이트. ssh2 가 OpenSSH 로 보는 서버에서 둘로 나뉘지 않는 가장 큰 값이다(설계 §10). */
export const SFTP_CHUNK_BYTES = 260_096

/** 실패한 뒤 임시 파일을 지우는 데 쓰는 시간. 전송의 시한과 별개다 — 시한이 끝난 뒤에 도는 일이다. */
export const TRANSFER_CLEANUP_MS = 5_000

/**
 * 취소된 뒤의 정리 상한. 서버가 멈출 때도 진행 중이던 요청이 취소되는데, 그 프로세스는 1.5초 뒤에 끝난다(`cli.ts` 의
 * `SHUTDOWN_MS`). 그 안에 끝나야 `transfer.end` 와 남은 임시 이름이 감사에 남는다. 명령의 유예(`collect.ts`)와 같은 값이다.
 */
export const TRANSFER_ABORTED_CLEANUP_MS = 1_000

/** 프로세스 전체에서 동시에 도는 전송 수. 업로드는 승인을 기다리는 동안에도 버퍼를 쥔다 — 둘이면 최대 128 MiB 다. */
export const MAX_CONCURRENT_TRANSFERS = 2

/**
 * `randomBytes(TRANSFER_ID_BYTES)` 의 hex 32자가 `transferId` 다. 같은 디렉터리의 다른 전송과 임시 이름이 겹치지
 * 않을 만큼 길다 — 겹치면 `wx` 가 실패하고 폴백은 없다.
 *
 * ⚠ 크기 없는 `randomBytes()` 는 던진다. 반드시 이 상수를 넘긴다.
 */
export const TRANSFER_ID_BYTES = 16

/**
 * 원격 임시 파일 이름 `.sentinel-<transferId>.tmp` (설계 §10). **대상과 같은 디렉터리**에 만든다 — 같은
 * 파일시스템이라 rename 이 원자적이다.
 *
 * `transferId` 는 core 가 `TRANSFER_ID_BYTES` 로 만든 hex 다. 모델이 고른 문자열이 이 이름에 들어가지 않도록
 * 호출자가 지킨다 — 이 함수는 입력을 검사하지 않는다.
 */
export function tempNameOf(transferId: string): string {
  return `.sentinel-${transferId}.tmp`
}
