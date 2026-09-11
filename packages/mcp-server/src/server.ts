import path from 'node:path'
import {
  SentinelError,
  configPath,
  createFileAuditSink,
  createFileInventory,
  createFileTrustStore,
  createGrantStore,
  argPatternRuleCount,
  createPolicyEngine,
  createSsh2Adapter,
  createTaintSession,
  forMessage,
  isRiskyArgv0,
  localPrincipal,
  parseConfig,
  runPipeline,
  type PipelineDeps,
  type PipelineResult,
  type Principal,
  type SentinelConfig,
} from '@sentinel-ssh/core'
import { createElicitApprover } from './approver/elicit.js'
import { ALL_TOOLS, PipelineOutputSchema, errorToMcpResult, toMcpResult } from './register.js'
import type { ToolDef } from './tool-types.js'
import { publicHostView, type PublicHostView, type TrustState } from './tools/list-hosts.js'

/**
 * **스펙 G5 — 잠정값. B단계에서 실측 후 확정한다.**
 *
 * 승인 화면에서 "session" 을 고르면 이 시간만큼 같은 범위(호스트·principal·정책
 * epoch·인벤토리 epoch)의 exec 승인을 다시 묻지 않는다. 여기 **한 곳에만** 둔다 —
 * 다른 데 복사하면 그중 하나만 바뀌는 순간 나머지가 거짓말이 된다.
 */
export const GRANT_TTL_MS = 300_000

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
    }) => Promise<{ action: 'accept' | 'decline' | 'cancel'; content?: Record<string, unknown> }>
  }
}

export type RegisterContext = {
  readonly config: SentinelConfig
  readonly principal: Principal
  /** 주입으로 받는다 — 핸들러가 `SshAdapter` 를 직접 볼 수 없게 하는 DI 경계다. */
  readonly runPipeline: (
    deps: PipelineDeps,
    principal: Principal,
    hostRef: string,
    intent: ReturnType<Extract<ToolDef['policy'], { mode: 'pipeline' }>['extract']>,
    signal: AbortSignal,
  ) => Promise<PipelineResult>
  readonly listHosts: () => readonly PublicHostView[]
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
          const deps: PipelineDeps = { ...ctx.deps, approver: createElicitApprover(c, GRANT_TTL_MS) }
          return toMcpResult(await ctx.runPipeline(deps, ctx.principal, host, intent, c.mcpReq.signal))
        } catch (e) {
          // 여기서 안 잡으면 SDK 가 자기 형식으로 감싸 **코드가 사라진다** (B-35).
          return errorToMcpResult(e)
        }
      }
    } else if (policy.mode === 'local-only') {
      cb = () => {
        try {
          const hosts = ctx.listHosts()
          return Promise.resolve({
            structuredContent: { hosts },
            content: [{ type: 'text' as const, text: JSON.stringify({ hosts }, null, 2) }],
            isError: false,
          })
        } catch (e) {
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
       * ⚠ **지금은 승인 배선이 없으므로 거부한다**(불변조건 3: 승인 불가 = DENY).
       * 터널은 **exec 승인 화면을 재사용하면 안 된다** — 그 화면은 `"session" 을 고르면
       * … allowlist 밖 **exec** 을 다시 묻지 않습니다` 라고 적으므로, 사람이 **exec 세션을
       * 준 줄 알고 터널 창을 준다**(라운드53 A3 · 라운드48과 같은 클래스).
       * 전용 화면은 Task 7 이 놓는다. **그 전에 여는 경로를 열지 않는다.**
       */
      cb = () =>
        Promise.resolve(
          errorToMcpResult(
            new SentinelError(
              'APPROVAL_UNAVAILABLE',
              '터널 승인 경로가 아직 배선되지 않았다 — 터널은 exec 승인 화면을 재사용하지 않는다(1-T Task 7)',
            ),
          ),
        )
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

/** `host` 는 `Intent` 에 들어가지 않으므로 따로 꺼낸다. 스키마가 이미 `string` 을 보장했다. */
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
  readonly readFile: (p: string) => string
  readonly stderr: (s: string) => void
  readonly exit: (code: number) => never
}

export function bootConfig(io: BootIo): SentinelConfig {
  const p = configPath(io.env, io.homedir())
  return parseConfig(JSON.parse(io.readFile(p)))
}

/**
 * **stdout 청정 가드 (불변조건 10).**
 *
 * 한 줄이면 stdio MCP 가 죽는다. `no-restricted-properties` 린트는 **우리 코드만** 보고
 * 의존성의 `console.log` 는 못 막는다(B-19). 그래서 런타임에 `console.log`·`info`·`debug`
 * 를 stderr 로 돌린다 — 삼키지 않는다. 진단을 없애면 다음 사람이 눈이 먼다.
 *
 * `process.stdout.write` 자체는 막지 않는다 — **전송이 그것을 쓴다.**
 */
/* eslint-disable no-console -- 이 함수가 no-console 의 런타임 절반이다.
   린트는 **우리 코드만** 보고 의존성의 console.log 는 못 막는다(B-19). 그 나머지를
   덮으려면 여기서 console.log 를 실제로 갈아치워야 한다 — 규칙을 집행하는 코드가
   규칙에 걸리는 자리다. 범위를 이 함수 하나로 좁힌다. */
export function installStdoutGuard(sink?: {
  stdout: (s: string) => void
  stderr: (s: string) => void
}): () => void {
  const write = sink?.stderr ?? ((s: string) => process.stderr.write(s))
  const saved = { log: console.log, info: console.info, debug: console.debug }
  const toStderr = (...a: unknown[]): void => {
    write(`${a.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join(' ')}\n`)
  }
  console.log = toStderr
  console.info = toStderr
  console.debug = toStderr
  return () => {
    console.log = saved.log
    console.info = saved.info
    console.debug = saved.debug
  }
}
/* eslint-enable no-console */

export type BootHooks = {
  readonly connect: (registrar: ToolRegistrar) => Promise<void>
  /**
   * stdout 가드. 기본값이 진짜 가드다. 진입점에 두면 **아무 테스트도 그것이 실제로
   * 걸리는지 못 본다**(라운드40 R40-07) — 부팅의 일부여야 잰다.
   */
  readonly installGuard?: () => () => void
  readonly buildDeps?: (cfg: SentinelConfig, io: BootIo) => { deps: PipelineDeps; trust: (id: string) => TrustState }
  readonly registrar?: ToolRegistrar
}

/** 테스트가 감쌀 수 있게 export 한다 — 실배선 조립기를 아무도 실제로 돌리지 않으면
 * `trust: () => 'ok'` 같은 스텁이 초록으로 살아남는다(라운드40 R40-03b). */
export function defaultBuildDeps(
  cfg: SentinelConfig,
  io: BootIo,
): { deps: PipelineDeps; trust: (id: string) => TrustState } {
  const stateDir = path.join(path.dirname(configPath(io.env, io.homedir())), 'state')
  const store = createFileTrustStore(stateDir)
  const inventory = createFileInventory(cfg)
  const deps: PipelineDeps = {
    inventory,
    policy: createPolicyEngine(cfg),
    // 어댑터가 저장소와 테넌트를 받아 **자기 안에서** verifier 를 만든다 — 우리가
    // 만들어 넘기면 검증자를 갈아끼울 자리가 하나 더 생긴다.
    adapter: createSsh2Adapter({ store, tenantId: cfg.tenantId }),
    audit: createFileAuditSink(path.join(stateDir, 'audit'), () => new Date()),
    taint: createTaintSession(),
    // **프로세스 수명이다.** 여기서 한 번만 만든다 — 요청마다 만들면 한 요청이 딴
    // 세션 grant 가 다음 요청에 절대 보이지 않아 기능이 조용히 죽는다. 재시작이
    // 미결 grant 를 전부 무효화하는 것은 의도된 동작이다(스펙 §3-1).
    grants: createGrantStore(() => Date.now()),
  }
  const known = new Set(store.list(cfg.tenantId).map((e) => e.hostId))
  return { deps, trust: (id) => (known.has(id) ? 'ok' : 'missing') }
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

export function bootFailureDetail(e: unknown): readonly string[] {
  if (!(e instanceof SentinelError)) return []
  const issues = e.detail?.['issues']
  if (!Array.isArray(issues)) return []
  const shown = issues.slice(0, BOOT_ISSUE_MAX).map((i) => forMessage(String(i)))
  if (issues.length > BOOT_ISSUE_MAX) {
    shown.push(`… 그리고 ${String(issues.length - BOOT_ISSUE_MAX)}건 더`)
  }
  return shown
}

export async function main(io: BootIo, hooks: BootHooks): Promise<void> {
  try {
    // **가장 먼저 건다.** 조립 중에 의존성이 한 줄이라도 stdout 에 쓰면 전송이 죽는다.
    ;(hooks.installGuard ?? installStdoutGuard)()

    const cfg = bootConfig(io)

    for (const rule of cfg.policy.autoAllow) {
      if (isRiskyArgv0(rule.argv0)) {
        io.stderr(`[경고] auto-allow 에 위험한 argv0 가 있다: ${rule.argv0}\n`)
      }
    }

    /**
     * **스펙 §9-14 가 약속한 완화다.** 중첩 수량자는 부팅에서 거부하지만 교대 중복
     * `(a|aa)+` 는 게이트를 통과하고 실측상 지수다(인자 40B 에서 20초 초과). 근본 해결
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
     * **B-83 — 감사 체인을 부팅에서 한 번 전수로 센다 (불변조건 1).**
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
    if (!chain.ok) {
      throw new SentinelError(
        'AUDIT_WRITE_FAILED',
        `감사 체인이 깨져 있다 (${chain.reason ?? '알 수 없음'}` +
          `${chain.brokenAt === undefined ? '' : ` · ${String(chain.brokenAt)}행`}) — ` +
          '증적을 먼저 확인하라. 체인이 거짓이면 이후 기록도 거짓 위에 쌓인다',
      )
    }
    const registrar = hooks.registrar ?? new (await import('@modelcontextprotocol/server')).McpServer({
      name: 'sentinel-ssh',
      version: '0.1.0',
    })

    registerAll(registrar, {
      config: cfg,
      // **툴 인자에서 principal 을 받지 않는다.** 전송이 만든다.
      principal: localPrincipal(cfg.tenantId),
      runPipeline,
      deps: built.deps,
      listHosts: () => cfg.hosts.map((h) => publicHostView(h, built.trust(h.id))),
    })

    await hooks.connect(registrar)
  } catch (e) {
    const code = e instanceof SentinelError ? e.code : 'UNKNOWN'
    const message = e instanceof Error ? e.message : String(e)
    io.stderr(`[${code}] 부팅 실패: ${message}\n`)
    for (const line of bootFailureDetail(e)) io.stderr(`  - ${line}\n`)
    io.exit(1)
  }
}
