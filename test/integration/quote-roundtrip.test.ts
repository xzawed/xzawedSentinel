import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { SentinelError } from '../../packages/core/src/errors.js'
import { assemble } from '../../packages/core/src/wire/assemble.js'
import { posixQuote } from '../../packages/core/src/wire/quote.js'
import { SHELL_BIN, dockerAvailable, startSshd, type Shell, type Sshd } from '../docker/harness.js'
import { clientFor, splitNul } from './client.js'

/**
 * **T1 · T1b — 인용기 왕복. 판정자는 실제 셸이다.**
 *
 * 유닛 테스트 1042개는 인용기를 **우리가 만든 셸 모델**로 검증한다. 그 모델과 인용기가
 * 같이 틀리면 아무도 모른다 — 이 저장소가 오라클 공모를 다섯 번 겪었고, `shellSplit` 은
 * 확장(expansion)을 아예 모델링하지 않는다고 스스로 적어 뒀다. **여기가 그 구멍을 닫는
 * 유일한 자리다.**
 *
 * 라운드41이 계획의 오라클을 두 군데 고쳤다:
 *
 *   1. `printf '%s\0'` 은 **종결자**를 찍는다 — 꼬리 빈 조각이 항상 하나 생기고,
 *      `filter(Boolean)` 로 치우면 **빈 인자를 떨구는 인용기가 통과한다**(실측).
 *   2. 계획 코퍼스 19개 중 **17개가 판별력 0** 이었다. 겹따옴표 인용기를 만들어 세 셸에
 *      돌려 보니 잡아내는 것은 `$(id)`·`` `id` `` 둘뿐이었고, 계획에 없던
 *      `$HOME`·`${IFS}`·`$((1+1))` 이 나머지를 잡았다.
 *
 * 그래서 이 파일은 **코퍼스가 실제로 판별력이 있다는 것을 스스로 증명한다** — 틀린
 * 인용기를 같은 셸에 돌려 **죽는 것을 확인**한다. 초록은 증거가 아니다.
 */

const SHELLS: readonly Shell[] = ['dash', 'bash', 'ash']

/**
 * 코퍼스. **판별력으로 골랐다.**
 *
 * `posixQuote` 의 변환은 하나뿐이다 — 전부 홑따옴표로 감싸고 `'` 를 `'\''` 로. 그러면
 * 진짜 경쟁 가설은 "겹따옴표를 쓴다" 와 "메타문자만 골라 감싼다" 다. 앞의 것을 잡는
 * 항목(치환·확장)을 반드시 넣고, 뒤의 것을 잡는 항목(글롭·리다이렉트·주석)도 넣는다.
 */
const CORPUS: readonly string[] = [
  // 겹따옴표 인용기를 죽인다 — 이 다섯이 실측으로 확인된 판별 항목이다
  '$(id)',
  '`id`',
  '$HOME',
  '${IFS}',
  '$((1+1))',
  // 홑따옴표 자체 — `'\''` 치환의 정의역
  "a'b'c",
  "'",
  "''",
  "it's",
  // "메타문자만 감싼다" 판본을 죽인다
  '*',
  '?',
  '{a,b}',
  '~',
  '~tester',
  '#',
  '>',
  '2>&1',
  'a; reboot',
  'a | b',
  'a && b',
  'a || b',
  '&',
  '(',
  ')',
  // 공백·제어·유니코드
  'a\nb',
  'a\tb',
  'a\rb',
  '  spaced  ',
  '한글',
  'é',
  'é',
  '\\',
  '"quoted"',
  '!',
  '[',
  ']',
  // 길이·빈 문자열·옵션처럼 보이는 것
  'x'.repeat(3000),
  '--',
  '-rf',
  '',
]

/**
 * **겹따옴표 인용기가 반드시 죽는 항목.** 실측으로 정했다 — 36항목 코퍼스를 세 셸에
 * 돌려 이 다섯만 판별력이 있었다. 나머지는 겹따옴표로 감싸도 `printf %s` 왕복이
 * 그대로 성립한다.
 */
const MUST_DIE: readonly string[] = ['$(id)', '`id`', '$HOME', '${IFS}', '$((1+1))']

/** 겹따옴표를 쓰는 **틀린** 인용기. 코퍼스가 공허하지 않다는 것을 이것이 증명한다. */
const wrongQuote = (s: string): string => `"${s.replaceAll('\\', '\\\\').replaceAll('"', '\\"')}"`

const describeIf = dockerAvailable() ? describe : describe.skip

describeIf.each(SHELLS)('T1 인용기 왕복 — %s', (shell) => {
  let box: Sshd
  beforeAll(() => {
    box = startSshd({ shell })
  }, 180_000)
  afterAll(() => {
    box.stop()
  })

  it('로그인 셸이 실제로 그 셸이다', async () => {
    /**
     * 초판은 `toContain(shell === 'ash' ? 'ash' : shell)` 이었다. **공허했다** —
     * 실측: `'dash'.includes('ash')` 도 `'bash'.includes('ash')` 도 참이다.
     * ash 를 시험한다면서 dash 나 bash 를 받아도 통과했다(라운드42 R42-07).
     * **경로를 정확히** 비교하고, 파서 방언 축을 하나 더 본다.
     */
    const c = clientFor(box)
    const zero = (await c.exec({ kind: 'shell', script: 'echo "$0"' })).stdout.toString('utf8').trim()
    // sshd 는 argv0 을 **basename** 으로 준다(실측: `/usr/bin/dash` 가 아니라 `dash`).
    // 정확 비교이므로 판별력은 그대로다 — `'dash' === 'ash'` 는 거짓이다.
    expect(zero).toBe(SHELL_BIN[shell].split('/').pop())
    // `$BASH_VERSION` 은 bash 에서만 채워진다 — 경로가 아니라 **파서**가 그 셸인지 본다.
    const bv = (await c.exec({ kind: 'shell', script: 'echo "${BASH_VERSION-}"' })).stdout
      .toString('utf8')
      .trim()
    expect(bv === '', `${shell}: BASH_VERSION=${bv}`).toBe(shell !== 'bash')
  })

  it('코퍼스 전체가 바이트 그대로 왕복한다', async () => {
    const r = await clientFor(box).exec({
      kind: 'exec',
      argv: ['printf', '%s\\0', ...CORPUS],
    })
    expect(r.exitCode).toBe(0)
    expect(r.truncated).toBe(false)
    const got = splitNul(r.stdout)
    expect(got).toHaveLength(CORPUS.length)
    for (const [i, want] of CORPUS.entries()) {
      // 바이트로 비교한다 — 문자열 `===` 는 UTF-16 동일성이지 바이트 동일성이 아니다.
      expect(Buffer.compare(got[i] as Buffer, Buffer.from(want, 'utf8')), `#${String(i)} ${JSON.stringify(want)}`).toBe(0)
    }
  })

  it('빈 인자가 살아서 돌아온다', async () => {
    // 꼬리 빈 조각과 구별되어야 한다. `filter(Boolean)` 을 쓰면 여기가 조용히 통과한다.
    const r = await clientFor(box).exec({ kind: 'exec', argv: ['printf', '%s\\0', 'a', '', 'b'] })
    const got = splitNul(r.stdout).map((b) => b.toString('utf8'))
    expect(got).toEqual(['a', '', 'b'])
  })

  it('틀린 인용기가 죽는 항목이 **정확히** 이 집합이다', async () => {
    // 이것이 이 파일에서 가장 중요한 테스트다. 코퍼스가 커 보인다고 판별력이 있는 게
    // 아니다 — 계획의 19개 중 17개는 이 mutant 를 통과했다(실측).
    const c = clientFor(box)
    const survivors: string[] = []
    for (const s of CORPUS) {
      const r = await c.exec({ kind: 'shell', script: `printf '%s\\0' ${wrongQuote(s)}` })
      const got = splitNul(r.stdout)
      if (got.length === 1 && Buffer.compare(got[0] as Buffer, Buffer.from(s, 'utf8')) === 0) {
        survivors.push(s)
      }
    }
    /**
     * 초판은 `expect(survivors.length).toBeLessThan(CORPUS.length)` 였다.
     * **천장이지 판별기가 아니었다**(라운드42 R42-01) — 47개 중 하나만 죽어도 통과하고,
     * `wrongQuote` 를 "모든 입력에서 실패" 로 바꾸면 `survivors` 가 비어 아래
     * `not.toContain` 들까지 **전부 공허하게** 통과한다.
     *
     * 그리고 `not.toContain` 은 "시험해서 죽었다" 를 뜻하지 않는다(R42-02) —
     * 코퍼스에 없는 문자열은 애초에 `survivors` 에 들어갈 수 없어 공허하게 통과한다.
     *
     * 그래서 **정확한 집합**으로 못 박고, 죽어야 할 것이 코퍼스에 실재하는지 먼저 본다.
     */
    for (const s of MUST_DIE) expect(CORPUS, `${s} 가 코퍼스에 없다`).toContain(s)
    expect([...survivors].sort()).toEqual(CORPUS.filter((s) => !MUST_DIE.includes(s)).sort())
  })

  it('올바른 인용기는 코퍼스 **전체**를 통과한다 — 오탐 가드', async () => {
    // 위 테스트가 "무엇이든 잡는다" 로 넓어지는 것을 막는다. 다섯 개만 보던 초판은
    // 나머지 42개에 대해 아무 말도 하지 않았다(R42-03).
    const c = clientFor(box)
    for (const s of CORPUS) {
      const r = await c.exec({ kind: 'shell', script: `printf '%s\\0' ${posixQuote(s)}` })
      const got = splitNul(r.stdout)
      expect(got, JSON.stringify(s)).toHaveLength(1)
      expect(Buffer.compare(got[0] as Buffer, Buffer.from(s, 'utf8')), JSON.stringify(s)).toBe(0)
    }
  })
})

/**
 * **문서가 말하는 나머지 셸 (B-192).** 위의 스크립트 시험은 sh 문법이라 여기서 못 돈다 — `exec` 의 인자만 본다.
 */
const HOSTILE: readonly string[] = [
  ...CORPUS,
  '\\\\',
  "\\'",
  "'\\",
  'a\\',
  '\\\n',
  "/var/log/x\\';touch /tmp/pwned #",
  '/var/log/x\\(touch /tmp/pwned)',
  '!!',
  '!#',
  '%self',
]

const roundTrip = async (box: Sshd, args: readonly string[]): Promise<string[]> => {
  const r = await clientFor(box).exec({ kind: 'exec', argv: ['/usr/bin/printf', '%s\\0', ...args] })
  return splitNul(r.stdout).map((b) => b.toString('utf8'))
}

describeIf.each(['zsh', 'fish'] as const)('B-192 인자 왕복 — %s', (shell) => {
  let box: Sshd
  beforeAll(() => {
    box = startSshd({ shell })
  }, 180_000)
  afterAll(() => {
    box.stop()
  })

  it('인자가 그대로 전달된다', async () => {
    expect(await roundTrip(box, HOSTILE)).toEqual(HOSTILE)
  })

  it.runIf(shell === 'fish')('정말 fish 다 — 역슬래시를 따옴표 안에 두면 깨진다', async () => {
    const r = await clientFor(box).exec({ kind: 'shell', script: `/usr/bin/printf %s 'a\\\\b'` })
    expect(r.stdout.toString('utf8')).toBe('a\\b')
  })
})

describeIf('B-192 tcsh 는 지원하지 않는다', () => {
  let box: Sshd
  beforeAll(() => {
    box = startSshd({ shell: 'tcsh' })
  }, 180_000)
  afterAll(() => {
    box.stop()
  })

  it('줄바꿈에서 명령이 끊긴다 — 그래서 줄바꿈이 든 인자는 자동 허용하지 않는다', async () => {
    const r = await clientFor(box).exec({ kind: 'exec', argv: ['echo', 'x\necho SECOND\n'] })
    expect(r.stdout.toString('utf8')).toMatch(/^SECOND$/m)
  })
})

describeIf.each(SHELLS)('T1b 접두가 붙은 와이어 — %s', (shell) => {
  let box: Sshd
  beforeAll(() => {
    box = startSshd({ shell })
  }, 180_000)
  afterAll(() => {
    box.stop()
  })

  it('cwd 접두가 붙어도 인자가 그대로 왕복한다', async () => {
    const r = await clientFor(box).exec({
      kind: 'exec',
      argv: ['printf', '%s\\0', '$(id)', "a'b", ''],
      cwd: '/tmp',
    })
    expect(splitNul(r.stdout).map((b) => b.toString('utf8'))).toEqual(['$(id)', "a'b", ''])
  })

  it('env 접두가 붙어도 인자가 그대로 왕복하고 값이 전달된다', async () => {
    const r = await clientFor(box).exec({
      kind: 'exec',
      argv: ['sh', '-c', 'printf "%s\\0" "$A" "$B"'],
      env: { A: "x'y", B: '$(id)' },
    })
    // env 값은 **셸이 대입**한 것이지 우리가 인자로 넣은 것이 아니다.
    expect(splitNul(r.stdout).map((b) => b.toString('utf8'))).toEqual(["x'y", '$(id)'])
  })

  it.each([
    // **이 둘이 `&&` mutant 를 실제로 가른다** — 최상위 `;` 뒤의 문장은 `&&` 판본에서
    // 그대로 실행된다(실측: dash·ash 에서 `LEAK`/`Y` 가 나온다).
    ['false; echo LEAK'],
    ['echo X; echo Y'],
    // 아래 셋은 가르지 못한다. 그래도 남긴다 — cwd 실패 시 **아무것도 안 나온다**는
    // 계약 자체의 오탐 가드이고, 지우면 그 계약이 통째로 미검증이 된다.
    ['echo SAFE || echo LEAK'],
    [') ; echo LEAK'],
    ['echo LEAK &'],
  ])('cwd 진입 실패면 본문이 %s 여도 실행되지 않는다', async (script) => {
    /**
     * 레퍼런스 C2 회귀 가드. `cd -- … || exit $?` 뒤의 **개행**이 문장을 끊는다.
     *
     * 초판 주석은 "누군가 `&&` 로 되돌리면 여기서 죽는다" 고 적었는데 **거짓이었다**
     * (라운드42 R42-06). 실측: `cd 실패 && echo LEAK` 도 stdout 이 비고 종료가 비영이라
     * 원래 다섯 케이스로는 갈리지 않았다. 최상위 `;` 를 가진 스크립트를 넣어 고쳤다 —
     * `cd 실패 && false; echo LEAK` 는 **`echo LEAK` 를 실행한다.**
     */
    const r = await clientFor(box).exec({ kind: 'shell', script, cwd: '/no/such/dir' })
    expect(r.stdout.toString('utf8')).toBe('')
    expect(r.exitCode).not.toBe(0)
  })

  it('cwd 접두의 바이트 자체를 못 박는다', () => {
    // 행동만 보면 `&&` 판본과 갈리지 않는 케이스가 있다(위 주석). 바이트를 직접 본다 —
    // 이것이 `||` 계약의 유일한 무조건적 증거다.
    const wire = assemble({ kind: 'shell', script: 'echo hi', cwd: '/tmp' }, 'posix-sh').wire.text
    expect(wire).toContain("|| exit $?\n")
    expect(wire).not.toContain('&&')
  })

  it('cwd 진입이 성공하면 본문이 정상 실행된다 — 오탐 가드', async () => {
    const r = await clientFor(box).exec({ kind: 'shell', script: 'pwd', cwd: '/tmp' })
    expect(r.stdout.toString('utf8').trim()).toBe('/tmp')
  })
})

describe('NUL 은 셸에 도달하지 않는다', () => {
  it('벡터에 NUL 이 하나라도 있으면 assemble 이 전체를 거부한다', () => {
    // 계획 코퍼스는 NUL 을 `printf` 인자 목록에 넣었다. 그러면 **벡터 전체**가 거부되어
    // T1 이 통째로 안 돈다(실측: 0개 셸이 돈다). 그래서 여기로 분리한다.
    expect(() =>
      assemble({ kind: 'exec', argv: ['printf', '%s\\0', 'ok', `a${String.fromCharCode(0)}b`] }, 'posix-sh'),
    ).toThrow(SentinelError)
    try {
      assemble({ kind: 'exec', argv: ['printf', `a${String.fromCharCode(0)}b`] }, 'posix-sh')
    } catch (e) {
      expect((e as SentinelError).code).toBe('UNQUOTABLE_ARG')
    }
  })
})
