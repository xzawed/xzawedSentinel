import { Console } from 'node:console'
import { syncBuiltinESMExports } from 'node:module'
import { Writable } from 'node:stream'
import {
  APPROVAL_TIMEOUT_MS,
  HOST_PLATFORM,
  MAX_COMMANDS_IN_FLIGHT,
  MAX_CONCURRENT_TRANSFERS,
  MAX_TUNNELS,
  SentinelError,
  auditDirOf,
  configPath,
  createFileAuditSink,
  createFileInventory,
  createFileTrustStore,
  createGrantStore,
  createRepeatLog,
  createSlots,
  argPatternRuleCount,
  createPolicyEngine,
  createSsh2Adapter,
  createSsh2TransferAdapter,
  createTaintSession,
  createNetTunnelServer,
  createSsh2TunnelConnector,
  createTunnelRegistry,
  forAuditDetail,
  forMessage,
  lifetimeNow,
  localPrincipal,
  localRootBootIssue,
  newTunnelId,
  openTunnel,
  parseConfig,
  realLocalFs,
  recordTunnelRefusal,
  resolveAllowedResource,
  readConfigSource,
  riskyArgv0Warnings,
  splitWordWarnings,
  denial,
  unavailableError,
  runPipeline,
  runTransfer,
  tunnelEpochOf,
  type GrantScope,
  type GrantStore,
  type PipelineDeps,
  type Refuse,
  type PipelineResult,
  type Principal,
  type HostConfig,
  type SentinelConfig,
  type Slots,
  type TransferArgs,
  type TransferDeps,
  type TunnelCaller,
  type TunnelConnector,
  type TunnelGrantRef,
  type TunnelRegistry,
  type TunnelServer,
} from '@sentinel-ssh/core'
import { createElicitApprover } from './approver/elicit.js'
import { createTransferApprover } from './approver/transfer-elicit.js'
import { createTunnelApprover } from './approver/tunnel-elicit.js'
import { createParking } from './parking.js'
import {
  ALL_TOOLS,
  PipelineOutputSchema,
  createFailureNotifier,
  errorToMcpResult,
  toMcpResult,
  toTransferResult,
} from './register.js'
import { configDirOf, stateDirOf, stateFileWarnings, type StateFs } from './state-permissions.js'
import type { ToolDef } from './tool-types.js'
import { publicHostView, publicTransferView, type PublicHostView, type TrustState } from './tools/list-hosts.js'

/**
 * **스펙 G5 — 소유자가 정한 값이다. 바꾸려면 다시 묻는다.**
 *
 * 승인 화면에서 "session" 을 고르면 이 시간만큼 같은 범위(호스트·principal·정책
 * epoch·인벤토리 epoch)의 exec 승인을 다시 묻지 않는다. 여기 **한 곳에만** 둔다 —
 * 다른 데 복사하면 그중 하나만 바뀌는 순간 나머지가 거짓말이 된다.
 */
export const GRANT_TTL_MS = 300_000

/** 터널 SSH 연결의 `readyTimeout`. exec 과 달리 요청별 `timeoutMs` 가 없다. */
export const TUNNEL_CONNECT_TIMEOUT_MS = 20_000

/**
 * `sweep()` 을 얼마나 자주 부르는가. **유예 길이가 아니다** — 그것은 설정이고
 * (`tunnels.closeGraceMs`), 이것은 "얼마나 촘촘히 들여다보는가" 다. 만료 감지가 최대
 * 이만큼 늦는다.
 */
export const TUNNEL_SWEEP_MS = 1_000

/**
 * **타이머를 실제로 건다 (R55-A4).** 훅으로 갈아끼울 수 있게 둔 이유는 테스트가 아니라
 * **부팅이** 이것을 부른다는 것을 잴 수 있게 하기 위해서다 — 라운드55 실측에서 `src` 의
 * `sweep()` 호출이 0건이고 테스트가 10건을 대행하고 있었다.
 *
 * `unref()` 는 이 타이머 때문에 프로세스가 안 끝나는 것을 막는다. ⚠ **그것이 타이머가
 * 산다는 증거는 아니다**(라운드56 A2) — 증거는 `main` 을 구동하고 시계만 넘겨 보는 것이다.
 */
export function defaultScheduleSweep(registry: TunnelRegistry): () => void {
  const t = setInterval(() => registry.sweep(), TUNNEL_SWEEP_MS)
  t.unref?.()
  return () => clearInterval(t)
}

/**
 * SDK 의 `McpServer.registerTool` 이 만족하는 **최소 모양**.
 *
 * 진짜 `McpServer` 를 테스트에서 프로토콜째 돌리는 것은 무겁다. 그래서 등록기를 이
 * 인터페이스로 받아 페이크로 콜백 **본체**를 직접 부른다. 다만 페이크로만 시험하면
 * 진짜 SDK 와 어긋나도 초록이므로, 테스트 하나가 실제 `McpServer` 를 여기에 넣는다.
 */
export type ToolRegistrar = {
  registerTool(
    name: string,
    config: {
      description?: string
      inputSchema?: never
      outputSchema?: never
      [k: string]: unknown
    },
    cb: (args: never, ctx: never) => unknown,
  ): unknown
}

/**
 * 핸들러가 받는 문맥. **시그널은 `ctx.mcpReq.signal` 이다** — `ctx.signal` 은 없다(실측).
 *
 * `elicitInput` 은 SDK 의 `ServerContext['mcpReq']` 에 실제로 있는 필드다(컴파일러로
 * 확인) — Task 4 의 elicitation `Approver`(`approver/elicit.ts`)가 이것으로 사람에게
 * 승인을 묻는다.
 *
 * `refuse` 는 물을 때 묶은 거부다. SDK 는 읽지 않는다 — 답이 이 호출이 끝난 뒤에 오는 판에서 `parking.ts` 가 쓴다(B-164).
 */
export type HandlerCtx = {
  readonly mcpReq: {
    readonly signal: AbortSignal
    readonly elicitInput: (params: {
      message: string
      requestedSchema: {
        type: 'object'
        properties: Record<string, unknown>
        required?: string[]
      }
    }, options: { readonly signal: AbortSignal; readonly timeout: number; readonly refuse: Refuse }) => Promise<{ action: 'accept' | 'decline' | 'cancel'; content?: Record<string, unknown> }>
  }
}

/**
 * **터널 런타임 — 배선이 조립해 넘긴다 (1-T Task 7b).**
 *
 * `deps` 와 같은 이유로 **선택이 아니다.** 선택이면 잊을 수 있고, 잊으면 터널 툴이
 * 런타임에야 깨진다. 설정에 `tunnels` 절이 없으면 `resolveAllowedResource` 가 **전부
 * 거부**하므로 기능은 그것으로 닫힌다 — 배선을 빼서 닫는 것이 아니다.
 */
export type TunnelRuntime = {
  readonly registry: TunnelRegistry
  /** **호스트키를 검증하는** 연결만 준다 (R55-A1). 자유 주입 `client` 를 두지 않는다. */
  readonly connector: TunnelConnector
  readonly makeServer: () => TunnelServer
  /** 열려 있거나 여는 중인 터널의 자리. 닫기와 목록은 자리를 쓰지 않는다 — 다 찼을 때 비우는 길이 그것이다. */
  readonly slots: Slots
  readonly now: () => number
  /** stderr. `localPort` 는 **여기로만** 나간다(설계 §5-1). */
  readonly warn: (message: string) => void
  /** 승인 창의 길이. grant TTL 이자 레지스트리의 `expiresAtMs` 다. */
  readonly ttlMs: number
  readonly connectTimeoutMs: number
}

/** 전송 런타임 — 부팅이 조립한다. 승인자만 없다: 화면은 요청마다의 문맥에 매인다. */
export type TransferRuntime = Omit<TransferDeps, 'approver'>

export type RegisterContext = {
  readonly config: SentinelConfig
  readonly principal: Principal
  readonly tunnels: TunnelRuntime
  readonly transfer: TransferRuntime
  /** 전송의 유일한 문. 핸들러는 어댑터를 꺼내지 않고 이것만 부른다. */
  readonly runTransfer: typeof runTransfer
  /** 주입으로 받는다 — 핸들러가 `SshAdapter` 를 직접 볼 수 없게 하는 DI 경계다. */
  readonly runPipeline: (
    deps: PipelineDeps,
    principal: Principal,
    hostRef: string,
    intent: ReturnType<Extract<ToolDef['policy'], { mode: 'pipeline' }>['extract']>,
    signal: AbortSignal,
  ) => Promise<PipelineResult>
  readonly listHosts: () => readonly PublicHostView[]
  /**
   * **운영자에게 가는 통로 (B-137).** `core` 는 MCP 를 모르고(불변조건 7) 여기는
   * `process` 를 모른다 — 터널이 이미 쓰는 것과 같은 모양이다. `main` 이 이것을
   * `io.stderr` 에 잇는다(stdout 은 불변조건 10 이 막는다).
   *
   * **필수다.** 선택이면 잊을 수 있고, 잊으면 보안 실패가 다시 조용해진다.
   */
  readonly warn: (message: string) => void
  /** **필수다.** 선택이면 잊을 수 있고, 잊으면 파이프라인 툴이 런타임에야 깨진다. */
  readonly deps: PipelineDeps
  readonly tools?: readonly ToolDef[]
}

/**
 * **모든 툴을 등록한다. 핸들러는 여기서만 만들어진다.**
 *
 * `ToolDef` 에 `handler` 를 두지 않은 이유가 이것이다 — 툴이 핸들러를 직접 들면
 * 게이트를 우회할 자리가 생긴다. 레퍼런스 프로젝트는 게이트 호출을 규율에 맡겼고
 * `ssh_db_query` 에서 그 호출이 통째로 빠져 **비게이트·무감사 RCE** 가 됐다.
 *
 * 모드 유니온은 `never` 로 닫는다 — 새 모드를 더하면 **컴파일이 깨진다.** 캐스트로
 * 뚫고 들어온 값은 런타임이 던진다. 조용히 건너뛰면 툴이 사라지고(무력화), 조용히
 * 등록하면 게이트 없는 툴이 생긴다. 둘 다 안 된다.
 */
export function registerAll(registrar: ToolRegistrar, ctx: RegisterContext): void {
  /**
   * **운영자에게 갈 것을 여기서 한 번 만든다 (B-137).**
   *
   * 억제 상태(같은 코드·호스트는 한 번만)가 이 클로저에 산다 — 툴마다 만들면
   * `ssh_exec` 의 불일치와 `ssh_exec_shell` 의 같은 불일치가 **따로 세어져** 두 번
   * 찍힌다. 등록 한 판에 하나다.
   */
  const notify = createFailureNotifier(ctx.warn)
  // 같은 이유로 한 번만 말한다 — 승인자는 요청마다 새로 생기므로 억제 상태는 여기 산다.
  const warnUnasked = onceByReason(ctx.warn)
  for (const def of ctx.tools ?? ALL_TOOLS) {
    const policy = def.policy
    let cb: (args: unknown, c: HandlerCtx) => Promise<unknown>

    if (policy.mode === 'pipeline') {
      cb = async (args, c) => {
        try {
          const intent = policy.extract(args)
          const host = hostRefOf(args)
          /**
           * **`approver` 는 요청 수명이다.** `elicitInput` 은 이 호출의 `c` 에 매인다 —
           * 부팅에는 `ctx` 가 없어 거기서 만들 수 없다(타입이 막는다). 그래서 매 호출마다
           * 새로 만들어 `ctx.deps` 위에 얹는다. `ctx.deps` 자체(그래서 `grants` 도)는
           * 부팅에서 조립된 **같은 객체**를 그대로 쓴다 — 실제 주입 의존성을 갈아끼우면
           * 감사·어댑터를 우회하게 된다.
           */
          const deps: PipelineDeps = { ...ctx.deps, approver: createElicitApprover(c, GRANT_TTL_MS, warnUnasked) }
          return toMcpResult(await ctx.runPipeline(deps, ctx.principal, host, intent, c.mcpReq.signal))
        } catch (e) {
          // 여기서 안 잡으면 SDK 가 자기 형식으로 감싸 **코드가 사라진다** (B-35).
          notify(e, hostIdOf(args))
          return errorToMcpResult(e)
        }
      }
    } else if (policy.mode === 'local-only') {
      cb = () => {
        try {
          const view = { hosts: ctx.listHosts(), transfer: publicTransferView(ctx.config.transfer) }
          return Promise.resolve({
            structuredContent: view,
            content: [{ type: 'text' as const, text: JSON.stringify(view, null, 2) }],
            isError: false,
          })
        } catch (e) {
          notify(e)
          return Promise.resolve(errorToMcpResult(e))
        }
      }
    } else if (policy.mode === 'tunnel') {
      /**
       * **터널 전용 모드 — 게이트 3 이 여기를 요구한다 (라운드53 A5).**
       *
       * 게이트 1(grant 격리)·2(동결 dst)는 **코어 게이트**라, 터널 툴이 `local-only` 나
       * 이름 분기로 등록되면 **한 번도 안 닿는다** — 둘 다 초록인 채로 무승인·무감사
       * open 이 착지한다. 그래서 등록 표면 자체를 갈라 둔다.
       *
       * 승인 화면도 **전용**이다(`createTunnelApprover`). exec 화면은 `"session" 을
       * 고르면 … **exec** 을 묻지 않고 실행합니다` 라고 적으므로, 재사용하면
       * 사람이 **exec 세션을 준 줄 알고 터널 창을 준다**(라운드53 A3 · 라운드48 클래스).
       */
      const op = policy.op
      cb = async (args, c) => {
        try {
          return toTunnelResult(await runTunnelOp(op, ctx, args, c, warnUnasked))
        } catch (e) {
          if (op === 'open') {
            const a = args as { host: string; remoteHost: string; remotePort: number }
            recordTunnelRefusal(ctx.deps.audit, { ...callerOf(ctx), ...a }, e)
          }
          // 여기서 안 잡으면 SDK 가 자기 형식으로 감싸 **코드가 사라진다** (B-35).
          notify(e, hostIdOf(args))
          return errorToMcpResult(e)
        }
      }
    } else if (policy.mode === 'transfer') {
      const { direction } = policy
      cb = async (args, c) => {
        try {
          const deps: TransferDeps = { ...ctx.transfer, approver: createTransferApprover(c, warnUnasked) }
          return toTransferResult(await ctx.runTransfer(deps, ctx.principal, direction, args as TransferArgs, c.mcpReq.signal))
        } catch (e) {
          // 거부는 `runTransfer` 가 이미 감사에 적었다.
          notify(e, hostIdOf(args))
          return errorToMcpResult(e)
        }
      }
    } else {
      // 폐쇄 유니온의 런타임 절반. 타입상 도달 불가이므로 `never` 가 된다.
      const unreachable: never = policy
      throw new SentinelError(
        'INTERNAL',
        `알 수 없는 policy 모드: ${String((unreachable as { mode?: unknown }).mode)}`,
      )
    }

    registrar.registerTool(
      def.name,
      {
        description: def.description,
        inputSchema: def.inputSchema as never,
        ...(policy.mode === 'pipeline' ? { outputSchema: PipelineOutputSchema as never } : {}),
      },
      cb,
    )
  }
}

// ── 터널 배선 (1-T Task 7b) ─────────────────────────────────────────

/** 모델에게 가는 모양. **`localPort` 도 `server` 도 없다** — 설계 §5-1. */
type TunnelView = Record<string, unknown>

function toTunnelResult(view: TunnelView): {
  structuredContent: TunnelView
  content: { type: 'text'; text: string }[]
  isError: false
} {
  return {
    structuredContent: view,
    content: [{ type: 'text' as const, text: JSON.stringify(view, null, 2) }],
    isError: false,
  }
}

function callerOf(ctx: RegisterContext): TunnelCaller {
  return { tenantId: ctx.principal.tenantId, principalId: ctx.principal.id }
}

function runTunnelOp(
  op: 'open' | 'close' | 'list',
  ctx: RegisterContext,
  args: unknown,
  c: HandlerCtx,
  warnUnasked: (message: string) => void,
): Promise<TunnelView> {
  if (op === 'open') return openTunnelInSlot(ctx, args, c, warnUnasked)
  if (op === 'close') return Promise.resolve(closeTunnelOp(ctx, args))
  return Promise.resolve({ tunnels: listTunnelsOp(ctx) })
}

/** 못 열었으면 여기서 자리를 놓고, 열었으면 터널이 닫힐 때 놓는다(B-182). */
async function openTunnelInSlot(
  ctx: RegisterContext,
  args: unknown,
  c: HandlerCtx,
  warnUnasked: (message: string) => void,
): Promise<TunnelView> {
  const release = ctx.tunnels.slots.take()
  try {
    return await openTunnelOp(ctx, args, c, warnUnasked, release)
  } catch (e) {
    release()
    throw e
  }
}

/**
 * **열기 — 순서가 계약이다 (라운드55 · 라운드56).**
 *
 *     resolve(동결)  → 미등재면 TUNNEL_NOT_ALLOWED. **묻지 않는다**(천장)
 *     → grants.find  → 없으면 승인
 *     → connect(호스트키 검증)
 *     → session 이면 mint  (session:false 면 **민트하지 않는다** — B-121 · 연결 뒤다 — B-168)
 *     → openTunnel → registry.add → 반환
 *
 * ⚠ **`resolve` 가 `find` 앞이다.** 뒤로 옮기면 조인 `allowOpen` 을 grant 가 뚫는다.
 * `tunnelEpoch`(B-118)이 그 의존을 없앴지만 **순서도 그대로 둔다** — 두 방어가 같은
 * 구멍을 덮는 것은 낭비가 아니다.
 */
async function openTunnelOp(
  ctx: RegisterContext,
  args: unknown,
  c: HandlerCtx,
  warnUnasked: (message: string) => void,
  releaseSlot: () => void,
): Promise<TunnelView> {
  const a = args as { host: string; remoteHost: string; remotePort: number }
  const rt = ctx.tunnels
  const requested = { remoteHost: a.remoteHost, remotePort: a.remotePort }

  /**
   * `PipelineDeps.grants` 는 optional 이다(exec 은 없어도 돈다 — 그때는 매번 묻는다).
   * **터널은 그럴 수 없다** — 창을 조회할 수도 되돌릴 수도 없으면 승인 상태를 잃은
   * 채로 여는 것이고, 그것은 불변조건 3 의 "승인 불가" 와 같다.
   */
  const grants: GrantStore | undefined = ctx.deps.grants
  if (grants === undefined) {
    throw new SentinelError(
      'APPROVAL_UNAVAILABLE',
      'grant 저장소가 배선되지 않았다 — 승인 상태를 잃은 채로 터널을 열지 않는다',
    )
  }

  // 1. **천장.** 승인으로도 열 수 없으므로 화면을 띄우지 않는다(불변조건 4 둘째 문장).
  const frozen = resolveAllowedResource(ctx.config, a.host, requested)
  const host = ctx.deps.inventory.resolve(ctx.principal, a.host)

  /**
   * `resolve` 가 통과했으므로 `tunnels` 절은 **반드시 있다**(없으면 전부 거부한다).
   * 그래도 `??` 로 기본값을 지어내지 않는다 — 그러면 **설정이 말하지 않은 상한**이
   * 조용히 생기고, 그것이 불변조건 9 가 금지하는 폴백 체인이다. 우리 불변식이
   * 깨진 것이므로 `INTERNAL` 이다.
   */
  const tunnelsCfg = ctx.config.tunnels
  if (tunnelsCfg === undefined) {
    throw new SentinelError('INTERNAL', 'resolve 가 통과했는데 tunnels 절이 없다')
  }

  // 2. scope 는 **동결 튜플 하나**에서 만든다 — 리터럴을 따로 쓰면 mint 와 find 의
  //    `canonicalJson` 이 갈려 방금 준 창을 못 찾는다(라운드54 A1).
  const scope: GrantScope = {
    sourceKind: 'tunnel',
    tenantId: ctx.principal.tenantId,
    principalId: ctx.principal.id,
    hostId: frozen.hostId,
    remoteHost: frozen.remoteHost,
    remotePort: frozen.remotePort,
    policyEpoch: ctx.deps.policy.epoch,
    inventoryEpoch: host.inventoryEpoch,
    tunnelEpoch: tunnelEpochOf(ctx.config),
  }

  // 3. 창이 있으면 타고, 없으면 묻는다.
  const nowMs = rt.now()
  const existing = grants.find(scope, nowMs)
  let grant: TunnelGrantRef = { kind: 'once' }
  /** **이번 호출이 민트한 것만** 되돌린다. 타고 온 창은 남의 것이다. */
  let mintedId: string | undefined
  /** 사람이 세션을 승인한 시각과 길이. 창은 연결이 선 뒤에 연다. */
  let session: { readonly answeredMs: number; readonly ttlMs: number } | undefined
  /**
   * **이 터널을 허가한 창이 끝나는 시각 (라운드60 S4-1).**
   *
   * 초판은 `nowMs + ttlMs` 를 **항상** 썼다. 그러면 세션 창이 끝나기 직전에 연 터널이
   * **거기서부터 다시 온전한 창**을 산다 — 사람이 승인한 것은 한 창인데 마지막 순간의
   * open 이 창을 하나 더 사는 셈이고, 반복하면 끝없이 이어진다(Grok 실측: grant 가
   * `301000` 에 죽는데 터널은 `600000` 까지 살았다).
   *
   * 터널 안은 정책도 감사도 못 본다(설계 §2-1) — **기간이 유일한 상한**이다.
   * 그 상한이 늘어나는 것은 곧 무감사 포워딩이 늘어나는 것이다.
   */
  let windowEndsMs: number

  if (existing !== undefined) {
    grants.use(existing.id)
    grant = { kind: 'session', id: existing.id, minted: false }
    // **타고 온 창의 끝**이다. 새로 재지 않는다.
    windowEndsMs = existing.expMs
  } else {
    const refuse = denial('사람이 터널 승인을 거부했다', grants, {
      tenantId: ctx.principal.tenantId,
      principalId: ctx.principal.id,
      hostId: host.config.id,
    })
    const answer = await createTunnelApprover(c, rt.ttlMs, warnUnasked).request({
      hostId: frozen.hostId,
      remoteHost: frozen.remoteHost,
      remotePort: frozen.remotePort,
      reason: `${a.host} 의 등재된 자원으로 터널을 엽니다`,
      recentTaints: ctx.deps.taint.recent(3),
      refuse,
    })
    /**
     * **거부와 물어볼 수 없었던 것을 가른다 (Task 8).** 둘 다 DENY 이지만 운영자가
     * 고칠 곳이 다르다 — 전자는 사람, 후자는 클라이언트(elicitation 미지원)나 전송이다.
     * `errors.ts` 가 `TUNNEL_NOT_ALLOWED` 에 대해 적은 것과 같은 논거다.
     */
    // 거부는 바로 뒤따른 취소에 지워지지 않는다 — exec 과 같다(`pipeline.ts`).
    if (answer.kind !== 'decline' && c.mcpReq.signal.aborted) throw new SentinelError('ABORTED', '승인을 기다리다 취소됐다')
    if (answer.kind === 'unavailable') throw unavailableError(answer)
    if (answer.kind !== 'accept') throw refuse()
    const answeredMs = rt.now()
    if (answer.session) session = { answeredMs, ttlMs: answer.ttlMs }
    // **B-121** — `once` 는 창을 남기지 않는다(`grant` 의 초깃값). 그래도 터널의 수명은
    // 유계여야 하므로 같은 길이를 준다. 세션이면 아래에서 창의 끝으로 바뀐다.
    windowEndsMs = answeredMs + rt.ttlMs
  }

  /** 실패하면 **이번에 민트한 창**을 되돌린다 — 안 하면 다음 open 이 화면을 안 본다. */
  const undoMint = (): void => {
    if (mintedId !== undefined) grants.revoke(mintedId)
  }

  // 4. **호스트키가 검증된 연결** (R55-A1). 커넥터가 연결마다 verifier 를 만든다.
  const conn = await rt.connector.connect(host, {
    signal: c.mcpReq.signal,
    timeoutMs: rt.connectTimeoutMs,
  })

  // 연결하는 사이 떠났거나 창이 끝났으면 열지 않는다. 연결은 몇 초씩 걸리고 그동안 아무도 안 본다.
  // 탄 창은 그것을 연 요청이 실패해 되돌렸을 수도 있다(라운드117). 새 창이 섰으면 그것을 탄 것이다 —
  // 없어진 창을 감사에 적지 않는다.
  const standing = existing === undefined ? undefined : grants.find(scope, rt.now())
  const windowGone = existing !== undefined && standing === undefined
  if (standing !== undefined) {
    grant = { kind: 'session', id: standing.id, minted: false }
    windowEndsMs = standing.expMs
  }
  if (c.mcpReq.signal.aborted || windowGone || rt.now() > windowEndsMs) {
    conn.end()
    throw c.mcpReq.signal.aborted
      ? new SentinelError('ABORTED', '연결하는 사이 취소됐다')
      : new SentinelError('APPROVAL_DENIED', '연결하는 사이 승인한 시간이 끝났다. 다시 열면 다시 묻는다')
  }

  /**
   * **창은 연결이 선 뒤에 연다 (B-168).** 연결을 기다리는 동안 열려 있으면 다른 요청이 그것을 타고, 연결이
   * 실패하면 되돌린 — 감사가 모르는 — 창으로 열린 터널이 남는다. 바로 다음이 `tunnel.open` 기록이다.
   * 길이는 승인한 때부터 센다. 저장소가 자기 시계로 찍은 끝을 쓴다 — 여기서 다시 더하면 둘이 갈린다.
   */
  if (session !== undefined) {
    const rec = grants.mint(scope, session.ttlMs - (rt.now() - session.answeredMs))
    mintedId = rec.id
    grant = { kind: 'session', id: rec.id, minted: true }
    windowEndsMs = rec.expMs
  }

  // 5. 감사 → listen → 감사 → 연결마다 forwardOut. 순서는 `openTunnel` 이 소유한다.
  const tunnelId = newTunnelId()
  let opened
  try {
    opened = await openTunnel(
      {
        client: conn.client,
        uplink: conn.uplink,
        audit: ctx.deps.audit,
        makeServer: rt.makeServer,
        frozen,
        principalId: ctx.principal.id,
        tenantId: ctx.principal.tenantId,
        tunnelId,
        grant,
        warn: rt.warn,
        maxConcurrent: tunnelsCfg.maxConcurrent,
        expired: () => rt.now() > windowEndsMs,
      },
      requested,
    )
  } catch (e) {
    conn.end()
    undoMint()
    throw e
  }

  // 6. **등록에 실패하면 리스너를 닫는다** — 레지스트리 밖 리스너는 `sweep` 이 못 닫는다.
  try {
    rt.registry.add({
      tunnelId,
      hostId: frozen.hostId,
      principalId: ctx.principal.id,
      tenantId: ctx.principal.tenantId,
      expiresAtMs: windowEndsMs,
      bytes: () => opened.bytes(),
      refuseNew: () => opened.refuseNew(),
      close: () => {
        // 먼저 놓는다 — 아래 둘이 던져도 터널은 목록에서 이미 빠졌다.
        releaseSlot()
        opened.close()
        conn.end()
      },
    })
  } catch (e) {
    opened.close()
    conn.end()
    undoMint()
    throw e
  }

  // 등록한 **뒤에** 듣는다. 그 사이에 끊겼으면 듣는 순간 불리므로 놓치지 않는다(B-169).
  opened.onDisconnect(() => {
    rt.registry.disconnected(tunnelId)
    const why = conn.hostKeyRefusal()
    if (why === undefined) return
    recordTunnelRefusal(ctx.deps.audit, { ...callerOf(ctx), ...frozen, host: frozen.hostId }, why, 'tunnel.rekey')
    rt.warn(`터널 ${tunnelId} 는 끊긴 것이 아니라 거절됐다 — [${why.code}] ${why.message}`)
  })

  // 7. **포트는 사람에게만.** 모델에게 주면 `127.0.0.1:<port>` 에 붙어 세션을 그대로 읽는다.
  try {
    rt.warn(
      `터널 ${tunnelId} 가 127.0.0.1:${String(opened.localPort)} 에 열렸다 ` +
        `(${frozen.hostId} → ${frozen.remoteHost}:${String(frozen.remotePort)})`,
    )
  } catch {
    // 터널은 이미 열렸다. 던지면 자리는 놓이고 터널은 남는다(B-182). 포트는 감사의 `tunnel.bound` 에도 있다.
  }

  return {
    tunnelId,
    hostId: frozen.hostId,
    remoteHost: frozen.remoteHost,
    remotePort: frozen.remotePort,
    expiresAt: new Date(windowEndsMs).toISOString(),
  }
}

/**
 * 닫기. **소유자만** 닫을 수 있고, 남의 터널과 없는 id 는 **같은 오류**다 (B-119) —
 * 다르게 답하면 그 차이가 열거 오라클이 된다.
 */
function closeTunnelOp(ctx: RegisterContext, args: unknown): TunnelView {
  const id = (args as { tunnelId: string }).tunnelId
  const done = ctx.tunnels.registry.closeNow(callerOf(ctx), id)
  if (done === undefined) {
    throw new SentinelError('TUNNEL_NOT_FOUND', '그런 터널이 없다')
  }
  return { tunnelId: id, closed: true, ...(done.audited ? {} : { auditIncomplete: true }) }
}

/** 목록. **`localPort` 는 없다**(설계 §5-1) — 모델에게 필요한 것은 닫을 `tunnelId` 뿐이다. */
function listTunnelsOp(ctx: RegisterContext): TunnelView[] {
  return ctx.tunnels.registry.list(callerOf(ctx)).map((t) => ({
    tunnelId: t.tunnelId,
    hostId: t.hostId,
    expiresAt: new Date(t.expiresAtMs).toISOString(),
  }))
}

/** `host` 는 `Intent` 에 들어가지 않으므로 따로 꺼낸다. 스키마가 이미 `string` 을 보장했다. */
/**
 * 통보용 호스트 이름. **던지지 않는다** — 통보가 요청을 죽이면 안 된다.
 * `hostRefOf` 는 인자가 없으면 던지는데, 그 던짐 자체가 통보 대상일 수 있다.
 */
function hostIdOf(args: unknown): string | undefined {
  const host = (args as { host?: unknown }).host
  return typeof host === 'string' && host !== '' ? host : undefined
}

function hostRefOf(args: unknown): string {
  const host = (args as { host?: unknown }).host
  if (typeof host !== 'string' || host === '') {
    throw new SentinelError('HOST_NOT_FOUND', 'host 인자가 없다')
  }
  return host
}

// ── 부팅 ────────────────────────────────────────────────────────────

export type BootIo = {
  readonly env: NodeJS.ProcessEnv
  readonly homedir: () => string
  readonly readFile: (p: string) => string | Uint8Array
  readonly stderr: (s: string) => void
  readonly exit: (code: number) => never
}

export function bootConfig(io: BootIo): SentinelConfig {
  const p = configPath(io.env, io.homedir())
  // MCP 클라이언트는 `SENTINEL_SSH_CONFIG` 를 흘릴 수 있고, 그러면 기본 경로의 설정으로 뜬다. 말하지 않으면 모른다.
  io.stderr(`[설정] ${forAuditDetail(p, 1024)}\n`)
  let source: string | Uint8Array
  try {
    source = io.readFile(p)
  } catch (e) {
    throw new SentinelError('CONFIG_INVALID', '설정 파일을 읽을 수 없다', {
      issues: [e instanceof Error ? e.message : String(e)],
    })
  }
  return parseConfig(readConfigSource(source))
}

/**
 * **stdout 청정 가드 (불변조건 10).**
 *
 * 한 줄이면 stdio MCP 가 죽는다. `no-restricted-properties` 린트는 **우리 코드만** 보고
 * 의존성의 `console.log` 는 못 막는다(B-19). 그래서 런타임에 `console` 의 메서드를 stderr 로
 * 돌린다 — 삼키지 않는다. 진단을 없애면 다음 사람이 눈이 먼다.
 *
 * **메서드를 골라 적지 않는다 (F112).** `log`·`info`·`debug` 셋만 돌렸더니 `dir`·`table`·`group` 이
 * 그대로 stdout 에 썼다. 두 출구가 모두 stderr 인 `Console` 에서 전부 가져오고, 이미 stderr 로
 * 가는 `error`·`warn` 만 둔다. 객체를 바꾸지 않고 메서드를 바꾼다 — `node:console` 을 import 한
 * 쪽도 같은 객체를 쥔다. `import { log } from 'node:console'` 처럼 이름으로 들여온 것은 옛 함수를 쥐므로 그 연결도 다시 맺는다.
 *
 * `process.stdout.write` 자체는 막지 않는다 — **전송이 그것을 쓴다.**
 */
export function installStdoutGuard(sink?: {
  stdout: (s: string) => void
  stderr: (s: string) => void
}): () => void {
  const err =
    sink === undefined
      ? process.stderr
      : new Writable({
          write: (chunk, _encoding, done) => {
            sink.stderr(String(chunk))
            done()
          },
        })
  const live = console as unknown as Record<string, unknown>
  const quiet = Object.entries(new Console({ stdout: err, stderr: err })).filter(([name]) => name !== 'error' && name !== 'warn')
  const saved = quiet.map(([name]) => [name, live[name]] as const)
  Object.assign(live, Object.fromEntries(quiet))
  syncBuiltinESMExports()
  return () => {
    Object.assign(live, Object.fromEntries(saved))
    syncBuiltinESMExports()
  }
}

/** 부팅이 조립한 것. 전송이 따로 만들지 않고 `deps` 와 나눠 쓴다 — 싱크가 둘이면 체인이 갈린다. */
export type BuiltDeps = {
  readonly deps: PipelineDeps
  readonly trust: (host: HostConfig) => TrustState
  readonly tunnelConnector: TunnelConnector
  readonly transfer: TransferRuntime
}

export type BootHooks = {
  /** 등록이 끝난 서버 둘을 받는다. 어느 쪽을 쓸지는 클라이언트가 고른 판이 정한다(B-164). */
  readonly connect: (legacy: ToolRegistrar, modern: ToolRegistrar) => Promise<void>
  /**
   * stdout 가드. 기본값이 진짜 가드다. 진입점에 두면 **아무 테스트도 그것이 실제로
   * 걸리는지 못 본다**(라운드40 R40-07) — 부팅의 일부여야 잰다.
   */
  readonly installGuard?: () => () => void
  readonly buildDeps?: (cfg: SentinelConfig, io: BootIo) => BuiltDeps
  /**
   * `sweep()` 스케줄러. 기본값이 진짜 타이머다 — 진입점에 두면 **아무 테스트도 그것이
   * 실제로 걸리는지 못 본다**(라운드40 R40-07 과 같은 논거).
   */
  readonly scheduleSweep?: (registry: TunnelRegistry) => () => void
  /**
   * 새 판에서 도는 것과 기다리는 것을 끊고 터널을 전부 닫아 기록하는 함수를 받는다. 전송이 닫히거나 종료 신호가 왔을 때 부를 사람은
   * 진입점이다(B-174).
   */
  readonly onShutdown?: (shutdown: () => void) => void
  /** 옛 판의 서버. */
  readonly registrar?: ToolRegistrar
  /** `2026-07-28` 판의 서버. */
  readonly modern?: ToolRegistrar
  /**
   * 상태 파일 점검이 보는 파일시스템(B-152). 기본값이 진짜 `fs`·`process.platform` 이다 —
   * 시험이 플랫폼과 모드를 흔들 수 있게 주입으로 연다.
   */
  readonly stateFs?: StateFs
}

/** 테스트가 감쌀 수 있게 export 한다 — 실배선 조립기를 아무도 실제로 돌리지 않으면
 * `trust: () => 'ok'` 같은 스텁이 초록으로 살아남는다(라운드40 R40-03b). */
/**
 * **같은 사유는 한 번만 (B-140 · 라운드76 E3).**
 *
 * 모델은 같은 요청을 수십 번 보낼 수 있고, 매번 찍으면 운영자 로그가 덮여 **진짜
 * 신호가 묻힌다.** 키는 **문안 전체**다 — 사유가 다르면(디스크 가득 → 체인 파손)
 * 조치가 갈리므로 **둘 다 찍혀야 한다.**
 *
 * 프로세스 수명이다. 재시작하면 다시 한 번 찍는다 — 그것이 의도다.
 */
export function onceByReason(sink: (message: string) => void): (message: string) => void {
  const seen = new Set<string>()
  return (message) => {
    if (seen.has(message)) return
    // **보낸 뒤에 적는다 (B-165 F344).** 먼저 적으면 실패한 통보가 보낸 것으로 남아 다시 나가지 않는다.
    sink(message)
    seen.add(message)
  }
}

export function defaultBuildDeps(cfg: SentinelConfig, io: BootIo): BuiltDeps {
  const stateDir = stateDirOf(io.env, io.homedir())
  const store = createFileTrustStore(stateDir)
  const inventory = createFileInventory(cfg)
  const warn = onceByReason((m) => io.stderr(`[감사] ${m}\n`))
  const deps: PipelineDeps = {
    inventory,
    policy: createPolicyEngine(cfg),
    // 어댑터가 저장소와 테넌트를 받아 **자기 안에서** verifier 를 만든다 — 우리가
    // 만들어 넘기면 검증자를 갈아끼울 자리가 하나 더 생긴다.
    adapter: createSsh2Adapter({ store, tenantId: cfg.tenantId }),
    audit: createFileAuditSink(auditDirOf(stateDir), () => new Date()),
    taint: createTaintSession(),
    // 프로세스 수명이다 — 요청마다 만들면 아무것도 묶지 못한다(B-182).
    slots: createSlots(
      MAX_COMMANDS_IN_FLIGHT,
      `명령 ${String(MAX_COMMANDS_IN_FLIGHT)}개가 이미 돌거나 승인을 기다리고 있어 이 명령은 실행하지 않았다. 하나가 끝난 뒤 다시 보낸다. 승인 화면이 쥔 자리는 사람이 답하거나 화면이 만료되면(길어야 ${String(APPROVAL_TIMEOUT_MS / 60_000)}분) 빈다`,
    ),
    /**
     * **결말 기록 실패를 운영자에게 (B-140).** 억제는 **여기**가 갖는다 — `core` 는
     * 문안만 만든다. 키는 **사유 자체**이지 호스트가 아니다: 감사 저장소는 테넌트
     * 단위라 호스트로 나누면 같은 디스크 가득이 호스트 수만큼 찍히고, 더 나쁘게는
     * 앞선 `begin` 실패가 나중 `end` 실패를 **가린다**(라운드76 E3). 앞은 "아무것도
     * 안 돌았다" 이고 뒤는 "돌았는데 증적이 열려 있다" 라 합치면 안 된다.
     */
    warn,
    // **프로세스 수명이다.** 여기서 한 번만 만든다 — 요청마다 만들면 한 요청이 딴
    // 세션 grant 가 다음 요청에 절대 보이지 않아 기능이 조용히 죽는다. 재시작이
    // 미결 grant 를 전부 무효화하는 것은 의도된 동작이다(스펙 §3-1).
    grants: createGrantStore(lifetimeNow),
    // 이것도 프로세스 수명이다 — 되풀이는 요청 **사이**의 일이다(B-195).
    repeats: createRepeatLog(lifetimeNow),
  }
  // 못 읽는 저장소는 첫 요청이 아니라 부팅에서 말한다.
  store.list(cfg.tenantId)
  return {
    deps,
    /** 실행과 같은 조회다 — 이름만 견주거나 부팅 때의 것을 들고 있으면 목록과 실행이 다른 말을 한다(B-171 F304). */
    trust: ({ id, hostname, port }) => {
      try {
        return store.get(cfg.tenantId, id, hostname, port) === undefined ? 'missing' : 'ok'
      } catch {
        // 한 호스트의 항목이 갈렸다고 목록 전체를 잃지 않는다. 까닭은 실행이 `TRUST_STORE_UNREADABLE` 로 말한다.
        return 'unreadable'
      }
    },
    /**
     * **터널도 같은 신뢰 저장소를 쓴다 (R55-A1).** 커넥터가 `connect` 마다 verifier 를
     * 만든다 — 여기서 만들어 넘기는 것은 **문법적으로 불가능**하고(`makeHostVerifier` 가
     * `HostConfig` 를 요구하는데 부팅엔 어느 호스트인지가 없다) 재사용하면 남의 결말을
     * 읽는다(라운드56 A1).
     */
    tunnelConnector: createSsh2TunnelConnector({ store, tenantId: cfg.tenantId }),
    transfer: {
      config: cfg,
      inventory,
      audit: deps.audit,
      taint: deps.taint,
      grants: deps.grants,
      warn,
      transferAdapter: createSsh2TransferAdapter({ store, tenantId: cfg.tenantId }),
      local: realLocalFs,
      // 천장의 재료다. 위에서 저장소와 감사가 쓴 바로 그 값이어야 한다.
      configPath: configPath(io.env, io.homedir()),
      stateDir,
      slots: createSlots(
        MAX_CONCURRENT_TRANSFERS,
        `파일 전송 ${String(MAX_CONCURRENT_TRANSFERS)}개가 이미 돌거나 승인을 기다리고 있어 이 전송은 시작하지 않았다. 하나가 끝난 뒤 다시 보낸다. 승인 화면이 쥔 자리는 사람이 답하거나 화면이 만료되면 빈다`,
      ),
    },
  }
}

/**
 * **부팅 전체가 하나의 그물이다 (불변조건 9 · 라운드39 R39-05).**
 *
 * 계획은 `process.exit(1)` 을 설정 파싱에만 걸었다. 신뢰 저장소 권한 검사 · 감사 파일
 * 열기 · 어댑터 조립은 전부 던질 수 있는 I/O 이고, 거기서 던지면 fail-closed 가 아니라
 * 그냥 스택트레이스다. **부분 로드도 폴백 체인도 없다** — 무엇이 실패하든 종료한다.
 */
/**
 * **부팅 실패의 사유를 운영자가 읽을 수 있게 편다 (B-104 · B-37).**
 *
 * 두 결함이 **같은 코드 경로의 반대 방향**이라 처리도 하나다:
 *
 *   B-104  `parseConfig` 가 Zod issues 를 `detail.issues` 에 싣는데 `main` 은
 *          `e.message` 만 찍었다 — 실측상 stderr 가 `설정 검증 실패` 한 줄이었다.
 *          **왜 닫혔는지 말하지 않는 fail-closed 는 운영자에게 적대적이다.**
 *   B-37   그 값을 그대로 되실으면 제어열이 통과하고 상한이 없다. issue 의 `path` 는
 *          **설정 파일에서 온 키 이름**이라 공격자가 고를 수 있다.
 *
 * 그래서 `forMessage` 를 태운다 — 코드포인트 절단 + `JSON.stringify` 이스케이프.
 * 정의를 복사하지 않는다(라운드28 R28-02 가 세운 집합).
 *
 * 줄 수에도 상한을 건다. 규칙 수백 개짜리 설정이 전부 틀리면 issue 도 수백 개이고,
 * 그러면 운영자가 첫 줄을 못 본다.
 */
const BOOT_ISSUE_MAX = 10
/** 사유 한 줄의 길이. 이름의 상한(64)을 쓰면 무엇이어야 하는지가 잘려 나간다(B-171 F208). */
const BOOT_LINE_MAX = 400

export function bootFailureDetail(e: unknown): readonly string[] {
  if (!(e instanceof SentinelError)) return []
  const why = e.detail?.['why']
  const issues: unknown = e.detail?.['issues'] ?? (why === undefined ? undefined : [why])
  if (!Array.isArray(issues)) return []
  const shown = issues.slice(0, BOOT_ISSUE_MAX).map((i) => forMessage(String(i), BOOT_LINE_MAX))
  if (issues.length > BOOT_ISSUE_MAX) {
    shown.push(`… 그리고 ${String(issues.length - BOOT_ISSUE_MAX)}건 더`)
  }
  return shown
}

/**
 * **부팅 실패는 여기 하나로 죽는다 (라운드67 S1-1·S2-1).**
 *
 * 두 가지를 한 자리에 묶는다.
 *
 * ① **보고가 종료의 전제조건이 아니다.** 초판은 `io.stderr(...)` 뒤에 `io.exit(1)`
 *    이었고, 그 사이에서 던지면 종료가 통째로 건너뛰어졌다 — 실측으로 `connect` 가
 *    전송을 켠 뒤 던진 경우 `serving=true exits=[]` 를 재현했다. 불변조건 9 는
 *    "알린다" 가 아니라 "죽는다" 이므로 `finally` 다.
 *
 * ② **`trust` 경로도 같은 그물을 탄다.** `cli.ts` 의 `runTrust` 는 `bootConfig` 를
 *    부르는데 그물 밖이었다. 실측: 설정이 없으면 원시 스택트레이스가 나왔다 —
 *    종료 코드 1 은 났으므로 fail-closed 이긴 하다. 문제는 **불변조건 2 의 유일한
 *    복구 경로**가 운영자에게 내부 경로를 보여 주고, 그물 밖이라 아무 테스트도
 *    그 경로의 종료를 세지 않았다는 것이다.
 *
 * 반환형이 `never` 다 — 호출한 뒤에 무언가 할 수 있다고 타입이 말하면 안 된다.
 */
/** 알 수 없는 인자에 보여 줄 사용법. `runCli` 가 쓰므로 여기 산다. */
export const CLI_USAGE =
  // 전역 명령은 없다 — 적힌 순서로 설치하면 `sentinel-ssh` 링크가 안 생긴다(B-200).
  '쓸 수 있는 것: node …/dist/cli.js trust add <hostId> [--replace] | node …/dist/cli.js trust list | node …/dist/cli.js audit verify' +
  '\n인자 없이 실행하면 stdio MCP 서버가 된다.\n'

/** `runCli` 가 부를 실물 동작. 주입이라 테스트가 세 갈래를 전부 흔들 수 있다. */
export type CliActions = {
  readonly runTrust: () => Promise<number>
  readonly runAudit: () => Promise<number>
  readonly serve: () => Promise<void>
}

/**
 * **진입점의 분기 (라운드67 S2-1·S2-2).**
 *
 * 초판은 이 세 갈래가 `cli.ts` 의 최상위 `if/else if` 였고 **아무 테스트도 없었다.**
 * 그래서 둘이 붙어 있었다:
 *
 * ① **`trust` 가 그물 밖이었다.** `runTrust` 는 `bootConfig` 를 부르는데 `try` 가
 *    없어 설정이 깨지면 원시 스택트레이스가 나왔다(실측: `node dist/cli.js trust list`).
 *    종료 코드는 1 이라 fail-closed 이긴 했지만, **불변조건 2 의 유일한 복구 경로**가
 *    운영자에게 내부 경로를 보여 주는 것은 그 자체로 결함이다.
 *
 * ② **`else` 가 없어 `exit` 뒤로 흘렀다.** 실물에서는 도달 불가다 — `process.exit` 이
 *    돌아오지 않기 때문이고, 실측 2회로 그것을 확인했다. 그러나 그 성질을 떠받치는
 *    것이 **타입 주석 하나**(`exit: … => never`)뿐이었다. 여기서는 `return` 이 짊어진다.
 *
 * 각 갈래가 `return` 으로 끝나므로 **종료가 돌아와도 다음 갈래로 새지 않는다.**
 */
export async function runCli(argv: readonly string[], io: BootIo, actions: CliActions): Promise<void> {
  const sub = argv[0] === 'trust' ? actions.runTrust : argv[0] === 'audit' ? actions.runAudit : undefined
  if (sub !== undefined) {
    try {
      io.exit(await sub())
    } catch (e) {
      // `audit` 의 1 은 「체인이 깨졌다」 다. 확인하지 못한 것은 3 이다(`auditCommand`).
      reportBootFailure(io, e, argv[0] === 'audit' ? 3 : 1)
    }
    return
  }
  if (argv.length > 0) {
    io.stderr(`[알 수 없는 서브커맨드] ${forAuditDetail(argv.join(' '), BOOT_LINE_MAX)}\n${CLI_USAGE}`)
    io.exit(2)
    return
  }
  await actions.serve()
}

export function reportBootFailure(io: BootIo, e: unknown, exitCode = 1): never {
  try {
    const code = e instanceof SentinelError ? e.code : 'UNKNOWN'
    const message = e instanceof Error ? e.message : String(e)
    io.stderr(`[${code}] 부팅 실패: ${forAuditDetail(message, BOOT_LINE_MAX)}\n`)
    for (const line of bootFailureDetail(e)) io.stderr(`  - ${line}\n`)
  } finally {
    io.exit(exitCode)
  }
}

export async function main(io: BootIo, hooks: BootHooks): Promise<void> {
  try {
    // **가장 먼저 건다.** 조립 중에 의존성이 한 줄이라도 stdout 에 쓰면 전송이 죽는다.
    ;(hooks.installGuard ?? installStdoutGuard)()

    const cfg = bootConfig(io)

    // 설정이 어디 있는지는 스키마가 모른다. 그대로 뜨면 모든 전송이 천장에 걸린다 — 켰는데 죽은 기능이다(불변조건 9).
    const deadRoot =
      cfg.transfer === undefined
        ? undefined
        : localRootBootIssue(cfg.transfer.localRoot, configDirOf(io.env, io.homedir()), HOST_PLATFORM)
    if (deadRoot !== undefined) throw new SentinelError('CONFIG_INVALID', deadRoot)

    /**
     * **문안은 시험된 함수의 것이다 (B-152).** 전에는 여기가 `isRiskyArgv0` 로 자기 짧은 문안을
     * 찍었고, 인자 슬롯까지 설명하는 `riskyArgv0Warnings` 는 `src` 호출자가 0 이었다 — 운영자
     * 가이드가 그 짧은 문안을 "임의 실행이 가능하다" 로 과장해 풀었다(라운드92 G-2).
     */
    for (const w of [...riskyArgv0Warnings(cfg.policy.autoAllow), ...splitWordWarnings(cfg.policy.autoAllow)]) {
      io.stderr(`[경고] ${w}\n`)
    }

    /**
     * **스펙 §6-3 · §9-8 이 약속한 상태 파일 경고 (B-152).** 판정 함수는 시험되고 있었지만
     * 부팅이 부르지 않아 한 번도 나오지 않았다([B-101] 과 같은 부류). **경고이지 종료가
     * 아니다** — `reportBootFailure` 를 타지 않는다. `trust` CLI 도 같은 헬퍼를 부른다(`cli.ts`).
     */
    for (const w of stateFileWarnings(io.env, io.homedir(), cfg.tenantId, hooks.stateFs)) {
      io.stderr(`[경고] ${w}\n`)
    }

    /**
     * **스펙 §9-14 가 약속한 완화다.** 중첩 수량자는 부팅에서 거부하지만 교대 중복
     * `(a|aa)+` 는 게이트를 통과하고 지수 시간이다(실측은 §9-14 한 곳에만 둔다). 근본 해결
     * (RE2 · 매칭 시간 예산)은 슬라이스 1 밖이라, 남은 완화가 **운영자에게 위험도를
     * 보여 주는 것**이다.
     *
     * 라운드44 §9 재확인이 잡았다: `argPatternRuleCount` 는 있었지만 **아무도 부르지
     * 않는 죽은 코드**였고 스펙만 "경고한다" 고 말했다.
     */
    const nPattern = argPatternRuleCount(cfg)
    if (nPattern > 0) {
      io.stderr(
        `[경고] argPattern 을 쓰는 auto-allow 규칙이 ${String(nPattern)}개다 — ` +
          '교대 중복 패턴은 부팅 게이트를 통과하며 최악의 경우 지수 시간이다(스펙 §9-14). ' +
          '패턴을 단순하게 유지하라\n',
      )
    }

    const built = (hooks.buildDeps ?? defaultBuildDeps)(cfg, io)

    /**
     * **B-83 — 감사 체인의 지금 조각을 부팅에서 한 번 전부 센다 (불변조건 1).** 닫힌 조각은 `audit verify` 가 센다(B-175).
     *
     * 앵커(B-46)는 착지했지만 **그것을 부팅에서 부르는 코드가 없었다.** `append` 의 꼬리
     * 캐시는 파일 크기와 **마지막 한 줄**만 대조하므로, 프로세스가 죽어 있는 동안 누가
     * 중간 줄을 같은 크기로 갈아끼우면 크기도 꼬리도 그대로라 **영원히 안 잡힌다.**
     *
     * 여기서 멈추는 이유: 불변조건 1 은 "감사 없이 실행하지 않는다" 인데, 그 감사가
     * 이미 거짓이면 남기는 레코드도 거짓 위에 쌓인다. **부분 신뢰는 없다** — 불변조건 9
     * 와 같은 이유로 종료다.
     */
    const chain = built.deps.audit.verify(cfg.tenantId)
    if (chain.unreadable === true) {
      throw new SentinelError('AUDIT_WRITE_FAILED', `감사 체인을 확인할 수 없다 (${chain.reason ?? '알 수 없음'})`)
    }
    if (!chain.ok) {
      throw new SentinelError(
        'AUDIT_WRITE_FAILED',
        `감사 체인이 깨져 있다 (${chain.reason ?? '알 수 없음'}` +
          `${chain.brokenAt === undefined ? '' : ` · seq ${String(chain.brokenAt)}`}) — ` +
          '증적을 먼저 확인하라. 체인이 거짓이면 이후 기록도 거짓 위에 쌓인다',
      )
    }

    if (chain.recovered !== undefined) {
      io.stderr(
        `[경고] 앞선 서버가 감사를 적다가 강제로 죽었다 — 흔적을 잇고 체인에 audit.recovered 로 남겼다 (${chain.recovered})\n`,
      )
    }

    /**
     * **라운드67 S3-1 — `verify` 는 읽기다. 쓸 수 있는지도 여기서 묻는다.**
     *
     * 실측(Windows 11 · Node v22.18.0): 감사 파일을 `0o444` 로 두면 `verify` 는
     * `{ok:true}` 를 주고 `main()` 은 `exits=[] connected=true` 로 떴다. 그 서버는
     * 첫 `exec` 에서 `AUDIT_WRITE_FAILED` 로 죽는다 — 실행이 열리는 것은 아니지만
     * **불변조건 9 가 금지하는 부분 로드**다. 감사 반쪽이 죽은 채로 서비스가 산다.
     *
     * **체인 검증 뒤에 온다.** 탐침은 파일이 없으면 만들므로, 깨진 체인을 먼저
     * 거르지 않으면 죽을 자리에 파일을 하나 남긴다.
     */
    const writable = built.deps.audit.probeWritable(cfg.tenantId)
    if (!writable.ok) {
      throw new SentinelError(
        'AUDIT_WRITE_FAILED',
        `감사를 쓸 수 없다 (${writable.reason ?? '알 수 없음'}) — ` +
          '상태 디렉터리 권한을 먼저 고쳐라. 무감사 실행은 없다(불변조건 1)',
      )
    }
    const { McpServer } = await import('@modelcontextprotocol/server')
    /**
     * **판마다 서버 하나씩, 둘 다 부팅에서 만든다 (B-164).** 요청이 온 뒤에 만들면 등록 실패가 부팅 실패가 아니라 첫 호출의 오류가 된다
     * (불변조건 9). 하나를 두 판에 주면 탐침 뒤의 `initialize` 가 깨진다.
     *
     * `legacyShim` 은 옛 판을 대신해 SDK 가 묻는 길이다. 실패가 핸들러로 돌아오지 않아 감사와 자리를 잃는다.
     *
     * ⚠ SDK 의 `openTelemetry` 는 켜지 않는다 — 툴 이름과 세션 id 가 밖으로 나간다. 켜려면 검증 라운드가 먼저다(라운드107).
     */
    const newServer = (): ToolRegistrar =>
      new McpServer({ name: 'sentinel-ssh', version: '0.1.0' }, { inputRequired: { legacyShim: false } })
    const legacy = hooks.registrar ?? newServer()
    const modern = hooks.modern ?? newServer()

    /**
     * **`sweep()` 을 부를 주체를 부팅이 만든다 (R55-A4 · CRITICAL).**
     *
     * 라운드55 실측: `src` 의 `sweep()` 호출 **0건**, 테스트의 호출 **10건** —
     * **테스트가 대행하고 있었다.** 그러면 배선이 `add` 만 해도 전부 초록이고, 승인
     * 창이 끝난 뒤에도 포워딩이 계속돼 B-115 가 연극이 된다.
     *
     * ⚠ `unref()` 는 **타이머가 산다는 증거가 아니다**(라운드56 A2) — 프로세스가 끝날
     * 수 있다는 증거일 뿐이다. 이 타이머가 실제로 무는지는 `main` 을 구동해 시계만
     * 넘기는 테스트가 잰다.
     */
    const registry = createTunnelRegistry({
      audit: built.deps.audit,
      now: lifetimeNow,
      // **상수가 아니라 설정이다** — 스키마가 기본값·하한·상한을 갖는다(B-105 클래스).
      graceMs: cfg.tunnels?.closeGraceMs ?? 0,
      warn: (m) => io.stderr(`[터널] ${m}\n`),
    })
    ;(hooks.scheduleSweep ?? defaultScheduleSweep)(registry)

    const wiring: RegisterContext = {
      config: cfg,
      // **툴 인자에서 principal 을 받지 않는다.** 전송이 만든다.
      principal: localPrincipal(cfg.tenantId),
      runPipeline,
      deps: built.deps,
      runTransfer,
      transfer: built.transfer,
      listHosts: () => cfg.hosts.map((h) => publicHostView(h, built.trust(h))),
      // **모델만 아는 실패를 없앤다 (B-137).** 터널의 `warn` 과 같은 통로다.
      warn: (m) => io.stderr(`[실패] ${m}
`),
      tunnels: {
        registry,
        connector: built.tunnelConnector,
        makeServer: createNetTunnelServer,
        slots: createSlots(
          MAX_TUNNELS,
          `터널 ${String(MAX_TUNNELS)}개가 이미 열려 있거나 승인을 기다리고 있어 열지 않았다. 안 쓰는 것을 ssh_tunnel_close 로 닫거나 닫히기를 기다렸다가 다시 보낸다. 승인 화면이 쥔 자리는 사람이 답하거나 화면이 만료되면 빈다`,
        ),
        now: lifetimeNow,
        // **`localPort` 는 여기로만 나간다**(설계 §5-1). stdout 은 불변조건 10 이 막는다.
        warn: (m) => io.stderr(`[터널] ${m}\n`),
        ttlMs: GRANT_TTL_MS,
        connectTimeoutMs: TUNNEL_CONNECT_TIMEOUT_MS,
      },
    }
    // 같은 `wiring` 을 준다. 창 · 자리 · 터널이 서버마다 있으면 한쪽의 거부가 다른 쪽의 창을 못 닫는다.
    const parking = createParking({
      audit: built.deps.audit,
      grants: built.deps.grants,
      principal: wiring.principal,
      warn: onceByReason(wiring.warn),
      now: lifetimeNow,
    })
    registerAll(legacy, wiring)
    registerAll(parking.over(modern), wiring)

    hooks.onShutdown?.(() => {
      // 끊기가 먼저다. 터널의 기록은 감사 잠금을 기다릴 수 있고, 그동안 도는 명령이 유예를 잃는다.
      parking.hangUp()
      registry.closeAll()
    })
    await hooks.connect(legacy, modern)
  } catch (e) {
    reportBootFailure(io, e)
  }
}
