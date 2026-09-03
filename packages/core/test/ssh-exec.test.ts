import { EventEmitter } from 'node:events'
import { describe, expect, it } from 'vitest'
import { SentinelError } from '../src/errors.js'
import { openChannel, type ClientLike, type ConnectConfig } from '../src/ssh/exec.js'
import type { ChannelLike } from '../src/ssh/collect.js'
import type { HostVerifier, VerifyOutcome } from '../src/ssh/host-verifier.js'

/**
 * **R31-03 — connect 는 `ready` 와 `error` 만 듣고는 끝나지 않는다.**
 *
 * ssh2 의 소켓 핸들러를 실물로 확인했다(`node_modules/ssh2/lib/client.js:806-820`):
 *
 *     sock.on('end')   → clearTimeout(this._readyTimeout); this.emit('end')
 *     sock.on('close') → clearTimeout(this._readyTimeout); this.emit('close')
 *
 * **둘 다 `'error'` 를 내지 않고, 게다가 핸드셰이크 타임아웃을 지운다.** 서버가 greeting
 * 직후 소켓을 닫으면 `ready` 도 `error` 도 오지 않아 Promise 가 **영원히 대기**하고,
 * `client.destroy()` 도 안 불리며, `finally { client.end() }` 는 await 뒤라 도달조차 못 한다.
 * A단계는 호출마다 새 연결을 여므로 누수가 호출 수만큼 쌓인다.
 *
 * 그리고 `readyTimeout` 기본값은 20,000ms 이고 `opts.timeoutMs` 와 아무 관계가 없다
 * (`client.js:141-144`, 실물 확인).
 *
 * 그래서 connect 구간을 `openChannel` 로 분리해 **페이크 클라이언트로 단위 검증**한다.
 * 계획은 "어댑터 검증은 Task 13" 이라고 적었지만, 그것은 *실제 sshd 동작*에 대한 말이다 —
 * 여기 있는 것은 이벤트 배선 논리이고 그것은 sshd 없이도 틀릴 수 있다.
 */

type Fake = ClientLike & {
  readonly log: string[]
  readonly cfg: { current?: ConnectConfig }
  fire(event: string, ...args: unknown[]): void
  execCb?: (err: Error | undefined, ch: ChannelLike) => void
}

function fakeClient(over: { execFails?: string; execNeverCalls?: boolean } = {}): Fake {
  const em = new EventEmitter()
  const log: string[] = []
  const cfg: { current?: ConnectConfig } = {}
  const self = {
    on(event: string, listener: (...a: never[]) => void) {
      em.on(event, listener as (...a: unknown[]) => void)
      return self
    },
    connect(c: ConnectConfig) {
      log.push('connect')
      cfg.current = c
      return self
    },
    exec(cmd: string, cb: (err: Error | undefined, ch: ChannelLike) => void) {
      log.push(`exec:${cmd}`)
      if (over.execNeverCalls === true) return
      if (over.execFails !== undefined) cb(new Error(over.execFails), undefined as unknown as ChannelLike)
      else cb(undefined, { on: () => undefined, close: () => undefined, stderr: { on: () => undefined } })
    },
    destroy() {
      log.push('destroy')
    },
    end() {
      log.push('end')
    },
    fire(event: string, ...args: unknown[]) {
      em.emit(event, ...args)
    },
    log,
    cfg,
  }
  return self as unknown as Fake
}

const verifierWith = (o: VerifyOutcome | undefined): HostVerifier => ({
  verify: () => o?.kind === 'ok',
  outcome: () => o,
})

const cfg = (): ConnectConfig => ({
  host: '10.0.0.11',
  port: 22,
  username: 'deploy',
  hostVerifier: () => true,
})

const open = (
  client: ClientLike,
  v: HostVerifier,
  over: { signal?: AbortSignal; timeoutMs?: number } = {},
): Promise<ChannelLike> =>
  openChannel(client, cfg(), v, "'df' '-h'", {
    signal: over.signal ?? new AbortController().signal,
    timeoutMs: over.timeoutMs ?? 5_000,
  })

const codeOf = async (p: Promise<unknown>): Promise<string> => {
  try {
    await p
  } catch (e) {
    expect(e).toBeInstanceOf(SentinelError)
    return (e as SentinelError).code
  }
  throw new Error('거부되지 않았다')
}

describe('openChannel — 정상 경로', () => {
  it('ready 뒤 exec 이 성공하면 채널을 돌려준다', async () => {
    const c = fakeClient()
    const p = open(c, verifierWith({ kind: 'ok' }))
    c.fire('ready')
    await expect(p).resolves.toBeDefined()
    expect(c.log).toContain("exec:'df' '-h'")
    expect(c.log).not.toContain('destroy') // 성공 경로에서 죽이지 않는다
  })

  it('와이어를 재조립하지 않고 그대로 보낸다 (불변조건 8)', async () => {
    const c = fakeClient()
    const p = open(c, verifierWith({ kind: 'ok' }))
    c.fire('ready')
    await p
    expect(c.log.filter((l) => l.startsWith('exec:'))).toEqual(["exec:'df' '-h'"])
  })

  it('핸드셰이크 타임아웃을 우리 timeoutMs 로 넘긴다', async () => {
    // ssh2 기본 readyTimeout 은 20,000ms 이고 우리 상한과 무관하다(실물 확인).
    const c = fakeClient()
    const p = open(c, verifierWith({ kind: 'ok' }), { timeoutMs: 1234 })
    c.fire('ready')
    await p
    expect(c.cfg.current?.readyTimeout).toBe(1234)
  })
})

describe('openChannel — R31-03: 소켓이 조용히 닫혀도 끝난다', () => {
  it.each(['close', 'end'])('%s 만 오고 error 가 없어도 거부한다', async (ev) => {
    const c = fakeClient()
    const p = open(c, verifierWith(undefined))
    c.fire(ev)
    expect(await codeOf(p)).toBe('SSH_CONNECT_FAILED')
    expect(c.log).toContain('destroy') // 자원을 반드시 정리한다
  })

  it('ready 전에 abort 되면 거부하고 정리한다', async () => {
    const c = fakeClient()
    const ac = new AbortController()
    const p = open(c, verifierWith(undefined), { signal: ac.signal })
    ac.abort()
    expect(await codeOf(p)).toBe('ABORTED')
    expect(c.log).toContain('destroy')
  })

  it('이미 abort 된 signal 이면 연결을 시도하지 않는다', async () => {
    const c = fakeClient()
    const ac = new AbortController()
    ac.abort()
    expect(await codeOf(open(c, verifierWith(undefined), { signal: ac.signal }))).toBe('ABORTED')
  })

  it('exec 이 실패하면 거부하고 정리한다', async () => {
    const c = fakeClient({ execFails: 'no channel' })
    const p = open(c, verifierWith({ kind: 'ok' }))
    c.fire('ready')
    expect(await codeOf(p)).toBe('SSH_CONNECT_FAILED')
    expect(c.log).toContain('destroy')
  })

  it('결말이 난 뒤 늦게 온 이벤트가 두 번째 결말을 만들지 않는다', async () => {
    const c = fakeClient()
    const p = open(c, verifierWith(undefined))
    c.fire('close')
    await codeOf(p)
    const before = c.log.filter((l) => l === 'destroy').length
    c.fire('error', new Error('late'))
    c.fire('end')
    expect(c.log.filter((l) => l === 'destroy').length).toBe(before)
  })
})

describe('openChannel — 호스트키 판정을 오류 코드로 옮긴다', () => {
  it('미등록은 HOST_KEY_UNKNOWN 이고 지문을 싣는다', async () => {
    const c = fakeClient()
    const p = open(c, verifierWith({ kind: 'unknown', keyType: 'ssh-ed25519', fingerprint: 'SHA256:aaa' }))
    c.fire('error', new Error('handshake failed'))
    try {
      await p
      expect.unreachable('거부되지 않았다')
    } catch (e) {
      const err = e as SentinelError
      expect(err.code).toBe('HOST_KEY_UNKNOWN')
      expect(err.message).toContain('SHA256:aaa')
      expect(err.message).toContain('trust add') // 운영자가 할 일을 말한다
    }
  })

  it('불일치는 HOST_KEY_MISMATCH 이고 자동 갱신하지 않는다고 말한다', async () => {
    const c = fakeClient()
    const p = open(
      c,
      verifierWith({ kind: 'mismatch', keyType: 'ssh-rsa', fingerprint: 'SHA256:new', knownFingerprint: 'SHA256:old' }),
    )
    c.fire('error', new Error('handshake failed'))
    try {
      await p
      expect.unreachable('거부되지 않았다')
    } catch (e) {
      const err = e as SentinelError
      expect(err.code).toBe('HOST_KEY_MISMATCH')
      expect(err.detail).toMatchObject({ known: 'SHA256:old', offered: 'SHA256:new' })
    }
  })

  /**
   * **P2-05 — 저장소 오류를 미등록과 섞지 않는다.**
   *
   * 운영자에게 시킬 조치가 다르다. `trust add` 를 시키면 손상된 파일 위에 덮어써
   * **남아 있던 키까지 잃는다.** 코드는 같아도 메시지가 달라야 한다.
   */
  it('저장소 오류는 등록을 시키지 않는다', async () => {
    const c = fakeClient()
    const p = open(c, verifierWith({ kind: 'store-unavailable', detail: 'EACCES' }))
    c.fire('error', new Error('handshake failed'))
    try {
      await p
      expect.unreachable('거부되지 않았다')
    } catch (e) {
      const err = e as SentinelError
      expect(err.code).toBe('HOST_KEY_UNKNOWN')
      expect(err.message).not.toContain('trust add')
      expect(err.message).toContain('EACCES')
    }
  })

  it('호스트키와 무관한 오류는 SSH_CONNECT_FAILED 다', async () => {
    const c = fakeClient()
    const p = open(c, verifierWith(undefined))
    c.fire('error', new Error('ECONNREFUSED'))
    expect(await codeOf(p)).toBe('SSH_CONNECT_FAILED')
  })

  it('malformed 키도 SSH_CONNECT_FAILED 로 떨어지지 않고 구분된다', async () => {
    const c = fakeClient()
    const p = open(c, verifierWith({ kind: 'malformed' }))
    c.fire('error', new Error('handshake failed'))
    expect(await codeOf(p)).toBe('HOST_KEY_UNKNOWN')
  })
})
