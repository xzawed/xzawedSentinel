import { describe, expect, it } from 'vitest'
import { canonicalJson, configPath, epochOf, parseConfig } from '../src/config/load.js'
import { SentinelError } from '../src/errors.js'

const minimal = {
  tenantId: 'local',
  hosts: [{ id: 'web1', hostname: '10.0.0.11', user: 'deploy', auth: { kind: 'agent' } }],
  policy: { autoAllow: [{ argv0: 'uptime', args: [] }] },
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
    expect(slash(configPath({}, '/home/u'))).toBe('/home/u/.sentinel-ssh/config.json')
  })

  it('Windows 홈에서도 같은 구조', () => {
    expect(slash(configPath({}, 'C:/Users/x'))).toBe('C:/Users/x/.sentinel-ssh/config.json')
  })

  it('빈 문자열 환경변수는 미설정으로 본다 — 폴백이 아니라 오설정 방지', () => {
    expect(slash(configPath({ SENTINEL_SSH_CONFIG: '' }, '/home/u'))).toBe(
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

  it('중첩된 알 수 없는 키도 거부한다', () => {
    const bad = { ...minimal, hosts: [{ ...minimal.hosts[0], extra: 1 }] }
    expect(() => parseConfig(bad)).toThrow(SentinelError)
  })

  it('pathUnder 는 절대 경로여야 한다', () => {
    const bad = {
      ...minimal,
      policy: { autoAllow: [{ argv0: 'tail', args: [{ pathUnder: 'var/log' }] }] },
    }
    expect(() => parseConfig(bad)).toThrow(SentinelError)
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
    const c = parseConfig({ ...minimal, transfer: { localRoot: 'C:/w', remoteRoots: ['/srv'] } })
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

  /**
   * 거부 **사유**까지 본다.
   *
   * 위 거부 테스트들은 전부 `toThrow(SentinelError)` 라 통과 조건이 "어떤 SentinelError 든
   * 던진다" 이다. 그러면 **거부 이유가 뒤바뀌어도 초록**이다 — 예컨대 스키마가 실수로
   * `pathUnder` 를 전부 거부하게 되어도 "절대 경로여야 한다" 테스트는 여전히 통과한다
   * (Grok 라운드10 m2). `issues` 경로를 단언해 그 스왑을 잡는다.
   */
  const issuesOf = (raw: unknown): string[] => {
    try {
      parseConfig(raw)
      return []
    } catch (e) {
      const d = (e as SentinelError).detail as { issues?: string[] } | undefined
      return d?.issues ?? []
    }
  }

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
  // trust/<tenantId>.json · audit/<tenantId>.jsonl 의 조각이 된다. 제한이 없으면
  // 상태 파일이 의도한 디렉터리 밖에 쓰인다. 실측:
  //   "../evil"              → ~/.sentinel-ssh/evil.json        (trust 밖)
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
  ])('%s 를 거부한다 (%s)', (bad) => {
    expect(() => parseConfig({ ...minimal, tenantId: bad })).toThrow(SentinelError)
  })

  it.each(['local', 'team-a', 'Team_A.1', 'a', 'a'.repeat(64)])('%s 는 받는다', (ok) => {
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
