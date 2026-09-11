import { describe, expect, it } from 'vitest'
import { createMemoryAuditSink } from '../src/audit/chain.js'
import { createTunnelRegistry, type RegisteredTunnel } from '../src/tunnel/registry.js'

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
  bytes: () => ({ up: 11, down: 22 }),
  close: () => {
    log.push(`close ${id}`)
  },
})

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
    expect(s.reg.list().map((t) => t.tunnelId)).toEqual(['t1'])
  })

  it('만료 전에는 아무것도 하지 않는다 — 오탐 가드', () => {
    const s = setup()
    s.reg.add(mkTunnel(s.log))
    s.at(9_999)
    s.reg.sweep()
    expect(s.log).toEqual([])
    expect(s.warns).toEqual([])
    expect(s.reg.list()).toHaveLength(1)
  })

  /** 경고가 **먼저**다. 유예의 목적은 사람이 알아채고 마무리할 틈을 주는 것이다. */
  it('만료되면 먼저 경고하고 아직 닫지 않는다', () => {
    const s = setup()
    s.reg.add(mkTunnel(s.log))
    s.at(10_001)
    s.reg.sweep()
    expect(s.warns.join('')).toContain('t1')
    expect(s.log, '유예 없이 즉시 끊었다').toEqual([])
    expect(s.reg.list()).toHaveLength(1)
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
    expect(s.reg.list()).toHaveLength(1)
  })

  it('유예가 지나면 닫는다', () => {
    const s = setup(1_000)
    s.reg.add(mkTunnel(s.log))
    s.at(10_001)
    s.reg.sweep() // 경고
    s.at(11_002) // 만료 + 유예 경과
    s.reg.sweep()
    expect(s.log).toEqual(['close t1'])
    expect(s.reg.list()).toHaveLength(0)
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

  it('사람이 닫으면 유예 없이 즉시 닫고 reason 이 requested 다', () => {
    const s = setup(1_000)
    s.reg.add(mkTunnel(s.log))
    s.reg.closeNow('t1')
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
    s.reg.closeNow('t1')
    expect(log).toEqual(['close t1'])
    const rec = s.audit.read('local').find((r) => r.type === 'tunnel.close')
    if (rec?.type !== 'tunnel.close') throw new Error('close 가 없다')
    expect(rec.incomplete).toBe(true)
  })

  it('같은 터널을 두 번 닫아도 close 레코드는 하나다', () => {
    const s = setup(1_000)
    s.reg.add(mkTunnel(s.log))
    s.reg.closeNow('t1')
    s.reg.closeNow('t1')
    expect(s.log).toEqual(['close t1'])
    expect(s.audit.read('local').filter((r) => r.type === 'tunnel.close')).toHaveLength(1)
  })
})
