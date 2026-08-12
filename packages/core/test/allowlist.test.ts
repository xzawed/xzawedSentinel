import { describe, expect, it } from 'vitest'
import {
  compilePattern,
  hasDotDotSegment,
  isAutoAllowed,
  matchAllowRule,
  matchArgRule,
  riskyArgv0Warnings,
} from '../src/policy/allowlist.js'
import { RISKY_ARGV0 } from '../src/policy/rules.js'
import { parseConfig } from '../src/config/load.js'
import { SentinelError } from '../src/errors.js'
import type { AllowRule } from '../src/config/schema.js'
import type { Intent } from '../src/types.js'

const exec = (argv: string[], extra: Record<string, unknown> = {}): Intent =>
  ({ kind: 'exec', argv, ...extra }) as Intent

describe('인자 개수 정확 소비', () => {
  const rule: AllowRule = { argv0: 'systemctl', args: [{ arg: 'status' }, { anyOne: true }] }

  it('개수가 맞고 값이 맞으면 통과', () => {
    expect(matchAllowRule(rule, ['systemctl', 'status', 'nginx'])).toBe(true)
  })

  it('인자가 부족하면 불통과', () => {
    expect(matchAllowRule(rule, ['systemctl', 'status'])).toBe(false)
  })

  it('인자가 남으면 불통과 — 숨은 인자 금지', () => {
    expect(matchAllowRule(rule, ['systemctl', 'status', 'nginx', ';reboot'])).toBe(false)
  })

  it('argv0 이 다르면 불통과', () => {
    expect(matchAllowRule(rule, ['systemctl2', 'status', 'nginx'])).toBe(false)
  })

  it('argv0 은 경로 없는 정확 일치', () => {
    expect(matchAllowRule(rule, ['/bin/systemctl', 'status', 'nginx'])).toBe(false)
  })

  it('argv0 대소문자를 폴딩하지 않는다', () => {
    expect(matchAllowRule(rule, ['SystemCtl', 'status', 'nginx'])).toBe(false)
  })

  it('인자 0개 규칙은 인자 0개만 받는다', () => {
    const r: AllowRule = { argv0: 'uptime', args: [] }
    expect(matchAllowRule(r, ['uptime'])).toBe(true)
    expect(matchAllowRule(r, ['uptime', '-p'])).toBe(false)
  })

  it('빈 argv 는 어떤 규칙에도 매칭되지 않는다', () => {
    expect(matchAllowRule({ argv0: 'uptime', args: [] }, [])).toBe(false)
  })

  /**
   * T5-12 (Grok 사전 검증) — **전역 가드가 argv0 에도 걸린다.**
   *
   * 초판은 `head !== rule.argv0` 만 보고 `..`·길이 가드를 `rest` 에만 적용했다.
   * 운영자가 쓴 argv0 이라 도달 확률은 낮지만, "전역 가드" 라는 이름이 인자 일부에만
   * 적용되면 그 이름이 거짓이다. 스키마도 `argv0` 에 `min(1)` 만 걸어 통과시킨다.
   */
  it('argv0 에 .. 세그먼트가 있으면 매칭되지 않는다', () => {
    expect(matchAllowRule({ argv0: '../evil', args: [] }, ['../evil'])).toBe(false)
  })

  it('argv0 이 길이 상한을 넘으면 매칭되지 않는다', () => {
    const long = 'x'.repeat(5000)
    expect(matchAllowRule({ argv0: long, args: [] }, [long])).toBe(false)
  })
})

describe('argPattern — 자동 앵커링', () => {
  const rule: AllowRule = { argv0: 'systemctl', args: [{ arg: 'status' }, { argPattern: '[a-z]+' }] }

  it('전체가 매칭돼야 한다', () => {
    expect(matchAllowRule(rule, ['systemctl', 'status', 'nginx'])).toBe(true)
    expect(matchAllowRule(rule, ['systemctl', 'status', 'nginx; reboot'])).toBe(false)
    expect(matchAllowRule(rule, ['systemctl', 'status', 'NGINX'])).toBe(false)
  })

  it('개행을 넣어 앵커를 우회할 수 없다', () => {
    expect(matchAllowRule(rule, ['systemctl', 'status', 'nginx\nrm'])).toBe(false)
    expect(matchAllowRule(rule, ['systemctl', 'status', 'nginx\n'])).toBe(false)
  })

  it('설정에 사용자가 앵커를 넣어도 이중 앵커로 깨지지 않는다', () => {
    const r: AllowRule = { argv0: 'x', args: [{ argPattern: '^abc$' }] }
    expect(matchAllowRule(r, ['x', 'abc'])).toBe(true)
  })

  it('교대(|)가 들어가도 전체 일치가 강제된다', () => {
    const r: AllowRule = { argv0: 'x', args: [{ argPattern: 'a|b' }] }
    expect(matchAllowRule(r, ['x', 'a'])).toBe(true)
    expect(matchAllowRule(r, ['x', 'ac'])).toBe(false)
  })

  // ────────────────────────────────────────────────────────────────────────
  // 판별 테스트 (B-32). **지우지 마라.**
  //
  // 이 블록이 없으면 두 구현이 모두 초록이다:
  //   (A) new RegExp(p,'u') + exec 결과의 index===0 && length===arg.length
  //   (C) new RegExp(p,'u') 로 검증 후 new RegExp(`^(?:${p})$`,'u')
  // 계약은 C 이고, 아래 3건이 A 를 죽이는 유일한 자리다.
  // ────────────────────────────────────────────────────────────────────────
  it('좌측 대안이 우측의 접두여도 전체 일치한다 — 길이 검사 방식은 여기서 죽는다', () => {
    const r = (p: string): AllowRule => ({ argv0: 'x', args: [{ argPattern: p }] })
    expect(matchAllowRule(r('a|ab'), ['x', 'ab'])).toBe(true)
    expect(matchAllowRule(r('nginx|nginx-full'), ['x', 'nginx-full'])).toBe(true)
    expect(matchAllowRule(r('[a-z]|[a-z]+'), ['x', 'ab'])).toBe(true)
  })

  it('그룹 탈출은 부팅에서 죽는다 — 감싸기가 아니라 bare 선컴파일이 막는다', () => {
    expect(() => compilePattern('x)|(.*)|(?:y')).toThrow()
    expect(() => compilePattern(')(')).toThrow()
    expect(() => compilePattern('a)|(b')).toThrow()
  })

  it('컴파일 결과가 실제로 앵커돼 있다 — 계약을 소스로 못 박는다', () => {
    expect(compilePattern('a|ab').source).toBe('^(?:a|ab)$')
  })

  /**
   * T5-04 (Grok 사전 검증) — **플래그도 계약이다.**
   *
   * `.source` 만 단언하면 `u` 를 지우거나 `s`(dotAll)·`m`·`g` 를 더해도 초록이다.
   * `u` 가 빠지면 정의역이 코드유닛 단위로 바뀌어 부팅 컴파일(`'u'` 고정)과 매칭이
   * **서로 다른 정의역**을 갖는다. `s` 가 붙으면 `.` 이 개행을 삼켜 위 "개행 우회" 계약이
   * 무너진다. `g` 는 `lastIndex` 를 들고 다녀 같은 정규식의 두 번째 호출이 달라진다.
   */
  it('컴파일 결과의 플래그는 u 단독이다', () => {
    expect(compilePattern('a|ab').flags).toBe('u')
  })

  it('dotAll 이 아니므로 .* 도 개행을 삼키지 않는다', () => {
    const r: AllowRule = { argv0: 'x', args: [{ argPattern: '.*' }] }
    expect(matchAllowRule(r, ['x', 'nginx\nrm'])).toBe(false)
  })

  it('부분 일치 패턴은 전체 일치를 요구한다', () => {
    const r: AllowRule = { argv0: 'x', args: [{ argPattern: 'abc' }] }
    expect(matchAllowRule(r, ['x', 'abc'])).toBe(true)
    expect(matchAllowRule(r, ['x', 'xabcx'])).toBe(false)
    expect(matchAllowRule(r, ['x', 'abcd'])).toBe(false)
  })

  it('패턴 안의 ^ $ 는 그대로 동작한다', () => {
    const r: AllowRule = { argv0: 'x', args: [{ argPattern: '^abc$' }] }
    expect(matchAllowRule(r, ['x', 'abc'])).toBe(true)
  })
})

describe('패턴 프리컴파일 (Grok 4라운드 치명 2)', () => {
  const cfg = (argPattern: string): unknown => ({
    tenantId: 'local',
    hosts: [{ id: 'h', hostname: 'h', user: 'u', auth: { kind: 'agent' } }],
    policy: { autoAllow: [{ argv0: 'x', args: [{ argPattern }] }] },
  })

  it('설정 로드 시점에 컴파일 실패를 잡는다 — 요청 경로에서 터지지 않는다', () => {
    expect(() => parseConfig(cfg('(unclosed'))).toThrow(SentinelError)
  })

  it('u 플래그에서 불법인 이스케이프도 로드 시점에 거부한다', () => {
    expect(() => parseConfig(cfg('\\p{Nope}'))).toThrow(SentinelError)
  })

  it('중첩 수량자도 로드 시점에 거부한다 (B-6 재판정)', () => {
    expect(() => parseConfig(cfg('(a+)+'))).toThrow(SentinelError)
  })
})

describe('.. 전역 가드 (Grok 2라운드 치명 1)', () => {
  it('세그먼트 .. 를 탐지한다', () => {
    expect(hasDotDotSegment('/var/log/../../etc/passwd')).toBe(true)
    expect(hasDotDotSegment('..')).toBe(true)
    expect(hasDotDotSegment('../x')).toBe(true)
    expect(hasDotDotSegment('x/..')).toBe(true)
  })

  it('세그먼트가 아닌 .. 는 탐지하지 않는다', () => {
    expect(hasDotDotSegment('a..b')).toBe(false)
    expect(hasDotDotSegment('/var/log/foo..bar')).toBe(false)
  })

  it('느슨한 argPattern 이라도 .. 는 auto-allow 되지 않는다', () => {
    const rule: AllowRule = { argv0: 'cat', args: [{ argPattern: '/var/log/[A-Za-z0-9._/-]+' }] }
    expect(matchAllowRule(rule, ['cat', '/var/log/nginx.log'])).toBe(true)
    expect(matchAllowRule(rule, ['cat', '/var/log/../../etc/passwd'])).toBe(false)
    expect(matchAllowRule(rule, ['cat', '/var/log/./../../home/u/.ssh/id_rsa'])).toBe(false)
  })

  it('anyOne 규칙에도 적용된다', () => {
    expect(matchAllowRule({ argv0: 'cat', args: [{ anyOne: true }] }, ['cat', '../x'])).toBe(false)
  })

  /**
   * T5-07 (Grok 사전 검증) — **exact `arg` 규칙에도 적용된다.**
   *
   * 기존 테스트는 `argPattern` 과 `anyOne` 만 덮었다. 그래서 "exact 는 운영자가 그 값을
   * 정확히 적었으니 의도된 것" 이라며 가드를 건너뛰는 수정이 전부 초록으로 통과한다.
   * 스펙의 문장은 "`..` 는 auto-allow 되지 않는다" 이지 "일부 규칙 종류에서" 가 아니다.
   */
  it('exact arg 규칙이라도 .. 는 auto-allow 되지 않는다', () => {
    const rule: AllowRule = { argv0: 'cat', args: [{ arg: '/var/log/../../etc/passwd' }] }
    expect(matchAllowRule(rule, ['cat', '/var/log/../../etc/passwd'])).toBe(false)
  })

  /**
   * T5-10 (Grok 사전 검증) — **`matchArgRule` 을 직접 불러도 가드가 걸린다.**
   *
   * 가드가 `matchAllowRule` 의 루프에만 있으면, 공개 API 인 `matchArgRule` 을 부르는
   * 다음 호출자(B단계 동적 정책 · 승인 UI 미리보기)가 조용히 가드를 건너뛴다.
   * 가드를 **판정 함수 안**에 두어 호출 경로와 무관하게 성립시킨다.
   */
  it('matchArgRule 을 직접 불러도 .. 는 거부된다', () => {
    expect(
      matchArgRule({ argPattern: '/var/log/[A-Za-z0-9._/-]+' }, '/var/log/../../etc/passwd'),
    ).toBe(false)
    expect(matchArgRule({ anyOne: true }, '../x')).toBe(false)
  })

  it('matchArgRule 을 직접 불러도 길이 상한이 걸린다', () => {
    expect(matchArgRule({ anyOne: true }, 'x'.repeat(4097))).toBe(false)
  })
})

describe('pathUnder', () => {
  const rule: AllowRule = { argv0: 'tail', args: [{ pathUnder: '/var/log' }] }

  it('접두 아래 경로를 받는다', () => {
    expect(matchAllowRule(rule, ['tail', '/var/log/a/b.log'])).toBe(true)
  })

  it('접두 자체는 받지 않는다 (디렉터리이지 파일이 아니다)', () => {
    expect(matchAllowRule(rule, ['tail', '/var/log'])).toBe(false)
  })

  /**
   * T5-01 (Grok 사전 검증) — **끝 슬래시로 접두 자체를 열 수 없다.**
   *
   * `path.posix.normalize('/var/log/')` 는 끝 슬래시를 **보존**한다(실측). 그래서
   * 정규형 검사를 통과하고 `'/var/log/'.startsWith('/var/log/')` 가 true 가 된다 —
   * 바로 위 테스트가 false 로 못 박은 것과 **같은 디렉터리**가 한 글자로 열린다.
   *
   * B-31 이 규칙 쪽 끝 슬래시를 부팅에서 거부한 근거가 "같은 범위에 표기가 둘이면
   * 정규형이 둘" 이다. 인자 쪽에 같은 계약을 적용하지 않으면 그 근거가 반쪽이다.
   */
  it('끝 슬래시로 접두 자체를 열 수 없다', () => {
    expect(matchAllowRule(rule, ['tail', '/var/log/'])).toBe(false)
    expect(matchAllowRule(rule, ['tail', '/var/log/x/'])).toBe(false)
  })

  it('접두 문자열만 같은 형제 디렉터리를 거부한다', () => {
    expect(matchAllowRule(rule, ['tail', '/var/logsecret/x'])).toBe(false)
  })

  it('상대 경로를 거부한다', () => {
    expect(matchAllowRule(rule, ['tail', 'var/log/x'])).toBe(false)
  })

  it('중복 슬래시처럼 정규화가 필요한 형태를 거부한다', () => {
    expect(matchAllowRule(rule, ['tail', '/var//log/x'])).toBe(false)
    expect(matchAllowRule(rule, ['tail', '/var/log/./x'])).toBe(false)
  })

  it('.. 로 탈출할 수 없다', () => {
    expect(matchAllowRule(rule, ['tail', '/var/log/../../etc/passwd'])).toBe(false)
  })

  /**
   * T5-05 (Grok 사전 검증) — **부팅 게이트를 우회한 규칙은 fail-closed 다.**
   *
   * `pathUnderIssue` 가 부팅에서 비정규형 규칙을 거부하므로 이 세 줄은 A단계에서
   * 도달하지 않는다. 그래서 지워도 기존 테스트가 전부 초록이다 — 그것이 위험이다.
   * 다음 리팩터가 "중복" 으로 보고 지우면 ACC-1(규칙 한 줄이 모든 절대 경로를 여는 것)의
   * 마지막 방어가 사라진다. B단계의 동적 정책은 부팅 게이트를 타지 않는다.
   */
  it.each([
    ['/srv/app/../..', '정규화하면 / 가 된다'],
    ['/', '모든 절대 경로'],
    ['/var/log/', '끝 슬래시'],
  ])('부팅을 우회한 규칙 %s 는 정규화하지 않고 거부한다 (%s)', (bad) => {
    const r: AllowRule = { argv0: 'cat', args: [{ pathUnder: bad }] }
    expect(matchAllowRule(r, ['cat', '/etc/shadow'])).toBe(false)
  })
})

describe('길이 상한 (에스컬레이션 임계값)', () => {
  const rule: AllowRule = { argv0: 'echo', args: [{ anyOne: true }] }

  it('4096 바이트까지는 통과한다', () => {
    expect(matchAllowRule(rule, ['echo', 'x'.repeat(4096)])).toBe(true)
  })

  it('4096 바이트를 넘으면 auto-allow 되지 않는다', () => {
    expect(matchAllowRule(rule, ['echo', 'x'.repeat(4097)])).toBe(false)
  })

  it('바이트 기준이다 — 멀티바이트 문자로 우회할 수 없다', () => {
    // 'ㄱ' 은 UTF-8 3바이트. 1400자 = 4200바이트 > 4096.
    // `.length`(UTF-16 코드유닛) 로 재는 구현은 여기서 죽는다.
    expect(matchAllowRule(rule, ['echo', 'ㄱ'.repeat(1400)])).toBe(false)
  })
})

describe('isAutoAllowed — kind 별 정책', () => {
  const rules: readonly AllowRule[] = [{ argv0: 'df', args: [{ arg: '-h' }] }]

  it('exec 은 매칭되면 통과', () => {
    expect(isAutoAllowed(rules, exec(['df', '-h']))).toBe(true)
  })

  it('cwd 가 있으면 매칭 자체를 건너뛴다', () => {
    expect(isAutoAllowed(rules, exec(['df', '-h'], { cwd: '/tmp' }))).toBe(false)
  })

  /**
   * T5-08 (Grok 사전 검증) — **빈 문자열 cwd 도 "필드 존재" 다.**
   *
   * 계약은 `!== undefined` 이지 truthiness 가 아니다. `if (intent.cwd)` 로 바꾸면
   * `cwd: ''` 가 auto-allow 된다. 실행은 `assemble` 이 빈 cwd 를 거부하므로 일어나지
   * 않지만, **정책이 "승인 불필요" 라고 판정한 사실 자체가 감사에 남는다.**
   */
  it('빈 문자열 cwd 여도 건너뛴다 — 필드 존재 자체가 신호다', () => {
    expect(isAutoAllowed(rules, exec(['df', '-h'], { cwd: '' }))).toBe(false)
  })

  it('env 가 있으면 매칭 자체를 건너뛴다', () => {
    expect(isAutoAllowed(rules, exec(['df', '-h'], { env: { A: '1' } }))).toBe(false)
  })

  it('빈 env 객체여도 건너뛴다 — 필드 존재 자체가 신호다', () => {
    expect(isAutoAllowed(rules, exec(['df', '-h'], { env: {} }))).toBe(false)
  })

  it('shell 은 언제나 불통과', () => {
    expect(isAutoAllowed(rules, { kind: 'shell', script: 'df -h' })).toBe(false)
  })

  it('규칙이 하나도 없으면 아무것도 통과하지 않는다', () => {
    expect(isAutoAllowed([], exec(['df', '-h']))).toBe(false)
  })
})

/**
 * T5-03 (Grok 사전 검증) — **규칙 종류 판별에 프로토타입을 걷지 않는다.**
 *
 * `'anyOne' in rule` 은 프로토타입 체인을 본다. `Object.prototype.anyOne` 이 오염되면
 * **모든 `pathUnder`·`argPattern` 규칙이 anyOne 으로 승격**한다(실측 재현).
 *
 * 설정은 `JSON.parse` 로 오므로 오염을 스스로 만들지는 못한다 — 오염은 다른 결함이
 * 이미 있어야 성립하는 전제다. 그래도 `Object.hasOwn` 은 공짜이고, 보안 판정에서
 * 프로토타입을 걷는 것은 그 자체로 계약 위반이다.
 */
describe('규칙 종류 판별 — 프로토타입 오염 내성', () => {
  const withPollutedPrototype = (key: string, fn: () => void): void => {
    Object.defineProperty(Object.prototype, key, {
      value: true,
      configurable: true,
      enumerable: false,
      writable: true,
    })
    try {
      fn()
    } finally {
      delete (Object.prototype as Record<string, unknown>)[key]
    }
  }

  it('Object.prototype.anyOne 이 오염돼도 pathUnder 는 범위 밖을 열지 않는다', () => {
    withPollutedPrototype('anyOne', () => {
      expect(matchArgRule({ pathUnder: '/var/log' }, '/etc/shadow')).toBe(false)
    })
  })

  it('Object.prototype.anyOne 이 오염돼도 argPattern 은 임의 인자를 열지 않는다', () => {
    withPollutedPrototype('anyOne', () => {
      expect(matchArgRule({ argPattern: '[a-z]+' }, '; rm -rf /')).toBe(false)
    })
  })

  it('Object.prototype.arg 가 오염돼도 anyOne 규칙이 깨지지 않는다', () => {
    withPollutedPrototype('arg', () => {
      expect(matchArgRule({ anyOne: true }, 'anything')).toBe(true)
    })
  })
})

describe('위험 argv0 경고 (Grok 2라운드 치명 3)', () => {
  it('래퍼·인터프리터를 경고한다', () => {
    const w = riskyArgv0Warnings([
      { argv0: 'timeout', args: [{ anyOne: true }] },
      { argv0: 'df', args: [{ arg: '-h' }] },
    ])
    expect(w).toHaveLength(1)
    expect(w[0]).toContain('timeout')
  })

  it('경고이지 차단이 아니다 — 매칭 자체는 정상 동작한다', () => {
    const rule: AllowRule = { argv0: 'timeout', args: [{ arg: '1' }, { arg: 'true' }] }
    expect(matchAllowRule(rule, ['timeout', '1', 'true'])).toBe(true)
  })

  it('위험 목록에 없으면 경고하지 않는다', () => {
    expect(riskyArgv0Warnings([{ argv0: 'uptime', args: [] }])).toHaveLength(0)
  })

  /**
   * T5-06 (Grok 사전 검증) — **목록 전체를 잠근다.**
   *
   * 기존 테스트는 `timeout` 하나만 확인한다. 그래서 `RISKY_ARGV0` 를 `['timeout']` 으로
   * 줄여도 전부 초록이다 — 나머지 이름들이 주석과 같은 지위가 된다.
   */
  it.each([...RISKY_ARGV0])('%s 를 경고한다', (argv0) => {
    expect(riskyArgv0Warnings([{ argv0, args: [] }])).toHaveLength(1)
  })

  /**
   * T5-02 (Grok 사전 검증) — **경로 한정·버전 접미 형태도 경고한다.**
   *
   * `RISKY_ARGV0.includes(r.argv0)` 는 정확 일치라 운영자가 `/bin/bash` 나 `python3.12`
   * 로 적으면 경고가 사라진다. 그런데 **매칭은 정상 동작하므로 규칙은 그대로 발동한다** —
   * 즉 가장 위험한 형태에서 경고만 조용해진다.
   *
   * `matchAllowRule` 은 여전히 경로 있는 argv0 을 별개 문자열로 다룬다(`/bin/systemctl`
   * ≠ `systemctl`). 여기서 바꾸는 것은 **경고의 눈**이지 매칭 의미가 아니다.
   */
  it.each([
    ['/bin/bash', '절대 경로'],
    ['/usr/bin/python3', '절대 경로 + 인터프리터'],
    ['./sh', '상대 경로'],
    ['python3.12', '버전 접미'],
    ['python3.11', '버전 접미'],
  ])('%s 도 경고한다 (%s)', (argv0) => {
    expect(riskyArgv0Warnings([{ argv0, args: [] }])).toHaveLength(1)
  })

  it.each(['awk', 'gawk', 'mawk', 'setsid', 'ionice', 'chrt', 'systemd-run', 'git', 'tar'])(
    '%s 는 목록에 있어야 한다 — anyOne 하나로 임의 실행이 된다',
    (argv0) => {
      expect(riskyArgv0Warnings([{ argv0, args: [{ anyOne: true }] }])).toHaveLength(1)
    },
  )

  it('경고 문구가 이유를 담는다 — 이름만 나열하면 운영자가 판단할 수 없다', () => {
    const w = riskyArgv0Warnings([{ argv0: 'awk', args: [{ anyOne: true }] }])
    expect(w[0]).toContain('awk')
    expect(w[0]).toMatch(/래퍼|인터프리터|임의/)
  })
})
