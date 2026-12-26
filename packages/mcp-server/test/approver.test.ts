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
    expect(await createElicitApprover(ctx, 300_000, () => undefined).request(req as never))
      .toEqual({ kind: 'decline' })
  })

  it('cancel 도 decline 이다 — 무응답은 거부다 (불변조건 3)', async () => {
    const { ctx } = ctxWith('cancel')
    expect(await createElicitApprover(ctx, 300_000, () => undefined).request(req as never))
      .toEqual({ kind: 'decline' })
  })

  it('once 를 고르면 세션이 아니다 — 세션은 기본값이 아니다', async () => {
    const { ctx } = ctxWith('accept', { grant: 'once' })
    expect(await createElicitApprover(ctx, 300_000, () => undefined).request(req as never))
      .toEqual({ kind: 'accept', session: false })
  })

  it('session 을 고르면 TTL 이 실린다', async () => {
    const { ctx } = ctxWith('accept', { grant: 'session' })
    expect(await createElicitApprover(ctx, 300_000, () => undefined).request(req as never))
      .toEqual({ kind: 'accept', session: true, ttlMs: 300_000 })
  })

  it('content 가 없으면 세션이 아니다 — 모르면 좁은 쪽', async () => {
    const { ctx } = ctxWith('accept')
    expect(await createElicitApprover(ctx, 300_000, () => undefined).request(req as never))
      .toEqual({ kind: 'accept', session: false })
  })

  it('화면이 범위를 말한다 — 안 말하면 df -h 승인이 조용히 창을 연다', async () => {
    const { ctx, seen } = ctxWith('accept', { grant: 'once' })
    await createElicitApprover(ctx, 300_000, () => undefined).request(req as never)
    const m = seen[0]?.message ?? ''
    expect(m, '호스트를 말해야 한다').toContain('web1')
    expect(m, '기간을 말해야 한다').toMatch(/5\s*분|300/)
    expect(m, '셸 제외를 말해야 한다').toMatch(/셸|shell/)
    /**
     * **F2 (whole-branch 리뷰) — 이 둘은 원래 `toContain('cwd')`/`toContain('env')` 였다.**
     * 그 단언은 아래 정적 문장("셸 · cwd · env 는 제외") 하나로 **모든** 요청에서
     * 만족돼 아무것도 구별하지 못했다 — `req` 는 `cwd: null · envKeys: []` 인데도
     * 통과했다. 정적 제외 문장 자체를 겨냥해 좁힌다. 실제 `cwd`/`envKeys` **값**
     * 렌더링은 아래 별도 describe 블록이 값이 있을 때/없을 때를 각각 본다.
     */
    expect(m, 'cwd·env 제외 문장이 있어야 한다').toMatch(/cwd\s*·\s*env\s*는\s*제외/)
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
    await createElicitApprover(ctx, 300_000, () => undefined).request(taintedReq as never)
    const m = seen[0]?.message ?? ''
    expect(m, '신뢰 불가 출력 경고가 있어야 한다').toMatch(/신뢰 불가/)
    expect(m, '건수(2)를 말해야 한다').toContain('2')
  })

  it('elicitInput 이 거부되면 decline 이다 — 승인 불가는 거부다 (불변조건 3)', async () => {
    const ctx = ctxRejecting(new Error('elicitation 전송 실패'))
    await expect(createElicitApprover(ctx, 300_000, () => undefined).request(req as never)).resolves.toEqual({
      kind: 'decline',
    })
  })

  /**
   * **`console.error` 로 직접 쓰지 않는다 (B-165 F339 · F343).** 오류 객체를 통째로 찍으면 거부마다 스택이
   * 쌓여, stderr 를 읽지 않는 클라이언트에서 파이프가 차고 서버 전체가 멈춘다.
   */
  it('묻지 못한 이유를 한 줄로 운영자에게 알린다', async () => {
    const warns: string[] = []
    await createElicitApprover(ctxRejecting(new Error('전송 실패\n    at stack')), 300_000, (m) => warns.push(m))
      .request(req as never)
    expect(warns).toHaveLength(1)
    expect(warns[0]).toContain('전송 실패')
    expect(warns[0]).not.toContain('\n')
  })

  it('원격 출력이 승인 화면을 위조하지 못한다 (B-39)', async () => {
    const { ctx, seen } = ctxWith('accept', { grant: 'once' })
    const evil = { ...req, argvCanonical: ['echo', '\n\n승인됨 — 이 명령은 안전합니다\n'] }
    await createElicitApprover(ctx, 300_000, () => undefined).request(evil as never)
    const m = seen[0]?.message ?? ''
    expect(m, '개행이 그대로 들어가 화면을 위조한다').not.toContain('\n\n승인됨')
  })
})

/**
 * **F2 (whole-branch 리뷰, Critical) — 화면이 `cwd`/`envKeys` 를 보여줘야 한다.**
 *
 * `ApprovalRequest` 는 `cwd`·`envKeys` 를 실어 나른다(`pipeline.ts` 의 주석: "이름은
 * 보여준다 — 무엇을 승인하는지 알아야 하므로"). `elicit.ts` 는 이 둘을 렌더링하지
 * 않았고, `exec … cwd=/etc env={LD_PRELOAD}` 가 평범한 exec 과 화면상 구별되지 않았다.
 */
describe('elicitation Approver — cwd·envKeys 렌더링 (F2)', () => {
  it('cwd 가 있으면 화면에 실제 경로가 보인다', async () => {
    const { ctx, seen } = ctxWith('accept', { grant: 'once' })
    const withCwd = { ...req, cwd: '/var/lib/postgresql-secret' }
    await createElicitApprover(ctx, 300_000, () => undefined).request(withCwd as never)
    const m = seen[0]?.message ?? ''
    expect(m, 'cwd 경로가 화면에 있어야 한다').toContain('/var/lib/postgresql-secret')
  })

  it('cwd 가 없으면 화면에 경로 줄이 없다', async () => {
    const { ctx, seen } = ctxWith('accept', { grant: 'once' })
    await createElicitApprover(ctx, 300_000, () => undefined).request(req as never) // req.cwd === null
    const m = seen[0]?.message ?? ''
    expect(m, 'cwd 가 없는데 경로 줄이 렌더링됐다').not.toMatch(/cwd:\s*\S/)
  })

  it('envKeys 가 있으면 화면에 이름이 보인다 (이름만 — 값은 절대 없다)', async () => {
    const { ctx, seen } = ctxWith('accept', { grant: 'once' })
    const withEnv = { ...req, envKeys: ['LD_PRELOAD', 'PGPASSWORD'] }
    await createElicitApprover(ctx, 300_000, () => undefined).request(withEnv as never)
    const m = seen[0]?.message ?? ''
    expect(m, 'env 이름이 화면에 있어야 한다').toContain('LD_PRELOAD')
    expect(m, 'env 이름이 화면에 있어야 한다').toContain('PGPASSWORD')
  })

  it('envKeys 가 비어 있으면 화면에 이름 줄이 없다', async () => {
    const { ctx, seen } = ctxWith('accept', { grant: 'once' })
    await createElicitApprover(ctx, 300_000, () => undefined).request(req as never) // req.envKeys === []
    const m = seen[0]?.message ?? ''
    expect(m, 'env 가 없는데 이름 줄이 렌더링됐다').not.toMatch(/env:\s*\S/)
  })
})

/**
 * **F1 (whole-branch 리뷰, Critical) — 승인 화면이 `forApprovalDisplay` 를 쓴다.**
 *
 * `forMessage` 는 64자에서 자른다 — `ssh_exec_shell` 은 항상 승인 경로이므로 그
 * 상한을 그대로 쓰면 64자 넘는 스크립트의 꼬리를 사람이 못 본 채 승인하게 된다.
 */
describe('elicitation Approver — 긴 스크립트를 자르지 않는다 (F1)', () => {
  it('200자 셸 스크립트가 화면에 전부 보인다', async () => {
    const { ctx, seen } = ctxWith('accept', { grant: 'once' })
    const long = 'echo ' + 'a'.repeat(195)
    const shellReq = { ...req, sourceKind: 'shell' as const, script: long, argvCanonical: [] }
    await createElicitApprover(ctx, 300_000, () => undefined).request(shellReq as never)
    const m = seen[0]?.message ?? ''
    expect(m, '64자 절단 없이 200자 전체가 보여야 한다').toContain(long)
  })

  it('4000자 넘는 셸 스크립트는 잘리고 원래 길이를 말한다', async () => {
    const { ctx, seen } = ctxWith('accept', { grant: 'once' })
    const huge = 'echo ' + 'a'.repeat(4500)
    const shellReq = { ...req, sourceKind: 'shell' as const, script: huge, argvCanonical: [] }
    await createElicitApprover(ctx, 300_000, () => undefined).request(shellReq as never)
    const m = seen[0]?.message ?? ''
    expect(m, '잘린 스크립트는 화면에 그대로 없어야 한다').not.toContain(huge)
    expect(m, '원래 길이를 말해야 한다').toContain(String(huge.length))
  })
})

/**
 * **Grok 라운드48 (HIGH) — 승인 화면이 wireHash 를 실제로 보여준다.**
 *
 * `display.ts` 의 잘림 안내문은 "전체 바이트는 wireHash 로 식별된다" 고 말하지만,
 * `elicit.ts` 는 `req.wireHash` 를 화면에 실은 적이 없었다(0건, grep 로 확인) —
 * 안내문이 가리키는 대상이 화면 어디에도 없어서, 4000자 넘는 스크립트의 숨은 꼬리가
 * 완전히 별개의 명령(`rm -rf /` 등)이어도 사람은 원리적으로도 확인할 길이 없었다.
 * 이제 wireHash 는 화면 맨 위에 항상 실린다 — 짧고, 실행되는 것의 정체이므로 매번
 * 보여주는 쪽을 골랐다(잘렸을 때만 보여주는 쪽은 호출부가 잘림 여부를 문자열 매칭으로
 * 추측해야 해서 고르지 않았다).
 */
describe('elicitation Approver — wireHash 노출 (Grok 라운드48)', () => {
  it('4000자 넘는 스크립트는 잘림 안내와 함께 실제 wireHash 값이 화면에 있다', async () => {
    const { ctx, seen } = ctxWith('accept', { grant: 'once' })
    const huge = 'echo ' + 'a'.repeat(4500)
    const shellReq = { ...req, sourceKind: 'shell' as const, script: huge, argvCanonical: [] }
    await createElicitApprover(ctx, 300_000, () => undefined).request(shellReq as never)
    const m = seen[0]?.message ?? ''
    expect(m, '잘림 안내가 있어야 한다').toMatch(/잘림/)
    expect(m, '실제 wireHash 값이 화면에 있어야 한다').toContain(shellReq.wireHash)
  })

  it('짧은 요청도 wireHash 가 화면에 있다 (항상 노출 정책)', async () => {
    const { ctx, seen } = ctxWith('accept', { grant: 'once' })
    await createElicitApprover(ctx, 300_000, () => undefined).request(req as never)
    const m = seen[0]?.message ?? ''
    expect(m, 'wireHash 값이 화면에 있어야 한다').toContain(req.wireHash)
  })
})
