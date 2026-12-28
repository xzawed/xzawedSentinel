import { createServer, type AddressInfo, type Socket } from 'node:net'
import ssh2 from 'ssh2'
import { afterEach, describe, expect, it } from 'vitest'
import { SentinelError } from '../src/errors.js'
import { connectReason } from '../src/ssh/connect-reason.js'
import { createClient } from '../src/ssh/client.js'
import { openChannel, type ClientLike } from '../src/ssh/exec.js'
import { harvestHostKey } from '../src/ssh/harvest.js'

/**
 * **왜 못 붙었는지 말한다 (B-194).** 전부 「연결이 실패했다 (UNKNOWN)」 이면 모델은 되풀이하고, 되풀이는 운영자의
 * 주소를 차단시킨다. 문장은 고정이다 — 라이브러리와 원격이 고른 글자는 `detail.why` 로만 간다(B-139).
 */
const err = (over: object, message = 'canary 10.9.8.7'): Error => Object.assign(new Error(message), over)

describe('connectReason — 갈래마다 할 일이 다르다', () => {
  const cases: readonly (readonly [string, Error | undefined, RegExp])[] = [
    ['로그인 거부', err({ level: 'client-authentication' }), /로그인.*거부.*되풀이/],
    ['에이전트', err({ level: 'agent', code: 'ENOENT' }), /에이전트.*ENOENT.*env/],
    ['시한', err({ level: 'client-timeout' }), /시한.*주소.*서버가 느리/],
    ['협상', err({ level: 'handshake' }), /협상.*알고리즘.*깨졌다/],
    ['SSH 가 아닌 것', err({ level: 'protocol' }), /협상/],
    ['거절된 포트', err({ level: 'client-socket', code: 'ECONNREFUSED' }), /ECONNREFUSED.*포트/],
    ['없는 이름', err({ level: 'client-socket', code: 'ENOTFOUND' }), /ENOTFOUND.*주소/],
    ['로그인 전에 끊김', undefined, /끊었다.*동시 연결/],
    ['인사 전에 끊김', err({ level: 'protocol' }, 'Connection lost before handshake'), /끊었다.*동시 연결/],
    ['리셋', err({ level: 'client-socket', code: 'ECONNRESET' }), /끊었다.*동시 연결/],
    ['서버의 DISCONNECT', err({ code: 2 }), /끊었다.*동시 연결/],
  ]
  it.each(cases)('%s', (_n, e, want) => {
    expect(connectReason(e)).toMatch(want)
    expect(connectReason(e)).not.toContain('canary')
  })
  it('키를 건너뛴 표는 로그인 실패의 문장만 바꾼다 (B-214)', () => {
    for (const over of [{ level: 'client-timeout' }, { level: 'agent', code: 'ENOENT' }, { level: 'client-socket', code: 'ECONNRESET' }]) {
      for (const sha1KeySkipped of ['all', 'some']) expect(connectReason(err({ ...over, sha1KeySkipped }))).toBe(connectReason(err(over)))
    }
  })
  it('모르는 오류도 원문을 싣지 않는다 — errno 모양이 아니면 코드도 버린다', () => {
    for (const code of ['canary x', 'E\nX', 'X'.repeat(99), 7, undefined]) {
      expect(connectReason(err({ level: 'canary', code }))).not.toMatch(/canary|\n|XXXX/)
    }
  })
})

describe('실물 ssh2 가 내는 오류가 그 갈래로 간다', () => {
  const cleanups: (() => void)[] = []
  afterEach(() => cleanups.splice(0).forEach((f) => f()))
  const listen = async (onSocket: (s: Socket) => void): Promise<number> => {
    const s = createServer((c) => {
      c.on('error', () => undefined)
      cleanups.push(() => void c.destroy())
      onSocket(c)
    })
    await new Promise<void>((r) => void s.listen(0, '127.0.0.1', () => r()))
    cleanups.push(() => void s.close())
    return (s.address() as AddressInfo).port
  }
  const harvest = (port: number, timeoutMs = 3_000): Promise<unknown> =>
    harvestHostKey(createClient(), { host: '127.0.0.1', port, username: 'u' }, { signal: new AbortController().signal, timeoutMs })
      .then(() => undefined, (e: unknown) => e)

  /** 우리 시한이 ssh2 의 것과 같은 때에 먼저 울린다 — 다른 문장이면 까닭은 영영 안 나간다. */
  it('실행의 시한도 같은 문장이다', async () => {
    const port = await listen(() => undefined)
    const e: unknown = await openChannel(
      createClient(),
      { host: '127.0.0.1', port, username: 'u', hostVerifier: () => false },
      { verify: () => false, outcome: () => undefined },
      'id',
      { signal: new AbortController().signal, timeoutMs: 200 },
    ).catch((x: unknown) => x)
    expect(e).toMatchObject({ code: 'SSH_CONNECT_FAILED', message: connectReason(err({ level: 'client-timeout' })) })
  })

  it('해석할 수 없는 키를 받은 trust add 는 연결을 탓하지 않는다', async () => {
    const on: Record<string, (e: Error) => void> = {}
    const client = {
      on: (ev: string, cb: (e: Error) => void) => ((on[ev] = cb), client),
      connect: (cfg: { hostVerifier: (k: Buffer) => boolean }) => {
        cfg.hostVerifier(Buffer.from([0, 0, 0, 1, 7]))
        on['error']?.(err({ level: 'handshake' }, 'Host denied (verification failed)'))
      },
      destroy: () => undefined,
    }
    const e: unknown = await harvestHostKey(
      client as unknown as ClientLike,
      { host: 'h', port: 1, username: 'u' },
      { signal: new AbortController().signal, timeoutMs: 1_000 },
    ).catch((x: unknown) => x)
    expect(e).toMatchObject({ code: 'HOST_KEY_MALFORMED', message: '호스트가 해석할 수 없는 키를 제시했다' })
  })

  it.each([
    ['말없이 닫는 서버', (c: Socket): void => void c.end(), /끊었다/],
    ['한도를 말하고 닫는 서버', (c: Socket): void => void c.end('Exceeded MaxStartups canary\r\n'), /끊었다/],
    ['대답하지 않는 서버', (): void => undefined, /시한/],
    ['함께 쓸 알고리즘이 없는 서버', undefined, /협상/],
  ] as const)('trust add 도 까닭을 말한다 — %s', async (_n, onSocket, want) => {
    let port: number
    if (onSocket === undefined) {
      const s = new ssh2.Server(
        { hostKeys: [ssh2.utils.generateKeyPairSync('ecdsa', { bits: 256 }).private], algorithms: { kex: ['diffie-hellman-group1-sha1'] } },
        (c) => void c.on('error', () => undefined),
      )
      await new Promise<void>((r) => s.listen(0, '127.0.0.1', () => r()))
      cleanups.push(() => void s.close())
      port = (s.address() as AddressInfo).port
    } else port = await listen(onSocket)
    const e = (await harvest(port, onSocket !== undefined && onSocket.length === 0 ? 300 : 3_000)) as SentinelError
    expect(e).toMatchObject({ code: 'SSH_CONNECT_FAILED' })
    expect(e.message).toMatch(want)
    // 원문은 오류가 있었을 때만 있고, 운영자에게 간다.
    expect(typeof e.detail?.['why']).toBe('string')
    expect(e.message).not.toContain('canary')
  })
})
