import {
  createGrantStore,
  createMemoryAuditSink,
  createTunnelRegistry,
  parseConfig,
  tunnelEpochOf,
  type GrantScope,
  type PipelineDeps,
  type SentinelConfig,
  type TunnelServer,
  type TunnelStream,
} from '@sentinel-ssh/core'
import { PassThrough } from 'node:stream'
import { describe, expect, it, vi } from 'vitest'
import { GRANT_TTL_MS, main, registerAll, type HandlerCtx, type RegisterContext } from '../src/server.js'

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
 *     → session 이면 mint   (session:false 면 **민트하지 않는다** — B-121)
 *     → connect(호스트키 검증) → openTunnel → registry.add → 반환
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
const handlerCtx = (answer?: 'once' | 'session' | 'decline'): HandlerCtx & { asked: number } => {
  const state = { asked: 0 }
  return {
    asked: 0,
    get [Symbol.toStringTag]() {
      return 'HandlerCtx'
    },
    mcpReq: {
      signal: new AbortController().signal,
      elicitInput: () => {
        state.asked += 1
        if (answer === undefined) return Promise.reject(new Error('전송이 끊겼다'))
        if (answer === 'decline') return Promise.resolve({ action: 'decline' as const })
        return Promise.resolve({ action: 'accept' as const, content: { grant: answer } })
      },
    },
    get askedCount() {
      return state.asked
    },
  } as unknown as HandlerCtx & { asked: number }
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
  log: string[]
  warns: string[]
  ended: () => number
  at: (t: number) => void
  config: SentinelConfig
  registry: ReturnType<typeof createTunnelRegistry>
}

const setup = (over: { connect?: () => Promise<never>; addThrows?: boolean } = {}): Setup => {
  const config = parseConfig(RAW_CFG)
  const log: string[] = []
  const warns: string[] = []
  let now = 1_000
  let ends = 0
  const audit = createMemoryAuditSink(() => new Date(0))
  const grants = createGrantStore(() => now)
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
  } as unknown as PipelineDeps

  const { registrar, invoke } = fakeRegistrar()
  const ctx: RegisterContext = {
    config,
    principal: { tenantId: 'local', id: 'local', source: 'stdio-local' },
    runPipeline: () => Promise.reject(new Error('여기 오면 안 된다')),
    listHosts: () => [],
    deps,
    tunnels: {
      registry,
      connector: {
        connect:
          over.connect ??
          (() =>
            Promise.resolve({
              client: {
                forwardOut: () => undefined,
                on: () => undefined,
                off: () => undefined,
              },
              end: () => {
                ends += 1
              },
            })),
      },
      makeServer: () => fakeServer(log),
      now: () => now,
      warn: (m) => warns.push(m),
      ttlMs: 300_000,
      connectTimeoutMs: 10_000,
    },
  }
  registerAll(registrar, ctx)
  return {
    ctx,
    invoke,
    audit,
    grants,
    log,
    warns,
    registry,
    config,
    ended: () => ends,
    at: (t: number) => (now = t),
  }
}

const structured = (r: unknown): Record<string, unknown> =>
  (r as { structuredContent?: Record<string, unknown> }).structuredContent ?? {}

const isError = (r: unknown): boolean => (r as { isError?: boolean }).isError === true

const codeOf = (r: unknown): unknown => structured(r)['code']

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
    expect((c as unknown as { askedCount: number }).askedCount, '천장인데 사람에게 물었다').toBe(0)
  })

  it('거부하면 DENY 이고 아무것도 안 열린다', async () => {
    const s = setup()
    const r = await s.invoke('ssh_tunnel_open', OPEN_ARGS, handlerCtx('decline'))

    expect(codeOf(r)).toBe('APPROVAL_DENIED')
    expect(s.log, '거부됐는데 리스너가 열렸다').toEqual([])
    expect(s.audit.read('local'), '거부됐는데 감사가 남았다').toHaveLength(0)
  })

  it('elicitation 자체가 실패해도 DENY 다 — 불변조건 3', async () => {
    const s = setup()
    const r = await s.invoke('ssh_tunnel_open', OPEN_ARGS, handlerCtx(undefined))

    expect(codeOf(r)).toBe('APPROVAL_DENIED')
    expect(s.log).toEqual([])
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

  it('list 도 localPort 를 주지 않는다', async () => {
    const s = setup()
    await s.invoke('ssh_tunnel_open', OPEN_ARGS, handlerCtx('once'))
    const r = await s.invoke('ssh_tunnel_list', {}, handlerCtx())

    expect(JSON.stringify(r)).not.toContain('51234')
    expect((structured(r)['tunnels'] as unknown[]).length).toBe(1)
  })

  /** 게이트 2 가 코어에 있지만, **배선이 동결 튜플을 넘기는지**는 여기서만 보인다. */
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
  it('테스트가 sweep() 을 부르지 않아도 만료된 터널이 닫힌다', async () => {
    vi.useFakeTimers({ now: 1_000 })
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
      } as unknown as PipelineDeps

      const { registrar, invoke } = fakeRegistrar()
      await main(
        {
          env: {},
          homedir: () => '/home/op',
          readFile: () => JSON.stringify(RAW_CFG),
          stderr: () => undefined,
          exit: (() => undefined) as unknown as () => never,
        },
        {
          registrar,
          installGuard: () => () => undefined,
          buildDeps: () => ({
            deps,
            trust: () => 'ok' as const,
            tunnelConnector: {
              connect: () =>
                Promise.resolve({
                  client: { forwardOut: () => undefined, on: () => undefined, off: () => undefined },
                  end: () => undefined,
                }),
            },
          }),
          connect: () => Promise.resolve(),
        },
      )

      const r = await invoke('ssh_tunnel_open', OPEN_ARGS, handlerCtx('once'))
      const id = structured(r)['tunnelId']
      expect(typeof id, JSON.stringify(structured(r))).toBe('string')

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
