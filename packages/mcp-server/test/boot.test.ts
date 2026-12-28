import { Console } from 'node:console'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { Writable } from 'node:stream'
import { fileURLToPath } from 'node:url'
import { afterAll, describe, expect, it, vi } from 'vitest'
import { McpServer } from '@modelcontextprotocol/server'
import {
  MAX_COMMANDS_IN_FLIGHT,
  MAX_CONCURRENT_TRANSFERS,
  MAX_TUNNELS,
  SentinelError,
  auditDirOf,
  checkStatePermissions,
  createFileAuditSink,
  denial,
  parseConfig,
  realLocalFs,
  riskyArgv0Warnings,
  sha256Fingerprint,
  type PipelineDeps,
  lifetimeNow,
  type PipelineResult,
} from '@sentinel-ssh/core'
import { keyPair, startLoopbackSshd } from '../../core/test/helpers/loopback-sshd.js'
import { ALL_TOOLS, ERROR_CODE_META, OPERATOR_VISIBLE_CODES, PipelineOutputSchema } from '../src/register.js'
import { configDirOf, stateDirOf } from '../src/state-permissions.js'
import { execTool } from '../src/tools/exec.js'
import { listHostsTool, type TrustState } from '../src/tools/list-hosts.js'
import {
  GRANT_TTL_MS,
  bootConfig,
  bootFailureDetail,
  defaultBuildDeps,
  installStdoutGuard,
  main,
  registerAll,
  reportBootFailure,
  CLI_USAGE,
  runCli,
  type BootIo,
  type HandlerCtx,
  type RegisterContext,
  type ToolRegistrar,
  type TransferRuntime,
  type TunnelRuntime,
} from '../src/server.js'

/**
 * 터널 배선은 `tunnel-wiring.test.ts` 가 잰다. 여기 있는 것은 **타입을 만족시키는 최소**
 * 이고, 이 파일의 주제(부팅 그물 · stdout 가드 · 등록 전수)를 흐리지 않기 위한 것이다.
 */
const FAKE_CONNECTOR = {
  connect: () => Promise.reject(new Error('이 파일은 터널을 열지 않는다')),
}
/** 전송 배선은 `transfer-wiring.test.ts` 가 잰다. */
const FAKE_TRANSFER = {} as unknown as TransferRuntime
const noTransfer = (): Promise<never> => Promise.reject(new Error('이 파일은 전송하지 않는다'))
const FAKE_TUNNEL_RUNTIME: TunnelRuntime = {
  registry: {
    add: () => undefined,
    list: () => [],
    sweep: () => undefined,
    revoke: () => undefined,
    disconnected: () => undefined,
    closeNow: () => undefined,
    closeAll: () => undefined,
  },
  connector: FAKE_CONNECTOR,
  makeServer: () => {
    throw new Error('이 파일은 리스너를 열지 않는다')
  },
  slots: { take: () => () => undefined },
  now: () => 1_000,
  warn: () => undefined,
  ttlMs: GRANT_TTL_MS,
  connectTimeoutMs: 20_000,
}

/**
 * **부팅 배선 — 불변조건 9 와 10 이 처음 집행되는 자리.**
 *
 * 라운드39 R39-05 실측: 계획은 `process.exit(1)` 을 **1단계 산문에만** 걸어 뒀다.
 * 2~6단계(경고 출력 · 팩토리 조립 · principal · 등록 · 전송 연결)에는 종료 배선이
 * 없다. 신뢰 저장소 권한 검사 · 감사 파일 열기 · 어댑터 조립은 전부 던질 수 있는 I/O 라,
 * 거기서 던지면 **fail-closed 가 아니라 그냥 스택트레이스**다. stdout 가드도 없었다.
 *
 * 그래서 여기서는 `main()` 이 **하나의 그물**이고 그 그물을 테스트가 흔든다.
 */

/** `tenantId` 는 기본 이름과 다르게 둔다 — 같으면 배선이 설정을 안 읽고 `'local'` 을 박아도 초록이다(F159). */
const RAW_CFG = {
  tenantId: 'acme',
  hosts: [
    { id: 'web1', hostname: '10.0.0.11', user: 'deploy', auth: { kind: 'agent' } },
    { id: 'db1', hostname: '10.0.0.12', user: 'deploy', auth: { kind: 'key', identityFile: path.resolve('/home/deploy/.ssh/id_ed25519') } },
  ],
  policy: { autoAllow: [{ argv0: 'df', args: [{ arg: '-h' }] }] },
}

const RESULT: PipelineResult = {
  structured: {
    hostId: 'web1',
    wireHash: 'sha256:' + 'b'.repeat(64),
    decision: 'allow',
    exitCode: 0,
    exitSignal: null,
    coreDumped: false,
    truncated: false,
    bytesRaw: 5,
    bytesReturned: 5,
    bytesRawStdout: 5,
    bytesReturnedStdout: 5,
    bytesRawStderr: 0,
    bytesReturnedStderr: 0,
    taintId: 't1',
    timedOut: false,
    noExitStatus: false,
    outputCut: false,
    auditIncomplete: false,
  },
  text: '<untrusted-output-aaaaaaaaaaaa host="web1">hello</untrusted-output-aaaaaaaaaaaa>',
}

/** 등록기를 흉내 내고 콜백을 잡아 둔다 — 등록된 핸들러 **본체**를 직접 부르기 위해. */
const fakeRegistrar = () => {
  type Cb = (a: never, c: never) => unknown
  const tools = new Map<string, { config: Record<string, unknown>; cb: Cb }>()
  const registrar: ToolRegistrar = {
    registerTool: (name, config, cb) => {
      tools.set(name, { config, cb })
    },
  }
  /** SDK 경계는 콜백의 타입을 지운다. 캐스트를 여기 한 자리에만 둔다. */
  const invoke = (name: string, args: unknown, c: HandlerCtx): unknown =>
    tools.get(name)?.cb(args as never, c as never)
  return { registrar, tools, invoke }
}

/**
 * 이 파일의 시나리오는 승인 경로를 타지 않는다(전부 `df -h` allow 이거나 local-only) —
 * `elicitInput` 이 불리면 그 자체가 실패다.
 */
const ctx = (signal = new AbortController().signal): HandlerCtx => ({
  mcpReq: {
    signal,
    elicitInput: () => {
      throw new Error('이 테스트는 elicitInput 을 부르지 않는다')
    },
  },
})

/**
 * **가짜 홈은 리눅스에서 만들 수 없다 (CI 실측 2026-09-13).**
 *
 * 초판은 `homedir: () => '/home/op'` 였다. 부팅이 파일시스템을 안 건드리던 동안에는
 * 아무 문제가 없었는데, 쓰기 탐침(라운드67 S3-1)이 붙으면서 부팅이 상태 디렉터리를
 * 만들게 됐다. 그 순간 **호스트마다 답이 갈렸다**:
 *
 *     Windows   '/home/op' → D:\home\op      → 만들어진다      → 초록
 *     Linux CI  '/home/op' → /home/op        → EACCES(부모 /home) → 빨강
 *
 * 로컬이 초록이라 세 테스트가 CI 세 버전에서 전부 죽고 나서야 보였다. 그러므로
 * **실제로 쓸 수 있는 임시 디렉터리**를 준다 — 그러면 `defaultBuildDeps` 를 타는
 * 테스트가 진짜 파일시스템을 상대로 돈다(그것이 원래 의도였다).
 *
 * ⚠ 첫 호출에만 만든다. `homedir` 은 부팅 중 여러 번 불리는데 매번 새 디렉터리를
 * 주면 설정 경로와 상태 경로가 갈린다.
 */
const TEMP_HOMES: string[] = []
const tempHome = (): string => {
  const d = mkdtempSync(path.join(tmpdir(), 'sentinel-home-'))
  TEMP_HOMES.push(d)
  return d
}
afterAll(() => {
  for (const d of TEMP_HOMES) rmSync(d, { recursive: true, force: true })
})

const io = (over: Partial<BootIo> = {}): BootIo & { errs: string[]; exits: number[] } => {
  const errs: string[] = []
  const exits: number[] = []
  let home: string | undefined
  return {
    env: {},
    homedir: () => (home ??= tempHome()),
    readFile: () => JSON.stringify(RAW_CFG),
    stderr: (s) => errs.push(s),
    // 진짜 process.exit 은 돌아오지 않지만, 던져서 흉내내면 main 이 거부돼
    // "종료했다" 와 "터졌다" 가 구분되지 않는다. 기록만 하고 흐름은 그대로 둔다.
    exit: ((code: number) => {
      exits.push(code)
    }) as unknown as BootIo['exit'],
    errs,
    exits,
    ...over,
  }
}

/**
 * **필드마다 구분되는 객체를 심는다 (Task 5, 네 번째 계획 결함).**
 *
 * 예전에는 `{ marker: 'injected' }` 하나로 뭉쳐 두고 `toBe(c.deps)` 로 통짜 참조를
 * 봤다. `approver` 가 요청 범위로 들어오면서 핸들러는 반드시 **새 객체**를 만들어
 * 넘겨야 하므로 그 비교는 항상 깨진다. 그래서 이제는 실제 의존성 여섯 개를 각각
 * 다른 객체로 심어 두고, 테스트가 **필드마다** 참조 동일성을 본다. 모듈 스코프에
 * 두는 이유는 "라운드40" 배선 묶음과 Task 5 수명 묶음이 같은 픽스처를 쓰기 때문이다.
 */
const wired = (over: Record<string, unknown> = {}) => ({
  config: parseConfig(RAW_CFG),
  tunnels: FAKE_TUNNEL_RUNTIME,
  transfer: FAKE_TRANSFER,
  runTransfer: noTransfer,
  principal: { tenantId: 'local', id: 'op-7', source: 'stdio-local' as const },
  runPipeline: vi.fn<RegisterContext['runPipeline']>(() => Promise.resolve(RESULT)),
  deps: {
    inventory: { marker: 'inventory' },
    policy: { marker: 'policy' },
    adapter: { marker: 'adapter' },
    audit: { marker: 'audit' },
    taint: { marker: 'taint' },
    grants: { marker: 'grants' },
  } as unknown as PipelineDeps,
  listHosts: () => [
    { id: 'web1', hostname: 'h', port: 22, user: 'u', authKind: 'agent', trust: 'ok' as const },
  ],
  warn: () => undefined,
  ...over,
})

describe('등록 루프 — 게이트를 우회할 자리가 없다', () => {
  const ctxOf = (over: Record<string, unknown> = {}) => ({
    config: parseConfig(RAW_CFG),
    tunnels: FAKE_TUNNEL_RUNTIME,
    transfer: FAKE_TRANSFER,
    runTransfer: noTransfer,
    principal: { tenantId: 'local', id: 'local', source: 'stdio-local' as const },
    runPipeline: vi.fn<RegisterContext['runPipeline']>(() => Promise.resolve(RESULT)),
    // 핸들러는 이것을 **보지 못한다** — 그대로 파이프라인에 넘길 뿐이다(DI 경계).
    deps: { marker: 'injected' } as unknown as PipelineDeps,
    listHosts: () => [{ id: 'web1', hostname: 'h', port: 22, user: 'u', authKind: 'agent', trust: 'ok' as const }],
    warn: () => undefined,
    ...over,
  })

  it('ALL_TOOLS 전부가 등록된다 — 하나도 빠지지 않는다', () => {
    const { registrar, tools } = fakeRegistrar()
    registerAll(registrar, ctxOf())
    expect([...tools.keys()].sort()).toEqual(ALL_TOOLS.map((t) => t.name).sort())
  })

  it('pipeline 툴의 핸들러가 runPipeline 을 부르고 결과를 변환한다', async () => {
    const { registrar, invoke } = fakeRegistrar()
    const c = ctxOf()
    registerAll(registrar, c)
    const r = (await invoke('ssh_exec', { host: 'web1', argv: ['df', '-h'] }, ctx())) as {
      structuredContent: Record<string, unknown>
      isError: boolean
    }
    expect(c.runPipeline).toHaveBeenCalledTimes(1)
    expect(r.structuredContent).toEqual({ ...RESULT.structured, text: RESULT.text })
    expect(r.isError).toBe(false)
  })

  it('핸들러가 host 를 인자에서 꺼내 파이프라인에 넘긴다', async () => {
    const { registrar, invoke } = fakeRegistrar()
    const c = ctxOf()
    registerAll(registrar, c)
    await invoke('ssh_exec', { host: 'db1', argv: ['df', '-h'] }, ctx())
    // (deps, principal, host, intent, signal) — host 는 세 번째다.
    expect(c.runPipeline.mock.calls[0]?.[2]).toBe('db1')
  })

  it('핸들러가 ctx.mcpReq.signal 을 그대로 넘긴다', async () => {
    // 실측: SDK 2.0.0 에 `ctx.signal` 은 없다. 시그널은 `ctx.mcpReq.signal` 이다.
    // 새 컨트롤러를 만들어 넘기면 취소가 원격까지 닿지 않는다(라운드38 R38-04 와 같은 축).
    const { registrar, invoke } = fakeRegistrar()
    const c = ctxOf()
    registerAll(registrar, c)
    const ac = new AbortController()
    await invoke('ssh_exec', { host: 'web1', argv: ['df', '-h'] }, ctx(ac.signal))
    expect(c.runPipeline.mock.calls[0]?.[4]).toBe(ac.signal)
  })

  it('핸들러가 principal 을 문맥에서 가져온다 — 인자로 갈아끼울 수 없다', async () => {
    const { registrar, invoke } = fakeRegistrar()
    const c = ctxOf()
    registerAll(registrar, c)
    await invoke(
      'ssh_exec',
      { host: 'web1', argv: ['df', '-h'], principal: { tenantId: 'evil', id: 'root' } },
      ctx(),
    )
    // 밀반입 키는 .strict() 가 거부하므로 오류가 되고, 파이프라인은 불리지 않는다.
    expect(c.runPipeline).not.toHaveBeenCalled()
  })

  it('파이프라인 예외가 SDK 로 새지 않고 오류 응답이 된다', async () => {
    // 새면 SDK 가 자기 형식으로 감싸 **코드가 사라지고** 감사·라우팅이 갈린다(B-35).
    const { registrar, invoke } = fakeRegistrar()
    const c = ctxOf({
      runPipeline: vi.fn<RegisterContext['runPipeline']>(() =>
        Promise.reject(new SentinelError('HOST_KEY_MISMATCH', '지문이 다르다')),
      ),
    })
    registerAll(registrar, c)
    const r = (await invoke('ssh_exec', { host: 'web1', argv: ['df', '-h'] }, ctx())) as {
      _meta: Record<string, string>
      isError: boolean
    }
    expect(r.isError).toBe(true)
    expect(r._meta[ERROR_CODE_META]).toBe('HOST_KEY_MISMATCH')
  })

  it('local-only 툴은 runPipeline 을 절대 부르지 않는다', async () => {
    const { registrar, invoke } = fakeRegistrar()
    const c = ctxOf()
    registerAll(registrar, c)
    const r = (await invoke('ssh_list_hosts', {}, ctx())) as {
      structuredContent: { hosts: unknown[] }
    }
    expect(c.runPipeline).not.toHaveBeenCalled()
    expect(r.structuredContent.hosts).toHaveLength(1)
  })

  it('local-only 결과에 비밀이 실리지 않는다', async () => {
    const { registrar, invoke } = fakeRegistrar()
    registerAll(registrar, ctxOf())
    const r = await invoke('ssh_list_hosts', {}, ctx())
    expect(JSON.stringify(r)).not.toContain('identityFile')
    expect(JSON.stringify(r)).not.toContain('id_ed25519')
  })

  it('알 수 없는 모드는 등록되지 않고 던진다 — 폐쇄 유니온의 런타임 절반', () => {
    // 타입은 `never` 로 닫히지만, 캐스트로 뚫으면 런타임이 막아야 한다.
    // 조용히 건너뛰면 툴이 사라지고, 조용히 등록하면 게이트 없는 툴이 생긴다.
    const { registrar } = fakeRegistrar()
    const evil = { ...ALL_TOOLS[0], policy: { mode: 'none' } } as unknown as (typeof ALL_TOOLS)[number]
    expect(() => registerAll(registrar, { ...ctxOf(), tools: [evil] })).toThrow()
  })

  it('실제 McpServer 가 이 등록기 모양을 만족한다', () => {
    // 페이크로만 시험하면 진짜 SDK 와 어긋나도 초록이다.
    const server = new McpServer({ name: 'sentinel-ssh', version: '0.1.0' })
    expect(() => registerAll(server, ctxOf())).not.toThrow()
  })
})

describe('부팅 — 불변조건 9 (fail-closed)', () => {
  it('정상 설정은 파싱된다', () => {
    const i = io()
    expect(bootConfig(i).tenantId).toBe('acme')
  })

  it.each([
    ['설정 파일이 없다', { readFile: () => { throw new Error('ENOENT') } }],
    ['JSON 이 깨졌다', { readFile: () => '{ not json' }],
    ['스키마가 거부한다', { readFile: () => JSON.stringify({ ...RAW_CFG, hosts: [] }) }],
    ['알 수 없는 최상위 키', { readFile: () => JSON.stringify({ ...RAW_CFG, x: 1 }) }],
    ['비밀번호 인증', {
      readFile: () => JSON.stringify({ ...RAW_CFG, hosts: [{ id: 'a', hostname: 'h', user: 'u', auth: { kind: 'password', password: 'x' } }] }),
    }],
  ])('%s 면 main 이 exit(1) 한다', async (_label, over) => {
    const i = io(over)
    await main(i, { connect: () => Promise.resolve() })
    expect(i.exits).toEqual([1])
    expect(i.errs.join('\n')).not.toBe('')
  })

  it('조립 단계가 던져도 exit(1) 한다 — 그물이 parseConfig 하나가 아니다', async () => {
    // 신뢰 저장소·감사 싱크·어댑터 조립은 전부 던질 수 있는 I/O 다. 계획은 여기에
    // 종료 배선을 두지 않았다(R39-05).
    const i = io()
    await main(i, {
      connect: () => Promise.resolve(),
      buildDeps: () => {
        throw new SentinelError('CONFIG_INVALID', '상태 디렉터리 권한이 너무 열려 있다')
      },
    })
    expect(i.exits).toEqual([1])
    expect(i.errs.join('\n')).toContain('CONFIG_INVALID')
  })

  it('전송 연결이 던져도 exit(1) 한다', async () => {
    const i = io()
    await main(i, { connect: () => Promise.reject(new Error('stdio 를 못 잡았다')) })
    expect(i.exits).toEqual([1])
  })

  it('성공하면 종료하지 않는다', async () => {
    const i = io()
    await main(i, { connect: () => Promise.resolve() })
    expect(i.exits).toEqual([])
  })

  /**
   * **B-83 — 부팅이 감사 체인을 한 번 전수로 센다.**
   *
   * 앵커는 착지했지만 **그것을 부팅에서 부르는 코드가 없었다.** `append` 의 꼬리 캐시는
   * 크기와 마지막 줄만 보므로 프로세스가 죽어 있는 동안의 **중간 레코드 변조**를 못 잡고,
   * 그 자리가 부팅 1회 전수 검증이다. 불변조건 1 은 감사가 **참일 때만** 의미가 있다.
   */
  it('감사 체인이 깨져 있으면 부팅이 멈춘다 (B-83)', async () => {
    const i = io()
    await main(i, {
      connect: () => Promise.resolve(),
      buildDeps: () => ({
        deps: { audit: { verify: () => ({ ok: false, reason: 'hash', brokenAt: 2 }) } } as unknown as PipelineDeps,
        trust: () => 'ok' as const,
        tunnelConnector: FAKE_CONNECTOR,
        transfer: FAKE_TRANSFER,
      }),
    })
    expect(i.exits).toEqual([1])
    expect(i.errs.join('')).toContain('AUDIT')
  })

  it('감사 체인을 읽지 못했을 뿐이면 깨졌다고 말하지 않는다 (B-172)', async () => {
    const i = io()
    await main(i, {
      connect: () => Promise.resolve(),
      buildDeps: () => ({
        deps: { audit: { verify: () => ({ ok: false, reason: '다른 서버', unreadable: true }) } } as unknown as PipelineDeps,
        trust: () => 'ok' as const,
        tunnelConnector: FAKE_CONNECTOR,
        transfer: FAKE_TRANSFER,
      }),
    })
    expect(i.exits).toEqual([1])
    expect(i.errs.join('')).toContain('감사 체인을 확인할 수 없다 (다른 서버)')
    expect(i.errs.join('')).not.toContain('깨져')
  })

  it('강제 종료의 흔적을 이었으면 알리고 뜬다 (B-173)', async () => {
    const i = io()
    let connected = false
    await main(i, {
      connect: () => {
        connected = true
        return Promise.resolve()
      },
      buildDeps: () => ({
        deps: { audit: { ...okAudit.audit, verify: () => ({ ok: true, recovered: 'torn-tail' }) } } as unknown as PipelineDeps,
        trust: () => 'ok' as const,
        tunnelConnector: FAKE_CONNECTOR,
        transfer: FAKE_TRANSFER,
      }),
    })
    expect(i.exits).toEqual([])
    expect(connected).toBe(true)
    expect(i.errs.join('')).toMatch(/앞선 서버가 감사를 적다가 강제로 죽었다.*torn-tail/)
  })

  it('감사 체인이 온전하면 부팅이 계속된다 — 오탐 가드 (B-83)', async () => {
    const i = io()
    let connected = false
    await main(i, {
      connect: () => {
        connected = true
        return Promise.resolve()
      },
      buildDeps: () => ({
        deps: okAudit as unknown as PipelineDeps,
        trust: () => 'ok' as const,
        tunnelConnector: FAKE_CONNECTOR,
        transfer: FAKE_TRANSFER,
      }),
    })
    expect(i.exits).toEqual([])
    expect(connected).toBe(true)
  })

  it('설정 오류 메시지가 stderr 로 간다 — stdout 은 전송의 것이다', async () => {
    const i = io({ readFile: () => '{ not json' })
    await main(i, { connect: () => Promise.resolve() })
    expect(i.errs.length).toBeGreaterThan(0)
  })

  /**
   * **스펙 §9-14 가 약속한 완화다.** "부팅 시 `argPattern` 규칙 수를 경고해 운영자가
   * 위험도를 보게 한다" — 교대 중복 `(a|aa)+` 는 부팅 게이트를 통과하는데 지수 시간이라
   * (실측은 스펙 §9-14) 근본 해결이 슬라이스 1 밖이기 때문이다.
   *
   * **그 경고를 내는 코드가 없었다**(라운드44 §9 재확인). `argPatternRuleCount` 는
   * `load.ts` 에 있었지만 아무도 부르지 않는 **죽은 코드**였고, 스펙만 있다고 말했다.
   */
  /**
   * **B-104 — 왜 닫혔는지 말하지 않는 fail-closed 는 운영자에게 적대적이다.**
   *
   * 실측(2026-09-09): 스키마 위반 설정으로 부팅하면 stderr 가 통째로
   * `[CONFIG_INVALID] 부팅 실패: 설정 검증 실패` 한 줄이었다. `parseConfig` 는 Zod issues
   * 를 `detail.issues` 에 싣는데(`load.ts:46-51`) `main` 이 `e.message` 만 찍어
   * **그것이 도달하지 않는다.** 대조군: JSON 파싱 실패는 파서 메시지가 실려 나온다 —
   * 같은 게이트의 두 실패 경로가 운영자에게 전혀 다른 품질을 준다.
   *
   * 불변조건 9 의 취지("조용히 죽은 규칙보다 부팅 오류가 낫다")는 **사유가 보일 때**
   * 성립한다.
   */
  it('스키마 위반이면 무엇이 잘못됐는지 stderr 에 나온다 (B-104)', async () => {
    const bad = { ...RAW_CFG, hosts: [{ id: 'web1', hostname: '10.0.0.11', user: 'deploy' }] }
    const i = io({ readFile: () => JSON.stringify(bad) })
    await main(i, { connect: () => Promise.resolve() })
    expect(i.exits).toEqual([1])
    const err = i.errs.join('')
    expect(err).toContain('CONFIG_INVALID')
    // 위반한 **자리**가 보여야 한다 — 'auth' 가 빠졌다는 사실이 운영자의 다음 행동이다.
    expect(err).toContain('auth')
  })

  /**
   * **B-37 — 같은 경로의 반대 방향.** B-104 는 아무것도 안 싣는 것을, 이것은 **값을
   * 그대로 되싣는 것**을 걱정한다. 그래서 처리도 같다: `forMessage` 로 상한과 제어열을
   * 건 뒤에 낸다.
   */
  it('설정 오류의 제어문자가 이스케이프되고 길이에 상한이 걸린다 (B-37)', async () => {
    // 키 이름 자체가 공격면이다 — Zod issue 의 path 로 되실린다.
    const evil = 'x'.repeat(5000) + String.fromCharCode(27) + '[2J가짜'
    const bad = { ...RAW_CFG, [evil]: 1 }
    const i = io({ readFile: () => JSON.stringify(bad) })
    await main(i, { connect: () => Promise.resolve() })
    expect(i.exits).toEqual([1])
    const err = i.errs.join('')
    // 원시 ESC 가 그대로 나가면 터미널이 화면을 지운다.
    expect(err).not.toContain(String.fromCharCode(27))
    // 5,000자를 통째로 붓지 않는다.
    expect(err.length).toBeLessThan(2000)
  })

  /** 상한이 64 이면 "어느 값이어야 하는가" 가 잘려 나간다 — 까닭은 끝까지 나와야 한다(B-171 F208). */
  it('사유가 긴 줄도 끝까지 나온다', async () => {
    const reason = `transfer.localRoot: ${'가'.repeat(200)}끝`
    const i = io()
    await main(i, {
      connect: () => Promise.resolve(),
      buildDeps: () => {
        throw new SentinelError('CONFIG_INVALID', '설정 검증 실패', { issues: [reason] })
      },
    })
    expect(i.errs.join('')).toContain('가끝')
  })

  it.each([
    ['겹친 키', () => `{"tenantId":"other",${JSON.stringify(RAW_CFG).slice(1)}`, 'tenantId'],
    ['깨진 바이트', () => Buffer.from([0x7b, 0xc7, 0xd1, 0x7d]), 'UTF-8'],
    ['없는 파일', () => { throw new Error('ENOENT: no such file') }, 'ENOENT'],
  ])('%s — CONFIG_INVALID 로 죽고 까닭을 말한다', async (_n, readFile, why) => {
    const i = io({ readFile })
    await main(i, { connect: () => Promise.resolve() })
    expect(i.exits).toEqual([1])
    expect(i.errs.join('')).toContain('[CONFIG_INVALID]')
    expect(i.errs.join('')).toContain(why)
  })

  it('홈이 비면 현재 폴더의 설정을 읽지 않고 죽는다', async () => {
    const read: string[] = []
    const i = io({ homedir: () => '', readFile: (p) => (read.push(p), JSON.stringify(RAW_CFG)) })
    await main(i, { connect: () => Promise.resolve() })
    expect(i.exits).toEqual([1])
    expect(read).toEqual([])
  })

  it('어느 설정으로 떴는지 말한다 — 클라이언트가 환경변수를 흘려도 드러난다', async () => {
    const file = path.join(tempHome(), 'my.json')
    const i = io({ env: { SENTINEL_SSH_CONFIG: file } })
    await main(i, { connect: () => Promise.resolve() })
    expect(i.exits).toEqual([])
    expect(i.errs.join('')).toContain(`[설정] ${file}\n`)
  })

  it('원문 오류의 제어문자가 그대로 나가지 않는다 (F251)', () => {
    const i = io()
    reportBootFailure(i, new Error(`x${String.fromCharCode(27)}[2J`))
    expect(i.errs.join('')).not.toContain(String.fromCharCode(27))
  })

  it('명령 줄을 한 칸에 적은 규칙을 경고한다', async () => {
    const policy = { autoAllow: [{ argv0: 'df -h', args: [] }] }
    const i = io({ readFile: () => JSON.stringify({ ...RAW_CFG, policy }) })
    await main(i, { connect: () => Promise.resolve() })
    expect(i.exits).toEqual([])
    expect(i.errs.join('')).toMatch(/\[경고\].*"df -h"/)
  })

  /** 신뢰 저장소의 원문은 `why` 에 있다 — 그것을 안 펴면 어느 파일이 왜 깨졌는지 모른다(F310). */
  it('why 도 편다', () => {
    expect(bootFailureDetail(new SentinelError('CONFIG_INVALID', 'x', { why: 'local.json 이 깨졌다' })).join()).toContain(
      'local.json 이 깨졌다',
    )
  })

  it.each([
    [10, undefined],
    [12, '… 그리고 2건 더'],
  ])('사유가 %d 건이면 열까지 펴고, 뺀 것이 있으면 몇 건인지 말한다', (n, more) => {
    const issues = Array.from({ length: n }, (_, k) => `사유${String(k)}`)
    const shown = bootFailureDetail(new SentinelError('CONFIG_INVALID', 'x', { issues }))
    expect(shown.filter((l) => l.includes('사유'))).toHaveLength(10)
    expect(shown[10]).toBe(more)
  })

  it('argPattern 규칙이 있으면 그 수를 경고한다 (스펙 §9-14)', async () => {
    const i = io({
      readFile: () =>
        JSON.stringify({
          ...RAW_CFG,
          policy: {
            autoAllow: [
              { argv0: 'grep', args: [{ argPattern: 'a+' }] },
              { argv0: 'sed', args: [{ argPattern: 'b+' }] },
            ],
          },
        }),
    })
    await main(i, { connect: () => Promise.resolve() })
    expect(i.exits).toEqual([])
    expect(i.errs.join('\n'), 'argPattern 규칙 수 경고가 없다').toMatch(/argPattern/)
    expect(i.errs.join('\n'), '몇 개인지 말해야 한다').toMatch(/2/)
  })

  it('argPattern 규칙이 없으면 경고하지 않는다 (오탐 가드)', async () => {
    const i = io({ readFile: () => JSON.stringify(RAW_CFG) })
    await main(i, { connect: () => Promise.resolve() })
    expect(i.errs.join('\n')).not.toMatch(/argPattern/)
  })

  it('risky argv0 경고가 stderr 로 나간다', async () => {
    const i = io({
      readFile: () =>
        JSON.stringify({ ...RAW_CFG, policy: { autoAllow: [{ argv0: 'sudo', args: [] }] } }),
    })
    await main(i, { connect: () => Promise.resolve() })
    expect(i.exits).toEqual([])
    expect(i.errs.join('\n')).toMatch(/sudo/)
    // B-152 — 문안은 **시험된 함수의 것**이다. 전에는 부팅이 `isRiskyArgv0` 로 자기 짧은 문안을
    // 따로 찍었고, 인자 슬롯까지 설명하는 `riskyArgv0Warnings` 는 `src` 호출자가 0 이었다.
    const [w] = riskyArgv0Warnings([{ argv0: 'sudo', args: [] }])
    expect(w, '전제: 판정 함수가 sudo 를 경고한다').toBeDefined()
    expect(i.errs.join('')).toContain(`[경고] ${w ?? ''}`)
    expect(i.errs.join(''), '옛 짧은 문안이 남았다 — 경고가 두 번 찍힌다').not.toContain(
      'auto-allow 에 위험한 argv0 가 있다',
    )
  })

  /**
   * **B-152 — 부팅이 상태 파일을 점검한다 (스펙 §6-3 · §9-8).** 판정 함수는 시험되고 있었지만
   * `src` 호출자가 0 이라 스펙이 약속한 경고가 한 번도 나오지 않았다([B-101] 과 같은 부류).
   * **경고는 종료가 아니다** — `exits` 가 비어야 하고, 부팅은 끝까지 간다(`connect` 가 불린다).
   */
  it('상태 파일 경고 — 느슨한 모드를 stderr 로 내고 종료하지 않는다 (B-152)', async () => {
    const i = io()
    const home = i.homedir()
    const trust = path.join(stateDirOf(i.env, home), 'acme.json')
    let connected = false
    await main(i, {
      connect: () => {
        connected = true
        return Promise.resolve()
      },
      stateFs: {
        platform: 'linux',
        statMode: (p) => (p === trust ? 0o100644 : undefined),
        resolve: (p) => p,
        readdir: () => [],
      },
    })
    expect(i.exits).toEqual([])
    expect(connected, '경고가 부팅을 멈췄다').toBe(true)
    const expected = checkStatePermissions(trust, { platform: 'linux', home, mode: 0o100644 })
    expect(expected, '전제: 판정 함수가 0644 를 경고한다').toBeDefined()
    expect(i.errs.join('')).toContain(`[경고] ${expected?.message ?? ''}`)
  })
})

/* eslint-disable no-console -- 가드가 실제로 무는지 보려면 console.log 를 불러야 한다.
   부르지 않고 '갈아치워졌는가' 만 보면 방어의 부수효과를 시험하는 것이지 방어를
   시험하는 것이 아니다(라운드38의 교훈). 범위를 이 describe 로 좁힌다. */
describe('불변조건 10 — stdout 청정', () => {
  it('가드를 걸면 console.log 가 stdout 을 더럽히지 않는다', () => {
    // 한 줄이면 stdio MCP 가 죽는다. 린트는 우리 코드만 보고, 의존성의 console.log 는
    // 못 막는다(B-19). 런타임 가드가 그 나머지를 덮는다.
    const outs: string[] = []
    const errs: string[] = []
    const restore = installStdoutGuard({
      stdout: (s) => outs.push(s),
      stderr: (s) => errs.push(s),
    })
    try {
      console.log('오염')
      console.info('오염2')
      console.debug('오염3')
    } finally {
      restore()
    }
    expect(outs).toEqual([])
    expect(errs.join('')).toContain('오염')
    expect(errs.join('')).toContain('오염2')
  })

  /**
   * **제품의 가드 그대로 본다 (F112).** 위 시험은 싱크를 넘기고 아래 배선 시험은 가드를 갈아 끼운다 — 부팅이 거는 진짜 가드를
   * 비워도 둘 다 초록이었다. vitest 는 `console` 을 제 것으로 바꿔 두므로, stdout 에 쓰는 진짜 `Console` 을 먼저 끼운다.
   */
  it('주입 없이 부팅하면 stdout 에 쓰는 console 메서드가 전부 stderr 로 간다', async () => {
    const outs: string[] = []
    const errs: string[] = []
    const into = (to: string[]) => new Writable({ write: (c, _e, done) => (to.push(String(c)), done()) })
    const before = { ...console }
    const spy = vi.spyOn(process.stderr, 'write').mockImplementation((c) => errs.push(String(c)) > 0)
    try {
      Object.assign(console, new Console({ stdout: into(outs), stderr: into([]) }))
      const speak: readonly [string, () => void][] = [
        ['log', () => console.log('log')],
        ['info', () => console.info('info')],
        ['debug', () => console.debug('debug')],
        ['dir', () => console.dir('dir')],
        ['dirxml', () => console.dirxml('dirxml')],
        ['table', () => console.table(['table'])],
        ['group', () => console.group('group')],
        ['groupCollapsed', () => console.groupCollapsed('groupCollapsed')],
        ['count', () => console.count('count')],
        ['timeLog', () => (console.time('timeLog'), console.timeLog('timeLog'), console.timeEnd('timeLog'))],
        ['timeEnd', () => (console.time('timeEnd'), console.timeEnd('timeEnd'))],
      ]
      const heard = (from: string[]): string[] =>
        speak.flatMap(([name, say]) => {
          from.length = 0
          say()
          return from.join('').includes(name) ? [name] : []
        })
      expect(heard(outs), '전제: 가드가 없으면 전부 stdout 에 쓴다').toEqual(speak.map(([name]) => name))
      const i = io()
      await main(i, { registrar: fakeRegistrar().registrar, connect: () => Promise.resolve() })
      expect(i.exits).toEqual([])
      outs.length = 0
      expect(heard(errs)).toEqual(speak.map(([name]) => name))
      expect(outs).toEqual([])
    } finally {
      Object.assign(console, before)
      spy.mockRestore()
    }
  })

  it('가드를 풀면 원래 console.log 가 돌아온다', () => {
    const before = console.log
    const restore = installStdoutGuard({ stdout: () => undefined, stderr: () => undefined })
    expect(console.log).not.toBe(before)
    restore()
    expect(console.log).toBe(before)
  })

  it('console.error 는 가드가 건드리지 않는다 — 진단을 삼키지 않는다', () => {
    // 가드의 목적은 stdout 오염을 막는 것이지 진단을 없애는 것이 아니다.
    // console.error 까지 갈아치우면 다음 사람이 눈이 먼다.
    const before = console.error
    const restore = installStdoutGuard({ stdout: () => undefined, stderr: () => undefined })
    try {
      expect(console.error).toBe(before)
    } finally {
      restore()
    }
  })
})

/**
 * **라운드40 — 배선을 못 박는다.**
 *
 * 사후 Grok 판정: *"YES because mocks certify stubs not wiring"* — 그리고 그 판정대로
 * 후보 **11건이 전부 초록으로 살아남았다.** 라운드38이 파이프라인에서 배운 것과 같은
 * 모양이 새 옷을 입고 다시 나왔다: 조각은 하나씩 시험했는데 **그 조각들이 실제로
 * 이어져 있는지**는 아무도 안 봤다.
 *
 * 구체적으로 못 보던 것:
 *   - 핸들러가 `extract` 의 결과를 **그대로** 넘기는가 (cwd·env·kind 를 떨궈도 초록)
 *   - 핸들러가 **주입된** deps·principal 을 넘기는가 (다른 테넌트를 넘겨도 초록)
 *   - `main()` 이 `publicHostView` 를 **실제로 부르는가** (원시 호스트를 실어도 초록)
 *   - 등록이 연결보다 **먼저**인가 (순서를 뒤집어도 초록)
 *   - 등록 config 가 description·outputSchema 를 나르는가
 */
describe('배선 — 조각이 아니라 이음매를 본다 (라운드40)', () => {
  const richArgs = {
    host: 'web1',
    argv: ['psql', '-c', 'select 1'],
    cwd: '/var/lib/postgresql',
    env: { PGUSER: 'deploy' },
    timeoutMs: 5_000,
  }

  it('핸들러가 extract 의 결과를 그대로 넘긴다 — cwd·env 를 떨구지 않는다', async () => {
    // 떨구면 **무승인 경로가 열린다**(불변조건 5): 정책은 cwd 를 보고 에스컬레이션할
    // 근거를 잃고, 승인 화면과 감사도 그것을 못 본다.
    const { registrar, invoke } = fakeRegistrar()
    const c = wired()
    registerAll(registrar, c)
    await invoke('ssh_exec', richArgs, ctx())
    expect(c.runPipeline.mock.calls[0]?.[3]).toEqual({
      kind: 'exec',
      argv: ['psql', '-c', 'select 1'],
      cwd: '/var/lib/postgresql',
      env: { PGUSER: 'deploy' },
      timeoutMs: 5_000,
    })
  })

  it('핸들러가 주입된 의존성을 필드별로 그대로 넘긴다 — 우회 배선을 만들지 않는다', async () => {
    /**
     * **Task 5 이전에는 `toBe(c.deps)` 통짜 참조 하나로 봤다.** `approver` 가 요청
     * 범위로 들어오면서 핸들러는 `{ ...ctx.deps, approver }` 처럼 **매 요청 새 객체**를
     * 만들 수밖에 없다 — 그래서 통짜 비교는 이제 항상 깨진다.
     *
     * 대신 실제 주입 의존성(`inventory`·`policy`·`adapter`·`audit`·`taint`·`grants`)이
     * **하나하나 같은 객체**인지를 본다. 이것이 원래의 단일 `toBe` 보다 더 엄격하다 —
     * `toMatchObject` 는 구조가 비슷한 다른 adapter 나 audit 싱크로 몰래 갈아끼워도
     * 통과시키지만(그것이 바로 이 테스트가 잡으려는 우회다), 필드별 `toBe` 는 못
     * 봐 넘긴다. `approver` 만 새로 붙었는지 별도로 확인한다.
     *
     * **필드별 검사만으로는 여섯 개 키만 본다 — 엉뚱한 추가 키(예: `now` 나
     * `nonceSource` 를 몰래 덧씌우는 것)는 못 잡는다(리뷰 지적).** 옛 통짜
     * `toBe(c.deps)` 는 그것을 공짜로 잡아 줬었다 — 키 집합까지 정확히 맞춰
     * 그 능력을 복원한다: 넘어온 객체의 키는 주입된 키 + `approver` 딱 그것이어야 한다.
     */
    const { registrar, invoke } = fakeRegistrar()
    const c = wired()
    registerAll(registrar, c)
    await invoke('ssh_exec', { host: 'web1', argv: ['df', '-h'] }, ctx())
    const passed = c.runPipeline.mock.calls[0]?.[0] as PipelineDeps
    for (const k of ['inventory', 'policy', 'adapter', 'audit', 'taint', 'grants'] as const) {
      expect(passed[k], `${k} 이 주입된 것과 다른 객체다 — 우회 배선`).toBe(c.deps[k])
    }
    expect(passed.approver, '요청 범위 approver 가 안 붙었다').toBeDefined()
    expect(
      Object.keys(passed).sort(),
      '엉뚱한 키가 끼어들었다 — 주입된 키 + approver 딱 그만큼이어야 한다',
    ).toEqual([...Object.keys(c.deps), 'approver'].sort())
  })

  it('핸들러가 문맥의 principal 을 그대로 넘긴다 — 테넌트를 바꿀 수 없다', async () => {
    const { registrar, invoke } = fakeRegistrar()
    const c = wired()
    registerAll(registrar, c)
    await invoke('ssh_exec', { host: 'web1', argv: ['df', '-h'] }, ctx())
    expect(c.runPipeline.mock.calls[0]?.[1]).toBe(c.principal)
  })

  it('등록 config 가 description 과 outputSchema 를 나른다', async () => {
    // 툴 객체의 description 만 보면, 등록할 때 빈 문자열로 갈아쳐도 초록이다 —
    // 모델은 등록된 것을 읽지 툴 객체를 읽지 않는다.
    const { registrar, tools } = fakeRegistrar()
    registerAll(registrar, wired())
    const exec = tools.get('ssh_exec')
    expect(exec?.config.description).toBe(execTool.description)
    expect(exec?.config.outputSchema).toBe(PipelineOutputSchema)
    // local-only 는 파이프라인 출력 모양을 갖지 않는다.
    expect(tools.get('ssh_list_hosts')?.config.outputSchema).toBeUndefined()
    expect(tools.get('ssh_list_hosts')?.config.description).toBe(listHostsTool.description)
    await Promise.resolve()
  })

  it('structured 의 decision 을 다시 쓰지 않는다', async () => {
    // 승인으로 통과한 실행이 MCP 경계에서 자동 허용으로 세탁되면 불변조건 4 를
    // 사후에 증명할 수 없다. 픽스처가 언제나 allow 면 이 축은 봉인된 적이 없다.
    const { registrar, invoke } = fakeRegistrar()
    const approved: PipelineResult = {
      ...RESULT,
      structured: { ...RESULT.structured, decision: 'approved' },
    }
    const c = wired({
      runPipeline: vi.fn<RegisterContext['runPipeline']>(() => Promise.resolve(approved)),
    })
    registerAll(registrar, c)
    const r = (await invoke('ssh_exec', { host: 'web1', argv: ['df', '-h'] }, ctx())) as {
      structuredContent: { decision: string }
    }
    expect(r.structuredContent.decision).toBe('approved')
  })
})

/**
 * 부팅은 감사 체인을 전수로 센다(B-83). 배선 테스트의 관심사는 그것이 아니므로
 * **온전한 체인**을 준다 — 스텁이 `verify` 를 빠뜨리면 부팅이 거기서 멈춰
 * 정작 시험하려던 이음매에 도달하지 못한다.
 */
/** 부팅은 이제 **읽기(`verify`)와 쓰기(`probeWritable`) 둘 다** 묻는다(라운드67 S3-1). */
const okOnlyMine = (tenantId: string) => ({ ok: tenantId === RAW_CFG.tenantId })
const okAudit = { audit: { verify: okOnlyMine, probeWritable: okOnlyMine } }

describe('main() 의 배선 — 조립한 것을 실제로 쓰는가 (라운드40)', () => {
  /** `main` 이 등록한 **진짜 핸들러**를 잡아 부른다. 스텁을 시험하지 않기 위해서. */
  const bootIntoFake = async (over: Partial<BootIo> = {}, trust: TrustState = 'ok') => {
    const { registrar, tools, invoke } = fakeRegistrar()
    const i = io(over)
    const seen: unknown[][] = []
    const deps = { marker: 'built', ...okAudit } as unknown as PipelineDeps
    const connectCalls: string[][] = []
    await main(i, {
      registrar,
      installGuard: () => () => undefined,
      buildDeps: () => ({ deps, trust: () => trust, tunnelConnector: FAKE_CONNECTOR, transfer: FAKE_TRANSFER }),
      connect: (r) => {
        // 연결 시점에 툴이 이미 등록돼 있어야 한다. **매 호출을 기록한다** —
        // 마지막 값만 보면 연결을 두 번 부르는 mutant 가 눈감는다(실측).
        connectCalls.push([...tools.keys()])
        expect(r).toBe(registrar)
        return Promise.resolve()
      },
    })
    return { i, tools, invoke, seen, deps, connectCalls }
  }

  it('연결 시점에 모든 툴이 이미 등록돼 있다', async () => {
    // 순서를 뒤집으면 툴 목록이 비어 있는 동안 요청을 받는다.
    const { connectCalls } = await bootIntoFake()
    expect(connectCalls).toHaveLength(1)
    expect(connectCalls[0]?.sort()).toEqual(ALL_TOOLS.map((t) => t.name).sort())
  })

  it('등록을 다 못 하면 연결도 하지 않는다 — 툴이 빠진 서버가 부팅하지 않는다', async () => {
    let registered = 0
    let connected = false
    const i = io()
    await main(i, {
      registrar: {
        registerTool: () => {
          registered += 1
          if (registered === ALL_TOOLS.length) throw new Error('마지막 툴을 등록하지 못했다')
        },
      },
      installGuard: () => () => undefined,
      connect: () => Promise.resolve(void (connected = true)),
    })
    expect([registered, connected, i.exits]).toEqual([ALL_TOOLS.length, false, [1]])
  })

  it('list-hosts 가 설정의 호스트를 투영해서 돌려준다 — 원시 호스트가 아니다', async () => {
    // 투영 함수가 있어도 `main` 이 안 부르면 그만이다. 실제 설정에는
    // identityFile 이 들어 있으므로 새면 여기서 보인다.
    const { invoke } = await bootIntoFake()
    const r = (await invoke('ssh_list_hosts', {}, ctx())) as {
      structuredContent: { hosts: { id: string; trust: string }[] }
    }
    expect(JSON.stringify(r)).not.toContain('identityFile')
    expect(JSON.stringify(r)).not.toContain('id_ed25519')
    expect(r.structuredContent.hosts.map((h) => h.id).sort()).toEqual(['db1', 'web1'])
    expect(Object.keys(r.structuredContent.hosts[0] ?? {}).sort()).toEqual([
      'authKind',
      'hostname',
      'id',
      'port',
      'trust',
      'user',
    ])
  })

  it('trust 상태가 조립기에서 온다 — 전부 ok 로 박지 않는다', async () => {
    const { invoke } = await bootIntoFake({}, 'missing')
    const r = (await invoke('ssh_list_hosts', {}, ctx())) as {
      structuredContent: { hosts: { trust: string }[] }
    }
    expect(r.structuredContent.hosts.every((h) => h.trust === 'missing')).toBe(true)
  })

  it('principal 이 설정의 tenantId 에서 온다', async () => {
    const { registrar, invoke } = fakeRegistrar()
    const i = io()
    await main(i, { registrar, installGuard: () => () => undefined, connect: () => Promise.resolve() })
    // 없는 호스트라 밖에 닿지 않고 거부의 기록만 남는다. 테넌트가 갈리면 그 줄이 다른 체인으로 간다.
    const r = (await invoke('ssh_exec', { host: 'nope', argv: ['df', '-h'] }, ctx())) as { _meta: Record<string, string> }
    expect(r._meta[ERROR_CODE_META]).toBe('HOST_NOT_FOUND')
    const audit = createFileAuditSink(auditDirOf(stateDirOf(i.env, i.homedir())), () => new Date())
    expect(audit.read('acme')).toMatchObject([{ type: 'security', tenantId: 'acme', principalId: 'local', code: 'HOST_NOT_FOUND' }])
    expect(audit.read('local')).toEqual([])
  })

  it('부팅이 stdout 가드를 건다', async () => {
    // 진입점에만 두면 아무 테스트도 그것이 걸리는지 못 본다(R40-07).
    let installed = 0
    const i = io()
    await main(i, {
      registrar: fakeRegistrar().registrar,
      installGuard: () => {
        installed += 1
        return () => undefined
      },
      buildDeps: () => ({ deps: okAudit as unknown as PipelineDeps, trust: () => 'ok' as const, tunnelConnector: FAKE_CONNECTOR, transfer: FAKE_TRANSFER }),
      connect: () => Promise.resolve(),
    })
    expect(installed).toBe(1)
  })

  it('가드가 설정 읽기보다 먼저 걸린다 — 조립 중 오염을 막는다', async () => {
    const order: string[] = []
    const i = io({ readFile: () => { order.push('readFile'); return JSON.stringify(RAW_CFG) } })
    await main(i, {
      registrar: fakeRegistrar().registrar,
      installGuard: () => {
        order.push('guard')
        return () => undefined
      },
      buildDeps: () => {
        order.push('buildDeps')
        return { deps: okAudit as unknown as PipelineDeps, trust: () => 'ok' as const, tunnelConnector: FAKE_CONNECTOR, transfer: FAKE_TRANSFER }
      },
      connect: () => Promise.resolve(),
    })
    expect(order[0]).toBe('guard')
    expect(order).toEqual(['guard', 'readFile', 'buildDeps'])
  })
})


/**
 * **실배선 조립기 `defaultBuildDeps` 를 실제로 돌린다 (라운드40 R40-03b).**
 *
 * 위의 모든 `main` 테스트는 `buildDeps` 를 주입한다 — 편하지만, 그러면 **제품이
 * 실제로 쓰는 조립기는 아무도 돌리지 않는다.** mutation 이 그것을 드러냈다:
 * `trust: () => 'ok'` 로 박아도 초록이었다. 등록되지 않은 호스트가 등록됐다고
 * 보이는 것은 운영자에게 거짓말이다 — 그는 실행이 하드 실패할 것을 모른다.
 *
 * 그래서 여기서는 임시 디렉터리에 **진짜 신뢰 저장소 파일**을 놓고 부팅시킨다.
 */
describe('defaultBuildDeps — 제품이 쓰는 조립기 (라운드40)', () => {
  const stage = () => {
    const root = mkdtempSync(path.join(tmpdir(), 'sentinel-boot-'))
    const cfgPath = path.join(root, 'config.json')
    writeFileSync(cfgPath, JSON.stringify(RAW_CFG))
    const stateDir = path.join(root, 'state')
    mkdirSync(stateDir, { recursive: true })
    // web1 만 등록한다. db1 은 등록되지 않은 채로 둔다.
    writeFileSync(
      path.join(stateDir, 'acme.json'),
      JSON.stringify([
        {
          hostId: 'web1',
          hostname: '10.0.0.11',
          port: 22,
          keyType: 'ssh-ed25519',
          keyBlobBase64: 'AAAA',
          addedAt: '2026-09-04T00:00:00.000Z',
          addedBy: 'op',
        },
      ]),
    )
    return { root, cfgPath }
  }

  it('신뢰 저장소에 있는 호스트만 trust: ok 다', async () => {
    const { root, cfgPath } = stage()
    const { registrar, invoke } = fakeRegistrar()
    const i = io({
      env: { SENTINEL_SSH_CONFIG: cfgPath },
      homedir: () => root,
      readFile: (p) => readFileSync(p, 'utf8'),
    })
    await main(i, {
      registrar,
      installGuard: () => () => undefined,
      connect: () => Promise.resolve(),
    })
    expect(i.exits).toEqual([])

    const r = (await invoke('ssh_list_hosts', {}, ctx())) as {
      structuredContent: { hosts: { id: string; trust: string }[] }
    }
    const byId = new Map(r.structuredContent.hosts.map((h) => [h.id, h.trust]))
    expect(byId.get('web1')).toBe('ok')
    // 등록되지 않은 호스트를 ok 로 보여주면 운영자는 하드 실패를 예상하지 못한다.
    expect(byId.get('db1')).toBe('missing')
    // 실배선 경로에서도 키 경로는 나가지 않는다.
    expect(JSON.stringify(r)).not.toContain('id_ed25519')
  })

  /** 이름만 견주면 주소를 바꾼 호스트가 ok 로 보이고 실행은 거부된다 — 둘은 같은 저장소를 같은 열쇠로 본다(B-171 F304). */
  it('등록한 뒤 주소가 바뀐 호스트는 ok 가 아니고, 뜬 뒤에 등록한 호스트는 ok 다', async () => {
    const { root, cfgPath } = stage()
    const file = path.join(root, 'state', 'acme.json')
    const entries = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>[]
    const rowOf = async (invoke: ReturnType<typeof fakeRegistrar>['invoke']) => {
      const r = (await invoke('ssh_list_hosts', {}, ctx())) as { structuredContent: { hosts: { id: string; trust: string }[] } }
      return r.structuredContent.hosts.find((h) => h.id === 'web1')?.trust
    }
    writeFileSync(file, JSON.stringify(entries.map((e) => ({ ...e, hostname: 'moved.example' }))))
    const { registrar, invoke } = fakeRegistrar()
    const i = io({ env: { SENTINEL_SSH_CONFIG: cfgPath }, homedir: () => root, readFile: (p) => readFileSync(p, 'utf8') })
    await main(i, { registrar, installGuard: () => () => undefined, connect: () => Promise.resolve() })
    expect(await rowOf(invoke)).toBe('missing')
    writeFileSync(file, JSON.stringify(entries))
    expect(await rowOf(invoke)).toBe('ok')
    // 같은 호스트에 다른 키가 둘이면 실행은 거부된다. 목록도 ok 라고 하지 않는다.
    writeFileSync(file, JSON.stringify([...entries, ...entries.map((e) => ({ ...e, keyBlobBase64: 'BBBB' }))]))
    expect(await rowOf(invoke)).toBe('unreadable')
    // 뜬 뒤에 깨진 저장소를 missing 이라 하면 `trust add` 를 시키게 된다 — 고칠 것은 저장소다(라운드122).
    writeFileSync(file, '{')
    expect(await rowOf(invoke)).toBe('unreadable')
  })

  /**
   * **세 연결이 설정의 테넌트로 저장소를 읽는다 (F160).** 다른 테넌트를 읽으면 등록한 호스트가 미등록으로 보인다. 그래서 **다른 키**를
   * 등록해 둔다 — 읽었으면 불일치, 못 읽었으면 미등록이다. 운영자의 줄에는 대조할 지문 둘이 있어야 한다.
   */
  it.each([
    ['ssh_exec', { argv: ['df', '-h'] }],
    ['ssh_tunnel_open', { remoteHost: '127.0.0.1', remotePort: 5432 }],
    ['ssh_download', { localPath: 'new.txt', remotePath: '/srv/a.txt' }],
  ])('%s 가 진짜 서버의 키를 이 테넌트에 등록된 키와 대조한다', async (tool, args) => {
    const [offered, known] = [keyPair(), keyPair()]
    const box = await startLoopbackSshd(offered.private, {})
    try {
      const home = realpathSync.native(tempHome())
      const host = { hostname: '127.0.0.1', port: box.port }
      const identityFile = path.join(tempHome(), 'id')
      writeFileSync(identityFile, keyPair().private, { mode: 0o600 })
      const cfg = {
        tenantId: 'acme',
        hosts: [{ id: 'web1', ...host, user: 'deploy', auth: { kind: 'key', identityFile } }],
        policy: RAW_CFG.policy,
        tunnels: { allowOpen: [{ hostId: 'web1', remoteHost: '127.0.0.1', remotePort: 5432 }] },
        transfer: { localRoot: home, remoteRoots: ['/srv'] },
      }
      const i = io({ homedir: () => home, readFile: () => JSON.stringify(cfg) })
      const stateDir = stateDirOf(i.env, home)
      mkdirSync(stateDir, { recursive: true })
      const entry = { hostId: 'web1', ...host, keyType: 'ssh-ed25519', keyBlobBase64: known.blob.toString('base64') }
      writeFileSync(path.join(stateDir, 'acme.json'), JSON.stringify([{ ...entry, addedAt: '2026-12-28T00:00:00.000Z', addedBy: 'op' }]))
      const { registrar, invoke } = fakeRegistrar()
      await main(i, { registrar, installGuard: () => () => undefined, connect: () => Promise.resolve() })
      const yes: HandlerCtx = {
        mcpReq: { signal: new AbortController().signal, elicitInput: () => Promise.resolve({ action: 'accept', content: { grant: 'once' } }) },
      }
      const r = (await invoke(tool, { host: 'web1', ...args }, yes)) as { _meta?: Record<string, string> }
      expect(r._meta?.[ERROR_CODE_META], JSON.stringify(r)).toBe('HOST_KEY_MISMATCH')
      const said = i.errs.find((l) => l.includes('HOST_KEY_MISMATCH')) ?? ''
      expect(said).toContain(`known="${sha256Fingerprint(known.blob)}" offered="${sha256Fingerprint(offered.blob)}"`)
    } finally {
      box.conn?.end()
      box.close()
    }
  })

  it('신뢰 저장소 파일이 없으면 전부 missing 이다 — ok 로 실패하지 않는다', async () => {
    const { root, cfgPath } = stage()
    rmSync(path.join(root, 'state', 'acme.json'))
    const { registrar, invoke } = fakeRegistrar()
    const i = io({
      env: { SENTINEL_SSH_CONFIG: cfgPath },
      homedir: () => root,
      readFile: (p) => readFileSync(p, 'utf8'),
    })
    await main(i, {
      registrar,
      installGuard: () => () => undefined,
      connect: () => Promise.resolve(),
    })
    const r = (await invoke('ssh_list_hosts', {}, ctx())) as {
      structuredContent: { hosts: { trust: string }[] }
    }
    expect(r.structuredContent.hosts.every((h) => h.trust === 'missing')).toBe(true)
  })

  it('신뢰 저장소가 깨져 있으면 부팅이 실패한다 — 폴백 없음 (불변조건 9)', async () => {
    const { root, cfgPath } = stage()
    writeFileSync(path.join(root, 'state', 'acme.json'), '{}')
    const i = io({
      env: { SENTINEL_SSH_CONFIG: cfgPath },
      homedir: () => root,
      readFile: (p) => readFileSync(p, 'utf8'),
    })
    await main(i, {
      registrar: fakeRegistrar().registrar,
      installGuard: () => () => undefined,
      connect: () => Promise.resolve(),
    })
    expect(i.exits).toEqual([1])
    // 깨진 저장소는 **미등록이 아니다** (B-130 F2 · 라운드79) — 운영자가 고칠 것은
    // 신뢰가 아니라 파일이다.
    expect(i.errs.join('\n')).toContain('TRUST_STORE_UNREADABLE')
  })
})

/**
 * **Task 5 — grants 는 프로세스 수명, approver 는 요청 수명.**
 *
 * 반대로 배선하면 기능이 조용히 죽는다: `grants` 를 요청마다 새로 만들면 한 요청이
 * 딴 세션 grant 가 다음 요청에서 절대 안 보이고, `approver` 를 부팅에서 만들면
 * (애초에 그때는 `ctx` 가 없어 타입이 막지만) 첫 요청의 화면에 고정된다.
 */
describe('전송의 부팅 (1-C)', () => {
  const boot = async (localRootOf: ((cfgDir: string) => string) | undefined) => {
    const cfgDir = path.join(realpathSync.native(tempHome()), 'cfg')
    mkdirSync(cfgDir)
    const cfg = { ...RAW_CFG, ...(localRootOf === undefined ? {} : { transfer: { localRoot: localRootOf(cfgDir), remoteRoots: ['/srv', '/data'] } }) }
    const { registrar, invoke } = fakeRegistrar()
    const i = io({ env: { SENTINEL_SSH_CONFIG: path.join(cfgDir, 'config.json') }, readFile: () => JSON.stringify(cfg) })
    let connected = false
    await main(i, { registrar, installGuard: () => () => undefined, connect: () => Promise.resolve(void (connected = true)) })
    return { i, invoke, cfgDir, connected }
  }

  /** 그 구성은 전송을 켰는데 전부 거부된다 — 조용히 죽은 설정보다 부팅 오류가 낫다(불변조건 9). */
  it.each<[string, (cfgDir: string) => string]>([
    ['그 자체', (d) => d],
    ['그 아래', (d) => path.join(d, 'files')],
  ])('localRoot 가 설정 디렉터리 %s 면 부팅이 끝난다', async (_n, rootOf) => {
    const { i, connected } = await boot(rootOf)
    expect([i.exits, connected]).toEqual([[1], false])
    expect(i.errs.join('')).toMatch(/\[CONFIG_INVALID\].*localRoot/)
  })

  it('설정 디렉터리를 품은 localRoot 는 뜬다 — 천장이 그 안을 지킨다 (오탐 가드)', async () => {
    const { i, connected } = await boot((d) => path.dirname(d))
    expect([i.exits, connected]).toEqual([[], true])
  })

  it.each([true, false])('ssh_list_hosts 가 전송할 자리를 말한다 — 절이 있으면 두 키, 없으면 null (%s)', async (on) => {
    const { invoke, cfgDir } = await boot(on ? (d) => path.dirname(d) : undefined)
    const r = (await invoke('ssh_list_hosts', {}, ctx())) as { structuredContent: { hosts: object[]; transfer: unknown }; content: { text: string }[] }
    expect(r.structuredContent.transfer).toEqual(on ? { localRoot: path.dirname(cfgDir), remoteRoots: ['/srv', '/data'] } : null)
    expect(Object.keys(r.structuredContent).sort()).toEqual(['hosts', 'transfer'])
    // 호스트마다의 항목은 여섯 그대로다.
    for (const h of r.structuredContent.hosts) expect(Object.keys(h)).toHaveLength(6)
    expect(JSON.parse(r.content[0]?.text ?? '')).toEqual(r.structuredContent)
  })

  /** 싱크가 둘이면 체인이 갈리고, 창 저장소가 둘이면 거부가 창을 닫지 못한다. */
  it('전송은 exec 이 쓰는 바로 그 객체와, 부팅이 쓰는 그 경로로 조립된다', () => {
    const i = io()
    const { deps, transfer } = defaultBuildDeps(bootConfig(i), i)
    for (const k of ['inventory', 'audit', 'taint', 'grants', 'warn'] as const) {
      expect(deps[k], k).toBeDefined()
      expect(transfer[k], k).toBe(deps[k])
    }
    expect(transfer.local).toBe(realLocalFs)
    expect(transfer.stateDir).toBe(stateDirOf(i.env, i.homedir()))
    expect(path.dirname(transfer.configPath)).toBe(configDirOf(i.env, i.homedir()))
    expect(transfer.stateDir).toBe(path.join(path.dirname(transfer.configPath), 'state'))
    expect(transfer.stageHooks, '시험 손잡이가 제품에 섰다').toBeUndefined()
  })
})

describe('grants·approver 수명 배선 (Task 5)', () => {
  const approvalReq = {
    principal: { tenantId: 'local', id: 'local', source: 'stdio-local' as const },
    hostId: 'web1',
    sourceKind: 'exec' as const,
    argvCanonical: ['df', '-h'],
    cwd: null,
    env: [],
    sessionOffered: true,
    wireHash: 'sha256:' + 'a'.repeat(64),
    reason: '테스트',
    recentTaints: [],
    refuse: denial('거부', undefined, { tenantId: 'local', principalId: 'local', hostId: 'web1' }),
    scope: {
      tenantId: 'local',
      principalId: 'local',
      hostId: 'web1',
      sourceKind: 'exec' as const,
      policyEpoch: 'p1',
      inventoryEpoch: 'i1',
    },
  }

  it('grant 저장소가 부팅에서 만들어져 요청 사이에 살아 있다', async () => {
    const { registrar } = fakeRegistrar()
    const i = io()
    const built: PipelineDeps[] = []
    await main(i, {
      registrar,
      connect: () => Promise.resolve(),
      buildDeps: (cfg, bio) => {
        const r = defaultBuildDeps(cfg, bio)
        built.push(r.deps)
        return r
      },
    })
    expect(built[0]?.repeats?.ask('k').repeat).toBeUndefined()
    expect(built[0]?.repeats?.ask('k').repeat, '되풀이를 아무도 세지 않는다').toBe('waiting')
    const grants = built[0]?.grants
    if (grants === undefined) throw new Error('grants 가 주입되지 않았다')
    // 조립된 저장소의 시계가 진짜여야 창이 끝난다 — 부품 시험은 시계를 넘겨 받아 이것을 못 본다(B-201).
    const before = Date.now()
    const { id } = grants.mint(approvalReq.scope, GRANT_TTL_MS)
    const after = Date.now()
    expect(grants.find(approvalReq.scope, before + GRANT_TTL_MS - 1)?.id).toBe(id)
    expect(grants.find(approvalReq.scope, after + GRANT_TTL_MS + 1), '창이 끝나지 않는다').toBeUndefined()
  })

  /** 요청마다 새로 만들면 아무것도 묶지 못한다. 명령 둘 · 전송 둘은 자리를 나눠 쓰고, 터널은 따로다(B-182). */
  it('부팅이 만든 자리를 요청들이 나눠 쓴다 — 명령 · 터널 · 전송이 각각 상한에서 거절된다', async () => {
    const { registrar, invoke } = fakeRegistrar()
    const localRoot = realpathSync.native(tempHome())
    writeFileSync(path.join(localRoot, 'a.txt'), 'x')
    const cfg = {
      tenantId: 'local',
      hosts: [{ id: 'db1', hostname: '10.0.0.12', user: 'deploy', auth: { kind: 'agent' } }],
      policy: { autoAllow: [] },
      tunnels: { allowOpen: [{ hostId: 'db1', remoteHost: '127.0.0.1', remotePort: 5432 }] },
      transfer: { localRoot, remoteRoots: ['/srv'] },
    }
    await main(io({ readFile: () => JSON.stringify(cfg) }), { registrar, connect: () => Promise.resolve() })

    let screens = 0
    const pending = {
      mcpReq: {
        signal: new AbortController().signal,
        elicitInput: () => {
          screens += 1
          return new Promise(() => undefined)
        },
      },
    } as unknown as HandlerCtx
    const overflow = async (tools: [string, Record<string, unknown>][], max: number): Promise<string> => {
      screens = 0
      for (let i = 0; i < max; i += 1) void invoke(...(tools[i % tools.length] as [string, unknown]), pending)
      await vi.waitFor(() => expect(screens).toBe(max))
      const r = (await invoke(...(tools[0] as [string, unknown]), pending)) as { content: { text: string }[] }
      expect(screens, '상한을 넘었는데 화면이 더 떴다').toBe(max)
      return r.content[0]?.text ?? ''
    }
    const said = await overflow(
      [
        ['ssh_exec', { host: 'db1', argv: ['id'] }],
        ['ssh_exec_shell', { host: 'db1', script: 'id' }],
      ],
      MAX_COMMANDS_IN_FLIGHT,
    )
    expect(said).toMatch(/TOO_MANY_IN_FLIGHT.*명령 10개.*실행하지 않았다.*끝난 뒤 다시.*사람이 답하거나 화면이 만료되면\(길어야 5분\) 빈다/)
    const tunnel = await overflow([['ssh_tunnel_open', { host: 'db1', remoteHost: '127.0.0.1', remotePort: 5432 }]], MAX_TUNNELS)
    expect(tunnel).toMatch(/TOO_MANY_IN_FLIGHT.*터널 8개.*ssh_tunnel_close.*사람이 답하거나 화면이 만료/)
    const transfer = await overflow(
      [
        ['ssh_upload', { host: 'db1', localPath: 'a.txt', remotePath: '/srv/a.txt' }],
        ['ssh_download', { host: 'db1', localPath: 'new.txt', remotePath: '/srv/a.txt' }],
      ],
      MAX_CONCURRENT_TRANSFERS,
    )
    expect(transfer).toMatch(/TOO_MANY_IN_FLIGHT.*전송 2개.*시작하지 않았다.*끝난 뒤 다시.*사람이 답하거나 화면이 만료/)
  })

  /** 저장소와 파이프라인이 다른 시계를 쓰면 벽시계가 뒤로 간 뒤의 창이 태어나자마자 죽거나 끝없이 산다(B-202). */
  it('조립된 저장소는 파이프라인과 같은 시계를 쓴다', () => {
    vi.useFakeTimers({ now: 2_000_000_000_000 })
    try {
      lifetimeNow()
      vi.setSystemTime(2_000_000_000_000 - 86_400_000)
      const i = io()
      const grants = defaultBuildDeps(bootConfig(i), i).deps.grants
      grants?.mint(approvalReq.scope, GRANT_TTL_MS)
      expect(grants?.find(approvalReq.scope, lifetimeNow() + GRANT_TTL_MS)).toBeDefined()
      expect(grants?.find(approvalReq.scope, lifetimeNow() + GRANT_TTL_MS + 1)).toBeUndefined()
    } finally {
      vi.useRealTimers()
    }
  })

  /**
   * **직접 만든 mutation 확인.** `createGrantStore(...)` 를 부팅(`defaultBuildDeps`)
   * 이 아니라 요청 경로(`registerAll` 의 cb)에서 만들도록 되돌리면, 두 요청이 서로
   * 다른 grant 저장소를 받는다 — 위 필드별 `toBe(c.deps.grants)` 검사가 그것을 잡는다.
   * 여기서는 그 축을 `wired()` 수준에서 한 번 더, 두 번째 호출로 재확인한다.
   */
  it('요청 두 번이 같은 grants 인스턴스를 받는다 — 요청마다 새로 만들지 않는다', async () => {
    const { registrar, invoke } = fakeRegistrar()
    const c = wired()
    registerAll(registrar, c)
    await invoke('ssh_exec', { host: 'web1', argv: ['df', '-h'] }, ctx())
    await invoke('ssh_exec', { host: 'web1', argv: ['df', '-h'] }, ctx())
    const g0 = (c.runPipeline.mock.calls[0]?.[0] as PipelineDeps).grants
    const g1 = (c.runPipeline.mock.calls[1]?.[0] as PipelineDeps).grants
    expect(g0, 'grants 가 주입되지 않았다').toBeDefined()
    expect(g1).toBe(g0)
    expect(g0).toBe(c.deps.grants)
  })

  it('요청마다 다른 ctx 에 매인 approver 가 새로 만들어진다 — 첫 요청 ctx 로 고정되지 않는다', async () => {
    const { registrar, invoke } = fakeRegistrar()
    const c = wired()
    registerAll(registrar, c)

    const seen1: string[] = []
    const ctx1: HandlerCtx = {
      mcpReq: {
        signal: new AbortController().signal,
        elicitInput: () => {
          seen1.push('elicit1')
          return Promise.resolve({ action: 'decline' as const })
        },
      },
    }
    const seen2: string[] = []
    const ctx2: HandlerCtx = {
      mcpReq: {
        signal: new AbortController().signal,
        elicitInput: () => {
          seen2.push('elicit2')
          return Promise.resolve({ action: 'decline' as const })
        },
      },
    }

    await invoke('ssh_exec', { host: 'web1', argv: ['df', '-h'] }, ctx1)
    await invoke('ssh_exec', { host: 'web1', argv: ['df', '-h'] }, ctx2)

    const approver1 = (c.runPipeline.mock.calls[0]?.[0] as PipelineDeps).approver
    const approver2 = (c.runPipeline.mock.calls[1]?.[0] as PipelineDeps).approver
    expect(approver1, '첫 요청에 approver 가 안 붙었다').toBeDefined()
    expect(approver2, '둘째 요청에 approver 가 안 붙었다').toBeDefined()
    expect(approver1).not.toBe(approver2)

    await approver1?.request(approvalReq)
    await approver2?.request(approvalReq)
    expect(seen1, '첫 approver 가 첫 요청의 ctx 를 안 썼다').toEqual(['elicit1'])
    expect(seen2, '둘째 approver 가 둘째 요청의 ctx 를 안 썼다').toEqual(['elicit2'])
  })

  it('GRANT_TTL_MS 가 한 곳에만 있는 양수 상수다 (스펙 G5)', () => {
    expect(typeof GRANT_TTL_MS).toBe('number')
    expect(GRANT_TTL_MS).toBeGreaterThan(0)
  })

  /**
   * **리뷰 지적 (Important).** 위 상수 테스트는 `GRANT_TTL_MS` 가 존재하고 양수라는
   * 것만 본다 — `server.ts:122` 의 `createElicitApprover(c, GRANT_TTL_MS)` 를
   * `createElicitApprover(c, 300_000)` 처럼 **하드코딩된 숫자**로 바꿔도 그 테스트는
   * 초록이다. 스펙 G5 가 "한 곳에만 둔다" 고 말한 값이 실제로 그 한 곳에서 흘러
   * 나오는지 아무도 확인하지 않았다.
   *
   * `session` grant 를 고르면 `Approver.request` 가 `{ kind: 'accept', session: true,
   * ttlMs }` 를 돌려준다 — 그 `ttlMs` 가 **상수 심볼 그 자체**와 같은지 본다. 하드코딩된
   * 숫자로 바꾸면(지금 값과 다른 숫자일 때) 이 assertion 이 죽는다 — 값이 조립기
   * 코드에서 온 것이 아니라 상수에서 왔다는 것을 실측으로 증명한다.
   */
  it('approver 에 실리는 ttlMs 가 GRANT_TTL_MS 그 자체다 — 상수와 실 배선이 갈리지 않는다', async () => {
    const { registrar, invoke } = fakeRegistrar()
    const c = wired()
    registerAll(registrar, c)

    const sessionCtx: HandlerCtx = {
      mcpReq: {
        signal: new AbortController().signal,
        elicitInput: () =>
          Promise.resolve({ action: 'accept' as const, content: { grant: 'session' } }),
      },
    }
    await invoke('ssh_exec', { host: 'web1', argv: ['df', '-h'] }, sessionCtx)
    const approver = (c.runPipeline.mock.calls[0]?.[0] as PipelineDeps).approver
    const answer = await approver?.request(approvalReq)
    expect(answer, 'ttlMs 가 GRANT_TTL_MS 상수와 갈린다').toEqual({
      kind: 'accept',
      session: true,
      ttlMs: GRANT_TTL_MS,
    })
  })
})


/**
 * **라운드67 S3-1·S1-1 — 부팅 그물의 두 구멍.**
 *
 * B-128 축 1(부팅 그물)을 Grok 에 물렸고, 실측으로 살아남은 것이 둘이다.
 *
 * **S3-1** 부팅의 감사 검사는 `verify` **하나**였는데 그것은 읽기다. 감사 파일이 읽히고
 * 쓰이지 않는 상태에서 서버가 떴다 — 실측(Windows 11 · Node v22.18.0):
 *
 *     fs.chmodSync(chain, 0o444)
 *     verify → {ok:true} · append → AUDIT_WRITE_FAILED(EPERM) · main → exits=[] connected=true
 *
 * 실행은 여전히 거부되니 fail-open 은 아니지만, **불변조건 9 가 금지하는 부분 로드**다.
 *
 * **S1-1** catch 안에서 `io.stderr` 가 던지면 `io.exit(1)` 이 **안 불린다**. 실측으로
 * `connect` 가 전송을 켠 뒤 던진 경우 `serving=true exits=[]` 를 재현했다.
 * 실물 `process.stderr.write` 가 던지는 것은 재현하지 못했다(닫힌 fd 2 에도 안 던졌다) —
 * **유발원 미증명**이다. 그래도 닫는 이유는 불변조건 9 가 "알린다" 가 아니라 "죽는다"
 * 이기 때문이다. 보고가 종료의 전제조건이면 안 된다.
 */
describe("부팅 그물 — 알리기 전에 죽는다 (라운드67)", () => {
  const auditStub = (over: Record<string, unknown> = {}) => ({
    audit: { verify: () => ({ ok: true }), probeWritable: () => ({ ok: true }), ...over },
  })

  it("감사를 쓸 수 없으면 부팅이 죽는다 — verify 만으로는 못 본다 (S3-1)", async () => {
    const i = io()
    let connected = false
    await main(i, {
      registrar: fakeRegistrar().registrar,
      installGuard: () => () => undefined,
      buildDeps: () => ({
        deps: auditStub({
          probeWritable: () => ({ ok: false, reason: "EPERM: operation not permitted" }),
        }) as unknown as PipelineDeps,
        trust: () => "ok" as const,
        tunnelConnector: FAKE_CONNECTOR,
        transfer: FAKE_TRANSFER,
      }),
      connect: () => {
        connected = true
        return Promise.resolve()
      },
    })
    expect(i.exits, "쓸 수 없는 감사인데 종료하지 않았다").toEqual([1])
    expect(connected, "감사가 죽었는데 전송을 켰다").toBe(false)
    expect(i.errs.join("")).toContain("AUDIT_WRITE_FAILED")
    expect(i.errs.join(""), "운영자에게 이유를 안 보여준다").toContain("EPERM")
  })

  /** 오탐 가드 — 탐침을 넣고 정상 감사까지 막으면 아무도 못 뜬다. */
  it("쓸 수 있으면 뜬다", async () => {
    const i = io()
    let connected = false
    await main(i, {
      registrar: fakeRegistrar().registrar,
      installGuard: () => () => undefined,
      buildDeps: () => ({
        deps: auditStub() as unknown as PipelineDeps,
        trust: () => "ok" as const,
        tunnelConnector: FAKE_CONNECTOR,
        transfer: FAKE_TRANSFER,
      }),
      connect: () => {
        connected = true
        return Promise.resolve()
      },
    })
    expect(i.exits).toEqual([])
    expect(connected).toBe(true)
  })

  /**
   * **탐침을 실제로 부르는지**를 순서로 잰다. `verify` 만 보고 통과시키는 mutant 는
   * 위 테스트가 잡지만, 탐침을 `verify` **앞**에 두면 깨진 체인에 대해 파일을 만든다.
   */
  it("체인 검증이 쓰기 탐침보다 먼저다 — 깨진 체인에 파일을 만들지 않는다", async () => {
    const order: string[] = []
    const i = io()
    await main(i, {
      registrar: fakeRegistrar().registrar,
      installGuard: () => () => undefined,
      buildDeps: () => ({
        deps: {
          audit: {
            verify: () => {
              order.push("verify")
              return { ok: false, reason: "체인 파손" }
            },
            probeWritable: () => {
              order.push("probeWritable")
              return { ok: true }
            },
          },
        } as unknown as PipelineDeps,
        trust: () => "ok" as const,
        tunnelConnector: FAKE_CONNECTOR,
        transfer: FAKE_TRANSFER,
      }),
      connect: () => Promise.resolve(),
    })
    expect(order, "깨진 체인인데 쓰기 탐침이 파일을 건드렸다").toEqual(["verify"])
    expect(i.exits).toEqual([1])
  })

  it("catch 안에서 stderr 가 던져도 종료는 부른다 (S1-1)", async () => {
    const exits: number[] = []
    const i: BootIo = {
      env: {},
      homedir: () => "/home/op",
      readFile: () => {
        throw new Error("설정 없음")
      },
      stderr: () => {
        throw new Error("stderr-boom")
      },
      exit: ((code: number) => {
        exits.push(code)
      }) as unknown as BootIo["exit"],
    }
    // 종료가 진짜 `never` 면 여기서 끝난다. 가짜라 흐름이 이어지고 원래 예외가 샌다 —
    // 우리가 재는 것은 **종료가 불렸는가** 하나다.
    await main(i, {
      registrar: fakeRegistrar().registrar,
      installGuard: () => () => undefined,
      connect: () => Promise.resolve(),
    }).catch(() => undefined)
    expect(exits, "보고가 실패하자 종료를 건너뛰었다").toEqual([1])
  })

  /**
   * **실배선 조립기가 진짜 탐침을 갖는가** (라운드40 R40-03b 와 같은 논거).
   * 위 테스트들은 전부 `buildDeps` 를 주입한다 — 그러면 `defaultBuildDeps` 가 만드는
   * 실물 싱크에 탐침이 없어도 전부 초록이다.
   */
  it("defaultBuildDeps 가 만든 싱크가 쓰기 탐침을 실제로 갖는다", async () => {
    const home = mkdtempSync(path.join(tmpdir(), "sentinel-boot-probe-"))
    try {
      const i = io({ homedir: () => home })
      const built: PipelineDeps[] = []
      await main(i, {
        registrar: fakeRegistrar().registrar,
        connect: () => Promise.resolve(),
        buildDeps: (cfg, bio) => {
          const r = defaultBuildDeps(cfg, bio)
          built.push(r.deps)
          return r
        },
      })
      expect(i.exits, "정상 디렉터리인데 부팅이 죽었다").toEqual([])
      expect(built[0]?.audit.probeWritable("local")).toEqual({ ok: true })
    } finally {
      rmSync(home, { recursive: true, force: true })
    }
  })
})

/**
 * **라운드67 S2-1·S2-2 — 진입점 분기가 그물 밖이었다.**
 *
 * `cli.ts` 는 세 갈래(`trust` · 알 수 없는 인자 · 서버)인데 **아무 테스트도 없었다.**
 * 실측으로 둘이 나왔다:
 *
 * **S2-1** `runTrust` 는 `bootConfig` 를 부르는데 `try` 밖이었다. 실측
 * (`node dist/cli.js trust list`, 설정 없음): 원시 스택트레이스 + 내부 경로.
 * 종료 코드는 1 이라 **fail-closed 이긴 했다** — Grok 의 "종료하지 않는다" 는 과장이고,
 * 진짜 문제는 불변조건 2 의 **유일한 복구 경로**가 그물 밖이라 아무도 안 셌다는 것이다.
 *
 * **S2-2** `io.exit(2)` 뒤에 `await main(...)` 이 `else` 없이 이어졌다. **실물에서는
 * 도달 불가**다 — 실측 2회(`cli.js bogus` → EXIT=2, `cli.js trust list` → EXIT=0,
 * 둘 다 서버가 뜨지 않았다) 로 반박됐다. `process.exit` 이 돌아오지 않기 때문이다.
 * 그래도 닫는 이유: 그 성질을 **타입 주석 하나**(`exit: … => never`)가 떠받치고 있었고,
 * 이 저장소는 "주석이 주장하고 아무도 집행하지 않는" 형태로 세 번 무너졌다.
 */
describe("진입점 분기 — 갈래는 정확히 하나만 돈다 (라운드67)", () => {
  const acts = (over: Partial<Parameters<typeof runCli>[2]> = {}) => {
    const log: string[] = []
    return {
      log,
      actions: {
        runTrust: () => {
          log.push("trust")
          return Promise.resolve(0)
        },
        runAudit: () => {
          log.push("audit")
          return Promise.resolve(3)
        },
        serve: () => {
          log.push("serve")
          return Promise.resolve()
        },
        ...over,
      },
    }
  }

  it("인자가 없으면 서버가 뜬다", async () => {
    const i = io()
    const a = acts()
    await runCli([], i, a.actions)
    expect(a.log).toEqual(["serve"])
    expect(i.exits).toEqual([])
  })

  it("trust 는 trust 만 돈다 — 끝나고 서버가 뜨지 않는다 (S2-2)", async () => {
    const i = io()
    const a = acts()
    await runCli(["trust", "list"], i, a.actions)
    expect(a.log, "trust 뒤에 서버까지 떴다").toEqual(["trust"])
    expect(i.exits).toEqual([0])
  })

  it("audit 은 audit 만 돌고 그 종료 코드로 끝난다 — 던지면 같은 그물이되 1(깨졌다)이 아니라 3 이다 (B-175)", async () => {
    const i = io()
    const a = acts()
    await runCli(["audit", "verify"], i, a.actions)
    expect(a.log).toEqual(["audit"])
    expect(i.exits).toEqual([3])
    const j = io()
    await runCli(["audit", "verify"], j, acts({ runAudit: () => Promise.reject(new Error("x")) }).actions).catch(() => undefined)
    expect(j.exits).toEqual([3])
  })

  it("사용법이 쓸 수 있는 서브커맨드를 전부 말한다", () => {
    for (const c of ["trust add", "trust list", "audit verify"]) expect(CLI_USAGE).toContain(c)
  })

  it("알 수 없는 인자는 사용법 + exit 2 다 — 서버가 뜨지 않는다 (S2-2)", async () => {
    const i = io()
    const a = acts()
    await runCli(["bogus"], i, a.actions)
    expect(a.log, "알 수 없는 인자인데 서버가 떴다").toEqual([])
    expect(i.exits).toEqual([2])
    expect(i.errs.join("")).toContain("bogus")
  })

  it("알 수 없는 인자의 제어문자가 그대로 나가지 않는다 (F251)", async () => {
    const i = io()
    await runCli([`x${String.fromCharCode(27)}[2J`], i, acts().actions)
    expect(i.errs.join("")).not.toContain(String.fromCharCode(27))
  })

  it("trust 의 종료 코드가 그대로 나간다", async () => {
    const i = io()
    await runCli(["trust", "add", "web1"], i, acts({ runTrust: () => Promise.resolve(3) }).actions)
    expect(i.exits).toEqual([3])
  })

  /** **이것이 S2-1 이다** — 그물 밖이라 원시 스택이 나왔다. */
  it("trust 가 부팅에서 던지면 같은 그물로 죽는다 (S2-1)", async () => {
    const i = io()
    const a = acts({
      runTrust: () =>
        Promise.reject(new SentinelError("CONFIG_INVALID", "설정 검증 실패", { issues: ["hosts.0.user: 비었다"] })),
    })
    await runCli(["trust", "list"], i, a.actions).catch(() => undefined)
    expect(i.exits, "trust 실패가 종료를 안 불렀다").toEqual([1])
    const out = i.errs.join("")
    expect(out, "부팅 실패 문안을 안 쓴다").toContain("[CONFIG_INVALID] 부팅 실패")
    expect(out, "issues 를 안 보여준다").toContain("hosts.0.user")
    expect(out, "내부 경로가 샌다").not.toContain("node:internal")
  })

  /**
   * **실물 진입점이 이 함수를 실제로 쓰는가.** 안 쓰면 위 다섯이 전부 초록인 채로
   * `cli.ts` 만 옛 모양으로 남는다 — 라운드40 R40-03b 와 같은 형태다.
   */
  it("cli.ts 가 runCli 를 통해 분기한다 — 자기 분기를 따로 갖지 않는다", () => {
    const here = path.dirname(fileURLToPath(import.meta.url))
    const src = readFileSync(path.join(here, "../src/cli.ts"), "utf8")
    expect(src, "진입점이 runCli 를 안 쓴다").toContain("runCli(")
    expect(src, "진입점에 자기 분기가 남아 있다").not.toContain("if (args[0]")
  })
})

/* eslint-enable no-console */

/**
 * **모델은 아는데 운영자는 모른다 (B-137 · 라운드73).**
 *
 * 실측(2026-09-13) — 감사가 죽은 상태에서 `ssh_exec` 을 부르면:
 *
 *     모델(도구 응답) : [AUDIT_WRITE_FAILED] 감사 레코드를 쓸 수 없다: EPERM …
 *     운영자(stderr)  : (아무것도 없다)
 *
 * 라운드73 이 **그 형태가 감사만이 아니라는 것**을 보였다. 같은 침묵이
 * `HOST_KEY_MISMATCH` 에도 걸린다 — **불변조건 2 의 하드 실패**, 즉 중간자일 수 있는
 * 사건인데 `io.stderr` 도 `process.stderr` 도 완전히 비어 있었다(실측).
 *
 * 실행은 거부되므로 **fail-open 이 아니다.** 깨지는 것은 **조치 가능성**이다 —
 * 고칠 수 있는 사람에게 아무것도 닿지 않는다.
 *
 * ⚠ **전부를 찍지 않는다.** `exitCode !== 0` 같은 정상 실패까지 찍으면 로그가 죽고,
 * 죽은 로그는 곧 꺼진다(CI 게이트에서 배운 것과 같은 이치). **보안 통제가 무너졌거나
 * 시스템이 제 일을 못 하는 경우**만 올린다.
 */
describe('운영자 통보 — 모델만 아는 실패를 없앤다 (B-137)', () => {
  const RAW = {
    tenantId: 'local',
    hosts: [
      { id: 'web1', hostname: '10.0.0.11', user: 'deploy', auth: { kind: 'agent' } },
      { id: 'db1', hostname: '10.0.0.12', user: 'deploy', auth: { kind: 'agent' } },
    ],
    policy: { autoAllow: [{ argv0: 'uptime', args: [] }] },
  }

  /** `main` 을 구동해 **실제 등록된 핸들러**를 잡고, 어댑터만 흔든다. */
  const driveWith = async (err: Error) => {
    const { registrar, invoke } = fakeRegistrar()
    const i = io({ readFile: () => JSON.stringify(RAW) })
    await main(i, {
      registrar,
      installGuard: () => () => undefined,
      scheduleSweep: () => () => undefined,
      buildDeps: (cfg, bio) => {
        const r = defaultBuildDeps(cfg, bio)
        return { ...r, deps: { ...r.deps, adapter: { exec: () => Promise.reject(err) } } }
      },
      connect: () => Promise.resolve(),
    })
    i.errs.length = 0
    const res = (await invoke(
      'ssh_exec',
      { host: 'web1', argv: ['uptime'] },
      ctx(),
    )) as { _meta: Record<string, string> }
    return { code: res._meta[ERROR_CODE_META], errs: i.errs.join("") }
  }

  it('호스트키 불일치는 운영자에게 간다 — 불변조건 2 의 하드 실패다', async () => {
    const r = await driveWith(
      new SentinelError('HOST_KEY_MISMATCH', '등록된 호스트 키와 다르다. 자동으로 갱신하지 않는다.', {
        known: 'SHA256:KNOWN_bbbb',
        offered: 'SHA256:OFFERED_aaaa',
      }),
    )
    expect(r.code).toBe('HOST_KEY_MISMATCH')
    expect(r.errs, '운영자에게 아무것도 안 갔다').toContain('HOST_KEY_MISMATCH')
    expect(r.errs, '어느 호스트인지 안 적었다').toContain('web1')
  })

  it('감사를 쓸 수 없으면 운영자에게 간다 (B-137)', async () => {
    const r = await driveWith(new SentinelError('AUDIT_WRITE_FAILED', '감사 레코드를 쓸 수 없다'))
    expect(r.errs).toContain('AUDIT_WRITE_FAILED')
  })

  it('호스트키 미등록도 간다 — 운영자가 trust add 를 해야 한다', async () => {
    const r = await driveWith(new SentinelError('HOST_KEY_UNKNOWN', '호스트 키가 등록되어 있지 않다'))
    expect(r.errs).toContain('HOST_KEY_UNKNOWN')
  })

  /**
   * **오탐 가드 — 평범한 실패는 안 찍는다.** 여기가 넓어지면 로그가 죽고,
   * 죽은 로그는 꺼진다. 정책 거부는 제품이 **제 일을 한** 것이다.
   */
  it('정책 거부는 운영자 로그에 안 나간다 — 그것은 정상 동작이다', async () => {
    const r = await driveWith(new SentinelError('POLICY_DENIED', 'denylist 에 걸렸다'))
    expect(r.code).toBe('POLICY_DENIED')
    expect(r.errs, '정상 동작까지 찍는다').toBe('')
  })

  /**
   * **같은 사유를 반복해 찍지 않는다.** 모델은 같은 요청을 수십 번 보낼 수 있고,
   * 매번 찍으면 운영자 로그가 그것으로 덮인다 — 그때 **진짜 신호가 묻힌다.**
   */
  it('같은 (코드·호스트) 는 한 번만 찍는다', async () => {
    const { registrar, invoke } = fakeRegistrar()
    const i = io({ readFile: () => JSON.stringify(RAW) })
    await main(i, {
      registrar,
      installGuard: () => () => undefined,
      scheduleSweep: () => () => undefined,
      buildDeps: (cfg, bio) => {
        const r = defaultBuildDeps(cfg, bio)
        return {
          ...r,
          deps: {
            ...r.deps,
            adapter: { exec: () => Promise.reject(new SentinelError('HOST_KEY_MISMATCH', '다르다')) },
          },
        }
      },
      connect: () => Promise.resolve(),
    })
    i.errs.length = 0
    await invoke('ssh_exec', { host: 'web1', argv: ['uptime'] }, ctx())
    await invoke('ssh_exec', { host: 'web1', argv: ['uptime'] }, ctx())
    await invoke('ssh_exec', { host: 'web1', argv: ['uptime'] }, ctx())
    const hits = i.errs.filter((s) => s.includes('HOST_KEY_MISMATCH'))
    expect(hits, '같은 사유를 매번 찍는다 — 로그가 죽는다').toHaveLength(1)
  })

  /**
   * **호스트가 다르면 다른 사건이다.** 억제 키에서 호스트를 빼면 한 호스트의 불일치가
   * **다른 호스트의 불일치를 가린다** — 그쪽이 진짜 중간자일 수 있다.
   *
   * 실측으로 필요를 확인했다: 키를 코드만으로 바꾼 mutant 가 **살아남았다**(호스트
   * 하나만 쓰는 테스트로는 구별되지 않는다).
   */
  it('호스트가 다르면 둘 다 찍는다 — 한쪽이 다른 쪽을 가리지 않는다', async () => {
    const { registrar, invoke } = fakeRegistrar()
    const i = io({ readFile: () => JSON.stringify(RAW) })
    await main(i, {
      registrar,
      installGuard: () => () => undefined,
      scheduleSweep: () => () => undefined,
      buildDeps: (cfg, bio) => {
        const r = defaultBuildDeps(cfg, bio)
        return {
          ...r,
          deps: {
            ...r.deps,
            adapter: { exec: () => Promise.reject(new SentinelError('HOST_KEY_MISMATCH', '다르다')) },
          },
        }
      },
      connect: () => Promise.resolve(),
    })
    i.errs.length = 0
    await invoke('ssh_exec', { host: 'web1', argv: ['uptime'] }, ctx())
    await invoke('ssh_exec', { host: 'db1', argv: ['uptime'] }, ctx())
    const all = i.errs.join("")
    expect(all, 'web1 의 불일치가 안 찍혔다').toContain('web1')
    expect(all, 'db1 의 불일치가 web1 에 가려졌다').toContain('db1')
  })
})

/**
 * **연결 실패도 운영자에게 간다 (B-139 · 라운드74).**
 *
 * 라운드73 이 D1-2 로 지목했고 저자가 리뷰 표에 **"채택"** 이라고 적었는데,
 * `OPERATOR_VISIBLE_CODES` 에는 **넣지 않았다.** 라운드74 가 실측으로 잡았다 —
 * 표에 적는 것과 코드에 넣는 것은 다른 일이다. 이 테스트가 그 자리를 센다.
 */
describe('연결 실패도 운영자에게 간다 (B-139)', () => {
  const RAW2 = {
    tenantId: 'local',
    hosts: [{ id: 'web1', hostname: '10.0.0.11', user: 'deploy', auth: { kind: 'agent' } }],
    policy: { autoAllow: [{ argv0: 'uptime', args: [] }] },
  }

  it('SSH_CONNECT_FAILED 가 stderr 에 가고 원문(why)이 같이 실린다', async () => {
    const { registrar, invoke } = fakeRegistrar()
    const i = io({ readFile: () => JSON.stringify(RAW2) })
    await main(i, {
      registrar,
      installGuard: () => () => undefined,
      scheduleSweep: () => () => undefined,
      buildDeps: (cfg, bio) => {
        const r = defaultBuildDeps(cfg, bio)
        return {
          ...r,
          deps: {
            ...r.deps,
            adapter: {
              exec: () =>
                Promise.reject(
                  new SentinelError('SSH_CONNECT_FAILED', 'SSH 연결이 실패했다 (EAI_AGAIN)', {
                    why: 'getaddrinfo EAI_AGAIN leak-canary.invalid',
                  }),
                ),
            },
          },
        }
      },
      connect: () => Promise.resolve(),
    })
    i.errs.length = 0
    const res = (await invoke(
      'ssh_exec',
      { host: 'web1', argv: ['uptime'] },
      ctx(),
    )) as { content: { text: string }[] }
    const out = i.errs.join("")
    expect(out, '연결 실패가 운영자에게 안 간다').toContain('SSH_CONNECT_FAILED')
    expect(out, '원문이 운영자에게 안 간다 — 진단이 사라진다').toContain('leak-canary.invalid')
    // **모델에게는 여전히 없다** — 양쪽을 같이 단언해야 한쪽만 고친 것이 안 된다.
    expect(res.content[0]?.text, '원문이 모델에게 샌다').not.toContain('leak-canary.invalid')
  })
})

/**
 * **결말 경보의 억제 키 (B-140 · 라운드76 E3).**
 *
 * ⚠ **"[B-137] 과 억제를 맞춘다" 를 *같은 키를 쓴다* 로 읽으면 안 된다.** Grok 이 그것을
 * 가장 유력한 실패 모드로 지목했고, 변이 Z4(키를 잘라 쓰기)가 **살아남아** 이 게이트가
 * 없다는 것을 드러냈다.
 *
 * 감사 저장소는 **테넌트 단위**다. 호스트로 나누면 같은 디스크 가득이 호스트 수만큼
 * 찍히고, 더 나쁘게는 **앞선 `begin` 실패가 나중 `end` 실패를 가린다** — 앞은
 * "아무것도 안 돌았다" 이고 뒤는 **"돌았는데 증적이 열려 있다"** 라 합치면 안 된다.
 *
 * 그래서 키는 **문안 전체**다: 사유가 다르면 조치가 갈리므로 둘 다 찍히고, 같으면 한 번.
 */
describe('결말 경보의 억제 — 사유가 다르면 둘 다 찍는다 (B-140)', () => {
  const RAW3 = {
    tenantId: 'local',
    hosts: [
      { id: 'web1', hostname: '10.0.0.11', user: 'deploy', auth: { kind: 'agent' } },
      { id: 'db1', hostname: '10.0.0.12', user: 'deploy', auth: { kind: 'agent' } },
    ],
    policy: { autoAllow: [{ argv0: 'uptime', args: [] }] },
  }

  /** `end` 만 실패시킨다 — `begin` 은 통과해야 "이미 실행됐다" 가 성립한다. */
  const driveEndFailures = async (reasons: readonly string[]) => {
    const { registrar, invoke } = fakeRegistrar()
    const i = io({ readFile: () => JSON.stringify(RAW3) })
    let n = 0
    await main(i, {
      registrar,
      installGuard: () => () => undefined,
      scheduleSweep: () => () => undefined,
      buildDeps: (cfg, bio) => {
        const r = defaultBuildDeps(cfg, bio)
        const inner = r.deps.audit
        return {
          ...r,
          deps: {
            ...r.deps,
            audit: {
              ...inner,
              append: (t: string, ev: { type: string }) => {
                if (ev.type !== 'end') return inner.append(t, ev as never)
                const why = reasons[Math.min(n, reasons.length - 1)] ?? '?'
                n += 1
                throw new SentinelError('AUDIT_WRITE_FAILED', why)
              },
            },
            adapter: {
              exec: () =>
                Promise.resolve({
                  stdout: 'ok',
                  stderr: '',
                  exitCode: 0,
                  exitSignal: null,
                  coreDumped: false,
                  truncated: false,
                  timedOut: false,
                  noExitStatus: false,
                  outputCut: false,
                  bytesRawStdout: 2,
                  bytesRawStderr: 0,
                }),
            } as unknown as PipelineDeps['adapter'],
          },
        }
      },
      connect: () => Promise.resolve(),
    })
    i.errs.length = 0
    for (let k = 0; k < reasons.length; k += 1) {
      await invoke('ssh_exec', { host: k % 2 === 0 ? 'web1' : 'db1', argv: ['uptime'] }, ctx())
    }
    return i.errs.filter((s) => s.includes('감사 결말을 남기지 못했다'))
  }

  it('사유가 다르면 둘 다 찍는다 — 조치가 갈린다', async () => {
    const hits = await driveEndFailures(['디스크 가득', '체인이 깨져 있다'])
    expect(hits, '사유 둘이 하나로 뭉개졌다').toHaveLength(2)
    expect(hits.join(''), '첫 사유가 없다').toContain('디스크 가득')
    expect(hits.join(''), '둘째 사유가 가려졌다 — 조치가 정반대인데').toContain('체인이 깨져')
  })

  /** 같은 사유는 한 번 — 모델이 수십 번 불러도 로그가 덮이지 않는다. */
  it('같은 사유는 호스트가 달라도 한 번만 찍는다', async () => {
    const hits = await driveEndFailures(['디스크 가득', '디스크 가득', '디스크 가득'])
    expect(hits, '같은 사유를 매번 찍는다 — 로그가 죽는다').toHaveLength(1)
  })
})

/**
 * **호스트키 판정이 내는 코드는 전부 운영자에게 보여야 한다 (B-130 · 라운드79).**
 *
 * 손목록이 아니라 **유도**다. `hostKeyErrorOf` 에 코드를 하나 더 만들고
 * `OPERATOR_VISIBLE_CODES` 에 넣는 것을 잊으면 그 결말은 **운영자에게 침묵하고**,
 * 나머지 테스트는 전부 초록이다. 라운드74 가 `SSH_CONNECT_FAILED` 에서 정확히 그
 * 사고를 실측으로 잡았고(표에는 "채택", 집합에는 없음), 라운드79 가 **이 변경이
 * 같은 모양으로 재발한다**고 지목했다(A6 mutant).
 *
 * ⚠ 손으로 센 목록을 여기 적지 마라 — 그러면 다음 코드에서 같은 것이 재발한다.
 */
describe('호스트키 결말 코드가 운영자에게 침묵하지 않는다 (B-130)', () => {
  const VERIFIER_SRC = path.join(
    fileURLToPath(new URL('.', import.meta.url)),
    '..',
    '..',
    'core',
    'src',
    'ssh',
    'host-verifier.ts',
  )

  /** 매핑 함수 **본문에서만** 센다 — 파일 위쪽의 다른 throw 를 섞지 않는다. */
  const codesThrownByMapping = (): string[] => {
    const src = readFileSync(VERIFIER_SRC, 'utf8')
    const body = src.slice(src.indexOf('export function hostKeyErrorOf'))
    return [
      ...body.matchAll(/new SentinelError\(\s*'([A-Z_]+)'/g),
    ].map((m) => m[1] as string)
  }

  it('유도가 공허하지 않다 — 0건이면 이 게이트는 아무것도 세지 않는다', () => {
    expect(codesThrownByMapping().length).toBeGreaterThan(3)
    expect(codesThrownByMapping()).toContain('HOST_KEY_MISMATCH')
  })

  it('그 코드가 전부 OPERATOR_VISIBLE_CODES 에 있다', () => {
    const missing = codesThrownByMapping()
      .filter((c) => !OPERATOR_VISIBLE_CODES.has(c))
      .sort()
    expect(missing, `운영자에게 침묵하는 호스트키 결말: ${missing.join(' · ')}`).toEqual([])
  })
})
