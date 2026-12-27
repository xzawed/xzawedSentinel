import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { parseConfig } from '../src/config/load.js'
import { SentinelError } from '../src/errors.js'
import { resolveAllowedResource, tunnelEpochOf } from '../src/tunnel/resolve.js'

/**
 * **`examples/` 는 운영자가 그대로 베끼는 것이다** — 썩으면 베낀 사람이 깨진다.
 * `example-config.test.ts`(모니터링 프리셋)와 **같은 규율**이고, 거기서 실측으로 잡은
 * 둘을 여기서도 그대로 막는다:
 *
 *   ① 예시가 스키마를 통과하는지 **한 번도 안 돌려 보면** 복사한 운영자 전원이
 *      `[CONFIG_INVALID]` 를 본다(초판이 `$comment` 로 그랬다).
 *   ② **집합을 잠그지 않으면** 프리셋에 자원을 *추가해도* 전부 초록이다. "이건 막힌다"
 *      만 세면 **새로 열린 것**은 아무도 안 본다 — 라운드47 이 그 형태를 재현했다.
 *
 * ⚠ 터널은 그 위험이 한 단계 더 크다. exec 프리셋의 잘못된 항목은 **명령 하나**를
 * 열지만, `allowOpen` 의 잘못된 항목은 **정책도 감사도 보지 못하는 바이트 통로**를
 * 연다(설계 §2-1). 그래서 여기서는 **튜플 셋 전부**를 잠근다.
 */

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '../../..')
const PRESET = path.join(ROOT, 'examples/tunnel.config.json')

const cfg = parseConfig(JSON.parse(readFileSync(PRESET, 'utf8')), 'posix')

/** 자원 하나를 사람이 읽을 수 있는 서명으로. 잠금 실패 메시지가 읽혀야 한다. */
const signature = (t: { hostId: string; remoteHost: string; remotePort: number }): string =>
  `${t.hostId} → ${t.remoteHost}:${String(t.remotePort)}`

const codeOf = (fn: () => unknown): string => {
  try {
    fn()
  } catch (e) {
    expect(e).toBeInstanceOf(SentinelError)
    return (e as SentinelError).code
  }
  throw new Error('거부되지 않았다')
}

describe('examples/tunnel.config.json — 운영자가 베끼는 것', () => {
  it('스키마를 통과한다 — 이 예시로 부팅할 수 있다', () => {
    expect(cfg.tunnels).toBeDefined()
    expect(cfg.hosts[0]?.id).toBe('db1')
  })

  /**
   * **이것이 이 파일의 핵심 단언이다** (B-109 ②의 답).
   *
   * 자원을 하나라도 더하거나 넓히면 여기가 빨개진다. 아래 "막힌다" 단언들만 있으면
   * **새로 열린 통로**는 아무도 안 본다.
   */
  it('allowOpen 집합이 정확히 이것뿐이다', () => {
    expect((cfg.tunnels?.allowOpen ?? []).map(signature)).toEqual([
      'db1 → 127.0.0.1:5432',
      'db1 → 127.0.0.1:6379',
    ])
  })

  /**
   * **상한과 유예가 예시에 있어야 한다.** 기본값에 맡기면 운영자는 그 손잡이가 **있는
   * 줄도 모른다** — `examples/` 에 없는 것은 사실상 없는 기능이다(B-125 가 이 항목이다).
   */
  it('상한과 유예를 예시가 명시한다 — 손잡이가 있다는 것을 보여준다', () => {
    expect(cfg.tunnels?.maxConcurrent).toBe(8)
    expect(cfg.tunnels?.closeGraceMs).toBe(5_000)
  })

  it('등재된 자원은 열린다 — 오탐 가드', () => {
    for (const t of cfg.tunnels?.allowOpen ?? []) {
      const frozen = resolveAllowedResource(cfg, t.hostId, {
        remoteHost: t.remoteHost,
        remotePort: t.remotePort,
      })
      // **설정 객체 그대로**를 돌려준다 — 재조립하면 "동결" 이 이름뿐이 된다.
      expect(frozen).toBe(t)
    }
  })

  /**
   * **라운드52가 실물로 재현한 피벗**이다 — 포트만 핀하면 `dstIP` 를 바꿔 배스천이 닿는
   * 임의 호스트에 도달한다(측정된 sshd 는 `permitopen any`). 예시가 그것을 막는지 본다.
   */
  it('포트는 같고 호스트가 다르면 거부한다 — 피벗', () => {
    expect(codeOf(() => resolveAllowedResource(cfg, 'db1', { remoteHost: '10.0.0.5', remotePort: 5432 }))).toBe(
      'TUNNEL_NOT_ALLOWED',
    )
  })

  it('호스트는 같고 포트가 다르면 거부한다', () => {
    expect(codeOf(() => resolveAllowedResource(cfg, 'db1', { remoteHost: '127.0.0.1', remotePort: 3306 }))).toBe(
      'TUNNEL_NOT_ALLOWED',
    )
  })

  /** `localhost` 와 `127.0.0.1` 은 **다른 문자열**이고 해석하는 것은 원격이다. */
  it('localhost 는 127.0.0.1 과 다르다 — 정규화하지 않는다', () => {
    expect(codeOf(() => resolveAllowedResource(cfg, 'db1', { remoteHost: 'localhost', remotePort: 5432 }))).toBe(
      'TUNNEL_NOT_ALLOWED',
    )
  })

  /**
   * **천장은 승인으로 못 넘는다** — 미등재는 에스컬레이션이 아니라 거부다
   * (불변조건 4 둘째 문장). 이 예시로도 그 성질이 성립하는지 본다.
   */
  it('등재되지 않은 호스트는 거부한다', () => {
    expect(codeOf(() => resolveAllowedResource(cfg, 'web1', { remoteHost: '127.0.0.1', remotePort: 5432 }))).toBe(
      'TUNNEL_NOT_ALLOWED',
    )
  })

  /**
   * **`tunnels` 절을 지우면 기능이 꺼진다** — 그것이 fail-closed 한 끄는 방법이다
   * (`maxConcurrent: 0` 이 아니다. 스키마가 하한 1 로 그것을 막는다).
   */
  it('tunnels 절을 지우면 전부 거부한다 — 그것이 끄는 방법이다', () => {
    const raw = JSON.parse(readFileSync(PRESET, 'utf8')) as Record<string, unknown>
    delete raw['tunnels']
    const off = parseConfig(raw, 'posix')
    expect(off.tunnels).toBeUndefined()
    expect(codeOf(() => resolveAllowedResource(off, 'db1', { remoteHost: '127.0.0.1', remotePort: 5432 }))).toBe(
      'TUNNEL_NOT_ALLOWED',
    )
  })

  /**
   * **자원을 조이면 창이 닫힌다** (B-118). 운영자가 `allowOpen` 을 줄였을 때 기존 세션
   * grant 가 살아남으면 조인 의미가 없다 — epoch 이 그것을 보증한다.
   */
  it('allowOpen 을 줄이면 tunnelEpoch 이 달라진다 — 조이면 창이 닫힌다', () => {
    const raw = JSON.parse(readFileSync(PRESET, 'utf8')) as {
      tunnels: { allowOpen: unknown[] }
    }
    raw.tunnels.allowOpen = raw.tunnels.allowOpen.slice(0, 1)
    expect(tunnelEpochOf(parseConfig(raw, 'posix'))).not.toBe(tunnelEpochOf(cfg))
  })
})
