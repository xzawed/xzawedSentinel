import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { canonicalJson } from '../config/load.js'
import { isValidTenantId } from '../config/schema.js'
import { SentinelError } from '../errors.js'
import { auditFilesOf, auditSegmentOf, auditSegmentsIn, type AuditFiles } from './files.js'
import { defaultLock, nap, type AuditLock } from './lock.js'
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
       * ⚠ **값은 문자열만이고 키는 화이트리스트다**(`audit/detail.ts` 의 `END_DETAIL_KEYS`).
       * 원격이 고른 바이트가 증적에 무한정 들어가면 꼬리 캐시 창(64KiB)을 넘겨
       * 전체 재독을 강제한다. 그리고 **빈 객체는 쓰지 않는다** — `canonicalJson` 은
       * `undefined` 는 지우지만 `{}` 는 남겨 새 레코드의 해시를 이유 없이 바꾼다(실측).
       *
       * 기존 줄에는 이 키가 없고 `canonicalJson` 이 없는 키를 만들어 내지 않으므로
       * **기존 체인·앵커·바이트 동일성 검사에 영향이 없다**(실측으로 확인).
       */
      readonly detail?: Record<string, string>
    }
  /**
   * 거부 — 최선 노력이다. 명령과 전송은 원격에 닿기 전의 것뿐이다. 터널은 아니다: 연결해서 본 호스트키의 거부와, 열린 뒤 키
   * 재협상에서 거절된 것(`tunnel.rekey`)도 여기 남는다.
   *
   * 터널과 전송은 `detail` 에 `op` 와 무엇을 요청했는지를 싣는다. 정제와 상한을 거친다(`tunnel/refusal.ts` · `transfer/refusal.ts`).
   * 명령은 정한 키만 싣는다(`pipeline.ts`).
   */
  | {
      readonly type: 'security'
      readonly principalId: string
      readonly tenantId: string
      readonly code: string
      readonly detail?: Record<string, unknown>
    }
  /** 앞선 프로세스가 기록 도중에 죽은 흔적을 이었다 (B-173). 원격에서 일어난 일이 아니라 이 파일에 일어난 일이다. */
  | {
      readonly type: 'audit.recovered'
      readonly tenantId: string
      readonly kind: 'anchor-behind' | 'torn-tail'
      /** `torn-tail` 에서 잘라 낸 조각. 내용은 남기지 않는다 — 가리기(`redact`)를 거치지 못한 바이트다. */
      readonly tornBytes?: number
      readonly tornSha256?: string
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
      readonly reason?: 'expired' | 'policy' | 'requested' | 'disconnected' | 'shutdown'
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
      /** `unknown` 은 rename 을 보냈는데 답을 못 받은 업로드다 — 실패라고 적으면 바뀐 파일 위에 다시 올리게 된다(설계 §3-3). */
      readonly outcome: 'renamed' | 'created' | 'failed' | 'unknown'
      /**
       * `realpath` 결과 — **얻었을 때만** 있다. 포함 판정이 거부한 전송도 이것을 받는다. 모델에게는 가지 않는다
       * (설계 §3-1) — 링크가 어디를 가리키는지는 원격 파일시스템의 정보다.
       */
      readonly remoteResolved?: string
      /** 업로드: `write` 에 넘긴 것 · 다운로드: 받은 것. */
      readonly bytes?: number
      readonly sha256?: string
      /** `failed` · `unknown` 일 때 어디서 끝났는가. */
      readonly stage?: TransferStage
      /** `failed` · `unknown` 일 때의 오류 코드(`SentinelErrorCode`). */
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
       * ⚠ **값은 문자열만이고 키는 화이트리스트다.** 키 집합은 exec `end` 와 **같은 하나**다(`audit/detail.ts`)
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

/** 앵커 파일이 말하는 것 — 체인의 끝(`seq` · `hash`)과 지금 조각의 번호, 그리고 그 조각이 이어받은 끝. */
export type Head = Anchor & { readonly segment: number; readonly from: Anchor }
const ROOT: Anchor = { seq: 0, hash: GENESIS }
export const FIRST_HEAD: Head = { ...ROOT, segment: 1, from: ROOT }

/** 레코드 하나가 그 자리에 이어지는가. 이어지지 않으면 까닭이다. */
function linkIssue(r: AuditRecord, seq: number, prev: string, tenantId: string): string | undefined {
  if (r.seq !== seq) return 'seq'
  if (r.prevHash !== prev) return 'prevHash'
  if (r.tenantId !== tenantId) return 'tenant'
  const { hash, ...rest } = r
  try {
    return hashOf(rest) === hash ? undefined : 'hash'
  } catch {
    // 깊게 겹친 값이면 스택이 넘친다(`parseLine`).
    return 'hash'
  }
}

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
    const reason = linkIssue(r, i + 1, prev, tenantId)
    if (reason !== undefined) return { ok: false, brokenAt: i + 1, reason }
    prev = r.hash
  }
  if (anchor !== undefined) {
    const last = records[records.length - 1]
    if ((last?.seq ?? 0) !== anchor.seq || (last?.hash ?? GENESIS) !== anchor.hash) {
      return { ok: false, reason: 'anchor' }
    }
  }
  return { ok: true }
}

export type VerifyResult = {
  ok: boolean
  brokenAt?: number
  reason?: string
  /** 깨졌다는 판정이 아니다 — 읽지 못했거나 다른 프로세스가 잠금을 쥐고 있다. */
  unreadable?: true
  /** 강제 종료의 흔적을 이었다. 체인에도 `audit.recovered` 로 남아 있다. */
  recovered?: 'anchor-behind' | 'torn-tail'
}

export interface AuditSink {
  /** 실패는 조용히 넘어가지 않는다 — `SentinelError('AUDIT_WRITE_FAILED')` 를 던진다. */
  append(tenantId: string, event: AuditEvent): AuditRecord
  /** 디렉터리에 있는 조각의 레코드를 차례대로. 옮겨 둔 조각의 것은 없다 — `seq` 가 1 에서 시작하지 않는다. 검증하지 않는다. */
  read(tenantId: string): readonly AuditRecord[]
  /**
   * **지금 조각 전체를 다시 센다 (B-83).** `append` 의 꼬리 캐시는 크기와 마지막 한 줄만
   * 보므로 **중간 레코드를 같은 크기로 갈아끼우면 통과한다.** 그 사각지대를 닫는
   * 자리가 부팅 1회 검증이고, 이것이 그때 불리는 함수다. 닫힌 조각은 `checkAudit` 이 센다.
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
 * ⚠ **파일이 우리보다 커졌으면 건드리지 않는다.** 그것은 잠금을 모르는 옛 판의 서버가
 * 끼어들었다는 뜻이고(스펙 §9-15), 그때 자르면 **남의 기록을 지운다** — 절단은 앵커가 막으려던 공격 그 자체다(B-46).
 * 그 경우 앵커가 뒤처진 채로 남아 **다음 부팅이 거부한다**(실측) — 그것이 옳은 답이다.
 *
 * 반대로 **작으면 우리 줄이 부분만 써진 것**이다(파일을 줄이는 쓰는 이는 없다).
 * 그 반쪽은 정규형이 아니라 다음 `readRaw` 가 거부하므로, 잘라 내는 편이 낫다.
 *
 * ⚠ **export 인 이유**: 이 조건은 단일 프로세스 테스트로 `append` 를 통해 도달할 수
 * 없다(잠금 안의 동기 코드 사이에 남이 끼어들 수 없다). 변이로 확인했다 — 조건을 지워도 전부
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

/** 체인이 **읽혔고 깨져 있다.** 읽지 못했거나 잠금을 못 잡은 것과 갈라야 부팅이 멀쩡한 체인을 깨졌다고 말하지 않는다. */
export class BrokenChain extends SentinelError {
  constructor(readonly verdict: VerifyResult) {
    super(
      'AUDIT_WRITE_FAILED',
      `기존 감사 체인이 깨져 있다 (${verdict.reason ?? '알 수 없음'}${verdict.brokenAt === undefined ? '' : ` · seq ${String(verdict.brokenAt)}`})`,
    )
  }
}

type Recovered = Omit<Extract<AuditEvent, { type: 'audit.recovered' }>, 'type' | 'tenantId'>
type Settled = { readonly tail: Tail; readonly anchor: Head | undefined; readonly recovered?: Recovered }

/** 지금 조각의 끝. `size` 는 그 조각 안의 바이트 위치이고 `seq` 는 체인 전체의 번호다. */
export type Tail = Anchor & { readonly segment: number; readonly prevHash: string; readonly size: number }
/** 조각의 첫 줄 앞. */
export const startOf = (segment: number, from: Anchor): Tail => ({ segment, seq: from.seq, hash: from.hash, prevHash: '', size: 0 })

/**
 * **조각 하나의 크기.** 이만큼 찬 조각에는 더 쓰지 않는다.
 *
 * 부팅은 지금 조각 전체를 센다 — 이 값에서 0.7초다(실측 22ms/MiB · Windows · Node 22). 잠금 안에서 통째로 다시 세는
 * 경우(캐시가 어긋났을 때)도 같은 시간이라, 느린 기계에서도 옆 프로세스의 잠금 대기(2초) 안에 끝나게 골랐다.
 */
export const ROTATE_BYTES = 32 * 1024 * 1024

const NL = 0x0a
/** 꼬리 확인이 읽는 창. 이보다 긴 줄은 확인하지 못해 전부 다시 센다 — 재검증 쪽으로 실패한다. */
const TAIL_WINDOW = 64 * 1024
const READ_CHUNK = 1024 * 1024

const codeOf = (e: unknown): string | undefined => (e as NodeJS.ErrnoException).code
const failed = (what: string, e: unknown): SentinelError => new SentinelError('AUDIT_WRITE_FAILED', `${what}: ${String(e)}`)

/**
 * **저장 바이트 = 해시 바이트를 읽는 쪽에서도 건다 (라운드64 F1).**
 *
 * `hashOf` 는 파스 트리를 해싱하므로 `{"hostId":"evil","hostId":"web1"}` 같은 줄이 검증을 통과하는데, 파일을 직접 읽는
 * 쪽(grep · SIEM · 사람)은 `evil` 을 본다. 정규형과 같기를 요구하면 여분 공백 · 키 순서까지 닫힌다.
 * **바이트로** 견준다 — 문자열로 견주면 잘못된 UTF-8 이 U+FFFD 로 접혀 통과한다.
 */
export function parseLine(bytes: Buffer, at: number): AuditRecord {
  let row: unknown
  let canonical: string
  try {
    row = JSON.parse(bytes.toString('utf8'))
    // 깊게 겹친 값은 여기서 스택이 넘친다. 파일은 읽혔으므로 「읽지 못했다」 가 아니라 우리가 쓰지 않은 줄이다.
    canonical = serialize(row as AuditRecord)
  } catch {
    throw new BrokenChain({ ok: false, brokenAt: at, reason: '손상된 줄' })
  }
  if (typeof row !== 'object' || row === null || Array.isArray(row)) {
    throw new BrokenChain({ ok: false, brokenAt: at, reason: '손상된 줄' })
  }
  if (!Buffer.from(canonical, 'utf8').equals(bytes)) {
    throw new BrokenChain({ ok: false, brokenAt: at, reason: '정규형이 아닌 줄' })
  }
  return row as AuditRecord
}

/**
 * `from` 바이트부터 완결된 줄마다 부른다. 끝의 개행 없는 반쪽을 돌려준다. 나눠 읽으므로 문자열 길이 상한이 없다.
 * `false` 를 돌려주면 거기서 멈춘다.
 */
export function eachLine(file: string, from: number, onLine: (bytes: Buffer) => unknown): Buffer {
  let fd: number
  try {
    fd = fs.openSync(file, 'r')
  } catch (e) {
    // **없는 것**과 **읽을 수 없는 것**은 다르다(B-47). 전자만 빈 체인이다.
    if (codeOf(e) === 'ENOENT') return Buffer.alloc(0)
    throw failed('감사 파일을 읽을 수 없다', e)
  }
  try {
    let pos = from
    let rest = Buffer.alloc(0)
    const left = fs.fstatSync(fd).size - from
    const chunk = Buffer.allocUnsafe(Math.min(READ_CHUNK, Math.max(1, left)))
    for (;;) {
      const n = fs.readSync(fd, chunk, 0, chunk.length, pos)
      if (n <= 0) return rest
      pos += n
      const buf = Buffer.concat([rest, chunk.subarray(0, n)])
      let start = 0
      for (let i = buf.indexOf(NL); i >= 0; i = buf.indexOf(NL, start)) {
        if (onLine(buf.subarray(start, i)) === false) return Buffer.alloc(0)
        start = i + 1
      }
      rest = Buffer.from(buf.subarray(start))
    }
  } catch (e) {
    if (e instanceof SentinelError) throw e
    throw failed('감사 파일을 읽을 수 없다', e)
  } finally {
    fs.closeSync(fd)
  }
}

/** 조각 하나에서 `from` 뒤의 줄을 전부 세어 잇는다. */
export function scan(file: string, tenantId: string, from: Tail): { tail: Tail; torn: Buffer } {
  let tail = from
  const torn = eachLine(file, from.size, (bytes) => {
    const at = tail.seq + 1
    const row = parseLine(bytes, at)
    const reason = linkIssue(row, at, tail.hash, tenantId)
    if (reason !== undefined) throw new BrokenChain({ ok: false, brokenAt: at, reason })
    tail = { segment: from.segment, seq: at, hash: row.hash, prevHash: row.prevHash, size: tail.size + bytes.length + 1 }
  })
  return { tail, torn }
}

/**
 * **지금 조각의 끝이 앵커와 맞는가.** 기록은 체인 쓰기 → 체인 fsync → 앵커 교체 순서라, 도중에 죽으면 남는 모양은
 * 둘뿐이다(소유자 결정 2026-12-27).
 *
 *     앵커와 같다 · 반쪽 줄 없음                   정상
 *     앵커와 같다 · 개행 없는 반쪽 줄이 있다         그것을 자른다. 호출자는 성공을 듣지 못했다
 *     앵커보다 한 줄 앞 · 그 줄이 앵커에 이어진다     앵커를 민다
 *     그 밖                                       거부한다. 우리 쓰기로는 생기지 않는다
 */
export function traceOf(tail: Tail, torn: Buffer, at: Anchor): Recovered['kind'] | undefined {
  const even = tail.seq === at.seq && tail.hash === at.hash
  if (torn.length > 0) {
    if (!even) throw new BrokenChain({ ok: false, brokenAt: tail.seq + 1, reason: '끝나지 않은 줄' })
    return 'torn-tail'
  }
  if (even) return undefined
  if (tail.seq !== at.seq + 1 || tail.prevHash !== at.hash) throw new BrokenChain({ ok: false, reason: 'anchor' })
  return 'anchor-behind'
}

const isAnchor = (v: unknown): v is Anchor =>
  typeof v === 'object' && v !== null && typeof (v as Anchor).seq === 'number' && typeof (v as Anchor).hash === 'string'

/** 없으면 `undefined` 다. 읽었는데 모양이 틀린 것은 깨진 것이고, 읽지 못한 것은 모르는 것이다. */
export function readHead(file: string): Head | undefined {
  let raw: string
  try {
    raw = fs.readFileSync(file, 'utf8')
  } catch (e) {
    if (codeOf(e) === 'ENOENT') return undefined
    throw failed('감사 앵커를 읽을 수 없다', e)
  }
  let v: unknown
  try {
    v = JSON.parse(raw)
  } catch {
    // 아래의 모양 검사가 거부한다.
  }
  if (isAnchor(v)) return { ...FIRST_HEAD, seq: v.seq, hash: v.hash }
  const r = (v ?? {}) as { segment?: unknown; from?: unknown; tail?: unknown }
  if (Number.isSafeInteger(r.segment) && (r.segment as number) > 1 && isAnchor(r.from) && isAnchor(r.tail)) {
    return { segment: r.segment as number, from: r.from, seq: r.tail.seq, hash: r.tail.hash }
  }
  throw new BrokenChain({ ok: false, reason: '감사 앵커가 손상됐다' })
}

/**
 * 첫 조각의 앵커는 회전이 없던 때의 모양 그대로다 — 쓰던 설치에 옮기는 절차가 없다.
 *
 * ⚠ 회전한 뒤에는 `seq` 와 `hash` 를 맨 위에 두지 않는다. 회전을 모르는 옛 판은 그 둘만 읽는데, 회전 직후의 끝은 첫 조각의
 * 끝과 같으므로 맞다고 보고 첫 조각에 이어 쓴다. 모양이 다르면 옛 판은 언제나 거부한다.
 */
const headText = ({ segment, from, seq, hash }: Head): string =>
  JSON.stringify(segment === 1 ? { seq, hash } : { segment, from, tail: { seq, hash } })

export function createFileAuditSink(
  dir: string,
  clock: Clock,
  lock: AuditLock = defaultLock(),
  /** 시험이 작은 조각으로 회전을 보게 연다. 설정이 아니다. */
  rotateBytes = ROTATE_BYTES,
): AuditSink {
  const root = path.resolve(dir)
  const filesOf = (t: string): AuditFiles => auditFilesOf(root, t)
  const readAnchor = (t: string): Head | undefined => readHead(filesOf(t).anchor)

  /**
   * **B-46 — 앵커는 체인 밖에 산다.** 같은 파일 안에 두면 꼬리를 자를 때 같이 잘린다. 원자 교체다(tmp + fsync + rename).
   *
   * 잠금 안에서만 부르므로 우리 이름의 임시 파일은 죽은 프로세스의 것이다 — 지우고 새로 만든다.
   */
  const writeAnchor = (t: string, a: Head): void => {
    const target = filesOf(t).anchor
    const tmp = `${target}.${String(process.pid)}.tmp`
    const drop = (): void => {
      try {
        fs.unlinkSync(tmp)
      } catch {
        // 없거나 지울 수 없는 것이다. 막고 있으면 아래의 `wx` 가 말한다.
      }
    }
    drop()
    try {
      const fd = fs.openSync(tmp, 'wx', 0o600)
      try {
        fs.writeFileSync(fd, `${headText(a)}\n`)
        fs.fsyncSync(fd)
      } finally {
        fs.closeSync(fd)
      }
      replace(tmp, target)
    } catch (e) {
      drop()
      throw failed('감사 앵커를 쓸 수 없다', e)
    }
  }

  /**
   * 파일의 이름까지 디스크에 내린다 — 리눅스의 일부 파일시스템에서는 파일의 fsync 가 그 이름을 내리지 않는다. 실패는
   * 넘긴다: Windows 는 디렉터리를 열지 못하고, 여기서 막으면 그런 파일시스템에서는 기록이 영영 안 된다.
   */
  const syncNames = (): void => {
    try {
      const fd = fs.openSync(root, 'r')
      try {
        fs.fsyncSync(fd)
      } finally {
        fs.closeSync(fd)
      }
    } catch {
      // 위의 까닭.
    }
  }

  /** 이미 있는 조각을 앵커보다 먼저 디스크에 내린다. */
  const syncSegment = (file: string): void => {
    try {
      const fd = fs.openSync(file, 'r+')
      try {
        fs.fsyncSync(fd)
      } finally {
        fs.closeSync(fd)
      }
    } catch (e) {
      throw failed('감사 줄을 디스크에 내릴 수 없다', e)
    }
    syncNames()
  }

  /**
   * **B-3 — tail 캐시.** 매 이벤트마다 전체를 읽으면 O(n²) 이고, `begin` 은 실행 전 경로라 느려지면 곧 거부가 된다.
   *
   * 캐시를 그냥 믿지 않는다(R33-02) — 그 자리에 **그 줄이 아직 있는지** 매번 확인하고, 그 뒤에 남이 붙인 것만 더 센다.
   *
   * ⚠ 프로세스가 살아 있는 동안의 **중간 레코드** 같은 크기 변조는 여기서 못 잡는다. 마지막 줄만 보기 때문이다. 그 자리는
   * 부팅 1회 검증(`verify`)이다 — 매 append 마다 전수 재독은 B-3 이 금지한 것이다.
   */
  const tails = new Map<string, Tail>()

  const stillThere = (t: string, c: Tail): boolean => {
    if (c.size === 0) return true
    try {
      const fd = fs.openSync(auditSegmentOf(root, t, c.segment), 'r')
      try {
        const len = Math.min(c.size, TAIL_WINDOW)
        const buf = Buffer.alloc(len)
        if (fs.readSync(fd, buf, 0, len, c.size - len) !== len || buf[len - 1] !== NL) return false
        const last = buf.subarray(len < 2 ? 0 : buf.lastIndexOf(NL, len - 2) + 1, len - 1)
        // 저장된 `hash` 필드를 읽는 것으로는 부족하다 — 본문만 바꾸면 그대로다. 다시 셈한다(라운드34 M4).
        const row = parseLine(last, c.seq)
        return linkIssue(row, c.seq, c.prevHash, t) === undefined && row.hash === c.hash
      } finally {
        fs.closeSync(fd)
      }
    } catch {
      return false
    }
  }

  /**
   * **지금 조각의 끝을 앵커와 맞추고, 크래시의 흔적이면 잇는다**(판정은 `traceOf`). 잠금 안에서만 부른다 — 밖에서는 남이
   * 쓰는 중인 것을 깨졌다고 읽는다.
   *
   * 앵커보다 뒤의 조각은 크래시로 생기지 않는다 — 앵커를 바꾼 뒤에야 만든다. 있으면 앵커가 옛것으로 되돌아갔거나 없어진
   * 것이다. 바로 다음 번호만 보면 안 된다 — 그 조각은 운영자가 옮겨 두었을 수 있다.
   *
   * ⚠ 대가: 상태 디렉터리에 쓸 수 있는 자가 이어지는 줄 **하나**를 덧붙이면 부팅이 받아들인다. 그 권한은 위협 모델
   * 밖이고(GOVERNANCE §2-1) 이은 사실은 체인에 남는다.
   */
  const settle = (t: string): Settled => {
    const cached = tails.get(t)
    tails.delete(t)
    const anchor = readAnchor(t)
    // 앵커가 없으면 0번으로 친다 — 0번 앵커를 두지 않던 판이 첫 줄에서 죽은 모양까지 같은 표가 덮는다.
    const at = anchor ?? FIRST_HEAD
    if (auditSegmentsIn(namesIn(root), t).some((n) => n > at.segment)) {
      throw new BrokenChain({ ok: false, reason: '앵커가 가리키는 것보다 뒤의 조각이 있다' })
    }
    const file = auditSegmentOf(root, t, at.segment)
    const warm = cached?.segment === at.segment && stillThere(t, cached)
    const { tail, torn } = scan(file, t, warm ? cached : startOf(at.segment, at.from))
    const trace = traceOf(tail, torn, at)
    if (trace === undefined) {
      tails.set(t, tail)
      return { tail, anchor }
    }
    if (trace === 'torn-tail') {
      try {
        fs.truncateSync(file, tail.size)
      } catch (e) {
        throw failed('끝나지 않은 감사 줄을 지울 수 없다', e)
      }
      const tornSha256 = createHash('sha256').update(torn).digest('hex')
      return { tail, anchor, recovered: { kind: trace, tornBytes: torn.length, tornSha256 } }
    }
    // 그 줄은 fsync 전에 죽었을 수 있다. 기록할 때와 같은 순서를 지켜야 이어진 정전이 앵커를 앞세우지 못한다.
    syncSegment(file)
    const moved = { ...at, seq: tail.seq, hash: tail.hash }
    writeAnchor(t, moved)
    return { tail, anchor: moved, recovered: { kind: trace } }
  }

  /** 맞춰 보고, 이었으면 그 사실부터 적는다. */
  const ready = (t: string): Settled => {
    const st = settle(t)
    if (st.recovered === undefined) return st
    write(t, { type: 'audit.recovered', tenantId: t, ...st.recovered }, st)
    return { ...settle(t), recovered: st.recovered }
  }

  /**
   * **회전은 앵커 교체 한 번이다 (B-175).** 새 조각은 파일이 없으면 빈 것이므로 중간 상태가 없다 — 바꾸기 전에 죽으면 옛
   * 조각이고, 바꾼 뒤에 죽으면 빈 새 조각이다.
   *
   * 닫을 조각을 먼저 내린다 — 방금 자른 반쪽이 정전 뒤에 닫힌 조각에서 되살아나지 않게. 바꾼 이름도 바로 내린다 — 새 조각이
   * 먼저 디스크에 닿으면 앵커보다 뒤의 조각이 되고, 부팅은 그것을 거부한다.
   */
  const rotate = (t: string, at: Head, tail: Tail): Head => {
    syncSegment(auditSegmentOf(root, t, at.segment))
    const from = { seq: tail.seq, hash: tail.hash }
    const next: Head = { ...from, segment: at.segment + 1, from }
    writeAnchor(t, next)
    syncNames()
    return next
  }

  const write = (t: string, event: AuditEvent, { tail: end, anchor }: Settled): AuditRecord => {
    tails.delete(t)
    // 첫 줄보다 **먼저** 0번 앵커를 둔다 — 그래야 "줄은 있는데 앵커가 없다" 를 거부할 수 있다.
    if (anchor === undefined) writeAnchor(t, FIRST_HEAD)
    let at = anchor ?? FIRST_HEAD
    let tail = end
    if (tail.size >= rotateBytes) {
      at = rotate(t, at, tail)
      tail = startOf(at.segment, at.from)
    }
    const rec = build(event, tail.seq + 1, tail.hash, clock)
    const line = `${serialize(rec)}\n`
    const file = auditSegmentOf(root, t, at.segment)
    try {
      const fd = fs.openSync(file, 'a', 0o600)
      try {
        const bytes = Buffer.from(line, 'utf8')
        for (let at = 0; at < bytes.length; ) at += fs.writeSync(fd, bytes, at, bytes.length - at)
        // **체인이 앵커보다 먼저 디스크에 닿는다** — 그래야 "앵커가 앞섰다" 가 정전일 수 없고 언제나 거부할 수 있다.
        fs.fsyncSync(fd)
      } finally {
        fs.closeSync(fd)
      }
      if (tail.size === 0) syncNames()
    } catch (e) {
      rollbackOwnLine(file, tail.size, line)
      throw failed('감사 레코드를 쓸 수 없다', e)
    }
    /**
     * 앵커에서 던지면 체인에는 이미 줄이 있다. 호출자는 실패를 듣고 실행하지 않으므로(불변조건 1) 그 줄은 **유령**이다 —
     * 우리가 붙인 바이트만 되돌린다. 다만 앵커가 이미 그 줄을 가리키면 기록은 끝난 것이고, 확인할 수 없으면 줄을 남긴다 —
     * 앵커가 앞선 체인은 되돌릴 길이 없다.
     */
    try {
      writeAnchor(t, { ...at, seq: rec.seq, hash: rec.hash })
    } catch (e) {
      const now = anchorSeq(t)
      if (now === tail.seq) rollbackOwnLine(file, tail.size, line)
      if (now !== rec.seq) throw e
    }
    const size = tail.size + Buffer.byteLength(line, 'utf8')
    tails.set(t, { segment: at.segment, seq: rec.seq, hash: rec.hash, prevHash: rec.prevHash, size })
    return rec
  }

  /** 앵커가 지금 가리키는 줄. 읽지 못하면 `undefined` 다. */
  const anchorSeq = (t: string): number | undefined => {
    try {
      return readAnchor(t)?.seq
    } catch {
      return undefined
    }
  }

  const locked = <T>(t: string, run: () => T): T => {
    try {
      fs.mkdirSync(dir, { recursive: true })
    } catch (e) {
      throw failed('감사 디렉터리를 만들 수 없다', e)
    }
    const release = lock(filesOf(t).lock)
    try {
      return run()
    } finally {
      release()
    }
  }

  /** 잠금 안에서 남아 있는 임시 앵커는 전부 죽은 프로세스의 것이다. */
  const sweepTmp = (t: string): void => {
    const prefix = `${path.basename(filesOf(t).anchor)}.`
    for (const f of fs.readdirSync(dir)) {
      if (!f.startsWith(prefix) || !/^\d+\.tmp$/u.test(f.slice(prefix.length))) continue
      try {
        fs.unlinkSync(path.join(dir, f))
      } catch {
        // 디렉터리가 점유했으면 이어지는 앵커 쓰기가 말한다.
      }
    }
  }

  const judged = (t: string, run: () => VerifyResult): VerifyResult => {
    if (!isValidTenantId(t)) return { ok: false, reason: `tenantId 가 상태 파일명 규칙에 맞지 않는다: ${JSON.stringify(t)}` }
    try {
      return run()
    } catch (e) {
      if (e instanceof BrokenChain) return e.verdict
      return { ok: false, reason: e instanceof Error ? e.message : String(e), unreadable: true }
    }
  }

  const sink: AuditSink = {
    append(tenantId, event) {
      assertTenant(tenantId, event)
      return locked(tenantId, () => write(tenantId, event, ready(tenantId)))
    },
    read: (tenantId) => {
      if (!isValidTenantId(tenantId)) {
        throw new SentinelError(
          'AUDIT_WRITE_FAILED',
          `tenantId 가 상태 파일명 규칙에 맞지 않는다: ${JSON.stringify(tenantId)}`,
        )
      }
      const rows: AuditRecord[] = []
      for (const n of auditSegmentsIn(namesIn(root), tenantId)) {
        const torn = eachLine(auditSegmentOf(root, tenantId, n), 0, (bytes) => rows.push(parseLine(bytes, rows.length + 1)))
        if (torn.length > 0) throw new BrokenChain({ ok: false, brokenAt: rows.length + 1, reason: '끝나지 않은 줄' })
      }
      return rows
    },
    /**
     * **B-83 — 부팅 1회 검증.** 지금 조각을 전부 센다. 닫힌 조각은 `checkAudit` 의 몫이다(소유자 결정 1). 앞선 캐시를 버리고
     * 처음부터 센다 — 태우면 이 함수가 막으려는 바로 그 사각지대(중간 줄 동일 크기 변조)를 자기도 못 본다.
     *
     * 큰 체인을 세는 동안 남의 `begin` 을 막지 않도록 앞부분은 잠금 없이 세고, 나머지와 **판정**만 잠금 안에서 한다.
     */
    verify: (tenantId) =>
      judged(tenantId, () => {
        tails.delete(tenantId)
        try {
          const at = readAnchor(tenantId) ?? FIRST_HEAD
          tails.set(tenantId, scan(auditSegmentOf(root, tenantId, at.segment), tenantId, startOf(at.segment, at.from)).tail)
        } catch {
          // 남이 쓰는 중이었을 수 있다. 잠금 안에서 처음부터 다시 센다.
        }
        return locked(tenantId, () => {
          const { recovered } = ready(tenantId)
          return recovered === undefined ? { ok: true } : { ok: true, recovered: recovered.kind }
        })
      }),
    /**
     * **`append` 의 경로를 그대로 지난다 — 줄만 붙이지 않는다.** 체인을 `a` 로 열고, 앵커를 **같은 값으로 다시 쓴다.**
     *
     * 체인 파일이 이미 있으면 그 열기는 디렉터리 쓰기 권한을 요구하지 않는데 앵커 교체는 요구한다(라운드72). 앵커가 읽기
     * 전용이거나 그 자리를 무엇이 점유한 것도 실제로 써 봐야 드러난다. `access(W_OK)` 는 Windows 에서 거짓 초록을 준다.
     *
     * ⚠ 여기서 닫는 것은 **처음부터 못 쓰는 경우**다. 탐침이 통과한다고 다음 줄이 들어갈 공간이 있다는 뜻은 아니다.
     */
    probeWritable: (tenantId) =>
      judged(tenantId, () =>
        locked(tenantId, () => {
          const { anchor } = ready(tenantId)
          sweepTmp(tenantId)
          const at = anchor ?? FIRST_HEAD
          fs.closeSync(fs.openSync(auditSegmentOf(root, tenantId, at.segment), 'a', 0o600))
          writeAnchor(tenantId, at)
          return { ok: true }
        }),
      ),
  }
  return Object.freeze(sink)
}

/** 디렉터리의 이름들. 디렉터리가 없으면 없다. */
export function namesIn(dir: string): readonly string[] {
  try {
    return fs.readdirSync(dir)
  } catch (e) {
    if (codeOf(e) === 'ENOENT') return []
    throw failed('감사 디렉터리를 읽을 수 없다', e)
  }
}

/** Windows 는 남이 대상을 잠깐 읽는 동안의 교체를 거부한다([B-198]). 금방 풀리므로 짧게 다시 한다. */
function replace(from: string, to: string): void {
  for (let left = 10; ; left -= 1) {
    try {
      fs.renameSync(from, to)
      return
    } catch (e) {
      if (left === 0 || !['EPERM', 'EACCES', 'EBUSY'].includes(codeOf(e) ?? '')) throw e
      nap(20)
    }
  }
}
