import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SentinelError } from '../src/errors.js'
import { ALGORITHMS } from '../src/ssh/client.js'
import { createMemoryTrustStore } from '../src/ssh/trust-store.js'
import { createSsh2TunnelConnector, type TunnelClientLike } from '../src/ssh/tunnel-connect.js'
import type { ConnectConfig } from '../src/ssh/exec.js'
import type { ResolvedHost } from '../src/inventory/types.js'

/**
 * **R55-A1 (CRITICAL) — 터널에는 호스트키를 볼 자리가 없었다.**
 *
 * ssh2 는 `hostVerifier` 가 없으면 **호스트키를 무조건 수락한다**(`kex.js:1194-1196`,
 * 라운드56이 실 sshd 로 재현했다: 빈 신뢰 저장소인데 터널이 열렸다). exec 은
 * `createSsh2Adapter` 가 **연결마다** `makeHostVerifier` 를 붙이는데, 터널의
 * `ForwardingClient` 는 `forwardOut` 하나뿐이라 **자유 주입이면 미검증 연결이 들어온다.**
 *
 * **게이트 1·2·3 은 전부 정의역 밖이다** — 연결 경로를 보는 게이트가 없었다. 이 파일이 그것이다.
 *
 * ⚠ **verifier 는 연결 하나짜리다** — `host-verifier.ts` 가 적는다: *"하나를 여러 연결에
 * 재사용하면 남의 결말을 읽는다."* 그래서 부팅에서 한 인스턴스를 만들어 두는 안은 틀렸고
 * (라운드56 A1: `makeHostVerifier` 가 `HostConfig` 를 요구해 **문법적으로도 불가능**하다),
 * 커넥터가 `connect` 마다 만든다. 아래 마지막 테스트가 그것을 잰다.
 */

const HOST: ResolvedHost = Object.freeze({
  id: 'db1',
  config: Object.freeze({
    id: 'db1',
    hostname: '10.0.0.11',
    port: 22,
    user: 'deploy',
    auth: { kind: 'agent' as const },
  }),
  inventoryEpoch: 'i1',
}) as unknown as ResolvedHost

/** ssh2 `Client` 흉내. **연결 설정을 붙잡아 둔다** — 검증자가 실제로 붙었는지를 본다. */
const fakeClient = (): TunnelClientLike & {
  cfgs: ConnectConfig[]
  fire: (event: string) => void
  destroyed: () => boolean
} => {
  const cfgs: ConnectConfig[] = []
  const listeners = new Map<string, ((...a: never[]) => void)[]>()
  let dead = false
  return {
    cfgs,
    destroyed: () => dead,
    fire: (event) => {
      for (const l of listeners.get(event) ?? []) l()
    },
    on(event: string, cb: (...a: never[]) => void) {
      listeners.set(event, [...(listeners.get(event) ?? []), cb])
      return undefined
    },
    off: () => undefined,
    connect(cfg: ConnectConfig) {
      cfgs.push(cfg)
      return undefined
    },
    forwardOut: () => undefined,
    destroy: () => {
      dead = true
    },
    end: () => {
      dead = true
    },
  }
}

const setup = (tenantId = 'local'): {
  client: ReturnType<typeof fakeClient>
  connect: (signal?: AbortSignal) => Promise<{ end: () => void }>
  store: ReturnType<typeof createMemoryTrustStore>
} => {
  const client = fakeClient()
  const store = createMemoryTrustStore()
  const connector = createSsh2TunnelConnector({
    store,
    tenantId,
    makeClient: () => client,
  })
  return {
    client,
    store,
    connect: (signal = new AbortController().signal) => connector.connect(HOST, { signal, timeoutMs: 5_000 }),
  }
}

/** 아무 키 blob. 내용은 판정에 쓰이지 않는다 — **등록 여부**가 판정한다. */
const KEY = Buffer.concat([
  Buffer.from([0, 0, 0, 11]),
  Buffer.from('ssh-ed25519'),
  Buffer.from([0, 0, 0, 4]),
  Buffer.from([1, 2, 3, 4]),
])

describe('R55-A1 — 터널 연결에 호스트키 검증이 붙는다', () => {
  // `resolveAuth` 는 자원을 잡기 **전에** 던진다 — 에이전트 소켓이 없으면 연결 자체가
  // 시작되지 않으므로 이 파일의 주제(호스트키 검증)에 닿지 못한다.
  beforeEach(() => vi.stubEnv('SSH_AUTH_SOCK', '/tmp/fake-agent.sock'))
  afterEach(() => vi.unstubAllEnvs())

  it('connect 에 hostVerifier 가 실린다 — 없으면 ssh2 는 무조건 수락한다', async () => {
    const s = setup()
    const p = s.connect()
    p.catch(() => undefined) // 아래에서 실패시킨다

    expect(s.client.cfgs, 'connect 가 안 불렸다').toHaveLength(1)
    expect(typeof s.client.cfgs[0]?.hostVerifier, 'hostVerifier 가 없다 — 무검증 연결이다').toBe(
      'function',
    )

    s.client.fire('error')
    await expect(p).rejects.toThrow(SentinelError)
  })

  it('미등록 키는 거부하고 HOST_KEY_UNKNOWN 으로 실패한다', async () => {
    const s = setup()
    const p = s.connect()
    const verify = s.client.cfgs[0]?.hostVerifier
    if (verify === undefined) throw new Error('hostVerifier 가 없다')

    expect(verify(KEY), '미등록 키를 수락했다').toBe(false)

    // ssh2 는 verifier 가 false 면 소켓을 죽인다 — 그 뒤가 아래다.
    s.client.fire('error')
    await expect(p).rejects.toMatchObject({ code: 'HOST_KEY_UNKNOWN' })
    expect(s.client.destroyed(), '실패했는데 Client 를 정리하지 않았다').toBe(true)
  })

  it.each(['local', 'acme'])('제 테넌트에 등록된 키는 수락한다 — 오탐 가드 (%s)', async (tenantId) => {
    const s = setup(tenantId)
    s.store.put(tenantId, {
      hostId: 'db1',
      hostname: '10.0.0.11',
      port: 22,
      keyType: 'ssh-ed25519',
      keyBlobBase64: KEY.toString('base64'),
      addedAt: '2026-09-11T00:00:00.000Z',
      addedBy: 'test',
    })
    const p = s.connect()
    const verify = s.client.cfgs[0]?.hostVerifier
    if (verify === undefined) throw new Error('hostVerifier 가 없다')

    expect(verify(KEY), '등록된 키를 거부했다 — 이러면 기능이 죽는다').toBe(true)

    s.client.fire('ready')
    await expect(p).resolves.toBeDefined()
  })

  it.each(['close', 'end'])('ready 전에 %s 만 와도 매달리지 않는다', { timeout: 1_000 }, async (event) => {
    const s = setup()
    const p = s.connect()
    s.client.fire(event)
    await expect(p).rejects.toThrow(SentinelError)
  })

  /** 정리와 취소의 자세한 순서는 `connect.test.ts` 가 본다. 여기는 커넥터가 받은 것을 그대로 넘기는지다. */
  it('부른 쪽의 시한과 취소가 연결에 닿는다', { timeout: 1_000 }, async () => {
    const s = setup()
    const ac = new AbortController()
    const p = s.connect(ac.signal)
    expect(s.client.cfgs[0]?.readyTimeout).toBe(5_000)
    ac.abort()
    await expect(p).rejects.toMatchObject({ code: 'ABORTED' })
  })

  it('end 가 SSH 연결을 닫는다', async () => {
    const s = setup()
    const p = s.connect()
    s.client.fire('ready')
    const conn = await p
    expect(s.client.destroyed()).toBe(false)
    conn.end()
    expect(s.client.destroyed(), '터널을 닫아도 인증된 연결이 남는다').toBe(true)
  })

  /**
   * ⚠ **연결마다 새 verifier.** 재사용하면 앞 연결의 `outcome()` 을 뒤 연결이 읽는다 —
   * 첫 연결이 `unknown` 으로 끝나면 그 뒤 **성공한** 연결의 실패까지 `HOST_KEY_UNKNOWN`
   * 으로 보고되고, 반대 방향이면 미등록이 다른 코드로 새어 나간다.
   */
  it('연결마다 verifier 를 새로 만든다 — 남의 결말을 읽지 않는다', () => {
    const c1 = fakeClient()
    const c2 = fakeClient()
    const clients = [c1, c2]
    const connector = createSsh2TunnelConnector({
      store: createMemoryTrustStore(),
      tenantId: 'local',
      makeClient: () => clients.shift() ?? c2,
    })
    const sig = new AbortController().signal
    void connector.connect(HOST, { signal: sig, timeoutMs: 5_000 }).catch(() => undefined)
    void connector.connect(HOST, { signal: sig, timeoutMs: 5_000 }).catch(() => undefined)

    const v1 = c1.cfgs[0]?.hostVerifier
    const v2 = c2.cfgs[0]?.hostVerifier
    expect(v1).not.toBe(v2)
  })
})

describe('터널 연결 — 공용 알고리즘만 제시한다 (B-165)', () => {
  beforeEach(() => vi.stubEnv('SSH_AUTH_SOCK', 'agent.sock'))
  afterEach(() => vi.unstubAllEnvs())

  it('ALGORITHMS 를 그대로 넘긴다', () => {
    const s = setup()
    void s.connect().catch(() => undefined)
    expect(s.client.cfgs[0]?.algorithms).toBe(ALGORITHMS)
  })
})
