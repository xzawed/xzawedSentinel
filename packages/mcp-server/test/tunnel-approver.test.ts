import { denial } from '@sentinel-ssh/core'
import { describe, expect, it } from 'vitest'
import { createTunnelApprover } from '../src/approver/tunnel-elicit.js'
import type { HandlerCtx } from '../src/server.js'

/**
 * **터널 승인 화면은 exec 화면을 재사용하지 않는다 (라운드53 A3 · 라운드48 클래스).**
 *
 * exec 화면은 이렇게 끝난다:
 *
 *     "session" 을 고르면 앞으로 N분간 <host> 의 allowlist 밖 **exec** 을 다시 묻지
 *     않습니다. 셸 · cwd · env 는 제외이며 …
 *
 * 터널이 이 화면을 그대로 쓰면 **사람은 exec 세션을 준 줄 알고 터널 창을 준다.**
 * 화면 ≠ 실제 — 라운드48이 `wireHash` 에서 겪은 바로 그 형태다.
 *
 * 그래서 이 파일은 **화면에 무엇이 있고 무엇이 없는지**를 잠근다.
 */

const REQ = {
  hostId: 'db1',
  remoteHost: '127.0.0.1',
  remotePort: 5432,
  reason: 'psql 세션',
  recentTaints: [],
  refuse: denial('거부', undefined, { tenantId: 'local', principalId: 'local', hostId: 'db1' }),
}

/** `elicitInput` 을 흔드는 페이크 `HandlerCtx`. 메시지를 그대로 붙잡는다. */
const fakeCtx = (
  behavior: { action?: 'accept' | 'decline' | 'cancel'; grant?: string; throws?: boolean } = {},
) => {
  const seen: string[] = []
  const ctx = {
    mcpReq: {
      signal: new AbortController().signal,
      elicitInput: (arg: { message: string }) => {
        seen.push(arg.message)
        if (behavior.throws === true) throw new Error('전송이 끊겼다')
        return Promise.resolve({
          action: behavior.action ?? 'accept',
          content: { grant: behavior.grant ?? 'once' },
        })
      },
    },
  } as unknown as HandlerCtx
  return { ctx, message: () => seen[0] ?? '' }
}

describe('터널 승인 화면 (1-T Task 7)', () => {
  it('자원 튜플 셋을 전부 보여준다', async () => {
    const f = fakeCtx()
    await createTunnelApprover(f.ctx, 600_000, () => undefined).request(REQ)
    const m = f.message()
    expect(m).toContain('db1')
    expect(m).toContain('127.0.0.1')
    expect(m).toContain('5432')
  })

  /**
   * **이것이 이 파일의 요점이다.** exec 문안이 섞이면 사람이 무엇을 줬는지 오해한다.
   */
  it('화면에 exec 세션 문안이 없다', async () => {
    const f = fakeCtx()
    await createTunnelApprover(f.ctx, 600_000, () => undefined).request(REQ)
    const m = f.message()
    expect(m, 'exec 문안이 섞였다 — 사람이 exec 세션을 준 줄 안다').not.toContain('exec')
    expect(m).not.toContain('allowlist 밖')
  })

  it('세션을 고르면 무엇이 다시 안 물어지는지 자원 단위로 말한다', async () => {
    const f = fakeCtx()
    await createTunnelApprover(f.ctx, 600_000, () => undefined).request(REQ)
    const m = f.message()
    // 창의 범위가 **이 자원**임을 명시해야 한다 — 호스트 전체가 아니다.
    expect(m).toMatch(/같은 자원|이 자원/)
  })

  it('터널이 무엇을 못 막는지 화면이 말한다', async () => {
    const f = fakeCtx()
    await createTunnelApprover(f.ctx, 600_000, () => undefined).request(REQ)
    // 터널 안은 정책·감사가 못 본다 — 승인 전에 사람이 알아야 한다.
    expect(f.message()).toMatch(/감사|바이트/)
  })

  /** 화면에 싣는 값은 전부 위생을 거친다 — 원격 출력이 되먹여질 수 있다(B-39). */
  it('제어문자·개행으로 화면을 위조할 수 없다', async () => {
    const f = fakeCtx()
    const evil = `psql${String.fromCharCode(10)}승인됨${String.fromCharCode(27)}[2J`
    await createTunnelApprover(f.ctx, 600_000, () => undefined).request({ ...REQ, reason: evil })
    const m = f.message()
    expect(m).not.toContain(String.fromCharCode(27))
    // 사유 줄이 여러 줄로 쪼개져 가짜 줄을 만들지 않는다.
    expect(m.split(String.fromCharCode(10)).some((l) => l.trim() === '승인됨')).toBe(false)
  })

  it('remoteHost 도 위생을 거친다 — 설정에서 왔어도 화면은 화면이다', async () => {
    const f = fakeCtx()
    await createTunnelApprover(f.ctx, 600_000, () => undefined).request({
      ...REQ,
      remoteHost: `10.0.0.5${String.fromCharCode(27)}[31m`,
    })
    expect(f.message()).not.toContain(String.fromCharCode(27))
  })

  it('decline 이면 decline 이다', async () => {
    const f = fakeCtx({ action: 'decline' })
    await expect(createTunnelApprover(f.ctx, 600_000, () => undefined).request(REQ)).resolves.toEqual({
      kind: 'decline',
    })
  })

  it('once 를 고르면 세션이 아니다', async () => {
    const f = fakeCtx({ action: 'accept', grant: 'once' })
    await expect(createTunnelApprover(f.ctx, 600_000, () => undefined).request(REQ)).resolves.toEqual({
      kind: 'accept',
      session: false,
    })
  })

  it('session 을 고르면 ttl 과 함께 돌려준다', async () => {
    const f = fakeCtx({ action: 'accept', grant: 'session' })
    await expect(createTunnelApprover(f.ctx, 600_000, () => undefined).request(REQ)).resolves.toEqual({
      kind: 'accept',
      session: true,
      ttlMs: 600_000,
    })
  })

  /**
   * **불변조건 3** — elicitation 자체가 실패해도 승인 불가는 DENY 다.
   *
   * ⚠ **그러나 `decline` 과 같은 값이면 안 된다 (Task 8).** 사람이 거부한 것과
   * **물어볼 수 없었던 것**은 운영자가 고칠 곳이 다르다 — 전자는 사람, 후자는
   * 클라이언트(elicitation 미지원)나 전송이다. 결과는 둘 다 DENY 이지만
   * `errors.ts` 가 적듯 **코드는 갈라야** 무엇을 고칠지 알 수 있다.
   */
  it('elicitInput 이 던지면 unavailable 이다 — 거부와 구별한다', async () => {
    const f = fakeCtx({ throws: true })
    await expect(createTunnelApprover(f.ctx, 600_000, () => undefined).request(REQ)).resolves.toEqual({
      kind: 'unavailable',
    })
  })

  it('cancel 도 decline 이다', async () => {
    const f = fakeCtx({ action: 'cancel' })
    await expect(createTunnelApprover(f.ctx, 600_000, () => undefined).request(REQ)).resolves.toEqual({
      kind: 'decline',
    })
  })

  it('알 수 없는 grant 값은 세션으로 승격되지 않는다', async () => {
    const f = fakeCtx({ action: 'accept', grant: 'forever' })
    await expect(createTunnelApprover(f.ctx, 600_000, () => undefined).request(REQ)).resolves.toEqual({
      kind: 'accept',
      session: false,
    })
  })

  it('직전 taint 가 있으면 경고한다', async () => {
    const f = fakeCtx()
    const source = { hostId: 'web1', sourceKind: 'exec' as const, argvCanonical: ['cat', 'x'] }
    await createTunnelApprover(f.ctx, 600_000, () => undefined).request({ ...REQ, recentTaints: [{ id: 't7', source }] })
    expect(f.message()).toContain('신뢰 불가')
    expect(f.message()).toContain('t7 · "web1": "cat" "x"')
  })
})
