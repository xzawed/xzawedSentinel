import { describe, expect, it } from 'vitest'
import { CORPUS, shellSplit } from './helpers/shell-split.js'

/**
 * **코퍼스 자체를 잠근다.**
 *
 * 3축 전수 검증의 meta-critic 이 실측했다: 코퍼스에서 항목 하나를 지우면 총 테스트 수가
 * 288 → 285 로 줄어드는데 **게이트는 초록**이다. 코퍼스 크기·구성을 잠그는 단언이 하나도
 * 없었기 때문이다. 각 항목 옆 주석은 "5축 감사 치명" 같은 유래를 적어 두는데, 그 항목이
 * 조용히 사라져도 아무도 모른다.
 *
 * 여기서 **개수와 필수 항목을 함께** 고정한다. 개수만 고정하면 항목을 바꿔치기할 수 있고,
 * 항목만 고정하면 다른 것이 지워진 것을 못 잡는다.
 */
describe('공용 코퍼스 계약', () => {
  it('항목 수가 고정돼 있다 — 늘리려면 이 숫자를 함께 고쳐라', () => {
    expect(CORPUS.length).toBe(30)
  })

  const REQUIRED: ReadonlyArray<readonly [string, string]> = [
    ["'", '단독 작은따옴표 — 인용기의 핵심 케이스'],
    ["a'b'c", '다중 따옴표 (GOVERNANCE §11 필수 코퍼스)'],
    ['-', 'cd 의 특수 피연산자 — 5축 감사 치명'],
    ['--', '옵션 종료자 모양'],
    ['-rf', '옵션처럼 보이는 값'],
    ['', '빈 문자열'],
    ['\\', '백슬래시'],
    ['a\nb', '개행'],
    ['$(id)', '명령 치환 모양'],
    ['한글', '유니코드'],
    ['😀', 'astral 코드포인트'],
  ]

  it.each(REQUIRED.map(([item, why]) => [JSON.stringify(item), item, why] as const))(
    '%s 를 포함한다 — %s',
    (_label, item) => {
      expect(CORPUS).toContain(item)
    },
  )

  it('NFC/NFD 쌍이 둘 다 들어 있다', () => {
    const nfc = `caf${String.fromCharCode(0x00e9)}`
    const nfd = `cafe${String.fromCharCode(0x0301)}`
    expect(CORPUS).toContain(nfc)
    expect(CORPUS).toContain(nfd)
  })

  it('shellSplit 은 코퍼스 밖에서도 계약을 지킨다 — 오라클 자기 검사', () => {
    // 오라클이 무디면 코퍼스를 아무리 늘려도 소용없다.
    expect(shellSplit("'a b'")).toEqual(['a b'])
    expect(shellSplit('a b')).toEqual(['a', 'b'])
    expect(() => shellSplit("'unclosed")).toThrow()
  })
})
