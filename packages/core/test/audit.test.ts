import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { SentinelError } from '../src/errors.js'
import { canonicalJson } from '../src/config/load.js'
import { REDACT_KEYS, redact } from '../src/audit/redact.js'
import {
  GENESIS,
  createFileAuditSink,
  createMemoryAuditSink,
  rollbackOwnLine,
  verifyChain,
  type AuditEvent,
  type AuditRecord,
  type AuditSink,
} from '../src/audit/chain.js'

/**
 * **보안 불변조건 1 — `audit.begin` 기록 실패는 툴 거부다. 무감사 실행은 없다.**
 *
 * 감사가 거짓을 말하면 나머지 아홉 개 불변조건의 **증거가 사라진다.** 그래서 이 파일은
 * "기록되는가" 가 아니라 **"기록된 것이 사실인가"** 를 묻는다.
 *
 * 라운드33(사전 검증)이 계획 스니펫에서 연 것들. 전부 실측으로 재현했다:
 *
 *     R33-01  해시가 **파티션 키를 안 묶는다** — `append('other', local이라 주장하는 event)`
 *             가 통과하고, `a.jsonl` 을 `b.jsonl` 로 복사해도 `verifyChain` 이 ok 다.
 *             `end` 에는 테넌트가 아예 없어 아무 체인에나 꽂힌다
 *     R33-02  warm tail 캐시가 파일과 갈린다 — 절단 뒤에도 append 가 성공하고,
 *             서버+CLI 두 싱크가 `seq 1,2,2` 를 만든다(Task 12 가 그 구성을 만든다)
 *     R33-03  `redact` 가 `__proto__` 세터를 타고, DAG 를 거짓 circular 로 만들며,
 *             `toJSON` 때문에 **저장 바이트 ≠ 해시 바이트**가 된다
 */

const T0 = new Date('2026-09-03T00:00:00.000Z')
const clockFrom = (start = T0) => {
  let n = 0
  return () => new Date(start.getTime() + n++ * 1000)
}

const beginEvent = (over: Partial<Extract<AuditEvent, { type: 'begin' }>> = {}) =>
  ({
    type: 'begin',
    principalId: 'local',
    tenantId: 'local',
    hostId: 'web1',
    sourceKind: 'exec',
    argvCanonical: ['df', '-h'],
    cwd: null,
    envKeys: [],
    wireHash: 'sha256:abc',
    decision: 'allow',
    policyEpoch: 'pe',
    inventoryEpoch: 'ie',
    ...over,
  }) as Extract<AuditEvent, { type: 'begin' }>

const endEvent = (over: Partial<Extract<AuditEvent, { type: 'end' }>> = {}) =>
  ({
    type: 'end',
    tenantId: 'local',
    beginSeq: 1,
    wireHash: 'sha256:abc',
    exitCode: 0,
    exitSignal: null,
    bytesRaw: 10,
    bytesReturned: 10,
    truncated: false,
    timedOut: false,
    taintId: null,
    ...over,
  }) as Extract<AuditEvent, { type: 'end' }>

describe('redact — 키 이름 기준 마스킹', () => {
  it('알려진 비밀 키를 가린다 (대소문자 무관)', () => {
    const r = redact({ password: 'p', TOKEN: 't', Api_Key: 'k', keep: 'v' }) as Record<string, unknown>
    expect(r['password']).toBe('***')
    expect(r['TOKEN']).toBe('***')
    expect(r['Api_Key']).toBe('***')
    expect(r['keep']).toBe('v')
  })

  it('중첩과 배열을 재귀로 훑는다', () => {
    const r = redact({ a: [{ secret: 's' }, { ok: 1 }] }) as { a: Record<string, unknown>[] }
    expect(r.a[0]?.['secret']).toBe('***')
    expect(r.a[1]?.['ok']).toBe(1)
  })

  it('원본을 바꾸지 않는다', () => {
    const src = { password: 'p' }
    redact(src)
    expect(src.password).toBe('p')
  })

  it('목록이 공허하지 않다 (자기 검사)', () => {
    // 이름을 손으로 적는다. 목록에서 유도하면 하나가 빠져도 초록이다(B-201).
    expect([...REDACT_KEYS].sort()).toEqual([
      'api_key', 'apikey', 'authorization', 'cookie', 'passphrase',
      'password', 'private_key', 'privatekey', 'secret', 'token',
    ])
  })

  /**
   * **R33-03 — `out[k] = v` 는 `__proto__` 에서 세터를 탄다.**
   *
   * 실측: `JSON.parse('{"__proto__":{"polluted":true},"ok":1}')` 를 넣으면 own 키는
   * `ok` 만 남고 `r.polluted` 가 **상속으로 true** 가 된다. 즉 감사 레코드가
   * "없는 필드를 가진 것처럼" 읽힌다. `Object.prototype` 전역 오염은 아니다 — 과장하지 않는다.
   */
  it('__proto__ 키가 프로토타입을 갈아치우지 않는다', () => {
    const r = redact(JSON.parse('{"__proto__":{"polluted":true},"ok":1}')) as Record<string, unknown>
    expect((r as { polluted?: unknown }).polluted).toBeUndefined()
    expect(Object.prototype.hasOwnProperty.call(r, '__proto__')).toBe(true)
    expect(r['ok']).toBe(1)
    expect(({} as { polluted?: unknown }).polluted).toBeUndefined() // 전역은 원래 안 더럽혀진다
  })

  it.each(['constructor', 'prototype'])('%s 키도 own 프로퍼티로 남는다', (key) => {
    const r = redact(JSON.parse(`{"${key}":"v"}`)) as Record<string, unknown>
    expect(Object.prototype.hasOwnProperty.call(r, key)).toBe(true)
    expect(r[key]).toBe('v')
  })

  /**
   * **R33-03 — DAG 를 거짓 순환으로 만들면 안 된다.**
   *
   * `seen` 을 지우지 않으면 **같은 객체를 두 번 참조**한 것(순환이 아니다)이
   * `'[circular]'` 로 바뀐다. 실측에서 `{a: shared, b: shared}` 의 `b` 가 그렇게 됐다.
   * 감사 레코드가 실제로 없는 순환을 보고하는 것이다.
   */
  it('같은 객체를 두 번 참조하는 것은 순환이 아니다', () => {
    const shared = { v: 1 }
    const r = redact({ a: shared, b: shared }) as Record<string, unknown>
    expect(r['a']).toEqual({ v: 1 })
    expect(r['b']).toEqual({ v: 1 })
  })

  it('진짜 순환에서는 멈춘다', () => {
    const a: Record<string, unknown> = { v: 1 }
    a['self'] = a
    const r = redact(a)
    expect(r['self']).toBe('[circular]')
    expect(() => JSON.stringify(r)).not.toThrow()
  })

  /**
   * **R33-03 — `toJSON` 이 있으면 저장 바이트와 해시 바이트가 갈린다.**
   *
   * `walk` 는 함수를 그대로 복사하고(`typeof !== 'object'`), 나중에 `JSON.stringify` 가
   * 그것을 **호출**한다. 실측: 해시 입력에는 비밀이 없고 저장된 줄에는 있었다.
   * 그래서 `redact` 는 JSON 직렬화 가능한 값만 남긴다.
   */
  it('함수와 toJSON 을 남기지 않는다', () => {
    const r = redact({ detail: { toJSON: () => 'hunter2-via-toJSON' }, fn: () => 1 }) as Record<string, unknown>
    expect(JSON.stringify(r)).not.toContain('hunter2')
  })

  /**
   * **라운드34 M3 — `scalar` 가 boolean·null 을 지키는지 아무도 안 봤다.**
   *
   * redact 테스트에 boolean 이 하나도 없어서 `scalar` 를 `typeof value === 'string'` 으로
   * 좁히는 mutant 가 844 를 전부 초록으로 뒀다. 그러면 `end` 의 `truncated`·`timedOut` 이
   * 통째로 사라져 **감사가 "잘렸다" 도 "안 잘렸다" 도 말하지 못한다.**
   */
  it.each([
    ['true', true],
    ['false', false],
    ['null', null],
    ['0', 0],
    ['빈 문자열', ''],
  ])('%s 를 그대로 남긴다', (_label, value) => {
    expect((redact({ v: value }) as Record<string, unknown>)['v']).toBe(value)
  })

  it('중첩 배열도 훑는다', () => {
    const r = redact({ a: [[{ token: 't' }], [{ ok: 1 }]] }) as { a: Record<string, unknown>[][] }
    expect(r.a[0]?.[0]?.['token']).toBe('***')
    expect(r.a[1]?.[0]?.['ok']).toBe(1)
  })

  it.each([
    ['Date', new Date(0), '1970-01-01T00:00:00.000Z'],
    ['Buffer', Buffer.from('hunter2'), '[Buffer 7 bytes]'],
  ])('%s 를 감사에 쓸 수 있는 표현으로 바꾼다', (_label, value, want) => {
    // 초판은 Buffer 를 바이트 객체로 펼쳐 **평문을 그대로 실었다**(실측).
    const r = redact({ v: value }) as Record<string, unknown>
    expect(r['v']).toBe(want)
  })
})

describe('체인 — 기본 계약', () => {
  it('첫 레코드의 prevHash 는 GENESIS 다', () => {
    const rec = createMemoryAuditSink(clockFrom()).append('local', beginEvent())
    expect(rec.prevHash).toBe(GENESIS)
    expect(rec.seq).toBe(1)
  })

  it('이어지는 레코드가 앞 해시를 가리킨다', () => {
    const sink = createMemoryAuditSink(clockFrom())
    const a = sink.append('local', beginEvent())
    const b = sink.append('local', endEvent())
    expect(b.prevHash).toBe(a.hash)
    expect(b.seq).toBe(2)
    expect(verifyChain(sink.read('local'), undefined, 'local')).toMatchObject({ ok: true })
  })

  it('테넌트마다 별개 체인이다', () => {
    const sink = createMemoryAuditSink(clockFrom())
    sink.append('local', beginEvent())
    const other = sink.append('other', beginEvent({ tenantId: 'other' }))
    expect(other.seq).toBe(1)
    expect(other.prevHash).toBe(GENESIS)
  })

  /**
   * **라운드34 M1 — 해시가 덮는 필드를 전수로 흔든다.**
   *
   * 초판은 `hostId` **하나만** 변조했다. 그래서 `hashOf` 에서 `wireHash` 를 빼는
   * mutant(`canonicalJson({...rec, wireHash: ''})`)가 844 를 전부 초록으로 두고
   * 살아남는다 — 감사 레코드의 **어느 필드가 실제로 봉인됐는지** 아무도 안 세고 있었다.
   * `ts`·`decision`·`argvCanonical` 도 같다.
   */
  it.each([
    ['hostId', 'evil'],
    ['wireHash', 'sha256:evil'],
    ['ts', '1999-01-01T00:00:00.000Z'],
    ['decision', 'approved'],
    ['principalId', 'evil'],
    ['policyEpoch', 'evil'],
    ['inventoryEpoch', 'evil'],
    ['sourceKind', 'shell'],
    ['seq', 7],
    ['prevHash', 'ff'],
  ])('%s 를 바꾸면 검증이 깨진다', (field, value) => {
    const sink = createMemoryAuditSink(clockFrom())
    sink.append('local', beginEvent())
    const rows = sink.read('local').map((r) => ({ ...r }))
    ;(rows[0] as Record<string, unknown>)[field] = value
    expect(verifyChain(rows as AuditRecord[], undefined, 'local')).toMatchObject({ ok: false })
  })

  it('배열 필드를 바꿔도 검증이 깨진다', () => {
    const sink = createMemoryAuditSink(clockFrom())
    sink.append('local', beginEvent({ argvCanonical: ['df', '-h'], envKeys: ['PATH'] }))
    for (const [field, value] of [
      ['argvCanonical', ['rm', '-rf', '/']],
      ['envKeys', ['PGPASSWORD']],
    ] as const) {
      const rows = sink.read('local').map((r) => ({ ...r }))
      ;(rows[0] as Record<string, unknown>)[field] = value
      expect(verifyChain(rows as AuditRecord[], undefined, 'local'), field).toMatchObject({ ok: false })
    }
  })

  /**
   * **라운드34 M2 — 체인 필드를 이벤트가 덮어쓰지 못한다.**
   *
   * `build` 는 `{...redact(event), seq, ts, prevHash}` 순서로 만든다. 순서가 뒤집히면
   * **이벤트가 들고 온 `seq`/`prevHash` 가 이긴다** — `redact` 는 여분 키를 그대로
   * 남기므로(실측: `{"seq":999}`) 모델이 채운 필드가 체인을 조종할 수 있다.
   * 픽스처가 그 필드들을 한 번도 안 넣어서 아무도 안 봤다.
   */
  it('이벤트가 seq·prevHash·ts 를 들고 와도 체인이 이긴다', () => {
    const sink = createMemoryAuditSink(clockFrom())
    sink.append('local', beginEvent())
    const rec = sink.append('local', {
      ...beginEvent(),
      seq: 999,
      prevHash: 'ff',
      ts: '1999-01-01T00:00:00.000Z',
    } as unknown as AuditEvent)
    expect(rec.seq).toBe(2)
    expect(rec.prevHash).not.toBe('ff')
    expect(rec.ts).not.toBe('1999-01-01T00:00:00.000Z')
    expect(verifyChain(sink.read('local'), undefined, 'local')).toMatchObject({ ok: true })
  })

  it('중간을 지우면 검증이 깨진다', () => {
    const sink = createMemoryAuditSink(clockFrom())
    sink.append('local', beginEvent())
    sink.append('local', endEvent())
    sink.append('local', beginEvent())
    const rows = sink.read('local')
    expect(verifyChain([rows[0], rows[2]] as AuditRecord[], undefined, 'local')).toMatchObject({ ok: false })
  })

  it('비밀 키가 체인에 남지 않는다', () => {
    const sink = createMemoryAuditSink(clockFrom())
    const rec = sink.append('local', {
      type: 'security',
      principalId: 'local',
      tenantId: 'local',
      code: 'POLICY_DENIED',
      detail: { token: 'hunter2' },
    })
    expect(JSON.stringify(rec)).not.toContain('hunter2')
  })
})

/**
 * **R33-01 — 파일(파티션 키)이 해시에 묶여야 한다.**
 *
 * 초판은 `append(tenantId, event)` 의 `tenantId` 를 **어디에도 쓰지 않고** 파일 이름으로만
 * 썼다. 해시에 들어가는 `tenantId` 는 이벤트가 들고 온 값이다. 실측:
 *
 *     append('other', local 이라 주장하는 event) → other.jsonl 에 tenantId:'local' 이 적힌다
 *     a.jsonl 을 copied.jsonl 로 복사 → verifyChain { ok: true }
 *     end 레코드에 tenantId 가 있는가 → false  (아무 체인에나 꽂힌다)
 */
describe('체인 — 파티션 키 결합 (R33-01)', () => {
  it('append 의 테넌트와 이벤트의 테넌트가 다르면 거부한다', () => {
    const sink = createMemoryAuditSink(clockFrom())
    try {
      sink.append('other', beginEvent({ tenantId: 'local' }))
      expect.unreachable('거부되지 않았다')
    } catch (e) {
      expect(e).toBeInstanceOf(SentinelError)
      expect((e as SentinelError).code).toBe('AUDIT_WRITE_FAILED')
    }
  })

  it('end 레코드도 테넌트를 싣는다 — 아무 체인에나 꽂히지 않는다', () => {
    const rec = createMemoryAuditSink(clockFrom()).append('local', endEvent())
    expect(rec).toHaveProperty('tenantId', 'local')
  })

  it('한 테넌트의 레코드를 다른 테넌트 체인에 옮기면 검증이 깨진다', () => {
    const sink = createMemoryAuditSink(clockFrom())
    const a = sink.append('local', beginEvent())
    // 같은 레코드를 'other' 체인인 척 검증한다.
    expect(verifyChain([a], undefined, 'other')).toMatchObject({ ok: false })
    expect(verifyChain([a], undefined, 'local')).toMatchObject({ ok: true })
  })

  it('잘못된 tenantId 는 거부한다 (Task 7 과 같은 술어)', () => {
    const sink = createMemoryAuditSink(clockFrom())
    for (const bad of ['../evil', 'a/b', '', 'Team_A', '..']) {
      expect(() => sink.append(bad, beginEvent({ tenantId: bad }))).toThrow(SentinelError)
    }
  })
})

/**
 * **B-46 — 앵커 없이는 꼬리 절단과 파일 통째 삭제를 못 잡는다.**
 *
 * 남은 것끼리는 완벽히 일관되기 때문이다. 체인 **밖**의 `{seq, hash}` 와 대조해야 한다.
 */
describe('verifyChain — 앵커 (B-46)', () => {
  const chainOf = (n: number): AuditRecord[] => {
    const sink = createMemoryAuditSink(clockFrom())
    for (let i = 0; i < n; i++) sink.append('local', beginEvent())
    return [...sink.read('local')]
  }

  it('앵커 없이는 꼬리 절단이 통과한다 (이 테스트가 앵커의 존재 이유다)', () => {
    const rows = chainOf(3)
    expect(verifyChain(rows.slice(0, 2), undefined, 'local')).toMatchObject({ ok: true })
  })

  it('앵커가 있으면 꼬리 절단을 잡는다', () => {
    const rows = chainOf(3)
    const anchor = { seq: 3, hash: rows[2]?.hash ?? '' }
    expect(verifyChain(rows.slice(0, 2), anchor, 'local')).toMatchObject({ ok: false, reason: 'anchor' })
    expect(verifyChain(rows, anchor, 'local')).toMatchObject({ ok: true })
  })

  it('앵커가 있으면 파일 통째 삭제를 잡는다', () => {
    const rows = chainOf(2)
    const anchor = { seq: 2, hash: rows[1]?.hash ?? '' }
    expect(verifyChain([], anchor, 'local')).toMatchObject({ ok: false, reason: 'anchor' })
  })

  it('빈 체인 + 앵커 없음은 정상이다', () => {
    expect(verifyChain([], undefined, 'local')).toMatchObject({ ok: true })
  })

  /**
   * **라운드34 M5 — 앵커의 `hash` 절반이 검증되는지 아무도 안 봤다.**
   *
   * 앵커 테스트가 전부 **길이를 바꾸는** 경우(3→2 · 2→0)뿐이라 `seq` 만 비교하는
   * mutant 가 살아남는다. 실측: 마지막 레코드를 **같은 `seq` 로 갈아끼우고 재해시한**
   * 체인은 그 자체로 일관되므로(`{ok:true}`), 앵커의 해시가 유일한 탐지 수단이다.
   */
  it('같은 seq 로 갈아끼운 마지막 레코드를 앵커가 잡는다', () => {
    const a = createMemoryAuditSink(clockFrom())
    a.append('local', beginEvent())
    a.append('local', beginEvent())
    const anchor = { seq: 2, hash: a.read('local')[1]?.hash ?? '' }

    const b = createMemoryAuditSink(clockFrom())
    b.append('local', beginEvent())
    b.append('local', beginEvent({ hostId: 'evil' }))
    const swapped = [...b.read('local')]

    expect(verifyChain(swapped, undefined, 'local')).toMatchObject({ ok: true }) // 체인 자체는 일관적이다
    expect(swapped[1]?.seq).toBe(anchor.seq) // 전제: seq 는 같다
    expect(verifyChain(swapped, anchor, 'local')).toMatchObject({ ok: false, reason: 'anchor' })
  })

  it('앵커가 체인보다 짧아도 잡는다 (앵커가 낡은 경우)', () => {
    const sink = createMemoryAuditSink(clockFrom())
    sink.append('local', beginEvent())
    sink.append('local', beginEvent())
    const rows = [...sink.read('local')]
    expect(verifyChain(rows, { seq: 1, hash: rows[0]?.hash ?? '' }, 'local')).toMatchObject({ ok: false })
  })
})

describe('createFileAuditSink', () => {
  let dir: string
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sentinel-audit-'))
  })
  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true })
  })
  const chain = (): string => path.join(dir, 'local.jsonl')
  /** 개행 리터럴. 소스에 원시 제어문자를 두지 않는다(`repo-hygiene`). */
  const NL = '\n'

  it('JSONL 로 적고 다시 읽는다', () => {
    const sink = createFileAuditSink(dir, clockFrom())
    sink.append('local', beginEvent())
    sink.append('local', endEvent())
    const rows = createFileAuditSink(dir, clockFrom()).read('local')
    expect(rows).toHaveLength(2)
    expect(verifyChain(rows, undefined, 'local')).toMatchObject({ ok: true })
  })

  /** 앵커가 깨진 것과 없는 것은 다르다 — 같게 보면 꼬리를 자르고 앵커를 망가뜨린 조작이 통과한다(B-201). */
  it.each([['반쪽 JSON', '{"seq":'], ['다른 모양', '{"seq":"3"}']])('깨진 앵커는 없는 앵커가 아니다 — %s', (_n, broken) => {
    const sink = createFileAuditSink(dir, clockFrom())
    sink.append('local', beginEvent())
    sink.append('local', endEvent())
    const lines = fs.readFileSync(chain(), 'utf8').split(NL)
    fs.writeFileSync(chain(), lines.slice(0, 1).join(NL) + NL)
    fs.writeFileSync(path.join(dir, 'local.anchor.json'), broken)
    expect(createFileAuditSink(dir, clockFrom()).verify('local').ok).toBe(false)
  })

  it('앵커를 읽지 못한 것도 없는 앵커가 아니다', () => {
    const sink = createFileAuditSink(dir, clockFrom())
    sink.append('local', beginEvent())
    fs.rmSync(path.join(dir, 'local.anchor.json'))
    fs.mkdirSync(path.join(dir, 'local.anchor.json'))
    expect(createFileAuditSink(dir, clockFrom()).verify('local').ok).toBe(false)
  })

  it('없는 테넌트는 빈 체인이다 (ENOENT 만)', () => {
    expect(createFileAuditSink(dir, clockFrom()).read('local')).toEqual([])
  })

  /**
   * **R33-03 — 저장 바이트가 해시 바이트와 같아야 한다.**
   *
   * 초판은 해시를 `canonicalJson` 으로, 저장을 `JSON.stringify` 로 했다. 두 직렬화가
   * 갈리는 입력이 있으면(`toJSON`) **해시가 덮지 않는 바이트가 파일에 남는다.**
   */
  it('저장된 줄이 해시 입력과 **바이트로** 같다', () => {
    // ⚠ 초판은 `parsed.hash === rec.hash` 만 봤다. 파싱은 키 순서에 무관하므로
    // `serialize` 를 `JSON.stringify` 로 되돌리는 mutant 가 844 를 전부 초록으로 두고
    // 살아남았다(실측). `canonicalJson` 은 키를 **정렬**하고 `JSON.stringify` 는
    // **삽입 순서**라 실제로는 모든 레코드에서 바이트가 다르다.
    const sink = createFileAuditSink(dir, clockFrom())
    const rec = sink.append('local', beginEvent())
    const line = fs.readFileSync(chain(), 'utf8').trim()
    expect(line).toBe(canonicalJson(rec))
    // 전제: 두 직렬화가 실제로 다르다 — 같으면 이 테스트가 공허하다.
    expect(canonicalJson(rec)).not.toBe(JSON.stringify(rec))
    expect(verifyChain([JSON.parse(line) as AuditRecord], undefined, 'local')).toMatchObject({ ok: true })
  })

  /**
   * **B-47 — 읽기 실패를 빈 체인으로 삼지 않는다.**
   *
   * 그러면 `append` 가 `prevHash = GENESIS` 를 골라 **같은 파일에 새 체인을 이어붙인다.**
   * 이후 `verifyChain` 은 깨지는데 서버는 "정상 감사 중" 으로 돈다 — 무결성 fail-open.
   */
  it.each([
    ['깨진 JSON 줄', '{not json\n'],
    ['정상 뒤 쓰레기', null], // 아래에서 조합한다
  ])('손상된 감사 파일(%s)에서 append 가 거부한다', (label, body) => {
    const sink = createFileAuditSink(dir, clockFrom())
    if (body === null) {
      sink.append('local', beginEvent())
      fs.appendFileSync(chain(), 'garbage\n')
    } else {
      fs.writeFileSync(chain(), body)
    }
    const fresh = createFileAuditSink(dir, clockFrom())
    try {
      fresh.append('local', beginEvent())
      expect.unreachable(`거부되지 않았다: ${label}`)
    } catch (e) {
      expect(e).toBeInstanceOf(SentinelError)
      expect((e as SentinelError).code).toBe('AUDIT_WRITE_FAILED')
    }
  })

  it('읽을 수 없는 파일은 빈 체인이 아니다', () => {
    fs.mkdirSync(chain()) // EISDIR
    const sink = createFileAuditSink(dir, clockFrom())
    expect(() => sink.read('local')).toThrow(SentinelError)
    expect(() => sink.append('local', beginEvent())).toThrow(SentinelError)
    fs.rmdirSync(chain())
  })

  it('내용이 변조된 파일에 이어 쓰지 않는다', () => {
    const sink = createFileAuditSink(dir, clockFrom())
    sink.append('local', beginEvent())
    const line = JSON.parse(fs.readFileSync(chain(), 'utf8').trim()) as AuditRecord
    fs.writeFileSync(chain(), `${JSON.stringify({ ...line, hostId: 'evil' })}\n`)
    expect(() => createFileAuditSink(dir, clockFrom()).append('local', endEvent())).toThrow(SentinelError)
  })

  /**
   * **R33-02 — warm tail 캐시가 파일과 갈리면 체인이 갈라진다.**
   *
   * 실측: 절단 뒤에도 `append` 가 성공해 빈 파일에 `seq 2` 를 썼고, 같은 디렉터리의
   * 두 싱크(Task 12 가 만들 서버+CLI 구성)가 `seq 1,2,2` 를 만들었다.
   */
  it('프로세스 생존 중 파일이 절단되면 이어 쓰지 않는다', () => {
    const sink = createFileAuditSink(dir, clockFrom())
    sink.append('local', beginEvent())
    fs.writeFileSync(chain(), '')
    expect(() => sink.append('local', endEvent())).toThrow(SentinelError)
  })

  /**
   * **라운드34 M4 — 크기 대조만으로는 같은 크기 변조를 못 잡는다.**
   *
   * 이것은 테스트 공백이 아니라 **코드의 구멍**이었다. 실측: `"web1"` 을 `"web2"` 로
   * 바꾸면 바이트 길이가 같아 warm 캐시가 통과했고, `append` 가 성공해
   * `hostIds web2,web1` 인 **깨진 체인**을 남겼다. 꼬리 한 줄의 해시를 함께 확인한다.
   */
  it('같은 크기로 변조돼도 warm 캐시가 이어 쓰지 않는다', () => {
    const sink = createFileAuditSink(dir, clockFrom())
    sink.append('local', beginEvent())
    const before = fs.readFileSync(chain(), 'utf8')
    fs.writeFileSync(chain(), before.replace('"web1"', '"web2"'))
    expect(fs.readFileSync(chain(), 'utf8').length).toBe(before.length) // 전제: 같은 크기다
    expect(() => sink.append('local', endEvent())).toThrow(SentinelError)
  })

  /**
   * **B-83 — 중간 레코드 변조는 꼬리·크기 캐시의 사각지대다.**
   *
   * `tailOf` 는 파일 크기와 **마지막 한 줄의 해시**만 대조한다. 그러므로 중간 줄을
   * 같은 크기로 갈아끼우면 크기도 꼬리도 그대로라 warm 캐시가 통과하고, `append` 도
   * `read` 도 아무 말을 하지 않는다. 앵커도 `{seq, hash}` 라 꼬리만 본다.
   *
   * 그 자리가 **부팅 1회 전수 검증**이다. 프로세스가 죽어 있는 동안 누가 중간 줄을
   * 고쳐 놓아도, 다시 뜰 때 아무도 세지 않으면 영원히 안 잡힌다.
   */
  const tamperMiddle = (): void => {
    const before = fs.readFileSync(chain(), 'utf8')
    const lines = before.split(NL).filter((l) => l !== '')
    lines[0] = (lines[0] ?? '').replace('"web1"', '"web2"')
    const after = lines.join(NL) + NL
    expect(after.length).toBe(before.length) // 전제: 같은 크기다
    fs.writeFileSync(chain(), after)
  }

  it('중간 레코드를 같은 크기로 변조하면 read 도 append 도 잡지 못한다 (B-83 의 이유)', () => {
    const sink = createFileAuditSink(dir, clockFrom())
    sink.append('local', beginEvent())
    sink.append('local', endEvent())
    sink.append('local', beginEvent())
    tamperMiddle()
    // warm 캐시는 크기와 꼬리만 보므로 통과한다 — 이것이 구멍이다.
    expect(() => sink.append('local', endEvent())).not.toThrow()
    expect(() => sink.read('local')).not.toThrow()
  })

  it('verify 가 중간 레코드 변조를 잡는다 (B-83)', () => {
    const sink = createFileAuditSink(dir, clockFrom())
    sink.append('local', beginEvent())
    sink.append('local', endEvent())
    sink.append('local', beginEvent())
    tamperMiddle()
    // 부팅이 부를 자리. 새 프로세스를 흉내내 캐시가 없는 싱크로 연다.
    expect(createFileAuditSink(dir, clockFrom()).verify('local')).toMatchObject({ ok: false })
  })

  it('verify 가 온전한 체인을 통과시킨다 — 오탐 가드 (B-83)', () => {
    const sink = createFileAuditSink(dir, clockFrom())
    sink.append('local', beginEvent())
    sink.append('local', endEvent())
    expect(createFileAuditSink(dir, clockFrom()).verify('local')).toMatchObject({ ok: true })
  })

  it('verify 가 빈 체인을 통과시킨다 — 첫 부팅 (B-83)', () => {
    expect(createFileAuditSink(dir, clockFrom()).verify('local')).toMatchObject({ ok: true })
  })

  it('같은 디렉터리의 두 싱크가 체인을 갈라놓지 않는다', () => {
    const server = createFileAuditSink(dir, clockFrom())
    server.append('local', beginEvent())
    const cli = createFileAuditSink(dir, clockFrom())
    cli.append('local', beginEvent())
    server.append('local', beginEvent()) // 초판은 여기서 stale 캐시로 seq 2 를 다시 썼다
    const rows = createFileAuditSink(dir, clockFrom()).read('local')
    expect(rows.map((r) => r.seq)).toEqual([1, 2, 3])
    expect(verifyChain(rows, undefined, 'local')).toMatchObject({ ok: true })
  })

  it('앵커 파일이 꼬리 절단을 잡는다 (B-46)', () => {
    const sink = createFileAuditSink(dir, clockFrom())
    sink.append('local', beginEvent())
    sink.append('local', endEvent())
    // 마지막 줄을 지운다 — 남은 것끼리는 완벽히 일관되다.
    const lines = fs.readFileSync(chain(), 'utf8').split('\n').filter((l) => l !== '')
    fs.writeFileSync(chain(), `${lines[0]}\n`)
    expect(verifyChain(createFileAuditSink(dir, clockFrom()).read('local'), undefined, 'local'))
      .toMatchObject({ ok: true }) // 체인 자체는 멀쩡하다
    expect(() => createFileAuditSink(dir, clockFrom()).append('local', endEvent())).toThrow(SentinelError)
  })

  it.skipIf(process.platform === 'win32')('감사 파일 모드가 0600 이다', () => {
    createFileAuditSink(dir, clockFrom()).append('local', beginEvent())
    expect(fs.statSync(chain()).mode & 0o777).toBe(0o600)
  })

  it('잘못된 tenantId 는 파일을 만들지 않는다', () => {
    const sink = createFileAuditSink(dir, clockFrom())
    for (const bad of ['../evil', 'a/b', '', 'Team_A']) {
      expect(() => sink.append(bad, beginEvent({ tenantId: bad }))).toThrow(SentinelError)
    }
    expect(fs.readdirSync(dir)).toEqual([])
  })
})

/**
 * **B-33 — `env` 비밀이 감사에 평문으로 착지하지 않는다.**
 *
 * `wire.text` 는 `PGPASSWORD='hunter2' 'psql'` 을 담는다. `redact()` 는 객체 키를 보므로
 * **문자열 안에 닿지 못한다.** 그래서 `begin` 은 와이어 텍스트를 싣지 않는다 —
 * `envKeys`(이름만) · `argvCanonical`(exec) · `script`(shell) · `wireHash` 를 싣는다.
 *
 * 라운드33 권고: `wireHash` 만으로는 원본 intent 가 없는 감사자가 불변조건 8을 **복원하지
 * 못한다.** 그 불변조건의 집행점은 동결된 `Operation` 과 어댑터이지 디스크 해시가 아니다.
 * 그리고 `kind:'shell'` 은 `argvCanonical` 이 비어 있고 **스크립트가 곧 와이어**라,
 * argv 만 남기면 명령이 통째로 증발한다.
 */
describe('B-33 — 감사가 비밀을 싣지 않는다', () => {
  it('begin 이 wireText 필드를 갖지 않는다', () => {
    const rec = createMemoryAuditSink(clockFrom()).append('local', beginEvent())
    expect(rec).not.toHaveProperty('wireText')
  })

  it('env 값이 아니라 이름만 싣는다', () => {
    const rec = createMemoryAuditSink(clockFrom()).append(
      'local',
      beginEvent({ envKeys: ['PGPASSWORD', 'PATH'] }),
    )
    const s = JSON.stringify(rec)
    expect(s).toContain('PGPASSWORD')
    expect(s).not.toContain('hunter2')
    expect(rec).toHaveProperty('envKeys')
  })

  it('shell intent 는 스크립트를 싣는다 — 명령이 증발하면 안 된다', () => {
    const rec = createMemoryAuditSink(clockFrom()).append(
      'local',
      beginEvent({ sourceKind: 'shell', argvCanonical: [], script: 'echo hi | tee /tmp/x' }),
    )
    expect(rec).toHaveProperty('script', 'echo hi | tee /tmp/x')
  })

  it('sourceKind 를 싣는다 — exec 와 shell 이 같은 와이어를 가질 수 있다', () => {
    const rec = createMemoryAuditSink(clockFrom()).append('local', beginEvent())
    expect(rec).toHaveProperty('sourceKind', 'exec')
  })

  it('wireHash 는 그대로 싣는다 — 커밋먼트는 남긴다', () => {
    const rec = createMemoryAuditSink(clockFrom()).append('local', beginEvent())
    expect(rec).toHaveProperty('wireHash', 'sha256:abc')
  })
})

/**
 * **라운드64 F1 — 저장 바이트 = 해시 바이트를 읽는 쪽에서도 건다.**
 *
 * `hashOf` 는 `canonicalJson(파싱 결과)` 를 해싱한다 — **파스 트리**를 본다. 그래서
 * 줄 바이트가 달라도 파싱 결과만 같으면 검증이 통과했다. 실측:
 *
 *     저장된 줄   {"hostId":"evil","hostId":"web1", …}
 *     파싱 결과   hostId === 'web1'
 *     verify      ok: true
 *
 * 파일을 **직접 읽는 쪽**(grep · SIEM · 사람)은 `evil` 을 본다 — 같은 파일이 두 가지를
 * 말하는데 검증은 초록이다. R33-03 이 *"저장 바이트 = 해시 바이트"* 라고 적으며 닫았다고
 * 한 구멍의 **남은 절반**이다(그때는 쓰는 쪽만 고쳤다).
 */
describe('라운드64 F1 — 줄 바이트가 정규형이 아니면 거부한다', () => {
  const mkDir = (): string => fs.mkdtempSync(path.join(os.tmpdir(), 'sentinel-chain-'))

  it('중복 키로 바이트를 숨긴 줄을 거부한다', () => {
    const dir = mkDir()
    try {
      const sink = createFileAuditSink(dir, () => new Date(0))
      sink.append('local', {
        type: 'security',
        principalId: 'p',
        tenantId: 'local',
        code: 'PROBE',
      })
      const file = path.join(dir, 'local.jsonl')
      const line = fs.readFileSync(file, 'utf8').trim()
      // 파싱하면 뒤엣것이 이기므로 **파스 트리는 그대로**다. 바이트만 다르다.
      const sneaky = line.replace('{"', '{"code":"EVIL","')
      const parsed = (x: string): { code?: unknown } => JSON.parse(x) as { code?: unknown }
      expect(parsed(sneaky).code, '전제: 파싱 결과가 같아야 이 테스트가 의미 있다').toBe(parsed(line).code)
      fs.writeFileSync(file, `${sneaky}\n`)

      expect(() => sink.read('local'), '바이트가 다른 줄을 받아들였다').toThrow(SentinelError)
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('여분 공백만 달라도 거부한다 — 정규형은 하나다', () => {
    const dir = mkDir()
    try {
      const sink = createFileAuditSink(dir, () => new Date(0))
      sink.append('local', { type: 'security', principalId: 'p', tenantId: 'local', code: 'X' })
      const file = path.join(dir, 'local.jsonl')
      const line = fs.readFileSync(file, 'utf8').trim()
      fs.writeFileSync(file, `${JSON.stringify(JSON.parse(line), null, 2)}\n`)

      expect(() => sink.read('local')).toThrow(SentinelError)
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  /** 오탐 가드 — 우리가 쓴 줄은 그대로 읽힌다. 위 둘이 "전부 거부" 로 넓어지지 않게. */
  it('우리가 쓴 줄은 읽힌다', () => {
    const dir = mkDir()
    try {
      const sink = createFileAuditSink(dir, () => new Date(0))
      sink.append('local', { type: 'security', principalId: 'p', tenantId: 'local', code: 'OK' })
      expect(sink.read('local')).toHaveLength(1)
      expect(sink.verify('local').ok).toBe(true)
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })
})

/**
 * **라운드67 S3-1 — `verify` 는 "읽을 수 있는가" 만 묻는다.**
 *
 * 부팅의 감사 검사는 `verify` 하나였고 그것은 **읽기**다. 그래서 감사 파일이 **쓸 수
 * 없는** 상태여도 부팅이 초록이었다. 실측(2026-09-13, Windows 11 · Node v22.18.0):
 *
 *     fs.chmodSync(chain, 0o444)
 *     verify('local')  → {"ok":true}
 *     append('local')  → AUDIT_WRITE_FAILED: EPERM … open
 *     main()           → exits=[] connected=true      ← 떴다
 *
 * 실행은 여전히 거부되므로 **fail-open 은 아니다** — 그러나 불변조건 9 가 금지하는
 * **부분 로드**다. 서버는 살아 있는데 감사는 죽어 있고, 운영자는 첫 `exec` 에 가서야
 * 안다. "부팅은 그물 하나" 라는 계약이 거짓이었다.
 *
 * ⚠ **`verify` 에 얹지 않는다.** 그 이름은 체인 무결성이고 읽기 경로도 부른다.
 * 묻는 것이 다르면 자리도 다르다 — 섞으면 다음 사람이 어느 쪽이 깨진 건지 못 읽는다.
 */
describe('probeWritable — 부팅이 "쓸 수 있는가" 를 묻는 자리 (라운드67 S3-1)', () => {
  const mkDir = (): string => fs.mkdtempSync(path.join(os.tmpdir(), 'sentinel-probe-'))

  /**
   * 이 환경이 **읽기 전용을 표현할 수 있는지** 먼저 잰다. root 로 돌면 `0444` 가
   * 쓰기를 막지 못해 **조용한 초록**이 된다 — 그 형태로 이 저장소가 이미 무너진 적이 있다.
   */
  const canLock = ((): boolean => {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'sentinel-lockprobe-'))
    try {
      const f = path.join(d, 'x')
      fs.writeFileSync(f, '')
      fs.chmodSync(f, 0o444)
      try {
        fs.closeSync(fs.openSync(f, 'a'))
        return false
      } catch {
        return true
      }
    } finally {
      try {
        fs.chmodSync(path.join(d, 'x'), 0o666)
      } catch {
        /* 이미 지워졌으면 그만이다 */
      }
      fs.rmSync(d, { recursive: true, force: true })
    }
  })()

  it.skipIf(!canLock)('쓸 수 없으면 not-ok 다 — verify 는 이것을 못 본다', () => {
    const dir = mkDir()
    const chainPath = path.join(dir, 'local.jsonl')
    try {
      fs.writeFileSync(chainPath, '')
      fs.chmodSync(chainPath, 0o444)
      const sink = createFileAuditSink(dir, () => new Date(0))
      // **이 두 줄이 결함 그 자체다** — 같은 상태를 두 술어가 다르게 본다.
      expect(sink.verify('local').ok, 'verify 는 읽기만 한다').toBe(true)
      expect(sink.probeWritable('local').ok).toBe(false)
      expect(sink.probeWritable('local').reason).toBeTruthy()
    } finally {
      try {
        fs.chmodSync(chainPath, 0o666)
      } catch {
        /* 만들어지지 않았으면 그만이다 */
      }
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  /** 오탐 가드 — 정상 디렉터리를 막아 버리면 아무도 못 뜬다. */
  it('쓸 수 있으면 ok 다', () => {
    const dir = mkDir()
    try {
      expect(createFileAuditSink(dir, () => new Date(0)).probeWritable('local').ok).toBe(true)
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  /**
   * **탐침이 체인에 바이트를 쓰면 안 된다.** 쓰면 검사가 검사 대상을 오염시키고,
   * `verify` 가 다음 부팅에서 자기가 만든 줄에 걸린다.
   */
  it('체인에 한 바이트도 붙이지 않는다', () => {
    const dir = mkDir()
    try {
      const sink = createFileAuditSink(dir, () => new Date(0))
      sink.append('local', { type: 'security', principalId: 'p', tenantId: 'local', code: 'OK' })
      const before = fs.readFileSync(path.join(dir, 'local.jsonl'))
      expect(sink.probeWritable('local').ok).toBe(true)
      expect(fs.readFileSync(path.join(dir, 'local.jsonl'))).toEqual(before)
      expect(sink.verify('local').ok).toBe(true)
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  /**
   * 탐침이 파일을 **새로 만들면** `append` 와 같은 규율이어야 한다 — 0600 이다.
   * 여기서 느슨하면 첫 부팅이 만든 파일만 세상에 열려 있게 된다.
   */
  it.skipIf(process.platform === 'win32')('없던 파일을 만들면 0600 이다', () => {
    const dir = mkDir()
    try {
      createFileAuditSink(dir, () => new Date(0)).probeWritable('local')
      expect(fs.statSync(path.join(dir, 'local.jsonl')).mode & 0o777).toBe(0o600)
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  /** 파일명이 되는 값이라 `read`·`verify` 와 같은 게이트를 탄다. */
  it('탈출하는 tenantId 는 not-ok 다', () => {
    // 한 겹 안에 둔다 — `..` 이 공용 임시 폴더면 남의 찌꺼기 하나로 계속 빨강이다(실측).
    const root = mkDir()
    const dir = path.join(root, 'audit')
    fs.mkdirSync(dir)
    try {
      expect(createFileAuditSink(dir, () => new Date(0)).probeWritable('../evil').ok).toBe(false)
      expect(fs.existsSync(path.join(root, 'evil.jsonl'))).toBe(false)
    } finally {
      fs.rmSync(root, { recursive: true, force: true })
    }
  })

  /** 메모리 싱크는 항상 쓸 수 있다 — 그렇지 않으면 테스트가 전부 못 뜬다. */
  it('메모리 싱크는 ok 다', () => {
    expect(createMemoryAuditSink(() => new Date(0)).probeWritable('local').ok).toBe(true)
  })
})

/**
 * **부팅 탐침이 답하지 않던 창 (B-132 · 라운드72).**
 *
 * 라운드67 이 `probeWritable` 을 세우며 **스스로 구멍을 적고 남겼다** — 탐침은
 * `mkdir` + `open(체인, "a")` + `close` 만 하는데, `append` 는 그 뒤에 **앵커**를
 * tmp + `chmod` + `fsync` + `rename` 으로 쓴다. 체인 파일이 **이미 있으면**
 * `open(a)` 는 디렉터리 쓰기 권한을 요구하지 않으므로 탐침이 통과한다.
 *
 * 실측(Docker · node:22-alpine · uid 1000 — **이 호스트는 디렉터리 읽기전용을
 * 표현하지 못한다**):
 *
 *     디렉터리 0555 + 체인파일 존재 → verify ok · probe ok · append 가 앵커에서 EACCES
 *
 * 그리고 라운드72 가 **더 큰 것**을 찾았다 — 그 실패가 **체인에 줄을 남긴다.**
 * `append` 는 체인을 먼저 쓰고 앵커를 나중에 쓰는데, 앵커에서 던지면 이미 쓴 줄이
 * 그대로 남는다. 호출자는 실패를 들었으므로(= 실행되지 않았다) 그 줄은 **유령**이다.
 * 실패를 반복하면 유령이 계속 쌓인다(실측: 재시도마다 seq 가 는다).
 */
/**
 * **되돌리기의 조건을 직접 겨눈다 (라운드72 Z2-1).**
 *
 * 이 조건은 `append` 를 통해서는 **단일 프로세스 테스트로 도달할 수 없다** — 동기
 * 코드 사이에 남이 끼어들 수 없기 때문이다. 변이로 확인했다: 조건을 지워도 전부
 * 초록이었다. 그래서 함수를 열었고(`pathUnderIssue` 와 같은 이유 —
 * **검사받지 않는 방어는 다음 사람이 지운다**) 여기서 세 경우를 직접 센다.
 */
describe('rollbackOwnLine — 남의 기록을 지우지 않는다 (라운드72 Z2-1)', () => {
  const mkFile = (body: string): string => {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'sentinel-rb-'))
    const f = path.join(d, 'chain.jsonl')
    fs.writeFileSync(f, body)
    return f
  }

  const LINE = 'our-line' + String.fromCharCode(10)
  const BEFORE = 'kept' + String.fromCharCode(10)

  it('정확히 우리 줄만 있으면 자른다', () => {
    const f = mkFile(BEFORE + LINE)
    rollbackOwnLine(f, Buffer.byteLength(BEFORE), LINE)
    expect(fs.readFileSync(f, 'utf8')).toBe(BEFORE)
  })

  /** **이것이 그 조건이다** — 남이 끼어들었으면 건드리지 않는다. */
  it('파일이 더 커졌으면 건드리지 않는다 — 남의 기록을 지우지 않는다', () => {
    const other = 'someone-else' + String.fromCharCode(10)
    const f = mkFile(BEFORE + LINE + other)
    rollbackOwnLine(f, Buffer.byteLength(BEFORE), LINE)
    expect(fs.readFileSync(f, 'utf8'), '남의 줄을 잘랐다').toBe(BEFORE + LINE + other)
  })

  /** 부분 쓰기는 **우리 것**이다 — 파일을 줄이는 쓰는 이는 없다. */
  it('우리 줄이 반만 써졌으면 그 반쪽을 지운다', () => {
    const f = mkFile(BEFORE + 'our-li')
    rollbackOwnLine(f, Buffer.byteLength(BEFORE), LINE)
    expect(fs.readFileSync(f, 'utf8')).toBe(BEFORE)
  })

  /** 파일이 없으면 조용히 넘어간다 — 되돌리기 실패가 원래 오류를 가리면 안 된다. */
  it('대상이 없어도 던지지 않는다', () => {
    expect(() => rollbackOwnLine(path.join(os.tmpdir(), 'sentinel-nope-' + String(process.pid)), 0, LINE)).not.toThrow()
  })
})

describe('감사 쓰기 경로 — 부팅이 앵커까지 본다 (B-132)', () => {
  const mkDir = (): string => fs.mkdtempSync(path.join(os.tmpdir(), 'sentinel-b132-'))

  /**
   * 권한 없이 **앵커 쓰기만** 실패시키는 덫. tmp 경로를 디렉터리가 점유하면
   * `writeFileSync` 가 `EISDIR` 로 죽는다 — Windows·리눅스 둘 다에서 재현된다
   * (권한 기반 재현은 이 호스트가 표현하지 못한다).
   */
  const blockAnchor = (dir: string): void => {
    fs.mkdirSync(path.join(dir, `local.anchor.json.${String(process.pid)}.tmp`))
  }

  it('앵커를 쓸 수 없으면 부팅 탐침이 잡는다', () => {
    const dir = mkDir()
    try {
      fs.writeFileSync(path.join(dir, 'local.jsonl'), '')
      blockAnchor(dir)
      const sink = createFileAuditSink(dir, () => new Date(0))
      // 체인은 멀쩡하다 — `verify` 로는 못 본다는 것이 이 테스트의 요점이다.
      expect(sink.verify('local').ok, 'verify 는 앵커 쓰기를 보지 않는다').toBe(true)
      expect(sink.probeWritable('local').ok).toBe(false)
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  /** 오탐 가드 — 정상 디렉터리를 막으면 아무도 못 뜬다. */
  it('정상이면 탐침이 통과한다 — 그리고 잔해를 남기지 않는다', () => {
    const dir = mkDir()
    try {
      const sink = createFileAuditSink(dir, () => new Date(0))
      expect(sink.probeWritable('local').ok).toBe(true)
      const strays = fs.readdirSync(dir).filter((f) => f.includes('tmp'))
      expect(strays, '탐침이 tmp 를 남겼다').toEqual([])
      // 탐침 뒤에도 정상 동작한다.
      sink.append('local', { type: 'security', principalId: 'p', tenantId: 'local', code: 'OK' })
      expect(sink.verify('local').ok).toBe(true)
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  /**
   * **앵커 쓰기가 실패하면 체인에 줄을 남기지 않는다 (라운드72 Z2-1).**
   *
   * 호출자는 `AUDIT_WRITE_FAILED` 를 듣고 **실행하지 않는다**(불변조건 1). 그런데
   * 체인에는 `begin` 이 남아 있으면, 감사는 "시작했다" 고 말하는데 아무 일도 일어나지
   * 않은 것이다. 실패는 **전부 아니면 전무**여야 한다.
   */
  it('앵커 쓰기가 실패하면 체인이 원래 길이로 돌아온다 (Z2-1)', () => {
    const dir = mkDir()
    try {
      const chain = path.join(dir, 'local.jsonl')
      fs.writeFileSync(chain, '')
      blockAnchor(dir)
      const sink = createFileAuditSink(dir, () => new Date(0))
      expect(() =>
        sink.append('local', { type: 'security', principalId: 'p', tenantId: 'local', code: 'OK' }),
      ).toThrow(SentinelError)
      expect(fs.readFileSync(chain, 'utf8'), '유령 레코드가 남았다').toBe('')
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  /** **반복 실패가 유령을 쌓지 않는다** — 실측으로 seq 가 늘어나는 것을 봤다. */
  it('앵커 실패를 반복해도 체인이 자라지 않는다 (Z2-1)', () => {
    const dir = mkDir()
    try {
      const chain = path.join(dir, 'local.jsonl')
      fs.writeFileSync(chain, '')
      blockAnchor(dir)
      const sink = createFileAuditSink(dir, () => new Date(0))
      for (let i = 0; i < 3; i += 1) {
        expect(() =>
          sink.append('local', { type: 'security', principalId: 'p', tenantId: 'local', code: 'OK' }),
        ).toThrow(SentinelError)
      }
      const lines = fs.readFileSync(chain, 'utf8').split(String.fromCharCode(10)).filter((l) => l !== '')
      expect(lines.length, '실패마다 줄이 붙는다').toBe(0)
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  /**
   * **이미 기록된 체인은 건드리지 않는다** — 되돌리기가 남의 줄을 자르면 그것이
   * 앵커가 막으려던 **꼬리 절단** 그 자체가 된다(B-46).
   */
  it('되돌리기는 자기 줄만 자른다 — 앞선 기록은 남는다 (Z2-1 오탐 가드)', () => {
    const dir = mkDir()
    try {
      const chain = path.join(dir, 'local.jsonl')
      const sink = createFileAuditSink(dir, () => new Date(0))
      sink.append('local', { type: 'security', principalId: 'p', tenantId: 'local', code: 'SEED' })
      const before = fs.readFileSync(chain, 'utf8')
      blockAnchor(dir)
      expect(() =>
        sink.append('local', { type: 'security', principalId: 'p', tenantId: 'local', code: 'X' }),
      ).toThrow(SentinelError)
      expect(fs.readFileSync(chain, 'utf8'), '앞선 기록이 잘렸다').toBe(before)
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })
})

/**
 * **1-C — 전송 이벤트 둘은 체인에 그냥 얹힌다 (설계 §7).**
 *
 * 체인은 형태를 모른다(해시 연쇄다). 그래서 이 블록이 잠그는 것은 "새 형태가 체인을 깨지 않는다" 와
 * "옛 레코드의 바이트가 그대로다" 둘이고, 거기에 형태 계약 하나를 **컴파일 시점에** 얹는다 —
 * `transfer.begin` 에는 `decision` 이 없다. 전송은 언제나 사람이 승인한 것이고 grant 탑승이 없다.
 * 필드가 있으면 `'allow'` 가 들어갈 자리가 생기고, 그것은 승인 없이 열린 전송이 감사에서 **정상처럼
 * 읽히는** 길이다.
 *
 * ⚠ `decision` 시험의 본체는 `@ts-expect-error` 다. vitest 는 타입을 보지 않으므로 런타임 단언
 * (`'decision' in …`)만으로는 **타입에 필드를 되살려도** 초록이다. `npm run typecheck` 가 그 줄을
 * 집행한다 — 지시문이 더는 오류를 가리지 않으면 TS2578 로 빨갛다.
 */
describe('전송 이벤트 (1-C · 설계 §7)', () => {
  type TransferBegin = Extract<AuditEvent, { type: 'transfer.begin' }>
  type TransferEnd = Extract<AuditEvent, { type: 'transfer.end' }>

  const UP_ID = '0123456789abcdef0123456789abcdef'
  const DOWN_ID = 'fedcba9876543210fedcba9876543210'
  const FAIL_ID = '00112233445566778899aabbccddeeff'
  const SHA_A = 'a'.repeat(64)
  const SHA_B = 'b'.repeat(64)
  /** 감사 줄에 실리는 문자열일 뿐 파일시스템에서 열리지 않는다. 그래도 가짜 절대 경로는 쓰지 않는다. */
  const LOCAL_FILE = path.join(os.tmpdir(), 'sentinel-xfer', 'release.tar')

  const uploadBegin = (transferId = UP_ID): TransferBegin => ({
    type: 'transfer.begin',
    principalId: 'local',
    tenantId: 'local',
    hostId: 'web1',
    transferId,
    direction: 'upload',
    localPath: LOCAL_FILE,
    remotePath: '/srv/app/release.tar',
    remoteRoot: '/srv/app',
    bytes: 5,
    sha256: SHA_A,
    inventoryEpoch: 'ie',
  })

  /** 다운로드는 승인 시점에 바이트 수도 해시도 모른다 — 두 필드가 **없다**. */
  const downloadBegin = (): TransferBegin => ({
    type: 'transfer.begin',
    principalId: 'local',
    tenantId: 'local',
    hostId: 'web1',
    transferId: DOWN_ID,
    direction: 'download',
    localPath: LOCAL_FILE,
    remotePath: '/srv/app/log.txt',
    remoteRoot: '/srv/app',
    inventoryEpoch: 'ie',
  })

  const renamedEnd = (): TransferEnd => ({
    type: 'transfer.end',
    tenantId: 'local',
    beginSeq: 1,
    transferId: UP_ID,
    outcome: 'renamed',
    remoteResolved: '/data/app/release.tar',
    bytes: 5,
    sha256: SHA_A,
  })

  const createdEnd = (): TransferEnd => ({
    type: 'transfer.end',
    tenantId: 'local',
    beginSeq: 3,
    transferId: DOWN_ID,
    outcome: 'created',
    remoteResolved: '/data/app/log.txt',
    bytes: 9,
    sha256: SHA_B,
  })

  /**
   * 선택 필드 **전부**를 한 레코드에 싣는다. 실제 실패가 이 모두를 한꺼번에 갖지는 않는다 — 여기서 보는 것은
   * 직렬화가 어느 키도 잃지 않는가다(`detail` 은 exec `end` 의 B-138 과 같은 모양의 문자열 맵이다).
   */
  const failedEnd = (): TransferEnd => ({
    type: 'transfer.end',
    tenantId: 'local',
    beginSeq: 5,
    transferId: FAIL_ID,
    outcome: 'failed',
    remoteResolved: '/data/app/release.tar',
    bytes: 5,
    sha256: SHA_A,
    stage: 'rename',
    error: 'TRANSFER_FAILED',
    tempLeft: `.sentinel-${FAIL_ID}.tmp`,
    localLeft: 'release.tar',
    detail: { known: 'SHA256:aaaa', offered: 'SHA256:bbbb', fingerprint: 'SHA256:bbbb', keyType: 'ssh-ed25519', why: 'x' },
  })

  /** 실제 순서대로 — begin 이 먼저 있고 end 의 `beginSeq` 가 그것을 가리킨다. */
  const appendAll = (sink: AuditSink): AuditRecord[] => [
    sink.append('local', uploadBegin()),
    sink.append('local', renamedEnd()),
    sink.append('local', downloadBegin()),
    sink.append('local', createdEnd()),
    sink.append('local', uploadBegin(FAIL_ID)),
    sink.append('local', failedEnd()),
  ]

  it('메모리 싱크에 얹히고 체인이 검증된다 — 모든 필드가 레코드까지 살아남는다', () => {
    const sink = createMemoryAuditSink(clockFrom())
    const rows = appendAll(sink)
    expect(verifyChain(sink.read('local'), undefined, 'local')).toEqual({ ok: true })
    expect(rows.map((r) => r.type)).toEqual([
      'transfer.begin',
      'transfer.end',
      'transfer.begin',
      'transfer.end',
      'transfer.begin',
      'transfer.end',
    ])
    const failed = rows[5]
    expect(failed).toMatchObject(failedEnd())
    // 이벤트의 키 + 체인이 붙인 넷이 **전부**다 — 싱크가 없는 필드를 만들어 내지 않는다.
    expect(Object.keys(failed ?? {}).sort()).toEqual(
      [...Object.keys(failedEnd()), 'hash', 'prevHash', 'seq', 'ts'].sort(),
    )
  })

  describe('파일 싱크', () => {
    let dir: string
    beforeEach(() => {
      dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sentinel-xfer-audit-'))
    })
    afterEach(() => {
      fs.rmSync(dir, { recursive: true, force: true })
    })

    it('JSONL 로 적고 다시 읽어도 같고, 부팅 검증(앵커 포함)을 통과한다', () => {
      const sink = createFileAuditSink(dir, clockFrom())
      const written = appendAll(sink)
      // `read` 는 줄이 정규형 **바이트**인지까지 본다(라운드64 F1) — 새 형태도 그 검사를 지난다.
      const reread = createFileAuditSink(dir, clockFrom()).read('local')
      expect(reread).toEqual(written)
      expect(verifyChain(reread, undefined, 'local')).toEqual({ ok: true })
      expect(sink.verify('local')).toEqual({ ok: true })
    })
  })

  describe('transfer.begin 에는 decision 이 없다', () => {
    it.each([
      ['업로드', uploadBegin()],
      ['다운로드', downloadBegin()],
    ])('%s begin 과 그 레코드에 decision 이 없다', (_label, event) => {
      expect('decision' in event).toBe(false)
      const rec = createMemoryAuditSink(clockFrom()).append('local', event)
      expect('decision' in rec).toBe(false)
    })

    it('다운로드 begin 은 bytes 도 sha256 도 싣지 않는다 — 업로드만 승인 시점에 안다', () => {
      const rec = createMemoryAuditSink(clockFrom()).append('local', downloadBegin())
      expect('bytes' in rec).toBe(false)
      expect('sha256' in rec).toBe(false)
      const up = createMemoryAuditSink(clockFrom()).append('local', uploadBegin())
      expect(up).toMatchObject({ bytes: 5, sha256: SHA_A })
    })

    it('begin 리터럴에 decision 을 넣으면 컴파일이 막힌다', () => {
      const withDecision: TransferBegin = {
        ...uploadBegin(),
        // @ts-expect-error — transfer.begin 에는 decision 이 없다: 전송은 언제나 사람이 승인했고 grant 탑승이 없다
        decision: 'allow',
      }
      expect(withDecision.type).toBe('transfer.begin')
    })
  })

  /**
   * **R33-01 이 새 형태에도 걸린다.** `end` 에 테넌트가 없던 초판은 레코드가 아무 체인에나 꽂혔다 —
   * 두 이벤트가 `tenantId` 를 들고 오고, 싱크가 그것을 파티션 키와 대조한다.
   */
  it.each([
    ['transfer.begin', uploadBegin()],
    ['transfer.end', renamedEnd()],
  ])('%s 는 다른 테넌트 체인에 꽂히지 않는다', (_type, event) => {
    try {
      createMemoryAuditSink(clockFrom()).append('other', event)
      expect.unreachable('거부되지 않았다')
    } catch (e) {
      expect(e).toBeInstanceOf(SentinelError)
      expect((e as SentinelError).code).toBe('AUDIT_WRITE_FAILED')
    }
  })

  /**
   * **새 형태가 옛 레코드의 바이트를 바꾸지 않는다.** 이미 디스크에 쌓인 체인은 업그레이드 뒤에도 같은
   * 해시로 검증돼야 한다 — 직렬화 · 정제 · 해시 중 어느 하나가 이벤트 종류를 보기 시작하면 이 여섯이 갈린다.
   *
   * 값은 전송 이벤트를 넣기 **전**(`b684c4e`)의 `chain.ts` 로 같은 입력을 돌려 잡았다. 시계가 고정이라
   * `ts` 가 결정적이다.
   */
  it('기존 이벤트만 담은 체인의 해시가 그대로다', () => {
    const sink = createMemoryAuditSink(clockFrom())
    sink.append('local', beginEvent())
    sink.append('local', endEvent())
    sink.append('local', { type: 'security', principalId: 'local', tenantId: 'local', code: 'POLICY_DENIED' })
    sink.append('local', {
      type: 'tunnel.open',
      principalId: 'local',
      tenantId: 'local',
      hostId: 'db1',
      remoteHost: '127.0.0.1',
      remotePort: 5432,
      tunnelId: 't1',
      grant: { kind: 'once' },
    })
    sink.append('local', { type: 'tunnel.bound', principalId: 'local', tenantId: 'local', tunnelId: 't1', localPort: 40001 })
    sink.append('local', {
      type: 'tunnel.close',
      principalId: 'local',
      tenantId: 'local',
      tunnelId: 't1',
      bytesUp: 10,
      bytesDown: 20,
      durationMs: 30,
    })
    expect(sink.read('local').map((r) => r.hash)).toEqual([
      '231bea6a8968c40b26ade186b15d1f8abf609b18b177dfbf08efeb309b20da31', // begin
      'ad5b26f381d661d1f65609362abcbd66f061bef6b2b23a7630e0583bac77b5a4', // end
      '3510cce9def614d00e63638dff629b46467cce1f6210cfea490e8b86b862d4f9', // security
      'de5c6a3b3b4bd51bb3557726c2e516bfcb589f15b28384776d7897f431d1f23e', // tunnel.open
      'ad62926eabf2ce13da57dcfbfc2f2cd5ff8e68521a54178dfe7c8cd1e591ce1d', // tunnel.bound
      '93d89af96d247d5e031498be0aec631ea0685a0bbdff9f8e17810780e2befba3', // tunnel.close
    ])
  })
})
