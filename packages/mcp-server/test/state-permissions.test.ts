import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { checkStatePermissions } from '@sentinel-ssh/core'
import { realStateFs, stateDirOf, stateFileWarnings, type StateFs } from '../src/state-permissions.js'

/**
 * **B-152 — 스펙 §6-3 · §9-8 이 약속한 상태 파일 경고.**
 *
 * 판정 함수(`checkStatePermissions`)는 시험되고 있었지만 부팅이 부르지 않았다. 여기서는
 * 그 함수에 **무엇을 넘기는가**(어느 파일 · 어느 플랫폼 · 없는 파일을 어떻게)를 본다.
 * 경로는 POSIX 표기로 준다 — 판정 함수가 Windows 판정을 `path.win32` 로 하므로, 그래야
 * 리눅스 CI 와 Windows 호스트에서 같은 것을 잰다.
 */
const ENV = { SENTINEL_SSH_CONFIG: '/work/my.json' }
const TRUST = path.join(stateDirOf(ENV, '/home/me'), 'local.json')

const fakeFs = (over: Partial<StateFs> & { modes?: Record<string, number> } = {}): StateFs => ({
  platform: over.platform ?? 'linux',
  statMode: over.statMode ?? ((p) => over.modes?.[p]),
  resolve: over.resolve ?? ((p) => p),
  readdir: over.readdir ?? (() => []),
})

describe('stateFileWarnings — 판정 함수에 무엇을 넘기는가 (B-152)', () => {
  it('대상은 상태 디렉터리 둘과 스펙 §6-3 의 상태 파일 셋이다 — 설정 파일이 아니다', () => {
    const seen: string[] = []
    stateFileWarnings(ENV, '/home/me', 'local', fakeFs({ statMode: (p) => (seen.push(p), undefined) }))
    const dir = stateDirOf(ENV, '/home/me')
    expect(seen).toEqual([
      dir,
      path.join(dir, 'audit'),
      path.join(dir, 'local.json'),
      path.join(dir, 'audit', 'local.anchor.json'),
      path.join(dir, 'audit', 'local.jsonl'),
    ])
  })

  /** 감사와 신뢰 저장소의 보증은 «서비스 계정만 쓸 수 있다» 위에 선다(GOVERNANCE §2-1). 파일이 0600 이어도 디렉터리에 쓸 수 있으면 갈아 끼운다. */
  it.each([
    ['state', 0o40775],
    ['state', 0o40757],
    [path.join('state', 'audit'), 0o40720],
    ['state', 0o41777],
  ])('POSIX — 남이 쓸 수 있는 %s 디렉터리(%o)를 경고한다 (B-198)', (which, mode) => {
    const at = path.join(path.dirname(ENV.SENTINEL_SSH_CONFIG), which)
    const w = stateFileWarnings(ENV, '/home/me', 'local', fakeFs({ modes: { [at]: mode } }))
    expect(w).toHaveLength(1)
    expect(w[0]).toContain(`${at} (mode ${(mode & 0o7777).toString(8)})`)
    expect(w[0]).toContain('chmod go-w')
  })

  it('읽히기만 하는 디렉터리와 Windows 의 디렉터리는 조용하다 (오탐 가드)', () => {
    const dir = stateDirOf(ENV, '/home/me')
    expect(stateFileWarnings(ENV, '/home/me', 'local', fakeFs({ modes: { [dir]: 0o40755 } }))).toEqual([])
    expect(stateFileWarnings(ENV, '/work', 'local', fakeFs({ platform: 'win32', modes: { [dir]: 0o40777 } }))).toEqual([])
  })

  it('회전한 감사 조각도 전부 본다 — 다른 테넌트의 것은 아니다 (B-175)', () => {
    const audit = path.join(stateDirOf(ENV, '/home/me'), 'audit')
    const loose = path.join(audit, 'local+3.jsonl')
    const seen: string[] = []
    const w = stateFileWarnings(ENV, '/home/me', 'local', fakeFs({
      readdir: (p) => (p === audit ? ['local.jsonl', 'local+2.jsonl', 'local+3.jsonl', 'other+2.jsonl', 'local.anchor.json'] : []),
      statMode: (p) => (seen.push(p), p === loose ? 0o100640 : p.endsWith('.jsonl') ? 0o100600 : undefined),
    }))
    expect(seen.filter((p) => p.includes('+'))).toEqual([path.join(audit, 'local+2.jsonl'), loose])
    expect(w).toHaveLength(1)
    expect(w[0]).toContain('local+3.jsonl')
  })

  it('옮겨 둔 첫 조각의 이름으로 경고하지 않는다 — Windows 는 없는 파일도 본다 (B-175)', () => {
    const w = stateFileWarnings(ENV, '/home/me', 'local', fakeFs({ platform: 'win32', readdir: () => ['local+2.jsonl', 'local.anchor.json'] }))
    expect(w.filter((m) => m.includes('local+2.jsonl'))).toHaveLength(1)
    expect(w.filter((m) => m.includes('local.jsonl'))).toEqual([])
  })

  it('POSIX — 느슨한 모드는 판정 함수의 문안 그대로 경고한다', () => {
    const w = stateFileWarnings(ENV, '/home/me', 'local', fakeFs({ modes: { [TRUST]: 0o100644 } }))
    const expected = checkStatePermissions(TRUST, { platform: 'linux', home: '/home/me', mode: 0o100644 })
    expect(expected, '전제: 판정 함수가 0644 를 경고한다').toBeDefined()
    expect(w).toEqual([expected?.message])
    expect(w.join('')).toContain('chmod 600')
  })

  it('POSIX — 0600 이면 조용하다 (오탐 가드)', () => {
    expect(stateFileWarnings(ENV, '/home/me', 'local', fakeFs({ modes: { [TRUST]: 0o100600 } }))).toEqual([])
  })

  it('POSIX — 없는 파일은 건너뛴다: 첫 부팅은 경고도 실패도 아니다', () => {
    expect(stateFileWarnings(ENV, '/home/me', 'local', fakeFs())).toEqual([])
  })

  it('Windows — 경로로 판정하므로 없는 파일도 본다: 첫 부팅부터 프로필 밖을 경고한다', () => {
    const w = stateFileWarnings(ENV, '/home/me', 'local', fakeFs({ platform: 'win32' }))
    expect(w).toHaveLength(3)
    expect(w.every((m) => m.includes('프로필 밖'))).toBe(true)
  })

  it('Windows — 프로필 아래면 조용하다 (오탐 가드)', () => {
    expect(stateFileWarnings(ENV, '/work', 'local', fakeFs({ platform: 'win32' }))).toEqual([])
  })

  /**
   * **홈과 파일을 같은 방식으로 정규화한다.** 홈이 심링크(정션)면 파일의 실경로는 홈의 실경로
   * 아래에 있다 — 파일만 풀고 홈을 안 풀면 같은 자리를 "프로필 밖" 으로 오진한다. 가짜 `resolve`
   * 가 `/home/me` 를 `/real/me` 로 옮긴다(구분자는 호스트마다 달라 둘 다 받는다).
   */
  it('Windows — 홈과 파일을 같은 방식으로 푼다: 한쪽만 풀면 가짜 경고가 난다', () => {
    const resolve = (p: string): string => p.replace(/^[\\/]home[\\/]me/, '/real/me')
    expect(stateFileWarnings({}, path.resolve('/home/me'), 'local', fakeFs({ platform: 'win32', resolve }))).toEqual([])
  })
})

describe('realStateFs — 진짜 파일시스템 (B-152)', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'sentinel-statefs-'))
  afterAll(() => rmSync(dir, { recursive: true, force: true }))

  it('readdir — 없는 디렉터리는 비어 있다(던지지 않는다)', () => {
    expect(realStateFs.readdir(path.join(dir, 'nope'))).toEqual([])
    expect(realStateFs.readdir(path.dirname(dir))).toContain(path.basename(dir))
  })

  it('statMode — 없는 파일은 undefined 다(던지지 않는다)', () => {
    expect(realStateFs.statMode(path.join(dir, 'nope.json'))).toBeUndefined()
    writeFileSync(path.join(dir, 'yes.json'), '[]')
    expect(typeof realStateFs.statMode(path.join(dir, 'yes.json'))).toBe('number')
  })

  /**
   * **점검은 어떤 stat 실패에서도 던지지 않는다 (라운드95 B152-4).** 던지면 `main` 이
   * `reportBootFailure` 로 종료한다 — 경고가 부팅 실패로 바뀐다. 없는 파일(ENOENT)만 시험하면
   * catch 를 ENOENT 로 좁힌 변이가 산다. 심링크 고리(ELOOP)는 root 로 돌아도 재현된다.
   */
  it.skipIf(process.platform === 'win32')('statMode · resolve — 심링크 고리(ELOOP)에서도 던지지 않는다', () => {
    const a = path.join(dir, 'loop-a')
    const b = path.join(dir, 'loop-b')
    symlinkSync(b, a)
    symlinkSync(a, b)
    expect(realStateFs.statMode(path.join(a, 'local.json'))).toBeUndefined()
    expect(() => realStateFs.resolve(path.join(a, 'local.json'))).not.toThrow()
    expect(() => stateFileWarnings({ SENTINEL_SSH_CONFIG: path.join(a, 'config.json') }, dir, 'local')).not.toThrow()
  })

  /**
   * **8.3 짧은 이름과 긴 이름은 같은 자리다 (라운드95 B152-1).** JS `realpathSync` 는
   * `C:\PROGRA~1` 을 그대로 두고 native 는 `C:\Program Files` 로 펼친다 — 홈과 파일이 다른 표기로
   * 오면 같은 디렉터리를 "프로필 밖" 으로 오진한다. 짧은 이름이 꺼진 볼륨에서는 잴 것이 없다.
   */
  it.runIf(process.platform === 'win32' && existsSync('C:\\PROGRA~1'))(
    'resolve — 8.3 짧은 이름을 긴 이름으로 푼다 (Windows)',
    () => {
      expect(realStateFs.resolve('C:\\PROGRA~1\\sentinel\\state\\local.json')).toBe(
        realStateFs.resolve('C:\\Program Files\\sentinel\\state\\local.json'),
      )
    },
  )

  it('resolve — 없는 경로는 가장 가까운 실재 조상을 풀고 나머지를 붙인다', () => {
    expect(realStateFs.resolve(path.join(dir, 'state', 'audit', 'local.jsonl'))).toBe(
      path.join(realpathSync(dir), 'state', 'audit', 'local.jsonl'),
    )
  })

  // 심링크가 없는 디렉터리에서는 "그대로 돌려준다" mutant 와 구별되지 않는다 — 실제로 풀어야
  // 하는 경로를 준다. Windows 는 심링크에 권한이 필요해 POSIX(CI)에서 잰다.
  it.skipIf(process.platform === 'win32')('resolve — 심링크를 푼다: 없는 꼬리는 실경로 뒤에 붙는다', () => {
    const real = path.join(dir, 'real-home')
    const link = path.join(dir, 'link-home')
    mkdirSync(real, { recursive: true })
    symlinkSync(real, link)
    expect(realStateFs.resolve(path.join(link, 'state', 'local.json'))).toBe(
      path.join(realpathSync(real), 'state', 'local.json'),
    )
  })

  it.skipIf(process.platform === 'win32')('POSIX 실물 — 0644 상태 파일을 경고한다', () => {
    const cfg = path.join(dir, 'real', 'config.json')
    mkdirSync(path.join(dir, 'real', 'state'), { recursive: true })
    const trust = path.join(dir, 'real', 'state', 'local.json')
    writeFileSync(trust, '[]')
    chmodSync(trust, 0o644)
    const w = stateFileWarnings({ SENTINEL_SSH_CONFIG: cfg }, dir, 'local')
    expect(w).toHaveLength(1)
    expect(w[0]).toContain('chmod 600')
  })
})
