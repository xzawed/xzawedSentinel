import { describe, expect, it } from 'vitest'
import { ALL_TOOLS } from '../src/register.js'
import { TUNNEL_TOOLS } from '../src/tools/tunnel.js'

/**
 * **게이트 3 — 터널 툴은 자기 `PolicyMeta` 모드로 등록된다 (라운드53 A5).**
 *
 * 게이트 1(grant 격리)과 게이트 2(`forwardOut` 의 동결 dst)는 **코어 게이트**다.
 * 그래서 `ssh_tunnel_open` 을 `local-only` 로 등록하거나 `registerAll` 에 이름 분기를
 * 넣으면 **두 게이트에 한 번도 안 닿는다** — 둘 다 초록인 채로 **무승인·무감사 open** 이
 * 착지한다.
 *
 * `tool-types.ts` 주석이 그 사고를 이미 적어 두었다: 레퍼런스는 여기서 게이트가 빠져
 * **비게이트·무감사 RCE** 가 됐다. 그리고 **가장 싼 착지가 정확히 그 형태**다.
 *
 * 그러므로 이 파일은 **등록 표면**을 본다 — 핸들러 내부가 아니라 "어느 모드로 들어왔나".
 */
describe('게이트 3 — 터널 툴의 등록 표면', () => {
  it('터널 툴 셋이 존재한다', () => {
    expect(TUNNEL_TOOLS.map((t) => t.name).sort()).toEqual([
      'ssh_tunnel_close',
      'ssh_tunnel_list',
      'ssh_tunnel_open',
    ])
  })

  /**
   * **이것이 게이트 3의 핵심 단언이다.** `local-only` 로 등록되면 핸들러가 인자를 무시하고
   * `listHosts()` 만 돌려주므로 승인도 감사도 타지 않는다(`server.ts` 의 그 분기).
   */
  it('터널 툴은 pipeline 도 local-only 도 아닌 전용 모드다', () => {
    for (const t of TUNNEL_TOOLS) {
      expect(t.policy.mode, `${t.name} 이 전용 모드가 아니다`).toBe('tunnel')
    }
  })

  it('ALL_TOOLS 에 터널 툴이 전부 들어 있다 — 등록에서 빠지지 않는다', () => {
    const names = new Set(ALL_TOOLS.map((t) => t.name))
    for (const t of TUNNEL_TOOLS) {
      expect(names.has(t.name), `${t.name} 이 ALL_TOOLS 에 없다`).toBe(true)
    }
  })

  /**
   * ⚠ **여기에 "출력 스키마에 `localPort` 가 없다" 를 쓰려다 공허했다.**
   * `ToolDef` 는 **4필드이고 `outputSchema` 가 없다**(`tool-types.ts` 가 그렇게 적는다) —
   * `t.outputSchema ?? {}` 는 항상 `{}` 라 **무조건 통과**한다.
   *
   * `localPort` 를 모델에게 안 주는 것(설계 §5-1)은 **핸들러의 반환값**에서 잠가야 하고,
   * 그 자리는 `tunnel-wiring.test.ts` 다. 실재하지 않는 표면에 단언을 걸면 방어가 있다고 **믿게 될 뿐**이다.
   */
  it('열기 툴의 인자에 바인드 주소가 없다 — 0.0.0.0 을 고를 자리를 주지 않는다', () => {
    const open = TUNNEL_TOOLS.find((t) => t.name === 'ssh_tunnel_open')
    const json = JSON.stringify(open?.inputSchema.shape ?? {})
    expect(json.includes('bindAddress')).toBe(false)
    expect(json.includes('localPort')).toBe(false)
  })

  /** 모델이 닫는 데 필요한 것은 `tunnelId` 뿐이다 — 터널을 **쓰는 것은 사람**이다. */
  it('닫기 툴은 tunnelId 를 받는다', () => {
    const close = TUNNEL_TOOLS.find((t) => t.name === 'ssh_tunnel_close')
    expect(Object.keys(close?.inputSchema.shape ?? {})).toContain('tunnelId')
  })

  it('설명이 터널 바이트를 읽는 용도가 아님을 말한다', () => {
    const open = TUNNEL_TOOLS.find((t) => t.name === 'ssh_tunnel_open')
    // 모델이 읽는 표면이다 — exec 로 되는 일을 터널로 하지 말라고 적는다.
    expect(open?.description).toMatch(/ssh_exec|프로토콜 세션/)
  })
})
