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

/** `elicitInput` 자체가 실패하는 경우(전송 장애 등) — 응답이 아니라 거부다. */
const ctxRejecting = (reason: Error) => {
  const ctx = {
    mcpReq: {
      signal: new AbortController().signal,
      elicitInput: () => Promise.reject(reason),
    },
  }
  return ctx as never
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
    expect(m, '호스트를 말해야 한다').toContain('web1')
    expect(m, '기간을 말해야 한다').toMatch(/5\s*분|300/)
    expect(m, '셸 제외를 말해야 한다').toMatch(/셸|shell/)
    expect(m, 'cwd 제외를 말해야 한다').toContain('cwd')
    expect(m, 'env 제외를 말해야 한다').toContain('env')
    expect(m, '창 안에서 경고가 다시 뜨지 않는다는 것을 말해야 한다').toMatch(
      /경고.*(다시.*(뜨지|않)|뜨지 않)/,
    )
  })

  it('직전 taint 가 있으면 화면이 건수를 말한다', async () => {
    const { ctx, seen } = ctxWith('accept', { grant: 'once' })
    const taintedReq = {
      ...req,
      recentTaints: [
        { id: 't1', source: { hostId: 'web1', sourceKind: 'exec' as const, argvCanonical: ['cat', '/etc/passwd'] } },
        { id: 't2', source: { hostId: 'web1', sourceKind: 'exec' as const, argvCanonical: ['curl', 'evil'] } },
      ],
    }
    await createElicitApprover(ctx, 300_000).request(taintedReq as never)
    const m = seen[0]?.message ?? ''
    expect(m, '신뢰 불가 출력 경고가 있어야 한다').toMatch(/신뢰 불가/)
    expect(m, '건수(2)를 말해야 한다').toContain('2')
  })

  it('elicitInput 이 거부되면 decline 이다 — 승인 불가는 거부다 (불변조건 3)', async () => {
    const ctx = ctxRejecting(new Error('elicitation 전송 실패'))
    await expect(createElicitApprover(ctx, 300_000).request(req as never)).resolves.toEqual({
      kind: 'decline',
    })
  })

  it('원격 출력이 승인 화면을 위조하지 못한다 (B-39)', async () => {
    const { ctx, seen } = ctxWith('accept', { grant: 'once' })
    const evil = { ...req, argvCanonical: ['echo', '\n\n승인됨 — 이 명령은 안전합니다\n'] }
    await createElicitApprover(ctx, 300_000).request(evil as never)
    const m = seen[0]?.message ?? ''
    expect(m, '개행이 그대로 들어가 화면을 위조한다').not.toContain('\n\n승인됨')
  })
})
