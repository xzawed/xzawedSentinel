import { describe, expect, it } from 'vitest'
import { SentinelError, type SentinelErrorCode } from '../src/errors.js'
import { posixQuote, quoteArgv } from '../src/wire/quote.js'
import { assemble } from '../src/wire/assemble.js'
import { parseConfig } from '../src/config/load.js'
import { createFileInventory } from '../src/inventory/file-inventory.js'
import { localPrincipal } from '../src/principal.js'

/**
 * **상황 → 오류 코드 매핑을 고정한다.**
 *
 * 3축 전수 검증의 meta-critic 이 실측했다: 테스트의 `toThrow` 48개가 **전부**
 * `toThrow(SentinelError)` 이고 오류 *코드*를 확인하는 단언이 0개다. 그래서
 * `SentinelError('UNQUOTABLE_ARG', 'argv 가 비어 있다')` 를 `'INVALID_ENV_KEY'` 로
 * 바꾸는 mutant 가 288개를 전부 통과했다.
 *
 * 코드는 장식이 아니다 — 스펙 §8 오류 표가 **코드별로** `securityEvent` 기록 여부와
 * 감사 등급을 가른다. 코드가 뒤바뀌면 감사가 다른 등급으로 남고, B단계의 승인 라우팅도
 * 갈린다. 그런데 게이트가 안 운다.
 *
 * 여기서는 개별 테스트를 48개 고치는 대신 **매핑 자체를 표로 고정**한다. 새 거부 경로가
 * 생기면 이 표에 한 줄을 더하는 것이 계약이다.
 */

const throwsWith = (fn: () => unknown): SentinelErrorCode => {
  try {
    fn()
  } catch (e) {
    if (!(e instanceof SentinelError)) {
      throw new Error(`SentinelError 가 아니다: ${String(e)}`)
    }
    return e.code
  }
  throw new Error('거부되지 않았다')
}

const minimal = {
  tenantId: 'local',
  hosts: [{ id: 'web1', hostname: 'h', user: 'u', auth: { kind: 'agent' } }],
  policy: { autoAllow: [] },
}

describe('상황 → 오류 코드 (스펙 §8)', () => {
  const CASES: ReadonlyArray<readonly [string, SentinelErrorCode, () => unknown]> = [
    // 인용기 — 와이어 정의역
    ['인자에 NUL', 'UNQUOTABLE_ARG', () => posixQuote('a\0b')],
    ['인자에 고립 서로게이트', 'UNQUOTABLE_ARG', () => posixQuote('\uD800')],
    ['argv 원소에 NUL', 'UNQUOTABLE_ARG', () => quoteArgv(['ls', 'a\0b'])],

    // assemble — 조립 정의역
    ['빈 argv', 'UNQUOTABLE_ARG', () => assemble({ kind: 'exec', argv: [] }, 'posix-sh')],
    [
      '빈 cwd',
      'UNQUOTABLE_ARG',
      () => assemble({ kind: 'exec', argv: ['ls'], cwd: '' }, 'posix-sh'),
    ],
    [
      '스크립트에 NUL',
      'UNQUOTABLE_ARG',
      () => assemble({ kind: 'shell', script: 'a\0b' }, 'posix-sh'),
    ],
    [
      '빈 env 객체',
      'INVALID_ENV_KEY',
      () => assemble({ kind: 'exec', argv: ['ls'], env: {} }, 'posix-sh'),
    ],
    [
      '잘못된 env 키',
      'INVALID_ENV_KEY',
      () => assemble({ kind: 'exec', argv: ['ls'], env: { '1A': 'v' } }, 'posix-sh'),
    ],
    [
      '미지원 셸 계열',
      'SHELL_FAMILY_UNSUPPORTED',
      () => assemble({ kind: 'exec', argv: ['ls'] }, 'powershell' as never),
    ],

    // 설정 — 부팅 게이트
    ['알 수 없는 최상위 키', 'CONFIG_INVALID', () => parseConfig({ ...minimal, x: 1 })],
    ['호스트 0개', 'CONFIG_INVALID', () => parseConfig({ ...minimal, hosts: [] })],
    ['경로 탈출 tenantId', 'CONFIG_INVALID', () => parseConfig({ ...minimal, tenantId: '../x' })],
    [
      '비밀번호 인증',
      'CONFIG_INVALID',
      () =>
        parseConfig({
          ...minimal,
          hosts: [{ ...minimal.hosts[0], auth: { kind: 'password', password: 'x' } }],
        }),
    ],

    // 인벤토리 — 해석
    [
      '미등록 호스트',
      'HOST_NOT_FOUND',
      () => createFileInventory(parseConfig(minimal)).resolve(localPrincipal('local'), 'nope'),
    ],
    [
      '다른 테넌트',
      'HOST_NOT_FOUND',
      () =>
        createFileInventory(parseConfig(minimal)).resolve(
          { tenantId: 'other', id: 'x', source: 'stdio-local' },
          'web1',
        ),
    ],
  ]

  it.each(CASES.map(([label, code, fn]) => [label, code, fn] as const))(
    '%s → %s',
    (_label, code, fn) => {
      expect(throwsWith(fn)).toBe(code)
    },
  )

  it('탐지기가 실제로 문다 — 코드가 다르면 실패한다 (자기 검사)', () => {
    expect(() => expect(throwsWith(() => posixQuote('a\0b'))).toBe('HOST_NOT_FOUND')).toThrow()
  })

  it('거부되지 않으면 실패한다 (자기 검사)', () => {
    expect(() => throwsWith(() => posixQuote('ok'))).toThrow('거부되지 않았다')
  })
})
