import { EventEmitter } from 'node:events'
import { describe, expect, it, vi } from 'vitest'
import { SentinelError } from '../src/errors.js'
import path from 'node:path'
import { ALGORITHMS } from '../src/ssh/client.js'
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

describe('openChannel — 명령을 보낸 뒤 (B-167 · B-184)', () => {
  it('ready 가 되풀이돼도 exec 은 한 번이다 — 승인 한 번에 실행도 한 번', async () => {
    const c = fakeClient()
    const p = open(c, verifierWith({ kind: 'ok' }))
    for (let i = 0; i < 3; i += 1) c.fire('ready')
    await p
    expect(c.log.filter((l) => l.startsWith('exec:'))).toHaveLength(1)
  })

  it('답을 못 받은 채 되풀이된 ready 도 다시 보내지 않는다', async () => {
    const c = fakeClient({ execNeverCalls: true })
    const p = open(c, verifierWith({ kind: 'ok' }))
    c.fire('ready')
    c.fire('ready')
    c.fire('close')
    const e = await p.catch((x: unknown) => x as Error)
    expect(e).toMatchObject({ message: expect.stringContaining('실행됐을 수 있다') as string })
    expect((e as Error).message, '준비는 끝나 있었다').not.toContain('로그인이 끝나기 전')
    expect(c.log.filter((l) => l.startsWith('exec:'))).toHaveLength(1)
  })

  it('보낸 뒤 호스트키가 바뀌어 실패해도 실행됐을 수 있다고 말한다', async () => {
    const c = fakeClient({ execNeverCalls: true })
    const v = { kind: 'ok' } as VerifyOutcome
    let now: VerifyOutcome = v
    const p = open(c, { verify: () => true, outcome: () => now })
    c.fire('ready')
    now = { kind: 'mismatch', keyType: 't', fingerprint: 'new', knownFingerprint: 'old' }
    c.fire('close')
    await expect(p).rejects.toMatchObject({
      code: 'HOST_KEY_MISMATCH',
      detail: { offered: 'new' },
      message: expect.stringContaining('실행됐을 수 있다') as string,
    })
  })

  /** 설정이 틀리면 ssh2 는 이벤트가 아니라 **동기로** 던진다. 다른 실패와 같은 길로 정리돼야 한다. */
  it('connect 가 동기로 던져도 코드를 갖고 실패하고 시계와 클라이언트를 남기지 않는다', async () => {
    vi.useFakeTimers()
    try {
      const c = fakeClient()
      c.connect = () => {
        throw new Error('Invalid something /secret/path')
      }
      const e = await open(c, verifierWith(undefined)).catch((x: unknown) => x)
      expect(e).toMatchObject({ code: 'SSH_CONNECT_FAILED', detail: { why: 'Invalid something /secret/path' } })
      expect((e as Error).message).not.toContain('/secret/path')
      expect(c.log).toEqual(['destroy'])
      expect(vi.getTimerCount()).toBe(0)
    } finally {
      vi.useRealTimers()
    }
  })

  it('이미 포기한 연결이 뒤늦게 ready 가 돼도 보내지 않는다', async () => {
    const c = fakeClient()
    const ac = new AbortController()
    const p = open(c, verifierWith({ kind: 'ok' }), { signal: ac.signal })
    ac.abort()
    await expect(p).rejects.toMatchObject({ code: 'ABORTED' })
    c.fire('ready')
    expect(c.log.filter((l) => l.startsWith('exec:'))).toEqual([])
  })

  /** 안 풀면 끝난 호출이 `timeoutMs`(최대 10분) 동안 프로세스를 붙잡는다. */
  it.each(['ready', 'close'])('%s 로 결말이 나면 시한 타이머를 푼다', async (ev) => {
    vi.useFakeTimers()
    try {
      const c = fakeClient()
      const p = open(c, verifierWith({ kind: 'ok' })).catch(() => undefined)
      expect(vi.getTimerCount()).toBe(1)
      c.fire(ev)
      await p
      expect(vi.getTimerCount()).toBe(0)
    } finally {
      vi.useRealTimers()
    }
  })

  it('보내기 전의 실패는 실행을 말하지 않는다', async () => {
    const c = fakeClient()
    const p = open(c, verifierWith({ kind: 'ok' }))
    c.fire('close')
    await expect(p).rejects.toMatchObject({ message: expect.not.stringContaining('실행됐을') as string })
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
      expect(err.message).toContain('trust add') // 운영자가 할 일을 말한다
      /**
       * **지문은 `detail` 로 옮겼다 (B-139).** 문안은 모델 컨텍스트로 나가는 마지막
       * 표면이고, 지문이 필요한 것은 운영자다(모델은 `trust add` 를 할 수 없다).
       * **버린 것이 아니라 자리를 옮긴 것**이므로 양쪽을 다 단언한다.
       */
      expect(err.message, '지문이 아직 모델 문안에 있다').not.toContain('SHA256:aaa')
      expect(err.detail?.['fingerprint'], '지문이 아무 데도 안 남았다').toBe('SHA256:aaa')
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
  it('저장소 오류는 등록을 시키지 않고, 제 코드를 갖는다', async () => {
    const c = fakeClient()
    const p = open(c, verifierWith({ kind: 'store-unavailable', detail: 'EACCES: open /s/t.json' }))
    c.fire('error', new Error('handshake failed'))
    try {
      await p
      expect.unreachable('거부되지 않았다')
    } catch (e) {
      const err = e as SentinelError
      expect(err.code, '미등록과 같은 코드였다 — 자동화는 코드를 본다').toBe('TRUST_STORE_UNREADABLE')
      expect(err.message).not.toContain('trust add')
    }
  })

  /**
   * **B-139 부류가 이 자리에 살아 있었다 (라운드79).**
   *
   * 초판은 `String(e)` 를 **모델이 보는 `message` 에** 박고 `detail` 을 비워 뒀다.
   * 같은 파일의 주석이 "모델에게 가는 것은 message 뿐" 이라고 적은 바로 아래였다.
   * 그리고 **이전 테스트가 그것을 고정하고 있었다** — `toContain('EACCES')`.
   * 오라클이 취약점을 정상 동작으로 잠근 여섯 번째 사례다.
   *
   * `open` 단계 fs 오류는 **경로를 싣는다**(실측: `EBUSY … open 'C:pagefile.sys'`).
   */
  it('라이브러리 원문은 문안이 아니라 why 로 간다', async () => {
    const c = fakeClient()
    const p = open(c, verifierWith({ kind: 'store-unavailable', detail: 'EACCES: open /s/t.json' }))
    c.fire('error', new Error('handshake failed'))
    try {
      await p
      expect.unreachable('거부되지 않았다')
    } catch (e) {
      const err = e as SentinelError
      expect(err.message, '모델 문안에 원문이 실렸다').not.toContain('EACCES')
      expect(err.message, '모델 문안에 경로가 실렸다').not.toContain('/s/t.json')
      expect(err.detail?.why, '운영자가 받을 진단이 비었다').toBe('EACCES: open /s/t.json')
    }
  })

  it('호스트키와 무관한 오류는 SSH_CONNECT_FAILED 다', async () => {
    const c = fakeClient()
    const p = open(c, verifierWith(undefined))
    c.fire('error', new Error('ECONNREFUSED'))
    expect(await codeOf(p)).toBe('SSH_CONNECT_FAILED')
  })

  it('malformed 키는 연결 실패도 미등록도 아닌 제 코드다', async () => {
    const c = fakeClient()
    const p = open(c, verifierWith({ kind: 'malformed' }))
    c.fire('error', new Error('handshake failed'))
    // SSH_CONNECT_FAILED 면 "에이전트·주소·방화벽을 고쳐라" 가 되는데, 알 수 없는
    // 바이트를 제시한 것은 **중간자일 수 있다.** HOST_KEY_UNKNOWN 이면 trust add 를
    // 시키는데 그 키는 harvest 가 다시 거부한다. 둘 다 사람을 잘못 이끈다.
    expect(await codeOf(p)).toBe('HOST_KEY_MALFORMED')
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

/**
 * **모델에게 가는 문안은 코드화한다 (B-139 · 라운드73 D2-1, 라운드74 재판정).**
 *
 * ⚠ **백로그의 원래 서술이 틀렸다 — 실측으로 반증했다.** "설정에만 있는 값이 샌다" 로
 * 적혀 있었는데, `ssh_list_hosts` 가 **같은 hostname·port·user 를 이미 모델에게 준다**
 * (등록된 툴이고 의도된 표면이다). 그러므로 비밀 누설이 아니다.
 *
 * 살아 있는 문제는 **다른 둘**이다:
 *
 * ① `err.message` 는 ssh2·libuv 가 만든 **경계 없는 문자열**이고 그것이 모델 컨텍스트로
 *    그대로 들어간다. 오늘은 `getaddrinfo EAI_AGAIN <host>` 지만 내일 무엇이 들어올지는
 *    라이브러리가 정한다. `forMessage` 는 길이·제어문자만 막고 **내용은 못 막는다.**
 * ② 운영자는 **아무것도 못 본다** — 연결 실패는 사람이 고쳐야 하는 일인데도 그렇다.
 *
 * 그래서 `identityFile` 이 이미 하는 것과 **같은 모양**으로 바꾼다: 모델에게는 errno
 * **분류**를, 원문은 `detail.why` 로 옮겨 운영자 stderr 가 받는다.
 *
 * ⚠ **픽스처에 주소를 반드시 넣는다.** 주소 없는 오류로 시험하면 `+ err.message` 를
 * 되살린 mutant 가 **살아남는다**(라운드74 Q4 가 지목한 실패 모드).
 */
describe('연결 실패 문안 — 모델에게는 분류만 (B-139)', () => {
  const CANARY = 'leak-canary.invalid:2222'

  /** 주소를 담은 진짜 모양의 오류 — libuv 가 만드는 것과 같은 형태다. */
  const addrError = (code: string): NodeJS.ErrnoException => {
    const e = new Error(`getaddrinfo ${code} ${CANARY}`) as NodeJS.ErrnoException
    e.code = code
    return e
  }

  it('connect 오류의 원문이 모델 문안에 실리지 않는다', async () => {
    const c = fakeClient()
    const p = open(c, verifierWith({ kind: 'ok' }))
    c.fire('error', addrError('EAI_AGAIN'))
    const err = await p.then(() => undefined, (e: unknown) => e as SentinelError)
    expect(err?.code).toBe('SSH_CONNECT_FAILED')
    expect(err?.message, '라이브러리 원문이 모델 문안에 그대로 실린다').not.toContain(CANARY)
    expect(err?.message, 'errno 분류를 안 말한다 — 운영자도 모델도 뭘 할지 모른다').toContain('EAI_AGAIN')
  })

  /** **원문은 버리지 않는다** — 운영자에게는 그것이 필요하다. */
  it('원문은 detail.why 로 남는다 — 운영자 통로가 그것을 싣는다', async () => {
    const c = fakeClient()
    const p = open(c, verifierWith({ kind: 'ok' }))
    c.fire('error', addrError('ECONNREFUSED'))
    const err = await p.then(() => undefined, (e: unknown) => e as SentinelError)
    expect(String(err?.detail?.['why']), '원문이 아무 데도 안 남는다 — 운영자가 더 눈멀었다').toContain(CANARY)
  })

  it('명령을 보낸 뒤에 끊긴 것을 못 붙었다고 말하지 않는다 (B-194)', async () => {
    const c = fakeClient({ execNeverCalls: true })
    const p = open(c, verifierWith({ kind: 'ok' }))
    c.fire('ready')
    c.fire('error', addrError('ECONNRESET'))
    const err = await p.then(() => undefined, (e: unknown) => e as SentinelError)
    expect(err?.message).toMatch(/^연결이 끊겼다 \(ECONNRESET\).*실행됐을 수 있다/)
    expect(err?.detail?.['why']).toContain(CANARY)
  })

  /** `client.exec` 콜백도 같은 자리다 — 하나만 고치면 나머지가 샌다. */
  it('exec 콜백 오류의 원문도 모델 문안에 없다', async () => {
    const c = fakeClient({ execFails: `handshake ${CANARY}` })
    const p = open(c, verifierWith({ kind: 'ok' }))
    c.fire('ready')
    const err = await p.then(() => undefined, (e: unknown) => e as SentinelError)
    expect(err?.code).toBe('SSH_CONNECT_FAILED')
    expect(err?.message).not.toContain(CANARY)
  })

  /**
   * **오탐 가드 — 호스트키 판정은 그대로다.** `hostKeyErrorOf` 는 `outcome` 이 있으면
   * fallback 을 안 본다. 코드화가 그 우선순위를 흔들면 불변조건 2 의 문안이 바뀐다.
   */
  it('호스트키 불일치면 여전히 그 코드가 이긴다 — fallback 을 안 본다', async () => {
    const c = fakeClient()
    const p = open(
      c,
      verifierWith({ kind: 'mismatch', keyType: 'ssh-ed25519', fingerprint: 'SHA256:bbb', knownFingerprint: 'SHA256:aaa' }),
    )
    c.fire('error', addrError('ECONNREFUSED'))
    const err = await p.then(() => undefined, (e: unknown) => e as SentinelError)
    expect(err?.code).toBe('HOST_KEY_MISMATCH')
  })
})

/**
 * **까닭은 `ALGORITHMS` 가 갖는다 (B-165 F340).** 여기서는 그것이 연결까지 닿는지만 본다.
 */
describe('openChannel — 공용 알고리즘만 제시한다 (B-165)', () => {
  it('ALGORITHMS 를 그대로 넘긴다', () => {
    const c = fakeClient()
    void open(c, verifierWith(undefined)).catch(() => undefined)
    expect(c.cfg.current?.algorithms).toBe(ALGORITHMS)
  })
})
