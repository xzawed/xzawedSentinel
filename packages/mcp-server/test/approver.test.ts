import { describe, expect, it } from 'vitest'
import { createElicitApprover } from '../src/approver/elicit.js'

type Captured = { message: string }
const ctxWith = (action: string, content?: Record<string, unknown>) => {
  const seen: Captured[] = []
  const ctx = {
    mcpReq: {
      signal: new AbortController().signal,
      elicitInput: (p: { message: string }) => {
        seen.push({ message: p.message })
        return Promise.resolve({ action, ...(content === undefined ? {} : { content }) })
      },
    },
  }
  return { ctx: ctx as never, seen }
}

const req = {
  principal: { tenantId: 'local', id: 'local', source: 'stdio-local' },
  hostId: 'web1',
  sourceKind: 'exec' as const,
  argvCanonical: ['systemctl', 'restart', 'nginx'],
  cwd: null,
  envKeys: [],
  wireHash: 'sha256:' + 'a'.repeat(64),
  reason: 'allowlist 에 매칭되는 규칙이 없다',
  recentTaints: [],
  scope: {
    tenantId: 'local', principalId: 'local', hostId: 'web1',
    sourceKind: 'exec' as const, policyEpoch: 'p1', inventoryEpoch: 'i1',
  },
}

describe('elicitation Approver', () => {
  it('decline 은 decline 이다', async () => {
    const { ctx } = ctxWith('decline')
    expect(await createElicitApprover(ctx, 300_000).request(req as never))
      .toEqual({ kind: 'decline' })
  })

  it('cancel 도 decline 이다 — 무응답은 거부다 (불변조건 3)', async () => {
    const { ctx } = ctxWith('cancel')
    expect(await createElicitApprover(ctx, 300_000).request(req as never))
      .toEqual({ kind: 'decline' })
  })

  it('once 를 고르면 세션이 아니다 — 세션은 기본값이 아니다', async () => {
    const { ctx } = ctxWith('accept', { grant: 'once' })
    expect(await createElicitApprover(ctx, 300_000).request(req as never))
      .toEqual({ kind: 'accept', session: false })
  })

  it('session 을 고르면 TTL 이 실린다', async () => {
    const { ctx } = ctxWith('accept', { grant: 'session' })
    expect(await createElicitApprover(ctx, 300_000).request(req as never))
      .toEqual({ kind: 'accept', session: true, ttlMs: 300_000 })
  })

  it('content 가 없으면 세션이 아니다 — 모르면 좁은 쪽', async () => {
    const { ctx } = ctxWith('accept')
    expect(await createElicitApprover(ctx, 300_000).request(req as never))
      .toEqual({ kind: 'accept', session: false })
  })

  it('화면이 범위를 말한다 — 안 말하면 df -h 승인이 조용히 창을 연다', async () => {
    const { ctx, seen } = ctxWith('accept', { grant: 'once' })
    await createElicitApprover(ctx, 300_000).request(req as never)
    const m = seen[0]?.message ?? ''
    expect(m).toContain('web1')
    expect(m, '기간을 말해야 한다').toMatch(/5\s*분|300/)
    expect(m, '제외 대상을 말해야 한다').toMatch(/셸|shell/)
  })
})
