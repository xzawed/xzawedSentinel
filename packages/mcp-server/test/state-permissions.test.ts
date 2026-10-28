import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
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
})

describe('stateFileWarnings — 판정 함수에 무엇을 넘기는가 (B-152)', () => {
  it('대상은 스펙 §6-3 의 상태 파일 셋이다 — 설정 파일이 아니다', () => {
    const seen: string[] = []
    stateFileWarnings(ENV, '/home/me', 'local', fakeFs({ statMode: (p) => (seen.push(p), undefined) }))
    const dir = stateDirOf(ENV, '/home/me')
    expect(seen).toEqual([
      path.join(dir, 'local.json'),
      path.join(dir, 'audit', 'local.jsonl'),
      path.join(dir, 'audit', 'local.anchor.json'),
    ])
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
    expect(stateFileWarnings({}, '/home/me', 'local', fakeFs({ platform: 'win32', resolve }))).toEqual([])
  })
})

describe('realStateFs — 진짜 파일시스템 (B-152)', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'sentinel-statefs-'))
  afterAll(() => rmSync(dir, { recursive: true, force: true }))

  it('statMode — 없는 파일은 undefined 다(던지지 않는다)', () => {
    expect(realStateFs.statMode(path.join(dir, 'nope.json'))).toBeUndefined()
    writeFileSync(path.join(dir, 'yes.json'), '[]')
    expect(typeof realStateFs.statMode(path.join(dir, 'yes.json'))).toBe('number')
  })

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
