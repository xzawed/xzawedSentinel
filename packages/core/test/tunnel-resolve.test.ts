import { describe, expect, it } from 'vitest'
import { parseConfig } from '../src/config/load.js'
import { SentinelError } from '../src/errors.js'
import { resolveAllowedResource } from '../src/tunnel/resolve.js'

/**
 * **동결 튜플은 여기서 만들어진다 (B-113).**
 *
 * `openTunnel` 이 `forwardOut` 에 넘기는 dst 가 "동결" 인 이유는 **이 함수가 설정에서
 * 골라 주기 때문**이다. 요청 값은 **어느 항목인지 고르는 데만** 쓰이고, 연결에 쓰이는
 * 것은 **설정에 적힌 문자열 그대로**다.
 *
 * 라운드52가 실물 피벗으로 보였다 — 포트만 핀하면 `dstIP` 를 바꿔 배스천이 닿는 임의
 * 호스트에 도달한다. 그래서 매칭은 **셋 다** 봐야 한다.
 *
 * **미등재는 거부이지 에스컬레이션이 아니다**(불변조건 4 둘째 문장) — 사람이 승인해도
 * 열 수 없는 **천장**이므로 승인 화면을 띄우지 않는다.
 */

const cfgWith = (allowOpen: unknown[]) =>
  parseConfig({
    tenantId: 'local',
    hosts: [
      { id: 'db1', hostname: '10.0.0.12', user: 'deploy', auth: { kind: 'agent' } },
      { id: 'web1', hostname: '10.0.0.11', user: 'deploy', auth: { kind: 'agent' } },
    ],
    policy: { autoAllow: [] },
    tunnels: { allowOpen },
  })

const PG = { hostId: 'db1', remoteHost: '127.0.0.1', remotePort: 5432 }

describe('resolveAllowedResource — 동결 튜플을 설정에서 고른다 (B-113)', () => {
  it('등재된 자원이면 **설정의 값**을 돌려준다', () => {
    const r = resolveAllowedResource(cfgWith([PG]), 'db1', {
      remoteHost: '127.0.0.1',
      remotePort: 5432,
    })
    expect(r).toEqual(PG)
  })

  /**
   * **이것이 이 파일의 요점이다.** 돌려준 객체는 요청이 아니라 **설정 항목**이어야 한다.
   * 요청을 되돌려주면 `openTunnel` 의 "동결" 이 이름뿐이 된다.
   */
  it('돌려준 것이 설정 객체 자체다 — 요청을 되돌려주지 않는다', () => {
    const cfg = cfgWith([PG])
    const entry = cfg.tunnels?.allowOpen[0]
    const r = resolveAllowedResource(cfg, 'db1', { remoteHost: '127.0.0.1', remotePort: 5432 })
    expect(r).toBe(entry)
  })

  it('등재되지 않은 포트는 거부한다 — 에스컬레이션이 아니다', () => {
    expect(() =>
      resolveAllowedResource(cfgWith([PG]), 'db1', { remoteHost: '127.0.0.1', remotePort: 6379 }),
    ).toThrow(SentinelError)
  })

  /** 라운드52의 피벗 그 자체 — 포트는 맞는데 호스트가 다르다. */
  it('포트가 맞아도 remoteHost 가 다르면 거부한다 — 피벗 차단', () => {
    expect(() =>
      resolveAllowedResource(cfgWith([PG]), 'db1', { remoteHost: '10.0.0.5', remotePort: 5432 }),
    ).toThrow(SentinelError)
  })

  it('다른 호스트의 등재는 이 호스트에 쓰이지 않는다', () => {
    expect(() =>
      resolveAllowedResource(cfgWith([PG]), 'web1', { remoteHost: '127.0.0.1', remotePort: 5432 }),
    ).toThrow(SentinelError)
  })

  /** `tunnels` 절이 없으면 기능 자체가 비활성이다(fail-closed). */
  it('tunnels 절이 없으면 거부한다', () => {
    const cfg = parseConfig({
      tenantId: 'local',
      hosts: [{ id: 'db1', hostname: '10.0.0.12', user: 'deploy', auth: { kind: 'agent' } }],
      policy: { autoAllow: [] },
    })
    expect(() =>
      resolveAllowedResource(cfg, 'db1', { remoteHost: '127.0.0.1', remotePort: 5432 }),
    ).toThrow(SentinelError)
  })

  it('거부 코드는 TUNNEL_NOT_ALLOWED 다 — 승인 부재와 구별된다', () => {
    try {
      resolveAllowedResource(cfgWith([PG]), 'db1', { remoteHost: '10.0.0.5', remotePort: 5432 })
      throw new Error('거부되지 않았다')
    } catch (e) {
      expect(e).toBeInstanceOf(SentinelError)
      expect((e as SentinelError).code).toBe('TUNNEL_NOT_ALLOWED')
    }
  })

  /**
   * `hostId` 는 NFC 로 비교한다 — 스키마의 죽은 규칙 검사와 **같은 술어**여야 한다.
   * 갈리면 부팅은 통과하고 매칭에서 갈린다(라운드54 A2).
   */
  it('hostId 를 NFC 로 비교한다 — 부팅 검사와 같은 술어', () => {
    const NFC = 'caf' + String.fromCharCode(0x00e9)
    const NFD = 'cafe' + String.fromCharCode(0x0301)
    const cfg = parseConfig({
      tenantId: 'local',
      hosts: [{ id: NFC, hostname: '10.0.0.12', user: 'deploy', auth: { kind: 'agent' } }],
      policy: { autoAllow: [] },
      tunnels: { allowOpen: [{ hostId: NFD, remoteHost: '127.0.0.1', remotePort: 5432 }] },
    })
    expect(() =>
      resolveAllowedResource(cfg, NFC, { remoteHost: '127.0.0.1', remotePort: 5432 }),
    ).not.toThrow()
  })
})
