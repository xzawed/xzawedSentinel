import { getEventListeners } from 'node:events'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SentinelError } from '../src/errors.js'
import type { ResolvedHost } from '../src/inventory/types.js'
import { ALGORITHMS } from '../src/ssh/client.js'
import { connectReady, type ReadyClientLike } from '../src/ssh/connect.js'
import { connectReason } from '../src/ssh/connect-reason.js'
import type { ConnectConfig } from '../src/ssh/exec.js'
import { createMemoryTrustStore } from '../src/ssh/trust-store.js'

/**
 * **터널과 전송이 같이 쓰는 "준비될 때까지" 의 배선.** 실제 sshd 가 아니라 **이벤트의 순서**를 본다 — ssh2 는
 * 소켓이 조용히 닫히면 `'error'` 를 내지 않고, `connect` 는 설정 오류를 동기로 던진다. 진짜 서버에 붙는 시험은
 * `tunnel-real.test.ts` 와 `sftp-adapter.test.ts` 다.
 */

const HOST = Object.freeze({
  id: 'db1',
  config: Object.freeze({ id: 'db1', hostname: '10.0.0.11', port: 22, user: 'deploy', auth: { kind: 'agent' as const } }),
  inventoryEpoch: 'i1',
}) as unknown as ResolvedHost

const keyBlob = (last: number): Buffer =>
  Buffer.concat([Buffer.from([0, 0, 0, 11]), Buffer.from('ssh-ed25519'), Buffer.from([0, 0, 0, 4, 1, 2, 3, last])])
const KEY = keyBlob(4)

type Fake = ReadyClientLike & {
  cfgs: ConnectConfig[]
  destroys: number
  fire: (event: string, arg?: Error) => void
}
const fakeClient = (onConnect: () => void = () => undefined): Fake => {
  const listeners = new Map<string, ((...a: never[]) => void)[]>()
  const self: Fake = {
    cfgs: [],
    destroys: 0,
    fire: (event, arg) => {
      const heard = listeners.get(event) ?? []
      // 진짜 `EventEmitter` 처럼 군다 — 듣는 이 없는 `'error'` 는 던진다.
      if (event === 'error' && heard.length === 0) throw arg ?? new Error('듣는 이가 없다')
      for (const l of heard) (l as (e?: Error) => void)(arg)
    },
    on: (event, cb) => void listeners.set(event, [...(listeners.get(event) ?? []), cb]),
    connect: (cfg) => {
      self.cfgs.push(cfg)
      onConnect()
    },
    destroy: () => void (self.destroys += 1),
    end: () => undefined,
  }
  return self
}

const storeWithKey = () => {
  const store = createMemoryTrustStore()
  store.put('local', {
    hostId: 'db1', hostname: '10.0.0.11', port: 22, keyType: 'ssh-ed25519', keyBlobBase64: KEY.toString('base64'),
    addedAt: '2026-09-11T00:00:00.000Z', addedBy: 'test',
  })
  return store
}

const start = (client: Fake, over: { signal?: AbortSignal; store?: ReturnType<typeof createMemoryTrustStore> } = {}) => {
  const p = connectReady(() => client, HOST, { store: over.store ?? createMemoryTrustStore(), tenantId: 'local' }, {
    signal: over.signal ?? new AbortController().signal,
    timeoutMs: 4_321,
  })
  p.catch(() => undefined)
  return p
}
const verifierOf = (client: Fake): ((key: Buffer) => boolean) => {
  const verify = client.cfgs[0]?.hostVerifier
  if (verify === undefined) throw new Error('hostVerifier 가 없다 — 무검증 연결이다')
  return verify
}

beforeEach(() => vi.stubEnv('SSH_AUTH_SOCK', 'agent.sock'))
afterEach(() => vi.unstubAllEnvs())

describe('connectReady — 무엇으로 연결하는가', () => {
  it('호스트키 검증자 · 공용 알고리즘 · 시한 · 인증을 싣는다', () => {
    const client = fakeClient()
    void start(client)
    expect(client.cfgs).toHaveLength(1)
    expect(client.cfgs[0]).toMatchObject({
      host: '10.0.0.11', port: 22, username: 'deploy', readyTimeout: 4_321, agent: 'agent.sock',
    })
    expect(client.cfgs[0]?.algorithms).toBe(ALGORITHMS)
    expect(typeof client.cfgs[0]?.hostVerifier).toBe('function')
  })

  it('인증 재료가 없으면 클라이언트를 만들기도 전에 거부한다', async () => {
    vi.stubEnv('SSH_AUTH_SOCK', '')
    const makeClient = vi.fn(() => fakeClient())
    const attempt = async (): Promise<unknown> =>
      connectReady(makeClient, HOST, { store: createMemoryTrustStore(), tenantId: 'local' }, {
        signal: new AbortController().signal, timeoutMs: 1_000,
      })
    await expect(attempt()).rejects.toMatchObject({ code: 'SSH_CONNECT_FAILED' })
    expect(makeClient).not.toHaveBeenCalled()
  })

  it('이미 취소된 요청은 connect 를 부르지 않는다', async () => {
    const client = fakeClient()
    await expect(start(client, { signal: AbortSignal.abort() })).rejects.toMatchObject({ code: 'ABORTED' })
    expect(client.cfgs).toHaveLength(0)
  })
})

describe('connectReady — ready 전의 실패는 전부 거부이고 정리한다', () => {
  it('미등록 키는 HOST_KEY_UNKNOWN 이고 연결을 부순다', async () => {
    const client = fakeClient()
    const p = start(client)
    expect(verifierOf(client)(KEY)).toBe(false)
    client.fire('error', new Error('Host denied (verification failed)'))
    await expect(p).rejects.toMatchObject({ code: 'HOST_KEY_UNKNOWN' })
    expect(client.destroys).toBe(1)
  })

  it.each(['close', 'end'])('오류 없이 %s 만 와도 매달리지 않는다', { timeout: 1_000 }, async (event) => {
    const client = fakeClient()
    const p = start(client)
    client.fire(event)
    await expect(p).rejects.toMatchObject({ code: 'SSH_CONNECT_FAILED', message: connectReason(undefined) })
    expect(client.destroys).toBe(1)
  })

  it('까닭은 우리 문장이고 라이브러리 원문은 detail.why 에만 있다 (F95)', async () => {
    const client = fakeClient()
    const p = start(client)
    const raw = Object.assign(new Error('connect ECONNREFUSED 10.0.0.11:22'), { code: 'ECONNREFUSED', level: 'client-socket' })
    client.fire('error', raw)
    const e = await p.catch((x: unknown) => x as SentinelError)
    expect(e).toMatchObject({ code: 'SSH_CONNECT_FAILED', message: connectReason(raw), detail: { why: raw.message } })
    expect((e as SentinelError).message).toContain('ECONNREFUSED')
    expect((e as SentinelError).message).not.toContain('10.0.0.11')
  })

  it.each([
    ['ssh2 의 설정 오류', new Error('Invalid username'), 'SSH_CONNECT_FAILED', 'Invalid username'],
    ['우리 오류는 코드를 지킨다', new SentinelError('INTERNAL', '채널 표가 없다'), 'INTERNAL', undefined],
  ])('connect 가 동기로 던져도 거부하고 정리한다 — %s', async (_label, thrown, code, why) => {
    const client = fakeClient(() => {
      throw thrown
    })
    const ac = new AbortController()
    const e = await start(client, { signal: ac.signal }).catch((x: unknown) => x as SentinelError)
    expect(e).toMatchObject({ code })
    expect((e as SentinelError).detail?.['why']).toBe(why)
    expect(client.destroys).toBe(1)
    expect(getEventListeners(ac.signal, 'abort')).toHaveLength(0)
  })

  it('연결 중에 취소하면 ABORTED 이고 연결을 부순다', async () => {
    const client = fakeClient()
    const ac = new AbortController()
    const p = start(client, { signal: ac.signal })
    ac.abort()
    await expect(p).rejects.toMatchObject({ code: 'ABORTED' })
    expect(client.destroys).toBe(1)
  })

  it('verifier 는 연결마다 새것이다 — 앞 연결의 결말을 뒤가 읽지 않는다', async () => {
    const first = fakeClient()
    const p1 = start(first)
    verifierOf(first)(KEY)
    first.fire('close')
    await expect(p1).rejects.toMatchObject({ code: 'HOST_KEY_UNKNOWN' })

    const second = fakeClient()
    const p2 = start(second)
    second.fire('close')
    await expect(p2).rejects.toMatchObject({ code: 'SSH_CONNECT_FAILED' })
  })
})

describe('connectReady — ready 뒤', () => {
  const readied = async () => {
    const client = fakeClient()
    const ac = new AbortController()
    const p = start(client, { store: storeWithKey(), signal: ac.signal })
    expect(verifierOf(client)(KEY)).toBe(true)
    client.fire('ready')
    return { client, ac, ready: await p }
  }

  it('클라이언트를 돌려주고 취소 리스너를 남기지 않는다', async () => {
    const { client, ac, ready } = await readied()
    expect(ready.client).toBe(client)
    expect(ready.hostKeyRefusal()).toBeUndefined()
    expect(getEventListeners(ac.signal, 'abort')).toHaveLength(0)
    expect(client.destroys).toBe(0)
  })

  it('늦은 error 는 프로세스를 죽이지 않고 연결을 끊는다', async () => {
    const { client } = await readied()
    expect(() => client.fire('error', new Error('ECONNRESET'))).not.toThrow()
    expect(client.destroys).toBe(1)
  })

  it('키 재협상에서 다른 키가 오면 hostKeyRefusal 이 그것을 말한다', async () => {
    const { client, ready } = await readied()
    expect(verifierOf(client)(keyBlob(5))).toBe(false)
    expect(ready.hostKeyRefusal()).toMatchObject({ code: 'HOST_KEY_MISMATCH' })
  })
})
