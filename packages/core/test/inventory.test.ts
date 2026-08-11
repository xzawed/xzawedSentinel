import { describe, expect, it } from 'vitest'
import { createFileInventory } from '../src/inventory/file-inventory.js'
import { localPrincipal } from '../src/principal.js'
import { parseConfig } from '../src/config/load.js'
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

  it('유니코드 NFC 로 정규화한다', () => {
    const c2 = parseConfig({
      tenantId: 'local',
      hosts: [{ id: 'café', hostname: 'h', user: 'u', auth: { kind: 'agent' } }],
      policy: { autoAllow: [] },
    })
    const i2 = createFileInventory(c2)
    expect(i2.resolve(p, 'café').config.hostname).toBe('h')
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
    expect(() => inv.resolve(p, 'web​1')).toThrow(SentinelError) // ZWSP
    expect(() => inv.resolve(p, 'web1﻿')).toThrow(SentinelError) // BOM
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
    ['', '빈 문자열'],
    ['\uD800', '고립 상위 서로게이트'],
    ['\uDFFF', '고립 하위 서로게이트'],
    ['a\0b', 'NUL'],
    ['x'.repeat(100_000), '초장문'],
    ['../../etc/passwd', '경로 탈출 모양'],
    ['__proto__', '프로토타입 키'],
    ['constructor', '생성자 키'],
    ['toString', '상속 메서드 이름'],
  ])('%s (%s) 은 SentinelError 로만 거부된다', (name) => {
    expect(() => inv.resolve(p, name)).toThrow(SentinelError)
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
  it('없는 호스트와 다른 테넌트가 같은 오류를 낸다 — 존재 여부를 흘리지 않는다', () => {
    const other = { tenantId: 'other', id: 'x', source: 'stdio-local' } as const
    const a = (() => {
      try {
        inv.resolve(other, 'web1')
      } catch (e) {
        return (e as SentinelError).code
      }
      return undefined
    })()
    const b = (() => {
      try {
        inv.resolve(p, 'no-such-host')
      } catch (e) {
        return (e as SentinelError).code
      }
      return undefined
    })()
    expect(a).toBe(b)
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

describe('localPrincipal', () => {
  it('tenantId 를 싣고 source 가 stdio-local 이다', () => {
    const q = localPrincipal('team-a')
    expect(q).toEqual({ tenantId: 'team-a', id: 'local', source: 'stdio-local' })
  })
})
