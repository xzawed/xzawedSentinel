import { EventEmitter } from 'node:events'
import { describe, expect, it } from 'vitest'
import { SentinelError } from '../src/errors.js'
import path from 'node:path'
import { createSsh2Adapter, openChannel, type ClientLike, type ConnectConfig, type Opened } from '../src/ssh/exec.js'
import { assemble } from '../src/wire/assemble.js'
import { vet } from '../src/policy/vet.js'
import { localPrincipal } from '../src/principal.js'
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
  return self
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
): Promise<Opened> =>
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
    // 라운드32 M4. 초판은 코드만 봤다 — `return` 을 지워도 microtask 가 거부하므로
    // 초록이었고, 그 사이 `connect()` 는 실제로 불렸다. **제목이 말하는 것을 단언한다.**
    expect(c.log).not.toContain('connect')
  })

  /**
   * **라운드32 M5 — 성공 뒤에 오는 정상 `close` 가 채널을 죽이면 안 된다.**
   *
   * ssh2 는 세션이 끝나면 `close` 를 낸다 — 그것은 **정상**이다. `succeed` 가
   * `settled` 를 세우지 않으면 그 `close` 가 `fail()` 로 들어가 `client.destroy()` 를
   * 부르고, 그때 `collectChannel` 은 아직 읽는 중이다. 초판 테스트는 `ready` 뒤에
   * 아무 이벤트도 안 냈기 때문에 `settled = true` 를 지워도 전부 초록이었다(실측).
   */
  it('성공 뒤에 close 가 와도 채널을 죽이지 않는다', async () => {
    const c = fakeClient()
    const p = open(c, verifierWith({ kind: 'ok' }))
    c.fire('ready')
    await expect(p).resolves.toBeDefined()
    c.fire('close')
    c.fire('end')
    expect(c.log).not.toContain('destroy')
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

/**
 * **래치는 `exec` 콜백 안에서 걸려야 한다 — 그 뒤는 이미 늦다.**
 *
 * ssh2 의 파서는 한 소켓 읽기 안에서 `exec` 콜백을 부른 **뒤에도 동기로 계속 돌며**
 * exit-status 를 발화시킨다. `openChannel` 이 Promise 를 이행시켜도 기다리던 쪽은
 * 마이크로태스크 뒤에야 재개되므로, 그 사이에 리스너가 없으면 `exit` 은 영원히 사라지고
 * 정상 종료가 `exitCode: null` 로 감사에 남는다(통합 스위트가 산발적으로 빨갛던 자리).
 *
 * 아래 페이크가 그 순간을 그대로 재현한다 — `cb(...)` 반환 **직후 동기로** exit 을 쏜다.
 * 래치를 `await` 뒤로 옮기는 mutant 는 여기서 죽는다.
 */
function fakeClientWithSyncExit(code: number): Fake {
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
      const chan = new EventEmitter()
      ;(chan as unknown as { stderr: EventEmitter }).stderr = new EventEmitter()
      ;(chan as unknown as { close: () => void }).close = () => undefined
      cb(undefined, chan as unknown as ChannelLike)
      // ── 파서 루프가 같은 틱에서 계속 도는 지점 ──
      chan.emit('exit', code)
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
  return self
}

describe('openChannel — 종료 래치 부착 시점', () => {
  it('exec 콜백 직후 동기로 온 exit 을 래치가 잡는다', async () => {
    const c = fakeClientWithSyncExit(0)
    const p = open(c, verifierWith({ kind: 'ok' }))
    c.fire('ready')
    const opened = await p
    expect(opened.latch.seen, '래치가 exit 을 못 봤다 — 부착이 너무 늦다').toBe(true)
    expect(opened.latch.code).toBe(0)
  })

  it('0 이 아닌 종료 코드도 그대로 잡는다', async () => {
    const c = fakeClientWithSyncExit(42)
    const p = open(c, verifierWith({ kind: 'ok' }))
    c.fire('ready')
    expect((await p).latch.code).toBe(42)
  })

  it('exit 이 안 오면 래치는 비어 있다 (자기검증 — 항상 참을 내지 않는다)', async () => {
    const c = fakeClient()
    const p = open(c, verifierWith({ kind: 'ok' }))
    c.fire('ready')
    const opened = await p
    expect(opened.latch.seen).toBe(false)
    expect(opened.latch.code).toBeNull()
  })
})

/**
 * **라운드44 S44-04 — 오류 메시지가 운영자의 개인키 경로를 모델에게 준다.**
 *
 * `readFileSync` 실패를 `${String(e)}` 로 되싣으면 ENOENT 문구에 **전체 경로**가 들어간다.
 * 그리고 `errorToMcpResult` 는 `e.message` 를 그대로 텍스트로 만든다(상한만 건다) —
 * 즉 그 경로가 **모델 컨텍스트로 나간다.** 실측으로 재현했다:
 *
 *     message=identityFile 을 읽을 수 없다: Error: ENOENT: ... open 'C:\operators\secret-dir\id_...'
 *
 * 운영자에게 필요한 것은 **왜 못 읽었는가**(ENOENT/EACCES)이지 경로가 아니다 —
 * 경로는 자기 설정에 이미 있다.
 */
describe('identityFile 오류 메시지 — 경로를 흘리지 않는다 (S44-04)', () => {
  const SECRET = path.join('nowhere-secret-dir', 'id_ed25519_PRODUCTION')

  const failRead = async (): Promise<SentinelError> => {
    const adapter = createSsh2Adapter({
      store: { get: () => undefined, put: () => undefined, list: () => [] },
      tenantId: 'local',
    })
    const host = {
      config: {
        id: 'web1',
        hostname: '10.0.0.11',
        port: 22,
        user: 'deploy',
        auth: { kind: 'key' as const, identityFile: SECRET },
        shellFamily: 'posix-sh' as const,
        maxOutputBytes: 1024,
        defaultTimeoutMs: 5_000,
      },
    } as never
    const op = assemble({ kind: 'exec', argv: ['df', '-h'] }, 'posix-sh')
    const vetted = vet(op, host, {
      principal: localPrincipal('local'),
      decision: 'allow',
      policyEpoch: 'p',
    })
    try {
      await adapter.exec(host, vetted, new AbortController().signal, { timeoutMs: 1_000 })
    } catch (e) {
      return e as SentinelError
    }
    throw new Error('던지지 않았다')
  }

  it('메시지에 identityFile 경로가 없다', async () => {
    const e = await failRead()
    expect(e.message).not.toContain('nowhere-secret-dir')
    expect(e.message).not.toContain('id_ed25519_PRODUCTION')
  })

  it('그래도 운영자가 원인을 알 수 있다 — errno 와 설정 키를 말한다', async () => {
    const e = await failRead()
    expect(e.code).toBe('SSH_CONNECT_FAILED')
    expect(e.message).toContain('ENOENT')
    expect(e.message).toContain('identityFile')
  })
})
