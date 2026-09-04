import { describe, expect, it, vi } from 'vitest'
import { McpServer } from '@modelcontextprotocol/server'
import { SentinelError, parseConfig, type PipelineDeps, type PipelineResult } from '@sentinel-ssh/core'
import { ALL_TOOLS } from '../src/register.js'
import {
  bootConfig,
  installStdoutGuard,
  main,
  registerAll,
  type BootIo,
  type HandlerCtx,
  type RegisterContext,
  type ToolRegistrar,
} from '../src/server.js'

/**
 * **부팅 배선 — 불변조건 9 와 10 이 처음 집행되는 자리.**
 *
 * 라운드39 R39-05 실측: 계획은 `process.exit(1)` 을 **1단계 산문에만** 걸어 뒀다.
 * 2~6단계(경고 출력 · 팩토리 조립 · principal · 등록 · `serveStdio`)에는 종료 배선이
 * 없다. 신뢰 저장소 권한 검사 · 감사 파일 열기 · 어댑터 조립은 전부 던질 수 있는 I/O 라,
 * 거기서 던지면 **fail-closed 가 아니라 그냥 스택트레이스**다. stdout 가드도 없었다.
 *
 * 그래서 여기서는 `main()` 이 **하나의 그물**이고 그 그물을 테스트가 흔든다.
 */

const RAW_CFG = {
  tenantId: 'local',
  hosts: [
    { id: 'web1', hostname: '10.0.0.11', user: 'deploy', auth: { kind: 'agent' } },
    { id: 'db1', hostname: '10.0.0.12', user: 'deploy', auth: { kind: 'key', identityFile: '/home/deploy/.ssh/id_ed25519' } },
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
    taintId: 't1',
    timedOut: false,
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

const ctx = (signal = new AbortController().signal): HandlerCtx => ({ mcpReq: { signal } })

const io = (over: Partial<BootIo> = {}): BootIo & { errs: string[]; exits: number[] } => {
  const errs: string[] = []
  const exits: number[] = []
  return {
    env: {},
    homedir: () => '/home/op',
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

describe('등록 루프 — 게이트를 우회할 자리가 없다', () => {
  const ctxOf = (over: Record<string, unknown> = {}) => ({
    config: parseConfig(RAW_CFG),
    principal: { tenantId: 'local', id: 'local', source: 'stdio-local' as const },
    runPipeline: vi.fn<RegisterContext['runPipeline']>(() => Promise.resolve(RESULT)),
    // 핸들러는 이것을 **보지 못한다** — 그대로 파이프라인에 넘길 뿐이다(DI 경계).
    deps: { marker: 'injected' } as unknown as PipelineDeps,
    listHosts: () => [{ id: 'web1', hostname: 'h', port: 22, user: 'u', authKind: 'agent', trust: 'ok' as const }],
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
    expect(r.structuredContent).toEqual(RESULT.structured)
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
      structuredContent: { code: string }
      isError: boolean
    }
    expect(r.isError).toBe(true)
    expect(r.structuredContent.code).toBe('HOST_KEY_MISMATCH')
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
    expect(bootConfig(i).tenantId).toBe('local')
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

  it('설정 오류 메시지가 stderr 로 간다 — stdout 은 전송의 것이다', async () => {
    const i = io({ readFile: () => '{ not json' })
    await main(i, { connect: () => Promise.resolve() })
    expect(i.errs.length).toBeGreaterThan(0)
  })

  it('risky argv0 경고가 stderr 로 나간다', async () => {
    const i = io({
      readFile: () =>
        JSON.stringify({ ...RAW_CFG, policy: { autoAllow: [{ argv0: 'sudo', args: [] }] } }),
    })
    await main(i, { connect: () => Promise.resolve() })
    expect(i.exits).toEqual([])
    expect(i.errs.join('\n')).toMatch(/sudo/)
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
/* eslint-enable no-console */
