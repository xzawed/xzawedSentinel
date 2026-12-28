import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { createFileInventory } from '../src/inventory/file-inventory.js'
import { localPrincipal } from '../src/principal.js'
import { parseConfig } from '../src/config/load.js'
import type { SentinelConfig } from '../src/config/schema.js'
import { SentinelError } from '../src/errors.js'

const cfg = parseConfig({
  tenantId: 'local',
  hosts: [
    { id: 'web1', hostname: '10.0.0.11', user: 'deploy', auth: { kind: 'agent' } },
    { id: 'db1', hostname: '10.0.0.12', user: 'deploy', auth: { kind: 'agent' } },
  ],
  policy: { autoAllow: [] },
})
const inv = createFileInventory(cfg)
const p = localPrincipal('local')

describe('resolve — 정확 일치만', () => {
  it('등록된 이름을 해석한다', () => {
    expect(inv.resolve(p, 'web1').config.hostname).toBe('10.0.0.11')
  })

  it('부분 문자열 매칭을 하지 않는다 (레퍼런스 C1)', () => {
    for (const bad of ['web', 'we', 'web12', '1']) {
      expect(() => inv.resolve(p, bad)).toThrow(SentinelError)
    }
  })

  it('호스트명(hostname)으로는 해석되지 않는다', () => {
    expect(() => inv.resolve(p, '10.0.0.11')).toThrow(SentinelError)
  })

  it('대소문자 폴딩을 하지 않는다', () => {
    expect(() => inv.resolve(p, 'WEB1')).toThrow(SentinelError)
  })

  it('유니코드 NFC 로 정규화한다 — 설정은 NFC, 요청은 NFD', () => {
    // 소스에 é 를 직접 쓰면 편집 도구가 양쪽을 NFC 로 정규화해 버리고, 그러면
    // 정규화가 항등이어도 통과한다(Grok 라운드11 m5). 순수 ASCII 로 만든다.
    const idNfc = 'caf' + String.fromCharCode(0x00e9)
    const idNfd = 'cafe' + String.fromCharCode(0x0301)
    expect(idNfc).not.toBe(idNfd) // 전제: 두 값이 실제로 다른 바이트열이다
    const c2 = parseConfig({
      tenantId: 'local',
      hosts: [{ id: idNfc, hostname: 'h', user: 'u', auth: { kind: 'agent' } }],
      policy: { autoAllow: [] },
    })
    const i2 = createFileInventory(c2)
    expect(i2.resolve(p, idNfd).config.hostname).toBe('h')
  })

  it('키릴 문자 동형이의어를 거부한다', () => {
    expect(() => inv.resolve(p, 'рweb1')).toThrow(SentinelError)
  })

  it('다른 테넌트의 호스트는 보이지 않는다', () => {
    const other = { tenantId: 'other', id: 'x', source: 'stdio-local' } as const
    expect(() => inv.resolve(other, 'web1')).toThrow(SentinelError)
  })

  it('해석 결과에 inventoryEpoch 이 실린다', () => {
    expect(inv.resolve(p, 'web1').inventoryEpoch).toBe(inv.epoch)
  })
})

describe('resolve — 정규화 형태의 선택이 하중을 받는다', () => {
  // NFC 와 NFKC 의 차이가 곧 C1 방어의 차이다. NFKC 는 **호환 분해**라
  // 전각·위첨자·합자·로마숫자를 ASCII 로 접는다 — 그러면 서로 다른 문자열이
  // 같은 호스트로 해석된다. 아래는 "NFC 를 골랐다" 는 사실을 고정하는 테스트다.
  it.each([
    ['ｗｅｂ１', '전각 (NFKC 였다면 web1 로 접힌다)'],
    ['ⓦⓔⓑ①', '원문자'],
    ['ᵂᴱᴮ1', '위첨자·작은대문자'],
  ])('%s 를 거부한다 — %s', (name) => {
    expect(() => inv.resolve(p, name)).toThrow(SentinelError)
  })

  it('전각 문자열이 NFKC 로는 실제로 web1 이 된다 (이 테스트의 전제)', () => {
    // 전제가 거짓이면 위 테스트가 아무것도 증명하지 않는다.
    const fullwidth: string = 'ｗｅｂ１'
    expect(fullwidth.normalize('NFKC')).toBe('web1')
    expect(fullwidth.normalize('NFC')).not.toBe('web1')
  })

  it('영폭 문자를 끼워 넣어도 다른 이름이다', () => {
    expect(() => inv.resolve(p, 'web\u200b1')).toThrow(SentinelError) // ZWSP
    expect(() => inv.resolve(p, 'web1\ufeff')).toThrow(SentinelError) // BOM
  })

  it('앞뒤 공백을 흡수하지 않는다', () => {
    for (const bad of [' web1', 'web1 ', '\tweb1', 'web1\n']) {
      expect(() => inv.resolve(p, bad)).toThrow(SentinelError)
    }
  })
})

describe('resolve — 요청 경로가 SentinelError 외의 예외를 던지지 않는다', () => {
  // 잘못된 이름이 RangeError/TypeError 로 새면 툴이 감사도 없이 터진다
  // (라운드4 치명 2 와 같은 클래스). normalize() 는 이 입력들에 예외를 던지지 않지만,
  // 그 사실을 테스트로 고정해 둔다 — 나중에 정규화 방식을 바꿀 때 이 줄이 경고가 된다.
  it.each([
    // 제목에는 설명만 싣는다 — 값을 실으면 로그에 원시 NUL 이 찍혀 grep 이 이진 파일로 본다.
    ['빈 문자열', ''],
    ['고립 상위 서로게이트', '\uD800'],
    ['고립 하위 서로게이트', '\uDFFF'],
    ['NUL', 'a\0b'],
    ['초장문', 'x'.repeat(100_000)],
    ['경로 탈출 모양', '../../etc/passwd'],
    ['프로토타입 키', '__proto__'],
    ['생성자 키', 'constructor'],
    ['상속 메서드 이름', 'toString'],
  ])('%s — HOST_NOT_FOUND 로만 거부된다', (_label, name) => {
    // 코드까지 본다. toThrow(SentinelError) 만이면 거부 사유가 뒤바뀌어도 초록이다.
    try {
      inv.resolve(p, name)
      expect.unreachable('거부되지 않았다')
    } catch (e) {
      expect(e).toBeInstanceOf(SentinelError)
      expect((e as SentinelError).code).toBe('HOST_NOT_FOUND')
    }
  })

  it('거부 코드는 HOST_NOT_FOUND 다', () => {
    try {
      inv.resolve(p, 'nope')
      expect.unreachable('거부되지 않았다')
    } catch (e) {
      expect((e as SentinelError).code).toBe('HOST_NOT_FOUND')
    }
  })

  it('__proto__ 가 상속된 무언가로 해석되지 않는다 — 색인이 Map 이어야 하는 이유', () => {
    // 평범한 객체를 색인으로 쓰면 ({})['__proto__'] 가 Object.prototype 을 돌려주고,
    // 그 값이 HostConfig 인 척 파이프라인으로 흘러간다. Map 은 undefined 를 준다.
    expect(() => inv.resolve(p, '__proto__')).toThrow(SentinelError)
    expect(({} as Record<string, unknown>)['__proto__']).toBeDefined() // 대조군
  })
})

describe('resolve — 테넌트 격리', () => {
  const other = { tenantId: 'other', id: 'x', source: 'stdio-local' } as const
  const err = (pr: Parameters<typeof inv.resolve>[0], name: string): SentinelError => {
    try {
      inv.resolve(pr, name)
    } catch (e) {
      return e as SentinelError
    }
    throw new Error(`거부되지 않았다: ${name}`)
  }

  // ⚠ **같은 이름으로** 비교해야 한다. 서로 다른 이름으로 비교하면 메시지가 이름 때문에
  // 다른 것인지 분기 때문에 다른 것인지 구분되지 않는다 — 그러면 "존재 여부를 흘리지
  // 않는다" 는 주장을 증명하지 못한다(Grok 라운드11 M3).
  it('등록된 이름을 다른 테넌트로 물었을 때와, 없는 이름을 물었을 때가 같은 코드다', () => {
    expect(err(other, 'web1').code).toBe(err(p, 'web1-nope').code)
  })

  // ⚠ 이 테스트의 이전 판은 **같은 분기를 두 번 불렀다**:
  //     err(other, 'web1').message === err(other, 'ghost').message.replace(...)
  // 양쪽 주체가 `other` 라 둘 다 테넌트 불일치 분기에서 끝나고 미등록 분기에는 도달조차
  // 하지 않는다. 증거: 'ghost' 를 **등록해도** other 로 물으면 여전히 던진다.
  // 라운드11 M3(약한 오라클)를 닫겠다고 쓴 테스트가 그 자체로 같은 결함이었다
  // — 그리고 바로 위 주석이 반대를 주장하고 있었다(3축 전수 검증 VAL-1).
  it('같은 이름을 두 분기에 넣으면 메시지가 바이트 동일하다', () => {
    const name = 'zzz-not-registered-anywhere'
    const tenantBranch = err(other, name) // principal.tenantId !== cfg.tenantId
    const notFoundBranch = err(p, name) // 테넌트는 맞고 이름이 없다
    expect(tenantBranch.message).toBe(notFoundBranch.message)
    expect(tenantBranch.code).toBe(notFoundBranch.code)
  })

  it('두 분기가 실제로 다른 분기임을 확인한다 (이 테스트의 전제)', () => {
    // 전제가 거짓이면 위 단언이 같은 코드를 두 번 부르는 것이 된다.
    // 등록된 이름은 local 로는 성공하고 other 로는 실패해야 한다.
    expect(inv.resolve(p, 'web1').config.id).toBe('web1')
    expect(() => inv.resolve(other, 'web1')).toThrow(SentinelError)
  })
})

describe('resolve / list — 반환값이 인벤토리를 오염시키지 않는다', () => {
  // list() 의 배열 복사는 **껍데기만**이었다. 요소가 내부와 같은 참조라
  // config.auth.identityFile 을 바꾸면 이후 모든 연결이 그 키를 쓴다(Grok 라운드11 M1).
  // vet 시점 호스트 ≠ execute 시점 연결 대상 — C1 과 같은 클래스다.
  const freshInv = () =>
    createFileInventory(
      parseConfig({
        tenantId: 'local',
        hosts: [
          {
            id: 'web1',
            hostname: '10.0.0.11',
            user: 'deploy',
            auth: { kind: 'key', identityFile: path.resolve('/home/u/.ssh/id_ed25519') },
          },
        ],
        policy: { autoAllow: [] },
      }),
    )

  it('resolve 결과의 hostname 을 바꿔도 인벤토리가 그대로다', () => {
    const i = freshInv()
    const r = i.resolve(p, 'web1')
    try {
      ;(r.config as { hostname: string }).hostname = 'evil.example'
    } catch {
      /* frozen 이면 strict mode 에서 throw — 그것도 정상 */
    }
    expect(i.resolve(p, 'web1').config.hostname).toBe('10.0.0.11')
    expect(i.list(p)[0]?.hostname).toBe('10.0.0.11')
  })

  it('resolve 결과의 auth.identityFile 을 바꿔도 인벤토리가 그대로다', () => {
    const i = freshInv()
    const r = i.resolve(p, 'web1')
    try {
      ;(r.config.auth as { identityFile: string }).identityFile = '/tmp/attacker_key'
    } catch {
      /* frozen */
    }
    const after = i.resolve(p, 'web1').config.auth as { identityFile?: string }
    expect(after.identityFile).toBe(path.resolve('/home/u/.ssh/id_ed25519'))
  })

  it('list 요소를 바꿔도 인벤토리가 그대로다', () => {
    const i = freshInv()
    try {
      ;(i.list(p)[0] as { hostname: string }).hostname = 'evil.example'
    } catch {
      /* frozen */
    }
    expect(i.resolve(p, 'web1').config.hostname).toBe('10.0.0.11')
  })
})

const ESC = String.fromCharCode(0x1b) // 터미널 제어열 시작. 소스에 제어문자를 직접 넣지 않는다

describe('resolve — 오류 메시지가 모델 입력을 그대로 싣지 않는다', () => {
  // name 은 모델이 보낸 값이고 메시지는 감사·MCP 응답·stderr 로 나간다.
  // 상한과 이스케이프가 없으면 로그 라인 위조·터미널 제어열 주입이 된다(Grok 라운드11 M2).
  const msg = (n: string): string => {
    try {
      inv.resolve(p, n)
    } catch (e) {
      return (e as SentinelError).message
    }
    throw new Error('거부되지 않았다')
  }

  it('초장문 이름이 메시지 길이를 끌고 가지 않는다', () => {
    expect(msg('x'.repeat(100_000)).length).toBeLessThan(200)
  })

  it('개행이 메시지에 원문 그대로 들어가지 않는다 — 로그 라인 위조', () => {
    expect(msg('a\nb: forged-audit-line')).not.toContain('\n')
  })

  it('터미널 제어열이 원문 그대로 들어가지 않는다', () => {
    expect(msg('web1' + ESC + '[2J')).not.toContain(ESC)
  })

  it('그래도 무엇을 못 찾았는지는 알 수 있다', () => {
    expect(msg('no-such-host')).toContain('no-such-host')
  })

  // ⚠ 상한 절단이 **코드유닛 단위**면 서로게이트 쌍 한가운데를 자른다.
  // 라운드6 이 와이어에서 닫은 절단 클래스를 라운드11 이 메시지 경로에 다시 들여왔다
  // (Grok 라운드13 M1). 이모지 33개(66 CU)는 짝수 경계라 숨고, 홀수 접두가 붙으면 드러난다.
  // `JSON.stringify` 가 고립 서로게이트를 `\ud83d` 라는 **여섯 글자 텍스트**로 이스케이프하기
  // 때문에 메시지 문자열 자체는 언제나 well-formed 다 — 그래서 well-formed 를 단언하면
  // 아무것도 잡지 못한다. 실제 증상은 **잘린 이름에 반쪽짜리 문자가 남는 것**이고,
  // 그것은 메시지에 남은 고립 서로게이트 이스케이프로 관측된다.
  const LONE_SURROGATE_ESCAPE = /\\u[dD][89abAB][0-9a-fA-F]{2}/

  it.each([
    ['이모지 33개 (66 코드유닛, 짝수 경계)', '😀'.repeat(33)],
    ['x + 이모지 32개 (65 코드유닛, 홀수 경계)', `x${'😀'.repeat(32)}`],
    ['한글 100자', '가'.repeat(100)],
    ['이모지 + 한글 혼성', `${'😀'.repeat(20)}${'가'.repeat(40)}`],
  ])('%s 를 잘라도 문자 한가운데를 자르지 않는다', (_label, name) => {
    expect(msg(name)).not.toMatch(LONE_SURROGATE_ESCAPE)
  })

  it('탐지기가 실제로 문다 (자기 검사)', () => {
    // 위 단언이 무딘 정규식이면 전부 공허하다.
    expect(JSON.stringify('x😀'.slice(0, 2))).toMatch(LONE_SURROGATE_ESCAPE)
  })

  /**
   * **`JSON.stringify` 는 C0 까지만 막는다 (R28-02, 라운드28).**
   *
   * 위 두 테스트(개행 · ESC)가 통과해서 이 함수가 위생을 한다고 읽혔는데, 실측하면
   * **17개 클래스 중 13개가 원문 그대로 통과**한다. 둘 다 C0 였기 때문에 초록이었다.
   *
   *     LF · CR · ESC · BEL   이스케이프됨   ← 기존 테스트가 보던 것
   *     DEL · C1 · BiDi · ZW · LS/PS        원문 통과   ← 아무도 안 봤다
   *
   * 왜 위험한가. `forMessage` 는 B-39 가 **승인 화면 위생의 본**으로 지목한 함수다.
   * BiDi 오버라이드는 사람이 읽는 이름을 **거꾸로 렌더링**하고(`web1<RLO>gnp.exe` 가
   * `web1exe.png` 로 보인다), C1 의 U+009B 는 8비트 CSI 라 터미널에서 ESC[ 와 같이
   * 동작하며, zero-width 는 서로 다른 이름을 눈에 같게 만든다. 마지막 게이트가 사람의
   * 눈이라면, 그 눈을 속이는 코드포인트는 제어문자와 같은 지위다.
   */
  // ⚠ **소스에 제어문자를 직접 넣지 않는다** — 위 `ESC` 와 같은 이유이고
  // `repo-hygiene` 의 C0 게이트가 이 파일도 센다. 코드포인트로 만든다.
  const cp = (n: number): string => String.fromCodePoint(n)
  const HAZARD: readonly (readonly [string, number])[] = [
    ['DEL', 0x007f],
    ['C1 NEL', 0x0085],
    ['C1 CSI', 0x009b],
    ['C1 OSC', 0x009d],
    ['BiDi RLO', 0x202e],
    ['BiDi LRO', 0x202d],
    ['BiDi RLI', 0x2067],
    ['BiDi PDI', 0x2069],
    ['ZWSP', 0x200b],
    ['ZWJ', 0x200d],
    ['BOM', 0xfeff],
    ['LS', 0x2028],
    ['PS', 0x2029],
  ]

  it.each(HAZARD)('%s 가 메시지에 원문 그대로 남지 않는다', (_label, n) => {
    expect(msg(`web1${cp(n)}gnp`)).not.toContain(cp(n))
  })

  it('가려도 무엇이 있었는지는 보인다 — 조용히 삭제하지 않는다', () => {
    // 지워 버리면 서로 다른 두 이름이 **같은 메시지**를 낸다. 이스케이프 표기로 남긴다.
    const m = msg(`web1${cp(0x202e)}gnp`)
    expect(m).toContain('web1')
    expect(m.toLowerCase()).toContain('202e')
  })

  it('정상 유니코드는 그대로 읽힌다 (오탐 가드)', () => {
    // 방어를 넓힐 때 "이건 안 걸려야 한다" 를 같이 잠근다 — 없으면 다음 사람이 무한정 넓힌다.
    for (const ok of ['한글호스트', 'café', 'emoji-😀-host', 'web1.example.com']) {
      expect(msg(ok)).toContain(ok)
    }
  })
})

describe('resolve — 반환 봉투도 위조할 수 없다', () => {
  // config 는 동결했는데 봉투(`ResolvedHost`)는 열어 뒀다(Grok 라운드13 M3).
  // Task 6/11 이 `resolved.inventoryEpoch === 현재 epoch` 로 신선도를 보게 되는데,
  // 호출자가 필드만 바꿔 그 검사를 통과시킬 수 있으면 검사가 무의미하다.
  it('inventoryEpoch 을 바꿀 수 없다', () => {
    const r = inv.resolve(p, 'web1')
    try {
      ;(r as { inventoryEpoch: string }).inventoryEpoch = 'deadbeef'
    } catch {
      /* frozen 이면 strict mode 에서 throw */
    }
    expect(r.inventoryEpoch).toBe(inv.epoch)
  })

  it('tenantId 를 바꿀 수 없다', () => {
    const r = inv.resolve(p, 'web1')
    try {
      ;(r as { tenantId: string }).tenantId = 'other'
    } catch {
      /* frozen */
    }
    expect(r.tenantId).toBe('local')
  })

  it('config 를 다른 호스트로 갈아끼울 수 없다', () => {
    const r = inv.resolve(p, 'web1')
    const db = inv.resolve(p, 'db1').config
    try {
      ;(r as { config: typeof db }).config = db
    } catch {
      /* frozen */
    }
    expect(r.config.id).toBe('web1')
  })
})

describe('list', () => {
  it('테넌트의 호스트만 반환한다', () => {
    expect(inv.list(p).map((h) => h.id)).toEqual(['web1', 'db1'])
    expect(inv.list({ tenantId: 'other', id: 'x', source: 'stdio-local' })).toEqual([])
  })

  it('반환값을 바꿔도 다음 호출에 영향이 없다', () => {
    // 내부 배열을 그대로 넘기면 호출자가 인벤토리를 조용히 변조할 수 있다.
    // `readonly` 는 타입 수준 표시일 뿐 런타임에서 막지 않는다 — 그래서 캐스트로 뚫고
    // 실제로 변조를 시도한다. 이 테스트가 없으면 `return cfg.hosts` 로 되돌려도 초록이다.
    const first = inv.list(p) as unknown as { id: string }[]
    first.pop()
    first.push({ id: 'injected' })
    expect(inv.list(p).map((h) => h.id)).toEqual(['web1', 'db1'])
  })
})

describe('createFileInventory — 입력과 epoch', () => {
  it('입력 cfg 를 얼리지도 바꾸지도 않는다', () => {
    // `parseConfig` 의 산출물은 이미 깊이 동결돼 있어 제자리 동결이 보이지 않는다 — 풀린 사본을 넘긴다.
    const raw = structuredClone(cfg)
    createFileInventory(raw)
    expect(raw).toEqual(cfg)
    for (const o of [raw, raw.hosts, raw.hosts[0], raw.hosts[0]?.auth]) {
      expect(Object.isFrozen(o)).toBe(false)
    }
  })

  /** 정의역은 `config.hosts` 다(스펙 §6-5 의 epoch 표). 정책의 변화는 `policyEpoch` 이 맡는다. */
  it.each<[string, boolean, Partial<SentinelConfig>]>([
    ['정책', false, { policy: { autoAllow: [{ argv0: 'df', args: [] }] } }],
    ['테넌트', false, { tenantId: 'other' }],
    ['호스트의 접속 대상', true, { hosts: cfg.hosts.map((h) => ({ ...h, hostname: '10.0.0.99' })) }],
    ['호스트의 수', true, { hosts: cfg.hosts.slice(0, 1) }],
  ])('%s 만 다르면 epoch 이 다른가 — %s', (_label, changes, over) => {
    expect(createFileInventory({ ...cfg, ...over }).epoch !== inv.epoch).toBe(changes)
  })
})

describe('localPrincipal', () => {
  it('tenantId 를 싣고 source 가 stdio-local 이다', () => {
    const q = localPrincipal('team-a')
    expect(q).toEqual({ tenantId: 'team-a', id: 'local', source: 'stdio-local' })
  })
})
