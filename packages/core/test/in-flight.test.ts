import { describe, expect, it } from 'vitest'
import { SentinelError } from '../src/errors.js'
import { createSlots, type Slots } from '../src/in-flight.js'

const refusal = (s: Slots): SentinelError => {
  try {
    s.take()
  } catch (e) {
    if (e instanceof SentinelError) return e
    throw e
  }
  throw new Error('거절되지 않았다')
}

describe('자리 — 동시에 다루는 일의 상한 (B-182)', () => {
  it('상한까지 주고 그다음은 준 문장 그대로 바로 거절한다', () => {
    const s = createSlots(2, '둘까지다')
    s.take()
    s.take()
    expect(refusal(s)).toMatchObject({ code: 'TOO_MANY_IN_FLIGHT', message: '둘까지다' })
  })

  it('놓으면 다음이 들어온다. 거절된 요청은 자리를 쓰지 않는다', () => {
    const s = createSlots(1, 'x')
    const release = s.take()
    refusal(s)
    refusal(s)
    release()
    s.take()
    refusal(s)
  })

  it('두 번 놓아도 하나만 빈다', () => {
    const s = createSlots(1, 'x')
    const first = s.take()
    first()
    s.take()
    first()
    refusal(s)
  })
})
