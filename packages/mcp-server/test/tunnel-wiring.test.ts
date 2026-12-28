import {
  SentinelError,
  createFileTrustStore,
  createGrantStore,
  createMemoryAuditSink,
  createSlots,
  createTaintSession,
  createTunnelRegistry,
  parseConfig,
  tunnelEpochOf,
  type GrantScope,
  type PipelineDeps,
  type SentinelConfig,
  type TunnelConnector,
  type TunnelServer,
  type TunnelStream,
} from '@sentinel-ssh/core'
import { SdkError, SdkErrorCode } from '@modelcontextprotocol/server'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { Duplex, PassThrough } from 'node:stream'
import { Client, type ConnectConfig } from 'ssh2'
import { describe, expect, it, vi } from 'vitest'
import {
  GRANT_TTL_MS,
  TUNNEL_CONNECT_TIMEOUT_MS,
  defaultBuildDeps,
  main,
  registerAll,
  type HandlerCtx,
  type RegisterContext,
} from '../src/server.js'
import { stateDirOf } from '../src/state-permissions.js'

/**
 * **1-T Task 7b — 능력이 열리는 지점 (라운드55 · 라운드56).**
 *
 * 부품은 전부 있었다(`resolveAllowedResource` · `createTunnelApprover` · `openTunnel` ·
 * `createTunnelRegistry` · `createSsh2TunnelConnector`). 이 파일이 잠그는 것은 **이음매**다 —
 * 라운드55·56이 거기서 CRITICAL 을 넷 찾았고, 그 넷은 **부품을 아무리 시험해도 안 보인다.**
 *
 * 순서(exec `pipeline.ts` 선례):
 *
 *     resolve(동결)  → 미등재면 TUNNEL_NOT_ALLOWED (천장, 묻지 않는다)
 *     → grants.find  → 없으면 승인
 *     → connect(호스트키 검증)
 *     → session 이면 mint   (session:false 면 **민트하지 않는다** — B-121 · 연결 뒤다 — B-168)
 *     → openTunnel → registry.add → 반환
 */

const RAW_CFG = {
  tenantId: 'local',
  hosts: [{ id: 'db1', hostname: '10.0.0.11', user: 'deploy', auth: { kind: 'agent' } }],
  policy: { autoAllow: [{ argv0: 'uptime', args: [] }] },
  tunnels: { allowOpen: [{ hostId: 'db1', remoteHost: 'FROZEN-DST', remotePort: 5432 }] },
}

/** 툴 인자는 **설정과 갈라 둔다** — 같은 리터럴이면 요청을 그대로 써도 초록이다(라운드54 A5). */
const OPEN_ARGS = { host: 'db1', remoteHost: 'FROZEN-DST', remotePort: 5432 }

type Registered = Map<string, (args: unknown, c: HandlerCtx) => Promise<unknown>>

const fakeRegistrar = (): {
  registrar: { registerTool: (n: string, c: object, cb: unknown) => unknown }
  invoke: (name: string, args: unknown, c: HandlerCtx) => Promise<unknown>
} => {
  const tools: Registered = new Map()
  return {
    registrar: {
      registerTool: (name, _cfg, cb) => {
        tools.set(name, cb as (args: unknown, c: HandlerCtx) => Promise<unknown>)
        return undefined
      },
    },
    invoke: (name, args, c) => {
      const cb = tools.get(name)
      if (cb === undefined) throw new Error(`${name} 이 등록되지 않았다`)
      return cb(args, c)
    },
  }
}

/** elicitation 을 테스트가 답한다. `answer` 가 `undefined` 면 승인자가 던진다. */
const handlerCtx = (
  answer?: 'once' | 'session' | 'decline' | Error,
): HandlerCtx & { asked: number; readonly screens: readonly string[] } => {
  const state = { asked: 0 }
  const screens: string[] = []
  return {
    asked: 0,
    screens,
    get [Symbol.toStringTag]() {
      return 'HandlerCtx'
    },
    mcpReq: {
      signal: new AbortController().signal,
      elicitInput: (p: { message: string }) => {
        state.asked += 1
        screens.push(p.message)
        if (answer === undefined || answer instanceof Error) return Promise.reject(answer ?? new Error('전송이 끊겼다'))
        if (answer === 'decline') return Promise.resolve({ action: 'decline' as const })
        return Promise.resolve({ action: 'accept' as const, content: { grant: answer } })
      },
    },
    get askedCount() {
      return state.asked
    },
  } as unknown as HandlerCtx & { asked: number; readonly screens: readonly string[] }
}

/** 페이크 리스너. 실 소켓은 `tunnel-open.test.ts` 가 잰다 — 여기 관심사는 이음매다. */
const fakeServer = (log: string[]): TunnelServer & { fire: (s?: TunnelStream) => void } => {
  let onConn: ((s: TunnelStream) => void) | undefined
  return {
    listen: (p, h, cb) => {
      log.push(`listen ${h}:${String(p)}`)
      cb()
    },
    address: () => ({ port: 51234 }),
    onConnection: (cb) => {
      onConn = cb
    },
    close: () => log.push('close'),
    fire: (s) => onConn?.(s ?? new PassThrough()),
  }
}

type Setup = {
  ctx: RegisterContext
  invoke: (name: string, args: unknown, c: HandlerCtx) => Promise<unknown>
  audit: ReturnType<typeof createMemoryAuditSink>
  grants: ReturnType<typeof createGrantStore>
  taint: ReturnType<typeof createTaintSession>
  log: string[]
  warns: string[]
  /** 승인을 묻지 못한 까닭이 가는 통로. 터널의 `warns` 와 다른 문이다. */
  unasked: string[]
  ended: () => number
  sshDies: () => void
  /** 커넥터가 받은 인자. */
  dialed: Parameters<TunnelConnector['connect']>[]
  /** 로컬에서 누가 붙는다. */
  dial: (socket?: TunnelStream) => TunnelStream
  at: (t: number) => void
  config: SentinelConfig
  registry: ReturnType<typeof createTunnelRegistry>
}

const setup = (
  over: {
    connect?: () => Promise<never>
    /** 연결이 이만큼 걸린다 — 그동안 승인 창의 시계가 간다. */
    connectTakesMs?: number
    /** 연결하는 동안 부른다. */
    whileConnecting?: () => Promise<void>
    addThrows?: boolean
    rekeyRefused?: boolean
    /** 이 타입의 append 에서 던진다 — `openTunnel` 실패 경로를 연다. */
    auditThrowsOn?: 'security' | 'tunnel.open' | 'tunnel.bound' | 'tunnel.close'
    /**
     * grant 저장소의 시계를 런타임 시계와 **어긋나게** 둔다. 부팅에서는 둘 다
     * `Date.now()` 라 같은 값이고, 그래서 "창의 끝을 grant 에서 가져오는가" 와
     * "여기서 다시 재는가" 가 **구별되지 않는다**(mutation 으로 확인: 후자로 바꿔도
     * 초록이었다). 어긋나게 둬야 그 계약이 시험된다.
     */
    grantClockSkewMs?: number
    principalId?: string
    raw?: object
    /** 동시에 열 수 있는 터널의 수. */
    maxTunnels?: number
    /** SSH 연결을 닫는 호출이 던진다. */
    endThrows?: boolean
    /** 운영자에게 말하는 통로가 던진다. */
    warnThrows?: boolean
    /** 원격이 채널 요청에 이것으로 답한다. 없으면 답하지 않는다. */
    channel?: TunnelStream
    /** SSH 연결이 아직 원격에 못 넘긴 바이트. */
    pending?: number
  } = {},
): Setup => {
  const config = parseConfig({ ...RAW_CFG, ...over.raw })
  const log: string[] = []
  const warns: string[] = []
  const unasked: string[] = []
  const deaths: (() => void)[] = []
  const dialed: Parameters<TunnelConnector['connect']>[] = []
  const listener = fakeServer(log)
  let now = 1_000
  let ends = 0
  const inner = createMemoryAuditSink(() => new Date(0))
  const audit: typeof inner =
    over.auditThrowsOn === undefined
      ? inner
      : {
          append: (t, ev) => {
            if (ev.type === over.auditThrowsOn) throw new Error('디스크 가득')
            return inner.append(t, ev)
          },
          read: (t) => inner.read(t),
          verify: (t) => inner.verify(t),
          probeWritable: (t) => inner.probeWritable(t),
        }
  const grants = createGrantStore(() => now + (over.grantClockSkewMs ?? 0))
  const taint = createTaintSession()
  const registry = createTunnelRegistry({
    audit,
    now: () => now,
    graceMs: 500,
    warn: (m) => warns.push(m),
  })
  if (over.addThrows === true) {
    registry.add = () => {
      throw new Error('레지스트리가 터졌다')
    }
  }

  const deps = {
    inventory: {
      resolve: () => ({
        id: 'db1',
        config: config.hosts[0],
        inventoryEpoch: 'i1',
      }),
    },
    policy: { epoch: 'p1' },
    audit,
    grants,
    taint,
  } as unknown as PipelineDeps

  const { registrar, invoke } = fakeRegistrar()
  const ctx: RegisterContext = {
    config,
    principal: { tenantId: 'local', id: over.principalId ?? 'local', source: 'stdio-local' },
    runPipeline: () => Promise.reject(new Error('여기 오면 안 된다')),
    transfer: {} as never,
    runTransfer: () => Promise.reject(new Error('여기 오면 안 된다')),
    listHosts: () => [],
    warn: (m) => void unasked.push(m),
    deps,
    tunnels: {
      registry,
      connector: {
        connect:
          over.connect ??
          (async (...a: Parameters<TunnelConnector['connect']>) => {
            dialed.push(a)
            now += over.connectTakesMs ?? 0
            await over.whileConnecting?.()
            return {
              hostKeyRefusal: () =>
                over.rekeyRefused === true ? new SentinelError('HOST_KEY_MISMATCH', '다르다', { known: 'A', offered: 'B' }) : undefined,
              uplink: { pending: () => over.pending ?? 0 },
              client: {
                forwardOut: (_s, _p, _h, _r, cb) => {
                  if (over.channel !== undefined) cb(undefined, over.channel)
                },
                on: (_e: string, cb: () => void) => void deaths.push(cb),
                off: () => undefined,
              },
              end: () => {
                ends += 1
                if (over.endThrows === true) throw new Error('이미 죽은 소켓')
              },
            }
          }),
      },
      makeServer: () => listener,
      slots: createSlots(over.maxTunnels ?? 100, '다 찼다'),
      now: () => now,
      warn: (m) => {
        if (over.warnThrows === true) throw new Error('stderr 가 닫혔다')
        warns.push(m)
      },
      ttlMs: 300_000,
      connectTimeoutMs: 10_000,
    },
  }
  registerAll(registrar, ctx)
  return {
    dialed,
    dial: (s = new PassThrough()) => {
      listener.fire(s)
      return s
    },
    ctx,
    invoke,
    audit,
    grants,
    taint,
    log,
    warns,
    unasked,
    registry,
    config,
    ended: () => ends,
    sshDies: () => deaths.forEach((f) => f()),
    at: (t: number) => (now = t),
  }
}

const structured = (r: unknown): Record<string, unknown> =>
  (r as { structuredContent?: Record<string, unknown> }).structuredContent ?? {}

const isError = (r: unknown): boolean => (r as { isError?: boolean }).isError === true

const codeOf = (r: unknown): unknown => (r as { _meta?: Record<string, unknown> })._meta?.['sentinel-ssh/code']

const tunnelScope = (cfg: SentinelConfig): GrantScope => ({
  sourceKind: 'tunnel',
  tenantId: 'local',
  principalId: 'local',
  hostId: 'db1',
  remoteHost: 'FROZEN-DST',
  remotePort: 5432,
  policyEpoch: 'p1',
  inventoryEpoch: 'i1',
  tunnelEpoch: tunnelEpochOf(cfg),
})

describe('Task 7b — 터널 배선', () => {
  it('등재된 자원은 승인 뒤 열린다 — 양성이 먼저다', async () => {
    const s = setup()
    const r = await s.invoke('ssh_tunnel_open', OPEN_ARGS, handlerCtx('once'))

    expect(isError(r), JSON.stringify(structured(r))).toBe(false)
    expect(structured(r)['tunnelId']).toMatch(/^[0-9a-f]{24}$/)
    expect(s.registry.list({ tenantId: 'local', principalId: 'local' })).toHaveLength(1)
  })

  /**
   * **R55-A3 — `{...opened}` 한 줄이면 라운드53 CRITICAL 이 그대로 착지한다.**
   * `openTunnel` 은 `{tunnelId, localPort, server}` 를 준다. 그래서 **결과 전체**를
   * 직렬화해 본다 — `{tunnelId}` 만 보면 `content[].text` 에 실린 포트를 못 본다.
   */
  it('반환 어디에도 localPort 가 없다 — MCP 결과 전체를 본다', async () => {
    const s = setup()
    const r = await s.invoke('ssh_tunnel_open', OPEN_ARGS, handlerCtx('once'))

    const whole = JSON.stringify(r)
    expect(whole, '반환에 localPort 가 실렸다').not.toContain('localPort')
    expect(whole, '배정된 포트 번호가 새어 나갔다').not.toContain('51234')
    expect(whole, '리스너 객체가 실렸다').not.toContain('"server"')
  })

  it('미등재 자원은 승인 화면을 띄우지 않고 거부한다 — 천장이다', async () => {
    const s = setup()
    const c = handlerCtx('session')
    const r = await s.invoke(
      'ssh_tunnel_open',
      { ...OPEN_ARGS, remotePort: 6379 },
      c,
    )

    expect(codeOf(r)).toBe('TUNNEL_NOT_ALLOWED')
    // 등재 밖을 두드린 흔적이 남는다(B-168). 무엇을 요청했는지까지 있어야 조사할 수 있다.
    expect(s.audit.read('local')).toMatchObject([
      {
        type: 'security',
        code: 'TUNNEL_NOT_ALLOWED',
        detail: { op: 'tunnel.open', host: 'db1', remoteHost: 'FROZEN-DST', remotePort: '6379' },
      },
    ])
    expect((c as unknown as { askedCount: number }).askedCount, '천장인데 사람에게 물었다').toBe(0)
  })

  it('거부하면 DENY 이고 아무것도 안 열린다', async () => {
    const s = setup()
    const r = await s.invoke('ssh_tunnel_open', OPEN_ARGS, handlerCtx('decline'))

    expect(codeOf(r)).toBe('APPROVAL_DENIED')
    expect(s.log, '거부됐는데 리스너가 열렸다').toEqual([])
    // exec 의 거부와 같은 한 줄이다(B-168). 열린 것이 없으므로 `tunnel.open` 은 없다.
    expect(s.audit.read('local')).toMatchObject([{ type: 'security', code: 'APPROVAL_DENIED' }])
  })

  /** 창이 열려 있으면 거부당한 일을 명령으로 묻지 않고 할 수 있다(2026-12-27 소유자 결정). */
  describe('터널의 거부는 그 호스트의 exec 창을 닫는다 (B-196)', () => {
    const exec = (over: Partial<GrantScope> = {}): GrantScope =>
      ({
        sourceKind: 'exec', tenantId: 'local', principalId: 'local', hostId: 'db1', policyEpoch: 'p1', inventoryEpoch: 'i1',
        ...over,
      }) as GrantScope
    const live = (s: Setup, g: GrantScope): boolean => s.grants.find(g, 1_000) !== undefined

    it('설정 세대와 무관하게 닫고, 감사와 모델에게 말한다', async () => {
      const s = setup()
      s.grants.mint(exec(), 300_000)
      s.grants.mint(exec({ policyEpoch: 'p0' }), 300_000)
      const r = await s.invoke('ssh_tunnel_open', OPEN_ARGS, handlerCtx('decline'))
      expect(codeOf(r)).toBe('APPROVAL_DENIED')
      expect([live(s, exec()), live(s, exec({ policyEpoch: 'p0' }))]).toEqual([false, false])
      expect(s.audit.read('local')).toMatchObject([
        { code: 'APPROVAL_DENIED', detail: { op: 'tunnel.open', windowsClosed: 2 } },
      ])
      expect(JSON.stringify(r)).toContain('세션 창도 닫았다')
    })

    it('다른 호스트의 exec 창과 다른 자원의 터널 창은 그대로다', async () => {
      const s = setup()
      const others = [exec({ hostId: 'web9' }), { ...tunnelScope(s.config), remotePort: 1 } as GrantScope]
      for (const g of others) s.grants.mint(g, 300_000)
      await s.invoke('ssh_tunnel_open', OPEN_ARGS, handlerCtx('decline'))
      expect(others.map((g) => live(s, g))).toEqual([true, true])
    })

    /** 설정은 두 표기를 같은 호스트로 받는다. 창은 `hosts[].id` 로 열린다. */
    it('allowOpen 이 호스트를 다른 유니코드 정규형으로 적었어도 닫는다', async () => {
      const [nfc, nfd] = [`d${String.fromCharCode(0xe9)}b`, `de${String.fromCharCode(0x301)}b`]
      const s = setup({
        raw: { hosts: [{ ...RAW_CFG.hosts[0], id: nfc }], tunnels: { allowOpen: [{ ...RAW_CFG.tunnels.allowOpen[0], hostId: nfd }] } },
      })
      s.grants.mint(exec({ hostId: nfc }), 300_000)
      expect(codeOf(await s.invoke('ssh_tunnel_open', { ...OPEN_ARGS, host: nfc }, handlerCtx('decline')))).toBe('APPROVAL_DENIED')
      expect(live(s, exec({ hostId: nfc }))).toBe(false)
    })

    /** 답이 이 호출이 끝난 뒤에 오는 판에서는 묶어 둔 것만 남는다(B-164). */
    it('묻기 전에 묶은 거부를 나중에 불러도 설정의 id 로 그 호스트의 것만 닫는다', async () => {
      const [nfc, nfd] = [`d${String.fromCharCode(0xe9)}b`, `de${String.fromCharCode(0x301)}b`]
      const s = setup({
        raw: { hosts: [{ ...RAW_CFG.hosts[0], id: nfc }], tunnels: { allowOpen: [{ ...RAW_CFG.tunnels.allowOpen[0], hostId: nfd }] } },
      })
      const windows = [exec({ hostId: nfc }), exec({ hostId: 'web9' })]
      for (const g of windows) s.grants.mint(g, 300_000)
      const bound: (() => SentinelError)[] = []
      const c: HandlerCtx = {
        mcpReq: {
          signal: new AbortController().signal,
          elicitInput: (_p, o) => {
            bound.push(o.refuse)
            return Promise.reject(new Error('만료'))
          },
        },
      }
      expect(codeOf(await s.invoke('ssh_tunnel_open', { ...OPEN_ARGS, host: nfc }, c))).toBe('APPROVAL_UNAVAILABLE')
      expect(windows.map((g) => live(s, g)), '답이 없는 것은 거부가 아니다').toEqual([true, true])
      expect(bound[0]?.()).toMatchObject({ code: 'APPROVAL_DENIED', detail: { windowsClosed: 1 } })
      expect(windows.map((g) => live(s, g))).toEqual([false, true])
    })

    it('닫은 창이 없으면 닫았다고 하지 않는다', async () => {
      const s = setup()
      const r = await s.invoke('ssh_tunnel_open', OPEN_ARGS, handlerCtx('decline'))
      expect(JSON.stringify(r)).not.toContain('창')
      expect(JSON.stringify(s.audit.read('local'))).not.toContain('windowsClosed')
    })

    it.each([
      ['답이 없었다', OPEN_ARGS, undefined],
      ['등재 밖이라 묻지 않았다', { ...OPEN_ARGS, remotePort: 1 }, 'decline'],
      ['승인했다', OPEN_ARGS, 'once'],
    ] as const)('사람이 거부한 것이 아니면 닫지 않는다 — %s', async (_n, args, answer) => {
      const s = setup()
      s.grants.mint(exec(), 300_000)
      await s.invoke('ssh_tunnel_open', args, handlerCtx(answer))
      expect(live(s, exec())).toBe(true)
    })

    it('닫다가 던져도 거부는 거부이고, 못 닫았다는 것이 감사에 남는다', async () => {
      const s = setup()
      const broken = { ...s.grants, decline: () => { throw new Error('저장소 고장') } }
      ;(s.ctx.deps as { grants?: unknown }).grants = broken
      const r = await s.invoke('ssh_tunnel_open', OPEN_ARGS, handlerCtx('decline'))
      expect(codeOf(r)).toBe('APPROVAL_DENIED')
      expect(JSON.stringify(r), '못 닫은 창을 닫았다고 했다').not.toContain('창')
      expect(s.audit.read('local')).toMatchObject([{ code: 'APPROVAL_DENIED', detail: { windowsClosed: 'failed' } }])
    })
  })

  /** 억제는 등록 한 판에 하나다. 승인자는 요청마다 새로 생긴다. */
  it('묻지 못한 까닭이 명령과 같은 통로로 한 번만 나간다 (B-206)', async () => {
    const s = setup()
    for (let i = 0; i < 2; i += 1) expect(codeOf(await s.invoke('ssh_tunnel_open', OPEN_ARGS, handlerCtx(new Error('양식을 못 띄운다'))))).toBe('APPROVAL_UNAVAILABLE')
    expect(s.unasked).toEqual(['승인을 받을 수 없어 터널을 열지 않았다: "양식을 못 띄운다"'])
    await s.invoke('ssh_tunnel_open', OPEN_ARGS, handlerCtx('decline'))
    expect(s.unasked).toHaveLength(1)
  })

  /**
   * **불변조건 3** — 물어볼 수 없어도 DENY 다. ⚠ 그러나 **코드는 거부와 다르다**
   * (Task 8): 아무도 거부하지 않았는데 "거부되었다" 를 읽으면 운영자가 사람을 찾는다.
   */
  it('elicitation 자체가 실패하면 APPROVAL_UNAVAILABLE 이다 — 거부와 다르다', async () => {
    const s = setup()
    const r = await s.invoke('ssh_tunnel_open', OPEN_ARGS, handlerCtx(undefined))

    expect(codeOf(r)).toBe('APPROVAL_UNAVAILABLE')
    expect(s.log).toEqual([])
    expect(s.audit.read('local')).toMatchObject([{ type: 'security', code: 'APPROVAL_UNAVAILABLE' }])
  })

  it('답이 없어 만료되면 사람의 거부로 적지 않고, 감사가 까닭을 싣는다 (B-170)', async () => {
    const s = setup()
    const expired = new SdkError(SdkErrorCode.RequestTimeout, 'Request timed out', { timeout: 1 })
    const r = await s.invoke('ssh_tunnel_open', OPEN_ARGS, handlerCtx(expired))
    expect(codeOf(r)).toBe('APPROVAL_UNAVAILABLE')
    expect(JSON.stringify(r)).toContain('사람은 거부하지 않았다')
    expect(s.audit.read('local')).toMatchObject([
      { type: 'security', code: 'APPROVAL_UNAVAILABLE', detail: { op: 'tunnel.open', approval: 'timeout' } },
    ])
  })

  /** 중간자일 수 있는 사건이다. exec 은 `end` 에 지문을 남기는데 터널에는 `end` 가 없다. */
  it('호스트키 불일치는 지문과 함께 감사에 남는다 (B-168)', async () => {
    const s = setup({
      connect: () =>
        Promise.reject(
          new SentinelError('HOST_KEY_MISMATCH', '다르다', { known: 'SHA256:a', offered: 'SHA256:b', keyBlob: 'x'.repeat(999) }),
        ),
    })
    await s.invoke('ssh_tunnel_open', OPEN_ARGS, handlerCtx('once'))
    const rows = s.audit.read('local')
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ type: 'security', code: 'HOST_KEY_MISMATCH', detail: { known: 'SHA256:a', offered: 'SHA256:b' } })
    expect(JSON.stringify(rows[0]), '화이트리스트 밖이 실렸다').not.toContain('xxx')
  })

  /** 모델은 지문을 받지 않는다. 운영자가 못 들으면 중간자일 수 있는 사건을 아는 사람이 없다(B-137). */
  it('호스트키 불일치는 운영자에게 호스트와 지문까지 간다', async () => {
    const s = setup({
      connect: () => Promise.reject(new SentinelError('HOST_KEY_MISMATCH', '다르다', { known: 'SHA256:a', offered: 'SHA256:b' })),
    })
    await s.invoke('ssh_tunnel_open', OPEN_ARGS, handlerCtx('once'))
    expect(s.unasked).toHaveLength(1)
    expect(s.unasked[0]).toMatch(/HOST_KEY_MISMATCH.*db1.*SHA256:a.*SHA256:b/)
  })

  it.each(['host', 'remoteHost'])('모델이 고른 문자열은 유계로만 감사에 들어간다 — %s', async (field) => {
    const s = setup()
    await s.invoke('ssh_tunnel_open', { ...OPEN_ARGS, [field]: 'h'.repeat(5_000) }, handlerCtx('once'))
    expect(JSON.stringify(s.audit.read('local')[0]).length).toBeLessThan(1_000)
  })

  it('감사가 막혀도 거부는 거부다 — 원래 코드가 나간다', async () => {
    const s = setup({ auditThrowsOn: 'security' })
    expect(codeOf(await s.invoke('ssh_tunnel_open', OPEN_ARGS, handlerCtx('decline')))).toBe('APPROVAL_DENIED')
  })

  /** 오염된 출력을 읽은 직후 모델이 여는 터널이다. 부품은 맞았고 배선이 0 을 고정하고 있었다(B-161). */
  it('승인 화면이 직전에 읽은 신뢰 불가 출력을 말한다', async () => {
    const s = setup()
    const { id } = s.taint.next({ hostId: 'web9', sourceKind: 'exec', argvCanonical: ['cat', '/var/log/x'] })
    const c = handlerCtx('once')
    await s.invoke('ssh_tunnel_open', OPEN_ARGS, c)
    expect(c.screens[0]).toContain(`${id} · "web9": "cat" "/var/log/x"`)
  })

  it('넷을 읽었으면 최신 셋을 보인다', async () => {
    const s = setup()
    for (const c of ['a', 'b', 'c', 'd']) s.taint.next({ hostId: 'web9', sourceKind: 'exec', argvCanonical: [c] })
    const c = handlerCtx('once')
    await s.invoke('ssh_tunnel_open', OPEN_ARGS, c)
    expect(c.screens[0]?.match(/^ {2}t\d/gm)).toEqual(['  t4', '  t3', '  t2'])
  })

  /** 연결이 실패하면 되돌릴 창이다. 그사이 다른 요청이 타면 감사가 모르는 창으로 터널이 열린다(B-168). */
  it('연결하는 동안에는 창이 없다', async () => {
    let during: unknown = '안 불렸다'
    const s: Setup = setup({
      whileConnecting: () => {
        during = s.grants.find(tunnelScope(s.config), 1_000)
        return Promise.resolve()
      },
    })
    await s.invoke('ssh_tunnel_open', OPEN_ARGS, handlerCtx('session'))
    expect(during).toBeUndefined()
    expect(s.grants.find(tunnelScope(s.config), 1_000)).toBeDefined()
  })

  /** 화면 앞에서 오래 생각한 사람이 승인하자마자 끝나는 터널을 받으면 안 된다. */
  it.each(['once', 'session'] as const)('수명은 묻기 시작한 때가 아니라 답한 때부터 센다 — %s', async (kind) => {
    const s = setup()
    const c = handlerCtx(kind)
    const ask = c.mcpReq.elicitInput
    ;(c.mcpReq as { elicitInput: typeof ask }).elicitInput = (p, o) => {
      s.at(281_000)
      return ask(p, o)
    }
    await s.invoke('ssh_tunnel_open', OPEN_ARGS, c)
    expect(s.registry.list({ tenantId: 'local', principalId: 'local' })[0]?.expiresAtMs).toBe(581_000)
  })

  /** 연결이 창보다 오래 걸리면 사람이 준 시간은 이미 끝났다. */
  it.each(['once', 'session', '탄 창'])('연결하는 사이 창이 끝났으면 열지 않는다 — %s', async (kind) => {
    const s = setup({ connectTakesMs: 300_001 })
    if (kind === '탄 창') s.grants.mint(tunnelScope(s.config), 300_000)
    const r = await s.invoke('ssh_tunnel_open', OPEN_ARGS, handlerCtx(kind === '탄 창' ? 'decline' : (kind as 'once')))
    expect(codeOf(r)).toBe('APPROVAL_DENIED')
    expect(s.log).toEqual([])
    expect(s.ended(), 'SSH 연결이 남았다').toBe(1)
  })

  /** 창을 연 요청이 실패하면 창을 되돌린다. 그사이 그 창을 탄 요청이 있으면 없어진 창으로 열린다(라운드117). */
  it('탄 창이 연결하는 사이 되돌려졌으면 열지 않는다', async () => {
    const s: Setup = setup({ whileConnecting: () => (s.grants.revoke(ridden.id), Promise.resolve()) })
    const ridden = s.grants.mint(tunnelScope(s.config), 300_000)
    expect(codeOf(await s.invoke('ssh_tunnel_open', OPEN_ARGS, handlerCtx('decline')))).toBe('APPROVAL_DENIED')
    expect(s.log).toEqual([])
    expect(s.ended()).toBe(1)
  })

  it('그사이 새 창이 섰으면 감사는 그 창을 가리키고 수명도 그 창의 것이다', async () => {
    let fresh: { id: string; expMs: number } | undefined
    const s: Setup = setup({
      whileConnecting: () => {
        fresh = s.grants.mint(tunnelScope(s.config), 200_000)
        return Promise.resolve()
      },
    })
    s.grants.mint(tunnelScope(s.config), 300_000)
    await s.invoke('ssh_tunnel_open', OPEN_ARGS, handlerCtx('decline'))
    expect(s.audit.read('local')[0]).toMatchObject({ type: 'tunnel.open', grant: { id: fresh?.id, minted: false } })
    expect(s.registry.list({ tenantId: 'local', principalId: 'local' })[0]?.expiresAtMs).toBe(fresh?.expMs)
  })

  it('연결하는 사이 취소됐으면 열지 않는다', async () => {
    const ac = new AbortController()
    const s = setup({ whileConnecting: () => (ac.abort(), Promise.resolve()) })
    const c = handlerCtx('session')
    ;(c.mcpReq as { signal: AbortSignal }).signal = ac.signal
    expect(codeOf(await s.invoke('ssh_tunnel_open', OPEN_ARGS, c))).toBe('ABORTED')
    expect(s.log).toEqual([])
    expect(s.ended()).toBe(1)
    expect(s.grants.find(tunnelScope(s.config), 1_000)).toBeUndefined()
  })

  it('커넥터는 설정의 호스트와 이 요청의 취소와 시한을 받는다', async () => {
    const s = setup()
    const c = handlerCtx('once')
    await s.invoke('ssh_tunnel_open', OPEN_ARGS, c)
    expect(s.dialed).toHaveLength(1)
    const [host, opts] = s.dialed[0] ?? []
    expect(host?.config).toBe(s.config.hosts[0])
    expect(opts?.signal, '취소가 연결에 닿지 않는다').toBe(c.mcpReq.signal)
    expect(opts?.timeoutMs).toBe(10_000)
  })

  it('승인하는 사이 취소됐으면 물을 수 없었다고 하지 않는다', async () => {
    const ac = new AbortController()
    const s = setup()
    const c = handlerCtx(undefined)
    ;(c.mcpReq as { signal: AbortSignal }).signal = ac.signal
    ac.abort()
    expect(codeOf(await s.invoke('ssh_tunnel_open', OPEN_ARGS, c))).toBe('ABORTED')
  })

  it('거부에 바로 뒤따른 취소가 거부를 지우지 않는다', async () => {
    const ac = new AbortController()
    const s = setup()
    const c = handlerCtx('decline')
    ;(c.mcpReq as { signal: AbortSignal }).signal = ac.signal
    s.grants.mint({ ...tunnelScope(s.config), sourceKind: 'exec' }, 300_000)
    const opened = s.invoke('ssh_tunnel_open', OPEN_ARGS, c)
    ac.abort()
    expect(codeOf(await opened)).toBe('APPROVAL_DENIED')
    expect(s.audit.read('local')).toMatchObject([{ type: 'security', code: 'APPROVAL_DENIED', detail: { windowsClosed: 1 } }])
  })

  it('감사가 창을 연 것과 탄 것을 가른다 — exec 의 viaGrant 와 같은 사실이다', async () => {
    const s = setup()
    await s.invoke('ssh_tunnel_open', OPEN_ARGS, handlerCtx('session'))
    await s.invoke('ssh_tunnel_open', OPEN_ARGS, handlerCtx())
    const id = s.grants.find(tunnelScope(s.config), 1_000)?.id
    expect(s.audit.read('local').flatMap((r) => (r.type === 'tunnel.open' ? [r.grant] : []))).toEqual([
      { kind: 'session', id, minted: true },
      { kind: 'session', id, minted: false },
    ])
  })

  /** 터널 안은 아무것도 남지 않는다. 누가 어느 터널을 어느 창으로 열고 닫았는지가 증적의 전부다(B-201). */
  it('열고 탄 두 터널의 기록이 각각 자기 주체 · 호스트 · 터널 · 창을 싣는다', async () => {
    const s = setup({ principalId: 'ops-7' })
    const ids: unknown[] = []
    for (const c of [handlerCtx('session'), handlerCtx()]) {
      const tunnelId = structured(await s.invoke('ssh_tunnel_open', OPEN_ARGS, c))['tunnelId']
      ids.push(tunnelId)
      await s.invoke('ssh_tunnel_close', { tunnelId }, handlerCtx())
    }
    expect(new Set(ids).size).toBe(2)
    const id = s.grants.find({ ...tunnelScope(s.config), principalId: 'ops-7' }, 1_000)?.id
    expect(id).toBeDefined()
    const rows = s.audit.read('local')
    expect(rows.map((r) => r.type)).toEqual(
      ids.flatMap(() => ['tunnel.open', 'tunnel.bound', 'tunnel.close']),
    )
    ids.forEach((tunnelId, i) => {
      const [open, bound, close] = rows.slice(i * 3, i * 3 + 3)
      const who = { principalId: 'ops-7', tenantId: 'local', tunnelId }
      expect(open).toMatchObject({ ...who, hostId: 'db1', grant: { kind: 'session', id, minted: i === 0 } })
      expect(bound).toMatchObject(who)
      expect(close).toMatchObject(who)
    })
  })

  /** 터널에는 명령이 없어 바이트 수가 유일한 증적이다. 세는 쪽이 맞아도 배선이 0 을 적으면 없는 것과 같다. */
  it('닫힘 기록은 실제로 지나간 바이트와 못 간 것이 있다는 사실을 싣는다', async () => {
    const end = (): Duplex => new Duplex({ read: () => undefined, write: (_c, _e, done) => done() })
    const channel = end()
    const s = setup({ channel, pending: 1 })
    const tunnelId = structured(await s.invoke('ssh_tunnel_open', OPEN_ARGS, handlerCtx('once')))['tunnelId']
    const socket = s.dial(end())
    socket.push('abc')
    channel.push('hello')
    await new Promise((r) => setImmediate(r))
    await s.invoke('ssh_tunnel_close', { tunnelId }, handlerCtx())
    expect(s.audit.read('local').at(-1)).toMatchObject({ type: 'tunnel.close', bytesUp: 3, bytesDown: 5, incomplete: true })
  })

  it('한 터널의 동시 연결은 설정이 정한 수까지고, 넘으면 운영자에게 말한다', async () => {
    const s = setup({ raw: { tunnels: { ...RAW_CFG.tunnels, maxConcurrent: 2 } } })
    await s.invoke('ssh_tunnel_open', OPEN_ARGS, handlerCtx('once'))
    expect([s.dial(), s.dial(), s.dial()].map((x) => x.destroyed)).toEqual([false, false, true])
    expect(s.warns.at(-1)).toContain('상한(2)')
  })

  it('승인 화면의 대상이 여는 대상이다', async () => {
    const s = setup()
    const c = handlerCtx('once')
    await s.invoke('ssh_tunnel_open', OPEN_ARGS, c)
    expect(c.screens[0]).toMatch(/"?db1"? → "?FROZEN-DST"?:5432\n/)
    expect(s.audit.read('local')[0]).toMatchObject({ hostId: 'db1', remoteHost: 'FROZEN-DST', remotePort: 5432 })
  })

  it('창은 승인한 때부터 센다 — 연결에 걸린 시간만큼 늘지 않는다', async () => {
    const s = setup({ connectTakesMs: 9_000 })
    const r = await s.invoke('ssh_tunnel_open', OPEN_ARGS, handlerCtx('session'))
    expect(structured(r)['expiresAt']).toBe(new Date(1_000 + 300_000).toISOString())
  })

  /** **B-121** — `once` 는 창을 남기지 않는다. 두 번째 open 이 다시 물어야 한다. */
  it('once 승인은 grant 를 만들지 않는다 — 두 번째 open 이 다시 묻는다', async () => {
    const s = setup()
    const c1 = handlerCtx('once')
    await s.invoke('ssh_tunnel_open', OPEN_ARGS, c1)

    expect(s.grants.find(tunnelScope(s.config), 1_000), 'once 인데 창이 열렸다').toBeUndefined()

    const c2 = handlerCtx('once')
    await s.invoke('ssh_tunnel_open', OPEN_ARGS, c2)
    expect((c2 as unknown as { askedCount: number }).askedCount, '두 번째가 안 물었다').toBe(1)
  })

  it('session 승인은 창을 남기고 두 번째는 안 묻는다', async () => {
    const s = setup()
    await s.invoke('ssh_tunnel_open', OPEN_ARGS, handlerCtx('session'))
    expect(s.grants.find(tunnelScope(s.config), 1_000), 'session 인데 창이 없다').toBeDefined()

    const c2 = handlerCtx('session')
    await s.invoke('ssh_tunnel_open', OPEN_ARGS, c2)
    expect((c2 as unknown as { askedCount: number }).askedCount, '창이 있는데 또 물었다').toBe(0)
  })

  /**
   * **B-121 잔여 — mint-before-open 은 되돌려야 한다.**
   * 첫 open 이 `HOST_KEY_UNKNOWN` 으로 실패 → 운영자가 `trust add` → **두 번째 open 이
   * grant 를 타고 화면을 안 본다**가 라운드56이 짚은 구체 경로다.
   */
  it('연결이 실패하면 방금 민트한 grant 를 되돌린다', async () => {
    const s = setup({
      connect: () => Promise.reject(new Error('HOST_KEY_UNKNOWN 흉내')),
    })
    const r = await s.invoke('ssh_tunnel_open', OPEN_ARGS, handlerCtx('session'))

    expect(isError(r)).toBe(true)
    expect(s.grants.find(tunnelScope(s.config), 1_000), '실패했는데 창이 남았다').toBeUndefined()
  })

  it('registry.add 가 던지면 리스너를 닫고 SSH 도 끊는다', async () => {
    const s = setup({ addThrows: true })
    const r = await s.invoke('ssh_tunnel_open', OPEN_ARGS, handlerCtx('once'))

    expect(isError(r)).toBe(true)
    expect(s.log, '레지스트리 밖 리스너가 남았다 — sweep 이 못 닫는다').toContain('close')
    expect(s.ended(), 'SSH 연결이 남았다').toBe(1)
  })

  /**
   * **라운드60 S4-1 — 창 막바지에 탄 터널이 새 창을 사면 안 된다.**
   *
   * `openTunnelOp` 은 `expiresAtMs` 를 **항상** `nowMs + ttlMs` 로 찍었다. 그러면 세션
   * grant 가 끝나기 1초 전에 연 터널이 **거기서부터 다시 5분**을 산다 — 사람이 승인한
   * 것은 **한 창**인데 마지막 순간의 open 이 창을 하나 더 사는 셈이다. 반복하면 무한히
   * 이어진다(Grok 실측: grant `expMs=301000` 인데 터널이 `600000` 까지 살았다).
   *
   * 터널 안은 정책도 감사도 못 본다(설계 §2-1). 그래서 **기간이 유일한 상한**이고,
   * 그 상한이 늘어나는 것은 곧 무감사 포워딩이 늘어나는 것이다.
   */
  it('창 막바지에 탄 터널은 그 창까지만 산다 — 새 창을 사지 않는다', async () => {
    const s = setup()
    await s.invoke('ssh_tunnel_open', OPEN_ARGS, handlerCtx('session'))
    // 창은 t=1_000 에 열려 t=301_000 에 끝난다(TTL 300초).
    s.at(300_000)

    const c2 = handlerCtx('session')
    const r2 = await s.invoke('ssh_tunnel_open', OPEN_ARGS, c2)
    expect((c2 as unknown as { askedCount: number }).askedCount, '전제: 창을 타야 한다').toBe(0)

    const t2 = s.registry
      .list({ tenantId: 'local', principalId: 'local' })
      .find((t) => t.tunnelId === structured(r2)['tunnelId'])
    expect(t2?.expiresAtMs, '창이 끝났는데 터널이 그 너머까지 산다').toBeLessThanOrEqual(301_000)
  })

  /** 오탐 가드 — **새로** 승인한 터널은 온전한 창을 받는다. 위가 "항상 짧게" 로 넓어지지 않게. */
  it('새로 승인한 터널은 온전한 창을 받는다', async () => {
    const s = setup()
    const r = await s.invoke('ssh_tunnel_open', OPEN_ARGS, handlerCtx('session'))
    const t = s.registry
      .list({ tenantId: 'local', principalId: 'local' })
      .find((x) => x.tunnelId === structured(r)['tunnelId'])
    expect(t?.expiresAtMs, '방금 승인했는데 창이 짧다').toBe(1_000 + 300_000)
  })

  /**
   * **창의 끝은 grant 가 정한다.** 여기서 다시 재면 두 시계가 갈리는 날 조용히 어긋나고,
   * 그 어긋남은 **터널이 창보다 오래 사는 쪽**으로도 열린다 — S4-1 과 같은 사고다.
   */
  it('민트한 창의 끝은 grant 가 정한다 — 다시 재지 않는다', async () => {
    const s = setup({ grantClockSkewMs: 50_000 })
    const r = await s.invoke('ssh_tunnel_open', OPEN_ARGS, handlerCtx('session'))

    const t = s.registry
      .list({ tenantId: 'local', principalId: 'local' })
      .find((x) => x.tunnelId === structured(r)['tunnelId'])
    // grant 시계 기준 1_000+50_000 에 민트됐으므로 창은 351_000 에 끝난다.
    expect(t?.expiresAtMs, '창의 끝을 런타임 시계로 다시 쟀다').toBe(351_000)
  })

  /**
   * **화면 ≠ 실제 금지 (라운드48 클래스).** 반환한 `expiresAt` 이 레지스트리의 실제
   * 만료와 다르면, 사람은 5분을 받았다고 읽는데 터널은 다른 시각에 끊긴다 — 혹은 그
   * 반대다. **창을 타는 경로**로 재야 판별력이 있다(새로 승인하면 두 값이 우연히 같다).
   */
  it('반환한 expiresAt 이 실제 만료와 같다', async () => {
    const s = setup()
    await s.invoke('ssh_tunnel_open', OPEN_ARGS, handlerCtx('session'))
    s.at(300_000)
    const r2 = await s.invoke('ssh_tunnel_open', OPEN_ARGS, handlerCtx('session'))

    const t2 = s.registry
      .list({ tenantId: 'local', principalId: 'local' })
      .find((x) => x.tunnelId === structured(r2)['tunnelId'])
    if (t2 === undefined) throw new Error('터널이 등록되지 않았다')
    expect(structured(r2)['expiresAt'], '말한 만료와 실제 만료가 다르다').toBe(
      new Date(t2.expiresAtMs).toISOString(),
    )
  })

  /** 한 번짜리에는 창이 없다. 그래도 **유계**여야 하고, 0 이어서도 안 된다. */
  it('한 번짜리도 유계다 — 즉시 만료되지 않는다', async () => {
    const s = setup()
    const r = await s.invoke('ssh_tunnel_open', OPEN_ARGS, handlerCtx('once'))

    const t = s.registry
      .list({ tenantId: 'local', principalId: 'local' })
      .find((x) => x.tunnelId === structured(r)['tunnelId'])
    expect(t?.expiresAtMs, '한 번짜리 터널의 수명이 이상하다').toBe(1_000 + 300_000)
  })

  it('창이 끝나면 리스너부터 닫고, 하던 연결은 유예가 끝날 때 끊는다 (B-169)', async () => {
    const s = setup()
    await s.invoke('ssh_tunnel_open', OPEN_ARGS, handlerCtx('once'))
    s.at(301_001)
    s.registry.sweep()
    expect(s.log.at(-1)).toBe('close')
    expect(s.ended(), '유예 없이 끊었다').toBe(0)
    s.at(301_502)
    s.registry.sweep()
    expect(s.ended()).toBe(1)
  })

  describe('동시에 열려 있는 수의 상한 (B-182)', () => {
    const tryOpen = async (s: Setup) => codeOf(await s.invoke('ssh_tunnel_open', OPEN_ARGS, handlerCtx('once')))
    const FULL = 'TOO_MANY_IN_FLIGHT'

    it('열린 것과 승인을 기다리는 것을 함께 센다. 넘으면 묻지 않고 거절하고 감사에 남긴다', async () => {
      const s = setup({ maxTunnels: 2 })
      expect(await tryOpen(s)).toBeUndefined()
      const waiting = { mcpReq: { signal: new AbortController().signal, elicitInput: () => new Promise(() => undefined) } }
      void s.invoke('ssh_tunnel_open', OPEN_ARGS, waiting as unknown as HandlerCtx)
      const before = s.audit.read('local').length
      const c = handlerCtx('once')
      const r = await s.invoke('ssh_tunnel_open', OPEN_ARGS, c)
      expect(codeOf(r)).toBe(FULL)
      expect(JSON.stringify(r)).toContain('다 찼다')
      expect(c.screens).toEqual([])
      expect(s.audit.read('local').slice(before)).toMatchObject([
        { type: 'security', code: FULL, detail: { op: 'tunnel.open', host: 'db1', remotePort: '5432' } },
      ])
    })

    it('다 찼어도 목록을 보고 닫을 수 있고, 닫으면 다시 열린다', async () => {
      const s = setup({ maxTunnels: 1 })
      await tryOpen(s)
      expect(await tryOpen(s)).toBe(FULL)
      const { tunnels } = structured(await s.invoke('ssh_tunnel_list', {}, handlerCtx())) as { tunnels: { tunnelId: string }[] }
      const closed = await s.invoke('ssh_tunnel_close', { tunnelId: tunnels[0]?.tunnelId }, handlerCtx())
      expect(structured(closed)['closed']).toBe(true)
      expect(await tryOpen(s)).toBeUndefined()
      expect(await tryOpen(s), '닫은 하나가 자리 둘을 비웠다').toBe(FULL)
    })

    it('유예 중인 터널은 자리를 쥐고 있고, 유예가 끝나 닫히면 놓는다', async () => {
      const s = setup({ maxTunnels: 1 })
      await tryOpen(s)
      s.at(302_000)
      s.registry.sweep()
      expect(await tryOpen(s), '아직 SSH 연결을 쥔 터널을 세지 않았다').toBe(FULL)
      s.at(303_000)
      s.registry.sweep()
      expect(await tryOpen(s)).toBeUndefined()
    })

    it.each([
      ['SSH 가 끊겨 닫혀도', {}],
      ['연결을 닫는 호출이 던져도', { endThrows: true }],
    ])('%s 자리를 놓는다', async (_n, over) => {
      const s = setup({ ...over, maxTunnels: 1 })
      await tryOpen(s)
      s.sshDies()
      expect(await tryOpen(s)).toBeUndefined()
    })

    /** 오류로 답하면 자리는 놓이고 터널은 남아, 상한이 세지 않는 터널이 끝없이 쌓인다. */
    it('운영자에게 포트를 알리지 못해도 연 터널은 열렸다고 답하고 자리를 쥔다', async () => {
      const s = setup({ maxTunnels: 1, warnThrows: true })
      const r = await s.invoke('ssh_tunnel_open', OPEN_ARGS, handlerCtx('once'))
      const { tunnels } = structured(await s.invoke('ssh_tunnel_list', {}, handlerCtx())) as { tunnels: { tunnelId: string }[] }
      expect(tunnels.map((t) => t.tunnelId)).toEqual([structured(r)['tunnelId']])
      expect(await tryOpen(s)).toBe(FULL)
    })

    it.each<[string, Parameters<typeof setup>[0], 'once' | 'decline' | undefined, string]>([
      ['거부', {}, 'decline', 'APPROVAL_DENIED'],
      ['물을 수 없음', {}, undefined, 'APPROVAL_UNAVAILABLE'],
      ['연결 실패', { connect: () => Promise.reject(new SentinelError('SSH_CONNECT_FAILED', 'x')) }, 'once', 'SSH_CONNECT_FAILED'],
      ['감사 실패', { auditThrowsOn: 'tunnel.open' }, 'once', 'UNKNOWN'],
      ['등록 실패', { addThrows: true }, 'once', 'UNKNOWN'],
    ])('열지 못했으면 자리를 놓는다 — %s', async (_n, over, answer, code) => {
      const s = setup({ ...over, maxTunnels: 1 })
      for (let i = 0; i < 2; i += 1) {
        expect(codeOf(await s.invoke('ssh_tunnel_open', OPEN_ARGS, handlerCtx(answer)))).toBe(code)
      }
    })
  })

  it('SSH 가 끊기면 목록에서 바로 사라지고 까닭이 남는다 (B-169)', async () => {
    const s = setup()
    await s.invoke('ssh_tunnel_open', OPEN_ARGS, handlerCtx('once'))
    s.sshDies()
    expect(structured(await s.invoke('ssh_tunnel_list', {}, handlerCtx()))['tunnels']).toEqual([])
    expect(s.audit.read('local').at(-1)).toMatchObject({ type: 'tunnel.close', reason: 'disconnected' })
  })

  /** 키가 바뀐 것과 회선이 끊긴 것은 운영자가 할 일이 정반대다. 감사에도 갈라 남긴다(불변조건 2). */
  it('재협상에서 키가 거절돼 끊겼으면 그 까닭이 감사와 운영자에게 간다', async () => {
    const s = setup({ rekeyRefused: true })
    await s.invoke('ssh_tunnel_open', OPEN_ARGS, handlerCtx('once'))
    s.sshDies()
    const [closed, why] = s.audit.read('local').slice(-2)
    expect(closed).toMatchObject({ type: 'tunnel.close', reason: 'disconnected' })
    expect(why).toMatchObject({
      type: 'security', code: 'HOST_KEY_MISMATCH',
      detail: { op: 'tunnel.rekey', host: 'db1', remoteHost: 'FROZEN-DST', remotePort: '5432', known: 'A', offered: 'B' },
    })
    expect(s.warns.at(-1)).toContain('HOST_KEY_MISMATCH')
  })

  it('close 는 자기 터널만 닫는다', async () => {
    const s = setup()
    const r = await s.invoke('ssh_tunnel_open', OPEN_ARGS, handlerCtx('once'))
    const id = structured(r)['tunnelId']

    const bad = await s.invoke('ssh_tunnel_close', { tunnelId: 'deadbeef' }, handlerCtx())
    expect(isError(bad), '없는 터널을 닫았다고 한다').toBe(true)

    const ok = await s.invoke('ssh_tunnel_close', { tunnelId: id }, handlerCtx())
    expect(isError(ok)).toBe(false)
    expect(s.log).toContain('close')
  })

  /** exec 의 `auditIncomplete` 와 같은 사실이다 — 닫혔다는 답이 기록 실패를 가리지 않는다(B-165 · 라운드110). */
  it('close 를 기록하지 못했으면 닫혔다고 답하면서 그 사실도 말한다', async () => {
    const s = setup({ auditThrowsOn: 'tunnel.close' })
    const id = structured(await s.invoke('ssh_tunnel_open', OPEN_ARGS, handlerCtx('once')))['tunnelId']
    const r = await s.invoke('ssh_tunnel_close', { tunnelId: id }, handlerCtx())
    expect(isError(r)).toBe(false)
    expect(structured(r)).toEqual({ tunnelId: id, closed: true, auditIncomplete: true })
  })

  it('list 도 localPort 를 주지 않는다', async () => {
    const s = setup()
    await s.invoke('ssh_tunnel_open', OPEN_ARGS, handlerCtx('once'))
    const r = await s.invoke('ssh_tunnel_list', {}, handlerCtx())

    expect(JSON.stringify(r)).not.toContain('51234')
    const [t] = s.registry.list({ tenantId: 'local', principalId: 'local' })
    expect(structured(r)['tunnels']).toEqual([
      { tunnelId: t?.tunnelId, hostId: 'db1', expiresAt: new Date(301_000).toISOString() },
    ])
  })

  /** 게이트 2 가 코어에 있지만, **배선이 동결 튜플을 넘기는지**는 여기서만 보인다. */
  /**
   * **라운드58 M1** — `find(scope, nowMs)` 를 `find(scope, 0)` 으로 바꿔도 초록이었다.
   * 그러면 세션 창이 **영원히** 만료되지 않는다. 사람이 준 5분이 무한이 된다.
   */
  /** `sweep` 은 부르지 않는다 — 타이머가 늦은 때다(라운드123). */
  it.each(['once', 'session'] as const)('창이 끝나면 청소 전이라도 새 연결을 잇지 않는다 — %s', async (grant) => {
    const s = setup()
    await s.invoke('ssh_tunnel_open', OPEN_ARGS, handlerCtx(grant))
    s.at(1_000 + 300_000)
    expect(s.dial().destroyed).toBe(false)
    s.at(1_000 + 300_001)
    expect(s.dial().destroyed).toBe(true)
  })

  it('창이 만료되면 다시 묻는다 — 조회가 시각을 본다', async () => {
    const s = setup()
    await s.invoke('ssh_tunnel_open', OPEN_ARGS, handlerCtx('session'))

    // TTL(300s) 너머로 시계를 옮긴다. `find` 가 `nowMs` 를 안 보면 여기서 안 죽는다.
    s.at(1_000 + 300_001)

    const c2 = handlerCtx('session')
    await s.invoke('ssh_tunnel_open', OPEN_ARGS, c2)
    expect((c2 as unknown as { askedCount: number }).askedCount, '만료됐는데 안 물었다').toBe(1)
  })

  /**
   * **라운드58 M2** — `openTunnel` 이 던지는 경로(감사 append 실패)에서 `undoMint()` 를
   * 지워도 초록이었다. 착지 테스트는 **연결 실패**와 **`add` 실패**만 봤고, 그 둘 사이의
   * 창이 비어 있었다. 라운드56이 짚은 사고(실패 뒤 재시도가 화면을 건너뜀)의 다른 발화점이다.
   */
  it('감사 append 가 실패해도 방금 민트한 grant 를 되돌리고 SSH 도 끊는다', async () => {
    const s = setup({ auditThrowsOn: 'tunnel.open' })
    const r = await s.invoke('ssh_tunnel_open', OPEN_ARGS, handlerCtx('session'))

    expect(isError(r)).toBe(true)
    expect(s.grants.find(tunnelScope(s.config), 1_000), '감사가 실패했는데 창이 남았다').toBeUndefined()
    expect(s.ended(), 'SSH 연결이 남았다').toBe(1)
  })

  /** **라운드58 M3** — `add` 실패 경로의 `undoMint()` 는 `once` 로만 시험돼 공허했다. */
  it('registry.add 가 던져도 방금 민트한 grant 를 되돌린다', async () => {
    const s = setup({ addThrows: true })
    const r = await s.invoke('ssh_tunnel_open', OPEN_ARGS, handlerCtx('session'))

    expect(isError(r)).toBe(true)
    expect(s.grants.find(tunnelScope(s.config), 1_000), '등록이 실패했는데 창이 남았다').toBeUndefined()
  })

  /**
   * **라운드58 M4** — `tunnelId` 를 grant id 로 바꿔도 초록이었다. 같은 자원을 두 번 열면
   * `live.set` 이 같은 키를 덮어 **첫 리스너와 SSH 가 고아가 된다** — 목록에도 sweep 에도
   * 안 보이는데 바이트는 흐른다.
   */
  it('같은 자원을 두 번 열면 터널이 둘이다 — id 가 겹치지 않는다', async () => {
    const s = setup()
    const r1 = await s.invoke('ssh_tunnel_open', OPEN_ARGS, handlerCtx('session'))
    const r2 = await s.invoke('ssh_tunnel_open', OPEN_ARGS, handlerCtx('session'))

    expect(structured(r2)['tunnelId'], '두 터널이 같은 id 를 쓴다').not.toBe(
      structured(r1)['tunnelId'],
    )
    expect(
      s.registry.list({ tenantId: 'local', principalId: 'local' }),
      '하나가 다른 하나를 덮었다 — 고아 리스너다',
    ).toHaveLength(2)
  })

  /**
   * **라운드58 M5** — 레지스트리의 `close` 에서 `conn.end()` 를 지워도 초록이었다.
   * 그러면 리스너는 사라지는데 **인증된 SSH 세션이 살아남는다.**
   */
  it('닫으면 SSH 연결도 끊는다 — 리스너만 사라지지 않는다', async () => {
    const s = setup()
    const r = await s.invoke('ssh_tunnel_open', OPEN_ARGS, handlerCtx('once'))
    expect(s.ended(), '아직 닫지 않았는데 끊겼다').toBe(0)

    await s.invoke('ssh_tunnel_close', { tunnelId: structured(r)['tunnelId'] }, handlerCtx())

    expect(s.ended(), '리스너는 닫았는데 SSH 세션이 남았다').toBe(1)
  })

  it('감사 레코드가 동결 dst 와 승인 종류를 싣는다', async () => {
    const s = setup()
    await s.invoke('ssh_tunnel_open', OPEN_ARGS, handlerCtx('once'))

    const rec = s.audit.read('local')[0]
    if (rec?.type !== 'tunnel.open') throw new Error('tunnel.open 이 없다')
    expect(rec.remoteHost).toBe('FROZEN-DST')
    expect(rec.grant).toEqual({ kind: 'once' })
  })
})

/**
 * **R55-A4 (CRITICAL) — `sweep()` 을 부를 주체가 없었다.**
 *
 * 라운드55 실측: `src` 의 `sweep()` 호출 **0건**, 테스트의 호출 **10건**. 즉
 * **테스트가 대행하고 있었고**, 그러면 배선이 `add` 만 해도 전부 초록이며 승인 창이
 * 끝난 뒤에도 포워딩이 계속돼 B-115 가 연극이 된다.
 *
 * ⚠ **스파이로 재면 공허하다**(라운드56 A2). `expect(setInterval).toHaveBeenCalled()` 는
 * 콜백이 `() => {}` 여도 · **다른 레지스트리**여도 · 첫 발화 전에 `clearInterval` 돼도
 * 초록이다. `unref` 는 타이머가 산다는 증거가 **아니다** — 프로세스가 끝날 수 있다는
 * 증거일 뿐이고, 그것은 증명하려는 것의 **반대**다.
 *
 * 그래서 라운드56이 요구한 최소 단언 그대로 잰다:
 *
 *   1. **`main` 을 구동**하고 (부팅이 조립한 레지스트리·타이머를 쓴다)
 *   2. **등록된 핸들러로** 연 뒤
 *   3. **테스트는 `sweep()` 을 절대 부르지 않고**
 *   4. **레지스트리가 쓰는 그 시계**를 `expiresAtMs + graceMs` 너머로 옮겨
 *   5. 그 싱크에 **그 `tunnelId` 의 `tunnel.close` 가 있는가**를 본다.
 */
describe('R55-A4 — 부팅이 sweep 을 건다', () => {
  it.each([
    ['시계가 제대로 갈 때', 0],
    ['열기 전과 뒤에 벽시계를 하루씩 되돌렸을 때 (B-202)', 86_400_000],
  ])('테스트가 sweep() 을 부르지 않아도 만료된 터널이 닫힌다 — %s', async (_n, back) => {
    vi.useFakeTimers({ now: 2_000_000_000_000 })
    try {
      const audit = createMemoryAuditSink(() => new Date(0))
      const grants = createGrantStore(() => Date.now())
      const closed: string[] = []
      const config = parseConfig(RAW_CFG)

      const deps = {
        inventory: {
          resolve: () => ({ id: 'db1', config: config.hosts[0], inventoryEpoch: 'i1' }),
        },
        policy: { epoch: 'p1' },
        audit,
        grants,
        taint: createTaintSession(),
      } as unknown as PipelineDeps

      const { registrar, invoke } = fakeRegistrar()
      await main(
        {
          env: {},
          homedir: () => tmpdir(),
          readFile: () => JSON.stringify(RAW_CFG),
          stderr: () => undefined,
          exit: (() => undefined) as unknown as () => never,
        },
        {
          registrar,
          installGuard: () => () => undefined,
          buildDeps: () => ({
            deps,
            transfer: {} as never,
            trust: () => 'ok' as const,
            tunnelConnector: {
              connect: () =>
                Promise.resolve({
                  hostKeyRefusal: () => undefined, uplink: { pending: () => 0 }, client: { forwardOut: () => undefined, on: () => undefined, off: () => undefined },
                  end: () => undefined,
                }),
            },
          }),
          connect: () => Promise.resolve(),
        },
      )

      vi.setSystemTime(Date.now() - back)
      const r = await invoke('ssh_tunnel_open', OPEN_ARGS, handlerCtx('once'))
      const id = structured(r)['tunnelId']
      expect(typeof id, JSON.stringify(structured(r))).toBe('string')

      vi.setSystemTime(Date.now() - back)
      await vi.advanceTimersByTimeAsync(20_000)
      expect(audit.read('local').filter((x) => x.type === 'tunnel.close'), '창이 남았는데 닫혔다').toEqual([])
      // ⚠ 여기서 `sweep()` 을 **부르지 않는다.** 시계만 넘긴다.
      //    TTL(5분) + 유예(5초) + 여유. 부팅 타이머가 없으면 아무 일도 일어나지 않는다.
      await vi.advanceTimersByTimeAsync(GRANT_TTL_MS + 5_000 + 3_000)

      const closes = audit
        .read('local')
        .filter((x) => x.type === 'tunnel.close' && x.tunnelId === id)
      expect(closes, '부팅이 sweep 을 안 걸었다 — 승인 창이 끝나도 포워딩이 계속된다').toHaveLength(1)
      void closed
    } finally {
      vi.useRealTimers()
    }
  })
})

/** 위의 이음매 시험은 시한과 유예를 스스로 넣는다. 제품이 무엇을 넣는지는 `main` 을 돌려야 보인다(라운드108 F154). */
describe('부팅이 터널에 주는 값', () => {
  it('연결 시한을 주고, 설정의 유예를 지키고, 닫기 전에 운영자에게 말한다', async () => {
    vi.useFakeTimers({ now: 2_000_000_000_000 })
    try {
      const raw = JSON.stringify({ ...RAW_CFG, tunnels: { ...RAW_CFG.tunnels, closeGraceMs: 60_000 } })
      const config = parseConfig(JSON.parse(raw))
      const audit = createMemoryAuditSink(() => new Date(0))
      const errs: string[] = []
      const timeouts: number[] = []
      const { registrar, invoke } = fakeRegistrar()
      await main(
        {
          env: {},
          homedir: () => tmpdir(),
          readFile: () => raw,
          stderr: (m) => errs.push(m),
          exit: (() => undefined) as unknown as () => never,
        },
        {
          registrar,
          installGuard: () => () => undefined,
          buildDeps: () => ({
            deps: {
              inventory: { resolve: () => ({ id: 'db1', config: config.hosts[0], inventoryEpoch: 'i1' }) },
              policy: { epoch: 'p1' },
              audit,
              grants: createGrantStore(() => Date.now()),
              taint: createTaintSession(),
            } as unknown as PipelineDeps,
            transfer: {} as never,
            trust: () => 'ok' as const,
            tunnelConnector: {
              connect: (_h, opts) => {
                timeouts.push(opts.timeoutMs)
                return Promise.resolve({
                  hostKeyRefusal: () => undefined, uplink: { pending: () => 0 }, client: { forwardOut: () => undefined, on: () => undefined, off: () => undefined },
                  end: () => undefined,
                })
              },
            },
          }),
          connect: () => Promise.resolve(),
        },
      )
      await invoke('ssh_tunnel_open', OPEN_ARGS, handlerCtx('once'))
      expect(timeouts).toEqual([TUNNEL_CONNECT_TIMEOUT_MS])

      const closes = (): number => audit.read('local').filter((r) => r.type === 'tunnel.close').length
      await vi.advanceTimersByTimeAsync(GRANT_TTL_MS + 30_000)
      expect(errs.join(''), '운영자가 닫힐 것을 미리 듣지 못한다').toContain('승인 창이 끝났다')
      expect(closes(), '설정한 유예보다 먼저 닫았다').toBe(0)
      await vi.advanceTimersByTimeAsync(35_000)
      expect(closes()).toBe(1)
    } finally {
      vi.useRealTimers()
    }
  })

  /** 테넌트를 못 박으면 다른 테넌트의 서버가 남의 신뢰로 붙는다(불변조건 2). 기본값이 local 이라 local 로는 안 보인다. */
  it('제품의 커넥터는 설정한 테넌트의 신뢰로 호스트키를 본다', async () => {
    const home = mkdtempSync(path.join(tmpdir(), 'sentinel-tunnel-tenant-'))
    vi.stubEnv('SSH_AUTH_SOCK', 'agent.sock')
    let cfg: ConnectConfig | undefined
    // 붙지 않는다. 검증자만 받아 두고 `ready` 전에 끊는다.
    const connect = vi.spyOn(Client.prototype, 'connect').mockImplementation(function (this: Client, c) {
      cfg = c
      return this
    })
    try {
      const env = { APPDATA: home, XDG_CONFIG_HOME: home }
      const blob = Buffer.concat([Buffer.from([0, 0, 0, 11]), Buffer.from('ssh-ed25519'), Buffer.from('x')])
      createFileTrustStore(stateDirOf(env, home)).put('acme', {
        hostId: 'db1', hostname: '10.0.0.11', port: 22, keyType: 'ssh-ed25519',
        keyBlobBase64: blob.toString('base64'), addedAt: 'a', addedBy: 'b',
      })
      const { tunnelConnector, deps } = defaultBuildDeps(parseConfig({ ...RAW_CFG, tenantId: 'acme' }), {
        env,
        homedir: () => home,
        readFile: () => '',
        stderr: () => undefined,
        exit: (() => undefined) as unknown as () => never,
      })
      const host = deps.inventory.resolve({ tenantId: 'acme', id: 'local', source: 'stdio-local' }, 'db1')
      await tunnelConnector.connect(host, { signal: new AbortController().signal, timeoutMs: 1_000 }).catch(() => undefined)
      const verify = cfg?.hostVerifier as ((key: Buffer) => boolean) | undefined
      expect(verify?.(blob)).toBe(true)
    } finally {
      connect.mockRestore()
      vi.unstubAllEnvs()
      rmSync(home, { recursive: true, force: true })
    }
  })
})

/**
 * **라운드58 M6 (CRITICAL) — `localPort` 가 stdout 으로 나가는지 아무도 안 봤다.**
 *
 * 착지 테스트는 **MCP 결과**만 직렬화해서 봤다(`not.toContain('51234')`). 그런데 배선의
 * `warn` 은 **부팅이** 만들고, 거기서 `io.stderr` 를 `process.stdout.write` 로 바꾸면
 * 18건이 **전부 초록인 채로** 포트가 stdio MCP 의 와이어에 실린다 — 그 와이어를 읽는 것이
 * 바로 모델이다. 설계 §5-1(포트는 사람 표면에만)과 불변조건 10(stdout 청정)이 **동시에**
 * 깨지는 자리이고, 실측으로 mutant 가 살아남았다.
 *
 * ⚠ `installStdoutGuard` 는 이것을 못 막는다 — 그것은 `console.log` 를 돌릴 뿐이고
 * `process.stdout.write` 는 **일부러 열어 둔다**("전송이 그것을 쓴다", `server.ts`).
 *
 * 그래서 **진짜 `process.stdout.write` 를 감시**하고 `main` 을 구동해 실제로 연다.
 * 여기서는 가짜 타이머를 쓰지 않는다 — 실 리스너가 뜨는 경로 그대로 재야 한다.
 */
describe('라운드58 M6 — 로컬 포트는 stdout 으로 나가지 않는다 (불변조건 10 · 설계 §5-1)', () => {
  it('부팅이 만든 warn 이 stdout 을 건드리지 않는다', async () => {
    const stdoutChunks: string[] = []
    /* eslint-disable no-restricted-properties --
       이 테스트가 그 규칙의 감시자다. 린트는 **우리 코드만** 보고 부팅이 만든 `warn` 이
       실제로 어디로 쓰는지는 못 본다 — 그것을 잡으려면 진짜 `process.stdout.write` 를
       여기서 감시해야 한다. `installStdoutGuard` 가 `no-console` 에 대해 같은 자리에
       있는 것과 같은 논거다. 범위를 이 한 줄로 좁힌다. */
    const spy = vi
      .spyOn(process.stdout, 'write')
      .mockImplementation((c: unknown): boolean => {
        stdoutChunks.push(typeof c === 'string' ? c : String(c))
        return true
      })
    /* eslint-enable no-restricted-properties */
    const errs: string[] = []
    const audit = createMemoryAuditSink(() => new Date(0))
    const config = parseConfig(RAW_CFG)
    const deps = {
      inventory: { resolve: () => ({ id: 'db1', config: config.hosts[0], inventoryEpoch: 'i1' }) },
      policy: { epoch: 'p1' },
      audit,
      grants: createGrantStore(() => Date.now()),
      taint: createTaintSession(),
    } as unknown as PipelineDeps

    const { registrar, invoke } = fakeRegistrar()
    let closeTunnel: (() => Promise<unknown>) | undefined
    try {
      await main(
        {
          env: {},
          homedir: () => tmpdir(),
          readFile: () => JSON.stringify(RAW_CFG),
          stderr: (s) => errs.push(s),
          exit: (() => undefined) as unknown as () => never,
        },
        {
          registrar,
          installGuard: () => () => undefined,
          buildDeps: () => ({
            deps,
            transfer: {} as never,
            trust: () => 'ok' as const,
            tunnelConnector: {
              connect: () =>
                Promise.resolve({
                  hostKeyRefusal: () => undefined, uplink: { pending: () => 0 }, client: { forwardOut: () => undefined, on: () => undefined, off: () => undefined },
                  end: () => undefined,
                }),
            },
          }),
          connect: () => Promise.resolve(),
        },
      )

      // **실 리스너가 뜬다** — 부팅의 `createNetTunnelServer` 를 그대로 탄다.
      const r = await invoke('ssh_tunnel_open', OPEN_ARGS, handlerCtx('once'))
      const id = structured(r)['tunnelId']
      closeTunnel = () => invoke('ssh_tunnel_close', { tunnelId: id }, handlerCtx())

      expect(
        stdoutChunks.join(''),
        'stdout 에 터널 메시지가 실렸다 — 그 와이어를 읽는 것이 모델이다',
      ).not.toContain('[터널]')
      expect(errs.join(''), '운영자가 포트를 볼 길이 없다').toContain('127.0.0.1:')
    } finally {
      await closeTunnel?.()
      spy.mockRestore()
    }
  })
})
