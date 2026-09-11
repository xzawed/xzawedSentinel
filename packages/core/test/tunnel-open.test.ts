import { describe, expect, it } from 'vitest'
import { createMemoryAuditSink } from '../src/audit/chain.js'
import { SentinelError } from '../src/errors.js'
import { openTunnel, type TunnelDeps, type TunnelServer } from '../src/tunnel/open.js'
import type { AuditEvent, AuditRecord, AuditSink } from '../src/audit/chain.js'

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
  exec: () => undefined,
  destroy: () => undefined,
  end: () => undefined,
  forwardOut: (...args: unknown[]) => {
    calls.push(args)
  },
})

/** 리스너 페이크. `connection` 을 테스트가 직접 쏜다. */
const fakeServer = (log: string[]) => {
  let onConn: ((s: unknown) => void) | undefined
  const srv: TunnelServer & { fire: () => void } = {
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
    fire() {
      onConn?.({})
    },
  }
  return srv
}

const deps = (over: Partial<TunnelDeps> = {}): TunnelDeps & { calls: Call[]; log: string[] } => {
  const calls: Call[] = []
  const log: string[] = []
  const base: TunnelDeps = {
    client: fakeClient(calls),
    audit: createMemoryAuditSink(() => new Date(0)),
    makeServer: () => fakeServer(log),
    frozen: FROZEN,
    principalId: 'op',
    tenantId: 'local',
    tunnelId: 't1',
    grantId: 'g1',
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
    expect(rec.grantId).toBe('g1')
  })

  it('bound 레코드가 배정된 포트를 싣는다', async () => {
    const d = deps()
    await openTunnel(d, REQUESTED)
    const rec = d.audit.read('local')[1]
    if (rec?.type !== 'tunnel.bound') throw new Error('bound 가 없다')
    expect(rec.localPort).toBe(51234)
  })
})
