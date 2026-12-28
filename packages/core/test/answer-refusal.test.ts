import { describe, expect, it } from 'vitest'
import { recordAnswerRefusal } from '../src/approve/answer-refusal.js'
import { denial, deniedUnasked } from '../src/approve/denial.js'
import { unavailableError, type UnansweredWhy } from '../src/approve/types.js'
import { createMemoryAuditSink, type AuditSink } from '../src/audit/chain.js'
import { SentinelError } from '../src/errors.js'

/**
 * **질문과 따로 온 답 (B-164).** 새 판에서는 답이 늦게, 두 번, 물은 적 없이도 온다. 무엇이 언제 불리는지는 `parking.test.ts` 가
 * 재고, 여기는 그때 하는 말과 남기는 기록이 거짓말하지 않는지 본다.
 */

const WHO = { tenantId: 'local', principalId: 'p', hostId: 'web1' }
/** 모델에게 가는 문장의 상한(`register.ts` 의 `SENTENCE_MAX`). 넘으면 무엇을 해야 하는지가 잘려 나간다. */
const SENTENCE_MAX = 300
const refuse = (closed: () => number, message = '사람이 파일 전송을 거부했다') => denial(message, { decline: closed }, WHO)

describe('묻기 전에 묶는 거부', () => {
  it('제때 온 거부는 창이 없으면 문장 하나이고 detail 이 없다', () => {
    expect(denial('승인이 거부되었다', undefined, WHO)()).toMatchObject({ code: 'APPROVAL_DENIED', message: '승인이 거부되었다', detail: undefined })
  })

  it('제때 온 거부가 창을 닫았으면 그 수와 그 호스트의 것이라는 말이 붙는다', () => {
    const e = refuse(() => 2, '승인이 거부되었다')()
    expect(e).toMatchObject({
      message: '승인이 거부되었다 — 이 호스트에 열려 있던 세션 창도 닫았다. 다음 명령부터 다시 묻는다',
    })
    expect(e.detail).toEqual({ windowsClosed: 2 })
  })

  /** 늦은 거부는 다른 호스트를 부르는 요청에 실려 올 수 있다. 거기서 「이 호스트」 는 엉뚱한 곳을 가리킨다. */
  it.each(['timeout', 'used', 'unasked'] as const)('제때 오지 않은 거부(%s)는 물었던 호스트의 이름을 말하고 적는다', (after) => {
    const e = refuse(() => 1)(after)
    expect(e.message).toContain('물었던 호스트 "web1" 에 열려 있던 세션 창도 닫았다')
    expect(e.message).not.toContain('이 호스트')
    expect(e.detail).toEqual({ ...(after === 'used' ? { approval: 'used' } : {}), askedHost: 'web1', windowsClosed: 1 })
    expect(refuse(() => 0)(after).detail, '닫은 창이 없어도 무엇을 거부했는지는 남는다').toMatchObject({ askedHost: 'web1' })
  })

  it('설정의 호스트 이름이 길어도 해야 할 말이 잘리지 않는다', () => {
    const e = denial('사람이 파일 전송을 거부했다', { decline: () => 1 }, { ...WHO, hostId: 'h'.repeat(5000) })('used')
    expect(e.message).toMatch(/ssh_tunnel_close.*다음 명령부터 다시 묻는다$/)
    expect([...e.message].length).toBeLessThanOrEqual(SENTENCE_MAX)
  })

  /** 앞서 온 답이 승인이었으면 명령은 돌고 있다. "거부되었다" 만 말하면 모델은 안 돈 것으로 안다. */
  it.each([0, 3])("쓴 표의 거부는 used 이고, 앞의 것이 돌았을 수 있다고 말한다 — 닫은 창 %i", (closed) => {
    const e = refuse(() => closed)('used')
    expect(e).toMatchObject({ code: 'APPROVAL_DENIED', detail: { approval: 'used', ...(closed === 0 ? {} : { windowsClosed: closed }) } })
    expect(e.detail?.['windowsClosed']).toBe(closed === 0 ? undefined : closed)
    expect(e.message).toMatch(/^사람이 파일 전송을 거부했다/)
    expect(e.message).toMatch(/승인이었으면.*돌았거나 돌고 있을 수 있고.*멈추지 않는다.*ssh_tunnel_close/)
    expect(e.message.includes('세션 창도 닫았다')).toBe(closed > 0)
    expect([...e.message].length).toBeLessThanOrEqual(SENTENCE_MAX)
  })

  it('창을 닫다가 던져도 거부이고, 못 닫았다고 적는다', () => {
    const e = refuse(() => {
      throw new Error('저장소 고장')
    })('used')
    expect(e).toMatchObject({ code: 'APPROVAL_DENIED', detail: { approval: 'used', windowsClosed: 'failed' } })
    expect(e.message, '못 닫은 창을 닫았다고 했다').not.toContain('창')
  })
})

describe('어느 질문의 답인지 모르는 거부', () => {
  it('그 사람의 창을 모두 닫고, 앞의 것이 돌았는지는 모른다고 말한다', () => {
    const asked: unknown[] = []
    const e = deniedUnasked({ declineAll: (w) => (asked.push(w), 2) }, { tenantId: 'local', principalId: 'p' })
    expect(asked).toEqual([{ tenantId: 'local', principalId: 'p' }])
    expect(e).toMatchObject({ code: 'APPROVAL_DENIED', detail: { approval: 'unasked', windowsClosed: 2 } })
    expect(e.message).toMatch(/돌았는지는 알 수 없다.*모든 호스트/)
    expect([...e.message].length).toBeLessThanOrEqual(SENTENCE_MAX)
  })

  it('닫을 창이 없으면 닫았다고 하지 않는다', () => {
    const e = deniedUnasked(undefined, WHO)
    expect(e.detail).toEqual({ approval: 'unasked' })
    expect(e.message).not.toContain('닫았다')
  })
})

describe('답을 받지 않은 까닭의 문장', () => {
  const told = (why: UnansweredWhy): string => unavailableError({ why }).message

  it.each([
    // 전송의 화면에는 고를 범위가 없다. 어느 화면에나 맞는 말이어야 한다.
    ['form', /답이 없거나.*화면의 양식대로(?!.*grant)/],
    ['changed', /다른 요청에.*새로 묻는다/],
    ['used', /이 요청으로는.*승인이었으면.*돌았거나 돌고 있을 수 있다/],
    ['unasked', /이 요청으로는.*앞의 요청이 돌았는지는 알 수 없다.*새로 묻는다/],
  ] as const)('%s', (why, want) => {
    expect(unavailableError({ why })).toMatchObject({ code: 'APPROVAL_UNAVAILABLE', detail: { approval: why } })
    expect(told(why)).toMatch(want)
    expect([...told(why)].length).toBeLessThanOrEqual(SENTENCE_MAX)
  })

  /** 결과를 잃은 클라이언트가 같은 답을 다시 보낸 것일 수 있다. 앞의 것은 돌았다. */
  it('앞의 것을 모르는 둘은 아무것도 돌지 않았다고 하지 않는다', () => {
    for (const why of ['used', 'unasked'] as const) expect(told(why)).not.toMatch(/아무것도 (실행하지|돌지) 않았다/)
  })
})

describe('파이프라인 밖에서 거절한 답의 기록', () => {
  const asked = { tenantId: 'local', principalId: 'p', tool: 'ssh_exec', host: 'web1' }
  const recorded = (who: typeof asked | (Omit<typeof asked, 'host'> & { host: unknown }), e: SentinelError): unknown => {
    const audit = createMemoryAuditSink(() => new Date(0))
    recordAnswerRefusal(audit, who, e)
    expect(audit.read('local')).toHaveLength(1)
    return audit.read('local')[0]
  }

  it('무엇에 온 답이었는지와 까닭을 적는다', () => {
    expect(recorded({ ...asked, host: 'web2' }, refuse(() => 1)('used'))).toMatchObject({
      type: 'security', tenantId: 'local', principalId: 'p', code: 'APPROVAL_DENIED',
      detail: { op: 'approval.answer', tool: 'ssh_exec', host: 'web2', askedHost: 'web1', approval: 'used', windowsClosed: 1 },
    })
  })

  it('정해진 키만 옮긴다 — 오류가 실은 다른 값은 새지 않는다', () => {
    const e = new SentinelError('APPROVAL_UNAVAILABLE', 'x', { approval: 'unasked', script: 'export T=hunter2', host: 'db1', op: 'exec' })
    expect(recorded(asked, e)).toHaveProperty('detail', { op: 'approval.answer', tool: 'ssh_exec', host: 'web1', approval: 'unasked' })
  })

  it('호스트는 요청이 고른 글자다 — 정제하고 자르며, 글자가 아니면 뺀다', () => {
    const e = unavailableError({ why: 'unasked' })
    const host = `${String.fromCharCode(0x202e)}${'a'.repeat(5000)}`
    const { detail } = recorded({ ...asked, host }, e) as { detail: { host: string } }
    expect(detail.host).toMatch(/^\\u202ea+…$/)
    expect(detail.host.length).toBeLessThan(200)
    expect(recorded({ ...asked, host: { toString: () => 'x' } }, e)).not.toHaveProperty('detail.host')
  })

  it('기록이 던져도 거부를 가리지 않는다', () => {
    const full: AuditSink = {
      ...createMemoryAuditSink(() => new Date(0)),
      append: () => {
        throw new Error('디스크 가득')
      },
    }
    expect(() => recordAnswerRefusal(full, asked, unavailableError({ why: 'used' }))).not.toThrow()
  })
})
