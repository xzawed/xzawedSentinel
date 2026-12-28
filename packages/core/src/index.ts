/**
 * **공개 표면 (스펙 §10-1).**
 *
 * `package.json` 의 `exports` 가 `"."` 하나뿐이므로 deep import 도 함께 닫힌다 —
 * `@sentinel-ssh/core/dist/policy/vet.js` 는 밖에서 열 수 없다.
 *
 * **`vet` 을 export 하지 않는다.** 그것이 진짜 열쇠다 — `vet(evil, …)` 로 `Vetted` 를
 * 만들어 `adapter.exec` 에 넘기면 정책과 감사를 통째로 건너뛴다. `Vetted` 는 **타입만**
 * 나가고, 값은 이 패키지 안에서만 만들어진다. `as Vetted` 단언은 WeakMap 토큰이 없어
 * 런타임에 걸린다.
 *
 * ⚠ 이 규칙이 **막지 못하는 것**도 스펙이 적어 뒀다: **감사 없는 실행.** 어댑터는
 * `vetRecordOf` 멤버십만 보고 `audit.begin` 증명을 요구하지 않는다. 패키지 **안**의
 * 잘못된 배선이 `vet` → `adapter.exec` 를 `begin` 없이 부르는 것은 여전히 가능하다.
 * 그 층을 지키는 것은 **파이프라인 단일 진입점**과 `structure-gates.test.ts`(어댑터를
 * 꺼내 실행하는 자리를 센다)이며, **둘 다 마찰이지 봉인이 아니다.**
 */

// ── 파이프라인 — 명령의 유일한 진입점 ──────────────────────────────────────
export { runPipeline } from './pipeline.js'
export type {
  ApprovalRequest,
  Approver,
  PipelineDeps,
  PipelineResult,
  StructuredResult,
} from './pipeline.js'

// ── 오류 ────────────────────────────────────────────────────────────
export { SentinelError } from './errors.js'
export type { SentinelErrorCode } from './errors.js'

// ── 동시 수 상한 ────────────────────────────────────────────────────
export { MAX_COMMANDS_IN_FLIGHT, MAX_TUNNELS, createSlots } from './in-flight.js'
export type { Slots } from './in-flight.js'

// ── 설정 · 부팅 배선 ────────────────────────────────────────────────
export { readConfigSource } from './config/source.js'
export { canonicalJson, configPath, deepFreeze, epochOf, parseConfig, argPatternRuleCount } from './config/load.js'
export {
  HOST_PLATFORM,
  MAX_TIMEOUT_MS,
  MIN_TIMEOUT_MS,
  isValidTenantId,
  isValidTimeoutMs,
  canonicalAbsPathIssue,
  pathUnderIssue,
  sameHostId,
} from './config/schema.js'
export { deceptiveMatcher, hasDeceptive } from './text/deceptive.js'
export type { AllowRule, ArgRule, AuthConfig, HostConfig, PathPlatform, SentinelConfig, TransferConfig } from './config/schema.js'
export { checkStateDirectory, checkStatePermissions } from './config/permissions.js'

export { createFileInventory, forAuditDetail, forMessage } from './inventory/file-inventory.js'
export type { HostInventory, ResolvedHost } from './inventory/types.js'

export { localPrincipal } from './principal.js'
export type { Principal } from './principal.js'

export { createPolicyEngine } from './policy/engine.js'
export type { Decision, PolicyEngine } from './policy/engine.js'
export { RISKY_ARGV0, isRiskyArgv0 } from './policy/rules.js'
// 부팅 경고의 **문안 단일 정의**(B-152) — 서버가 자기 문안을 따로 찍던 자리다.
export { riskyArgv0Warnings, splitWordWarnings } from './policy/allowlist.js'

// ── 승인 · 세션 grant ───────────────────────────────────────────────
export { recordAnswerRefusal } from './approve/answer-refusal.js'
export { denial, deniedUnasked } from './approve/denial.js'
export type { Refuse } from './approve/denial.js'
export { createGrantStore } from './approve/grant.js'
export { lifetimeNow } from './approve/lifetime-clock.js'
export { REPEAT_WINDOW_MS, createRepeatLog } from './approve/repeats.js'
export { APPROVAL_TIMEOUT_MS, SCREEN_TOTAL_MAX, SCREEN_VALUE_MAX, unavailableError } from './approve/types.js'
export type { GrantRecord, GrantScope, GrantStore } from './approve/grant.js'
export type { ApprovalAnswer, UnansweredWhy } from './approve/types.js'

// ── 감사 ────────────────────────────────────────────────────────────
export { auditDirOf, auditFilesOf, auditSegmentOf, auditSegmentsIn } from './audit/files.js'
export { checkAudit } from './audit/check.js'
export type { AuditCheck, SegmentCheck } from './audit/check.js'
export { GENESIS, createFileAuditSink, createMemoryAuditSink, verifyChain } from './audit/chain.js'
export type { Anchor, AuditEvent, AuditRecord, AuditSink, Clock, TunnelGrantRef } from './audit/chain.js'
export { REDACT_KEYS, redact } from './audit/redact.js'

// ── SSH ─────────────────────────────────────────────────────────────
// `createSsh2Adapter` 는 **export 한다** — 부팅 배선이 어댑터를 조립해 주입해야 한다.
// `exec` 가 `Vetted` 를 요구하므로, 공개 API 만 가진 코드는 넘길 값을 만들지 못한다
// (주입한 어댑터는 자기가 받은 것을 다시 쓸 수 있다 — [B-182]).
export { createSsh2Adapter } from './ssh/exec.js'
export type { SshAdapter } from './ssh/exec.js'
export { createFileTrustStore, createMemoryTrustStore, trustFileOf } from './ssh/trust-store.js'
export type { HostKeyStore, TrustEntry } from './ssh/trust-store.js'
export { makeHostVerifier } from './ssh/host-verifier.js'
export type { HostVerifier, VerifyOutcome } from './ssh/host-verifier.js'
export { parseKeyType, sameKeyBlob, sha256Fingerprint } from './ssh/key-blob.js'
export { makeHostKeyHarvester, harvestHostKey } from './ssh/harvest.js'
export type { HarvestedKey, HostKeyHarvester } from './ssh/harvest.js'
export type { ClientLike, ConnectConfig } from './ssh/exec.js'
export type { RawResult } from './ssh/collect.js'

// ── 출력 · taint ────────────────────────────────────────────────────
export { createTaintSession } from './taint/session.js'
export type { TaintRef, TaintSession, TaintSource } from './taint/session.js'

// ── 전송 (1-C) ──────────────────────────────────────────────────────
// `runTransfer` 가 유일한 진입점이다. `issueTicket` · `redeemTicket` 은 **export 하지 않는다**(`vet` 과 같은 까닭) —
// 어댑터는 표 없이 연결하지 않으므로, 공개 API 만 가진 코드는 `transfer.begin` 없이 원격에 닿지 못한다.
export { runTransfer } from './transfer/run.js'
export type {
  TransferApprovalAnswer,
  TransferApprovalRequest,
  TransferApprover,
  TransferArgs,
  TransferDeps,
  TransferResult,
} from './transfer/run.js'
export { createSsh2TransferAdapter } from './ssh/sftp.js'
export type { StageHooks, TransferAdapter } from './ssh/sftp.js'
export { realLocalFs } from './transfer/local.js'
export type { LocalFs } from './transfer/local.js'
export { MAX_CONCURRENT_TRANSFERS, MAX_TRANSFER_BYTES, MAX_TRANSFER_PATH_CHARS } from './transfer/limits.js'
export { localRootBootIssue } from './transfer/paths.js'

// ── 타입만 ──────────────────────────────────────────────────────────
export type { Intent, Operation, ShellFamily, WireCommand } from './types.js'
/** 값 생성 경로는 나가지 않는다 — `vet` 은 여기 없다. */
export type { Vetted } from './policy/vet.js'

// ── 터널 (1-T) ──────────────────────────────────────────────────────
// `openTunnel` 은 **export 한다** — 배선이 조립해야 하기 때문이다. 등재된 자원을 고르는 것은
// `resolveAllowedResource` 이고 그것은 설정만 본다. ⚠ **`FrozenResource` 는 구조 타입이라 누구나
// 지어낼 수 있다** — `openTunnel` 은 받은 것을 믿는다. 부르는 자리가 하나인 것은
// `structure-gates.test.ts` 가 센다.
export { openTunnel, tunnelChannelHint } from './tunnel/open.js'
export type {
  ForwardingClient,
  FrozenResource,
  OpenedTunnel,
  RequestedResource,
  TunnelDeps,
  TunnelServer,
  TunnelStream,
} from './tunnel/open.js'
export { createNetTunnelServer } from './tunnel/net-server.js'
export { recordTunnelRefusal } from './tunnel/refusal.js'
export { resolveAllowedResource, tunnelEpochOf } from './tunnel/resolve.js'
export { createTunnelRegistry, newTunnelId } from './tunnel/registry.js'
export type {
  CloseReason,
  RegisteredTunnel,
  TunnelCaller,
  TunnelRegistry,
} from './tunnel/registry.js'
export { createSsh2TunnelConnector } from './ssh/tunnel-connect.js'
export type { TunnelConnection, TunnelConnector } from './ssh/tunnel-connect.js'
