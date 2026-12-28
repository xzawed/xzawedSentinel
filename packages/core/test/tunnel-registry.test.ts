import { describe, expect, it } from 'vitest'
import { createMemoryAuditSink } from '../src/audit/chain.js'
import { createTunnelRegistry, newTunnelId, type RegisteredTunnel } from '../src/tunnel/registry.js'

/**
 * **만료를 `GrantStore` 가 못 한다 (B-115 · 라운드53 A2c).**
 *
 * `GrantStore.find()` 는 **조회될 때만** 만료분을 맵에서 지우고 타이머도 콜백도 없다.
 * 아무도 조회하지 않으면 만료가 **아무 일도 일으키지 않는다** — 즉 열려 있는 터널은
 * 그대로 산다. 그래서 레지스트리가 수명주기를 따로 소유한다.
 *
 * **소유자 결정(2026-09-11): 유예 후 끊는다.**
 *
 *     만료 · allowOpen 강화 · policyEpoch 변경
 *       → 경고 → 짧은 유예 → 닫기 → tunnel.close 기록
 *
 * 즉시 끊지 않는 이유는 진행 중인 트랜잭션이 끝날 틈을 주려는 것이고, 두지 않는 이유는
 * 그러면 `allowOpen` 의 천장이 **아직 안 열린 것에만** 천장이 되기 때문이다.
 */

const mkTunnel = (log: string[], id = 't1'): RegisteredTunnel => ({
  tunnelId: id,
  hostId: 'db1',
  principalId: 'op',
  tenantId: 'local',
  expiresAtMs: 10_000,
  bytes: () => ({ up: 11, down: 22, pending: 0 }),
  close: () => {
    log.push(`close ${id}`)
  },
  refuseNew: () => undefined,
})

/** 기존 블록의 호출자. `mkTunnel` 이 만드는 터널의 임자와 같다. */
const CALLER = { tenantId: 'local', principalId: 'op' }

const setup = (graceMs = 1_000) => {
  const log: string[] = []
  const warns: string[] = []
  let now = 1_000
  const audit = createMemoryAuditSink(() => new Date(0))
  const reg = createTunnelRegistry({
    audit,
    now: () => now,
    graceMs,
    warn: (s) => warns.push(s),
  })
  return { reg, log, warns, audit, at: (t: number) => (now = t) }
}

describe('터널 레지스트리 — 유예 후 끊는다 (B-115)', () => {
  it('등록한 터널을 목록으로 돌려준다', () => {
    const s = setup()
    s.reg.add(mkTunnel(s.log))
    expect(s.reg.list(CALLER).map((t) => t.tunnelId)).toEqual(['t1'])
  })

  it('만료 전에는 아무것도 하지 않는다 — 오탐 가드', () => {
    const s = setup()
    s.reg.add(mkTunnel(s.log))
    s.at(9_999)
    s.reg.sweep()
    expect(s.log).toEqual([])
    expect(s.warns).toEqual([])
    expect(s.reg.list(CALLER)).toHaveLength(1)
  })

  /** 새 연결을 받는 판정(`expired`)도 끝나는 그 순간까지는 산 것으로 본다. 여기만 먼저 끝내면 둘이 갈린다. */
  it('창이 끝나는 바로 그 순간에는 아직 산 것이다', () => {
    const s = setup()
    s.reg.add(mkTunnel(s.log))
    s.at(10_000)
    s.reg.sweep()
    expect(s.warns).toEqual([])
  })

  /** 경고가 **먼저**다. 유예의 목적은 사람이 알아채고 마무리할 틈을 주는 것이다. */
  it('만료되면 먼저 경고하고 아직 닫지 않는다', () => {
    const s = setup()
    s.reg.add(mkTunnel(s.log))
    s.at(10_001)
    s.reg.sweep()
    expect(s.warns.join('')).toContain('t1')
    expect(s.log, '유예 없이 즉시 끊었다').toEqual([])
    expect(s.reg.list(CALLER)).toHaveLength(1)
  })

  /**
   * **유예 중에는 기한 전까지 안 닫는다.** mutant 대조로 드러난 비대칭이다 —
   * 유예 무시 mutant 를 걸었을 때 `revoke` 쪽만 죽고 **만료 쪽은 살아남았다.**
   * 두 경로가 같은 유예를 쓰므로 단언도 양쪽에 있어야 한다.
   */
  it('만료 유예 중에도 기한 전에는 안 닫는다', () => {
    const s = setup(1_000)
    s.reg.add(mkTunnel(s.log))
    s.at(10_001)
    s.reg.sweep() // 경고 + 유예 시작 (기한 11,001)
    s.at(11_000) // 아직 1ms 남았다
    s.reg.sweep()
    expect(s.log, '유예 기한 전에 닫았다').toEqual([])
    expect(s.reg.list(CALLER)).toHaveLength(1)
  })

  it('유예가 지나면 닫는다', () => {
    const s = setup(1_000)
    s.reg.add(mkTunnel(s.log))
    s.at(10_001)
    s.reg.sweep() // 경고
    s.at(11_002) // 만료 + 유예 경과
    s.reg.sweep()
    expect(s.log).toEqual(['close t1'])
    expect(s.reg.list(CALLER)).toHaveLength(0)
  })

  /** 닫힘은 **정상 경로**다 — 크래시의 open-only 와 구별된다. */
  it('닫으면 tunnel.close 를 바이트 수와 함께 남긴다', () => {
    const s = setup(1_000)
    s.reg.add(mkTunnel(s.log))
    s.at(10_001)
    s.reg.sweep()
    s.at(11_002)
    s.reg.sweep()
    const rec = s.audit.read('local').find((r) => r.type === 'tunnel.close')
    if (rec?.type !== 'tunnel.close') throw new Error('close 레코드가 없다')
    expect(rec.tunnelId).toBe('t1')
    expect(rec.bytesUp).toBe(11)
    expect(rec.bytesDown).toBe(22)
    expect(rec.reason).toBe('expired')
  })

  /**
   * **설정 강화가 살아 있는 터널에 닿아야 한다.** `policyEpoch` 는 `grant.ts` 상
   * **다음 `find` 만** 무효화하므로, 레지스트리가 따로 끊지 않으면 `allowOpen` 을 좁혀도
   * 이미 열린 터널은 남는다 — 천장이 아직 안 열린 것에만 천장이 된다.
   */
  it('정책 강화로 끊으면 reason 이 policy 다', () => {
    const s = setup(1_000)
    s.reg.add(mkTunnel(s.log))
    s.reg.revoke('t1', 'policy')
    s.at(2_002)
    s.reg.sweep()
    expect(s.log).toEqual(['close t1'])
    const rec = s.audit.read('local').find((r) => r.type === 'tunnel.close')
    if (rec?.type !== 'tunnel.close') throw new Error('close 가 없다')
    expect(rec.reason).toBe('policy')
  })

  it('revoke 도 유예를 준다 — 즉시 끊지 않는다', () => {
    const s = setup(1_000)
    s.reg.add(mkTunnel(s.log))
    s.reg.revoke('t1', 'policy')
    s.reg.sweep()
    expect(s.log, 'revoke 가 즉시 끊었다').toEqual([])
  })

  /** 설정이 바뀔 때마다 기한이 밀리면, 닫기로 한 터널이 끝나지 않는다. */
  it('유예 중에 또 revoke 해도 기한과 사유는 처음 것이고 다시 알리지 않는다', () => {
    const s = setup(1_000)
    s.reg.add(mkTunnel(s.log))
    s.reg.revoke('t1', 'policy')
    s.at(1_900)
    s.reg.revoke('t1', 'expired')
    s.at(2_000)
    s.reg.sweep()
    expect(s.log, '기한이 밀렸다').toEqual(['close t1'])
    expect(s.audit.read('local')).toMatchObject([{ type: 'tunnel.close', reason: 'policy' }])
    expect(s.warns).toHaveLength(1)
  })

  it('사람이 닫으면 유예 없이 즉시 닫고 reason 이 requested 다', () => {
    const s = setup(1_000)
    s.reg.add(mkTunnel(s.log))
    s.reg.closeNow(CALLER, 't1')
    expect(s.log).toEqual(['close t1'])
    const rec = s.audit.read('local').find((r) => r.type === 'tunnel.close')
    if (rec?.type !== 'tunnel.close') throw new Error('close 가 없다')
    expect(rec.reason).toBe('requested')
  })

  /**
   * close 합계 수집이 던져도 **터널은 닫는다.** 증적을 못 거둔 것이 터널을 살려 둘
   * 이유가 되면 안 된다 — `incomplete` 로 표시한다.
   */
  it('바이트 수집이 던져도 닫고 incomplete 를 남긴다', () => {
    const s = setup(1_000)
    const log = s.log
    s.reg.add({
      ...mkTunnel(log),
      bytes: () => {
        throw new Error('계측 실패')
      },
    })
    s.reg.closeNow(CALLER, 't1')
    expect(log).toEqual(['close t1'])
    const rec = s.audit.read('local').find((r) => r.type === 'tunnel.close')
    if (rec?.type !== 'tunnel.close') throw new Error('close 가 없다')
    expect(rec.incomplete).toBe(true)
  })

  it('닫는 호출이 던져도 목록에서 빠지고 incomplete 로 남는다', () => {
    const s = setup()
    s.reg.add({
      ...mkTunnel(s.log),
      close: () => {
        throw new Error('이미 죽은 소켓')
      },
    })
    expect(s.reg.closeNow(CALLER, 't1')).toEqual({ audited: true })
    expect(s.reg.list(CALLER)).toEqual([])
    expect(s.audit.read('local')).toMatchObject([{ type: 'tunnel.close', bytesUp: 11, incomplete: true }])
  })

  it('같은 터널을 두 번 닫아도 close 레코드는 하나다', () => {
    const s = setup(1_000)
    s.reg.add(mkTunnel(s.log))
    s.reg.closeNow(CALLER, 't1')
    s.reg.closeNow(CALLER, 't1')
    expect(s.log).toEqual(['close t1'])
    expect(s.audit.read('local').filter((r) => r.type === 'tunnel.close')).toHaveLength(1)
  })
})

/**
 * **B-119 — `list`/`close` 에 임자가 없다 (라운드55).**
 *
 * `list()` 는 필터 없이 전부 돌려주고 `closeNow(id)` 는 누가 부르는지 보지 않았다.
 * **A단계는 `localPrincipal` 하나라 지금은 안 열린다** — 그래서 결함이 아니라 **잠복**
 * 이다. 전송이 늘어나는 날(슬라이스 7 HTTP) 교차 세션 절단이 되고, 그때 이 코드는
 * 이미 "정상 동작" 으로 굳어 있다. 굳기 전에 세운다.
 *
 * ⚠ **남의 터널을 닫으려는 시도와 없는 id 는 구별되면 안 된다.** 구별되면 그 차이가
 * **열거 오라클**이 되어 "이 id 는 존재한다" 를 알려 준다. 둘 다 `false` 다.
 */
describe('끊긴 터널과 못 간 바이트 (B-169 · B-183)', () => {
  it('SSH 가 끊기면 유예 없이 목록에서 빠지고 닫힘 한 건이 남는다', () => {
    const s = setup()
    s.reg.add(mkTunnel(s.log))
    s.reg.disconnected('t1')
    s.reg.disconnected('t1')
    expect(s.reg.list(CALLER)).toEqual([])
    expect(s.audit.read('local')).toHaveLength(1)
    // 끊긴 소켓은 줄을 비워 버린다. 올린 수를 확정된 것으로 읽히지 않게 한다.
    expect(s.audit.read('local')[0]).toMatchObject({ type: 'tunnel.close', reason: 'disconnected', bytesUp: 11, incomplete: true })
    expect(s.log).toEqual(['close t1'])
  })

  it('닫을 때 원격에 못 간 바이트가 있으면 합계가 불완전하다고 적는다', () => {
    const s = setup()
    s.reg.add({ ...mkTunnel(s.log), bytes: () => ({ up: 11, down: 22, pending: 1 }) })
    s.reg.closeNow(CALLER, 't1')
    expect(s.audit.read('local')[0]).toMatchObject({ reason: 'requested', incomplete: true })
  })

  it('얼마나 열려 있었는지 적는다', () => {
    const s = setup()
    s.reg.add(mkTunnel(s.log))
    s.at(4_500)
    s.reg.closeNow(CALLER, 't1')
    expect(s.audit.read('local')[0]).toMatchObject({ durationMs: 3_500 })
  })

  /** 유예는 하던 일을 마칠 틈이다. 끝난 창으로 새 연결까지 받으면 창이 유예만큼 늘어난다. */
  it.each(['만료', '설정 강화'])('유예에 들어가면 새 연결을 받지 않는다 — %s', (kind) => {
    const s = setup()
    s.reg.add({ ...mkTunnel(s.log), refuseNew: () => void s.log.push('refuse t1') })
    if (kind === '만료') {
      s.at(10_001)
      s.reg.sweep()
    } else s.reg.revoke('t1', 'policy')
    expect(s.log).toEqual(['refuse t1'])
    s.at(20_000)
    s.reg.sweep()
    expect(s.log).toEqual(['refuse t1', 'close t1'])
  })

  it('리스너를 못 닫아도 유예는 끝나고 터널은 닫힌다', () => {
    const s = setup()
    s.reg.add({
      ...mkTunnel(s.log),
      refuseNew: () => {
        throw new Error('못 닫음')
      },
    })
    s.at(10_001)
    s.reg.sweep()
    s.at(20_000)
    s.reg.sweep()
    expect(s.log).toEqual(['close t1'])
  })

  it('다 갔으면 그 표시가 없다 — 오탐 가드', () => {
    const s = setup()
    s.reg.add(mkTunnel(s.log))
    s.reg.closeNow(CALLER, 't1')
    expect(s.audit.read('local')[0]).not.toHaveProperty('incomplete')
  })
})

describe('B-119 — 자기 것만 보고 자기 것만 닫는다', () => {
  const mkOwned = (
    log: string[],
    id: string,
    principalId: string,
    tenantId = 'local',
  ): RegisteredTunnel => ({
    ...mkTunnel(log, id),
    principalId,
    tenantId,
  })

  const ME = { tenantId: 'local', principalId: 'op' }

  it('목록은 자기 principal 의 것만 준다', () => {
    const s = setup()
    s.reg.add(mkOwned(s.log, 't1', 'op'))
    s.reg.add(mkOwned(s.log, 't2', 'other'))

    expect(s.reg.list(ME).map((t) => t.tunnelId), '남의 터널이 목록에 보인다').toEqual(['t1'])
  })

  it('목록은 테넌트를 넘지 않는다', () => {
    const s = setup()
    s.reg.add(mkOwned(s.log, 't1', 'op', 'local'))
    s.reg.add(mkOwned(s.log, 't2', 'op', 'acme'))

    expect(s.reg.list(ME).map((t) => t.tunnelId), '같은 이름이면 남의 테넌트도 보인다').toEqual([
      't1',
    ])
  })

  it.each([
    ['다른 주체', 'other', 'local'],
    ['이름이 같은 다른 테넌트의 주체', 'op', 'acme'],
  ])('남의 터널은 못 닫는다 — 살아 있고 close 레코드도 없다 (%s)', (_n, principalId, tenantId) => {
    const s = setup()
    s.reg.add(mkOwned(s.log, 't2', principalId, tenantId))

    expect(s.reg.closeNow(ME, 't2'), '남의 터널을 닫았다').toBeUndefined()
    expect(s.log, '남의 소켓을 끊었다').toEqual([])
    expect(s.audit.read(tenantId), '안 닫았는데 close 레코드가 남았다').toHaveLength(0)
  })

  it('남의 터널과 없는 id 는 구별되지 않는다 — 열거 오라클 금지', () => {
    const s = setup()
    s.reg.add(mkOwned(s.log, 't2', 'other'))

    expect(s.reg.closeNow(ME, 't2')).toBe(s.reg.closeNow(ME, '없는id'))
  })

  it('자기 터널은 닫는다 — 위 음성들이 공허하지 않다는 양성', () => {
    const s = setup()
    s.reg.add(mkOwned(s.log, 't1', 'op'))

    expect(s.reg.closeNow(ME, 't1')).toEqual({ audited: true })
    expect(s.log).toEqual(['close t1'])
  })
})

/**
 * **`tunnelId` 엔트로피는 grant 와 같은 자리다 (라운드55).**
 *
 * 짧으면 목록으로 얻은 id 가 곧 절단 도구가 된다. 그리고 `randomBytes()` 는 인자 없이
 * 부르면 **던진다**(실측) — 배선이 그것을 직접 부르지 않게 여기서 준다.
 */
describe('B-119 — tunnelId 엔트로피', () => {
  it('grant id 와 같은 12바이트 hex 다', () => {
    expect(newTunnelId()).toMatch(/^[0-9a-f]{24}$/)
  })

  it('두 번 부르면 다르다', () => {
    expect(newTunnelId()).not.toBe(newTunnelId())
  })
})

/**
 * **기록이 실패해도 프로세스와 나머지 터널은 산다 (B-165 F55 · ORD-1).**
 *
 * `sweep` 은 타이머가 부르므로 여기서 던지면 받을 사람이 없다 — 서버가 통째로 죽고 진행 중이던 다른
 * 명령의 `end` 까지 사라졌다. 터널은 이미 닫혔으므로 남은 일은 **운영자에게 수치를 넘기는 것**이다:
 * 바이트 수가 유일한 증적이라 여기서 말하지 않으면 어디에도 없다.
 */
describe('닫힘을 기록하지 못할 때 (B-165)', () => {
  const failing = (graceMs = 0) => {
    const log: string[] = []
    const warns: string[] = []
    let now = 1_000
    const inner = createMemoryAuditSink(() => new Date(0))
    const reg = createTunnelRegistry({
      audit: {
        ...inner,
        append: () => {
          throw new Error('ENOSPC\n')
        },
      },
      now: () => now,
      graceMs,
      warn: (s) => warns.push(s),
    })
    return { reg, log, warns, at: (t: number) => (now = t) }
  }

  it('sweep 은 던지지 않고, 나머지 터널도 닫고, 터널마다 id 와 바이트를 말한다', () => {
    const s = failing()
    s.reg.add(mkTunnel(s.log, 't1'))
    s.reg.add(mkTunnel(s.log, 't2'))
    s.at(10_001)
    s.reg.sweep()
    s.warns.length = 0
    expect(() => s.reg.sweep()).not.toThrow()
    expect(s.log).toEqual(['close t1', 'close t2'])
    expect(s.warns).toHaveLength(2)
    for (const [i, id] of ['t1', 't2'].entries()) {
      expect(s.warns[i]).toContain(id)
      expect(s.warns[i]).toContain('11')
      expect(s.warns[i]).toContain('22')
      expect(s.warns[i]).toContain('ENOSPC')
    }
    expect(s.reg.list(CALLER)).toEqual([])
  })

  it('사람이 닫을 때도 같다 — 닫혔다고 답하되 기록하지 못한 것을 숨기지 않는다', () => {
    const s = failing()
    s.reg.add(mkTunnel(s.log))
    expect(s.reg.closeNow(CALLER, 't1')).toEqual({ audited: false })
    expect(s.log).toEqual(['close t1'])
    expect(s.warns.join()).toMatch(/t1.*11.*22.*ENOSPC/)
  })

  it('바이트도 못 거뒀으면 그렇게 말한다 — 0 을 확정된 수로 읽히지 않는다', () => {
    const s = failing()
    s.reg.add({
      ...mkTunnel(s.log),
      bytes: () => {
        throw new Error('x')
      },
    })
    s.reg.closeNow(CALLER, 't1')
    expect(s.warns.join()).toContain('불완전')
    expect(s.warns.join()).toContain('requested')
    expect(s.warns.join()).not.toContain('\n')
  })

  it('운영자 통보가 처음부터 던져도 만료된 터널은 전부 닫힌다', () => {
    const log: string[] = []
    let now = 1_000
    const inner = createMemoryAuditSink(() => new Date(0))
    const reg = createTunnelRegistry({
      audit: {
        ...inner,
        append: () => {
          throw new Error('ENOSPC')
        },
      },
      now: () => now,
      graceMs: 0,
      warn: () => {
        throw new Error('EPIPE')
      },
    })
    reg.add(mkTunnel(log, 't1'))
    reg.add(mkTunnel(log, 't2'))
    now = 10_001
    // 첫 바퀴는 만료 예고, 둘째 바퀴가 닫기다 — 둘 다 타이머 안이라 던지면 프로세스가 죽는다.
    expect(() => reg.sweep()).not.toThrow()
    expect(() => reg.sweep()).not.toThrow()
    expect(log).toEqual(['close t1', 'close t2'])
  })
})

describe('서버가 끝날 때 전부 닫고 전부 적는다 (B-174)', () => {
  it('임자를 가리지 않고 유예 없이 닫고 사유를 shutdown 으로 남긴다', () => {
    const s = setup()
    s.reg.add(mkTunnel(s.log, 't1'))
    s.reg.add({ ...mkTunnel(s.log, 't2'), principalId: 'other' })
    s.reg.closeAll()
    expect(s.log).toEqual(['close t1', 'close t2'])
    expect(s.audit.read('local')).toMatchObject([
      { type: 'tunnel.close', tunnelId: 't1', reason: 'shutdown', bytesUp: 11, bytesDown: 22 },
      { type: 'tunnel.close', tunnelId: 't2', reason: 'shutdown' },
    ])
    s.reg.closeAll()
    expect(s.audit.read('local')).toHaveLength(2)
  })

  it('끝나는 도중에 열린 터널은 등록되자마자 닫힌다', () => {
    const s = setup()
    s.reg.closeAll()
    s.reg.add(mkTunnel(s.log, 'late'))
    expect(s.log).toEqual(['close late'])
    expect(s.audit.read('local')).toMatchObject([{ tunnelId: 'late', reason: 'shutdown' }])
    expect(s.reg.list(CALLER)).toEqual([])
  })
})
