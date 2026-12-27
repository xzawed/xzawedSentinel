import { describe, expect, it } from 'vitest'
import { REPEAT_WINDOW_MS, createRepeatLog } from '../src/approve/repeats.js'

/**
 * **클라이언트가 포기한 승인은 살아 있다 (B-195).** 읽기 시한이 지나도 취소를 보내지 않는 클라이언트에서는 모델이 같은
 * 요청을 다시 보내 화면이 둘이 된다. 둘 다 승인하면 두 번 돈다 — 둘째 화면이 그것을 말해야 한다.
 */
describe('createRepeatLog', () => {
  const setup = () => {
    let t = 0
    return { log: createRepeatLog(() => t), pass: (ms: number) => { t += ms } }
  }

  it('처음이면 아무 말도 없고, 기다리는 동안의 둘째는 waiting 이다', () => {
    const { log } = setup()
    const a = log.ask('k')
    expect([a.repeat, log.ask('k').repeat, log.ask('other').repeat]).toEqual([undefined, 'waiting', undefined])
  })

  it('답이 온 화면은 기다리는 것이 아니다 — 두 번 끝내도 남의 것을 빼지 않는다', () => {
    const { log } = setup()
    const a = log.ask('k')
    const b = log.ask('k')
    a.done()
    a.done()
    expect(log.ask('k').repeat).toBe('waiting')
    b.done()
  })

  it('다 끝나면 다시 처음이다', () => {
    const { log } = setup()
    log.ask('k').done()
    expect(log.ask('k').repeat).toBeUndefined()
  })

  it('방금 돌았으면 ran 이고, 시간이 지나면 잊는다', () => {
    const { log, pass } = setup()
    log.ran('k')
    pass(REPEAT_WINDOW_MS)
    const a = log.ask('k')
    expect(a.repeat).toBe('ran')
    a.done()
    pass(1)
    expect(log.ask('k').repeat).toBeUndefined()
  })

  it('떠 있는 화면이 있고 방금 나가기도 했으면 둘 다 말한다 — 하나가 다른 하나를 가리지 않는다', () => {
    const { log, pass } = setup()
    log.ask('k')
    log.ran('k')
    expect(log.ask('k').repeat).toBe('both')
    pass(REPEAT_WINDOW_MS + 1)
    expect(log.ask('k').repeat).toBe('waiting')
  })

  it('묻지 않고 도는 것만 이어져도 쌓이지 않는다', () => {
    const { log, pass } = setup()
    log.ran('a')
    pass(REPEAT_WINDOW_MS + 1)
    log.ran('b')
    expect(log.size).toBe(1)
  })

  it('다시 돌면 그때부터 센다', () => {
    const { log, pass } = setup()
    log.ran('k')
    log.ran('old')
    pass(REPEAT_WINDOW_MS - 1)
    log.ran('k')
    pass(2)
    log.ran('z')
    expect([log.ask('k').repeat, log.ask('old').repeat]).toEqual(['ran', undefined])
    expect(log.size).toBe(2)
  })
})
