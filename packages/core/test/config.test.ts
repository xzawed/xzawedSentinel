import { domainToASCII } from 'node:url'
import { describe, expect, it } from 'vitest'
import {
  argPatternRuleCount,
  canonicalJson,
  configPath,
  epochOf,
  parseConfig,
} from '../src/config/load.js'
import { HOST_PLATFORM, canonicalAbsPathIssue, pathUnderIssue, type PathPlatform } from '../src/config/schema.js'
import { matchAllowRule } from '../src/policy/allowlist.js'
import { MAX_AUTO_ALLOW_ARG_BYTES } from '../src/policy/rules.js'
import { MAX_TRANSFER_PATH_CHARS } from '../src/transfer/limits.js'
import { containingRemoteRoot, requestedRemoteIssue } from '../src/transfer/paths.js'
import { assertWireEncodable, wireEncodableIssue } from '../src/wire/quote.js'
import { SentinelError } from '../src/errors.js'

const minimal = {
  tenantId: 'local',
  hosts: [{ id: 'web1', hostname: '10.0.0.11', user: 'deploy', auth: { kind: 'agent' } }],
  policy: { autoAllow: [{ argv0: 'uptime', args: [] }] },
}

/**
 * 거부 **사유**까지 본다.
 *
 * 위 거부 테스트들은 전부 `toThrow(SentinelError)` 라 통과 조건이 "어떤 SentinelError 든
 * 던진다" 이다. 그러면 **거부 이유가 뒤바뀌어도 초록**이다 — 예컨대 스키마가 실수로
 * `pathUnder` 를 전부 거부하게 되어도 "절대 경로여야 한다" 테스트는 여전히 통과한다
 * (Grok 라운드10 m2). `issues` 경로를 단언해 그 스왑을 잡는다.
 */
const issuesOf = (raw: unknown, platform?: PathPlatform): string[] => {
  try {
    parseConfig(raw, platform)
    return []
  } catch (e) {
    const d = (e as SentinelError).detail as { issues?: string[] } | undefined
    return d?.issues ?? []
  }
}

describe('configPath — 단일 소스', () => {
  it('환경변수가 있으면 그것만 쓴다', () => {
    expect(configPath({ SENTINEL_SSH_CONFIG: '/etc/x.json' }, '/home/u')).toBe('/etc/x.json')
  })

  // 반환값은 **로컬 파일시스템 경로**이므로 구분자는 플랫폼 네이티브가 맞다
  // (Windows 에서 `C:\Users\x\.sentinel-ssh\config.json`). 그래서 기대값을 리터럴로
  // 박으면 POSIX 에서만 통과한다. 구분자를 정규화해 **구조**를 고정한다 —
  // 구현의 join 을 테스트에서 다시 부르면 오라클 공모가 된다.
  const slash = (p: string): string => p.replaceAll('\\', '/')

  it('없으면 홈 아래 고정 경로', () => {
    expect(slash(configPath({}, '/home/u', 'posix'))).toBe('/home/u/.sentinel-ssh/config.json')
  })

  it('Windows 홈에서도 같은 구조', () => {
    expect(slash(configPath({}, 'C:/Users/x', 'win32'))).toBe('C:/Users/x/.sentinel-ssh/config.json')
  })

  it('빈 문자열 환경변수는 미설정으로 본다 — 폴백이 아니라 오설정 방지', () => {
    expect(slash(configPath({ SENTINEL_SSH_CONFIG: '' }, '/home/u', 'posix'))).toBe(
      '/home/u/.sentinel-ssh/config.json',
    )
  })
})

describe('parseConfig', () => {
  it('최소 설정을 파싱하고 기본값을 채운다', () => {
    const c = parseConfig(minimal)
    expect(c.hosts[0]?.port).toBe(22)
    expect(c.hosts[0]?.shellFamily).toBe('posix-sh')
    expect(c.hosts[0]?.defaultTimeoutMs).toBe(120_000)
    expect(c.hosts[0]?.maxOutputBytes).toBe(102_400)
    expect(c.transfer).toBeUndefined()
  })

  it('알 수 없는 shellFamily 를 거부한다', () => {
    const bad = { ...minimal, hosts: [{ ...minimal.hosts[0], shellFamily: 'powershell' }] }
    expect(() => parseConfig(bad)).toThrow(SentinelError)
  })

  it('호스트 id 중복을 거부한다', () => {
    const bad = { ...minimal, hosts: [minimal.hosts[0], minimal.hosts[0]] }
    expect(() => parseConfig(bad)).toThrow(SentinelError)
  })

  // ⚠ 두 id 는 **이스케이프로 쓴다.** 계획 원문은 소스에 'café' 를 두 번 적고 하나에
  // // NFD 주석을 달았는데, 두 글자가 눈으로 구분되지 않아 둘 다 NFC 가 되어도 아무도
  // 모른다 — 그러면 이 테스트는 "평범한 중복"만 검증하고 통과한다. 코퍼스에서 정확히
  // 그 일이 있었다(Grok 라운드8 M2).
  // `: string` 을 붙여 리터럴 타입 좁힘을 막는다 — 그래야 아래 전제 단언이 정적으로 항상 참인
  // 비교가 아니라 실제 런타임 검사가 된다.
  const ID_NFC: string = 'caf' + String.fromCharCode(0x00e9) // 합성된 e-acute, 4 코드포인트
  const ID_NFD: string = 'cafe' + String.fromCharCode(0x0301) // e + 결합 악센트, 5 코드포인트

  it('두 id 픽스처가 실제로 다른 정규화 형태다 (이 테스트의 전제)', () => {
    expect(ID_NFC).not.toBe(ID_NFD)
    expect(ID_NFC.normalize('NFD')).toBe(ID_NFD)
    expect(ID_NFD.normalize('NFC')).toBe(ID_NFC)
  })

  it('NFC 정규화 후 같아지는 id 도 중복으로 거부한다', () => {
    // 정규화 없이 검사하면 둘 다 통과한 뒤 resolve 의 NFC 맵에서 뒤 항목이 앞을
    // 덮어써 앞 호스트가 조용히 사라진다.
    const bad = {
      ...minimal,
      hosts: [
        { ...minimal.hosts[0], id: ID_NFC },
        { ...minimal.hosts[0], id: ID_NFD, hostname: '10.0.0.99' },
      ],
    }
    expect(() => parseConfig(bad)).toThrow(SentinelError)
  })

  it('비밀번호 인증을 거부한다 (코드 경로 자체가 없어야 한다)', () => {
    const bad = {
      ...minimal,
      hosts: [{ ...minimal.hosts[0], auth: { kind: 'password', password: 'x' } }],
    }
    expect(() => parseConfig(bad)).toThrow(SentinelError)
  })

  it('호스트가 하나도 없으면 거부한다', () => {
    expect(() => parseConfig({ ...minimal, hosts: [] })).toThrow(SentinelError)
  })

  /**
   * **객체 자리마다 모르는 키를 하나씩 넣는다 (B-201).** 자리를 손으로 적지 않고 설정을 훑어 얻는다 — `strict()` 를
   * 빠뜨린 절은 오타를 조용히 받아, 운영자가 적은 제한이 없는 채로 뜬다.
   */
  it('어느 절이든 모르는 키는 거부한다', () => {
    const full = {
      ...minimal,
      hosts: [
        ...minimal.hosts,
        { id: 'web2', hostname: '10.0.0.12', user: 'deploy', auth: { kind: 'key', identityFile: '/keys/id' } },
      ],
      policy: {
        autoAllow: [
          { argv0: 'x', args: [{ arg: 'a' }, { argPattern: '[a-z]' }, { pathUnder: '/var/log' }, { anyOne: true }] },
        ],
      },
      transfer: { localRoot: '/out', remoteRoots: ['/srv/app'] },
      tunnels: { allowOpen: [{ hostId: 'web1', remoteHost: '127.0.0.1', remotePort: 5432 }] },
    }
    expect(issuesOf(full, 'posix'), '통제군').toEqual([])
    const places: string[] = []
    const accepted: string[] = []
    const walk = (node: unknown, where: string, root: unknown): void => {
      if (typeof node !== 'object' || node === null) return
      if (!Array.isArray(node)) {
        places.push(where)
        const o = node as Record<string, unknown>
        o['zzUnknown'] = 1
        if (issuesOf(root, 'posix').length === 0) accepted.push(where)
        delete o['zzUnknown']
      }
      for (const [k, v] of Object.entries(node)) walk(v, `${where}.${k}`, root)
    }
    const copy: unknown = structuredClone(full)
    walk(copy, '', copy)
    expect(places.length, '훑기가 비었다').toBeGreaterThan(12)
    expect(accepted).toEqual([])
  })

  it('중첩된 알 수 없는 키도 거부한다', () => {
    const bad = { ...minimal, hosts: [{ ...minimal.hosts[0], extra: 1 }] }
    expect(() => parseConfig(bad)).toThrow(SentinelError)
  })

  /**
   * **`JSON.parse` 가 만든 자기 소유 `__proto__` 도 모르는 키다 (라운드88 Z1).**
   *
   * 설정은 파일에서 `JSON.parse` 로 온다 — 그때 `__proto__` 는 **own 키로 실재**한다(객체
   * 리터럴의 `__proto__:` 는 프로토타입 세터라 이 꼴을 못 만든다). zod 4.4.3 의 strict 는 그
   * 키를 건너뛰어 부팅이 통과했고 4.6.7 이 `unrecognized_keys` 로 조였다. 위 `extra` 시험은
   * 그 차이를 못 가른다 — 의존을 되돌려도 초록이다. 조여짐이 우리 코드가 아니라 **의존의
   * 동작**이라 시험으로 잠근다: "모르는 키는 부팅 거부" 는 예외가 없어야 하는 약속이다(불변조건 9).
   */
  it.each([
    [
      '최상위',
      `{"__proto__":{"polluted":true},${JSON.stringify(minimal).slice(1)}`,
      ': Unrecognized key: "__proto__"',
    ],
    [
      '호스트 항목',
      JSON.stringify(minimal).replace('{"id":"web1"', '{"__proto__":{"x":1},"id":"web1"'),
      'hosts.0: Unrecognized key: "__proto__"',
    ],
  ])('JSON.parse 가 만든 자기 소유 __proto__ 를 거부한다 — %s', (_where, text, issue) => {
    expect(issuesOf(JSON.parse(JSON.stringify(minimal))), '통제군: __proto__ 없이는 받는다').toEqual([])
    const raw = JSON.parse(text) as { hosts: object[] }
    const holder = issue.startsWith('hosts.0') ? raw.hosts[0] : raw
    // 전제: 정말 own 키다 — 아니면 이 시험은 아무것도 안 본다.
    expect(Object.prototype.hasOwnProperty.call(holder, '__proto__'), '전제: own 키').toBe(true)
    expect(issuesOf(raw)).toEqual([issue])
  })

  it('pathUnder 는 절대 경로여야 한다', () => {
    const bad = {
      ...minimal,
      policy: { autoAllow: [{ argv0: 'tail', args: [{ pathUnder: 'var/log' }] }] },
    }
    expect(() => parseConfig(bad)).toThrow(SentinelError)
  })

  /**
   * `pathUnder` 규칙은 부팅 시점에 **정규형만** 받는다 (스펙 §6-2 전역 가드 1).
   *
   * 초안은 매칭 시점에 `path.posix.normalize(rule.pathUnder)` 를 불렀다. 그러면 인자에는
   * "정규화 결과가 원본과 다르면 거부" 를 적용하면서 규칙은 조용히 정규화하는 비대칭이
   * 생기고, 규칙 한 줄이 allowlist 를 통째로 연다:
   *
   *     "/srv/app/../.."  → normalize → "/"  → /etc/shadow 까지 auto-allow
   *
   * 부팅에서 잡으면 매칭 시점에 정규화할 일이 없어져 비대칭 자체가 사라진다.
   */
  const withPathUnder = (p: string) =>
    parseConfig({
      ...minimal,
      policy: { autoAllow: [{ argv0: 'tail', args: [{ pathUnder: p }] }] },
    })

  it.each([
    ['/srv/app/../..', '정규화하면 / 가 된다 — 모든 절대 경로가 열린다'],
    ['/a/../..', '위와 같은 형태'],
    ['/var/log/..', '정규화하면 /var 로 넓어진다'],
    ['/var/./log', '정규화하면 /var/log'],
    ['/var//log', '중복 슬래시'],
    ['//var/log', '선행 중복 슬래시'],
    ['/var/log/.', '끝의 점'],
    ['/', '모든 절대 경로 — allowlist 가 무의미해진다'],
    ['/var/log/', '끝의 슬래시 — 같은 범위에 표기가 둘이면 안 된다'],
    ['var/log', '상대 경로'],
    ['', '빈 문자열'],
  ])('%s 를 거부한다 (%s)', (bad) => {
    expect(() => withPathUnder(bad)).toThrow(SentinelError)
  })

  it.each(['/var/log', '/srv/app', '/a', '/var/log/nginx'])('%s 는 받는다', (ok) => {
    expect(withPathUnder(ok).policy.autoAllow[0]?.args).toHaveLength(1)
  })

  it('NUL 을 포함한 pathUnder 를 거부한다 — 영원히 매칭되지 않을 규칙이다', () => {
    // §4-1 이 NUL 인자를 이미 거부하므로 이 규칙은 죽은 규칙이다.
    // 조용히 죽는 것보다 부팅에서 알리는 편이 낫다.
    expect(() => withPathUnder('/var/log\u0000x')).toThrow(SentinelError)
  })

  it('고립 서로게이트를 포함한 pathUnder 를 거부한다', () => {
    expect(() => withPathUnder('/var/log/\uD800')).toThrow(SentinelError)
  })

  it('거부 사유가 pathUnder 를 가리킨다', () => {
    expect(
      issuesOf({
        ...minimal,
        policy: { autoAllow: [{ argv0: 'tail', args: [{ pathUnder: '/srv/../..' }] }] },
      }).join('\n'),
    ).toMatch(/policy\.autoAllow\.0\.args\.0/)
  })

  /**
   * **R28-M2 · R28-M3 — 스키마가 먼저 잡아 관측되지 않던 두 줄 (라운드28 mutant).**
   *
   * 위 `it.each` 표는 `toThrow(SentinelError)` 만 본다. 그래서 `pathUnderIssue` 안의
   * 두 줄을 지워도 **625 테스트가 전부 초록**이었다(실측):
   *
   *     startsWith('/') 삭제 → `ArgRuleSchema` 의 `z.string().startsWith('/')` 가 먼저 문다
   *     p === '/' 삭제      → 아래 `endsWith('/')` 가 `/` 를 잡는다
   *
   * 즉 거부는 유지되지만 **거부 사유가 바뀐다.** `p === '/'` 가 있는 이유는 소스 주석이
   * 밝힌 대로 **메시지 품질**이다("anyOne 을 쓰라" vs "정규형은 하나여야 한다") —
   * 그러므로 그 메시지를 잠가야 그 줄이 산다. `startsWith` 는 스키마 밖에서 재사용될 때의
   * 완전성이므로 함수를 **직접** 부른다.
   */
  it('pathUnderIssue 가 스키마 없이도 상대 경로를 잡는다', () => {
    expect(pathUnderIssue('var/log')).toBe('절대 경로여야 한다')
    expect(pathUnderIssue('')).toBe('절대 경로여야 한다')
    expect(pathUnderIssue('./var')).toBe('절대 경로여야 한다')
    expect(pathUnderIssue('/var/log')).toBeUndefined() // 오탐 가드
  })

  it('"/" 의 거부 사유가 anyOne 을 가리킨다 — endsWith 메시지로 강등되지 않는다', () => {
    expect(pathUnderIssue('/')).toMatch(/anyOne/)
    expect(
      issuesOf({
        ...minimal,
        policy: { autoAllow: [{ argv0: 'tail', args: [{ pathUnder: '/' }] }] },
      }).join('\n'),
    ).toMatch(/anyOne/)
  })

  it('argPattern 200자는 받는다 — 경계에서 뒤집히지 않는다', () => {
    expect(withArgPattern('a'.repeat(200)).policy.autoAllow).toHaveLength(1)
  })

  it('argPattern 길이 상한을 넘으면 거부한다', () => {
    const bad = {
      ...minimal,
      policy: { autoAllow: [{ argv0: 'x', args: [{ argPattern: 'a'.repeat(201) }] }] },
    }
    expect(() => parseConfig(bad)).toThrow(SentinelError)
  })

  it('컴파일되지 않는 argPattern 을 부팅 시점에 거부한다', () => {
    // 매칭 시점에 컴파일하면 잘못된 패턴이 요청 경로에서 SyntaxError 를 던져
    // 툴이 감사도 없이 터진다 (Grok 라운드4 치명 2).
    const bad = {
      ...minimal,
      policy: { autoAllow: [{ argv0: 'x', args: [{ argPattern: '(unclosed' }] }] },
    }
    expect(() => parseConfig(bad)).toThrow(SentinelError)
  })

  /**
   * **감싸기 전의 원본을 컴파일한다 (B-32).** 아래 셋은 홀로는 컴파일되지 않지만 `^(?:p)$` 로 감싸면
   * 컴파일된다 — 첫째는 그렇게 감싼 뒤 아무 인자나 문다. 감싼 것을 검사하면 부팅이 이것들을 받는다.
   */
  it.each(['x)|(.*)|(?:y', ')(', 'a)|(b'])('그룹을 벗어나는 argPattern %s 를 부팅에서 거부한다', (p) => {
    expect(() => new RegExp(`^(?:${p})$`, 'u'), '전제: 감싸면 컴파일된다').not.toThrow()
    const msg = issuesOf({
      ...minimal,
      policy: { autoAllow: [{ argv0: 'x', args: [{ argPattern: p }] }] },
    }).join('\n')
    expect(msg).toMatch(/컴파일할 수 없다/)
  })

  /**
   * **중첩 수량자를 부팅에서 거부한다 (B-6 재판정, 라운드19).**
   *
   * `argPattern` 은 운영자가 쓰지만 **매칭당하는 argv 는 모델이 만든다** — 방아쇠가 신뢰
   * 경계 밖이다. B-6 은 이것을 `DEFERRED` 로 두고 근거를 "인자 길이 상한 4096 이 지수를
   * 줄인다" 로 적었는데, 실측하면 그 서술이 규모를 100배 이상 과소 서술한다:
   *
   *     (a+)+$  인자 29B → 1,741 ms · 31B → 7,921 ms · 32B → 15,040 ms   (1바이트당 2배)
   *
   * **폭발 지점이 31바이트다.** 4096 은 그보다 132배 위라 실질 완화가 0이다.
   *
   * 게이트 규칙은 "수량자가 걸린 그룹 안에 또 수량자" 하나뿐이다. 실측으로 고른 경계다
   * (node v24.14.1, 인자 24바이트):
   *
   *     거부 대상                     허용 대상
   *     (a+)+$      1,043.9 ms       a+$               0.0 ms
   *     (a*)*$      1,771.9 ms       (a+)$             0.0 ms
   *     ([a-z]+)*$    871.9 ms       (abc|def)+$       0.0 ms
   *     (a|a?)+$    6,761.2 ms       [a-z]+\.log$      0.0 ms
   *     (a{1,3})+$    157.6 ms       nginx|nginx-full  0.0 ms
   *
   * **이 게이트가 막지 못하는 것 — 교대 중복.** `(a|aa)+` 는 중첩 수량자가 없어 통과하지만
   * 지수 시간이다 — 제품 매처 형태(`^(?:p)$`)의 실측은 스펙 §9-14 하나에만 둔다(라운드91:
   * 여기 옮겨 적었던 숫자는 끝 앵커만 단 `(a|aa)+$` 의 것이었다). 교대의 겹침 판정은 정적으로
   * 어렵고, 잡으려면 `(abc|def)+` 같은 정상 규칙까지 거부해야 한다. **그래서 B-6 은 부팅 경고
   * 유지로 닫혔다**(2026-10-27 소유자 결정).
   */
  const withArgPattern = (p: string) =>
    parseConfig({
      ...minimal,
      policy: { autoAllow: [{ argv0: 'x', args: [{ argPattern: p }] }] },
    })

  it.each([
    ['(a+)+', '수량자가 걸린 그룹 안에 또 수량자'],
    ['(a*)*', '같은 형태 — *'],
    ['([a-z]+)*', '문자 클래스도 같다'],
    ['(\\d+)+', '이스케이프 클래스도 같다'],
    ['(a|a?)+', '교대 안의 ? 도 수량자다'],
    ['(a{1,3})+', '{n,m} 도 수량자다'],
    ['(?:a+)+', '비캡처 그룹도 같다'],
    ['(a+)*$', '안쪽 + 바깥쪽 * 조합'],
    ['((a+))+', '한 겹 더 감싸도 안쪽 사실이 올라온다'],
    ['[)](a+)+', '문자 클래스 안의 ) 는 그룹을 닫지 않는다'],
  ])('중첩 수량자 %s 를 부팅에서 거부한다 (%s)', (bad) => {
    expect(() => withArgPattern(bad)).toThrow(SentinelError)
  })

  // 뒤의 넷은 수량자가 **아닌** 것을 센 구현을 잡는다: 클래스 안의 `+` · `(?:` 의 `?` · 이스케이프된 `+` · 클래스 안의 `\]`.
  it.each([
    'a+', '[a-z]+\\.log', '(a+)', '(abc|def)+', 'nginx|nginx-full', '[0-9]{1,5}', 'a\\+\\+',
    '([a-z+])+', '(?:abc|def)+', '(\\+)+', '([\\]+])+',
  ])(
    '%s 는 받는다 — 중첩이 아니다',
    (ok) => {
      expect(withArgPattern(ok).policy.autoAllow[0]?.args).toHaveLength(1)
    },
  )

  it('거부 사유가 중첩 수량자를 가리킨다', () => {
    // toThrow(SentinelError) 만으로는 거부 사유가 뒤바뀌어도 초록이다(3축 검증 M-α).
    // 길이 상한이나 컴파일 실패로 거부돼도 통과하는 테스트는 이 게이트를 잠그지 못한다.
    const msg = issuesOf({
      ...minimal,
      policy: { autoAllow: [{ argv0: 'x', args: [{ argPattern: '(a+)+' }] }] },
    }).join('\n')
    expect(msg).toMatch(/중첩 수량자/)
    expect(msg).toMatch(/policy\.autoAllow\.0\.args\.0/)
  })

  /**
   * B-6 이 약속한 두 번째 완화 — **패턴 규칙 수를 부팅에서 알린다.**
   *
   * 부팅 거부가 중첩 수량자를 없앤 뒤에도 교대 중복 잔여가 남는다(위 주석 참조). 그래서
   * "정규식 규칙이 몇 개인가" 는 여전히 운영자가 알아야 할 위험도 입력이다(스펙 §11).
   *
   * `checkStatePermissions` 와 같은 형태로 **순수 판정 함수**로 둔다 — 경고는
   * 서버 부팅이 낸다(`server.ts` 의 `main`). 순수 함수여야 부팅 없이 테스트할 수 있다.
   */
  it('argPattern 을 쓰는 규칙 수를 센다', () => {
    const cfg = parseConfig({
      ...minimal,
      policy: {
        autoAllow: [
          { argv0: 'tail', args: [{ argPattern: '[0-9]{1,5}' }] },
          { argv0: 'cat', args: [{ pathUnder: '/var/log' }] },
          { argv0: 'ls', args: [{ argPattern: 'a+' }, { argPattern: 'b+' }] },
        ],
      },
    })
    // 규칙(=AllowRule) 단위로 센다. 세 번째 규칙은 패턴이 둘이지만 규칙은 하나다 —
    // 운영자가 보는 단위가 규칙이기 때문이다.
    expect(argPatternRuleCount(cfg)).toBe(2)
  })

  it('argPattern 이 하나도 없으면 0 이다 — 경고를 낼 이유가 없다', () => {
    expect(argPatternRuleCount(parseConfig(minimal))).toBe(0)
  })

  /**
   * **절대 발동할 수 없는 규칙은 부팅에서 거부한다 (R20-01, 라운드20).**
   *
   * `matchArgRule` 의 전역 가드는 규칙 종류와 무관하게 `..` 세그먼트와 4096바이트 초과를
   * 먼저 거부한다. 그래서 운영자가 `{"arg": ".."}` 나 4097바이트짜리 `arg` 를 쓰면
   * **그 규칙은 영원히 매칭되지 않는다.** 부팅은 통과하고, 경고도 없고, 매칭만 조용히
   * 실패한다 — 운영자는 자기 규칙이 죽은 줄 모른다.
   *
   * B-31 이 `pathUnder` 에서 세운 원칙이 그대로 적용된다:
   * **조용히 죽은 규칙보다 부팅 오류가 낫다.**
   *
   * `argv0` 도 같다 — `matchAllowRule` 이 argv0 에도 전역 가드를 걸므로(T5-12)
   * `../evil` 같은 argv0 은 등록해도 발동하지 않는다.
   */
  const withArgRule = (rule: unknown) =>
    parseConfig({ ...minimal, policy: { autoAllow: [{ argv0: 'cat', args: [rule] }] } })

  it.each([
    ['..', '세그먼트 .. — 전역 가드가 먼저 거부한다'],
    ['../etc/passwd', '앞의 ..'],
    ['/var/log/../../etc/passwd', '중간의 ..'],
  ])('영원히 매칭되지 않는 arg %s 를 부팅에서 거부한다 (%s)', (dead) => {
    expect(() => withArgRule({ arg: dead })).toThrow(SentinelError)
  })

  it('4096바이트를 넘는 exact arg 를 부팅에서 거부한다', () => {
    expect(() => withArgRule({ arg: 'x'.repeat(4097) })).toThrow(SentinelError)
  })

  it('4096바이트 이하의 exact arg 는 받는다 — 경계에서 뒤집히지 않는다', () => {
    expect(withArgRule({ arg: 'x'.repeat(4096) }).policy.autoAllow).toHaveLength(1)
  })

  it('평범한 .. 은 거부하지 않는다 — 세그먼트가 아닌 것은 파일명이다', () => {
    expect(withArgRule({ arg: 'foo..bar' }).policy.autoAllow).toHaveLength(1)
  })

  it.each(['../evil', '/var/../bin/sh'])('영원히 매칭되지 않는 argv0 %s 를 거부한다', (dead) => {
    expect(() =>
      parseConfig({ ...minimal, policy: { autoAllow: [{ argv0: dead, args: [] }] } }),
    ).toThrow(SentinelError)
  })

  it('거부 사유가 죽은 규칙임을 말한다', () => {
    const msg = issuesOf({
      ...minimal,
      policy: { autoAllow: [{ argv0: 'cat', args: [{ arg: '..' }] }] },
    }).join('\n')
    expect(msg).toMatch(/매칭되지 않는|죽은/)
  })

  it('알 수 없는 최상위 키를 거부한다 (오타 강등 방지)', () => {
    expect(() => parseConfig({ ...minimal, polciy: {} })).toThrow(SentinelError)
  })

  it('알 수 없는 ArgRule 종류를 거부한다', () => {
    const bad = {
      ...minimal,
      policy: { autoAllow: [{ argv0: 'df', args: [{ anyRest: true }] }] },
    }
    expect(() => parseConfig(bad)).toThrow(SentinelError)
  })

  it('네 가지 ArgRule 을 받는다', () => {
    const c = parseConfig({
      ...minimal,
      policy: {
        autoAllow: [
          {
            argv0: 'tail',
            args: [{ arg: '-n' }, { argPattern: '[0-9]{1,5}' }, { pathUnder: '/var/log' }, { anyOne: true }],
          },
        ],
      },
    })
    expect(c.policy.autoAllow[0]?.args).toHaveLength(4)
  })

  it('transfer 가 있으면 그대로 보존한다', () => {
    // `C:/w` 는 win32 의 정규 절대 경로다 — 플랫폼을 인자로 줘야 리눅스 CI 에서도 같은 답이 난다.
    const c = parseConfig(
      { ...minimal, transfer: { localRoot: 'C:/w', remoteRoots: ['/srv'] } },
      'win32',
    )
    expect(c.transfer?.remoteRoots).toEqual(['/srv'])
  })

  it('거부는 CONFIG_INVALID 코드로 나온다', () => {
    try {
      parseConfig({ ...minimal, polciy: {} })
      expect.unreachable('거부되지 않았다')
    } catch (e) {
      expect((e as SentinelError).code).toBe('CONFIG_INVALID')
    }
  })

  it('거부 사유가 실제로 그 필드를 가리킨다', () => {
    expect(issuesOf({ ...minimal, polciy: {} }).join('\n')).toMatch(/polciy/)
    expect(
      issuesOf({ ...minimal, hosts: [{ ...minimal.hosts[0], extra: 1 }] }).join('\n'),
    ).toMatch(/extra/)
    expect(
      issuesOf({
        ...minimal,
        policy: { autoAllow: [{ argv0: 'tail', args: [{ pathUnder: 'var/log' }] }] },
      }).join('\n'),
    ).toMatch(/policy\.autoAllow\.0\.args\.0/)
    expect(
      issuesOf({
        ...minimal,
        hosts: [
          { ...minimal.hosts[0], id: ID_NFC },
          { ...minimal.hosts[0], id: ID_NFD },
        ],
      }).join('\n'),
    ).toMatch(/중복/)
  })
})

describe('tenantId — 파일명이 되는 값이다 (스펙 §6-3)', () => {
  // state/<tenantId>.json · state/audit/<tenantId>.jsonl 의 조각이 된다. 제한이 없으면
  // 상태 파일이 의도한 디렉터리 밖에 쓰인다. 실측:
  //   "../evil"              → ~/.sentinel-ssh/evil.json        (state 밖)
  //   "foo/../../etc/passwd" → ~/.sentinel-ssh/etc/passwd.json  (두 단계 위)
  it.each([
    ['../evil', '상위 디렉터리 탈출'],
    ['foo/../../etc/passwd', '두 단계 탈출'],
    ['a/b', '경로 구분자'],
    ['a\\b', '역슬래시'],
    ['..', '점 둘'],
    ['.', '점 하나'],
    ['.hidden', '점으로 시작'],
    ['-lead', '하이픈으로 시작'],
    ['a'.repeat(65), '길이 초과'],
    ['tenant id', '공백'],
    ['café', '비ASCII — NFC/NFD 파일명 충돌 방지'],
    ['', '빈 문자열'],
    // **B-66 (라운드29).** 대소문자 무시 파일시스템(Windows · 기본 macOS)에서
    // `Team_A.json` 과 `team_a.json` 은 **같은 파일**이다 — 서로 다른 두 테넌트가 한
    // 신뢰 저장소를 공유한다. 소비 측에서 소문자로 접으면 조용한 병합이 되므로
    // 부팅에서 거부한다(불변조건 9: 조용히 죽은 규칙보다 부팅 오류가 낫다).
    ['Team_A.1', '대문자 — team_a.1 과 상태 파일을 공유한다'],
    ['LOCAL', '대문자만'],
    ['lOcal', '가운데 대문자'],
  ])('%s 를 거부한다 (%s)', (bad) => {
    expect(() => parseConfig({ ...minimal, tenantId: bad })).toThrow(SentinelError)
  })

  it.each(['local', 'team-a', 'team_a.1', 'a', 'a'.repeat(64)])('%s 는 받는다', (ok) => {
    expect(parseConfig({ ...minimal, tenantId: ok }).tenantId).toBe(ok)
  })

  it('생략하면 local 이다', () => {
    const noTenant = { hosts: minimal.hosts, policy: minimal.policy }
    expect(parseConfig(noTenant).tenantId).toBe('local')
  })
})

describe('defaultTimeoutMs 상한 — 클라이언트 idle 미만 (스펙 §6-5)', () => {
  const withTimeout = (ms: number) =>
    parseConfig({ ...minimal, hosts: [{ ...minimal.hosts[0], defaultTimeoutMs: ms }] })

  it('29분(1,740,000)은 받는다', () => {
    expect(withTimeout(1_740_000).hosts[0]?.defaultTimeoutMs).toBe(1_740_000)
  })

  it('30분(1,800,000)은 거부한다 — 클라이언트 idle 과 동치라 서버가 먼저 못 끝낸다', () => {
    expect(() => withTimeout(1_800_000)).toThrow(SentinelError)
  })

  it('29분 + 1ms 도 거부한다 (경계)', () => {
    expect(() => withTimeout(1_740_001)).toThrow(SentinelError)
  })
})

/**
 * 숫자 칸의 경계를 양쪽에서 잠근다 — 경계값은 받고 한 칸 밖과 정수가 아닌 값은 거부한다. 한 칸 밖만 보면 범위를
 * 좁힌 변이가, 먼 값만 보면 한 칸 넓힌 변이가 살아남는다.
 */
describe('설정의 숫자 칸 — 경계와 한 칸 밖', () => {
  const inHost = (k: string) => (v: number) => ({ ...minimal, hosts: [{ ...minimal.hosts[0], [k]: v }] })
  const open = { hostId: 'web1', remoteHost: '127.0.0.1', remotePort: 5432 }
  const inTunnels = (k: string) => (v: number) => ({ ...minimal, tunnels: { allowOpen: [open], [k]: v } })
  const inOpen = (k: string) => (v: number) => ({ ...minimal, tunnels: { allowOpen: [{ ...open, [k]: v }] } })

  it.each([
    ['port', inHost, 1, 65_535],
    ['defaultTimeoutMs', inHost, 1_000, 1_740_000],
    ['maxOutputBytes', inHost, 1_024, 10_485_760],
    ['remotePort', inOpen, 1, 65_535],
    ['closeGraceMs', inTunnels, 1, 3_600_000],
    ['maxConcurrent', inTunnels, 1, 1_024],
  ])('%s', (key, place, min, max) => {
    const raw = place(key)
    for (const ok of [min, max]) expect(issuesOf(raw(ok)), `${String(ok)} 가 거부됐다`).toEqual([])
    for (const bad of [min - 1, max + 1, min + 0.5]) {
      expect(issuesOf(raw(bad)).join('\n'), `${String(bad)} 가 통과했다`).toContain(`.${key}: `)
    }
  })
})

describe('설정의 빈 값 — 부팅에서 거부한다', () => {
  const host = (over: object) => ({ ...minimal, hosts: [{ ...minimal.hosts[0], ...over }] })
  const rule = (r: object) => ({ ...minimal, policy: { autoAllow: [r] } })

  it.each<[string, unknown]>([
    ['hosts.0.id', host({ id: '' })],
    ['hosts.0.hostname', host({ hostname: '' })],
    ['hosts.0.user', host({ user: '' })],
    ['hosts.0.auth.identityFile', host({ auth: { kind: 'key', identityFile: '' } })],
    ['policy.autoAllow.0.argv0', rule({ argv0: '', args: [] })],
    ['policy.autoAllow.0.args.0.argPattern', rule({ argv0: 'x', args: [{ argPattern: '' }] })],
    [
      'tunnels.allowOpen.0.remoteHost',
      { ...minimal, tunnels: { allowOpen: [{ hostId: 'web1', remoteHost: '', remotePort: 1 }] } },
    ],
    ['transfer.remoteRoots', { ...minimal, transfer: { localRoot: '/srv', remoteRoots: [] } }],
  ])('%s', (at, raw) => {
    expect(issuesOf(raw, 'posix').join('\n')).toContain(`${at}: `)
  })
})

describe('canonicalJson — undefined 필드 처리 (3축 검증 L4)', () => {
  // `.filter(val !== undefined)` 를 지워도 288개가 전부 초록이었다 — 어떤 테스트도 이
  // 분기를 안 덮었다. 동작 차이는 실재한다: {a:undefined,b:1} 이 원본 {"b":1} vs
  // mutant {"a":null,"b":1}. epochOf 의 입력이므로 epoch 가 갈린다.
  it('undefined 필드를 생략한다 — null 로 바꾸지 않는다', () => {
    expect(canonicalJson({ a: undefined, b: 1 })).toBe('{"b":1}')
  })

  it('undefined 필드가 있는 객체와 없는 객체가 같은 epoch 다', () => {
    expect(epochOf({ a: undefined, b: 1 })).toBe(epochOf({ b: 1 }))
  })

  it('명시적 null 은 보존한다 — undefined 와 다르다', () => {
    expect(canonicalJson({ a: null, b: 1 })).toBe('{"a":null,"b":1}')
    expect(epochOf({ a: null, b: 1 })).not.toBe(epochOf({ b: 1 }))
  })

  it('중첩된 undefined 도 생략한다', () => {
    expect(canonicalJson({ x: { a: undefined, b: 2 } })).toBe('{"x":{"b":2}}')
  })
})

describe('canonicalJson / epochOf', () => {
  it('키 순서가 달라도 같은 결과', () => {
    expect(canonicalJson({ a: 1, b: 2 })).toBe(canonicalJson({ b: 2, a: 1 }))
    expect(epochOf({ a: 1, b: 2 })).toBe(epochOf({ b: 2, a: 1 }))
  })

  it('값이 다르면 다른 epoch', () => {
    expect(epochOf({ a: 1 })).not.toBe(epochOf({ a: 2 }))
  })

  it('중첩 객체와 배열도 안정적이다', () => {
    expect(canonicalJson({ x: [{ b: 1, a: 2 }] })).toBe(canonicalJson({ x: [{ a: 2, b: 1 }] }))
  })

  it('배열 순서는 의미가 있다 — 정렬하지 않는다', () => {
    expect(canonicalJson({ x: [1, 2] })).not.toBe(canonicalJson({ x: [2, 1] }))
  })

  it('epoch 는 sha256 hex 전체다 — 잘라 쓰지 않는다', () => {
    expect(epochOf({ a: 1 })).toMatch(/^[0-9a-f]{64}$/)
  })
})

/**
 * **1-T Task 2 — `tunnels.allowOpen` 은 튜플이다 (B-113).**
 *
 * 라운드52가 **실물 피벗으로** 보였다: `allowOpen` 이 `remotePort` 만 핀하면
 * `forwardOut` 의 `dstIP` 를 바꿔 **배스천이 닿는 임의 호스트**에 도달한다
 * (측정된 sshd 는 `permitopen any` — OpenSSH 기본값). 등재된 포트 하나가 그 포트를
 * 가진 모든 내부 호스트로 번진다.
 *
 * 그래서 핀은 `(hostId, remoteHost, remotePort)` **한 튜플**이고, 그 셋 중 하나라도
 * 빠지면 **부팅에서 거부한다**(불변조건 9 — 위험한 설정은 스키마가 만들어 주지 않는다).
 */
describe('tunnels.allowOpen — 자원은 튜플이다 (B-113)', () => {
  const withTunnels = (t: unknown) => ({ ...minimal, tunnels: t })

  it('세 필드가 다 있으면 통과한다', () => {
    const cfg = parseConfig(
      withTunnels({ allowOpen: [{ hostId: 'web1', remoteHost: '127.0.0.1', remotePort: 5432 }] }),
    )
    expect(cfg.tunnels?.allowOpen[0]?.remoteHost).toBe('127.0.0.1')
    expect(cfg.tunnels?.allowOpen[0]?.remotePort).toBe(5432)
  })

  /** 이것이 B-113 의 게이트다 — 포트만 핀한 설정은 **존재할 수 없어야** 한다. */
  it('remoteHost 가 없으면 부팅을 거부한다 — 포트만 핀하면 피벗이다', () => {
    expect(() => parseConfig(withTunnels({ allowOpen: [{ hostId: 'web1', remotePort: 5432 }] })))
      .toThrow(SentinelError)
  })

  it('hostId 가 없으면 거부한다', () => {
    expect(() => parseConfig(withTunnels({ allowOpen: [{ remoteHost: '127.0.0.1', remotePort: 5432 }] })))
      .toThrow(SentinelError)
  })

  it('remotePort 가 없으면 거부한다', () => {
    expect(() => parseConfig(withTunnels({ allowOpen: [{ hostId: 'web1', remoteHost: '127.0.0.1' }] })))
      .toThrow(SentinelError)
  })

  it('모르는 키는 거부한다 — strict', () => {
    expect(() =>
      parseConfig(
        withTunnels({
          allowOpen: [{ hostId: 'web1', remoteHost: '127.0.0.1', remotePort: 5432, bindAddress: '0.0.0.0' }],
        }),
      ),
    ).toThrow(SentinelError)
  })

  it('포트 범위 밖은 거부한다', () => {
    for (const p of [0, -1, 65_536, 1.5]) {
      expect(() =>
        parseConfig(withTunnels({ allowOpen: [{ hostId: 'web1', remoteHost: '127.0.0.1', remotePort: p }] })),
        `remotePort=${String(p)} 가 통과했다`,
      ).toThrow(SentinelError)
    }
  })

  /**
   * **`tunnels` 절이 없으면 터널 기능은 비활성이다** — `transfer` 와 같은 규율(fail-closed).
   * "설정이 없으면 다 연다" 가 되면 그것이 곧 무승인 개방이다.
   */
  it('tunnels 절이 없으면 undefined 다 — 기본값으로 열어 주지 않는다', () => {
    expect(parseConfig(minimal).tunnels).toBeUndefined()
  })

  it('allowOpen 이 빈 배열이면 거부한다 — 빈 allowlist 는 설정 실수다', () => {
    expect(() => parseConfig(withTunnels({ allowOpen: [] }))).toThrow(SentinelError)
  })

  /**
   * **유예는 상수가 아니라 설정이다** (소유자 결정 2026-09-11).
   * 값을 코드나 문서에 박으면 [B-105] 클래스(미검증 상수가 사실이 됨)를 반복한다.
   */
  it('closeGraceMs 를 설정할 수 있고 기본값이 있다', () => {
    const cfg = parseConfig(
      withTunnels({ allowOpen: [{ hostId: 'web1', remoteHost: '127.0.0.1', remotePort: 5432 }] }),
    )
    expect(typeof cfg.tunnels?.closeGraceMs).toBe('number')
  })

  it('closeGraceMs 상·하한 밖은 거부한다', () => {
    const mk = (ms: unknown) =>
      withTunnels({
        allowOpen: [{ hostId: 'web1', remoteHost: '127.0.0.1', remotePort: 5432 }],
        closeGraceMs: ms,
      })
    for (const ms of [-1, 0, 3_600_001]) {
      expect(() => parseConfig(mk(ms)), `closeGraceMs=${String(ms)} 가 통과했다`).toThrow(SentinelError)
    }
    expect(parseConfig(mk(5_000)).tunnels?.closeGraceMs).toBe(5_000)
  })
})

/**
 * **죽은 `allowOpen` 규칙은 부팅에서 죽인다 (라운드54 A2).**
 *
 * 이 파일이 이미 `deadRuleIssue` 로 세운 원칙이다 — **조용히 죽은 규칙보다 부팅 오류가
 * 낫다**(B-31 · B-50). Task 2 착지분은 그 원칙을 `allowOpen` 에 적용하지 않았고,
 * 실측으로 존재하지 않는 `hostId` 가 통과했다.
 */
describe('tunnels.allowOpen — 죽은 규칙 거부 (라운드54 A2)', () => {
  const base = {
    tenantId: 'local',
    hosts: [{ id: 'db1', hostname: '10.0.0.12', user: 'deploy', auth: { kind: 'agent' } }],
    policy: { autoAllow: [] as unknown[] },
  }
  const withOpen = (entries: unknown[]) => ({ ...base, tunnels: { allowOpen: entries } })
  const ok = { hostId: 'db1', remoteHost: '127.0.0.1', remotePort: 5432 }

  it('등재된 hostId 가 hosts 에 있으면 통과한다', () => {
    expect(parseConfig(withOpen([ok])).tunnels?.allowOpen).toHaveLength(1)
  })

  /** 실측으로 통과하던 자리 — 운영자는 등재했다고 믿는데 그 규칙은 영원히 안 맞는다. */
  it('hosts 에 없는 hostId 는 거부한다 — 영원히 매칭되지 않는 규칙이다', () => {
    expect(() => parseConfig(withOpen([{ ...ok, hostId: 'nope' }]))).toThrow(SentinelError)
  })

  /**
   * 호스트 id 는 **NFC 로 중복 판정**되고 인벤토리도 NFC 로 찾는다. `allowOpen` 만
   * 다른 형태면 부팅은 통과하는데 매칭에서 갈린다 — 같은 술어를 써야 한다.
   */
  it('NFC 기준으로 같은 hostId 를 같다고 본다', () => {
    // hosts 쪽 = NFC, allowOpen 쪽 = NFD. 반대로 두면 집합이 이미 NFC 라
    // 바이트 비교도 맞고, normalize 를 지운 mutant 가 살아남는다(실측).
    const cfg = {
      ...base,
      hosts: [{ ...base.hosts[0], id: 'café' }],
      tunnels: { allowOpen: [{ ...ok, hostId: 'café' }] },
    }
    expect(() => parseConfig(cfg)).not.toThrow()
  })

  it('remoteHost 에 NUL 이나 고립 서로게이트가 있으면 거부한다', () => {
    for (const bad of [`127.0.0.1${String.fromCharCode(0)}`, '127.0.0.1\ud800']) {
      expect(() => parseConfig(withOpen([{ ...ok, remoteHost: bad }])), JSON.stringify(bad)).toThrow(
        SentinelError,
      )
    }
  })

  /** 같은 자원을 두 번 적으면 둘 중 하나는 의미가 없다 — 호스트 id 중복과 같은 클래스다. */
  it('같은 튜플이 중복되면 거부한다', () => {
    expect(() => parseConfig(withOpen([ok, { ...ok }]))).toThrow(SentinelError)
  })

  it('호스트가 같아도 포트가 다르면 중복이 아니다 — 오탐 가드', () => {
    expect(() => parseConfig(withOpen([ok, { ...ok, remotePort: 6379 }]))).not.toThrow()
  })
})

/**
 * **B-123 — 로컬 리스너에 동시 연결 상한 (소유자 결정 2026-09-12).**
 *
 * 라운드59 실측: 리스너는 무한히 accept 하고, **누수는 없지만**(정리 뒤 채널 0) 상한이
 * 없어 listen 백로그가 ~297에서 먼저 무너진다. 그 상태에서 무너지는 방식은 우리가 고른
 * 것이 아니라 OS 가 고른 것이다.
 *
 * ⚠ **값을 코드에 박지 않는다** — `closeGraceMs` 와 같은 이유다(B-105 클래스).
 * 기본 32 는 소유자가 정했다: 프로토콜 세션(psql · JDBC · 브라우저)은 보통 한 자릿수라
 * 넉넉하고, 폭주는 막는다.
 */
describe('tunnels.maxConcurrent — 상한은 설정에서 온다 (B-123)', () => {
  const withTunnels = (t: Record<string, unknown>) => ({
    ...minimal,
    tunnels: { allowOpen: [{ hostId: 'web1', remoteHost: '127.0.0.1', remotePort: 5432 }], ...t },
  })

  it('없으면 32 다 — 기본이 열려 있지 않다', () => {
    expect(parseConfig(withTunnels({})).tunnels?.maxConcurrent).toBe(32)
  })

  it('설정한 값을 그대로 쓴다', () => {
    expect(parseConfig(withTunnels({ maxConcurrent: 4 })).tunnels?.maxConcurrent).toBe(4)
  })

  /** 0 은 "터널 기능이 켜져 있는데 아무것도 못 연다" 라 설정 실수다 — 부팅에서 거부한다. */
  it('0 은 부팅을 거부한다 — 켜 두고 못 여는 설정은 실수다', () => {
    expect(() => parseConfig(withTunnels({ maxConcurrent: 0 }))).toThrow(SentinelError)
  })

  it('상한을 넘으면 부팅을 거부한다 — 사실상 무제한을 설정으로 쓰지 못한다', () => {
    expect(() => parseConfig(withTunnels({ maxConcurrent: 1_025 }))).toThrow(SentinelError)
  })

  it('정수가 아니면 거부한다', () => {
    expect(() => parseConfig(withTunnels({ maxConcurrent: 2.5 }))).toThrow(SentinelError)
  })
})

/**
 * **라운드68 — 게이트가 받는데 매처가 절대 안 무는 규칙 (B-128 잔여 축).**
 *
 * `deadRuleIssue` 는 `{arg}` 에만 걸려 있었다. 같은 이유로 죽는 규칙이 **두 종류 더**
 * 게이트를 통과한다 — 실측(2026-09-13):
 *
 *     pathUnder=4094B  child=4096B  게이트=ACCEPT  매처=true
 *     pathUnder=4095B  child=4097B  게이트=ACCEPT  매처=false   ← 죽었다
 *     arg  a<NUL>b     게이트=ACCEPT  · assemble = UNQUOTABLE_ARG  ← 죽었다
 *     argv0 ca<NUL>t   게이트=ACCEPT  · assemble = UNQUOTABLE_ARG  ← 죽었다
 *
 * 방향이 중요하다. 이것들은 **더 넓게 여는 쪽이 아니라 조용히 안 여는 쪽**이다 —
 * 운영자는 auto-allow 를 썼는데 매번 승인을 묻게 된다. fail-closed 이지만
 * `CLAUDE.md` 가 못박은 원칙("조용히 죽은 규칙보다 부팅 오류가 낫다")을 어긴다.
 *
 * ⚠ **원시 제어문자를 소스에 두지 않는다** — `repo-hygiene.test.ts` 가 그 이유를 갖는다.
 * NUL·서로게이트는 반드시 \u 이스케이프로 적는다. 이 파일이 한 번 그렇게 데었다.
 */
describe('라운드68 — 게이트가 받는 죽은 규칙', () => {
  const withRule = (rule: unknown) => ({ ...minimal, policy: { autoAllow: [rule] } })
  const codeOf = (fn: () => unknown): string => {
    try {
      fn()
    } catch (e) {
      if (e instanceof SentinelError) return e.code
      throw e
    }
    return 'ACCEPT'
  }

  /**
   * 매처는 **자식**을 요구한다(`arg.startsWith(pathUnder + "/")`). 그러므로 가장 짧은
   * 매칭 인자는 `pathUnder` + 2바이트이고, 그것이 상한을 넘으면 규칙은 죽는다.
   */
  it('가장 짧은 자식조차 상한을 넘는 pathUnder 는 거부한다 (G1-1)', () => {
    const tooLong = '/' + 'a'.repeat(MAX_AUTO_ALLOW_ARG_BYTES - 2)
    expect(Buffer.byteLength(tooLong)).toBe(MAX_AUTO_ALLOW_ARG_BYTES - 1)
    expect(codeOf(() => parseConfig(withRule({ argv0: 'ls', args: [{ pathUnder: tooLong }] })))).toBe(
      'CONFIG_INVALID',
    )
  })

  /** **오탐 가드** — 딱 한 바이트 짧은 것은 살아 있다. 실제로 매처가 문다. */
  it('자식이 상한에 딱 맞으면 통과하고 실제로 매칭된다 — 오탐 가드', () => {
    const ok = '/' + 'a'.repeat(MAX_AUTO_ALLOW_ARG_BYTES - 3)
    const rule = { argv0: 'ls', args: [{ pathUnder: ok }] }
    expect(codeOf(() => parseConfig(withRule(rule)))).toBe('ACCEPT')
    const child = ok + '/x'
    expect(Buffer.byteLength(child)).toBe(MAX_AUTO_ALLOW_ARG_BYTES)
    expect(matchAllowRule(rule as never, ['ls', child]), '게이트는 받았는데 매처가 안 문다').toBe(true)
  })

  /**
   * `pathUnderIssue` 는 NUL·고립 서로게이트를 **이미** 죽은 규칙으로 거부한다
   * (근거: "그런 인자는 §4-1 이 이미 거부하므로"). 같은 근거가 `arg`·`argv0` 에도
   * 그대로 적용되는데 거기엔 안 걸려 있었다 — **결정이 아니라 누락**이다.
   */
  it.each([
    ['arg NUL', { argv0: 'ls', args: [{ arg: 'a\u0000b' }] }],
    ['arg 고립 서로게이트', { argv0: 'ls', args: [{ arg: 'a\uD800b' }] }],
    ['argv0 NUL', { argv0: 'ca\u0000t', args: [] }],
    ['argv0 고립 서로게이트', { argv0: 'ca\uD800t', args: [] }],
  ])('와이어에 실을 수 없는 %s 규칙은 거부한다 (G3-1)', (_label, rule) => {
    expect(codeOf(() => parseConfig(withRule(rule)))).toBe('CONFIG_INVALID')
  })

  /** 오탐 가드 — 평범한 규칙은 통과한다. 위 넷이 "전부 거부" 로 넓어지지 않게. */
  it('평범한 arg·argv0 는 통과한다 — 오탐 가드', () => {
    expect(codeOf(() => parseConfig(withRule({ argv0: 'grep', args: [{ arg: '--color=never' }] })))).toBe(
      'ACCEPT',
    )
    // 비ASCII 는 와이어에 실린다 — 막으면 안 된다.
    expect(codeOf(() => parseConfig(withRule({ argv0: 'ls', args: [{ arg: '한글-π-😀' }] })))).toBe('ACCEPT')
  })
})

/**
 * **술어는 하나다 (라운드68 A1 — 저자 발견).**
 *
 * 게이트(`config/schema.ts`)와 와이어(`wire/quote.ts`)가 `\p{Surrogate}` 정규식을
 * **각자 하나씩** 갖고 있었다. 오늘 둘은 같은 답을 주지만 그것은 **유지보수의 우연**이다.
 * 이 저장소가 반복해서 잡고 있는 결함 클래스가 정확히 그 모양이다.
 *
 * `deadRuleIssue` 가 판정 근거를 `policy/rules.js` 에서 가져오는 것과 같은 이유로,
 * 와이어 정의역의 주인은 `wire/quote.js` 하나여야 한다.
 */
describe('와이어 정의역 술어는 한 자리다 (라운드68 A1)', () => {
  const CORPUS = [
    '', 'ls', '--color=never', '/var/log', '한글', '😀', 'a b',
    'a\u0000b', '\u0000', 'a\uD800b', '\uDFFFz', '\uD83D', '😀\uD800',
  ]

  it('열거가 공허하지 않다 — 양쪽에 실제 사례가 있다', () => {
    const bad = CORPUS.filter((s) => wireEncodableIssue(s) !== undefined)
    expect(bad.length, '거부 사례가 없다').toBeGreaterThan(3)
    expect(CORPUS.length - bad.length, '통과 사례가 없다').toBeGreaterThan(3)
  })

  it('판정 함수와 던지는 함수가 전 코퍼스에서 일치한다', () => {
    for (const s of CORPUS) {
      let threw = false
      try {
        assertWireEncodable(s, '인자')
      } catch {
        threw = true
      }
      expect(threw, `갈렸다: ${JSON.stringify(s)}`).toBe(wireEncodableIssue(s) !== undefined)
    }
  })

  /** 게이트가 그 술어를 **실제로 태우는지**. 자기 사본을 쓰면 위 둘이 초록인 채 갈린다. */
  it('게이트가 같은 술어로 pathUnder 를 거부한다', () => {
    for (const s of CORPUS.filter((x) => wireEncodableIssue(x) !== undefined)) {
      expect(pathUnderIssue('/x' + s), `게이트가 통과시킨다: ${JSON.stringify(s)}`).toBeDefined()
    }
  })
})

/**
 * **B-129 — 기만 코드포인트가 부팅을 통과한다 (라운드82).**
 *
 * 불변조건 9 는 "위험한 설정은 부팅을 통과하지 않는다" 이다. 그런데 `HostSchema` 의
 * 문자열이 전부 `z.string().min(1)` 이라 **NUL·BiDi·zero-width 가 통과했다.**
 * 실측(라운드82, `parseConfig` 직접 호출):
 *
 *     id · hostname · user · identityFile · argPattern   NUL 조차 통과
 *     argv0 · arg · pathUnder · remoteHost                NUL 만 거부(와이어 정의역)
 *     tenantId · tunnels.hostId                           전부 거부(정규식 · 죽은 규칙)
 *
 * ⚠ **`hostname` 이 가장 위험하다 — 이론이 아니라 매핑이다.** `hostname` 은 ssh2 에
 * 리터럴로 가고 Node 가 DNS 로 푼다. 그 경로의 IDNA 매핑이 **zero-width 를 지운다**:
 *
 *     domainToASCII('exam\u200bple.com') === 'example.com'
 *     domainToASCII('10.0.0.11\u200b')   === '10.0.0.11'
 *
 * 즉 설정의 두 값이 **같은 곳에 접속**하는데 신뢰 저장소는 원시 문자열로 키잉한다
 * (라운드81 이 `hostId` 만 정준화했고 `hostname` 은 의도적으로 두었다). 한 호스트에
 * **두 개의 신뢰 슬롯**이 생기고, 승인 화면과 감사는 눈에 같은 이름을 보여준다.
 *
 * ⚠ **거부지 스트립이 아니다.** 지우면 `exam<ZWSP>ple.com` 이 `example.com` 으로
 * **합쳐진다** — 파일과 로드된 설정이 갈리는 C1 클래스다. 불변조건 9 는 거부를 말한다.
 *
 * ⚠ **오라클 공모를 피한다** — 이 테스트는 술어를 import 하지 않고 **리터럴**로 쓴다.
 * 그리고 NUL 만 걸면 안 된다: 와이어 술어를 한 필드에 부르는 mutant 가 살아남고
 * ZWSP 는 그대로 통과한다(라운드82 A4 가 지목한 mutant 1).
 */
describe('B-129 — 설정은 기만 코드포인트를 거부한다 (불변조건 9)', () => {
  const codeOf = (fn: () => unknown): string => {
    try {
      fn()
    } catch (e) {
      if (e instanceof SentinelError) return e.code
      throw e
    }
    return 'ACCEPT'
  }

  /** 술어를 재구현하지 않는다 — **눈으로 고른 리터럴**이다. */
  const DECEPTIVE_SAMPLES: readonly [string, string][] = [
    ['NUL U+0000', '\u0000'],
    ['BiDi RLO U+202E', '\u202e'],
    ['zero-width space U+200B', '\u200b'],
    ['zero-width non-joiner U+200C', '\u200c'],
    ['soft hyphen U+00AD', '\u00ad'],
    ['C1 CSI U+009B', '\u009b'],
    ['line separator U+2028', '\u2028'],
    ['ESC U+001B', '\u001b'],
    ['한글 채움 U+3164', '\u3164'],
    ['변이 선택자 U+FE0F', '\ufe0f'],
  ]

  const HOST = { id: 'web1', hostname: '10.0.0.11', user: 'deploy', auth: { kind: 'agent' } }
  const cfg = (over: Record<string, unknown> = {}) => ({
    tenantId: 'local',
    hosts: [{ ...HOST }],
    policy: { autoAllow: [{ argv0: 'uptime', args: [] }] },
    ...over,
  })

  /** 각 필드에 표본을 심는 방법. **전수**다 — 손목록이 아니라 여기서 필드를 센다. */
  const PLANTERS: readonly [string, (s: string) => unknown][] = [
    ['hosts[].id', (s) => cfg({ hosts: [{ ...HOST, id: `web${s}1` }] })],
    ['hosts[].hostname', (s) => cfg({ hosts: [{ ...HOST, hostname: `ex${s}ample.com` }] })],
    ['hosts[].user', (s) => cfg({ hosts: [{ ...HOST, user: `dep${s}loy` }] })],
    [
      'auth.identityFile',
      (s) => cfg({ hosts: [{ ...HOST, auth: { kind: 'key', identityFile: `/k${s}ey` } }] }),
    ],
    ['argv0', (s) => cfg({ policy: { autoAllow: [{ argv0: `d${s}f`, args: [] }] } })],
    ['arg', (s) => cfg({ policy: { autoAllow: [{ argv0: 'df', args: [{ arg: `-${s}h` }] }] } })],
    [
      'pathUnder',
      (s) => cfg({ policy: { autoAllow: [{ argv0: 'cat', args: [{ pathUnder: `/sr${s}v` }] }] } }),
    ],
    [
      'tunnels.allowOpen[].remoteHost',
      (s) =>
        cfg({
          tunnels: { allowOpen: [{ hostId: 'web1', remoteHost: `db${s}1`, remotePort: 5432 }] },
        }),
    ],
  ]

  for (const [field, plant] of PLANTERS) {
    for (const [name, sample] of DECEPTIVE_SAMPLES) {
      it(`${field} 의 ${name} 은 부팅을 통과하지 못한다`, () => {
        expect(codeOf(() => parseConfig(plant(sample)))).toBe('CONFIG_INVALID')
      })
    }
  }

  /**
   * **오탐 가드 — 보이는 유니코드는 통과한다.** 이 게이트가 "비ASCII 거부" 로 넓어지면
   * 국제화된 설정이 죽는다. 그리고 **punycode 는 통과해야 한다** — CONTEXTJ 를 쓰는
   * IDN(페르시아·인도계)은 그 표기로 적으면 되고, 그것이 zero-width 를 허용하는 것보다
   * 안전하다(라운드82 A2).
   */
  it.each([
    ['한글 호스트명', '한글-서버'],
    ['그리스·이모지', 'π-😀'],
    ['Cf 없는 IDN', '\u0645\u062b\u0627\u0644.example'],
    ['punycode', 'xn--mgbh0fb.example'],
    ['평범한 IP', '10.0.0.11'],
  ])('오탐 가드: %s 은 통과한다', (_n, value) => {
    expect(codeOf(() => parseConfig(cfg({ hosts: [{ ...HOST, hostname: value }] })))).toBe('ACCEPT')
    expect(codeOf(() => parseConfig(cfg({ hosts: [{ ...HOST, id: value }] })))).toBe('ACCEPT')
  })

  /** **스트립이 아니다** — 통과한 값은 입력 바이트 그대로여야 한다. */
  it('통과한 값을 고치지 않는다 — 파일과 로드된 설정이 갈리면 안 된다', () => {
    const name = '\u0645\u062b\u0627\u0644.example'
    const parsed = parseConfig(cfg({ hosts: [{ ...HOST, hostname: name }] }))
    expect(parsed.hosts[0]?.hostname).toBe(name)
  })

  /**
   * **왜 zero-width 가 위험한지를 코드에 남긴다 (특성화).** 이 단언이 깨지면 Node 의
   * IDNA 매핑이 바뀐 것이고, 그때는 위 거부의 **근거**를 다시 봐야 한다.
   */
  it('근거: IDNA 매핑이 zero-width 를 지워 두 설정값을 한 곳으로 보낸다', () => {
    expect(domainToASCII('exam\u200bple.com')).toBe('example.com')
    expect(domainToASCII('10.0.0.11\u200b')).toBe('10.0.0.11')
    expect(domainToASCII('exam\ufe0fple.com')).toBe('example.com')
    // 그리고 원시 문자열은 다르다 — 신뢰 저장소는 이것으로 키잉한다.
    expect('exam\u200bple.com').not.toBe('example.com')
  })
})

/**
 * **전송 루트가 `pathUnder` 와 같은 정규형 계약을 탄다** ([B-40] · 라운드83 실측).
 *
 * 같은 문자열 `/srv/app/../..` 가 `pathUnder` 로는 `CONFIG_INVALID`, `remoteRoots` 로는
 * **통과**했다. [B-31] 이 세운 "규칙과 인자가 같은 계약" 이 두 번째 표면에 적용되지
 * 않았다 — 전송 툴이 없던 때라 잊혔지만 `transfer` 는 **살아 있는 스키마 위에 있다.**
 *
 * ⚠ **`pathUnderIssue` 를 통째로 걸지 않는다 (소유자 결정 2026-09-19).** 그 함수에는
 * **allowlist 전용 의미론**이 섞여 있다:
 *
 *     p === '/'                 "모든 절대 경로가 auto-allow 가 된다" — 전송 루트는 그런 뜻이 아니다
 *     byteLength + 2 > 4096     매처가 자식을 요구해서 생기는 상한 — 전송에 매처가 없다
 *
 * 공유하는 것은 **경로 모양**뿐이다(절대 · 끝 슬래시 없음 · 정규형). 그래서 술어를
 * 복사하지 않고 `canonicalAbsPathIssue` 하나를 **양쪽이 부른다** — 복사했다면 아래
 * 「같은 사유」 단언이 드리프트에서 죽는다.
 */
describe('transfer.remoteRoots 가 정규형 계약을 탄다 (B-40)', () => {
  // `localRoot` 는 이 블록의 관심사가 아니다 — 플랫폼을 고정해 호스트와 무관하게 통과시킨다.
  const withRoots = (roots: string[]): unknown =>
    parseConfig({ ...minimal, transfer: { localRoot: '/out', remoteRoots: roots } }, 'posix')

  const SHAPE_BAD = ['/srv/app/../..', '/srv/app/..', '/srv//app', '/srv/app/.', '/srv/app/']

  it('오탐 가드 — 정상 루트는 통과한다. 이게 빨가면 아래는 전부 무의미하다', () => {
    const c = withRoots(['/srv/app', '/var/data']) as { transfer?: { remoteRoots: string[] } }
    expect(c.transfer?.remoteRoots).toEqual(['/srv/app', '/var/data'])
  })

  it.each(SHAPE_BAD)('비정규형 %s 를 거부한다', (bad) => {
    expect(() => withRoots([bad])).toThrow(SentinelError)
  })

  it('상대 경로를 거부한다', () => {
    expect(() => withRoots(['srv/app'])).toThrow(SentinelError)
  })

  it('NUL 을 담은 루트를 거부한다 — 와이어 정의역 밖이다', () => {
    expect(() => withRoots([`/srv/app${String.fromCharCode(0)}x`])).toThrow(SentinelError)
  })

  /**
   * **와이어 정의역은 두 팔이다 — 한쪽만 잠그면 나머지가 풀린다** (라운드84 Grok 발견).
   *
   * NUL 만 단언했더니 **서로게이트 팔을 지운 mutant 가 222건 초록인 채로 살았다**(실측).
   * `wireEncodableIssue` 호출을 `root.includes(NUL) ? … : undefined` 로 좁히면 고립
   * 서로게이트를 담은 루트가 **부팅을 통과한다.** `pathUnder` 쪽에는 이 단언이 있었고
   * 새 표면에만 없었다 — **계약을 옮길 때 테스트도 같이 옮겨야 한다.**
   *
   * ⚠ 서로게이트를 **이스케이프 표기로 쓰지 않는다** — 편집 경로에서 백슬래시가 한 겹
   * 삼켜지면 소스에 **실제 고립 서로게이트**가 박힌다(이 테스트를 쓰는 첫 시도가 바로
   * 그렇게 죽었다). `String.fromCharCode` 는 런타임 값이 같고 소스는 ASCII 로 남는다.
   */
  it('고립 서로게이트를 담은 루트를 거부한다 — 와이어 정의역의 나머지 절반이다', () => {
    expect(() => withRoots([`/srv/app/${String.fromCharCode(0xd800)}`])).toThrow(SentinelError)
  })

  /**
   * **기만 코드포인트도 부팅을 통과하지 못한다** (1-C 계획이 정한 것 4 · [B-129] 의 원칙).
   *
   * 전송 루트는 이제 **승인 화면에 간다** — 사람이 읽는 경로와 실제 경로가 갈리면 안 된다. 와이어 정의역(NUL ·
   * 고립 서로게이트)과 별개의 절이다: BiDi · zero-width 는 와이어를 **무사히 건넌다.** 보이지 않는 문자는
   * `String.fromCharCode` 로 만든다 — 그 줄은 ASCII 로 남는다.
   */
  it.each([
    ['RLO(BiDi)', 0x202e],
    ['ZWSP(zero-width)', 0x200b],
    ['LF', 0x0a],
    ['U+2028(줄 구분자)', 0x2028],
  ])('기만 코드포인트 %s 를 담은 루트를 거부한다', (_name, code) => {
    const bad = `/srv/app/a${String.fromCharCode(code)}b`
    expect(() => withRoots(['/srv/app', bad])).toThrow(SentinelError)
    const joined = issuesOf(
      { ...minimal, transfer: { localRoot: '/out', remoteRoots: ['/srv/app', bad] } },
      'posix',
    ).join('\n')
    expect(joined).toMatch(/transfer\.remoteRoots\.1: remoteRoots: .*제어문자/)
    expect(joined).not.toContain(String.fromCharCode(code))
  })

  it('한글 · 공백이 있는 루트는 통과한다 — 기만 거부의 오탐 가드', () => {
    const c = withRoots(['/srv/보고서 2026']) as { transfer?: { remoteRoots: string[] } }
    expect(c.transfer?.remoteRoots).toEqual(['/srv/보고서 2026'])
  })

  it('배열의 뒤쪽 원소도 본다 — 첫 원소만 보면 전수가 아니다', () => {
    expect(() => withRoots(['/srv/app', '/srv/app/../..'])).toThrow(SentinelError)
  })

  it('거부 사유가 그 원소를 가리킨다', () => {
    expect(
      issuesOf(
        {
          ...minimal,
          transfer: { localRoot: '/out', remoteRoots: ['/srv/app', '/srv/../..'] },
        },
        'posix',
      ).join('\n'),
    ).toMatch(/transfer\.remoteRoots\.1/)
  })

  /** 소유자 결정 (2026-09-19) — allowlist 전용 검사는 전송 루트에 걸지 않는다. */
  it('"/" 는 통과한다 — allowlist 의미론은 전송 루트의 계약이 아니다', () => {
    const c = withRoots(['/']) as { transfer?: { remoteRoots: string[] } }
    expect(c.transfer?.remoteRoots).toEqual(['/'])
  })

  /**
   * **어떤 요청도 담지 못하는 루트는 죽은 설정이다** (소유자 결정 2026-12-27 · B-162). 상한은 매처의 것(4096 바이트)이 아니라 요청
   * 경로의 것이다. 경계를 숫자로 적지 않고 **요청 쪽 판정에 물어서** 정한다 — 한쪽만 바뀌면 여기서 갈린다.
   */
  it.each([-3, -2, -1, 0, 1, 4000])('길이가 요청 상한 %i 인 루트 — 그 아래의 가장 짧은 요청이 통할 때만 받는다', (off) => {
    const root = `/${'a'.repeat(MAX_TRANSFER_PATH_CHARS + off - 1)}`
    const shortest = `${root}/b`
    expect(containingRemoteRoot(shortest, [root])).toBe(root)
    const usable = requestedRemoteIssue(shortest) === undefined
    expect(usable).toBe(off <= -2)
    const issues = issuesOf({ ...minimal, transfer: { localRoot: '/out', remoteRoots: ['/srv/app', root] } }, 'posix')
    expect(issues).toEqual(usable ? [] : [expect.stringMatching(/^transfer\.remoteRoots\.1: remoteRoots: 너무 길다/)])
    expect(issues.join()).not.toContain('aaaa')
  })

  it('길이는 바이트가 아니라 요청과 같은 단위로 센다', () => {
    const root = `/${'가'.repeat(MAX_TRANSFER_PATH_CHARS - 3)}`
    expect(requestedRemoteIssue(`${root}/b`)).toBeUndefined()
    expect(() => withRoots([root])).not.toThrow()
  })

  /** 글자 하나가 두 유닛이다. 코드포인트로 세면 요청이 전부 거부되는 루트가 뜬다. 여기서는 그 루트가 하나뿐이다. */
  it.each([[510, true], [511, false]])('기본 평면 밖의 글자 %i 개인 루트도 요청 쪽 판정과 같다', (n, usable) => {
    const root = `/${'😀'.repeat(n)}`
    expect([...root].length).toBeLessThan(MAX_TRANSFER_PATH_CHARS / 2 + 1)
    expect(requestedRemoteIssue(`${root}/b`) === undefined).toBe(usable)
    const issues = issuesOf({ ...minimal, transfer: { localRoot: '/out', remoteRoots: [root] } }, 'posix')
    expect(issues).toEqual(usable ? [] : [expect.stringMatching(/^transfer\.remoteRoots\.0: remoteRoots: 너무 길다/)])
  })

  /**
   * **술어는 복사하지 않고 호출한다.** 같은 모양 결함에 두 표면이 **같은 문장**을 내야
   * 한다 — 한쪽을 복사해 고치면 여기서 죽는다.
   */
  it.each(SHAPE_BAD)('%s 에 두 표면이 같은 사유를 낸다', (bad) => {
    expect(canonicalAbsPathIssue(bad)).toBe(pathUnderIssue(bad))
    expect(canonicalAbsPathIssue(bad)).toBeDefined()
  })

  /**
   * **부팅 표면(`remoteRoots`)과 요청 표면(`remotePath`)도 같은 문장을 낸다** — 둘이 `remotePathIssue` 하나를
   * 호출하기 때문이다(1-C 계획이 정한 것 4). 부팅 쪽 사유에는 `경로: remoteRoots: ` 접두가 붙는다.
   */
  it.each(SHAPE_BAD)('%s — 부팅 사유와 요청 사유(requestedRemoteIssue)가 같은 문장이다', (bad) => {
    expect(requestedRemoteIssue(bad)).toBeDefined()
    expect(
      issuesOf({ ...minimal, transfer: { localRoot: '/out', remoteRoots: [bad] } }, 'posix'),
    ).toEqual([`transfer.remoteRoots.0: remoteRoots: ${requestedRemoteIssue(bad) ?? ''}`])
  })

  it('공유 술어는 allowlist 전용 사유를 말하지 않는다', () => {
    expect(canonicalAbsPathIssue('/')).toBeUndefined()
    expect(canonicalAbsPathIssue(`/${'a'.repeat(5000)}`)).toBeUndefined()
  })

  it('pathUnder 계약은 그대로다 — "/" 는 여전히 anyOne 을 가리킨다', () => {
    expect(pathUnderIssue('/')).toMatch(/anyOne/)
  })
})

/**
 * **`transfer.localRoot` 는 부팅에서 플랫폼별 정규 절대 경로만 받는다** ([B-155] · 1-C 결정 3).
 *
 * `z.string().min(1)` 이면 `..` · 상대 경로가 전부 부팅을 통과한다 — 루트가 가리키는 곳이 프로세스를 띄운
 * 디렉터리에 달려 있게 된다. 판정은 **스키마 뒤 · 동결 전**에 `parseConfig` 가 한다(스키마는 모듈 상수라 플랫폼을
 * 못 받는다). 술어의 모양 시험은 `transfer-paths.test.ts` 가 갖고, 여기는 **배선**을 본다: 부팅이 실제로 이
 * 술어를 부르는가 · 거부가 `CONFIG_INVALID` 로 나오는가 · 플랫폼 인자가 정말 분기를 고르는가.
 */
describe('transfer.localRoot 부팅 판정 (B-155)', () => {
  const rawWith = (localRoot: string): unknown => ({
    ...minimal,
    transfer: { localRoot, remoteRoots: ['/srv'] },
  })

  it.each(['posix', 'win32'] as const)('%s — 상대 경로는 CONFIG_INVALID 이고 사유가 transfer.localRoot 를 가리킨다', (platform) => {
    let thrown: unknown
    try {
      parseConfig(rawWith('rel/x'), platform)
    } catch (e) {
      thrown = e
    }
    expect(thrown).toBeInstanceOf(SentinelError)
    expect((thrown as SentinelError).code).toBe('CONFIG_INVALID')
    const issues = ((thrown as SentinelError).detail as { issues?: string[] } | undefined)?.issues ?? []
    // 스키마 사유와 같은 모양(`경로: 문장`) 한 줄이다 — 경로 값은 싣지 않는다.
    expect(issues).toHaveLength(1)
    expect(issues[0]).toMatch(/^transfer\.localRoot: .+/)
    expect(issues[0]).not.toContain('rel/x')
  })

  it('플랫폼 인자가 분기를 고른다 — 한쪽의 정상 값은 다른 쪽에서 거부된다', () => {
    expect(() => parseConfig(rawWith('C:/w'), 'win32')).not.toThrow()
    expect(() => parseConfig(rawWith('C:/w'), 'posix')).toThrow(SentinelError)
    expect(() => parseConfig(rawWith('/out'), 'posix')).not.toThrow()
    expect(() => parseConfig(rawWith('/out'), 'win32')).toThrow(SentinelError)
  })

  it('넓이는 판정하지 않는다 — 루트 "/" 와 드라이브 루트는 통과한다 ([B-40] 과 같은 원칙)', () => {
    expect(() => parseConfig(rawWith('/'), 'posix')).not.toThrow()
    expect(() => parseConfig(rawWith('D:/'), 'win32')).not.toThrow()
  })

  it.each([
    ['posix', '/a/../b'],
    ['posix', '/a/'],
    ['posix', '//a'],
    ['win32', 'C:/a/../b'],
    ['win32', 'C:/a/'],
    ['win32', '//server/share'],
  ] as const)('%s — 비정규형 %s 를 거부한다', (platform, bad) => {
    expect(issuesOf(rawWith(bad), platform).join('\n')).toMatch(/^transfer\.localRoot: /)
  })

  /**
   * **영원히 자기 자신으로 풀리지 않는 win32 루트는 부팅에서 죽는다** (최종 검토 m4 · 후속 판정 F2). 끝 점 · 끝 공백 · 스트림(`:`) ·
   * 장치 이름 조각과 NTFS 가 금지하는 문자(`? * < > | "`)는 `realpathSync.native` 가 ENOENT 라(검토자 프로브 `probe-root-dead.mjs` ·
   * 수정 구현자 프로브 `b1-scope-probe.mjs`) 그 루트는 모든 전송을 전송 시점의
   * CONFIG_INVALID 로 실패시킨다 — 불변조건 9 가 말하는 조용히 죽은 설정이다. 술어의 표는 `transfer-paths.test.ts` 가 갖고
   * 여기는 배선을 본다.
   */
  it.each(['C:/w.', 'C:/w ', 'C:/w:s', 'C:/CON', 'C:/a/nul.txt', 'C:/w?', 'C:/a|b/c'])(
    'win32 — 풀리지 않는 루트 %j 는 부팅에서 CONFIG_INVALID',
    (bad) => {
      expect(issuesOf(rawWith(bad), 'win32').join('\n')).toMatch(/^transfer\.localRoot: /)
    },
  )

  it('기만 코드포인트를 담은 루트를 거부한다 — 사람이 읽는 표면으로 가는 설정이다', () => {
    const bidi = String.fromCharCode(0x202e)
    expect(issuesOf(rawWith(`/srv/x${bidi}`), 'posix').join('\n')).toMatch(/^transfer\.localRoot: .*제어문자/)
    expect(issuesOf(rawWith(`C:/w${bidi}`), 'win32').join('\n')).toMatch(/^transfer\.localRoot: .*제어문자/)
  })

  /**
   * **와이어 정의역도 부팅에서 거부한다** — 고립 서로게이트가 든 루트는 `fs` 가 U+FFFD 이름으로 바꿔 열어 적은 이름과
   * 갈린다(근거와 실측은 `transfer-paths.test.ts` 의 「근거: UTF-8 인코딩은 …」). 쓸 수 없는 루트는 죽은 설정이고
   * (불변조건 9: 조용히 죽은 설정보다 부팅 오류가 낫다) `remoteRoots` 는 같은 정의역을 이미 거부한다. 서로게이트는
   * `String.fromCharCode` 로 만든다.
   */
  it.each([
    ['posix', '/srv/x'],
    ['win32', 'C:/w'],
  ] as const)('%s — 고립 서로게이트를 담은 루트는 CONFIG_INVALID 이고 사유가 transfer.localRoot 를 가리킨다', (platform, base) => {
    for (const code of [0xd800, 0xdc00]) {
      const c = String.fromCharCode(code)
      let thrown: unknown
      try {
        parseConfig(rawWith(`${base}${c}`), platform)
      } catch (e) {
        thrown = e
      }
      expect(thrown, `${platform} U+${code.toString(16)}`).toBeInstanceOf(SentinelError)
      expect((thrown as SentinelError).code).toBe('CONFIG_INVALID')
      const issues = ((thrown as SentinelError).detail as { issues?: string[] } | undefined)?.issues ?? []
      expect(issues).toHaveLength(1)
      expect(issues[0]).toMatch(/^transfer\.localRoot: .*서로게이트/)
      expect(issues[0]).not.toContain(c)
    }
  })

  it('짝이 맞는 서로게이트(이모지)를 담은 루트는 통과한다 — 와이어 거부의 오탐 가드', () => {
    const emoji = String.fromCodePoint(0x1f600)
    expect(() => parseConfig(rawWith(`/srv/${emoji}`), 'posix')).not.toThrow()
    expect(() => parseConfig(rawWith(`C:/${emoji}`), 'win32')).not.toThrow()
  })

  it('transfer 절이 없으면 판정할 것이 없다 — 어느 플랫폼에서도 통과한다', () => {
    expect(() => parseConfig(minimal, 'posix')).not.toThrow()
    expect(() => parseConfig(minimal, 'win32')).not.toThrow()
  })

  it('판정을 통과한 설정은 여전히 깊이 동결돼 돌아온다 — 판정이 동결 앞에서 끝난다', () => {
    const c = parseConfig(rawWith('/out'), 'posix')
    expect(Object.isFrozen(c)).toBe(true)
    expect(Object.isFrozen(c.transfer)).toBe(true)
    expect(Object.isFrozen(c.transfer?.remoteRoots)).toBe(true)
  })

  /**
   * **platform 을 생략하면 호스트 플랫폼이다.** 서버 부팅(`server.ts`)은 한 인자로 `parseConfig` 를 부르므로 이 기본값이
   * 운영의 길이다. 호스트의 정상 값은 통과하고 다른 플랫폼의 정상 값은 거부된다 — 기본값이 한쪽으로 굳으면
   * 윈도우나 리눅스 한쪽에서 여기가 빨개진다.
   */
  it('platform 을 생략하면 호스트 플랫폼이다', () => {
    expect(HOST_PLATFORM).toBe(process.platform === 'win32' ? 'win32' : 'posix')
    const native = HOST_PLATFORM === 'win32' ? 'C:/w' : '/w'
    const foreign = HOST_PLATFORM === 'win32' ? '/w' : 'C:/w'
    expect(() => parseConfig(rawWith(native))).not.toThrow()
    expect(() => parseConfig(rawWith(foreign))).toThrow(SentinelError)
  })
})
