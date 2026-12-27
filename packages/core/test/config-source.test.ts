import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { configPath, parseConfig } from '../src/config/load.js'
import { readConfigSource } from '../src/config/source.js'
import { splitWordWarnings } from '../src/policy/allowlist.js'
import { SentinelError } from '../src/errors.js'

/**
 * **파일에 적힌 것과 서버가 든 것이 갈리면 뜨지 않는다 (B-171 · B-197 · 불변조건 9).**
 *
 * 스키마는 이미 객체가 된 뒤를 본다. 그 앞에서 사라지는 것 — 겹친 키의 앞 값, U+FFFD 로 바뀐 글자 — 은 스키마가
 * 원리적으로 못 본다.
 */

const minimal = {
  tenantId: 'local',
  hosts: [{ id: 'web1', hostname: '10.0.0.11', user: 'deploy', auth: { kind: 'agent' } }],
  policy: { autoAllow: [{ argv0: 'uptime', args: [] }] },
}

const issuesFrom = (f: () => unknown): string[] => {
  try {
    f()
    return []
  } catch (e) {
    expect(e).toBeInstanceOf(SentinelError)
    expect((e as SentinelError).code).toBe('CONFIG_INVALID')
    return ((e as SentinelError).detail?.['issues'] as string[] | undefined) ?? ['(사유 없음)']
  }
}
const parsed = (over: object, platform?: 'posix' | 'win32'): string[] =>
  issuesFrom(() => parseConfig({ ...minimal, ...over }, platform))
const host = (over: object): object => ({ hosts: [{ ...minimal.hosts[0], ...over }] })

describe('readConfigSource — 원문에서 사라지는 것', () => {
  it('멀쩡한 원문은 JSON.parse 와 같다', () => {
    const text = JSON.stringify({ a: [{ b: '"a":1,{' }, { b: 2 }], c: { b: null }, 한글: '\\' }, null, 2)
    expect(readConfigSource(text)).toEqual(JSON.parse(text))
    expect(readConfigSource(Buffer.from(text))).toEqual(JSON.parse(text))
  })

  it.each([
    ['최상위', '{"policy":1,"policy":2}', 'policy'],
    ['호스트', '{"hosts":[{"id":"a"},{"user":"x","user":"y"}]}', 'hosts.1.user'],
    ['규칙', '{"policy":{"autoAllow":[{"argv0":"a","args":[{"arg":"-h","arg":"-x"}]}]}}', 'policy.autoAllow.0.args.0.arg'],
    ['이스케이프로 숨긴 이름', '{"user":1,"\\u0075ser":2}', 'user'],
    ['값에 괄호와 따옴표가 있어도', '{"a":"}\\"{","b":[[],{}],"a":1}', 'a'],
  ])('겹친 키를 경로와 함께 거부한다 — %s', (_n, text, where) => {
    const issues = issuesFrom(() => readConfigSource(text))
    expect(issues).toHaveLength(1)
    expect(issues[0]).toMatch(new RegExp(`^${where.replaceAll('.', '\\.')}: .*두 번`))
  })

  it('다른 객체의 같은 키는 겹친 것이 아니다', () => {
    expect(issuesFrom(() => readConfigSource('{"a":{"x":1},"b":{"x":1},"c":[{"x":1},{"x":1}]}'))).toEqual([])
  })

  it('값이 키 이름과 같아도 겹친 것이 아니다', () => {
    expect(issuesFrom(() => readConfigSource('{"id":"user","user":"id","x":["id","id"]}'))).toEqual([])
  })

  it('UTF-8 이 아니면 거부한다 — 글자가 바뀐 채 뜨지 않는다', () => {
    const cp949 = Buffer.concat([Buffer.from('{"a":"'), Buffer.from([0xc7, 0xd1]), Buffer.from('"}')])
    expect(issuesFrom(() => readConfigSource(cp949)).join()).toContain('UTF-8')
  })

  it('BOM 은 BOM 이라고 말한다', () => {
    const bom = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('{}')])
    expect(issuesFrom(() => readConfigSource(bom)).join()).toContain('BOM')
  })

  it('JSON 문법 오류도 CONFIG_INVALID 이고 파서의 말을 싣는다', () => {
    expect(issuesFrom(() => readConfigSource('{ not json')).join()).toMatch(/JSON/)
  })
})

describe('붙을 수 없는 이름', () => {
  const bad = [
    'deploy@10.0.0.21', '10.0.0.21:2222', 'ssh://10.0.0.21', '[::1]', ' 10.0.0.21', '10.0.0.21 ', 'a b', '*', 'db.*',
  ]
  it.each(bad)('hostname %j 를 거부한다', (hostname) => {
    expect(parsed(host({ hostname })).join()).toMatch(/^hosts\.0\.hostname: /)
  })
  it.each(bad)('remoteHost %j 를 거부한다', (remoteHost) => {
    const tunnels = { allowOpen: [{ hostId: 'web1', remoteHost, remotePort: 1 }] }
    expect(parsed({ tunnels }).join()).toMatch(/^tunnels\.allowOpen\.0\.remoteHost: /)
  })
  it.each(['10.0.0.21', 'db1', 'db_1.internal', 'xn--e1afmkfd.example', '::1', 'fe80::1%eth0', 'localhost', 'EXAMPLE.com.'])(
    '%j 는 받는다 (오탐 가드)',
    (name) => {
      expect(parsed(host({ hostname: name }))).toEqual([])
      expect(parsed({ tunnels: { allowOpen: [{ hostId: 'web1', remoteHost: name, remotePort: 1 }] } })).toEqual([])
    },
  )
  it.each([' ', ' deploy', 'deploy '])('user %j 를 거부한다', (user) => {
    expect(parsed(host({ user })).join()).toMatch(/^hosts\.0\.user: /)
  })
  it.each(['deploy', 'CORP\\deploy', 'deploy@corp.example', 'first last'])('user %j 는 받는다', (user) => {
    expect(parsed(host({ user }))).toEqual([])
  })
})

describe('identityFile 은 절대 경로다', () => {
  const at = (identityFile: string, platform: 'posix' | 'win32'): string =>
    parsed(host({ auth: { kind: 'key', identityFile } }), platform).join()
  it.each(['~/.ssh/id_ed25519', 'keys/id', './id'])('%s 를 거부하고 까닭을 말한다', (f) => {
    for (const p of ['posix', 'win32'] as const) expect(at(f, p)).toMatch(/^hosts\.0\.auth\.identityFile: .*절대 경로/)
  })
  it('각 플랫폼의 절대 경로는 받는다', () => {
    expect(at('/keys/id', 'posix')).toBe('')
    expect(at('C:\\keys\\id', 'win32')).toBe('')
    expect(at('C:/keys/id', 'win32')).toBe('')
    expect(at('//server/share/id', 'win32')).toBe('')
    expect(at('C:\\keys\\id', 'posix')).not.toBe('')
  })

  /** 천장은 `..` 를 글자로 접어 지킬 자리를 정하고 키는 쓴 그대로 읽는다. 앞의 조각이 링크면 둘이 다른 파일이다(B-162). */
  it.each<[string, readonly ('posix' | 'win32')[]]>([
    ['/keys/link/../id', ['posix']],
    ['/keys/..', ['posix']],
    ['/../keys/id', ['posix']],
    ['C:/keys/../id', ['win32']],
    ['C:\\keys\\..\\id', ['win32']],
    ['C:/keys\\../id', ['win32']],
    ['C:\\..', ['win32']],
    ['//server/share/a/../id', ['posix', 'win32']],
  ])('`..` 조각이 있는 %s 를 거부하고 까닭을 말한다', (f, platforms) => {
    for (const p of platforms) expect(at(f, p)).toMatch(/^hosts\.0\.auth\.identityFile: "\.\."/)
  })
  it('이름의 일부인 점은 받는다 (오탐 가드)', () => {
    for (const f of ['/keys/a..b', '/..keys/id', '/keys../id..', '/keys/...', '/k/a\\..\\b']) expect(at(f, 'posix'), f).toBe('')
    for (const f of ['C:\\keys\\a..b', 'C:\\..keys\\id', 'C:/keys/...']) expect(at(f, 'win32'), f).toBe('')
  })
  it('뒤의 호스트도 보고, 호스트마다 자리를 말한다', () => {
    const key = (id: string, identityFile: string) => ({ ...(host({ id }) as { hosts: object[] }).hosts[0], auth: { kind: 'key', identityFile } })
    const issues = parsed({ hosts: [key('a', '/k/../id'), key('b', '/k/id'), key('c', 'k/id'), key('d', '/k/..')] }, 'posix')
    expect(issues.map((i) => i.slice(0, 7))).toEqual(['hosts.0', 'hosts.2', 'hosts.3'])
  })
})

/** 위 규칙의 근거다. 커널은 링크를 따른 뒤에 `..` 를 풀고 `path.resolve` 는 글자로 접는다. Windows 는 둘 다 글자로 접는다. */
it('근거: 링크 뒤의 `..` 는 POSIX 에서 쓴 그대로 읽는 파일과 접은 파일이 다르다', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'sentinel-dotdot-'))
  try {
    mkdirSync(path.join(dir, 'far', 'inner'), { recursive: true })
    mkdirSync(path.join(dir, 'near'))
    for (const d of ['far', 'near']) writeFileSync(path.join(dir, d, 'id'), d)
    symlinkSync(path.join(dir, 'far', 'inner'), path.join(dir, 'near', 'link'), 'junction')
    const written = `${dir}/near/link/../id`
    expect(readFileSync(path.resolve(written), 'utf8')).toBe('near')
    expect(readFileSync(written, 'utf8')).toBe(process.platform === 'win32' ? 'near' : 'far')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

/** 드라이브가 없는 Windows 경로는 서버를 띄운 드라이브에 따라 다른 파일이다(라운드121). */
describe('Windows 의 드라이브 없는 경로는 절대 경로가 아니다', () => {
  it.each(['/keys/id', '\\keys\\id', 'C:id'])('%s', (p) => {
    const auth = { kind: 'key', identityFile: p }
    expect(parsed(host({ auth }), 'win32').join()).toMatch(/^hosts\.0\.auth\.identityFile: .*드라이브/)
    expect(issuesFrom(() => configPath({}, p, 'win32'))).toHaveLength(1)
  })
})

describe('configPath — 홈이 비면 현재 폴더를 읽지 않는다', () => {
  it.each(['', '.', 'home/u'])('홈이 %j 이면 거부한다', (home) => {
    expect(issuesFrom(() => configPath({}, home)).join()).toContain('SENTINEL_SSH_CONFIG')
  })
  it('설정 경로를 직접 주면 홈을 보지 않는다', () => {
    expect(configPath({ SENTINEL_SSH_CONFIG: '/etc/x.json' }, '')).toBe('/etc/x.json')
  })
})

describe('인자 규칙의 오타는 네 가지를 알려 준다', () => {
  it.each([{ argPatern: 'x' }, { arg: 'a', anyOne: true }, 'x', {}])('%j', (rule) => {
    const issues = parsed({ policy: { autoAllow: [{ argv0: 'a', args: [rule] }] } })
    expect(issues.join()).toMatch(/^policy\.autoAllow\.0\.args\.0: .*arg.*argPattern.*pathUnder.*anyOne/)
  })
})

describe('splitWordWarnings — 명령 줄을 한 칸에 적은 규칙', () => {
  const rule = (argv0: string, ...args: string[]) => ({ argv0, args: args.map((arg) => ({ arg })) })
  it.each([
    [rule('df -h'), 'df -h'],
    [rule('df ', '-h'), 'df '],
    [rule('tail', '-n 100'), '-n 100'],
    [rule('ps', '--sort -rss'), '--sort -rss'],
  ])('%j 를 경고한다', (r, shown) => {
    const w = splitWordWarnings([r])
    expect(w).toHaveLength(1)
    expect(w[0]).toContain(JSON.stringify(shown))
  })
  it.each([rule('df', '-h'), rule('grep', 'a b'), rule('date', '+%F %T'), rule('git', '--format=%h %s')])(
    '%j 는 경고하지 않는다',
    (r) => expect(splitWordWarnings([r])).toEqual([]),
  )
})
