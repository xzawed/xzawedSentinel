import { describe, expect, it } from 'vitest'
import { DECEPTIVE_SOURCE, deceptiveMatcher, hasDeceptive } from '../src/text/deceptive.js'

/**
 * **술어 모듈의 계약 (B-129 · 라운드82).**
 *
 * 이 모듈은 세 이스케이퍼와 설정 게이트가 **공유하는 유일한 집합**이다. 소비처가
 * 늘어날수록 두 가지가 위험해진다:
 *
 *     ① 집합이 갈린다        → `resolver-singleton.test.ts` 의 정의 단일성 가드가 센다
 *     ② 상태가 섞인다        → `/g` 정규식의 `lastIndex` 는 **객체에 붙는다**
 *
 * ②는 조용하다. `.replace()` 는 `lastIndex` 를 리셋하므로 오늘의 소비처(이스케이퍼
 * 셋)는 공유해도 멀쩡하다 — 그래서 **지금은 증상이 없고**, 누군가 `.test()` 를 쓰는
 * 순간 호출 순서에 따라 답이 바뀐다. 실측:
 *
 *     const G = /[\p{Cc}\p{Cf}]/gu
 *     G.test('\u0000')  → true
 *     G.test('\u0000')  → false      ← 같은 입력, 다른 답
 *
 * 라운드82 가 이 계약을 **mutation 으로 확인했다**: `deceptiveMatcher` 가 모듈 상수를
 * 돌려주게 바꿔도 당시 스위트 308건이 전부 초록이었다. 아래가 그 mutant 를 죽인다.
 */
describe('기만 코드포인트 술어 — 모듈 계약', () => {
  it('호출마다 새 사본을 준다 — 소비처 사이로 lastIndex 가 새지 않는다', () => {
    const a = deceptiveMatcher()
    const b = deceptiveMatcher()
    expect(a, '같은 객체를 돌려준다 — lastIndex 가 공유된다').not.toBe(b)

    // 증상을 직접 건다: 공유 객체라면 두 번째 test 가 false 다.
    expect(a.test('\u0000'), '첫 사본이 안 문다').toBe(true)
    expect(b.test('\u0000'), '두 번째 사본이 첫 사본의 lastIndex 를 물려받았다').toBe(true)
  })

  it('판정 술어는 호출 순서에 의존하지 않는다', () => {
    // `hasDeceptive` 가 `/g` 사본을 쓰면 여기서 두 번째가 false 가 된다.
    expect(hasDeceptive('\u0000')).toBe(true)
    expect(hasDeceptive('\u0000')).toBe(true)
    expect(hasDeceptive('\u202e')).toBe(true)
    expect(hasDeceptive('\u202e')).toBe(true)
  })

  /**
   * **집합의 경계** — 무엇을 물고 무엇을 안 무는가. 구현 정규식을 다시 적지 않고
   * **코드포인트 리터럴**로 건다(오라클 공모 회피).
   */
  it.each([
    ['NUL U+0000', '\u0000'],
    ['ESC U+001B', '\u001b'],
    ['DEL U+007F', '\u007f'],
    ['C1 CSI U+009B', '\u009b'],
    ['soft hyphen U+00AD', '\u00ad'],
    ['zero-width space U+200B', '\u200b'],
    ['ZWNJ U+200C', '\u200c'],
    ['ZWJ U+200D', '\u200d'],
    ['BiDi RLO U+202E', '\u202e'],
    ['line separator U+2028', '\u2028'],
    ['paragraph separator U+2029', '\u2029'],
    ['BOM U+FEFF', '\ufeff'],
    // 아래는 Cc·Cf 가 아니다 — 글자나 결합 문자인데 그려지지 않는다(B-170)
    ['한글 채움 U+3164', '\u3164'],
    ['반각 한글 채움 U+FFA0', '\uffa0'],
    ['초성 채움 U+115F', '\u115f'],
    ['중성 채움 U+1160', '\u1160'],
    ['결합 자소 이음 U+034F', '\u034f'],
    ['변이 선택자 U+FE0F', '\ufe0f'],
    ['보충 변이 선택자 U+E0100', '\u{e0100}'],
    ['빈 점자 U+2800', '\u2800'],
  ])('문다: %s', (_n, ch) => {
    expect(hasDeceptive(`a${ch}b`)).toBe(true)
  })

  /**
   * **오탐 가드.** 이 집합이 "비ASCII" 나 "공백" 으로 넓어지면 국제화된 설정이 죽는다.
   * ⚠ `nbsp` 는 `Zs` 이지 `Cf` 가 아니다 — 보이지 않지만 **폭이 있어** 눈에 띈다.
   */
  it.each([
    ['평범한 ASCII', 'web1'],
    ['한글', '한글-서버'],
    ['그리스 문자', 'π'],
    ['이모지', '😀'],
    ['아랍 IDN', 'مثال.example'],
    ['punycode', 'xn--mgbh0fb.example'],
    ['no-break space U+00A0', 'a b'],
    ['전각 문자', 'ｗｅｂ'],
    ['풀어쓴 한글(NFD)', '\u1112\u1161\u11ab\u1100\u1173\u11af'],
    ['호환 자모', 'ㅎㅏㄴ'],
    ['점이 있는 점자', '\u2801'],
    ['결합 악센트', 'e\u0301'],
    ['이모지 피부색', '\u{1f44d}\u{1f3fd}'],
  ])('안 문다: %s', (_n, value) => {
    expect(hasDeceptive(value)).toBe(false)
  })

  it('소스는 리터럴 하나에서 나온다 — 소비처가 같은 집합을 받는다', () => {
    expect(DECEPTIVE_SOURCE).toBe(deceptiveMatcher().source)
    // 공허성 자기검사: 소스가 빈 문자열이면 위 단언들이 무의미하다.
    expect(DECEPTIVE_SOURCE.length).toBeGreaterThan(8)
  })
})
