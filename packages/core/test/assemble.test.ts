import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { assemble } from '../src/wire/assemble.js'
import { SentinelError } from '../src/errors.js'
import { CORPUS, shellSplit } from './helpers/shell-split.js'

const exec = (argv: string[], extra: Record<string, unknown> = {}) =>
  assemble({ kind: 'exec', argv, ...extra } as never, 'posix-sh')

describe('assemble — exec', () => {
  it('argv 만 있으면 인용해 이어붙인다', () => {
    const op = exec(['df', '-h'])
    expect(op.kind).toBe('exec')
    if (op.kind !== 'exec') throw new Error('unreachable')
    expect(op.wire.text).toBe("'df' '-h'")
    expect(op.wire.argvCanonical).toEqual(['df', '-h'])
    expect(op.wire.quoteStyle).toBe('posix-sh')
  })

  it('cwd 는 cd -- 접두로 인코딩한다', () => {
    const op = exec(['ls'], { cwd: '/var/www' })
    if (op.kind !== 'exec') throw new Error('unreachable')
    expect(op.wire.text).toBe("CDPATH= cd -- '/var/www' && 'ls'")
  })

  it('- 로 시작하는 cwd 도 안전하다', () => {
    const op = exec(['ls'], { cwd: '-rf' })
    if (op.kind !== 'exec') throw new Error('unreachable')
    expect(op.wire.text).toBe("CDPATH= cd -- '-rf' && 'ls'")
  })

  it('env 는 대입 접두로 인코딩한다', () => {
    const op = exec(['printenv', 'FOO'], { env: { FOO: 'b ar' } })
    if (op.kind !== 'exec') throw new Error('unreachable')
    expect(op.wire.text).toBe("FOO='b ar' 'printenv' 'FOO'")
  })

  it('cwd 와 env 가 함께면 cd 가 먼저다', () => {
    const op = exec(['x'], { cwd: '/tmp', env: { A: '1' } })
    if (op.kind !== 'exec') throw new Error('unreachable')
    expect(op.wire.text).toBe("CDPATH= cd -- '/tmp' && A='1' 'x'")
  })

  it('env 키가 여러 개면 사전순으로 안정 정렬한다', () => {
    const op = exec(['x'], { env: { B: '2', A: '1' } })
    if (op.kind !== 'exec') throw new Error('unreachable')
    expect(op.wire.text).toBe("A='1' B='2' 'x'")
  })

  it('잘못된 env 키를 거부한다', () => {
    for (const bad of ['1A', 'A-B', 'A B', '', 'A=B']) {
      expect(() => exec(['x'], { env: { [bad]: 'v' } })).toThrow(SentinelError)
    }
  })

  it('조립기가 eval 접두를 생성하지 않는다', () => {
    // 오라클 주의: not.toContain('eval') 은 argv0 가 'eval' 이면 오탐이다.
    // 검사해야 할 것은 "조립기가 만든 접두"이므로 인용된 argv 부분을 잘라내고 본다.
    const op = exec(['x'], { cwd: '/tmp', env: { A: '1' } })
    if (op.kind !== 'exec') throw new Error('unreachable')
    const prefix = op.wire.text.slice(0, op.wire.text.indexOf("'x'"))
    expect(prefix).toBe("CDPATH= cd -- '/tmp' && A='1' ")
    expect(prefix).not.toMatch(/\beval\b/)
  })

  it('env 값의 작은따옴표를 인용한다', () => {
    const op = exec(['x'], { env: { MSG: "it's" } })
    if (op.kind !== 'exec') throw new Error('unreachable')
    expect(op.wire.text).toBe("MSG='it'\\''s' 'x'")
  })

  it('env 값의 NUL 을 거부한다', () => {
    expect(() => exec(['x'], { env: { A: 'b\0c' } })).toThrow(SentinelError)
  })

  it('공백·개행을 포함한 cwd 를 인용한다', () => {
    const op = exec(['x'], { cwd: '/tmp/a b\nc' })
    if (op.kind !== 'exec') throw new Error('unreachable')
    expect(op.wire.text).toBe("CDPATH= cd -- '/tmp/a b\nc' && 'x'")
  })

  it('timeoutMs 는 wire 와 hash 에 영향을 주지 않는다', () => {
    const a = exec(['df', '-h'], { timeoutMs: 1000 })
    const b = exec(['df', '-h'], { timeoutMs: 9999 })
    if (a.kind !== 'exec' || b.kind !== 'exec') throw new Error('unreachable')
    expect(a.wire.text).toBe(b.wire.text)
    expect(a.hash).toBe(b.hash)
  })

  it('hash 는 wire.text 만의 sha256 이 아니다 (Grok 라운드7 치명 2 회귀 가드)', () => {
    // 초안은 sha256(wire.text) 였다. 그러면 exec 와 shell 이 같은 바이트를 만들 때
    // 승인 티어가 다른 두 Intent 가 같은 grant·감사 키를 갖는다. 옛 공식으로 되돌아가는
    // 회귀를 여기서 막는다 — 정확한 새 공식은 sourceKind describe 가 단언한다.
    const op = exec(['df', '-h'])
    if (op.kind !== 'exec') throw new Error('unreachable')
    const bare = createHash('sha256').update(op.wire.text, 'utf8').digest('hex')
    expect(op.hash).not.toBe(`sha256:${bare}`)
  })

  it('빈 argv 를 거부한다', () => {
    expect(() => exec([])).toThrow(SentinelError)
  })

  it('NUL 인자를 거부한다', () => {
    expect(() => exec(['ls', 'a\0b'])).toThrow(SentinelError)
  })

  it('같은 입력은 같은 해시를 준다', () => {
    expect(exec(['df', '-h']).hash).toBe(exec(['df', '-h']).hash)
  })

  it('다른 입력은 다른 해시를 준다', () => {
    expect(exec(['df', '-h']).hash).not.toBe(exec(['df', '-x']).hash)
  })
})

describe('assemble — shell', () => {
  it('스크립트를 원문 그대로 싣는다', () => {
    const op = assemble({ kind: 'shell', script: "df -h | awk '{print $5}'" }, 'posix-sh')
    if (op.kind !== 'exec') throw new Error('unreachable')
    expect(op.wire.text).toBe("df -h | awk '{print $5}'")
    expect(op.wire.argvCanonical).toEqual([])
  })

  it('cwd 가 있으면 cd 접두를 붙인다 (&& 가 아니라 || exit $? — 치명 1)', () => {
    const op = assemble({ kind: 'shell', script: 'ls', cwd: '/tmp' }, 'posix-sh')
    if (op.kind !== 'exec') throw new Error('unreachable')
    expect(op.wire.text).toBe("CDPATH= cd -- '/tmp' || exit $?\nls")
  })

  it('스크립트는 인용하지 않는다 — 그래서 항상 승인 대상이다', () => {
    const op = assemble({ kind: 'shell', script: 'rm -rf /tmp/x || true' }, 'posix-sh')
    if (op.kind !== 'exec') throw new Error('unreachable')
    expect(op.wire.text).toBe('rm -rf /tmp/x || true')
    expect(op.wire.argvCanonical).toEqual([])
  })

  it('NUL 을 포함한 스크립트를 거부한다', () => {
    expect(() => assemble({ kind: 'shell', script: 'a\0b' }, 'posix-sh')).toThrow(SentinelError)
  })
})

describe('assemble — 미지원 셸', () => {
  it('posix-sh 가 아니면 거부한다', () => {
    expect(() =>
      assemble({ kind: 'exec', argv: ['ls'] }, 'powershell' as never),
    ).toThrow(SentinelError)
  })
})

describe('assemble — chdir 실패 시맨틱 (Grok 라운드7 치명 1)', () => {
  // POSIX 에서 && 와 || 는 같은 우선순위·좌결합이다. 접두를 && 로 붙이면
  //   cd -- Q && <script 의 첫 명령> || <script 의 나머지>
  // 로 파싱돼, cd 가 실패해도 || 뒤가 **원래 디렉터리에서** 실행된다.
  // 실제 sh 로 확인한 동작이다. 승인자가 승인한 것과 실행되는 것이 달라진다(불변조건 8).
  it('shell + cwd 는 && 가 아니라 || exit $? 로 접두를 붙인다', () => {
    const op = assemble({ kind: 'shell', script: 'echo SAFE || echo LEAK', cwd: '/var/www' }, 'posix-sh')
    if (op.kind !== 'exec') throw new Error('unreachable')
    expect(op.wire.text).toBe("CDPATH= cd -- '/var/www' || exit $?\necho SAFE || echo LEAK")
  })

  it('접두가 스크립트의 최상위 || 와 결합할 수 없다', () => {
    // 구조 단언: cd 절과 스크립트가 개행으로 갈려 있어야 하며,
    // cd 절 자체에 && 가 없어야 한다.
    const op = assemble({ kind: 'shell', script: 'a || b', cwd: '/tmp' }, 'posix-sh')
    if (op.kind !== 'exec') throw new Error('unreachable')
    const [cdLine, ...rest] = op.wire.text.split('\n')
    expect(cdLine).toBe("CDPATH= cd -- '/tmp' || exit $?")
    expect(cdLine).not.toContain('&&')
    expect(rest.join('\n')).toBe('a || b')
  })

  it('스크립트를 중괄호나 서브셸로 감싸지 않는다', () => {
    // 감싸면 사용자 스크립트가 조립기 구문 안으로 들어가 here-doc·끝나는 주석·
    // 불균형 중괄호가 조립을 깨뜨린다. 원문을 한 글자도 건드리지 않아야 한다.
    const script = 'cat <<EOF\nhello\nEOF\n# 끝나는 주석'
    const op = assemble({ kind: 'shell', script, cwd: '/tmp' }, 'posix-sh')
    if (op.kind !== 'exec') throw new Error('unreachable')
    expect(op.wire.text.endsWith(script)).toBe(true)
    expect(op.wire.text).not.toContain('{')
    expect(op.wire.text).not.toContain('(')
  })

  it('exec + cwd 는 && 를 유지한다 — 뒤가 인용된 단일 단순 명령이라 결합 대상이 없다', () => {
    const op = exec(['ls', '-la'], { cwd: '/var/www' })
    if (op.kind !== 'exec') throw new Error('unreachable')
    expect(op.wire.text).toBe("CDPATH= cd -- '/var/www' && 'ls' '-la'")
  })
})

describe('assemble — sourceKind 와 해시 경계 (Grok 라운드7 치명 2)', () => {
  it('exec 와 shell 이 같은 wire.text 여도 다른 해시를 준다', () => {
    // 실행되는 바이트는 같지만 정책 티어가 다르다 — exec 는 allowlist 통과 시 무승인,
    // shell 은 항상 승인. 같은 해시면 grant·감사가 둘을 구분하지 못한다(스펙 §7).
    const a = assemble({ kind: 'exec', argv: ['df', '-h'] }, 'posix-sh')
    const b = assemble({ kind: 'shell', script: "'df' '-h'" }, 'posix-sh')
    expect(a.wire.text).toBe(b.wire.text)
    expect(a.hash).not.toBe(b.hash)
  })

  it('sourceKind 가 Intent 종류를 보존한다', () => {
    expect(assemble({ kind: 'exec', argv: ['ls'] }, 'posix-sh').sourceKind).toBe('exec')
    expect(assemble({ kind: 'shell', script: 'ls' }, 'posix-sh').sourceKind).toBe('shell')
  })

  it('해시는 sourceKind + NUL + wire.text 의 sha256 이다', () => {
    const op = assemble({ kind: 'exec', argv: ['df', '-h'] }, 'posix-sh')
    if (op.kind !== 'exec') throw new Error('unreachable')
    const expected = createHash('sha256').update(`exec\0${op.wire.text}`, 'utf8').digest('hex')
    expect(op.hash).toBe(`sha256:${expected}`)
  })

  it('빈 env 객체를 거부한다 — 지정 여부가 wire 에서 사라지면 안 된다', () => {
    expect(() => exec(['ls'], { env: {} })).toThrow(SentinelError)
  })

  it('빈 cwd 를 거부한다 — cd -- "" 는 POSIX sh 에서 반드시 실패한다', () => {
    expect(() => exec(['ls'], { cwd: '' })).toThrow(SentinelError)
    expect(() => assemble({ kind: 'shell', script: 'ls', cwd: '' }, 'posix-sh')).toThrow(SentinelError)
  })
})

describe('assemble — UTF-8 정의역 (스펙 §4-1 두 번째 조건)', () => {
  // exec 경로는 posixQuote 가 막는다. 그런데 shell 분기는 script 를 인용하지 않고
  // 원문 그대로 싣기 때문에 NUL 만 검사하면 고립 서로게이트가 통과한다 —
  // 같은 값이 와이어에서 U+FFFD 로 바뀌어 '검사한 값 != 실행된 값' 이 된다(불변조건 8).
  it('script 의 고립 서로게이트를 거부한다', () => {
    expect(() => assemble({ kind: 'shell', script: 'echo \uD800' }, 'posix-sh')).toThrow(SentinelError)
  })

  it('shell 의 cwd 고립 서로게이트를 거부한다', () => {
    expect(() =>
      assemble({ kind: 'shell', script: 'ls', cwd: '/tmp/\uD800' }, 'posix-sh'),
    ).toThrow(SentinelError)
  })

  it('exec 의 argv·cwd·env 값 고립 서로게이트를 거부한다', () => {
    expect(() => exec(['ls', '\uD800'])).toThrow(SentinelError)
    expect(() => exec(['ls'], { cwd: '/tmp/\uD800' })).toThrow(SentinelError)
    expect(() => exec(['ls'], { env: { A: '\uD800' } })).toThrow(SentinelError)
  })

  it('조립된 wire.text 는 UTF-8 왕복이 바이트 동일하다', () => {
    const op = exec(['echo', '한글', '😀'], { cwd: '/tmp/café', env: { MSG: "it's 😀" } })
    if (op.kind !== 'exec') throw new Error('unreachable')
    expect(Buffer.from(op.wire.text, 'utf8').toString('utf8')).toBe(op.wire.text)
  })
})

describe('assemble — 접두 조립을 셸 관점에서 검증 (C2 재현 방지)', () => {
  // `toBe(리터럴)` 단언들은 조립기가 만든 문자열이 계획 문서와 같은지만 본다.
  // 여기서는 **셸이 그 문자열을 어떻게 토큰으로 가르는지**를 독립 오라클로 확인한다.
  // 레퍼런스가 무너진 C2(cwd/env 접두 조립 버그)가 정확히 이 층이다.
  it('cwd 접두가 cd -- <경로> && 세 토큰으로 갈린다', () => {
    const op = exec(['ls', '-la'], { cwd: '/tmp/a b' })
    if (op.kind !== 'exec') throw new Error('unreachable')
    expect(shellSplit(op.wire.text)).toEqual(['CDPATH=', 'cd', '--', '/tmp/a b', '&&', 'ls', '-la'])
  })

  it('env 대입 접두가 KEY=VALUE 한 토큰으로 갈린다', () => {
    const op = exec(['x'], { env: { MSG: "it's a b" } })
    if (op.kind !== 'exec') throw new Error('unreachable')
    expect(shellSplit(op.wire.text)).toEqual(["MSG=it's a b", 'x'])
  })

  it('cwd + env 가 함께여도 인자 경계가 보존된다', () => {
    const op = exec(['printf', '%s', 'a b'], { cwd: '/var/www', env: { A: '1', B: 'x y' } })
    if (op.kind !== 'exec') throw new Error('unreachable')
    expect(shellSplit(op.wire.text)).toEqual([
      'CDPATH=', 'cd', '--', '/var/www', '&&', 'A=1', 'B=x y', 'printf', '%s', 'a b',
    ])
  })

  // 빈 문자열은 제외한다 — cwd 로는 거부되는 값이며, 그 거부는 sourceKind describe 가 단언한다.
  it.each(CORPUS.filter((s) => s !== '').map((s) => [JSON.stringify(s), s] as const))(
    'cwd 가 %s 여도 셸이 정확히 그 경로 하나로 되돌린다',
    (_label, s) => {
      const op = exec(['ls'], { cwd: s })
      if (op.kind !== 'exec') throw new Error('unreachable')
      expect(shellSplit(op.wire.text)).toEqual(['CDPATH=', 'cd', '--', s, '&&', 'ls'])
    },
  )
})
