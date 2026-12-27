import { isUtf8 } from 'node:buffer'
import type { AuditSink } from './audit/chain.js'
import type { GrantRecord, GrantScope, GrantStore } from './approve/grant.js'
import { lifetimeNow } from './approve/lifetime-clock.js'
import type { Repeat, RepeatLog } from './approve/repeats.js'
import { deniedByHuman } from './approve/denial.js'
import { unavailableError, type ApprovalAnswer } from './approve/types.js'
import { canonicalJson } from './config/load.js'
import { isValidTimeoutMs } from './config/schema.js'
import { SentinelError, type SentinelErrorCode } from './errors.js'
import type { Slots } from './in-flight.js'
import { forAuditDetail, forMessage } from './inventory/file-inventory.js'
import { HOST_KEY_EVIDENCE_KEYS } from './tunnel/refusal.js'
import type { HostInventory, ResolvedHost } from './inventory/types.js'
import { makeEnvelope, type BodyPart } from './output/envelope.js'
import type { Decision, PolicyEngine } from './policy/engine.js'
import { isRiskyArgv0 } from './policy/rules.js'
import { vet, vetRecordOf } from './policy/vet.js'
import type { Principal } from './principal.js'
import type { RawResult } from './ssh/collect.js'
import type { SshAdapter } from './ssh/exec.js'
import type { TaintRef, TaintSession, TaintSource } from './taint/session.js'
import type { Intent } from './types.js'
import { assemble } from './wire/assemble.js'

/**
 * 승인 요청. **와이어 텍스트를 싣지 않는다 (B-33 싱크 ①).**
 *
 * `wire.text` 는 `PGPASSWORD='hunter2' 'psql'` 을 담고, 이 객체는 사람이 보는 화면과
 * 모델 컨텍스트로 나간다. Task 9(감사)·Task 10(taint)이 같은 이유로 같은 집합을 골랐고
 * 여기가 세 번째 싱크다 — **셋이 같은 모양이어야 하나만 고쳐지는 일이 없다.**
 */
export type ApprovalRequest = {
  readonly principal: Principal
  readonly hostId: string
  readonly sourceKind: 'exec' | 'shell'
  readonly argvCanonical: readonly string[]
  readonly script?: string
  readonly cwd: string | null
  /**
   * **값까지 싣는다 (B-186).** 이름만 보이면 사람이 못 본 명령을 승인한다 — `git ls-remote` 의
   * `GIT_SSH_COMMAND` 는 값이 곧 실행되는 명령이다. 값은 모델이 만든 것이라 클라이언트는 이미 갖고 있다.
   * 감사와 taint 는 남거나 모델에게 돌아가므로 여전히 `describe()` 의 이름만 받는다([B-33]).
   */
  readonly env: readonly (readonly [name: string, value: string])[]
  /** 이 요청의 승인이 창을 열 수 있는가. 못 여는데 화면이 제안하면 사람은 없는 것을 준다(라운드112 S1). */
  readonly sessionOffered: boolean
  readonly wireHash: string
  readonly reason: string
  readonly recentTaints: readonly TaintRef[]
  /** 같은 호스트에 같은 바이트가 이미 기다리거나 방금 돌았다(B-195). */
  readonly repeat?: Repeat
}

/**
 * 사람이 **범위까지** 답한다. 초판은 `'accept' | 'decline'` 이라 "무엇을 승인했는가" 가
 * 없었다 — 세션 승인은 그것을 사람이 고르는 것이므로 응답에 실려야 한다(스펙 §5).
 */
export type Approver = {
  request(req: ApprovalRequest & { readonly scope: GrantScope }): Promise<ApprovalAnswer>
}

/**
 * 스펙 §6-5 의 `structuredContent` 필드 집합.
 *
 * §7-1 흐름도는 5필드로 적지만 그것은 축약이다. 스펙 §11 이 "구현 상수 10종 미지정" 의
 * 해소 지점을 **"§6-5 상수 표 + `structuredContent` 필드 집합 고정"** 이라고 스스로
 * 지목하므로 §6-5 가 규범이다(B-35, 라운드37에서 실측으로 확정).
 *
 * MCP 응답으로 바꾸는 곳은 `packages/mcp-server/src/register.ts` 다 — 불변조건 7
 * (`core` 의 MCP 의존 금지)이 정한다. 여기는 `PipelineResult` 로 끝난다.
 */
export type StructuredResult = {
  readonly hostId: string
  readonly wireHash: string
  readonly decision: 'allow' | 'approved'
  readonly exitCode: number | null
  readonly exitSignal: string | null
  readonly coreDumped: boolean
  readonly truncated: boolean
  readonly bytesRaw: number
  readonly bytesReturned: number
  /** 스트림마다 따로 — 어느 쪽이 잘렸는지는 합계로 모른다(B-193). */
  readonly bytesRawStdout: number
  readonly bytesReturnedStdout: number
  readonly bytesRawStderr: number
  readonly bytesReturnedStderr: number
  readonly taintId: string | null
  readonly timedOut: boolean
  /** true 면 종료 코드도 신호도 없이 닫혔다 — 명령이 끝났는지 모른다(`RawResult` 의 같은 이름). */
  readonly noExitStatus: boolean
  /** true 면 출력이 오는 도중 연결이 끊겼다 — 종료 코드가 있어도 뒤가 잘렸다(`RawResult` 의 같은 이름). */
  readonly outputCut: boolean
  /** true 면 결과는 유효하나 증적이 불완전하다. */
  readonly auditIncomplete: boolean
}

export type PipelineDeps = {
  readonly inventory: HostInventory
  readonly policy: PolicyEngine
  readonly adapter: SshAdapter
  readonly audit: AuditSink
  readonly taint: TaintSession
  /** 동시에 다루는 명령의 자리. **필수다** — 잊으면 상한이 조용히 사라진다. */
  readonly slots: Slots
  /**
   * **운영자에게 가는 통로 (B-140 · 라운드76).**
   *
   * 설계 §8 이 `audit.end` 기록 실패에 **stderr 경보**를 요구하는데 실물은 그것을
   * 조용히 삼키고 있었다. [B-137] 의 통보기는 **던진 오류**만 보므로 이 경로에
   * 닿지 않는다 — 결말 기록 실패는 던지지 않기 때문이다.
   *
   * ⚠ **필수다.** 선택이면 잊을 수 있고, 잊으면 이 경로가 **다시 조용해진다** —
   * `approver?`·`grants?` 는 "없는 것이 기능" 이지만 이것은 아니다.
   * 터널(`tunnel/open.ts`·`registry.ts`)이 쓰는 것과 **같은 모양**의 문자열 싱크라
   * `core` 가 MCP 를 알 필요가 없다(불변조건 7).
   *
   * ⚠ **억제는 여기 없다.** 주입하는 쪽이 갖는다 — `runPipeline` 안에 두면 호출마다
   * 새로 생겨 무의미하고, 모듈 전역에 두면 테스트가 서로 오염된다.
   */
  readonly warn: (message: string) => void
  readonly approver?: Approver
  /** 없으면 세션 승인이 발급되지 않는다 — 매번 묻는다. */
  readonly grants?: GrantStore
  /** 되풀이된 요청을 화면이 말하게 한다. 없으면 말하지 않을 뿐이다. */
  readonly repeats?: RepeatLog
  /** 테스트 주입용. 기본은 `lifetimeNow` — grant 저장소와 같은 시계여야 한다. */
  readonly now?: () => number
  /** 테스트 주입용. 봉투 nonce 를 고정한다. */
  readonly nonceSource?: () => string
}

export type PipelineResult = { readonly structured: StructuredResult; readonly text: string }

/**
 * **호출자의 `Intent` 를 한 번만 읽어 얼린다 (불변조건 8 · 라운드62 S3-1).**
 *
 * `intent` 는 **호출자가 준 객체**다. getter·Proxy 를 달면 읽을 때마다 다른 값을 줄 수
 * 있고, `runPipeline` 은 그것을 **네 번** 읽었다 — `assemble`(와이어) · `timeoutMs` ·
 * `describe`(감사) · `policy.evaluate`(판정). 실측으로 갈렸다:
 *
 *     sent     "'rm' '-rf' '/'"    ← ssh2.exec 에 간 바이트
 *     audit    ["df","-h"]         ← 감사에 남은 것
 *     decision allow               ← 정책이 본 것
 *
 * **그것이 정확히 불변조건 8 이 금지하는 것이다** — *"정책·감사가 본 값 = `ssh2.exec` 에
 * 넘기는 문자열"*.
 *
 * ⚠ **이 방어는 이미 절반만 있었다.** 아래 `timeoutMs` 주석이 같은 위험을 적고 그것
 * **하나만** 막았다(B-24 · R39-06). 같은 논거가 `argv`·`cwd`·`env`·`script`·`kind` 에
 * 그대로 적용된다 — `kind` 를 포함하는 이유는 그것이 갈리면 **와이어는 shell 인데
 * 정책은 exec 티어**로 판정하기 때문이다.
 *
 * ⚠ **오늘 MCP 로는 안 열린다** — `tools/exec.ts` 의 `extract` 가 Zod 파싱 값으로 **새
 * 평범한 객체**를 만든다(실측). 그러나 `runPipeline` 은 `core` 의 **공개 exec 진입점**
 * 이고, 전송이 늘어나는 날(슬라이스 7 HTTP) 그 경계가 사라진다 — [B-119] 와 같은 **잠복**이다.
 *
 * 읽기 자체가 던질 수 있으므로 호출부가 `try` 로 감싼다(R37-01 과 같은 이유).
 */
function snapshotIntent(intent: Intent): Intent {
  /**
   * ⚠ **복사만 한다. 값을 바꾸지 않는다.**
   *
   * `String()`·`Number()` 를 씌우고 싶어지지만 그러면 **잘못된 입력의 결말이 달라진다** —
   * 객체가 `"[object Object]"` 가 되어 조용히 통과하고, `'2'` 가 숫자가 되어
   * `isValidTimeoutMs` 를 통과한다. 검증은 이미 각자의 자리가 있다(스키마 · `assemble` ·
   * `isValidTimeoutMs`). 이 함수의 일은 **읽기를 한 번으로 만드는 것** 하나다.
   */
  /**
   * `kind` 를 **한 번만** 읽는다 — 두 번 읽으면 분기와 복사가 갈릴 수 있다.
   *
   * ⚠ **이 한 줄은 별도 단언이 없다**(mutation 으로 확인: 여기에 읽기를 하나 더해도
   * 초록이다). 아래 필드 복사가 이미 한 모양으로 굳히기 때문이다. 그래도 남기는 이유는
   * 이 함수의 계약이 *"호출자 객체를 한 번만 읽는다"* 이고, 분기가 두 번째 읽기를
   * 쓰기 시작하면 그 계약이 조용히 깨지기 때문이다. **테스트됐다고 적지 않는다.**
   */
  const kind: Intent['kind'] = intent.kind
  const cwd = intent.cwd
  const timeoutMs = intent.timeoutMs

  if (kind === 'shell') {
    const script = (intent as { script: string }).script
    return Object.freeze({
      kind: 'shell' as const,
      script,
      ...(cwd === undefined ? {} : { cwd }),
      ...(timeoutMs === undefined ? {} : { timeoutMs }),
    })
  }

  /**
   * **`Array.from` 이다.** spread 는 iterator 를, 인덱스 접근은 `get` 을 쓴다 — Proxy 는
   * 그 둘에 **다르게 답할 수 있고**, 인용기(`argv.map`)와 매처(`[head, ...rest]`)가 각각
   * 다른 쪽을 쓴다(라운드62 S3-2). 한 번 배열로 굳혀 **양쪽이 같은 것을 보게** 한다.
   */
  const argv: readonly string[] = Object.freeze(
    Array.from((intent as { argv: readonly string[] }).argv),
  )
  const envRaw = (intent as { env?: Readonly<Record<string, string>> }).env
  // spread 는 자기 열거 속성을 **한 번씩** 읽는다 — getter 가 있어도 그 시점 값으로 굳는다.
  const env = envRaw === undefined ? undefined : Object.freeze({ ...envRaw })

  return Object.freeze({
    kind: 'exec' as const,
    argv,
    ...(cwd === undefined ? {} : { cwd }),
    ...(env === undefined ? {} : { env }),
    ...(timeoutMs === undefined ? {} : { timeoutMs }),
  })
}

/** `Intent` 에서 감사·승인·taint 가 공유하는 집합을 뽑는다. **정의를 세 군데로 갈라놓지 않는다.** */
function describe(intent: Intent, hostId: string): TaintSource & { cwd: string | null; envKeys: readonly string[] } {
  const cwd = intent.cwd ?? null
  if (intent.kind === 'shell') {
    return { hostId, sourceKind: 'shell', argvCanonical: [], script: intent.script, cwd, envKeys: [] }
  }
  return {
    hostId,
    sourceKind: 'exec',
    argvCanonical: [...intent.argv],
    cwd,
    envKeys: intent.env === undefined ? [] : Object.keys(intent.env).sort(),
  }
}

/** 승인 화면이 볼 환경변수. **화면 전용이다** — 남는 곳에는 `describe().envKeys` 를 쓴다.
 * 스냅샷을 넘겨라 — 원본을 다시 읽으면 와이어와 갈릴 수 있다(라운드112 E1). */
const envOf = (intent: Intent): ApprovalRequest['env'] =>
  intent.kind === 'shell' ? [] : Object.entries(intent.env ?? {}).sort(([a], [b]) => (a < b ? -1 : 1))

const codeOf = (e: unknown): SentinelErrorCode =>
  e instanceof SentinelError ? e.code : 'INTERNAL'

/**
 * **`detail` 화이트리스트 (B-85).**
 *
 * `redact()`(`audit/redact.ts`)는 **키 이름**만 본다 — `password`·`secret` 같은 이름은
 * 마스킹하지만, `script`·`text` 처럼 무해해 보이는 이름이 실제로 와이어 비밀(`PGPASSWORD=…`)을
 * 나르면 그대로 통과한다. 승인 경로가 그 detail 에 요청 모양 데이터를 싣는 첫 생산 경로다
 * (`pipeline.ts` 자신의 `await deps.approver.request(...)` 가 이제 그 값을 여기로 들여온다).
 *
 * 화이트리스트는 반대 방향으로 막는다: **core 가 실제로 만드는 detail 키만 통과시키고
 * 나머지는 버린다.** 새 호출부가 무슨 이름으로 무엇을 넣든, 이 목록에 없는 키는 감사에
 * 닿지 않는다 — 이름을 가리는 것이 아니라 키 자체를 버리므로 새 이름을 상상해서 막을
 * 필요가 없다.
 *
 * 아래 키는 core 에서 실행 **전에** `detail` 을 만드는 자리에서 왔다:
 *   - `chain` · `event`         ← `audit/chain.ts:134-137` (`AUDIT_WRITE_FAILED`)
 *   - `issues`                  ← `config/load.ts:49-51` (`CONFIG_INVALID`),
 *                                  `ssh/trust-store.ts` 의 `read()` (`TRUST_STORE_UNREADABLE`)
 *   - `vettedFor` · `executingOn` ← `policy/vet.ts:142-145` (`NOT_VETTED`)
 *   - `approval`                ← `approve/types.ts` (`APPROVAL_UNAVAILABLE`). 왜 답이 없었는지, 정해진 낱말 셋 가운데 하나
 *   - `windowsClosed`           ← `approve/denial.ts` (`APPROVAL_DENIED`). 닫은 세션 창의 수, 못 닫았으면 `'failed'`
 *
 * 새 호출부가 새 키를 실으려면 **여기부터** 늘린다 — 먼저 넣고 나중에 화이트리스트를
 * 넓히는 순서면 그 사이 한 번은 이 방어 없이 새어 나간다.
 */
const DETAIL_KEYS: ReadonlySet<string> = new Set([
  'chain',
  'event',
  'issues',
  'vettedFor',
  'executingOn',
  'approval',
  'windowsClosed',
])

/**
 * ⚠ **호스트키 지문은 여기로 못 들어온다 — 그 자리가 아니다 ([B-138]).**
 *
 * 라운드73 D1-1 은 불일치의 `known`/`offered` 를 이 집합에 더하라고 제안했다.
 * **실측으로 틀렸다**: 이 화이트리스트는 `security` 이벤트에만 걸리는데
 * `HOST_KEY_MISMATCH` 는 실행 **중**(어댑터)에 나므로 `end` 레코드로 간다. 그리고
 * `end` 에는 `detail` 필드가 **아예 없다**(`audit/chain.ts` 의 이벤트 타입).
 * 여기에 키를 더해도 아무 일도 일어나지 않는다 — 죽은 항목만 는다.
 *
 * 그래서 지문은 **운영자 stderr 로** 간다(B-137 의 통보기). 증적 쪽은 **[B-138] 이
 * 닫았다**(라운드75) — 아래 `END_DETAIL_KEYS` 가 `fingerprint` 를 싣는다. 초판은 이
 * 문장을 미래형으로 두었고 같은 파일 25줄 아래가 그것을 반박하고 있었다(라운드80).
 */

/**
 * **`end` 레코드의 유계 화이트리스트 (B-138 · 라운드75 S2).**
 *
 * `security` 집합(`DETAIL_KEYS`)과 **따로 둔다.** 합치면 여기를 위해 넓힌 키가
 * 실행 **전** 이벤트에도 열리고, 그 반대도 같다. 특히 `why` 는 라이브러리가 만든
 * 문자열이라 `security` 에 실리면 안 된다.
 *
 * 각 키의 출처와 경계:
 *
 * | 키 | 값의 출처 | 누가 고르나 | 경계 |
 * |---|---|---|---|
 * | `known` | 우리 신뢰 저장소의 blob 을 `sha256Fingerprint` | 운영자가 등록 | `SHA256:`+43 |
 * | `offered` | **원격이 제시한** blob 을 같은 함수로 | 원격 바이트, 우리가 해시 | 같음 |
 * | `fingerprint` | `offered` 와 같은 값의 미등록 경로 이름 | 같음 | 같음 |
 * | `keyType` | 제시된 blob 의 `parseKeyType` | 원격 바이트, 우리 파서 | 짧음 |
 * | `why` | ssh2·libuv 의 `err.message` (B-139) | **라이브러리/OS** | 1024 코드포인트 |
 *
 * **들이지 않는 것**: `script`·`text`·`argv`·`env`·본문·키 blob 원본·`identityFile`
 * 경로·스택·중첩 객체. `redact()` 는 **키 이름**만 보므로 값의 관문은 이 집합이다.
 *
 * `error` 는 최상위 문자열로 **그대로 둔다** — 기존 레코드와 테스트가 그것을 읽는다.
 */
const END_DETAIL_KEYS: ReadonlySet<string> = new Set([...HOST_KEY_EVIDENCE_KEYS, 'why'])

/** 지문·키종류는 짧고, 라이브러리 원문만 길다. 무한정은 꼬리 캐시 창을 넘긴다. */
/** 한 스트림을 본문 조각으로. 가운데가 빠졌으면 **그 자리에서** 말한다 — 앞뒤가 이어진 글로 읽히면 거짓이다(B-193). */
const streamParts = (
  name: string,
  buf: Buffer,
  gapAt: number | undefined,
  size: { readonly returned: number; readonly raw: number },
): readonly BodyPart[] => {
  if (gapAt === undefined && buf.length === 0) return []
  const kept = gapAt === undefined ? [buf] : [buf.subarray(0, gapAt), buf.subarray(gapAt)]
  const [head = '', ...tail] = kept.map((b) => b.toString('utf8'))
  return [
    // 바꿔 읽은 글자를 원격이 낸 것으로 알면 안 된다(라운드124).
    ...(kept.every((b) => isUtf8(b))
      ? []
      : [{ note: `${name} 에 UTF-8 이 아닌 바이트가 있다 — 아래에서 그 자리는 원래 값이 아니라 U+FFFD 로 보인다` }]),
    head,
    ...tail.flatMap((t) => [{ note: `${name} 가운데 ${String(size.raw - size.returned)}바이트가 빠졌다` }, t]),
  ]
}

const endDetailBound = (k: string, v: string): string => forAuditDetail(v, k === 'why' ? 1024 : 128)

/**
 * **집합은 둘, 거르는 함수는 하나 (라운드75 S2).**
 *
 * 하나로 합치면 한쪽을 위해 넓힌 키가 다른 쪽에도 열린다 — 특히 `why`(라이브러리
 * 원문)가 실행 **전** `security` 이벤트에까지 실린다. **집합을 가르는 것이 방어이고,
 * 함수를 공유하는 것이 단일 해석기**다.
 */
function whitelistDetail(
  detail: Record<string, unknown> | undefined,
  keys: ReadonlySet<string>,
  bound?: (k: string, v: string) => string,
): Record<string, unknown> | undefined {
  if (detail === undefined) return undefined
  const out: Record<string, unknown> = {}
  let any = false
  for (const k of Object.keys(detail)) {
    if (!keys.has(k)) continue
    const v = detail[k]
    if (bound === undefined) {
      out[k] = v
      any = true
      continue
    }
    // 유계 집합에서는 **문자열만** 받는다 — 중첩 객체는 증적의 크기를 못 묶는다.
    if (typeof v !== 'string') continue
    out[k] = bound(k, v)
    any = true
  }
  return any ? out : undefined
}

/**
 * 실행 **전** 거부의 흔적. 스펙 §8: 아무것도 실행되지 않았으므로 **기록 실패가 툴을
 * 막지 않는다** — best-effort 다. 실행 이후의 결말(`end`)과는 지위가 다르다.
 */
function securityEvent(audit: AuditSink, principal: Principal, e: SentinelError): void {
  const detail = whitelistDetail(e.detail, DETAIL_KEYS)
  try {
    audit.append(principal.tenantId, {
      type: 'security',
      principalId: principal.id,
      tenantId: principal.tenantId,
      code: e.code,
      ...(detail === undefined ? {} : { detail }),
    })
  } catch {
    // best-effort. 실행 전이므로 이 실패가 툴을 막지 않는다.
  }
}

/**
 * 모든 원격 작업이 여기를 통과한다. **자리부터 잡고 결과를 돌려줄 때 놓는다 (B-182)** — 승인 화면이 뜨기 전에 세야
 * 화면의 수도 함께 묶이고, 갈래마다 놓으면 하나를 잊는 날 자리가 영영 준다.
 */
export async function runPipeline(
  deps: PipelineDeps,
  principal: Principal,
  hostRef: string,
  intent: Intent,
  signal: AbortSignal,
): Promise<PipelineResult> {
  let release: () => void
  try {
    release = deps.slots.take()
  } catch (e) {
    const err = e instanceof SentinelError ? e : new SentinelError('INTERNAL', String(e))
    securityEvent(deps.audit, principal, err)
    throw err
  }
  try {
    return await runInSlot(deps, principal, hostRef, intent, signal)
  } finally {
    release()
  }
}

/**
 * **보안 불변조건 1(무감사 실행 금지)이 실제로 집행되는 지점**이다. core 에서 `inventory.resolve()` 를 부르는 곳은 여기뿐이다.
 *
 * `resolve → assemble → policy → approve → vet → epoch → audit.begin → execute →
 *  truncate → taint → audit.end`
 */
async function runInSlot(
  deps: PipelineDeps,
  principal: Principal,
  hostRef: string,
  intent: Intent,
  signal: AbortSignal,
): Promise<PipelineResult> {
  /**
   * **결말 기록 실패를 운영자에게 (B-140 · 설계 §8).**
   *
   * 문안만 만든다 — **억제는 주입한 쪽이 한다.** 여기서 하면 호출마다 새로 생겨
   * 무의미하고, 모듈 전역에 두면 테스트가 서로 오염된다(라운드76 E5).
   *
   * ⚠ **경보가 실행을 막지 않는다.** 여기 온 시점에 원격은 이미 돌았거나 이미
   * 실패했다. `warn` 이 던져도 그것 때문에 결과가 사라지면 안 된다.
   */
  const warnAuditEnd = (e: unknown): void => {
    const code = e instanceof SentinelError ? e.code : 'UNKNOWN'
    const why = e instanceof Error ? e.message : String(e)
    try {
      deps.warn(
        `[${code}] 감사 결말을 남기지 못했다 (${principal.tenantId}) — ` +
          `${forMessage(why)} · 원격은 이미 실행됐을 수 있다`,
      )
    } catch {
      // 경보 실패가 결과를 삼키면 안 된다 — 그것이 이 경로의 요점과 반대다.
    }
  }

  const fail = (e: SentinelError): never => {
    securityEvent(deps.audit, principal, e)
    throw e
  }
  const abortCheck = (): void => {
    if (signal.aborted) fail(new SentinelError('ABORTED', '요청이 취소됐다'))
  }

  abortCheck()

  // ── 1. resolve ────────────────────────────────────────────────────
  let host: ResolvedHost
  try {
    host = deps.inventory.resolve(principal, hostRef)
  } catch (e) {
    return fail(e instanceof SentinelError ? e : new SentinelError('INTERNAL', String(e)))
  }
  if (host.config.shellFamily !== 'posix-sh') {
    return fail(
      new SentinelError(
        'SHELL_FAMILY_UNSUPPORTED',
        `지원하지 않는 셸 계열: ${String(host.config.shellFamily)}`,
      ),
    )
  }

  /**
   * ── 1.5. **호출자 Intent 를 얼린다 — assemble 보다 먼저다** (불변조건 8 · 라운드62) ──
   *
   * 이 줄 아래로는 `intent` 를 **아무도 다시 읽지 않는다.** 읽으면 그 읽기가 다른 값을
   * 줄 수 있고, 그러면 와이어·정책·감사가 갈린다(`snapshotIntent` 주석에 실측이 있다).
   * 순서가 계약이다 — 스냅샷이 `assemble` **뒤**로 가면 와이어만 옛 값으로 굳는다.
   */
  let snap: Intent
  try {
    snap = snapshotIntent(intent)
  } catch (e) {
    return fail(e instanceof SentinelError ? e : new SentinelError('INTERNAL', String(e)))
  }

  // ── 2. assemble — 여기서 나온 값이 이후 전 단계의 유일한 진실이다 ──
  let op
  try {
    op = assemble(snap, host.config.shellFamily)
  } catch (e) {
    return fail(e instanceof SentinelError ? e : new SentinelError('INTERNAL', String(e)))
  }

  /**
   * **요청 timeoutMs 의 정의역 (B-24 · 라운드39 R39-06).**
   *
   * 설정의 `defaultTimeoutMs` 는 스키마가 이미 막고 있었고, 막히지 않던 것은 **요청이
   * 들고 오는 값**뿐이었다. 실측: `2_147_483_648` 이 어댑터까지 그대로 갔고
   * `setTimeout` 이 그것을 **1ms 로 접었다** — 거대한 값을 넣으면 타임아웃이 사라진다.
   *
   * MCP 툴 스키마도 같은 범위를 걸지만 **그것 하나에 기대지 않는다.** B단계에서 다른
   * 전송이 붙는 날 열린다. 술어는 `config/schema.ts` 가 갖는다 — 정의는 하나다.
   */
  /**
   * **한 번만 읽는다.** 검사할 때와 쓸 때 두 번 읽으면 그 사이에 값이 갈릴 수 있다 —
   * `intent` 는 호출자가 준 객체이고 getter 를 가질 수 있다. 첫 읽기로 통과하고 둘째
   * 읽기에서 2^31 을 돌려주면 검사가 통째로 무의미해진다.
   *
   * ⚠ **이 방어가 `timeoutMs` 하나에만 있었다는 것이 라운드62 의 발견이다.** 이제
   * `snapshotIntent` 가 `Intent` **전체**에 같은 것을 한다 — 여기서는 그 스냅샷을 읽는다.
   */
  const requestedTimeoutMs: number | undefined = snap.timeoutMs
  if (requestedTimeoutMs !== undefined && !isValidTimeoutMs(requestedTimeoutMs)) {
    return fail(new SentinelError('TIMEOUT_OUT_OF_RANGE', 'timeoutMs 가 허용 범위 밖이다'))
  }

  abortCheck()
  const desc = describe(snap, host.config.id)

  // ── 3. policy ─────────────────────────────────────────────────────
  /**
   * **판정 시점의 epoch 을 잡는다 (R37-03).**
   *
   * 승인이 `await` 를 끼우므로 판정과 `vet` 사이에 창이 있다. `vet` 이 그때의 **live**
   * epoch 을 찍으면 **낡은 결정이 새 도장으로 통과한다** — 도장이 검증하려던 것이
   * 사라진다. 도장은 **판정이 근거로 삼은 값**이어야 한다.
   */
  /**
   * **F4 (whole-branch 리뷰, Important) — `policy.evaluate`/`policy.epoch` 도
   * 주입 경계다.** `deps.approver.request` 를 감싼 것과 같은 논거: 구현이 무엇을
   * 던질지 이 파일이 통제하지 못하고, 감싸지 않으면 그 예외가 `fail()` 을 거치지
   * 않고 `runPipeline` 밖으로 샌다 — 감사 흔적 없는 유일한 거부가 하나 더 생긴다.
   */
  let policyEpochAtDecision: string
  let decision: Decision
  try {
    policyEpochAtDecision = deps.policy.epoch
    decision = deps.policy.evaluate(principal, host, snap)
  } catch (e) {
    return fail(e instanceof SentinelError ? e : new SentinelError('INTERNAL', String(e)))
  }
  let finalDecision: 'allow' | 'approved'
  let via:
    | {
        grantId: string
        grantUse: number
        minted: boolean
        /** 민트일 때만 (F5 — 스펙 §7 "승인 사건 자체도 남긴다"). */
        ttlMs?: number
        mintTaintIds?: readonly string[]
      }
    | undefined
  const repeatKey = canonicalJson([principal.tenantId, host.config.id, op.hash])
  /** 사람이 세션을 승인했다. 아직 열리지 않은 창이다. */
  let opening: { grants: GrantStore; scope: GrantScope; ttlMs: number; taintIds: readonly string[] } | undefined
  /** 사람이 이 요청을 승인했다. 앞선 거부는 `begin` 이 남은 뒤에 잊는다. */
  let accepted: (() => void) | undefined

  if (decision.kind === 'denied') {
    return fail(new SentinelError('POLICY_DENIED', decision.reason))
  }
  if (decision.kind === 'allow') {
    finalDecision = 'allow'
  } else {
    // ── 4. approve ──────────────────────────────────────────────────
    /**
     * **탑승 조건을 전부 본다**(스펙 §3-2). 하나라도 빠지면 그 축이 무방비다:
     *   sourceKind → exec 승인을 shell 이 탄다
     *   cwd/env    → 불변조건 5 가 창 크기만큼 뚫린다
     *   위험 argv0 → `env -C / A=1 sh -c '…'` 가 위의 둘을 다 우회한다
     *   approver   → 불변조건 3 이 "과거에 승인이 있었다" 로 대체된다
     *   거부된 요청 → 방금 거부한 명령이 묻지 않고 돈다
     */
    if (deps.approver === undefined) {
      return fail(
        new SentinelError(
          'APPROVAL_UNAVAILABLE',
          `승인이 필요하지만 승인 경로가 없다: ${decision.reason}`,
        ),
      )
    }

    const nowMs = (deps.now ?? lifetimeNow)()
    const rideable =
      desc.sourceKind === 'exec' &&
      desc.cwd === null &&
      desc.envKeys.length === 0 &&
      !isRiskyArgv0(desc.argvCanonical[0] ?? '')

    /**
     * **F4 — `deps.inventory.epoch`(scope 구성) · `deps.grants.find`(조회)도
     * 같은 주입 경계다.** 그리고 **F6** — `grantStore` 를 지역 상수로 한 번만
     * 잡는다. 이전 코드는 `deps.grants?.use(existing.id) ?? 1` 로 재접근했는데,
     * `existing` 이 정의되려면 이 시점의 `deps.grants` 는 이미 정의돼 있어야
     * 하므로 그 `?? 1` 은 **도달 불가능**했다 — 그런데도 도달한다면 탑승(ride)을
     * `grantUse: 1` 로 적어 **민트로 위장하는 거짓 감사 기록**을 만든다. 아래서는
     * 그 자리를 `throw` 로 바꾼다 — 조용히 지어내지 않는다.
     */
    let scope: GrantScope
    let grantStore: GrantStore | undefined
    let existing: GrantRecord | undefined
    try {
      scope = {
        tenantId: principal.tenantId,
        principalId: principal.id,
        hostId: host.config.id,
        sourceKind: 'exec',
        policyEpoch: policyEpochAtDecision,
        inventoryEpoch: deps.inventory.epoch,
      }
      grantStore = rideable ? deps.grants : undefined
      // 거부된 요청은 창이 열려 있어도 다시 묻는다(B-196).
      existing = grantStore?.declined(scope, repeatKey) === false ? grantStore.find(scope, nowMs) : undefined
    } catch (e) {
      return fail(e instanceof SentinelError ? e : new SentinelError('INTERNAL', String(e)))
    }

    if (existing !== undefined) {
      try {
        // F6 — 지어내지 않는다. `existing` 이 있다는 것은 `grantStore` 가 그것을
        // 찾아냈다는 뜻이고, 그 사이 `grantStore` 참조가 바뀔 길은 없다. 그래도
        // 타입만 믿고 넘기지 않는다 — 만에 하나 어긋나면 값 대신 예외다.
        if (grantStore === undefined) {
          throw new SentinelError('INTERNAL', 'grants 스토어 없이 grant 가 조회됐다')
        }
        via = { grantId: existing.id, grantUse: grantStore.use(existing.id), minted: false }
      } catch (e) {
        return fail(e instanceof SentinelError ? e : new SentinelError('INTERNAL', String(e)))
      }
    } else {
      /**
       * **`Approver.request()` 의 거부도 `fail()` 을 거친다 (B-85, 라운드45 R45-01).**
       *
       * `Approver` 계약은 `Promise<ApprovalAnswer>` 다 — `reject` 도 계약이 허용하는
       * 결과다. 그런데 이 호출은 이 try 가 생기기 전까지 아무 곳에도 감싸이지 않았다.
       * `elicit.ts` 가 `elicitInput` 자신의 실패를 내부에서 `{kind:'decline'}` 으로
       * 바꾸는 것은 **그 한 구현의 그 한 실패 경로**만 덮는다 — `Approver` 계약 자체를
       * 구현하는 다른 어떤 것(장래의 out-of-band 승인자·버그·전송 결함)이 `reject` 하면
       * 그 예외는 여기서 `fail()` 을 거치지 않고 `runPipeline` 밖으로 그대로 샜다.
       * 그 말은 **아무것도 실행되지 않았는데 감사 기록도 없다** — 다른 모든 거부 경로
       * (`APPROVAL_DENIED`·`APPROVAL_UNAVAILABLE`·`POLICY_DENIED` …)와 다르게 흔적이
       * 없는 유일한 축이었다. 불변조건 1 의 짝 — "모든 거부가 흔적을 남긴다" — 이
       * 이 한 자리에서 깨졌다.
       *
       * 다른 모든 호출부(`resolve`·`assemble`·`intent.timeoutMs` 읽기)와 같은 모양으로
       * 맞춘다: `SentinelError` 는 코드를 보존하고, 아니면 `INTERNAL` 로 감싼다.
       */
      // **F5 — 승인 화면이 본 recentTaints 를 한 번만 계산해 재사용한다.** 사람이
      // 승인을 결정할 때 본 taint 집합과, 민트 시점에 감사가 기록하는 taint 집합이
      // 어긋나면 안 된다 — 사이에 다른 비동기 작업이 없으므로 같은 값이다.
      const recentTaints = deps.taint.recent(3)
      let answer: ApprovalAnswer
      const asking = deps.repeats?.ask(repeatKey)
      try {
        answer = await deps.approver.request({
          principal,
          hostId: host.config.id,
          sourceKind: desc.sourceKind,
          argvCanonical: desc.argvCanonical,
          ...(desc.script === undefined ? {} : { script: desc.script }),
          cwd: desc.cwd,
          env: envOf(snap),
          sessionOffered: rideable && deps.grants !== undefined,
          wireHash: op.hash,
          reason: decision.reason,
          recentTaints,
          ...(asking?.repeat === undefined ? {} : { repeat: asking.repeat }),
          scope,
        })
      } catch (e) {
        return fail(e instanceof SentinelError ? e : new SentinelError('INTERNAL', String(e)))
      } finally {
        asking?.done()
      }
      // 떠난 요청의 화면은 승인자가 거둔다. 사람이 거부한 것으로 적지 않는다. 거꾸로 사람이 거부했으면 바로 뒤따른
      // 취소가 그것을 지우지 못한다 — 취소로 적으면 창이 열린 채 남는다.
      if (answer.kind !== 'decline') abortCheck()
      if (answer.kind === 'unavailable') {
        return fail(unavailableError(answer))
      }
      if (answer.kind !== 'accept') return fail(deniedByHuman('승인이 거부되었다', deps.grants, scope, repeatKey))
      accepted = () => deps.grants?.accepted(scope, repeatKey)
      if (answer.session && rideable && deps.grants !== undefined) {
        // 여기서 열지 않는다 — 여는 것은 `begin` 바로 앞이다(B-168).
        opening = { grants: deps.grants, scope, ttlMs: answer.ttlMs, taintIds: recentTaints.map((t) => t.id) }
      }
    }
    finalDecision = 'approved'
  }
  // ── 5. vet ────────────────────────────────────────────────────────
  const vetted = vet(op, host, {
    principal,
    decision: finalDecision,
    policyEpoch: policyEpochAtDecision,
  })
  const rec = vetRecordOf(op, host)

  /**
   * **실행 직전 epoch 재확인 — live 값과 비교한다 (R37-03, 라운드37).**
   *
   * 계획 스니펫은 `rec.inventoryEpoch !== host.inventoryEpoch` 였는데, 착지한 `vet` 이
   * 그 필드를 **`host` 에서 파생**하므로 **항진명제**다(실측: 항상 `true`).
   * 갈릴 수 있는 축은 `deps.inventory.epoch`·`deps.policy.epoch` 이고, 스니펫은
   * 인벤토리 쪽을 한 번도 읽지 않았다.
   *
   * A단계는 핫리로드가 없어 항상 통과한다. 그래도 **지금** 넣는 이유는, 나중에
   * 핫리로드가 붙을 때 vet↔execute 사이의 TOCTOU 가 **조용히** 생기지 않게 하기
   * 위해서다(스펙 §5-1). 승인이 `await` 를 끼우므로 창은 A단계에도 이미 있다.
   */
  if (rec.policyEpoch !== deps.policy.epoch || rec.inventoryEpoch !== deps.inventory.epoch) {
    return fail(new SentinelError('EPOCH_MISMATCH', '검증 이후 정책 또는 인벤토리가 바뀌었다'))
  }

  /**
   * **abort 확인은 `begin` 앞이 마지막이다 (R37-01).**
   * `begin` 뒤에 두면 그 예외가 결말 없는 `begin` 을 남긴다.
   */
  abortCheck()

  /**
   * **창은 `begin` 과 함께만 열린다 (B-168).** 마지막 취소 확인 뒤에 열고, `begin` 을 못 쓰면 되돌린다. 먼저 열면
   * 취소된 요청이 감사가 모르는 창을 남기고 다음 명령이 그것을 타고 묻지 않고 돈다(실측). 그 사이에 `await` 가 없다.
   */
  if (opening !== undefined) {
    try {
      const rec = opening.grants.mint(opening.scope, opening.ttlMs)
      via = {
        grantId: rec.id,
        grantUse: opening.grants.use(rec.id),
        minted: true,
        ttlMs: opening.ttlMs,
        mintTaintIds: opening.taintIds,
      }
    } catch (e) {
      return fail(e instanceof SentinelError ? e : new SentinelError('INTERNAL', String(e)))
    }
  }

  // ── 6. audit.begin — 실패하면 실행하지 않는다 (보안 불변조건 1) ────
  const beginEvent: Parameters<AuditSink['append']>[1] = {
    type: 'begin',
    principalId: principal.id,
    tenantId: principal.tenantId,
    hostId: host.config.id,
    sourceKind: desc.sourceKind,
    argvCanonical: desc.argvCanonical,
    ...(desc.script === undefined ? {} : { script: desc.script }),
    cwd: desc.cwd,
    envKeys: desc.envKeys,
    wireHash: op.hash,
    decision: finalDecision,
    policyEpoch: deps.policy.epoch,
    inventoryEpoch: host.inventoryEpoch,
    ...(via === undefined
      ? {}
      : {
          grantId: via.grantId,
          grantUse: via.grantUse,
          viaGrant: !via.minted,
          /**
           * **F5 (whole-branch 리뷰, Important) — 민트 사건 자체를 감사에 남긴다.**
           * 스펙 §7: "승인 사건(민트) 자체도 레코드로 남긴다: 누가 · 어느 호스트 ·
           * TTL · 그때의 `recentTaints`." 누가/어느 호스트는 이미 `principalId`·
           * `hostId` 가 있다 — 여기서 더하는 것은 TTL 과 민트 시점 taint id 뿐이다.
           * **민트일 때만** 싣는다(`via.ttlMs`/`via.mintTaintIds` 는 탑승 경로에서
           * `undefined`) — 탑승을 민트로 위장하지 않는다.
           */
          ...(via.ttlMs === undefined ? {} : { grantTtlMs: via.ttlMs }),
          ...(via.mintTaintIds === undefined ? {} : { mintTaintIds: via.mintTaintIds }),
        }),
  }
  let began: ReturnType<AuditSink['append']>
  try {
    began = deps.audit.append(principal.tenantId, beginEvent)
  } catch (e) {
    if (via?.minted === true) opening?.grants.revoke(via.grantId)
    throw e
  }
  deps.repeats?.ran(repeatKey)
  try {
    accepted?.()
  } catch {
    // 못 잊으면 한 번 더 물을 뿐이다. `begin` 이 남았으므로 여기서 멈추면 결말이 빠진다.
  }

  /**
   * **`begin` 이후는 통째로 try 안이다 (B-2 · R37-01).**
   *
   * 불변조건 1 이 요구하는 것은 "실행 전 `begin`" 만이 아니라 **모든 실행에 결말이
   * 남는 것**이다. 호스트키 미등록과 연결 실패는 **드문 경로가 아니라 기대되는 경로**다 —
   * 운영자가 `trust add` 를 하기 전까지 모든 호출이 거기로 온다.
   *
   * `timeoutMs` 계산도 안에 둔다. 계획 스니펫은 그것을 밖에 뒀는데, 거기서 동기로
   * 던지면 `catch` 에 들어가지도 못한다(실측).
   */
  const endRecord = (fields: Record<string, unknown>): void => {
    try {
      deps.audit.append(principal.tenantId, {
        type: 'end',
        tenantId: principal.tenantId,
        // R37-02. Task 9 가 `tenantId`·`beginSeq` 를 **필수**로 만들었다. 스니펫의 `end` 는
        // 둘 다 없어서 착지한 싱크가 **항상 거절**했다 — 어댑터가 던질 때마다 begin-only
        // 였다는 뜻이다(실측: AUDIT_WRITE_FAILED).
        beginSeq: began.seq,
        wireHash: op.hash,
        ...fields,
      } as Parameters<AuditSink['append']>[1])
    } catch (endErr) {
      // **같은 자리다 (B-140).** 실행이 실패해 결말을 남기려 했는데 그것마저 실패하면
      // 증적에는 **결말 없는 `begin`** 만 남는다 — 그것도 운영자가 알아야 한다.
      warnAuditEnd(endErr)
      /**
       * **결말 쓰기 실패가 원래 오류를 가리면 안 된다 (R37-01).**
       * 실측: 스니펫 모양이면 `디스크 가득` 이 밖으로 나가고 원인(`연결 실패`)이 사라져
       * 운영자가 잘못된 곳을 본다. 결말은 최선 노력이고, 진단은 원래 오류가 갖는다.
       */
    }
  }

  /**
   * **실행 이후의 실패는 결과를 *안다* (B-94).**
   *
   * 아래 catch 는 오랫동안 `bytesRaw:0 · timedOut:false` 를 하드코딩했고 주석은
   * "결과 필드는 모르므로 비운다" 였다 — 실행 **이전** 실패에 대해서는 참이지만
   * `adapter.exec` 이 돌아온 뒤로는 거짓이다. 라운드49 A5 실측: 그 값을 맞바꿔도
   * 유닛 1,166건이 전부 초록이었다(짝짓기만 보고 내용을 아무도 읽지 않았다).
   *
   * 그래서 실행 결과를 try **밖**에 둔다. `undefined` 면 아직 실행 전이라는 뜻이고
   * 그때는 예전처럼 비운다 — 반대 거짓(안 돈 명령에 바이트를 싣는 것)을 만들지 않는다.
   */
  let executed: RawResult | undefined

  try {
    const timeoutMs = requestedTimeoutMs ?? host.config.defaultTimeoutMs
    const rawResult = await deps.adapter.exec(host, vetted, signal, { timeoutMs })
    executed = rawResult

    /**
     * **취소는 성공이 아니다** (라운드44 S44-01).
     *
     * `begin` 앞이 마지막 abort 확인이므로(R37-01) 그 뒤의 취소는 아무도 보지 않았고,
     * 수집기가 돌려준 부분 결과가 **정상 종료로 감사에 남았다.** 연결 전 abort 는
     * 이미 `ABORTED` 를 던진다 — 같은 취소가 같은 코드로 끝나야 이음매가 하나다.
     * 여기서 던지면 아래 catch 가 `auditIncomplete` + `error:'ABORTED'` 로 end 를 남긴다.
     */
    if (rawResult.failure !== undefined) throw rawResult.failure
    if (rawResult.aborted) {
      const over = rawResult.exitCode !== null || rawResult.exitSignal !== null
      throw new SentinelError(
        'ABORTED',
        `수집 중 요청이 취소됐다 — ${over ? '명령은 끝났다' : '원격 명령은 계속 돌고 있을 수 있다'}`,
      )
    }

    // ── 7. truncate 는 어댑터가 읽는 시점에 이미 했다. 여기서는 합산만 한다.
    const bytesRaw = rawResult.bytesRawStdout + rawResult.bytesRawStderr
    const streams = {
      stdout: { returned: rawResult.stdout.length, raw: rawResult.bytesRawStdout },
      stderr: { returned: rawResult.stderr.length, raw: rawResult.bytesRawStderr },
    }
    const err = streamParts('stderr', rawResult.stderr, rawResult.stderrGapAt, streams.stderr)
    const body: BodyPart[] = [
      ...streamParts('stdout', rawResult.stdout, rawResult.stdoutGapAt, streams.stdout),
      ...(err.length === 0 ? [] : [{ note: '여기부터 stderr' }, ...err]),
    ]
    // **원격이 낸 바이트다** — 위 `body` 에 낀 우리 표시 줄은 표현이므로 세지 않는다
    // ([B-95] 소유자 결정 2026-09-19: 예산·`bytesRaw`·감사 `end` 와 단위를 맞춘다).
    const bytesReturned = rawResult.stdout.length + rawResult.stderr.length

    // ── 8. taint + 봉투 ───────────────────────────────────────────
    const ref = deps.taint.next({
      hostId: desc.hostId,
      sourceKind: desc.sourceKind,
      argvCanonical: desc.argvCanonical,
      ...(desc.script === undefined ? {} : { script: desc.script }),
    })
    const text = makeEnvelope({
      hostId: host.config.id,
      wireHash: op.hash,
      taintId: ref.id,
      truncated: rawResult.truncated,
      bytesRaw,
      bytesReturned,
      streams,
      body,
      ...(deps.nonceSource === undefined ? {} : { nonceSource: deps.nonceSource }),
    })

    // ── 9. audit.end ──────────────────────────────────────────────
    let auditIncomplete = false
    try {
      deps.audit.append(principal.tenantId, {
        type: 'end',
        tenantId: principal.tenantId,
        beginSeq: began.seq,
        wireHash: op.hash,
        exitCode: rawResult.exitCode,
        exitSignal: rawResult.exitSignal,
        coreDumped: rawResult.coreDumped,
        bytesRaw,
        bytesReturned,
        truncated: rawResult.truncated,
        timedOut: rawResult.timedOut,
        ...(rawResult.noExitStatus ? { noExitStatus: true as const } : {}),
        ...(rawResult.outputCut === true ? { outputCut: true as const } : {}),
        taintId: ref.id,
      })
    } catch (e) {
      // 결과는 유효하나 증적이 불완전하다 — 그 사실을 **결과에** 싣는다(모델용).
      auditIncomplete = true
      /**
       * **그리고 운영자에게 말한다 (B-140).** 여기 온 것은 **원격이 이미 돌았는데**
       * 증적에 결말이 없다는 뜻이다. 사유가 조치를 가른다 — `EPERM`·`ENOSPC` 는
       * 고치고 계속하는 것이지만 **체인 파손은 멈추는 것**이다(자르거나 덮어쓰면
       * 남은 증적까지 잃는다). 그래서 코드만이 아니라 **사유를 싣는다.**
       */
      warnAuditEnd(e)
    }

    return {
      structured: {
        hostId: host.config.id,
        wireHash: op.hash,
        decision: finalDecision,
        exitCode: rawResult.exitCode,
        exitSignal: rawResult.exitSignal,
        coreDumped: rawResult.coreDumped,
        truncated: rawResult.truncated,
        bytesRaw,
        bytesReturned,
        bytesRawStdout: streams.stdout.raw,
        bytesReturnedStdout: streams.stdout.returned,
        bytesRawStderr: streams.stderr.raw,
        bytesReturnedStderr: streams.stderr.returned,
        taintId: ref.id,
        timedOut: rawResult.timedOut,
        noExitStatus: rawResult.noExitStatus,
        outputCut: rawResult.outputCut === true,
        auditIncomplete,
      },
      text,
    }
  } catch (e) {
    /**
     * 실행 여부를 사후에 알 수 있도록 결말을 남긴다.
     *
     * **아는 것은 싣고 모르는 것만 비운다 (B-94).** `executed` 가 있으면 원격은 이미
     * 돌았으므로 그 결과가 증적의 진실이다. `taintId` 는 여전히 `null` 이다 — taint 는
     * 봉투와 함께 만들어지므로 여기 왔다는 것은 그것을 못 받았다는 뜻이다.
     */
    endRecord({
      exitCode: executed?.exitCode ?? null,
      exitSignal: executed?.exitSignal ?? null,
      bytesRaw:
        executed === undefined ? 0 : executed.bytesRawStdout + executed.bytesRawStderr,
      bytesReturned:
        executed === undefined ? 0 : executed.stdout.length + executed.stderr.length,
      truncated: executed?.truncated ?? false,
      timedOut: executed?.timedOut ?? false,
      ...(executed?.noExitStatus === true ? { noExitStatus: true as const } : {}),
      ...(executed?.outputCut === true ? { outputCut: true as const } : {}),
      taintId: null,
      auditIncomplete: true,
      error: codeOf(e),
      /**
       * **왜 그렇게 끝났는지 (B-138).** `error` 코드 하나로는 `HOST_KEY_MISMATCH` 가
       * 나도 **어떤 키가 제시됐는지** 복원할 수 없다. 성공 경로에는 붙지 않는다 —
       * 빈 객체를 쓰면 `canonicalJson` 이 그것을 남겨 해시가 이유 없이 바뀐다(실측).
       */
      ...(() => {
        const d =
          e instanceof SentinelError
            ? whitelistDetail(e.detail, END_DETAIL_KEYS, endDetailBound)
            : undefined
        return d === undefined ? {} : { detail: d }
      })(),
    })
    // 코드 없는 오류가 새면 Task 12 의 매핑과 `securityEvent` 가 깨진다(B-2).
    throw e instanceof SentinelError ? e : new SentinelError('INTERNAL', String(e))
  }
}
