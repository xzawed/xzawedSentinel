import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { canonicalJson } from '../config/load.js'
import { isValidTenantId } from '../config/schema.js'
import { SentinelError } from '../errors.js'
import { auditFilesOf } from './files.js'
import { redact } from './redact.js'

export type Clock = () => Date

/**
 * **`begin` 은 와이어 텍스트를 싣지 않는다 (B-33 · 라운드33 권고).**
 *
 * `wire.text` 는 `PGPASSWORD='hunter2' 'psql'` 을 담고, `redact()` 는 객체 키를 보므로
 * **문자열 안에 닿지 못한다.** `env` 는 모델이 채우는 값이라 운영자 정직 가정 밖이다.
 *
 * 그래서 무엇을 남기는가. 라운드33이 세 가지를 짚었다:
 *
 * - `wireHash` **하나로는 부족하다.** 원본 intent 가 없는 감사자는 그 해시로 아무것도
 *   복원하지 못한다. 다만 불변조건 8의 집행점은 **동결된 `Operation` 과 어댑터**이지
 *   디스크의 해시가 아니므로, 로그는 "커밋먼트 + 사람이 읽을 재료" 면 된다.
 * - `argvCanonical` **만으로도 부족하다.** `kind:'shell'` 은 argv 가 비어 있고
 *   **스크립트가 곧 와이어**다 — argv 만 남기면 명령이 통째로 증발한다.
 * - `argvCanonical` **도 샌다.** `curl -H 'Authorization: Bearer …'` ·
 *   `psql postgresql://u:hunter2@…` 는 인자에 비밀이 있다. 이것은 감사 설계로 못 막고
 *   **툴 스키마가 비밀을 `env` 로만 받게 미는 것**이 처방이다. IR 비용으로 문서화한다.
 */
/**
 * **터널 open 을 허가한 것 — 판별 유니온이다 (B-121 · 라운드56 A4·A5).**
 *
 * 초판은 `grantId: string` **필수**였다. 그러면 운영자가 `once` 를 골라도 구현자에게
 * 가장 싼 길이 **민트**가 된다 — 필드를 채워야 하니까. 그리고 그것은 **한 번만
 * 승인했는데 창이 열리는** 것이다. 타입이 구현을 그쪽으로 떠민 셈이다.
 *
 * **`grantId?: string` 로 두지 않았다.** optional 이면 증적을 읽는 사람이 *"한 번짜리
 * 승인이었다"* 와 *"버그로 빠졌다"* 를 **구별할 수 없다.** 터널은 명령이 없어 증적이
 * 곧 전부이므로(설계 §2-1) 그 모호함을 살 수 없다.
 */
export type TunnelGrantRef =
  /**
   * 세션 창이 허가했다. 이 창이 살아 있는 동안 같은 자원은 다시 묻지 않는다.
   * `minted` 면 이 open 에서 사람이 창을 열었고, 아니면 묻지 않고 탔다.
   */
  | { readonly kind: 'session'; readonly id: string; readonly minted: boolean }
  /** 이번 한 번만 허가했다. **남긴 창이 없다** — 다음 open 은 다시 묻는다. */
  | { readonly kind: 'once' }

/**
 * **전송이 어디서 끝났는가 — `transfer.end` 의 `stage` (설계 §7 · §9).**
 *
 * 값의 순서가 원격 전송의 순서다: 연결 → SFTP 시작 · 확장 확인 → `realpath` → 포함 판정 → 원격 열기 → 쓰기 →
 * rename. `local` 은 원격 밖(다운로드의 로컬 파일 생성)에서 끝난 경우다.
 */
export type TransferStage =
  | 'connect'
  | 'sftp'
  | 'realpath'
  | 'contain'
  | 'open'
  | 'write'
  | 'rename'
  | 'local'

export type AuditEvent =
  | {
      readonly type: 'begin'
      readonly principalId: string
      readonly tenantId: string
      readonly hostId: string
      /** `exec` 와 `shell` 은 같은 `wire.text` 를 가질 수 있다 — 구분이 레코드에 있어야 한다. */
      readonly sourceKind: 'exec' | 'shell'
      /** `exec` 의 인자. `shell` 이면 빈 배열이다. */
      readonly argvCanonical: readonly string[]
      /** `shell` 의 원문 스크립트. `exec` 이면 생략된다. */
      readonly script?: string
      readonly cwd: string | null
      /** **이름만.** 값은 절대 싣지 않는다 (B-33). */
      readonly envKeys: readonly string[]
      readonly wireHash: string
      readonly decision: 'allow' | 'approved'
      readonly policyEpoch: string
      readonly inventoryEpoch: string
      /**
       * 승인 1회에 실행 N회가 체인에서 보여야 한다. `decision: 'approved'` 만으로는
       * **민트와 탑승이 구별되지 않아** 감사가 "사람이 N번 승인했다" 로 읽힌다.
       */
      readonly grantId?: string
      readonly grantUse?: number
      readonly viaGrant?: boolean
      /**
       * **F5 (whole-branch 리뷰, Important) — 민트 사건 자체의 기록.**
       *
       * 스펙 §7: "승인 사건(민트) 자체도 레코드로 남긴다: 누가 · 어느 호스트 · TTL ·
       * 그때의 `recentTaints`." 누가/어느 호스트는 이미 위 `principalId`/`hostId` 가
       * 있다 — 이 둘이 없으면 감사자는 창이 **얼마나 넓게** 열렸는지(`grantTtlMs`),
       * 그리고 그 창이 **오염된 출력을 읽은 직후**(`mintTaintIds`) 열렸는지를 사후에
       * 복원할 수 없다. §12.2 는 창 안에서 taint 경고가 침묵하는 것의 유일한 완화가
       * 승인 화면과 이 감사 기록이라고 적는다.
       *
       * **민트일 때만 있다** — `grantId`/`grantUse`/`viaGrant` 와 달리 `viaGrant:
       * true`(탑승) 레코드에는 이 둘이 없다. 탑승에 실으면 "이 실행이 창을 열었다"
       * 로 읽혀 민트와 탑승의 구별이 다시 흐려진다.
       */
      readonly grantTtlMs?: number
      readonly mintTaintIds?: readonly string[]
    }
  | {
      readonly type: 'end'
      /** R33-01. 없으면 이 레코드가 **아무 체인에나** 꽂힌다. */
      readonly tenantId: string
      /** 어느 `begin` 의 결말인가. `wireHash` 만으로는 같은 명령의 두 실행이 구분되지 않는다. */
      readonly beginSeq: number
      readonly wireHash: string
      readonly exitCode: number | null
      readonly exitSignal: string | null
      /**
       * 라운드44 S44-02. 없을 때 **모델은 코어덤프를 보는데 증적은 못 봤다** —
       * `structuredContent` 에는 실리고 여기엔 없었다. 두 싱크가 같은 실행을 다르게 기록한다.
       */
      readonly coreDumped?: boolean
      readonly bytesRaw: number
      readonly bytesReturned: number
      readonly truncated: boolean
      readonly timedOut: boolean
      /** 종료 코드도 신호도 없이 닫혔다 — 끝났는지 모른다(B-167). 참일 때만 있다. */
      readonly noExitStatus?: true
      /** 출력이 오는 도중 끊겼다 — 바이트 수는 받은 만큼이다(B-191). 참일 때만 있다. */
      readonly outputCut?: true
      readonly taintId: string | null
      /**
       * 실행 이후 예외로 결말을 모른 채 닫힌 레코드 (B-2 · 라운드19 R19-01).
       * 정상 경로에서는 생략된다 — `exitCode: null` 만으로는 "신호로 죽었다" 와
       * 구별되지 않으므로 별도 필드가 필요하다.
       */
      readonly auditIncomplete?: true
      /** `auditIncomplete` 일 때의 `SentinelErrorCode` 또는 `'UNKNOWN'`. */
      readonly error?: string
      /**
       * **왜 그렇게 끝났는지의 유계 증적 (B-138 · 라운드75).**
       *
       * `error` 는 코드 하나뿐이라 `HOST_KEY_MISMATCH` 가 나도 **어떤 키가
       * 제시됐는지** 복원할 수 없었다 — 중간자일 수 있는 사건인데 그렇다.
       *
       * ⚠ **값은 문자열만이고 키는 화이트리스트다**(`pipeline.ts` 의 `END_DETAIL_KEYS`).
       * 원격이 고른 바이트가 증적에 무한정 들어가면 꼬리 캐시 창(64KiB)을 넘겨
       * 전체 재독을 강제한다. 그리고 **빈 객체는 쓰지 않는다** — `canonicalJson` 은
       * `undefined` 는 지우지만 `{}` 는 남겨 새 레코드의 해시를 이유 없이 바꾼다(실측).
       *
       * 기존 줄에는 이 키가 없고 `canonicalJson` 이 없는 키를 만들어 내지 않으므로
       * **기존 체인·앵커·바이트 동일성 검사에 영향이 없다**(실측으로 확인).
       */
      readonly detail?: Record<string, string>
    }
  | {
      readonly type: 'security'
      readonly principalId: string
      readonly tenantId: string
      readonly code: string
      readonly detail?: Record<string, unknown>
    }
  /**
   * **터널 수명주기 — `begin`/`end` 를 재사용하지 않는다 (B-114 · 라운드53 A4).**
   *
   * `begin` 을 빈 `argvCanonical`·가짜 `wireHash` 로 채워 `sourceKind` 만 넓히면 타입은
   * 통과하고 exec 테스트도 초록인데 **증적이 가짜 exec 를 말한다.** 터널에는 명령이
   * 없으므로 다른 타입이어야 한다.
   *
   * **`open` 은 `begin` 과 같은 fail-closed 다**(불변조건 1, 2026-09-11 소유자 결정) —
   * 이 레코드의 append 가 실패하면 `forwardOut` 도 리스너도 열지 않는다.
   */
  | {
      readonly type: 'tunnel.open'
      readonly principalId: string
      readonly tenantId: string
      readonly hostId: string
      /** **설정에서 온 동결 값**이다. 툴 인자가 아니다(설계 §4-1). */
      readonly remoteHost: string
      readonly remotePort: number
      readonly tunnelId: string
      /** **무엇이 이 open 을 허가했는가.** 아래 `TunnelGrantRef` 주석이 이유를 갖는다. */
      readonly grant: TunnelGrantRef
    }
  /**
   * 배정된 로컬 포트. **`open` 이 아니라 여기 있는 이유는 순서다** — `open` 이 포트를
   * 요구하면 `listen` 이 append 보다 앞서고, append 가 실패하는 시점에 **리스너가 이미
   * 묶여 있다**(라운드53 A4). 그러면 감사 없는 로컬 포트가 남는다.
   */
  | {
      readonly type: 'tunnel.bound'
      readonly principalId: string
      readonly tenantId: string
      readonly tunnelId: string
      readonly localPort: number
    }
  /**
   * **수명주기 합계이지 실행 감사가 아니다.** 터널이 떠 있는 동안 이 값은 아직 오지
   * 않았고, **크래시는 이 레코드를 아예 남기지 않는다**(close 경로를 안 타므로) —
   * 그때 남는 것은 `open`(+`bound`)뿐이고 그것이 정직한 서술이다.
   */
  | {
      readonly type: 'tunnel.close'
      readonly principalId: string
      readonly tenantId: string
      readonly tunnelId: string
      readonly bytesUp: number
      readonly bytesDown: number
      readonly durationMs: number
      /** 합계를 못 거뒀거나, 올린 것 중 원격에 못 간 것이 있을 수 있다(B-183). 크래시는 여기 안 온다 — 레코드 자체가 없다. */
      readonly incomplete?: boolean
      /** 만료·설정 강화로 **우리가** 닫았다(소유자 결정: 유예 후 끊기). */
      readonly reason?: 'expired' | 'policy' | 'requested' | 'disconnected'
    }
  /**
   * **전송 시작 — `begin` 을 재사용하지 않는다 (설계 §7).**
   *
   * 전송에는 명령이 없다. `begin` 을 빈 `argvCanonical` · 가짜 `wireHash` 로 채우면 타입은 통과하고 증적이 가짜
   * exec 를 말한다(`tunnel.open` 과 같은 이유). 그리고 이것은 `begin` 과 같은 fail-closed 다(불변조건 1) —
   * **이 레코드의 append 가 실패하면 연결도 `sftp()` 도 `realpath` 도 없다.** 원격을 건드리는 모든 것이 이
   * 레코드 뒤에 선다.
   *
   * ⚠ **`decision` 이 없다.** 전송은 언제나 사람이 승인한 것이고 grant 탑승이 없다 — 필드를 두면 `'allow'`
   * 가 들어갈 자리가 생긴다. `audit.test.ts` 의 `@ts-expect-error` 가 이 부재를 컴파일 시점에 집행한다.
   */
  | {
      readonly type: 'transfer.begin'
      readonly principalId: string
      readonly tenantId: string
      readonly hostId: string
      /** 무작위 16바이트의 hex 32자 — 한 전송의 이름이자 원격 임시 이름의 조각이다. `transfer.end` 가 같은 값을 싣는다. */
      readonly transferId: string
      readonly direction: 'upload' | 'download'
      /** **풀어 본 실제 로컬 경로**다 — 모델이 준 루트 기준 상대 경로가 아니다. 승인 화면에 보인 값과 같다. */
      readonly localPath: string
      /**
       * **요청한 그대로**(어휘 판정을 통과한 값)다. 풀린 원격 경로는 여기 없다 — `transfer.end` 의
       * `remoteResolved` 만 받는다(설계 §3-1).
       */
      readonly remotePath: string
      /** `remotePath` 를 담는 설정 루트(`transfer.remoteRoots` 의 하나). */
      readonly remoteRoot: string
      /**
       * **업로드만** — 승인 화면에 보인 값이다. 다운로드는 승인 시점에 바이트 수도 해시도 모르므로 **없다**
       * (`0` 이나 빈 문자열로 채우지 않는다).
       */
      readonly bytes?: number
      readonly sha256?: string
      readonly inventoryEpoch: string
    }
  /**
   * **전송 결말.** 어느 `transfer.begin` 의 것인지는 `beginSeq` 가 가리킨다.
   *
   * ⚠ **`renamed` 는 "posix-rename 이 성공했다" 이다.** 그 이름 뒤의 바이트를 보증하지 않는다(GOVERNANCE
   * §2-2 ②) — `written` · `uploaded` 같은 이름을 쓰지 않는 이유다. `created` 는 다운로드가 로컬에 **우리가 만든
   * inode** 에 바이트를 썼다는 뜻이고, 그 바이트가 어느 원격 파일의 것인지는 같은 §2-2 의 ① ③ 창 안에 있다.
   *
   * 결말 기록이 실패하면 exec 와 같다 — 결과는 유효하고 `auditIncomplete: true` 와 운영자 경보가 따른다.
   * 체인은 형태를 모른다(해시 연쇄다) — 이 형태는 기존 체인 · 앵커에 영향이 없다.
   */
  | {
      readonly type: 'transfer.end'
      /** R33-01. 없으면 이 레코드가 **아무 체인에나** 꽂힌다. */
      readonly tenantId: string
      readonly beginSeq: number
      readonly transferId: string
      readonly outcome: 'renamed' | 'created' | 'failed'
      /**
       * `realpath` 결과 — **얻었을 때만** 있다. 포함 판정이 거부한 전송도 이것을 받는다. 모델에게는 가지 않는다
       * (설계 §3-1) — 링크가 어디를 가리키는지는 원격 파일시스템의 정보다.
       */
      readonly remoteResolved?: string
      /** 업로드: `write` 에 넘긴 것 · 다운로드: 받은 것. */
      readonly bytes?: number
      readonly sha256?: string
      /** `failed` 일 때 어디서 끝났는가. */
      readonly stage?: TransferStage
      /** `failed` 일 때의 오류 코드(`SentinelErrorCode`). */
      readonly error?: string
      /** 지우지 못한 **원격** 임시 이름(설계 §3-3). */
      readonly tempLeft?: string
      /**
       * 다운로드가 실패한 뒤 로컬에 **남긴 것**의 이름 — 보통은 대상 이름이다. 만든 것이 천장 안에서 보였고 그것이 만든
       * 것임을 확인했는데 지우지 못했으면 생성 뒤 스캔이 찾은 이름이고, 만든 것이 없는 identityFile 자리에 보였으면 그 자리다.
       * 보통은 비어 있다(fd 로 0 바이트로 비운 파일 · 매달린 정션이 만든 빈 디렉터리). ⚠ 대상 이름이 매달린 정션이었으면 그
       * 이름은 **정션**이고 빈 디렉터리는 정션이 가리키는 자리에 있다. ftruncate 나 close 가 실패했으면 바이트가 남았을 수
       * 있다 — 오류 문장이 어느 쪽인지 말한다. 모델이 고른 이름으로는 지우지 않는다(설계 §3-4).
       */
      readonly localLeft?: string
      /**
       * **연결 실패의 유계 증적 — exec `end` 의 `detail` 과 같은 모양이다 (B-138).**
       *
       * 전송 연결도 중간자를 만날 수 있다. 코드(`error`)만 남기면 `HOST_KEY_MISMATCH` 에 어떤 키가 제시됐는지
       * 복원할 수 없다 — B-138 이 exec 에서 닫은 구멍이 전송에서 다시 열린다.
       *
       * ⚠ **값은 문자열만이고 키는 화이트리스트다.** 키 집합은 exec `end` 의 것과 **같은 하나**여야 한다
       * (`known` · `offered` · `fingerprint` · `keyType` · `why`) — 사본을 두면 한쪽만 넓어진다. 원격이 고른
       * 바이트가 무한정 들어가면 꼬리 캐시 창(64KiB)을 넘으므로 값에는 상한이 걸리고, 빈 객체는 쓰지 않는다.
       */
      readonly detail?: Record<string, string>
    }

export type AuditRecord = AuditEvent & {
  readonly seq: number
  readonly ts: string
  readonly prevHash: string
  readonly hash: string
}

export const GENESIS = '0'.repeat(64)

function hashOf(rec: Omit<AuditRecord, 'hash'>): string {
  return createHash('sha256').update(canonicalJson(rec), 'utf8').digest('hex')
}

/**
 * **저장 바이트 = 해시 바이트 (R33-03).**
 *
 * 초판은 해시를 `canonicalJson` 으로, 저장을 `JSON.stringify` 로 했다. 두 직렬화가
 * 갈리는 입력이 하나라도 있으면(`toJSON`) **해시가 덮지 않는 바이트가 파일에 남는다** —
 * 실측에서 저장된 줄에만 비밀이 있었다. `redact` 가 그런 값을 이미 걸러내지만,
 * 직렬화를 하나로 두는 것이 그 방어에 기대지 않는 방법이다.
 */
const serialize = (rec: AuditRecord): string => canonicalJson(rec)

function assertTenant(tenantId: string, event: AuditEvent): void {
  // Task 7 이 세운 **단일 술어**. 더 느슨한 두 번째 술어는 첫 번째를 보증하지 못한다.
  if (!isValidTenantId(tenantId)) {
    throw new SentinelError(
      'AUDIT_WRITE_FAILED',
      `tenantId 가 상태 파일명 규칙에 맞지 않는다: ${JSON.stringify(tenantId)}`,
    )
  }
  /**
   * **R33-01 — 파티션 키를 해시에 묶는다.**
   *
   * 초판은 `append(tenantId, event)` 의 `tenantId` 를 **파일 이름으로만** 쓰고 해시에는
   * 이벤트가 들고 온 값을 넣었다. 실측:
   *
   *     append('other', tenantId:'local' 인 event) → other.jsonl 에 'local' 이 적힌다
   *     a.jsonl 을 copied.jsonl 로 복사 → verifyChain { ok: true }
   *
   * 즉 레코드가 **어느 체인에 속하는지**가 해시로 고정되지 않았다. 둘이 다르면 거부한다.
   */
  if (event.tenantId !== tenantId) {
    throw new SentinelError('AUDIT_WRITE_FAILED', '이벤트의 테넌트가 기록 대상 체인과 다르다', {
      chain: tenantId,
      event: event.tenantId,
    })
  }
}

function build(event: AuditEvent, seq: number, prevHash: string, clock: Clock): AuditRecord {
  const base = {
    ...(redact(event)),
    seq,
    ts: clock().toISOString(),
    prevHash,
  }
  return { ...base, hash: hashOf(base) }
}

export type Anchor = { readonly seq: number; readonly hash: string }

/**
 * 체인을 검증한다.
 *
 * `anchor` 없이 부르면 **꼬리 절단과 파일 통째 삭제를 탐지하지 못한다** (B-46) —
 * 남은 것끼리는 완벽히 일관되기 때문이다. 체인 **밖**의 `{seq, hash}` 와 대조해야 한다.
 *
 * `tenantId` 를 주면 각 레코드가 그 체인에 속한다고 주장하는지도 본다(R33-01).
 */
export function verifyChain(
  records: readonly AuditRecord[],
  anchor: Anchor | undefined,
  /**
   * **필수다 (라운드64 F4).** 선택이면 잊을 수 있고, 잊으면 **파티션 결합 검사가 통째로
   * 건너뛰어진다** — 복사한 `local.jsonl` 을 `other.jsonl` 로 두고 `verifyChain(rows)` 를
   * 부르면 `ok` 다(실측). R33-01 이 해시에 파티션 키를 묶은 이유가 그것인데, 검증 쪽이
   * 묻지 않으면 그 결합이 아무것도 하지 않는다.
   *
   * 생산 호출부 셋은 이미 전부 넘기고 있었다 — **테스트만 생략했다.** 그래서 이 구멍은
   * "쓰이지 않는 경로" 가 아니라 **다음 호출자를 기다리는 경로**였다.
   */
  tenantId: string,
): { ok: boolean; brokenAt?: number; reason?: string } {
  let prev = GENESIS
  for (let i = 0; i < records.length; i++) {
    const r = records[i]
    if (r === undefined) return { ok: false, brokenAt: i + 1, reason: 'missing' }
    if (r.seq !== i + 1) return { ok: false, brokenAt: i + 1, reason: 'seq' }
    if (r.prevHash !== prev) return { ok: false, brokenAt: i + 1, reason: 'prevHash' }
    if (r.tenantId !== tenantId) {
      return { ok: false, brokenAt: i + 1, reason: 'tenant' }
    }
    const { hash, ...rest } = r
    if (hashOf(rest) !== hash) {
      return { ok: false, brokenAt: i + 1, reason: 'hash' }
    }
    prev = hash
  }
  if (anchor !== undefined) {
    const last = records[records.length - 1]
    if ((last?.seq ?? 0) !== anchor.seq || (last?.hash ?? GENESIS) !== anchor.hash) {
      return { ok: false, reason: 'anchor' }
    }
  }
  return { ok: true }
}

export type VerifyResult = { ok: boolean; brokenAt?: number; reason?: string }

export interface AuditSink {
  /** 실패는 조용히 넘어가지 않는다 — `SentinelError('AUDIT_WRITE_FAILED')` 를 던진다. */
  append(tenantId: string, event: AuditEvent): AuditRecord
  read(tenantId: string): readonly AuditRecord[]
  /**
   * **체인 전체를 다시 센다 (B-83).** `append` 의 꼬리 캐시는 크기와 마지막 한 줄만
   * 보므로 **중간 레코드를 같은 크기로 갈아끼우면 통과한다.** 그 사각지대를 닫는
   * 자리가 부팅 1회 전수 검증이고, 이것이 그때 불리는 함수다.
   *
   * 던지지 않고 판정을 **반환**한다 — 부르는 쪽(부팅)이 종료를 소유한다.
   */
  verify(tenantId: string): VerifyResult
  /**
   * **감사를 쓸 수 있는지 묻는다 (라운드67 S3-1).**
   *
   * `verify` 는 **읽기**다. 그것만으로 부팅을 통과시키면 감사 파일이 읽히기만 하고
   * 쓰이지 않는 상태에서 서버가 뜬다 — 실측으로 재현했다(`audit.test.ts`). 불변조건 9
   * 가 금지하는 부분 로드라, 부팅이 `verify` 옆에서 이것도 묻는다.
   *
   * 던지지 않고 판정을 **반환**한다 — `verify` 와 같은 이유로 종료는 부르는 쪽이 소유한다.
   *
   * ⚠ **지금 이 순간만 답한다.** 부팅 뒤에 권한이 바뀌면 여전히 `append` 에서 죽는다 —
   * 그것을 막을 수 있다고 적지 않는다. 여기서 닫는 것은 **처음부터 못 쓰는 경우**이고,
   * 그것이 잘못된 상태 디렉터리·읽기 전용 마운트의 실제 모습이다.
   */
  probeWritable(tenantId: string): VerifyResult
}

export function createMemoryAuditSink(clock: Clock): AuditSink {
  const byTenant = new Map<string, AuditRecord[]>()
  const sink: AuditSink = {
    append(tenantId, event) {
      assertTenant(tenantId, event)
      const rows = byTenant.get(tenantId) ?? []
      const prev = rows[rows.length - 1]
      const rec = build(event, rows.length + 1, prev?.hash ?? GENESIS, clock)
      rows.push(rec)
      byTenant.set(tenantId, rows)
      return rec
    },
    read: (tenantId) => byTenant.get(tenantId) ?? [],
    // 메모리 싱크에는 체인 밖 앵커가 없다 — 프로세스와 수명이 같아 절단이 성립하지 않는다.
    verify: (tenantId) => verifyChain(byTenant.get(tenantId) ?? [], undefined, tenantId),
    // 프로세스 메모리는 권한이 없다 — 물어볼 것이 없으므로 항상 쓸 수 있다.
    probeWritable: () => ({ ok: true }),
  }
  return Object.freeze(sink)
}

/**
 * **우리가 붙인 줄만 되돌린다 (라운드72 Z2-1).**
 *
 * `append` 는 체인을 먼저 쓰고 앵커를 나중에 쓴다 — 순서는 fail-closed 방향이라
 * 그대로 둔다. 앵커에서 던지면 이미 쓴 줄이 **유령**으로 남으므로 여기서 되돌린다:
 * 호출자는 실패를 듣고 실행하지 않는데(불변조건 1) 감사만 "시작했다" 고 말하는 상태다.
 *
 * ⚠ **파일이 우리보다 커졌으면 건드리지 않는다.** 그것은 다른 쓰는 이가 끼어들었다는
 * 뜻이고(스펙 §9-15 는 단일 writer 를 요구하지만 그것을 집행하지는 않는다), 그때
 * 자르면 **남의 기록을 지운다** — 절단은 앵커가 막으려던 공격 그 자체다(B-46).
 * 그 경우 앵커가 뒤처진 채로 남아 **다음 부팅이 거부한다**(실측) — 그것이 옳은 답이다.
 *
 * 반대로 **작으면 우리 줄이 부분만 써진 것**이다(파일을 줄이는 쓰는 이는 없다).
 * 그 반쪽은 정규형이 아니라 다음 `readRaw` 가 거부하므로, 잘라 내는 편이 낫다.
 *
 * ⚠ **export 인 이유**: 이 조건은 단일 프로세스 테스트로 `append` 를 통해 도달할 수
 * 없다(동기 코드 사이에 남이 끼어들 수 없다). 변이로 확인했다 — 조건을 지워도 전부
 * 초록이었다. `pathUnderIssue` 가 같은 이유로 열려 있다: **검사받지 않는 방어는
 * 다음 사람이 지운다.**
 */
export function rollbackOwnLine(target: string, sizeBefore: number, line: string): void {
  try {
    const expected = sizeBefore + Buffer.byteLength(line, 'utf8')
    if (fs.statSync(target).size > expected) return
    fs.truncateSync(target, sizeBefore)
  } catch {
    // 되돌리기 실패는 원래 오류를 가리지 않는다 — 앵커가 뒤처진 상태로 남고
    // 다음 부팅의 `verify` 가 그것을 거부한다.
  }
}

export function createFileAuditSink(dir: string, clock: Clock): AuditSink {
  const chainFile = (t: string): string => path.resolve(auditFilesOf(dir, t).chain)
  const anchorFile = (t: string): string => path.resolve(auditFilesOf(dir, t).anchor)

  const readAnchor = (t: string): Anchor | undefined => {
    let raw: string
    try {
      raw = fs.readFileSync(anchorFile(t), 'utf8')
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return undefined
      throw new SentinelError('AUDIT_WRITE_FAILED', `감사 앵커를 읽을 수 없다: ${String(e)}`)
    }
    try {
      const a = JSON.parse(raw) as Anchor
      if (typeof a.seq !== 'number' || typeof a.hash !== 'string') throw new Error('형상')
      return a
    } catch (e) {
      throw new SentinelError('AUDIT_WRITE_FAILED', `감사 앵커가 손상됐다: ${String(e)}`)
    }
  }

  /**
   * **B-46 — 앵커는 체인 밖에 산다.** 같은 파일 안에 두면 꼬리를 자를 때 같이 잘린다.
   * 신뢰 저장소와 같은 원자 교체다(tmp + fsync + rename).
   */
  const writeAnchor = (t: string, a: Anchor): void => {
    const target = anchorFile(t)
    const tmp = `${target}.${process.pid}.tmp`
    try {
      fs.writeFileSync(tmp, `${JSON.stringify(a)}\n`, { mode: 0o600 })
      fs.chmodSync(tmp, 0o600)
      const fd = fs.openSync(tmp, 'r+')
      try {
        fs.fsyncSync(fd)
      } finally {
        fs.closeSync(fd)
      }
      fs.renameSync(tmp, target)
    } catch (e) {
      try {
        fs.unlinkSync(tmp)
      } catch {
        // tmp 정리 실패는 원래 오류를 가리지 않는다.
      }
      throw new SentinelError('AUDIT_WRITE_FAILED', `감사 앵커를 쓸 수 없다: ${String(e)}`)
    }
  }

  /**
   * **B-47 — 읽기 실패를 빈 체인으로 삼지 않는다.**
   *
   * 초판은 `catch { return [] }` 였다. JSON 한 줄이 깨지거나 일시적 권한 오류가 나면
   * 빈 배열이 돌아오고, `append` 가 그 결과로 `prevHash = GENESIS` 를 골라 **같은 파일에
   * 새 GENESIS 를 이어붙인다.** 이전 줄은 남아 있으므로 이후 `verifyChain` 은 깨지는데
   * 서버는 "정상 감사 중" 으로 계속 돈다 — **무결성에 대해 fail-open** 이다.
   *
   * 파일이 **없는 것**과 **읽을 수 없는 것**은 다르다. 전자만 빈 체인이다.
   */
  const readRaw = (t: string): { rows: AuditRecord[]; size: number } => {
    let raw: string
    try {
      raw = fs.readFileSync(chainFile(t), 'utf8')
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return { rows: [], size: 0 }
      throw new SentinelError('AUDIT_WRITE_FAILED', `감사 파일을 읽을 수 없다: ${String(e)}`)
    }
    const rows = raw
      .split('\n')
      .filter((l) => l.trim() !== '')
      .map((l, i) => {
        try {
          const row = JSON.parse(l) as AuditRecord
          /**
           * **저장 바이트 = 해시 바이트를 읽는 쪽에서도 건다 (라운드64 F1).**
           *
           * `hashOf` 는 `canonicalJson(파싱 결과)` 를 해싱한다 — 즉 **파스 트리**를 본다.
           * 그래서 줄 바이트가 달라도 파싱 결과만 같으면 `verifyChain` 이 통과한다.
           * 실측으로 재현했다:
           *
           *     저장된 줄   {"hostId":"evil","hostId":"web1", …}
           *     파싱 결과   hostId === 'web1'
           *     verify      ok: true
           *
           * 파일을 **직접 읽는 쪽**(grep · SIEM · 사람)은 `evil` 을 본다. 같은 파일이
           * 두 가지를 말하는데 검증은 초록이다 — R33-03 이 *"저장 바이트 = 해시 바이트"*
           * 라고 적으며 닫았다고 한 구멍의 **남은 절반**이다(그때는 쓰는 쪽만 고쳤다).
           *
           * 여분 공백·키 순서·`e` 이스케이프도 같은 경로다. 정규형과 **바이트로**
           * 같기를 요구하면 전부 닫힌다.
           */
          if (l !== serialize(row)) {
            throw new SentinelError(
              'AUDIT_WRITE_FAILED',
              `감사 줄이 정규형이 아니다 (${String(i + 1)}행) — 저장 바이트와 해시 입력이 갈린다`,
            )
          }
          return row
        } catch (e) {
          if (e instanceof SentinelError) throw e
          // 손상된 줄을 건너뛰면 그 뒤 전부가 조용히 새 체인이 된다. 실행 전 경로에서
          // 거부하는 편이 낫다 — 불변조건 1은 "감사 없이 실행하지 않는다" 이지
          // "감사가 깨져도 실행한다" 가 아니다.
          throw new SentinelError('AUDIT_WRITE_FAILED', `감사 체인 ${i + 1}행이 손상됐다`)
        }
      })
    return { rows, size: Buffer.byteLength(raw, 'utf8') }
  }

  /**
   * **앵커 경로가 실제로 쓰이는지 확인한다 (B-132 · 라운드72).**
   *
   * `open(체인, "a")` 만으로는 부족하다 — 체인 파일이 **이미 있으면** 그 열기는
   * 디렉터리 쓰기 권한을 요구하지 않는데, 앵커는 **tmp 를 새로 만들어 rename**
   * 하므로 그 권한이 필요하다. 실측(Docker · node:22-alpine · uid 1000):
   *
   *     디렉터리 0555 + 체인파일 존재 → verify ok · probe ok · append 가 앵커에서 EACCES
   *
   * `writeAnchor` 가 하는 것을 **그대로** 한다 — 같은 디렉터리에 `wx`(O_EXCL)로
   * 만들고, 한 바이트 쓰고, `chmod` 하고, 지운다. 넷 다 `writeAnchor` 의 단계이고
   * 라운드72 가 각각에서 부팅 통과 + append 실패를 재현했다(tmp 가 디렉터리 · FIFO ·
   * 남의 소유 파일 · 0바이트라 못 본 ENOSPC).
   *
   * **`writeAnchor` 와 정확히 같은 경로를 쓴다.** 처음엔 다른 이름(`.probe`)을 썼는데,
   * 그러면 **경로별 장애물을 못 본다** — 그 자리를 디렉터리나 FIFO 가 점유한 경우가
   * 라운드72 Z1-1·Z1-2 이고, 테스트가 그것을 바로 드러냈다. 권한 장애는 두 경로가
   * 같이 걸리지만 **점유는 그 경로에만** 걸린다.
   *
   * 충돌하지 않는다: `probeWritable` 과 `writeAnchor` 는 같은 프로세스 안에서 둘 다
   * 동기이고 겹칠 수 없으며, 다른 프로세스는 pid 가 다르다. `O_EXCL` 이라 그 자리가
   * 이미 있으면 실패로 떨어지는데 **그것도 옳은 답이다** — 막혀 있다는 뜻이다.
   *
   * ⚠ **ENOSPC 는 절반만 닫힌다.** 한 바이트가 써진다고 261바이트 레코드가 써진다는
   * 보장은 없다. 여기서 닫는 것은 **처음부터 못 쓰는 경우**다.
   */
  const probeAnchorPath = (t: string): void => {
    const probe = `${anchorFile(t)}.${String(process.pid)}.tmp`
    let fd: number | undefined
    try {
      fd = fs.openSync(probe, 'wx', 0o600)
      fs.writeSync(fd, '0')
      fs.closeSync(fd)
      fd = undefined
      fs.chmodSync(probe, 0o600)
    } finally {
      if (fd !== undefined) {
        try {
          fs.closeSync(fd)
        } catch {
          // 닫기 실패는 원래 오류를 가리지 않는다.
        }
      }
      try {
        fs.unlinkSync(probe)
      } catch {
        // 애초에 안 만들어졌으면 지울 것도 없다.
      }
    }
  }


  /**
   * **B-3 — tail 캐시.** 매 이벤트마다 전체를 읽으면 O(n²) 이고, `audit.begin` 은
   * **실행 전 경로**라 성능 실패가 곧 실행 거부로 증폭된다.
   *
   * **R33-02 — 그런데 캐시를 그냥 믿으면 안 된다.** 초판은 캐시가 있으면 파일을 다시
   * 읽지 않았다. 실측: 프로세스 생존 중 파일이 절단돼도 `append` 가 성공해 빈 파일에
   * `seq 2` 를 썼고, 같은 디렉터리의 두 싱크(Task 12 가 만들 서버 + CLI 구성)가
   * `seq 1,2,2` 를 만들었다.
   *
   * 그래서 캐시에 **파일 크기**를 함께 들고, 매번 `stat` 한 번으로 대조한다. 크기가
   * 다르면 누가 건드린 것이므로 다시 읽고 다시 검증한다. `stat` 은 O(1) 이라 B-3 의
   * 목적을 해치지 않는다.
   *
   * ⚠ 이것은 **진짜 동시 쓰기를 막지 못한다.** 두 프로세스가 같은 순간에 `appendFileSync`
   * 하면 여전히 갈린다 — 그것은 파일 잠금이 필요하고 1-C 소관이다(스펙 §9-15 단일 writer).
   * 여기서 닫는 것은 **순차적으로 갈리는 경우**이고, 그것이 서버+CLI 구성의 실제 모습이다.
   *
   * ⚠ 그리고 프로세스가 살아 있는 동안의 **중간 레코드** 같은 크기 변조는 여기서 못 잡는다.
   * 꼬리와 크기만 보기 때문이다. 그 변조는 **탐지 자체가 사라지는 것은 아니다** —
   * `verifyChain` 이 어느 읽기에서든 잡고, 부팅 시 1회 전체 검증(B-46 · Task 12)이
   * 그 자리다. 매 append 마다 전수 재독은 O(n²) 이고 B-3 이 금지한 것이다.
   */
  const tail = new Map<string, { hash: string; seq: number; size: number }>()

  const sizeOf = (t: string): number => {
    try {
      return fs.statSync(chainFile(t)).size
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return 0
      throw new SentinelError('AUDIT_WRITE_FAILED', `감사 파일을 볼 수 없다: ${String(e)}`)
    }
  }

  /**
   * 파일의 **마지막 레코드 해시**만 읽는다. 크기 대조만으로는 **같은 크기 변조**를
   * 못 잡는다 — 라운드34 실측: `"web1"` 을 `"web2"` 로 바꾸면 길이가 같아 warm 캐시가
   * 통과했고, `append` 가 성공해 `hostIds web2,web1` 인 **깨진 체인**을 남겼다.
   *
   * 꼬리 한 줄만 보므로 O(1) 이다(B-3 의 목적을 해치지 않는다). 창(64KiB)보다 긴
   * 레코드면 줄이 잘려 파싱이 실패하는데, 그때는 "확인 못 함" 으로 떨어져 전체를
   * 다시 읽는다 — **재검증 쪽으로 실패한다.**
   */
  const TAIL_WINDOW = 64 * 1024
  const lastRecordHash = (t: string, size: number): string | undefined => {
    if (size === 0) return undefined
    const fd = fs.openSync(chainFile(t), 'r')
    try {
      const len = Math.min(size, TAIL_WINDOW)
      const buf = Buffer.alloc(len)
      fs.readSync(fd, buf, 0, len, size - len)
      const lines = buf.toString('utf8').split('\n').filter((l) => l.trim() !== '')
      const last = lines[lines.length - 1]
      if (last === undefined) return undefined
      const rec = JSON.parse(last) as AuditRecord
      /**
       * ⚠ **저장된 `hash` 필드를 읽는 것으로는 부족하다.** 초판이 그렇게 했고 M4 를
       * 못 잡았다 — 본문만 바꾸면 그 필드는 그대로이기 때문이다(실측: `"web1"` →
       * `"web2"` 뒤에도 캐시가 확인됐고 append 가 성공했다). **다시 계산해서** 본다.
       */
      const { hash, ...rest } = rec
      return hashOf(rest) === hash ? hash : undefined
    } finally {
      fs.closeSync(fd)
    }
  }

  const tailOf = (t: string): { hash: string; seq: number; size: number } => {
    const cached = tail.get(t)
    if (cached !== undefined && cached.size === sizeOf(t)) {
      let confirmed = false
      try {
        confirmed = lastRecordHash(t, cached.size) === cached.hash
      } catch {
        confirmed = false // 못 읽거나 못 파싱하면 전체를 다시 본다
      }
      if (confirmed) return cached
    }

    const { rows, size } = readRaw(t)
    const v = verifyChain(rows, readAnchor(t), t)
    if (!v.ok) {
      throw new SentinelError(
        'AUDIT_WRITE_FAILED',
        `기존 감사 체인이 깨져 있다 (${v.reason ?? '알 수 없음'}${v.brokenAt === undefined ? '' : ` · ${v.brokenAt}행`})`,
      )
    }
    const last = rows[rows.length - 1]
    const fresh = { hash: last?.hash ?? GENESIS, seq: rows.length, size }
    tail.set(t, fresh)
    return fresh
  }

  const sink: AuditSink = {
    append(tenantId, event) {
      assertTenant(tenantId, event)
      const t = tailOf(tenantId)
      const rec = build(event, t.seq + 1, t.hash, clock)
      const line = `${serialize(rec)}\n`
      try {
        fs.mkdirSync(dir, { recursive: true })
        const target = chainFile(tenantId)
        // `mode` 는 **파일을 새로 만들 때만** 적용된다. 0644 로 이미 존재하면 그대로다.
        const existed = fs.existsSync(target)
        fs.appendFileSync(target, line, { mode: 0o600 })
        if (!existed) fs.chmodSync(target, 0o600)
      } catch (e) {
        // 캐시를 무효화한다 — 쓰기가 부분 성공했을 수 있으므로 다음 append 가
        // 파일을 다시 읽어 진실을 확인하게 한다.
        tail.delete(tenantId)
        throw new SentinelError('AUDIT_WRITE_FAILED', `감사 레코드를 쓸 수 없다: ${String(e)}`)
      }
      /**
       * **앵커가 먼저 밀리면 "체인이 앵커보다 짧다" 가 되어 fail-closed 다. 순서가 중요하다.**
       *
       * 그런데 순서에는 대가가 있다 — 여기서 던지면 **체인에는 이미 줄이 있다.**
       * 호출자는 실패를 듣고 실행하지 않으므로(불변조건 1) 그 줄은 **유령**이다:
       * 감사는 "시작했다" 고 말하는데 아무 일도 일어나지 않았다. 실패를 반복하면
       * 유령이 계속 쌓인다(라운드72 Z1-1 실측: 재시도마다 seq 가 늘었다).
       *
       * 그래서 **전부 아니면 전무**로 만든다 — 우리가 붙인 바이트만 되돌린다.
       */
      try {
        writeAnchor(tenantId, { seq: rec.seq, hash: rec.hash })
      } catch (e) {
        rollbackOwnLine(chainFile(tenantId), t.size, line)
        tail.delete(tenantId)
        throw e
      }
      tail.set(tenantId, { hash: rec.hash, seq: rec.seq, size: t.size + Buffer.byteLength(line, 'utf8') })
      return rec
    },
    read: (tenantId) => {
      if (!isValidTenantId(tenantId)) {
        throw new SentinelError(
          'AUDIT_WRITE_FAILED',
          `tenantId 가 상태 파일명 규칙에 맞지 않는다: ${JSON.stringify(tenantId)}`,
        )
      }
      return readRaw(tenantId).rows
    },
    /**
     * **B-83 — 부팅 1회 전수 검증.** 꼬리 캐시를 **타지 않는다**: `readRaw` 로 전부
     * 다시 읽고 `readAnchor` 와 대조한다. 캐시를 태우면 이 함수가 막으려는 바로 그
     * 사각지대(중간 줄 동일 크기 변조)를 자기도 못 본다.
     *
     * 읽기 자체가 실패하면(권한·손상) 그것도 판정이다 — 조용히 `ok` 를 주지 않는다.
     */
    verify: (tenantId) => {
      if (!isValidTenantId(tenantId)) {
        return { ok: false, reason: 'tenant' }
      }
      try {
        return verifyChain(readRaw(tenantId).rows, readAnchor(tenantId), tenantId)
      } catch (e) {
        return { ok: false, reason: e instanceof Error ? e.message : String(e) }
      }
    },
    /**
     * **`append` 가 실제로 하는 것을 그대로 한다 — 바이트만 0이다.**
     *
     * `mkdir` + `open(a)` 는 `append` 의 첫 두 동작이고, 실측에서 EPERM 으로 죽은 것이
     * 정확히 그 `open` 이다. `access(W_OK)` 를 쓰지 않는다 — Windows 에서 디렉터리에
     * 대해 읽기 전용 속성만 보므로 **거짓 초록**을 준다.
     *
     * 파일을 새로 만들면 `append` 와 **같은 규율**로 0600 을 건다. 다르게 만들면 첫
     * 부팅이 만든 파일만 열려 있게 된다.
     *
     * ⚠ 앵커 쓰기(tmp+rename)까지는 증명하지 않는다. 파일이 없을 때는 `open` 자체가
     * 디렉터리 쓰기를 요구해 같이 닫히지만, **이미 있을 때는 아니다.** 그 경우는 첫
     * `append` 에서 잡힌다 — 여기서 잡는다고 적지 않는다.
     */
    probeWritable: (tenantId) => {
      if (!isValidTenantId(tenantId)) {
        return { ok: false, reason: `tenantId 가 상태 파일명 규칙에 맞지 않는다: ${JSON.stringify(tenantId)}` }
      }
      try {
        fs.mkdirSync(dir, { recursive: true })
        const target = chainFile(tenantId)
        const existed = fs.existsSync(target)
        fs.closeSync(fs.openSync(target, "a", 0o600))
        if (!existed) fs.chmodSync(target, 0o600)
        probeAnchorPath(tenantId)
        return { ok: true }
      } catch (e) {
        return { ok: false, reason: e instanceof Error ? e.message : String(e) }
      }
    },
  }
  return Object.freeze(sink)
}
