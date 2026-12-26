import { describe, expect, it } from 'vitest'
import { SentinelError } from '../src/errors.js'
import { ALGORITHMS } from '../src/ssh/client.js'
import { harvestHostKey } from '../src/ssh/harvest.js'
import { sha256Fingerprint } from '../src/ssh/key-blob.js'
import type { ClientLike, ConnectConfig } from '../src/ssh/exec.js'

const blobOf = (type: string, body = 'BODY'): Buffer => {
  const name = Buffer.from(type, 'utf8')
  const len = Buffer.alloc(4)
  len.writeUInt32BE(name.length, 0)
  return Buffer.concat([len, name, Buffer.from(body, 'utf8')])
}

/**
 * ssh2 를 흉내내는 페이크. `connect` 를 받으면 `hostVerifier` 를 부르고, 그것이 false 를
 * 돌려주므로 `error` 를 발화한다 — **실물이 하는 그대로다.**
 */
const fakeClient = (opts: {
  offer?: Buffer
  /** verifier 호출 없이 바로 끝나는 경우(연결 자체 실패). */
  event?: 'error' | 'close' | 'end'
  message?: string
}): { client: ClientLike; destroyed: () => number } => {
  const listeners = new Map<string, (...a: never[]) => void>()
  let destroys = 0
  const client: ClientLike = {
    on(event, listener) {
      listeners.set(event, listener)
      return client
    },
    connect(cfg: ConnectConfig) {
      queueMicrotask(() => {
        if (opts.offer !== undefined) cfg.hostVerifier(opts.offer)
        const ev = opts.event ?? 'error'
        const l = listeners.get(ev)
        if (l === undefined) return
        if (ev === 'error') (l as (e: Error) => void)(new Error(opts.message ?? '거부됨'))
        else l()
      })
      return client
    },
    exec: () => undefined,
    destroy() {
      destroys += 1
    },
    end: () => undefined,
  }
  return { client, destroyed: () => destroys }
}

const cfg = { host: '10.0.0.11', port: 22, username: 'deploy' }
const run = (client: ClientLike, signal = new AbortController().signal) =>
  harvestHostKey(client, cfg, { signal, timeoutMs: 5_000 })

describe('harvestHostKey — 연결은 실패해도 키는 얻는다 (B-89)', () => {
  it('제시된 키를 돌려준다 — 연결이 거부돼도', async () => {
    const blob = blobOf('ssh-ed25519')
    const { client } = fakeClient({ offer: blob })
    await expect(run(client)).resolves.toEqual({
      keyType: 'ssh-ed25519',
      fingerprint: sha256Fingerprint(blob),
      keyBlobBase64: blob.toString('base64'),
    })
  })

  /**
   * **키를 못 봤으면 성공이 아니다.** 호스트에 닿지도 못했는데 조용히 빈 값을 주면
   * 호출부가 그것을 저장할 수 있다. 여기서 던진다.
   */
  it('키를 못 봤으면 SSH_CONNECT_FAILED 다', async () => {
    const { client } = fakeClient({ message: '연결 거부' })
    await expect(run(client)).rejects.toThrow(SentinelError)
    await expect(run(fakeClient({ message: '연결 거부' }).client)).rejects.toMatchObject({
      code: 'SSH_CONNECT_FAILED',
    })
  })

  it('close·end 로 끝나도 매달리지 않는다', async () => {
    for (const event of ['close', 'end'] as const) {
      const { client } = fakeClient({ event })
      await expect(run(client)).rejects.toMatchObject({ code: 'SSH_CONNECT_FAILED' })
    }
  })

  it('키를 봤으면 close 로 끝나도 그 키를 준다', async () => {
    const blob = blobOf('ssh-rsa')
    const { client } = fakeClient({ offer: blob, event: 'close' })
    await expect(run(client)).resolves.toMatchObject({ keyType: 'ssh-rsa' })
  })

  /** 연결이 어떻게 끝나든 소켓을 놓지 않는다 — P2-08 과 같은 자리다. */
  it('어느 경로로 끝나든 client 를 정리한다', async () => {
    const a = fakeClient({ offer: blobOf('ssh-ed25519') })
    await run(a.client)
    expect(a.destroyed()).toBeGreaterThan(0)
    const b = fakeClient({ message: 'x' })
    await run(b.client).catch(() => undefined)
    expect(b.destroyed()).toBeGreaterThan(0)
  })

  it('이미 취소됐으면 연결하지 않는다', async () => {
    const ac = new AbortController()
    ac.abort()
    let connected = false
    const client: ClientLike = {
      on: () => client,
      connect: () => {
        connected = true
        return client
      },
      exec: () => undefined,
      destroy: () => undefined,
      end: () => undefined,
    }
    await expect(run(client, ac.signal)).rejects.toMatchObject({ code: 'ABORTED' })
    expect(connected).toBe(false)
  })
})

describe('수확 연결 — 공용 알고리즘만 제시한다 (B-165)', () => {
  it('ALGORITHMS 를 그대로 넘긴다 — 실행 때와 같은 것을 제시해야 등록한 키가 그대로 맞는다', async () => {
    const { client } = fakeClient({ offer: blobOf('ssh-ed25519') })
    let seen: ConnectConfig | undefined
    const connect = client.connect.bind(client)
    client.connect = (c) => {
      seen = c
      return connect(c)
    }
    await run(client)
    expect(seen?.algorithms).toBe(ALGORITHMS)
  })
})
