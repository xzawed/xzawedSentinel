import { describe, expect, it } from 'vitest'
import { posixQuote, quoteArgv } from '../src/wire/quote.js'
import { SentinelError } from '../src/errors.js'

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
