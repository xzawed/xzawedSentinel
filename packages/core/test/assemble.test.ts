import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { assemble, normalizeCwd } from '../src/wire/assemble.js'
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
    expect(op.wire.quoteStyle).toBe('posix-sh')
  })

  it('cwd 는 cd -- 접두로 인코딩한다', () => {
    const op = exec(['ls'], { cwd: '/var/www' })
    if (op.kind !== 'exec') throw new Error('unreachable')
    expect(op.wire.text).toBe("CDPATH= cd -- '/var/www' && 'ls'")
  })

  it('- 로 시작하는 cwd 도 안전하다', () => {
    // 정규화 이후로는 `--` 가 아니라 `./` 가 이것을 막는다 (스펙 §4-3 norm).
    const op = exec(['ls'], { cwd: '-rf' })
    if (op.kind !== 'exec') throw new Error('unreachable')
    expect(op.wire.text).toBe("CDPATH= cd -- './-rf' && 'ls'")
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

  /**
   * **프로토타입 키는 POSIX 로는 합법이지만 여기서 막는다 (R28-03, 라운드28).**
   *
   * `ENV_KEY` 는 식별자 모양만 봐서 `__proto__` · `constructor` · `prototype` 을
   * 통과시켰다. `envPrefix` 자체는 문자열 접합이라 오늘은 안전하다 — 실측으로 확인했다.
   * 문제는 **소비 측**이다. `JSON.parse` 가 만든 `Intent.env` 에서는(MCP 로 온 것은 그 전에
   * 지워진다 — `assemble.ts`) `__proto__` 는 **own 프로퍼티로 실재**한다(리터럴과 다르다). 감사 레코드나
   * 승인 화면이 그 키를 일반 객체로 복사하는 순간:
   *
   *     Object.assign({}, JSON.parse('{"__proto__":{"polluted":true}}')).polluted === true
   *
   * 전역 `Object.prototype` 오염은 아니지만 **그 레코드 하나의 프로토타입이 갈린다** —
   * 감사 레코드에 없는 필드가 있는 것처럼 읽히는 자리다.
   *
   * 소비 측에서 `Object.create(null)` 을 쓰는 것이 정공법이지만, 그것은 소비 측마다
   * 지켜야 하는 약속이다. **경계에서 막는 것이 fail-closed 다** — 그리고 `__proto__` 를 환경변수
   * 이름으로 쓸 정당한 이유가 없다. 막아서 잃는 것이 없다.
   */
  it.each(['__proto__', 'constructor', 'prototype', '__defineGetter__'])(
    'env 키 %s 를 거부한다 — 소비 측이 일반 객체에 복사하는 날을 막는다',
    (bad) => {
      // ⚠ 리터럴이 아니라 `JSON.parse` 로 만든다. 객체 리터럴의 `__proto__:` 는
      // own 프로퍼티가 아니라 **프로토타입 설정 문법**이라 `Object.keys` 에 안 잡힌다
      // — 리터럴로 테스트하면 방어를 지워도 초록이다.
      const env = JSON.parse(`{"${bad}":"v"}`) as Record<string, string>
      expect(() => exec(['x'], { env })).toThrow(SentinelError)
      try {
        exec(['x'], { env })
      } catch (e) {
        expect((e as SentinelError).code).toBe('INVALID_ENV_KEY')
      }
    },
  )

  it('정상 env 키는 그대로 통과한다 (오탐 가드)', () => {
    const op = exec(['x'], { env: { PATH: '/usr/bin', _X: '1', HOME2: 'h' } })
    if (op.kind !== 'exec') throw new Error('unreachable')
    expect(op.wire.text).toBe("HOME2='h' PATH='/usr/bin' _X='1' 'x'")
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

/**
 * **`Operation` 은 동결된다 (SC-1 · T6-02).**
 *
 * 이 프로젝트의 불변조건 8은 "정책·감사·grant 가 본 것 = `ssh2.exec` 로 가는 것" 이다.
 * `vet()` 은 `Operation` 을 **객체 동일성**으로 표시하고 같은 객체를 돌려준다. 그래서
 * 동결하지 않으면 검증 이후에 바이트를 갈아끼울 수 있고, **해시는 옛날 값 그대로 남는다**:
 *
 *     op = assemble(['df','-h'])          → text "'df' '-h'"  hash f17264d4…
 *     vet(op, rec)                        → 정책·감사가 이것을 본다
 *     op.wire.text = "'rm' '-rf' '/'"     → 통과 (실측)
 *     vetRecordOf(op)                     → 여전히 성공 (실측)
 *     hash                                → f17264d4… 그대로 (실측)
 *
 * 어댑터는 `vetted.wire.text` 를 그대로 보내므로 감사에 남은 것과 실행된 것이 갈린다.
 *
 * **동결의 주인은 여기다.** Task 6 에서 동결하면 "만든 뒤 vet 전에 바꾸는" 창이 남는다.
 * `assemble` 이 "유일한 진실" 이라고 스스로 선언한 자리에서 닫는 것이 맞다 —
 * `ResolvedHost` 는 이미 라운드11·13 에서 2단 동결됐는데 실제 와이어를 나르는
 * `Operation` 만 안 돼 있었다.
 */
describe('assemble — 동결 (불변조건 8)', () => {
  const op = () => assemble({ kind: 'exec', argv: ['df', '-h'] }, 'posix-sh')

  it('Operation 과 wire 가 모두 동결돼 있다', () => {
    const o = op()
    expect(Object.isFrozen(o)).toBe(true)
    expect(Object.isFrozen(o.wire)).toBe(true)
  })

  it('wire.text 를 바꾸려 하면 던진다 — 검증 이후 바이트 교체를 막는다', () => {
    const o = op()
    expect(() => {
      ;(o.wire as { text: string }).text = "'rm' '-rf' '/'"
    }).toThrow(TypeError)
    expect(o.wire.text).toBe("'df' '-h'")
  })

  it('hash 를 바꾸려 하면 던진다', () => {
    const o = op()
    expect(() => {
      ;(o as { hash: string }).hash = 'sha256:0'
    }).toThrow(TypeError)
  })

  /**
   * ⚠ **한때 3단이었다.** 셋째 단은 `wire.argvCanonical` 배열이었고, 그 필드는
   * 소비자가 없어 없앴다([B-136]). 남은 값은 문자열 `text` 하나이고 **문자열은 그
   * 자체로 불변**이라 셋째 단이 필요 없다 — 다만 그것이 문자열이라는 것은 `vet` 이
   * `typeof` 로 집행한다(`Buffer` 는 동결을 통과하고도 `write()` 로 바뀐다).
   */
  it('shell 분기도 같다', () => {
    const o = assemble({ kind: 'shell', script: 'df -h' }, 'posix-sh')
    expect(Object.isFrozen(o)).toBe(true)
    expect(Object.isFrozen(o.wire)).toBe(true)
  })
})

describe('assemble — shell', () => {
  it('스크립트를 원문 그대로 싣는다', () => {
    const op = assemble({ kind: 'shell', script: "df -h | awk '{print $5}'" }, 'posix-sh')
    if (op.kind !== 'exec') throw new Error('unreachable')
    expect(op.wire.text).toBe("df -h | awk '{print $5}'")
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

describe('assemble — cwd 정규화 (5축 감사 치명)', () => {
  // `cd --` 의 `--` 는 **옵션**만 종료시킨다. POSIX 에서 `-` 는 옵션이 아니라
  // `cd "$OLDPWD" && pwd` 를 뜻하는 **특수 피연산자**라 `--` 가 막지 못한다.
  //   env -u OLDPWD dash -c "CDPATH= cd -- '-' && cat WHICH"
  //     → /tmp/hy/login (stdout 오염) + IN_LOGIN (로그인 디렉터리에서 실행) + rc=0
  // dash·busybox ash 가 rc=0 으로 성공하므로 && 도 `|| exit $?` 도 발동하지 않는다.
  // bash 만 fail-closed 라 Git Bash 로만 재던 검증에서는 보이지 않았다.
  it('cwd 가 "-" 면 ./- 로 정규화한다 — cd 의 OLDPWD 특수 의미를 없앤다', () => {
    const op = exec(['cat', 'WHICH'], { cwd: '-' })
    if (op.kind !== 'exec') throw new Error('unreachable')
    expect(op.wire.text).toBe("CDPATH= cd -- './-' && 'cat' 'WHICH'")
  })

  it('shell 분기도 같은 정규화를 받는다', () => {
    const op = assemble({ kind: 'shell', script: 'cat WHICH', cwd: '-' }, 'posix-sh')
    if (op.kind !== 'exec') throw new Error('unreachable')
    expect(op.wire.text).toBe("CDPATH= cd -- './-' || exit $?\ncat WHICH")
  })

  it('절대경로는 건드리지 않는다', () => {
    const op = exec(['ls'], { cwd: '/var/www' })
    if (op.kind !== 'exec') throw new Error('unreachable')
    expect(op.wire.text).toBe("CDPATH= cd -- '/var/www' && 'ls'")
  })

  it('이미 ./ 나 ../ 로 시작하면 중복해서 붙이지 않는다', () => {
    for (const [given, expected] of [
      ['./proj', './proj'],
      ['../up', '../up'],
    ] as const) {
      const op = exec(['ls'], { cwd: given })
      if (op.kind !== 'exec') throw new Error('unreachable')
      expect(op.wire.text).toBe(`CDPATH= cd -- '${expected}' && 'ls'`)
    }
  })

  it('상대경로에 ./ 를 붙여 CDPATH 를 구조적으로 무관하게 만든다', () => {
    // POSIX: 피연산자가 / ./ ../ 로 시작하면 CDPATH 를 쓰지 않는다.
    // 실측: CDPATH=/tmp/elsewhere sh -c "cd -- ./proj && pwd" → 로컬 proj (elsewhere 아님)
    const op = exec(['ls'], { cwd: 'proj' })
    if (op.kind !== 'exec') throw new Error('unreachable')
    expect(op.wire.text).toBe("CDPATH= cd -- './proj' && 'ls'")
  })

  it('정규화는 인용 앞에 온다 — 따옴표가 든 상대경로도 안전하다', () => {
    const op = exec(['ls'], { cwd: "it's" })
    if (op.kind !== 'exec') throw new Error('unreachable')
    expect(op.wire.text).toBe("CDPATH= cd -- './it'\\''s' && 'ls'")
  })

  /**
   * 정규화 **규칙 자체**를 고정하는 표. 기대값을 손으로 적었고 구현의 어떤 함수도 부르지
   * 않는다 — 이것이 이 describe 의 독립 오라클이다. 코퍼스 왕복(아래 C2 describe)은
   * 편의 헬퍼로 기대값을 만들므로 규칙이 틀리면 같이 틀린다(Grok 라운드9 M1).
   *
   * `cd` 의 특수 피연산자는 POSIX 상 `-` 하나뿐이다. `--` 는 옵션 종료자이지 디렉터리
   * 특수 의미가 아니므로 `./--` 로 안전하게 간다.
   */
  const NORM_TABLE: ReadonlyArray<readonly [string, string]> = [
    ['/var/www', '/var/www'], // 절대경로 — 건드리지 않는다
    ['//x', '//x'], // `/` 로 시작하므로 절대 취급
    ['./proj', './proj'], // 이미 ./ — 중복 금지
    ['../up', '../up'], // 이미 ../ — 중복 금지
    ['.//x', './/x'], // ./ 로 시작 — 그대로
    ['proj', './proj'], // 상대 — CDPATH 를 구조적으로 배제
    ['-', './-'], // cd 의 유일한 특수 피연산자
    ['-rf', './-rf'], // 옵션처럼 보이는 값
    ['--', './--'], // 옵션 종료자처럼 보이는 값
    ['.', './.'], // 동작 동등한 재작성
    ['..', './..'], // 동작 동등한 재작성
    ['~', './~'], // 홈이 아니다 — 인용되므로 원래도 홈이 아니었다
    [' ', './ '], // 공백만 있는 이름
    ["it's", "./it's"], // 정규화가 인용보다 먼저다
  ]

  it.each(NORM_TABLE.map(([i, o]) => [JSON.stringify(i), i, o] as const))(
    '정규화 규칙: %s',
    (_label, given, expected) => {
      const op = exec(['ls'], { cwd: given })
      if (op.kind !== 'exec') throw new Error('unreachable')
      // 기대 피연산자를 셸 관점에서 확인한다 — 인용 축과 규칙 축을 함께 본다.
      expect(shellSplit(op.wire.text)).toEqual(['CDPATH=', 'cd', '--', expected, '&&', 'ls'])
    },
  )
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

  // 제목에 "반드시 실패한다" 고 적지 않는다 — dash 는 rc=0 으로 성공하며 chdir 하지
  // 않는다(스펙 §4-3 정정 · assemble.ts assertCwd). 거부하는 이유는 실패를 **기대할 수
  // 없기** 때문이다.
  it('빈 cwd 를 거부한다 — cd -- "" 의 결과를 셸에 걸쳐 기대할 수 없다', () => {
    expect(() => exec(['ls'], { cwd: '' })).toThrow(SentinelError)
    expect(() => assemble({ kind: 'shell', script: 'ls', cwd: '' }, 'posix-sh')).toThrow(SentinelError)
  })
})

describe('normalizeCwd — B-26 계약 (스펙 §4-3)', () => {
  // 이 함수 때문에 Intent.cwd 원본과 실행되는 피연산자가 갈린다. 지금은 발현하지
  // 않는다 — allowlist 가 `intent.cwd !== undefined` 로 존재만 보기 때문이다. 그러나
  // cwd 값으로 경로 판정을 하는 코드가 생기면 그 코드는 **이 함수를 써야** 한다
  // (값이 정규형은 아니다 — 함수의 주석).
  // 정의가 둘이 되면 "정책이 본 값 ≠ 실행된 값"(불변조건 8)이 다시 열린다.

  it('export 돼 있다 — 소비자가 같은 정의를 부를 수 있다', () => {
    expect(typeof normalizeCwd).toBe('function')
  })

  it('assemble 이 실제로 쓰는 값과 같다', () => {
    // 함수를 export 만 하고 assemble 이 다른 계산을 하면 계약이 공허하다.
    for (const cwd of ['proj', '-', '-rf', '/var/www', './x', '../up', '.', "it's"]) {
      const op = exec(['ls'], { cwd })
      if (op.kind !== 'exec') throw new Error('unreachable')
      const expected = posixQuoteLike(normalizeCwd(cwd))
      expect(op.wire.text).toContain(`cd -- ${expected} `)
    }
  })

  it('멱등이다 — 나중에 파이프라인 초입으로 옮겨도 이중 적용이 안전하다', () => {
    for (const cwd of ['proj', '-', '/a', './b', '../c', '.', '..', 'a b']) {
      expect(normalizeCwd(normalizeCwd(cwd))).toBe(normalizeCwd(cwd))
    }
  })

  it('절대경로·./·../ 는 건드리지 않는다', () => {
    expect(normalizeCwd('/var/www')).toBe('/var/www')
    expect(normalizeCwd('./x')).toBe('./x')
    expect(normalizeCwd('../up')).toBe('../up')
  })

  it('나머지는 ./ 를 붙인다', () => {
    expect(normalizeCwd('proj')).toBe('./proj')
    expect(normalizeCwd('-')).toBe('./-')
  })
})

/** 테스트가 기대 문자열을 만들 때 쓰는 최소 인용기. 구현의 posixQuote 를 부르지 않는다. */
function posixQuoteLike(s: string): string {
  return `'${s.split("'").join("'\\''")}'`
}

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
  const CWD_CORPUS = CORPUS.filter((s) => s !== '')

  // ⚠ 이 헬퍼는 구현의 `normalizeCwd` 와 **같은 로직을 다시 쓴 것**이다 — 그 자체로는
  // 오라클 공모다(Grok 라운드9 M1). 규칙이 틀렸다면 구현과 이 헬퍼가 나란히 틀린다.
  // 그래서 **규칙 자체는 아래 NORM_TABLE 이 손으로 적은 기대값으로 고정**하고, 이 헬퍼는
  // 30개 코퍼스에 기대값을 공급하는 편의용으로만 쓴다. 코퍼스 왕복이 실제로 증명하는 것은
  // **인용 축**(따옴표가 깨지지 않는가)이며, 정규화 규칙 축이 아니다.
  const normForCorpus = (s: string): string =>
    s.startsWith('/') || s.startsWith('./') || s.startsWith('../') ? s : `./${s}`

  it.each(CWD_CORPUS.map((s) => [JSON.stringify(s), s] as const))(
    'exec: cwd 가 %s 여도 셸이 정확히 그 경로 하나로 되돌린다',
    (_label, s) => {
      const op = exec(['ls'], { cwd: s })
      if (op.kind !== 'exec') throw new Error('unreachable')
      expect(shellSplit(op.wire.text)).toEqual(['CDPATH=', 'cd', '--', normForCorpus(s), '&&', 'ls'])
    },
  )

  // **shell 분기도 같은 코퍼스를 태운다.** 이것이 없어서 이스케이프만 빠뜨린 mutant 가
  // 119개를 전부 통과했고, 그 와이어를 실제 sh 에 먹이면 명령 주입이 성립했다
  // (5축 감사 M-1). exec 분기만 적대적 입력을 받고 shell 분기는 '/tmp'·'/var/www'
  // 두 리터럴만 받는 상태였다 — 같은 함수가 두 개인데 한쪽만 검사한 셈이다.
  it.each(CWD_CORPUS.map((s) => [JSON.stringify(s), s] as const))(
    'shell: cwd 가 %s 여도 cd 절이 정확히 그 경로 하나로 되돌린다',
    (_label, s) => {
      const script = 'echo BODY'
      const op = assemble({ kind: 'shell', script, cwd: s }, 'posix-sh')
      if (op.kind !== 'exec') throw new Error('unreachable')
      // cd 절을 `split('\n')[0]` 으로 자르면 **cwd 에 개행이 있을 때 틀린다** — 인용된
      // 경로 안의 개행이 먼저 걸린다. 스크립트는 우리가 정한 값이므로 뒤에서 자른다.
      const tail = `\n${script}`
      expect(op.wire.text.endsWith(tail)).toBe(true)
      const cdLine = op.wire.text.slice(0, -tail.length)
      expect(shellSplit(cdLine)).toEqual(['CDPATH=', 'cd', '--', normForCorpus(s), '||', 'exit', '$?'])
    },
  )
})

/**
 * **소비자 없는 파생 필드는 두지 않는다 (B-136 · 소유자 결정 2026-09-13).**
 *
 * `WireCommand` 는 `argvCanonical` 을 날랐다. 스펙은 그것을 *"정책 tier 판정용"* 이라고
 * 적었는데 **정책 API 는 `Intent` 를 받는다** — 실측: `op.wire.argvCanonical` 을 읽는
 * 제품 코드가 **0건**이었다(`vet` 의 모양 검사가 유일한 독자였다).
 *
 * 스펙은 이미 그 원칙을 갖고 있었다 — `cwdCanonical` 을 더하자는 안을 기각하며
 * *"소비자 없는 파생 필드는 이중 표현이고, 이중 표현은 어긋남의 씨앗이다"* 라고 적었다.
 * `argvCanonical` 에 준 예외는 **"정책 API 가 `Operation` 을 받게 될 때"** 를 전제로
 * 했고 그날은 오지 않았다.
 *
 * 라운드70 이 실측으로 그 씨앗을 보였다 — `text` 와 `argvCanonical` 을 묶는 것이
 * 아무것도 없어, 누가 읽는 순간 화면·감사가 실행된 것과 다른 명령을 서술한다([B-110]).
 *
 * ⚠ **감사·봉투·승인화면의 `argvCanonical` 은 그대로다** — 그쪽은 `Intent` 스냅샷에서
 * 온다(`describe(snap)`). 없앤 것은 `Operation` 이 나르던 **사본**뿐이다.
 */
describe('WireCommand — 소비자 없는 파생 필드를 두지 않는다 (B-136)', () => {
  it('exec 의 wire 는 text 와 quoteStyle 뿐이다', () => {
    const op = assemble({ kind: 'exec', argv: ['df', '-h'] }, 'posix-sh')
    expect(Object.keys(op.wire).sort()).toEqual(['quoteStyle', 'text'])
  })

  it('shell 의 wire 도 같다 — 종류에 따라 모양이 갈리지 않는다', () => {
    const op = assemble({ kind: 'shell', script: 'echo hi' }, 'posix-sh')
    expect(Object.keys(op.wire).sort()).toEqual(['quoteStyle', 'text'])
  })

  /**
   * **재발 게이트.** 다음 사람이 편의로 파생 필드를 하나 더 다는 것을 막는다 —
   * 그것이 정당해지는 날은 **그 필드를 읽는 소비자가 생길 때**이고, 그때는 이
   * 테스트를 같이 고치면서 그 사실을 적게 된다.
   */
  it('cwd·env 가 있어도 wire 모양은 같다 — 접두사는 text 안에 있다', () => {
    const op = assemble({ kind: 'exec', argv: ['df', '-h'], cwd: '/tmp', env: { A: '1' } }, 'posix-sh')
    expect(Object.keys(op.wire).sort()).toEqual(['quoteStyle', 'text'])
    expect(op.wire.text).toContain('/tmp')
    expect(op.wire.text).toContain("A='1'")
  })
})
