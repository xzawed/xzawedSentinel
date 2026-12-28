import { describe, expect, it } from 'vitest'
import { assertWireEncodable, posixQuote, quoteArgv } from '../src/wire/quote.js'
import { SentinelError } from '../src/errors.js'
import { CORPUS, shellSplit } from './helpers/shell-split.js'

describe('posixQuote', () => {
  it('평범한 문자열을 작은따옴표로 감싼다', () => {
    expect(posixQuote('hello')).toBe("'hello'")
  })

  it('작은따옴표를 닫기-이스케이프-열기로 처리한다', () => {
    expect(posixQuote("it's")).toBe("'it'\\''s'")
  })

  it('여러 개의 작은따옴표를 각각 처리한다', () => {
    expect(posixQuote("a'b'c")).toBe("'a'\\''b'\\''c'")
  })

  it('작은따옴표 단독', () => {
    expect(posixQuote("'")).toBe("''\\'''")
  })

  it('연속된 작은따옴표', () => {
    expect(posixQuote("''")).toBe("''\\'''\\'''")
  })

  it('역슬래시는 작은따옴표 밖, 큰따옴표 안에 쓴다', () => {
    expect(posixQuote('a\\b')).toBe(`'a'"\\\\"'b'`)
    expect(posixQuote("\\'")).toBe(`''"\\\\"''\\'''`)
  })

  it('역슬래시가 다른 자리에 남지 않는다 (B-192)', () => {
    // fish 는 작은따옴표 안의 역슬래시를 해석하고, 3.1 까지는 맨 `\\\\` 뒤의 따옴표를 이스케이프로 읽어 괄호 속을 실행한다.
    // 그래서 남아도 되는 모양은 둘뿐이다. 옛 fish 는 통합 시험에 없어 이 성질이 지킨다.
    for (const s of [...CORPUS, "/var/log/x\\';id #", '/var/log/x\\(id)', '\\\\', 'a\\\n', "\\'\\"]) {
      const rest = posixQuote(s).replaceAll(`"\\\\"`, '').replaceAll("\\'", '')
      expect(rest, JSON.stringify(s)).not.toContain('\\')
    }
  })

  it('셸 메타문자를 리터럴로 만든다', () => {
    for (const s of ['$(id)', '`id`', 'a; reboot', 'a | b', '*', '~', '>out']) {
      expect(posixQuote(s)).toBe(`'${s}'`)
    }
  })

  it('개행과 탭을 그대로 담는다', () => {
    expect(posixQuote('a\nb\tc')).toBe("'a\nb\tc'")
  })

  it('빈 문자열도 인자 하나로 보존한다', () => {
    expect(posixQuote('')).toBe("''")
  })

  it('NUL 바이트는 거부한다', () => {
    expect(() => posixQuote('a\0b')).toThrow(SentinelError)
    try {
      posixQuote('a\0b')
    } catch (e) {
      expect((e as SentinelError).code).toBe('UNQUOTABLE_ARG')
    }
  })
})

describe('quoteArgv', () => {
  it('인자를 공백으로 잇는다', () => {
    expect(quoteArgv(['ls', '-la', '/var/log'])).toBe("'ls' '-la' '/var/log'")
  })

  it('공백을 포함한 인자가 하나로 유지된다', () => {
    // 인용을 빠뜨린 join 구현을 잡는 케이스. 공백 없는 토큰만 쓰면 약한 구현이 살아남는다.
    expect(quoteArgv(['printf', '%s', 'a b'])).toBe("'printf' '%s' 'a b'")
  })

  it('요소 하나의 NUL 실패를 전파한다', () => {
    expect(() => quoteArgv(['ls', 'a\0b'])).toThrow(SentinelError)
  })

  it('빈 argv 는 빈 문자열', () => {
    expect(quoteArgv([])).toBe('')
  })
})

describe('셸 복원 왕복 — 독립 오라클', () => {
  it.each(CORPUS.map((s) => [JSON.stringify(s), s] as const))(
    '%s 를 인용하면 셸이 원본 인자 하나로 되돌린다',
    (_label, s) => {
      expect(shellSplit(posixQuote(s))).toEqual([s])
    },
  )

  it('오라클에 이빨이 있다 — 큰따옴표 구현은 이 왕복을 통과하지 못한다', () => {
    // 이 테스트가 없으면 shellSplit 이 무엇이든 통과시키는 무딘 오라클일 때
    // 위의 왕복 전부가 공허해진다. "무엇이 통과시키는가"를 한 번 더 묻는 자리다.
    const naiveDoubleQuote = (s: string): string => `"${s}"`
    expect(() => shellSplit(naiveDoubleQuote('$(id)'))).toThrow('확장')
  })

  it('quoteArgv 는 인자 경계를 보존한다', () => {
    const argv = ['printf', '%s', 'a b', "it's", '', 'a\nb', '한글 😀', '$(id)', '--']
    expect(shellSplit(quoteArgv(argv))).toEqual(argv)
  })
})

describe('UTF-8 정의역 (스펙 §4-1 두 번째 조건)', () => {
  // JS 문자열은 UTF-16 이다. 고립 서로게이트는 NUL 이 아니지만 UTF-8 로 왕복하지 못하고
  // Buffer 인코딩이 U+FFFD 로 조용히 바꾼다 — 정책이 검사한 값과 원격이 받은 바이트가
  // 달라진다(불변조건 8). 조용한 변조 대신 거부해야 한다.
  it('고립 상위 서로게이트를 거부한다', () => {
    expect(() => posixQuote('/var/log/\uD800')).toThrow(SentinelError)
  })

  it('고립 하위 서로게이트를 거부한다', () => {
    expect(() => posixQuote('\uDFFF')).toThrow(SentinelError)
  })

  it('거부 코드는 UNQUOTABLE_ARG 다', () => {
    try {
      posixQuote('\uD800')
      expect.unreachable('거부되지 않았다')
    } catch (e) {
      expect((e as SentinelError).code).toBe('UNQUOTABLE_ARG')
    }
  })

  it('quoteArgv 가 요소 하나의 서로게이트 실패를 전파한다', () => {
    expect(() => quoteArgv(['ls', '\uD800'])).toThrow(SentinelError)
  })

  it('올바르게 짝지어진 서로게이트(이모지)는 통과시킨다', () => {
    // 거부 규칙이 너무 넓으면 정상 유니코드가 막힌다. 그 반대 방향도 단언한다.
    expect(posixQuote('😀')).toBe("'😀'")
    expect(Buffer.from('😀', 'utf8').toString('utf8')).toBe('😀')
  })

  it('통과한 인자는 UTF-8 왕복이 바이트 동일하다', () => {
    for (const s of CORPUS) {
      const quoted = posixQuote(s)
      expect(Buffer.from(quoted, 'utf8').toString('utf8')).toBe(quoted)
    }
  })
})

describe('거부의 문장이 까닭을 맞게 말한다', () => {
  it.each(['인자', '스크립트'])('%s — NUL 과 고립 서로게이트를 가른다', (what) => {
    expect(() => assertWireEncodable('a\0b', what)).toThrow(/NUL/)
    expect(() => assertWireEncodable('a\ud800b', what)).toThrow(/고립 서로게이트/)
    expect(() => assertWireEncodable('a\0\ud800b', what)).toThrow(/NUL/)
  })
})

describe('NUL 경계', () => {
  it('NUL 단독', () => {
    expect(() => posixQuote('\0')).toThrow(SentinelError)
  })

  it('선행 NUL', () => {
    expect(() => posixQuote('\0abc')).toThrow(SentinelError)
  })

  it('후행 NUL', () => {
    expect(() => posixQuote('abc\0')).toThrow(SentinelError)
  })
})
