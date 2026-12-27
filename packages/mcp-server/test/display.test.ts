import { SCREEN_TOTAL_MAX, SCREEN_VALUE_MAX } from '@sentinel-ssh/core'
import { describe, expect, it } from 'vitest'
import { fitsScreen, forApprovalDisplay, taintLines } from '../src/approver/display.js'

const ch = (n: number): string => String.fromCodePoint(n)

describe('승인 화면의 값 — 보이는 것이 승인되는 것 전부다', () => {
  it.each([200, SCREEN_VALUE_MAX, SCREEN_VALUE_MAX + 500])('%d자를 자르지 않는다', (n) => {
    expect(forApprovalDisplay('x'.repeat(n))).toBe(`"${'x'.repeat(n)}"`)
  })

  it.each([
    ['개행', 0x0a, '\\n'],
    ['ESC', 0x1b, '\\u001b'],
    ['BiDi RLO', 0x202e, '\\u202e'],
    ['ZWSP', 0x200b, '\\u200b'],
    ['줄 구분자', 0x2028, '\\u2028'],
    ['BOM', 0xfeff, '\\ufeff'],
    ['한글 채움', 0x3164, '\\u3164'],
    ['빈 점자', 0x2800, '\\u2800'],
    ['보충 변이 선택자', 0xe0100, '\\u{e0100}'],
    // 폭이 있어 설정에서는 받지만, 화면에서는 보통 공백과 구별되지 않는다.
    ['줄바꿈 없는 공백', 0xa0, '\\u00a0'],
    ['전각 공백', 0x3000, '\\u3000'],
    // 술어에는 없는 것 — 설정에서는 받고 화면에서만 가려낸다.
    ['빈 음표 머리', 0x1d159, '\\u{1d159}'],
    ['거란 문자 채움', 0x16fe4, '\\u{16fe4}'],
    ['상형문자 빈칸', 0x13441, '\\u{13441}'],
    ['상형문자 반 칸', 0x13442, '\\u{13442}'],
    ['사용자 정의 영역', 0xe000, '\\ue000'],
    ['배정되지 않은 자리', 0x378, '\\u0378'],
  ])('%s 는 이스케이프로 보인다', (_n, cp, want) => {
    expect(forApprovalDisplay(`a${ch(cp)}b`)).toBe(`"a${want}b"`)
  })

  it('보통 글자는 그대로다 (오탐 가드)', () => {
    const s = 'df -h /데이터 café é 漢字 😀 → ± ♪ العربية ไทย'
    expect(forApprovalDisplay(s)).toBe(`"${s}"`)
  })

  /** 우리가 넣은 표시는 따옴표 **밖**이다 — 값 안의 따옴표는 언제나 이스케이프되므로 값이 흉내 낼 수 없다. */
  it('긴 공백은 개수로 보인다 — 값이 그 표시를 흉내 내지 못한다', () => {
    expect(forApprovalDisplay(`echo ok${' '.repeat(2000)}; rm -rf /`)).toBe('"echo ok"[공백 2000개]"; rm -rf /"')
    expect(forApprovalDisplay('a"[공백 9개]"b')).toBe('"a\\"[공백 9개]\\"b"')
  })

  it('들여쓰기만큼의 공백은 그대로 둔다', () => {
    const s = `if x; then\n${' '.repeat(16)}echo 한글 😀\nfi`
    expect(forApprovalDisplay(s)).toBe(JSON.stringify(s))
    expect(forApprovalDisplay(' '.repeat(17))).toBe('""[공백 17개]""')
  })
})

describe('화면에 다 실리는가', () => {
  it('값 하나의 상한 — 코드포인트로 센다', () => {
    expect(fitsScreen(['x'.repeat(SCREEN_VALUE_MAX)], '')).toBe(true)
    expect(fitsScreen(['😀'.repeat(SCREEN_VALUE_MAX)], '')).toBe(true)
    expect(fitsScreen(['a', 'x'.repeat(SCREEN_VALUE_MAX + 1)], '')).toBe(false)
  })

  it('합의 상한 — 값이 아니라 그려진 글자로 센다', () => {
    expect(fitsScreen([], '😀'.repeat(SCREEN_TOTAL_MAX))).toBe(true)
    expect(fitsScreen([], 'x'.repeat(SCREEN_TOTAL_MAX + 1))).toBe(false)
  })

  it('한 값의 상한을 꽉 채운 평범한 스크립트는 합의 상한에 걸리지 않는다', () => {
    const script = `echo "a" && \\\n`.repeat(1000).slice(0, SCREEN_VALUE_MAX)
    expect(fitsScreen([script], forApprovalDisplay(script))).toBe(true)
  })
})

describe('직전의 신뢰 불가 출력', () => {
  const ref = (id: string, over: object = {}) => ({
    id, source: { hostId: 'web1', sourceKind: 'exec' as const, argvCanonical: ['cat', '/var/log/x'], ...over },
  })

  it('없으면 줄도 없다', () => {
    expect(taintLines([])).toBe('')
  })

  it('무엇을 어디서 읽었는지 한 줄씩 보인다 — 셸이면 스크립트다', () => {
    expect(taintLines([ref('t2', { sourceKind: 'shell', argvCanonical: [], script: 'id\nls' }), ref('t1')])).toBe(
      '⚠ 직전에 신뢰 불가 출력을 읽었습니다 — 최근 2건:\n  t2 · "web1": "id\\nls"\n  t1 · "web1": "cat" "/var/log/x"\n',
    )
  })

  it('인자의 경계가 보인다 — 한 인자와 여러 인자가 같은 글로 보이지 않는다', () => {
    const one = taintLines([ref('t1', { argvCanonical: ['rm -rf /tmp/x'] })])
    expect(one).toContain(': "rm -rf /tmp/x"')
    expect(taintLines([ref('t1', { argvCanonical: ['rm', '-rf', '/tmp/x'] })])).toContain(': "rm" "-rf" "/tmp/x"')
  })

  it('인자가 많아도 짧고, 몇 개를 뺐는지 말한다', () => {
    const s = taintLines([ref('t1', { argvCanonical: Array.from({ length: 500 }, (_, i) => `a${String(i)}`) })])
    expect([...s].length).toBeLessThan(400)
    expect(s).toMatch(/…\(뒤 인자 \d+개 생략\)/)
  })

  it.each([
    ['긴 이스케이프', { hostId: ch(0xe0100).repeat(200), argvCanonical: [ch(0xe0100).repeat(200), 'x'] }],
    ['빈 인자 여럿', { argvCanonical: Array.from({ length: 500 }, () => '') }],
    ['스크립트', { sourceKind: 'shell' as const, argvCanonical: [], script: ch(0x200b).repeat(500) }],
  ])('이스케이프로 부풀어도 짧다 — %s', (_n, over) => {
    const s = taintLines([ref('t1', over)])
    expect(s).toContain('생략')
    expect([...s].length).toBeLessThan(400)
  })

  /** 지난 요청의 것이라 이 요청을 나눠도 줄지 않는다 — 그래서 상한에 세지 않고 스스로 짧다. */
  it('길면 앞만 보이고 잘렸다고 말한다', () => {
    const long = 'x'.repeat(5000)
    const s = taintLines([ref('t1', { hostId: long, argvCanonical: [long] })])
    expect(s).toContain('생략')
    expect([...s].length).toBeLessThan(400)
  })
})
