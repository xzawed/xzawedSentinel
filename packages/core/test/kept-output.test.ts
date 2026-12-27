import { describe, expect, it } from 'vitest'
import { KeptOutput, shareBudget } from '../src/ssh/kept-output.js'

/**
 * **상한을 넘은 출력은 앞과 뒤를 남긴다 (B-193).** 앞만 남기면 로그의 끝과 진짜 오류가 사라지고, 두 스트림이 먼저 온
 * 순서로 예산을 나누면 같은 명령이 도착 순서에 따라 다른 결과를 낸다.
 */
const kept = (max: number, chunks: readonly (string | Buffer)[], share = max) => {
  const k = new KeptOutput(max)
  for (const c of chunks) k.push(Buffer.from(c))
  return { ...k.take(share), total: k.total }
}
const digits = (n: number): string => Array.from({ length: n }, (_, i) => String(i % 10)).join('')

describe('KeptOutput', () => {
  it('상한 안이면 그대로다 — 자리도 없다', () => {
    for (const n of [0, 1, 9, 10]) expect(kept(10, [digits(n)])).toEqual({ bytes: Buffer.from(digits(n)), total: n })
  })

  it('넘으면 앞 반과 뒤 반이고 잘린 자리를 준다', () => {
    const r = kept(10, ['0123456789abcdefXYZW!'])
    expect([r.bytes.toString(), r.gapAt, r.total]).toEqual(['01234XYZW!', 5, 21])
  })

  it('어떻게 쪼개져 와도 같다 — 순진한 구현과 전수로 견준다', () => {
    for (const max of [1, 2, 7, 10]) {
      for (let n = 0; n <= 40; n += 1) {
        const all = digits(n)
        for (const step of [1, 2, 3, 5, 11, 40]) {
          const chunks: string[] = []
          for (let i = 0; i < n; i += step) chunks.push(all.slice(i, i + step))
          for (const share of [max, Math.ceil(max / 2)]) {
            const head = Math.ceil(share / 2)
            const want = n <= share ? all : all.slice(0, head) + all.slice(n - (share - head))
            expect(kept(max, chunks, share).bytes.toString(), `max=${max} n=${n} step=${step} share=${share}`).toBe(want)
          }
        }
      }
    }
  })

  it.each([
    ['2바이트', 'é'], ['3바이트', '한'], ['4바이트', '😀'],
  ])('%s 문자를 앞에서도 뒤에서도 반으로 자르지 않는다', (_n, c) => {
    for (let max = 1; max <= 24; max += 1) {
      const { bytes, gapAt } = kept(max, [c.repeat(30)])
      const [head, tail] = [bytes.subarray(0, gapAt), bytes.subarray(gapAt)]
      const width = Buffer.byteLength(c)
      expect(head.toString(), `max=${max}`).toBe(c.repeat(Math.floor(Math.ceil(max / 2) / width)))
      expect(tail.toString(), `max=${max}`).toBe(c.repeat(Math.floor(Math.floor(max / 2) / width)))
    }
  })

  it('글자가 아닌 바이트도 끝없이 물리지 않는다 — 경계는 세 바이트 안에서만 찾는다', () => {
    const { bytes } = kept(100, [Buffer.alloc(500, 0x80)])
    expect(bytes.length).toBeGreaterThanOrEqual(100 - 3 - 3)
  })

  it('받은 조각의 사본을 쥔다 — 뒤쪽도', () => {
    const k = new KeptOutput(4)
    const slab = Buffer.from('abcdefgh')
    k.push(slab)
    slab.fill(0x58)
    expect(k.take(4).bytes.toString()).toBe('abgh')
  })

  it('돌려준 것도 사본이다 — 뒤에 온 바이트가 바꾸지 않는다', () => {
    const k = new KeptOutput(4)
    k.push(Buffer.from('abcd'))
    const { bytes } = k.take(4)
    k.push(Buffer.from('zz'))
    expect(bytes.toString()).toBe('abcd')
  })

  it('늘릴 때는 두 배로 늘린다 — 조각마다 다시 베끼지 않는다', () => {
    const k = new KeptOutput(1_000_000)
    k.push(Buffer.alloc(4_096))
    k.push(Buffer.alloc(1))
    expect(k.held).toBe(8_192)
  })

  it('한 바이트씩 온 출력도 바이트만큼만 쥔다 (B-203)', () => {
    const k = new KeptOutput(1_000_000)
    for (let i = 0; i < 100_000; i += 1) k.push(Buffer.from('x'))
    expect(k.held).toBeLessThanOrEqual(262_144)
    for (let i = 0; i < 30; i += 1) k.push(Buffer.alloc(100_000))
    expect(k.held).toBe(1_000_000)
  })
})

describe('shareBudget — 짧은 쪽은 온전히', () => {
  it.each([
    [100, 10, 20, [10, 20]],
    [100, 170, 5, [95, 5]],
    [100, 5, 170, [5, 95]],
    [100, 80, 80, [50, 50]],
    [101, 80, 80, [51, 50]],
    [100, 0, 500, [0, 100]],
    [100, 50, 51, [50, 50]],
  ])('max=%i stdout=%i stderr=%i', (max, a, b, want) => {
    expect(shareBudget(max, a, b)).toEqual(want)
  })
})
