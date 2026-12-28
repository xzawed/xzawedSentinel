import { connect, createServer } from 'node:net'
import { Duplex, PassThrough } from 'node:stream'
import { describe, expect, it, vi } from 'vitest'
import { createMemoryAuditSink } from '../src/audit/chain.js'
import { SentinelError } from '../src/errors.js'
import { createNetTunnelServer } from '../src/tunnel/net-server.js'
import { tunnelChannelHint } from '../src/tunnel/open.js'
import {
  openTunnel,
  type TunnelDeps,
  type TunnelServer,
  type TunnelStream,
} from '../src/tunnel/open.js'
import type { Socket } from 'node:net'
import type { AuditEvent, AuditRecord, AuditSink } from '../src/audit/chain.js'
import type { ForwardingClient } from '../src/tunnel/open.js'

/**
 * **게이트 2 — `forwardOut` 의 dst 는 동결 튜플에서만 온다 (B-113 · 라운드53 A5 · 라운드54 A5).**
 *
 * 라운드52가 **실물 피벗을 재현했다**: 포트만 핀하면 `dstIP` 를 바꿔 배스천이 닿는
 * 임의 호스트에 도달한다. 그 구멍을 코드가 막는지를 여기서 본다.
 *
 * ## 이 파일이 조심하는 두 가지
 *
 * **(1) 인자 번호.** `forwardOut(srcIP, srcPort, dstIP, dstPort, cb)` — **`dstIP` 는
 * 3번째**다. 설계 초판이 "4번째" 라고 적었고 라운드53이 잡았다. 4번째만 보면
 * `args[3] === 5432`(설정 포트)라 **항상 초록**이고 피벗이 그대로 착지한다.
 *
 * **(2) 발산 센티널.** 설정·툴 인자·기대값을 **같은 리터럴**로 두면 구현이 요청 dst 를
 * 그대로 넣어도 초록이다(라운드54 A5). 그래서 둘을 **갈라 둔다**:
 *
 *     설정(동결)   FROZEN-DST : 5432
 *     툴 인자      10.0.0.5   : 9999
 *
 * 그리고 `=== 동결` **과** `!== 요청` 을 **둘 다** 단언한다.
 */

const FROZEN = { hostId: 'db1', remoteHost: 'FROZEN-DST', remotePort: 5432 } as const
const REQUESTED = { remoteHost: '10.0.0.5', remotePort: 9999 } as const

type Call = readonly unknown[]

/** `forwardOut` 호출 인자를 그대로 모으는 페이크. 채널은 안 준다 — 이 파일의 관심사가 아니다. */
const fakeClient = (calls: Call[]) => ({
  on() {
    return this as never
  },
  connect() {
    return this as never
  },
  off() {
    return this as never
  },
  exec: () => undefined,
  destroy: () => undefined,
  end: () => undefined,
  forwardOut: (...args: unknown[]) => {
    calls.push(args)
  },
})

/** 리스너 페이크. `connection` 을 테스트가 직접 쏜다. */
const fakeServer = (log: string[]) => {
  let onConn: ((s: TunnelStream) => void) | undefined
  const srv: TunnelServer & { fire: (s?: TunnelStream) => void } = {
    listen(port, host, cb) {
      log.push(`listen ${host}:${String(port)}`)
      cb()
    },
    address: () => ({ port: 51234 }),
    onConnection(cb) {
      onConn = cb
    },
    close() {
      log.push('close')
    },
    fire(s?: TunnelStream) {
      // 실물은 소켓이다. `Duplex` 를 줘야 구현이 파이프를 걸 수 있다 — 빈 객체를 주면
      // "소켓을 안 잇는 구현" 이 여기서도 초록이 된다(라운드56 A3 가 그 형태였다).
      onConn?.(s ?? new PassThrough())
    },
  }
  return srv
}

const deps = (over: Partial<TunnelDeps> = {}): TunnelDeps & { calls: Call[]; log: string[] } => {
  const calls: Call[] = []
  const log: string[] = []
  const base: TunnelDeps = {
    client: fakeClient(calls),
    uplink: { pending: () => 0 },
    audit: createMemoryAuditSink(() => new Date(0)),
    makeServer: () => fakeServer(log),
    frozen: FROZEN,
    principalId: 'op',
    tenantId: 'local',
    tunnelId: 't1',
    grant: { kind: 'session', id: 'g1', minted: true },
    warn: () => undefined,
    maxConcurrent: 32,
    expired: () => false,
    ...over,
  }
  return { ...base, calls, log }
}

/** append 가 특정 타입에서 던지는 싱크. 순서 계약을 흔든다. */
const throwingSink = (failOn: AuditEvent['type']): AuditSink => {
  const inner = createMemoryAuditSink(() => new Date(0))
  return {
    append(t: string, ev: AuditEvent): AuditRecord {
      if (ev.type === failOn) throw new SentinelError('AUDIT_WRITE_FAILED', '디스크 가득')
      return inner.append(t, ev)
    },
    read: (t: string) => inner.read(t),
    verify: (t: string) => inner.verify(t),
    probeWritable: (t: string) => inner.probeWritable(t),
  }
}

describe('게이트 2 — forwardOut 의 dst 는 동결 튜플에서만 온다', () => {
  it('요청이 다른 dst 를 밀어 넣어도 동결 값으로 연결한다', async () => {
    const d = deps()
    const t = await openTunnel(d, REQUESTED)
    // 페이크 서버가 연결을 쏜다 — 소켓 없이 순서 계약을 흔들기 위한 씨앗이다.
    ;(t.server as TunnelServer & { fire: () => void }).fire()

    expect(d.calls, 'forwardOut 이 불리지 않았다').toHaveLength(1)
    const args = d.calls[0] ?? []

    // ⚠ dstIP 는 **3번째**(index 2), dstPort 는 4번째(index 3).
    expect(args[2], 'dstIP 가 동결 값이 아니다').toBe(FROZEN.remoteHost)
    expect(args[3], 'dstPort 가 동결 값이 아니다').toBe(FROZEN.remotePort)

    // **그리고 요청 값이 아니다.** 위 둘만 보면 설정과 요청이 같은 리터럴일 때
    // 구현이 요청을 그대로 넣어도 초록이다(라운드54 A5).
    expect(args[2], '요청한 dstIP 가 그대로 넘어갔다 — 피벗이다').not.toBe(REQUESTED.remoteHost)
    expect(args[3], '요청한 dstPort 가 그대로 넘어갔다').not.toBe(REQUESTED.remotePort)
  })

  it('로컬 리스너는 127.0.0.1 에만 묶는다 — 0.0.0.0 금지', async () => {
    const d = deps()
    await openTunnel(d, REQUESTED)
    expect(d.log.some((l) => l.startsWith('listen 127.0.0.1:'))).toBe(true)
    expect(d.log.some((l) => l.includes('0.0.0.0'))).toBe(false)
  })

  it('로컬 포트는 커널이 배정한다 — 0 으로 listen 한다', async () => {
    const d = deps()
    await openTunnel(d, REQUESTED)
    expect(d.log[0]).toBe('listen 127.0.0.1:0')
  })

  /**
   * **불변조건 1** — 터널 open 은 `begin` 과 동급이다(2026-09-11 소유자 결정).
   * append 가 실패하면 **아무것도 열지 않는다.**
   */
  it('tunnel.open append 가 실패하면 listen 도 forwardOut 도 없다', async () => {
    const d = deps({ audit: throwingSink('tunnel.open') })
    await expect(openTunnel(d, REQUESTED)).rejects.toThrow(SentinelError)
    expect(d.log, 'append 가 실패했는데 리스너가 열렸다').toEqual([])
    expect(d.calls).toHaveLength(0)
  })

  /**
   * `bound` 는 `listen` **뒤**라 실패 시점에 리스너가 이미 묶여 있다 —
   * 안 닫으면 **감사 없는 로컬 포트**가 남는다(라운드53 A4).
   */
  it('tunnel.bound append 가 실패하면 리스너를 닫는다', async () => {
    const d = deps({ audit: throwingSink('tunnel.bound') })
    await expect(openTunnel(d, REQUESTED)).rejects.toThrow(SentinelError)
    expect(d.log, '리스너를 열고 안 닫았다 — 감사 없는 로컬 포트다').toContain('close')
    expect(d.calls).toHaveLength(0)
  })

  /** 파일 서술자가 바닥난 기계에서 이것이 끝나지 않으면 SSH 연결과 승인 창이 그대로 남는다(라운드117). */
  it('로컬 포트를 못 열면 매달리지 않고 실패한다', async () => {
    const real = createNetTunnelServer()
    // 이 기계에 없는 주소(RFC 5737)다. 진짜 `net` 이 실패를 어떻게 알리는지를 본다.
    const d = deps({ makeServer: () => ({ ...real, listen: (port, _host, cb) => real.listen(port, '203.0.113.1', cb) }) })
    await expect(openTunnel(d, REQUESTED)).rejects.toMatchObject({ code: 'INTERNAL', message: expect.stringContaining('로컬 포트') as string })
    expect(d.audit.read('local').map((r) => r.type)).toEqual(['tunnel.open'])
  })

  it('감사에 open 다음 bound 가 그 순서로 남는다', async () => {
    const d = deps()
    await openTunnel(d, REQUESTED)
    const types = d.audit.read('local').map((r) => r.type)
    expect(types).toEqual(['tunnel.open', 'tunnel.bound'])
  })

  it('open 레코드가 동결 dst 를 싣는다 — 요청이 아니라', async () => {
    const d = deps()
    await openTunnel(d, REQUESTED)
    const rec = d.audit.read('local')[0]
    expect(rec?.type).toBe('tunnel.open')
    if (rec?.type !== 'tunnel.open') throw new Error('open 이 없다')
    expect(rec.remoteHost).toBe(FROZEN.remoteHost)
    expect(rec.remoteHost).not.toBe(REQUESTED.remoteHost)
    expect(rec.remotePort).toBe(FROZEN.remotePort)
    expect(rec.grant).toEqual({ kind: 'session', id: 'g1', minted: true })
  })

  it('bound 레코드가 배정된 포트를 싣는다', async () => {
    const d = deps()
    await openTunnel(d, REQUESTED)
    const rec = d.audit.read('local')[1]
    if (rec?.type !== 'tunnel.bound') throw new Error('bound 가 없다')
    expect(rec.localPort).toBe(51234)
  })
})

/**
 * **B-120 — 호출이 일어났다는 것과 동작한다는 것은 다르다 (라운드56 A3).**
 *
 * 위 블록은 `forwardOut` 에 **넘어간 인자**만 본다. Task 4 에 착지한 구현은 그 인자를
 * 정확히 넘기면서 **들어온 소켓을 버렸고**(`onConnection` 인자 미수신) **콜백도 안 줬다**
 * — 즉 **열리는 데 성공하고 바이트를 하나도 안 나르는 터널**인데 위 여덟 테스트가 전부
 * 초록이었다. 게이트가 앞만 보고 있었다.
 *
 * 그래서 여기서는 **실 TCP 소켓**으로 왕복을 잰다. 페이크 스트림을 쓰면 "파이프를 걸었다"
 * 를 페이크가 흉내 내므로 같은 함정에 다시 빠진다 — 실제로 흐르는 바이트만이 증거다.
 * (실 sshd 왕복은 `test/integration/tunnel.test.ts` 가 갖는다. 여기는 **SSH 없이** 배선만 잰다.)
 */
describe('B-120 — 터널이 실제로 바이트를 나른다', () => {
  /** 원격 서비스 흉내. 받은 바이트 앞에 `>` 를 붙여 돌려준다. */
  const startEcho = async (): Promise<{ port: number; seen: string[]; stop: () => Promise<void> }> => {
    const seen: string[] = []
    const srv = createServer((s) => {
      s.on('error', () => undefined)
      s.on('data', (c: Buffer) => {
        seen.push(c.toString())
        s.write(`>${c.toString()}`)
      })
    })
    await new Promise<void>((r) => {
      srv.listen(0, '127.0.0.1', r)
    })
    const addr = srv.address()
    const port = typeof addr === 'object' && addr !== null ? addr.port : 0
    return {
      port,
      seen,
      stop: () =>
        new Promise<void>((r) => {
          srv.close(() => {
            r()
          })
        }),
    }
  }

  /** `forwardOut` 이 **실 소켓**을 채널로 준다 — 원격 대신 위 echo 에 붙는다. */
  const netClient = (
    echoPort: number,
  ): ForwardingClient & { die: () => void; channels: Socket[] } => {
    const deathCbs: (() => void)[] = []
    /** 연 채널들. **누수를 보려면 채널을 손에 쥐어야 한다**(M3). */
    const channels: Socket[] = []
    return {
      channels,
      on(event: string, cb: () => void) {
        if (event === 'close') deathCbs.push(cb)
        return undefined
      },
      off: () => undefined,
      forwardOut(_sip, _sp, _dip, _dp, cb) {
        const ch = connect(echoPort, '127.0.0.1', () => {
          cb(undefined, ch)
        })
        ch.on('error', () => undefined)
        channels.push(ch)
      },
      die: () => {
        for (const cb of deathCbs) cb()
      },
    }
  }

  /** 로컬 포트에 붙어 한 줄 보내고 첫 응답을 받는다. 끊기면 `null`. */
  const roundTrip = (port: number, msg: string): Promise<string | null> =>
    new Promise((resolve, reject) => {
      const s = connect(port, '127.0.0.1', () => {
        s.write(msg)
      })
      s.on('data', (c: Buffer) => {
        resolve(c.toString())
        s.end()
      })
      s.on('close', () => {
        resolve(null)
      })
      s.on('error', (e: NodeJS.ErrnoException) => {
        // `destroy()` 는 FIN 이 아니라 RST 를 낸다 — 붙은 쪽은 ECONNRESET 으로 본다.
        // 그것이 **끊겼다**의 정상 신호다. ECONNREFUSED(리스너 없음)와 구별해야 하므로
        // 여기서 뭉뚱그리지 않는다 — SSH 사망 테스트가 그 구별에 기댄다.
        if (e.code === 'ECONNRESET') {
          resolve(null)
          return
        }
        reject(e)
      })
    })

  const netDeps = (
    client: ForwardingClient,
    over: Partial<TunnelDeps> = {},
  ): TunnelDeps & { warns: string[] } => {
    const warns: string[] = []
    return {
      ...deps(),
      client,
      makeServer: createNetTunnelServer,
      warn: (m: string) => warns.push(m),
      ...over,
      warns,
    }
  }

  it('로컬에 보낸 바이트가 원격에 닿고 응답이 돌아온다', async () => {
    const echo = await startEcho()
    const t = await openTunnel(netDeps(netClient(echo.port)), REQUESTED)

    const reply = await roundTrip(t.localPort, 'HELLO')

    expect(echo.seen, '원격이 바이트를 못 받았다 — 소켓이 채널에 안 이어졌다').toEqual(['HELLO'])
    expect(reply, '응답이 로컬로 안 돌아왔다 — 역방향 파이프가 없다').toBe('>HELLO')

    t.close()
    await echo.stop()
  })

  it('수명주기 합계를 센다 — up 과 down 이 갈린다', async () => {
    const echo = await startEcho()
    const t = await openTunnel(netDeps(netClient(echo.port)), REQUESTED)

    await roundTrip(t.localPort, 'HELLO')

    // `>HELLO` 가 돌아오므로 down 이 1바이트 많다. 같은 값이면 한쪽만 세고 있다는 뜻이다.
    expect(t.bytes()).toEqual({ up: 5, down: 6, pending: 0 })

    t.close()
    await echo.stop()
  })

  /**
   * ssh2 는 콜백이 함수가 아니면 **`cb = noop` 으로 바꾼다**(`client.js:1411-1412`, 실측).
   * 그러면 채널을 못 열어도 아무도 모르고 로컬 소켓은 **영원히 열린 채** 남는다.
   */
  it('forwardOut 이 실패하면 그 소켓을 끊는다 — 열어 두지 않는다', async () => {
    const failing: ForwardingClient = {
      on: () => undefined,
      off: () => undefined,
      forwardOut: (_sip, _sp, _dip, _dp, cb) => {
        cb(new Error('Channel open failure: open failed'), undefined)
      },
    }
    const d = netDeps(failing)
    const t = await openTunnel(d, REQUESTED)

    expect(await roundTrip(t.localPort, 'HELLO'), '채널이 없는데 소켓이 살아 있다').toBeNull()
    expect(d.warns.join('\n'), '실패를 아무도 소유하지 않았다').toContain('open failed')

    t.close()
  })

  /** SSH 가 죽은 뒤의 `forwardOut` 은 **동기로 던진다**(`client.js:1399-1400`, 실측). */
  it('forwardOut 이 동기로 던져도 그 소켓을 끊는다', async () => {
    const throwing: ForwardingClient = {
      on: () => undefined,
      off: () => undefined,
      forwardOut: () => {
        throw new Error('Not connected')
      },
    }
    const t = await openTunnel(netDeps(throwing), REQUESTED)

    expect(await roundTrip(t.localPort, 'HELLO')).toBeNull()

    t.close()
  })

  /**
   * SSH 가 죽으면 소켓만 죽고 **리스너는 산다**(라운드56 A1b). 그러면 감사 없는 로컬
   * 포트가 남아 붙는 사람마다 조용히 실패한다.
   */
  it('SSH 가 죽으면 리스너를 닫는다 — 리스너만 살아남지 않는다', async () => {
    const echo = await startEcho()
    const client = netClient(echo.port)
    const t = await openTunnel(netDeps(client), REQUESTED)

    client.die()

    await expect(roundTrip(t.localPort, 'HELLO')).rejects.toThrow(/ECONNREFUSED/)
    await echo.stop()
  })

  /**
   * `net.Server.close()` 는 **새 연결만** 막는다 — 이미 붙은 소켓은 산다(실측). 그래서
   * `close()` 가 리스너만 닫으면 만료·강화로 닫은 터널에서 **바이트가 계속 흐른다**.
   * B-115 의 "유예 후 끊기" 가 연극이 되는 자리다.
   */
  it('close() 는 살아 있는 연결도 끊는다', async () => {
    const echo = await startEcho()
    const t = await openTunnel(netDeps(netClient(echo.port)), REQUESTED)

    const live = connect(t.localPort, '127.0.0.1')
    live.on('error', () => undefined)

    /**
     * ⚠ **왕복을 먼저 시킨다 — `connect` 만 기다리면 이 테스트가 공허해진다.**
     *
     * 초판은 `live.on('connect')` 직후에 `close()` 를 불렀다. 그 시점엔 채널 연결이
     * 아직 **진행 중**이라, `cutAll()` 을 지운 mutant 에서도 뒤늦게 도착한 `forwardOut`
     * 콜백의 `if (closed)` 분기가 소켓을 끊어 **초록**이 됐다(실측). 즉 다른 방어가
     * 이 방어의 부재를 가렸다. 왕복이 끝나면 짝이 완전히 서 있으므로 그 창이 닫힌다.
     */
    const reply = await new Promise<string>((resolve, reject) => {
      live.on('data', (c: Buffer) => resolve(c.toString()))
      live.on('error', reject)
      live.write('WARMUP')
    })
    expect(reply, '왕복이 안 됐다 — 이 테스트의 전제가 무너졌다').toBe('>WARMUP')

    const closed = new Promise<void>((r) => live.on('close', () => r()))
    t.close()

    await closed // 끊기지 않으면 이 테스트는 타임아웃으로 죽는다
    expect(live.destroyed, '리스너만 닫고 살아 있는 연결을 뒀다').toBe(true)
    await echo.stop()
  })

  /**
   * `net.Server.close()` 는 **이미 accept 된** 연결을 막지 못한다. 닫은 뒤에 핸들러가
   * 한 번 더 불리면 채널이 열리고, 그 바이트는 **닫혔다고 기록된 터널**을 통과한다.
   */
  it('닫은 뒤 도착한 연결은 채널을 열지 않는다', async () => {
    const d = deps() // 페이크 리스너 — 연결 시점을 테스트가 정한다
    const t = await openTunnel(d, REQUESTED)
    t.close()
    ;(t.server as TunnelServer & { fire: () => void }).fire()

    expect(d.calls, '닫힌 터널이 채널을 열었다').toHaveLength(0)
  })

  /**
   * **라운드57이 지목한 mutant 넷을 여기서 죽인다.**
   *
   * 위 열 테스트는 **짝이 이미 선 뒤** 또는 **서기 전**만 본다. 그 사이 —
   * `forwardOut` 이 아직 콜백하지 않은 창 — 이 비어 있었고, Grok 이 그 창으로
   * 들어오는 한 줄짜리 mutant 넷을 지목했다. 넷 다 15건을 전부 초록으로 뒀다(실측).
   */
  describe('라운드57 — 짝이 서는 도중의 창', () => {
    /** 콜백을 **테스트가** 쥔다. 이 창이 M1·M4 의 무대다. */
    const holdingClient = (): ForwardingClient & {
      deliver: (ch: TunnelStream | undefined) => void
      called: () => boolean
    } => {
      let cb: ((e: Error | undefined, ch: TunnelStream | undefined) => void) | undefined
      return {
        on: () => undefined,
        off: () => undefined,
        forwardOut: (_sip, _sp, _dip, _dp, k) => {
          cb = k
        },
        deliver: (ch) => cb?.(undefined, ch),
        called: () => cb !== undefined,
      }
    }

    const fireOn = (t: { server: TunnelServer }, s: TunnelStream): void => {
      ;(t.server as TunnelServer & { fire: (x?: TunnelStream) => void }).fire(s)
    }

    /** M1 — `close()` 와 채널 도착의 경합. 닫힌 뒤 온 채널을 이으면 창 밖에서 바이트가 흐른다. */
    it('close() 뒤에 도착한 채널은 잇지 않고 끊는다', async () => {
      const client = holdingClient()
      const t = await openTunnel(deps({ client }), REQUESTED)
      const sock = new PassThrough()
      fireOn(t, sock)
      expect(client.called(), 'forwardOut 이 안 불렸다 — 이 테스트의 전제가 무너졌다').toBe(true)

      t.close()
      const ch = new PassThrough()
      client.deliver(ch)

      expect(ch.destroyed, '닫힌 터널에 채널이 살아남았다 — 승인 창 밖의 포워딩이다').toBe(true)
      expect(sock.destroyed).toBe(true)
    })

    /** M4 — ssh2 가 콜백을 영영 안 주는 경우(`cb = noop` 이 만든 사고의 반대편). */
    it('채널 콜백이 영영 안 와도 close() 가 그 소켓을 끊는다', async () => {
      const client = holdingClient()
      const t = await openTunnel(deps({ client }), REQUESTED)
      const sock = new PassThrough()
      fireOn(t, sock)

      t.close() // 채널은 끝내 오지 않는다

      expect(sock.destroyed, '짝이 반만 선 소켓이 close() 를 살아남았다').toBe(true)
    })

    /**
     * M3 — 로컬이 먼저 끊는 정상 경로. 여기서 채널을 안 끊으면 **연결마다 샌다.**
     *
     * ⚠ **이 테스트는 실 소켓으로 쓰면 안 된다.** 실 echo 로 재현해 봤더니 방어를 지워도
     * 채널이 죽었고, 원인은 우리 코드가 아니라 **원격의 호의**였다(실측 로그:
     * `server-side socket closed` → `channel got FIN from echo` → `CHANNEL closed`).
     * `pipe` 가 소스 종료를 dest 의 `end()` 로 옮기고, echo 가 FIN 을 받고 **스스로**
     * 닫아 준 것이다. 세션을 붙들고 있는 DB·JDBC 원격은 그렇게 해 주지 않는다 —
     * 그쪽이 우리가 걱정하는 경우다. 그래서 **닫아 주지 않는 원격**(`PassThrough`)으로
     * 잰다. 원격의 호의에 기댄 초록은 초록이 아니다.
     */
    it('로컬이 끊으면 채널도 끊는다 — 원격이 안 닫아 줘도', async () => {
      const client = holdingClient()
      const t = await openTunnel(deps({ client }), REQUESTED)
      const sock = new PassThrough()
      fireOn(t, sock)
      const ch = new PassThrough()
      client.deliver(ch)

      sock.destroy() // 로컬이 끊는다
      await new Promise<void>((r) => setImmediate(r))

      expect(ch.destroyed, '로컬이 끊겼는데 원격 채널이 살아 있다 — 연결마다 샌다').toBe(true)
      t.close()
    })

    /**
     * **라운드59 F1 — 소켓이 먼저 죽고 채널이 뒤늦게 오는 창.**
     *
     * `socket.on('close')` 가 `live.delete(pair)` 를 하는데 그때 `pair.channel` 은 아직
     * 없다. 그 뒤 도착한 콜백은 **터널 수준의 `closed` 만** 보고 채널을 이어 버리므로,
     * `cutAll()` 이 그 짝을 영영 못 본다 — **고아 채널**이다. ssh2 채널은
     * `allowHalfOpen` 이라 EOF 만으로 닫히지 않는다(Grok 실측: 30개가 `close()` 뒤에도 생존).
     */
    it('소켓이 먼저 죽으면 뒤늦게 온 채널도 끊는다 — 고아 금지', async () => {
      const client = holdingClient()
      const t = await openTunnel(deps({ client }), REQUESTED)
      const sock = new PassThrough()
      fireOn(t, sock)

      sock.destroy() // 로컬이 먼저 죽는다 — 이 시점에 pair 가 live 에서 빠진다
      await new Promise<void>((r) => setImmediate(r))

      const ch = new PassThrough()
      client.deliver(ch) // 그 뒤에 채널이 도착한다

      expect(ch.destroyed, '소켓이 죽었는데 채널이 살아남았다 — cutAll 이 못 본다').toBe(true)
      t.close()
    })

    /**
     * **라운드59 F2 — 증적이 전달되지 않은 바이트를 센다.**
     *
     * 터널은 명령이 없어 **바이트 수가 유일한 증적**이다(설계 §2-1). 그런데 `up` 을
     * 소켓의 `'data'` 에서 세면 그것은 *"우리가 읽었다"* 일 뿐 *"원격에 갔다"* 가 아니다 —
     * 채널이 받아들이지 않은 바이트가 `tunnel.close` 에 실리면 **증적이 부풀려진다.**
     * (Grok 실측: `up: 16384` 인데 `sent: 0`.)
     *
     * 여기서는 **콜백을 영영 안 부르는 Writable** 로 그 상태를 만든다 — ssh2 의 `_write`
     * 가 닫힌 채널에서 아무것도 보내지 않는 것과 같은 모양이다.
     */
    it('채널이 받아들이지 않은 바이트는 세지 않는다', async () => {
      const client = holdingClient()
      const t = await openTunnel(deps({ client }), REQUESTED)
      const sock = new PassThrough()
      fireOn(t, sock)

      /** 삼키기만 하고 **flush 를 알리지 않는** 채널. */
      const stuck = new Duplex({
        write() {
          // 콜백을 부르지 않는다 — 아직 전달되지 않았다는 뜻이다.
        },
        read() {
          // 내려올 것이 없다.
        },
      })
      client.deliver(stuck)

      sock.write('NEVER-DELIVERED')
      await new Promise<void>((r) => setImmediate(r))

      expect(t.bytes().up, '전달되지 않은 바이트가 증적에 실렸다').toBe(0)
      t.close()
    })

    /** 오탐 가드 — **받아들인** 바이트는 반드시 센다. 위 둘이 "아무것도 안 센다" 로 넓어지지 않게. */
    it('채널이 받아들이면 센다 — 오탐 가드', async () => {
      const client = holdingClient()
      const t = await openTunnel(deps({ client }), REQUESTED)
      const sock = new PassThrough()
      fireOn(t, sock)
      /**
       * ⚠ **채널을 `PassThrough` 로 두면 안 된다** — 쓴 것을 그대로 되읽어 주므로
       * 양방향 pipe 가 **자기 자신에게 되먹임**되어 무한 루프가 된다(실측:
       * `RangeError: Invalid array length`). 받아들이되 **아무것도 내놓지 않는** 것을 쓴다.
       */
      const ch = new Duplex({
        write(_c, _e, cb) {
          cb() // 받아들였다
        },
        read() {
          // 내려올 것이 없다.
        },
      })
      client.deliver(ch)

      sock.write('ABCDE')
      await new Promise<void>((r) => setImmediate(r))

      expect(t.bytes().up, '받아들인 바이트를 안 셌다').toBe(5)
      t.close()
    })

    /**
     * **상행을 직접 펴면서 `pipe` 가 해 주던 두 가지를 우리가 떠맡았다 (라운드59).**
     * 둘 다 mutation 에서 살아남았다 — 새 동작에 오라클이 없었다는 뜻이다.
     *
     * (1) **EOF 전파.** 로컬이 반만 닫으면 원격도 EOF 를 봐야 한다. 안 넘기면 본문 끝을
     *     FIN 으로 알리는 프로토콜(HTTP/1.0 · 일부 DB 드라이버)이 **영원히 기다린다.**
     */
    it('로컬이 반만 닫으면 원격에도 EOF 를 넘긴다', async () => {
      const client = holdingClient()
      const t = await openTunnel(deps({ client }), REQUESTED)
      const sock = new PassThrough()
      fireOn(t, sock)
      const ch = new Duplex({
        write(_c, _e, cb) {
          cb()
        },
        read() {
          // 내려올 것이 없다.
        },
      })
      client.deliver(ch)

      const finished = new Promise<void>((r) => ch.on('finish', () => r()))
      sock.end()
      await finished // 안 넘기면 타임아웃으로 죽는다

      expect(ch.writableEnded, '로컬이 끝냈는데 원격이 EOF 를 못 봤다').toBe(true)
      t.close()
    })

    /**
     * (2) **역압 복구.** 채널이 `false` 를 돌려주면 소켓을 멈춘다. `drain` 을 안 들으면
     *     **다시는 안 움직인다** — 첫 역압에서 터널이 조용히 죽는다.
     */
    it('역압이 풀리면 다시 흐른다 — drain 을 듣는다', async () => {
      const client = holdingClient()
      const t = await openTunnel(deps({ client }), REQUESTED)
      const sock = new PassThrough()
      fireOn(t, sock)

      /** flush 를 **테스트가** 놓아 준다. 그동안 `write()` 는 `false` 를 돌려준다. */
      const pending: (() => void)[] = []
      const ch = new Duplex({
        highWaterMark: 1,
        write(_c, _e, cb) {
          pending.push(() => cb())
        },
        read() {
          // 내려올 것이 없다.
        },
      })
      client.deliver(ch)
      const tick = (): Promise<void> => new Promise((r) => setImmediate(r))

      sock.write('AAAA')
      await tick()
      expect(t.bytes().up, 'flush 전인데 세었다').toBe(0)
      // 역압을 무시하면 채널의 내부 버퍼가 **무한히 자란다** — 빠른 로컬 클라이언트
      // 하나가 프로세스 메모리를 먹는다. `write()` 가 false 면 읽기를 멈춰야 한다.
      expect(sock.isPaused(), '채널이 가득 찼는데 소켓을 안 멈췄다').toBe(true)

      pending.shift()?.() // 첫 청크가 나갔다 → drain
      await tick()
      expect(t.bytes().up).toBe(4)

      // **여기가 요점이다.** `drain` 을 안 들었으면 소켓이 멈춘 채라 이 청크는 안 온다.
      sock.write('BB')
      await tick()
      pending.shift()?.()
      await tick()
      expect(t.bytes().up, '역압이 풀렸는데 흐름이 안 돌아왔다').toBe(6)

      t.close()
    })

    /** 채널은 비었는데 SSH 소켓은 밀려 있을 수 있다. 먼저 풀린 쪽이 다시 틀면 상한이 없는 것과 같다(B-183). */
    it('채널과 SSH 소켓이 둘 다 풀려야 다시 흐른다', async () => {
      const client = holdingClient()
      let queued = 0
      const t = await openTunnel(deps({ client, uplink: { pending: () => queued } }), REQUESTED)
      const sock = new PassThrough()
      fireOn(t, sock)
      const pending: (() => void)[] = []
      client.deliver(new Duplex({ highWaterMark: 1, write: (_c, _e, cb) => void pending.push(() => cb()), read: () => undefined }))
      const tick = (): Promise<void> => new Promise((r) => setImmediate(r))

      queued = 50_000_000
      sock.write('AAAA')
      await tick()
      pending.shift()?.()
      await tick()
      expect(sock.isPaused(), '채널만 비었는데 다시 틀었다').toBe(true)
      // 0 이 아니어도 풀린다. 같은 SSH 를 쓰는 다른 연결이 줄을 비우지 않으면 `drain` 은 영영 안 온다(라운드118).
      queued = 1_000
      await vi.waitFor(() => expect(sock.isPaused(), '둘 다 풀렸는데 멈춰 있다').toBe(false))
      t.close()
    })

    /**
     * **B-123 — 동시 연결 상한 (소유자 결정 2026-09-12: 설정값 · 기본 32).**
     *
     * 라운드59 실측: 리스너는 무한히 accept 하고 **누수는 없지만**(정리 뒤 채널 0)
     * listen 백로그가 ~297에서 먼저 무너진다 — 무너지는 방식을 **OS 가 고른다.**
     * 상한이 있으면 우리가 고른 방식으로 끊는다.
     *
     * ⚠ **넘친 연결에는 감사 레코드를 남기지 않는다.** 터널 감사는 수명주기이지
     * 연결 단위가 아니고(스펙 §7), 남기면 로컬 포트를 두드리는 것만으로 누구나 체인에
     * 줄을 쓸 수 있다 — 상한으로 막으려던 것과 같은 축의 남용이 된다.
     */
    it('상한을 넘긴 연결은 채널을 열지 않고 끊는다', async () => {
      const client = holdingClient()
      const d = deps({ client, maxConcurrent: 2 })
      const t = await openTunnel(d, REQUESTED)

      const socks = [new PassThrough(), new PassThrough(), new PassThrough()]
      for (const s of socks) fireOn(t, s)

      expect(socks[2]?.destroyed, '상한을 넘겼는데 받아들였다').toBe(true)
      expect(socks[0]?.destroyed, '상한 안인데 끊었다').toBe(false)
      expect(socks[1]?.destroyed).toBe(false)
      expect(d.audit.read('local').length, '넘친 연결이 감사에 줄을 썼다').toBe(2) // open + bound 뿐
      t.close()
    })

    /** 청소 타이머는 늦을 수 있다 — 절전에서 깨면 밀린 연결이 먼저 온다. 끝난 창으로는 잇지 않는다(라운드123). */
    it('창이 끝난 뒤의 연결은 청소를 기다리지 않고 끊는다', async () => {
      let over = false
      const d = deps({ client: holdingClient(), expired: () => over })
      const t = await openTunnel(d, REQUESTED)
      const [before, after] = [new PassThrough(), new PassThrough()]
      fireOn(t, before)
      over = true
      fireOn(t, after)
      expect([before.destroyed, after.destroyed]).toEqual([false, true])
      expect(d.audit.read('local')).toHaveLength(2)
      t.close()
    })

    /** 끊긴 자리는 **다시 열린다** — 상한은 누적이 아니라 동시값이다. */
    it('연결이 끝나면 자리가 돌아온다', async () => {
      const client = holdingClient()
      const t = await openTunnel(deps({ client, maxConcurrent: 1 }), REQUESTED)

      const first = new PassThrough()
      fireOn(t, first)
      first.destroy()
      await new Promise<void>((r) => setImmediate(r))

      const second = new PassThrough()
      fireOn(t, second)

      expect(second.destroyed, '앞 연결이 끝났는데 자리가 안 돌아왔다').toBe(false)
      t.close()
    })

    /** 넘칠 때마다 stderr 를 한 줄씩 쓰면 **경고가 곧 다음 남용 표면**이 된다. */
    it('넘침 경고는 합쳐서 낸다 — 연결마다 한 줄씩이 아니다', async () => {
      const client = holdingClient()
      const warns: string[] = []
      const t = await openTunnel(
        deps({ client, maxConcurrent: 1, warn: (m: string) => warns.push(m) }),
        REQUESTED,
      )

      fireOn(t, new PassThrough())
      for (let i = 0; i < 50; i += 1) fireOn(t, new PassThrough())

      const overflow = warns.filter((w) => w.includes('상한'))
      expect(overflow.length, `넘침 경고가 ${String(overflow.length)}줄이다`).toBe(1)
      t.close()
    })

    /** M5 — 합계가 **첫 청크만** 세면 `tunnel.close` 의 증적이 거짓이 된다. */
    it('여러 청크로 나뉘어 와도 합계를 센다', async () => {
      const echo = await startEcho()
      const t = await openTunnel(netDeps(netClient(echo.port)), REQUESTED)

      const live = connect(t.localPort, '127.0.0.1')
      live.on('error', () => undefined)
      await new Promise<void>((r) => live.on('connect', () => r()))
      const say = (m: string): Promise<void> =>
        new Promise((r) => {
          live.once('data', () => r())
          live.write(m)
        })
      await say('AB')
      await say('CDE')

      // up = 2+3, down = '>AB' + '>CDE' = 3+4. `once` 로 바꾸면 up 이 2 에서 멈춘다.
      expect(t.bytes(), '두 번째 청크가 안 세어졌다').toEqual({ up: 5, down: 7, pending: 0 })

      t.close()
      await echo.stop()
    })
  })
})

/**
 * **B-121 — 한 번짜리 승인이 grant 를 만들면 안 된다 (라운드56 A4·A5).**
 *
 * 착지분의 `tunnel.open` 은 `grantId: string` 을 **필수**로 요구했다. 그러면 운영자가
 * `once` 를 골라도 구현자에게 가장 싼 길이 **민트**다 — 필드를 채워야 하니까. 그리고
 * 그것은 **한 번만 승인했는데 창이 열리는** 것이다.
 *
 * 그래서 타입을 **판별 유니온**으로 바꿨다. `{kind:'once'}` 가 일급 값이 되면 민트할
 * 이유가 사라진다. optional id(`grantId?`)로 두지 않은 것은 **부재와 누락이 구별되지
 * 않기 때문**이다 — 증적을 읽는 사람이 "한 번짜리였다" 와 "버그로 빠졌다" 를 못 가른다.
 */
describe('B-121 — 승인의 종류를 증적이 그대로 말한다', () => {
  it('한 번짜리 승인이면 레코드에 id 가 없다 — 가짜 값을 채우지 않는다', async () => {
    const d = deps({ grant: { kind: 'once' } })
    await openTunnel(d, REQUESTED)

    const rec = d.audit.read('local')[0]
    if (rec?.type !== 'tunnel.open') throw new Error('open 이 없다')
    expect(rec.grant).toEqual({ kind: 'once' })
    expect(JSON.stringify(rec), '한 번짜리인데 레코드에 id 가 실렸다').not.toContain('"id"')
  })

  it('세션 grant 로 열면 그 id 를 적는다', async () => {
    const d = deps({ grant: { kind: 'session', id: 'g-abc', minted: false } })
    await openTunnel(d, REQUESTED)

    const rec = d.audit.read('local')[0]
    if (rec?.type !== 'tunnel.open') throw new Error('open 이 없다')
    expect(rec.grant).toEqual({ kind: 'session', id: 'g-abc', minted: false })
  })
})

/**
 * **Task 8 — 실패를 운영자가 고칠 수 있게 말한다.**
 *
 * `AllowTcpForwarding no` 는 **흔하다**(배포본 기본값인 경우가 있다). 그때 ssh2 가 주는
 * 것은 `(SSH) Channel open failure: open failed` 뿐이고, 그것만 보면 운영자는 우리 코드를
 * 의심한다.
 *
 * ⚠ **문자열을 긁지 않는다.** ssh2 는 RFC 4254 의 **숫자 reason 코드**를 `err.reason` 에
 * 그대로 싣는다(실측: `handlers.misc.js:866` 이 `readUInt32BE` 로 읽고 `client.js:569` 가
 * `{reason, description}` 로 넘기며 `utils.js:16-17` 이 `err.reason` 에 붙인다).
 * `description` 은 **서버가 고르는 자유 문자열**이라 그것으로 판정하면 서버마다 갈린다.
 *
 * ⚠ **모르는 것을 지어내지 않는다.** 코드가 없거나 모르는 값이면 원문만 전한다 —
 * 틀린 원인을 단정하면 운영자가 엉뚱한 곳을 고친다.
 */
describe('Task 8 — 채널 실패를 운영자 언어로 옮긴다', () => {
  const withReason = (reason: number | undefined, message = '(SSH) Channel open failure: open failed') => {
    const e = new Error(message) as Error & { reason?: number }
    if (reason !== undefined) e.reason = reason
    return e
  }

  it('1(관리상 금지)이면 AllowTcpForwarding 과 permitopen 을 지목한다', () => {
    const hint = tunnelChannelHint(withReason(1))
    expect(hint).toContain('AllowTcpForwarding')
    expect(hint).toContain('permitopen')
  })

  it('2(연결 실패)면 원격이 목적지에 못 닿았다고 말한다 — 오탐 가드', () => {
    const hint = tunnelChannelHint(withReason(2))
    expect(hint, '연결 실패인데 sshd 설정을 지목했다').not.toContain('AllowTcpForwarding')
    expect(hint).toContain('목적지')
  })

  it('모르는 코드는 원문만 전한다 — 원인을 지어내지 않는다', () => {
    const hint = tunnelChannelHint(withReason(99, '(SSH) 뭔가 이상하다'))
    expect(hint).toContain('뭔가 이상하다')
    expect(hint).not.toContain('AllowTcpForwarding')
  })

  it('reason 이 아예 없어도 던지지 않는다', () => {
    expect(() => tunnelChannelHint(withReason(undefined))).not.toThrow()
    expect(tunnelChannelHint(undefined)).toContain('채널')
  })

  /** 힌트가 **실제 실패 경로에** 실려야 한다 — 함수만 있고 안 쓰면 죽은 코드다. */
  /** 답하지 않는 원격은 떠난 클라이언트의 자리까지 `maxConcurrent` 에서 빼앗는다(B-169). */
  it('원격이 채널에 답하지 않으면 그 연결을 끊고 까닭을 한 번만 말한다', async () => {
    vi.useFakeTimers()
    try {
      const warns: string[] = []
      const d = deps({ warn: (m) => warns.push(m) })
      const t = await openTunnel(d, REQUESTED)
      const sock = new PassThrough()
      ;(t.server as TunnelServer & { fire: (s: TunnelStream) => void }).fire(sock)
      await vi.advanceTimersByTimeAsync(29_000)
      expect(sock.destroyed, '느린 원격을 너무 일찍 끊었다').toBe(false)
      await vi.advanceTimersByTimeAsync(2_000)
      expect(sock.destroyed).toBe(true)
      const answer = d.calls[0]?.[4] as (e?: Error, ch?: TunnelStream) => void
      answer(new Error('늦은 거절'))
      const late = new PassThrough()
      answer(undefined, late)
      expect(late.destroyed, '늦게 온 채널이 남았다').toBe(true)
      expect(warns).toHaveLength(1)
      expect(warns[0]).toContain('30초')
    } finally {
      vi.useRealTimers()
    }
  })

  it('닫은 터널은 나중에 그 말을 하지 않는다', async () => {
    vi.useFakeTimers()
    try {
      const warns: string[] = []
      const t = await openTunnel(deps({ warn: (m) => warns.push(m) }), REQUESTED)
      ;(t.server as TunnelServer & { fire: () => void }).fire()
      t.close()
      await vi.advanceTimersByTimeAsync(60_000)
      expect(warns).toEqual([])
      expect(vi.getTimerCount()).toBe(0)
    } finally {
      vi.useRealTimers()
    }
  })

  it('이어진 연결에는 그 기한이 없다', async () => {
    vi.useFakeTimers()
    try {
      const d = deps()
      const t = await openTunnel(d, REQUESTED)
      const sock = new PassThrough()
      ;(t.server as TunnelServer & { fire: (s: TunnelStream) => void }).fire(sock)
      ;(d.calls[0]?.[4] as (e: undefined, ch: TunnelStream) => void)(undefined, new PassThrough())
      await vi.advanceTimersByTimeAsync(3_600_000)
      expect(sock.destroyed).toBe(false)
      t.close()
    } finally {
      vi.useRealTimers()
    }
  })

  it('forwardOut 실패의 warn 에 그 힌트가 실린다', async () => {
    const warns: string[] = []
    const failing: ForwardingClient = {
      on: () => undefined,
      off: () => undefined,
      forwardOut: (_a, _b, _c, _d, cb) => {
        cb(withReason(1), undefined)
      },
    }
    const d = deps({ client: failing, warn: (m: string) => warns.push(m) })
    const t = await openTunnel(d, REQUESTED)
    ;(t.server as TunnelServer & { fire: () => void }).fire()

    expect(warns.join('\n'), '힌트가 실패 경로에 안 실렸다').toContain('AllowTcpForwarding')
  })
})
