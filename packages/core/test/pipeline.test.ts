import { describe, expect, it } from 'vitest'
import { createMemoryAuditSink, verifyChain, type AuditRecord } from '../src/audit/chain.js'
import { parseConfig } from '../src/config/load.js'
import { SentinelError } from '../src/errors.js'
import { createFileInventory } from '../src/inventory/file-inventory.js'
import { createPolicyEngine } from '../src/policy/engine.js'
import { localPrincipal } from '../src/principal.js'
import { createTaintSession } from '../src/taint/session.js'
import type { RawResult } from '../src/ssh/collect.js'
import type { SshAdapter } from '../src/ssh/exec.js'
import { runPipeline, type PipelineDeps } from '../src/pipeline.js'

/**
 * **모든 원격 작업이 여기를 통과한다.** `inventory.resolve()` 를 호출하는 유일한 파일이고,
 * **보안 불변조건 1(무감사 실행 금지)이 실제로 집행되는 지점**이다.
 *
 * 라운드37(사전 검증)이 계획 스니펫에서 연 것들. 전부 실측으로 재현했다:
 *
 *     R37-01  `begin` 성공 뒤 `end` 쓰기가 던지면 **원래 오류가 가려지고** 결말이 없다.
 *             `timeoutMs` 계산이 try 밖이라 거기서 던져도 catch 에 안 들어간다
 *     R37-02  **착지한 싱크가 스니펫의 `end` 를 거절한다.** Task 9 가 `tenantId`·`beginSeq`
 *             를 필수로 만들었는데 스니펫은 안 넣는다 — 실측: `AUDIT_WRITE_FAILED`,
 *             체인에 `begin` 만 남는다. 즉 **어댑터가 던질 때마다 결말이 사라진다**
 *     R37-03  epoch 재확인이 `rec.inventoryEpoch !== host.inventoryEpoch` 인데, 착지한
 *             `vet` 이 그 필드를 **`host` 에서 파생**하므로 항진명제다(실측 `true`).
 *             live 축은 `deps.inventory.epoch` 인데 스니펫은 한 번도 안 읽는다
 */

const cfg = (over: Record<string, unknown> = {}) =>
  parseConfig({
    tenantId: 'local',
    hosts: [
      { id: 'web1', hostname: '10.0.0.11', user: 'deploy', auth: { kind: 'agent' } },
      { id: 'db1', hostname: '10.0.0.12', user: 'deploy', auth: { kind: 'agent' } },
    ],
    policy: { autoAllow: [{ argv0: 'df', args: [{ arg: '-h' }] }] },
    ...over,
  })

const raw = (over: Partial<RawResult> = {}): RawResult => ({
  stdout: Buffer.from('hello'),
  stderr: Buffer.alloc(0),
  bytesRawStdout: 5,
  bytesRawStderr: 0,
  truncated: false,
  exitCode: 0,
  exitSignal: null,
  coreDumped: false,
  timedOut: false,
  ...over,
})

const okAdapter = (over: Partial<RawResult> = {}): SshAdapter => ({
  exec: () => Promise.resolve(raw(over)),
})
/** 어댑터가 던지는 상황. `Promise.reject` 대신 async throw 를 쓴다 —
  * lint 의 prefer-promise-reject-errors 가 `unknown` 거부를 막는데, 우리는 **코드 없는
  * 오류**(bare Error)도 시험해야 한다. 그것이 B-2 의 절반이다. */
const throwingAdapter = (e: unknown): SshAdapter => ({
  // eslint-disable-next-line @typescript-eslint/require-await
  exec: async () => {
    throw e
  },
})

const deps = (over: Partial<PipelineDeps> = {}): PipelineDeps => {
  const c = cfg()
  return {
    inventory: createFileInventory(c),
    policy: createPolicyEngine(c),
    adapter: okAdapter(),
    audit: createMemoryAuditSink(() => new Date(0)),
    taint: createTaintSession(),
    ...over,
  }
}

const P = localPrincipal('local')
const EXEC = { kind: 'exec', argv: ['df', '-h'] } as const
const DENIED = { kind: 'exec', argv: ['rm', '-rf', '/'] } as const
const run = (d: PipelineDeps, intent: unknown = EXEC, signal = new AbortController().signal) =>
  runPipeline(d, P, 'web1', intent as typeof EXEC, signal)

const types = (d: PipelineDeps): string[] => d.audit.read('local').map((r) => r.type)
const codeOf = async (p: Promise<unknown>): Promise<string> => {
  try {
    await p
  } catch (e) {
    expect(e).toBeInstanceOf(SentinelError)
    return (e as SentinelError).code
  }
  throw new Error('거부되지 않았다')
}

describe('runPipeline — 정상 경로', () => {
  it('allowlist 에 맞는 명령을 실행하고 봉투를 돌려준다', async () => {
    const d = deps()
    const r = await run(d)
    expect(r.structured.exitCode).toBe(0)
    expect(r.text).toContain('hello')
    expect(r.text).toMatch(/^<untrusted-output-[0-9a-f]{12} /)
  })

  it('감사에 begin 과 end 가 짝으로 남는다', async () => {
    const d = deps()
    await run(d)
    expect(types(d)).toEqual(['begin', 'end'])
    expect(verifyChain(d.audit.read('local'), undefined, 'local')).toMatchObject({ ok: true })
  })

  /**
   * **R37-02 — `end` 가 `begin` 을 실제로 가리켜야 한다.**
   *
   * `beginSeq` 가 없으면 같은 명령의 두 실행이 구분되지 않고, `verifyChain` 도 짝을
   * 보지 않는다(실측: `beginSeq` 없이도 `{ok:true}`).
   */
  it('end 가 begin 의 seq 를 가리킨다', async () => {
    const d = deps()
    await run(d)
    const rows = d.audit.read('local')
    const begin = rows[0] as AuditRecord & { seq: number }
    const end = rows[1] as AuditRecord & { beginSeq?: number }
    expect(end.beginSeq).toBe(begin.seq)
  })

  it('연속 두 실행의 end 가 서로의 begin 을 가리키지 않는다', async () => {
    const d = deps()
    await run(d)
    await run(d)
    const rows = d.audit.read('local') as (AuditRecord & { beginSeq?: number })[]
    expect(rows.map((r) => r.type)).toEqual(['begin', 'end', 'begin', 'end'])
    expect(rows[1]?.beginSeq).toBe(1)
    expect(rows[3]?.beginSeq).toBe(3)
  })

  it('taint 를 발급하고 봉투에 싣는다', async () => {
    const d = deps()
    const r = await run(d)
    expect(r.structured.taintId).toBe('t1')
    expect(r.text).toContain('taint="t1"')
    expect(d.taint.recent(1)[0]?.source).toMatchObject({ hostId: 'web1', sourceKind: 'exec' })
  })

  it('exit≠0 은 성공한 툴 호출이다 — 던지지 않는다', async () => {
    const d = deps({ adapter: okAdapter({ exitCode: 2 }) })
    const r = await run(d)
    expect(r.structured.exitCode).toBe(2)
    expect(types(d)).toEqual(['begin', 'end'])
  })

  it('structuredContent 가 스펙 §6-5 의 12필드다', async () => {
    // §7-1 흐름도의 5필드는 축약이다 — §11 이 §6-5 를 고정 지점으로 지목한다.
    const r = await run(deps({ adapter: okAdapter({ truncated: true, bytesRawStdout: 100 }) }))
    expect(Object.keys(r.structured).sort()).toEqual([
      'auditIncomplete',
      'bytesRaw',
      'bytesReturned',
      'coreDumped',
      'decision',
      'exitCode',
      'exitSignal',
      'hostId',
      'taintId',
      'timedOut',
      'truncated',
      'wireHash',
    ])
  })

  it('bytesRaw 는 두 스트림의 합이다', async () => {
    const d = deps({ adapter: okAdapter({ bytesRawStdout: 30, bytesRawStderr: 12 }) })
    expect((await run(d)).structured.bytesRaw).toBe(42)
  })
})

describe('runPipeline — 실행 전 거부는 결말을 남기지 않는다', () => {
  it('미등록 호스트는 HOST_NOT_FOUND 이고 begin 이 없다', async () => {
    const d = deps()
    expect(await codeOf(runPipeline(d, P, 'nope', EXEC, new AbortController().signal))).toBe(
      'HOST_NOT_FOUND',
    )
    expect(types(d)).toEqual(['security'])
  })

  it('allowlist 밖은 승인 경로가 없으므로 거부다 (A단계 절단)', async () => {
    const d = deps()
    expect(await codeOf(run(d, DENIED))).toBe('APPROVAL_UNAVAILABLE')
    expect(types(d)).toEqual(['security'])
  })

  it('다른 테넌트는 HOST_NOT_FOUND 다', async () => {
    const d = deps()
    const other = { tenantId: 'other', id: 'x', source: 'stdio-local' } as const
    expect(
      await codeOf(runPipeline(d, other, 'web1', EXEC, new AbortController().signal)),
    ).toBe('HOST_NOT_FOUND')
  })

  it('조립 불가 인자는 UNQUOTABLE_ARG 이고 실행하지 않는다', async () => {
    let called = false
    const d = deps({ adapter: { exec: () => { called = true; return Promise.resolve(raw()) } } })
    expect(await codeOf(run(d, { kind: 'exec', argv: ['df', 'a\0b'] }))).toBe('UNQUOTABLE_ARG')
    expect(called).toBe(false)
  })

  /** 불변조건 1 — `audit.begin` 이 실패하면 실행하지 않는다. */
  it('audit.begin 이 실패하면 실행하지 않는다', async () => {
    let called = false
    const d = deps({
      audit: {
        append: () => {
          throw new SentinelError('AUDIT_WRITE_FAILED', '디스크 가득')
        },
        read: () => [],
      },
      adapter: { exec: () => { called = true; return Promise.resolve(raw()) } },
    })
    expect(await codeOf(run(d))).toBe('AUDIT_WRITE_FAILED')
    expect(called).toBe(false)
  })

  it('이미 abort 된 signal 이면 아무것도 하지 않는다', async () => {
    const ac = new AbortController()
    ac.abort()
    const d = deps()
    expect(await codeOf(run(d, EXEC, ac.signal))).toBe('ABORTED')
    expect(types(d)).toEqual(['security'])
  })
})

/**
 * **R37-01 · R37-02 — 실행 이후에는 무슨 일이 있어도 결말이 남는다.**
 *
 * 불변조건 1 이 요구하는 것은 "실행 전 `begin`" 만이 아니라 **모든 실행에 결말이 남는 것**
 * 이다. 그리고 호스트키 미등록·연결 실패는 **드문 경로가 아니라 기대되는 경로**다 —
 * 운영자가 `trust add` 를 하기 전까지 모든 호출이 거기로 온다.
 */
describe('runPipeline — begin 이후의 모든 경로에 end 가 남는다', () => {
  it.each([
    ['어댑터가 SentinelError 를 던짐', new SentinelError('SSH_CONNECT_FAILED', '연결 실패')],
    ['어댑터가 호스트키 불일치를 던짐', new SentinelError('HOST_KEY_MISMATCH', '키가 바뀌었다')],
    ['어댑터가 코드 없는 오류를 던짐', new Error('예상 못 한 것')],
  ])('%s 에도 end 가 남는다', async (_label, err) => {
    const d = deps({ adapter: throwingAdapter(err) })
    await expect(run(d)).rejects.toThrow()
    expect(types(d)).toEqual(['begin', 'end'])
    const end = d.audit.read('local')[1] as AuditRecord & {
      auditIncomplete?: boolean
      error?: string
      beginSeq?: number
    }
    expect(end.auditIncomplete).toBe(true)
    expect(end.beginSeq).toBe(1)
    expect(verifyChain(d.audit.read('local'), undefined, 'local')).toMatchObject({ ok: true })
  })

  it('코드 없는 오류도 코드 있는 오류로 바꿔 던진다', async () => {
    // bare Error 가 새면 Task 12 의 SentinelError 매핑과 securityEvent(e.code) 가 깨진다.
    const d = deps({ adapter: throwingAdapter(new Error('예상 못 한 것')) })
    expect(await codeOf(run(d))).toBe('INTERNAL')
  })

  it('SentinelError 는 코드를 보존한다', async () => {
    const d = deps({ adapter: throwingAdapter(new SentinelError('TIMEOUT', '초과')) })
    expect(await codeOf(run(d))).toBe('TIMEOUT')
    const end = d.audit.read('local')[1] as AuditRecord & { error?: string }
    expect(end.error).toBe('TIMEOUT')
  })

  /**
   * **R37-01 — 결말 쓰기가 실패해도 원래 오류를 가리면 안 된다.**
   *
   * 실측: 스니펫 모양이면 `end` 쓰기의 오류(`디스크 가득`)가 밖으로 나가고 원래 원인
   * (`adapter.exec 실패`)이 사라진다. 운영자는 잘못된 곳을 보게 된다.
   */
  it('end 쓰기가 실패해도 원래 오류가 나간다', async () => {
    const inner = createMemoryAuditSink(() => new Date(0))
    const d = deps({
      adapter: throwingAdapter(new SentinelError('SSH_CONNECT_FAILED', '연결 실패')),
      audit: {
        append: (t, ev) => {
          if (ev.type === 'end') throw new SentinelError('AUDIT_WRITE_FAILED', '디스크 가득')
          return inner.append(t, ev)
        },
        read: (t) => inner.read(t),
      },
    })
    expect(await codeOf(run(d))).toBe('SSH_CONNECT_FAILED')
  })

  it('봉투가 던져도 end 가 남는다', async () => {
    // nonce 고갈은 execute **이후**에 던진다 — 원격은 이미 실행됐다.
    // 본문이 고정 nonce 를 품게 해서 8회 재뽑기를 전부 실패시킨다.
    const d = deps({
      adapter: okAdapter({ stdout: Buffer.from('aabbccddeeff') }),
      nonceSource: () => 'aabbccddeeff',
    })
    expect(await codeOf(run(d))).toBe('INTERNAL')
    expect(types(d)).toEqual(['begin', 'end'])
  })

  it('begin 이후 abort 돼도 end 가 남는다', async () => {
    const ac = new AbortController()
    const d = deps({
      adapter: {
        exec: () => {
          ac.abort()
          return Promise.reject(new SentinelError('ABORTED', '취소됐다'))
        },
      },
    })
    await expect(run(d, EXEC, ac.signal)).rejects.toThrow()
    expect(types(d)).toEqual(['begin', 'end'])
  })
})

/**
 * **R37-03 — epoch 재확인은 live 값과 비교해야 한다.**
 *
 * 스니펫은 `rec.inventoryEpoch !== host.inventoryEpoch` 였는데, 착지한 `vet` 이 그
 * 필드를 **`host` 에서 파생**하므로 **항진명제**다(실측 `true`). live 축은
 * `deps.inventory.epoch` 이고 스니펫은 그것을 한 번도 읽지 않는다.
 */
describe('runPipeline — epoch 재확인 (R37-03)', () => {
  it('검증 이후 인벤토리가 바뀌면 실행하지 않는다', async () => {
    const c = cfg()
    const inv = createFileInventory(c)
    let called = false
    const d = deps({
      inventory: {
        epoch: 'stale-epoch', // live 축이 vet 시점과 다르다
        resolve: (p, n) => inv.resolve(p, n),
        list: (p) => inv.list(p),
      },
      adapter: { exec: () => { called = true; return Promise.resolve(raw()) } },
    })
    expect(await codeOf(run(d))).toBe('EPOCH_MISMATCH')
    expect(called).toBe(false)
    expect(types(d)).toEqual(['security'])
  })

  /**
   * **승인 `await` 가 만드는 실제 창.** 판정과 `vet` 사이에 정책이 바뀌면 낡은 결정이
   * 새 도장으로 통과한다 — 그래서 도장은 **판정 시점의 epoch** 이어야 한다.
   */
  it('승인 대기 중 정책이 바뀌면 실행하지 않는다', async () => {
    const c = cfg()
    const pol = createPolicyEngine(c)
    let called = false
    const live = { epoch: pol.epoch, evaluate: pol.evaluate.bind(pol) }
    const d = deps({
      policy: live,
      approver: {
        request: () => {
          live.epoch = 'changed-during-approval' // 승인 대기 중 핫리로드
          return Promise.resolve('accept' as const)
        },
      },
      adapter: { exec: () => { called = true; return Promise.resolve(raw()) } },
    })
    expect(await codeOf(run(d, { kind: 'exec', argv: ['rm', '-rf', '/tmp/x'] }))).toBe(
      'EPOCH_MISMATCH',
    )
    expect(called).toBe(false)
  })
  it('바뀌지 않으면 통과한다 (오탐 가드)', async () => {
    const d = deps()
    await expect(run(d)).resolves.toBeDefined()
  })
})

/**
 * **B-33 — 승인 화면과 감사가 비밀을 보지 않는다.**
 *
 * `wire.text` 는 `PGPASSWORD='hunter2' 'psql'` 을 담는다. 싱크가 셋이었다 —
 * 감사(Task 9) · 승인 화면(여기) · taint(Task 10). 앞의 둘은 닫혔고 여기가 마지막이다.
 */
describe('B-33 — 세 싱크 어디에도 env 값이 없다', () => {
  const withEnv = { kind: 'exec', argv: ['df', '-h'], env: { PGPASSWORD: 'hunter2' } } as const

  it('감사 begin 에 env 값도 wireText 도 없다', async () => {
    const d = deps()
    // env 가 있으면 auto-allow 되지 않으므로 승인 경로다 — A단계에서는 거부된다.
    await codeOf(run(d, withEnv))
    expect(JSON.stringify(d.audit.read('local'))).not.toContain('hunter2')
  })

  it('승인 요청에 env 값도 wireText 도 없다', async () => {
    const seen: unknown[] = []
    const d = deps({
      approver: {
        request: (req) => {
          seen.push(req)
          return Promise.resolve('decline')
        },
      },
    })
    await codeOf(run(d, withEnv))
    expect(seen).toHaveLength(1)
    expect(JSON.stringify(seen[0])).not.toContain('hunter2')
    expect(JSON.stringify(seen[0])).not.toContain('PGPASSWORD=')
    expect(seen[0]).toMatchObject({ hostId: 'web1' })
  })

  it('승인 요청은 env 이름은 보여준다 — 무엇을 승인하는지 알아야 한다', async () => {
    const seen: unknown[] = []
    const d = deps({
      approver: {
        request: (req) => {
          seen.push(req)
          return Promise.resolve('decline')
        },
      },
    })
    await codeOf(run(d, withEnv))
    expect(JSON.stringify(seen[0])).toContain('PGPASSWORD')
  })

  it('승인되면 실행하고 decision 이 approved 다', async () => {
    const d = deps({ approver: { request: () => Promise.resolve('accept') } })
    const r = await run(d, withEnv)
    expect(r.structured.decision).toBe('approved')
    expect(types(d)).toEqual(['begin', 'end'])
  })

  it('거부되면 APPROVAL_DENIED 이고 실행하지 않는다', async () => {
    let called = false
    const d = deps({
      approver: { request: () => Promise.resolve('decline') },
      adapter: { exec: () => { called = true; return Promise.resolve(raw()) } },
    })
    expect(await codeOf(run(d, withEnv))).toBe('APPROVAL_DENIED')
    expect(called).toBe(false)
  })
})
