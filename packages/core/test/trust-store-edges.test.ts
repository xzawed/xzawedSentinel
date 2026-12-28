import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { trustLock } from '../src/audit/lock.js'
import type { SentinelError } from '../src/errors.js'
import { createFileTrustStore, createMemoryTrustStore, type HostKeyStore, type TrustEntry } from '../src/ssh/trust-store.js'

/**
 * **신뢰 저장소의 가장자리 (B-198).** 겹친 등록 · 잠깐 읽히는 파일 · 모양만 다른 base64.
 *
 * 프로세스가 둘이어야 보이는 것은 빌드된 `dist` 로 본다(`npm run check` 는 시험 전에 빌드한다).
 */
const LOCK_DIST = pathToFileURL(path.resolve(import.meta.dirname, '../dist/audit/lock.js')).href
const DIST = pathToFileURL(path.resolve(import.meta.dirname, '../dist/index.js')).href

let dir: string
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sentinel-trust-edge-'))
})
afterEach(() => {
  vi.restoreAllMocks()
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
})

const entry = (hostId: string, blob: string): TrustEntry => ({
  hostId,
  hostname: 'h.example',
  port: 22,
  keyType: 'ssh-ed25519',
  keyBlobBase64: blob,
  addedAt: 'a',
  addedBy: 'b',
})
const KEY = Buffer.from([1, 2, 3, 4])
const SAME = KEY.toString('base64')
/** 같은 바이트의 다른 표기 — 채움을 떼거나 줄을 접은 것. 손으로 옮겨 적으면 생긴다. */
const SHAPES = [SAME.replace(/=+$/u, ''), `${SAME.slice(0, 4)}\n${SAME.slice(4)}`]
const OTHER = Buffer.from([1, 2, 3, 5]).toString('base64')

const both: [string, () => HostKeyStore][] = [
  ['memory', () => createMemoryTrustStore()],
  ['file', () => createFileTrustStore(dir)],
]

describe('겹친 등록', () => {
  it('프로세스 셋이 함께 등록해도 하나도 사라지지 않는다', async () => {
    const N = 15
    const script = (who: string): string => `
      import { createFileTrustStore } from ${JSON.stringify(DIST)}
      import { trustLock } from ${JSON.stringify(LOCK_DIST)}
      const s = createFileTrustStore(${JSON.stringify(dir)}, trustLock(20_000))
      for (let i = 0; i < ${String(N)}; i++) s.put('local', { hostId: '${who}' + i, hostname: 'h', port: 22, keyType: 'x', keyBlobBase64: 'AAAA', addedAt: 'a', addedBy: 'b' })`
    const ends = ['a', 'b', 'c'].map(
      (who) =>
        new Promise<string>((r) => {
          const p = spawn(process.execPath, ['--input-type=module', '-e', script(who)], { stdio: ['ignore', 'ignore', 'pipe'] })
          let err = ''
          p.stderr.on('data', (b: Buffer) => (err += b.toString('utf8')))
          p.once('close', (c) => r(`${String(c)} ${err}`.trim()))
        }),
    )
    expect(await Promise.all(ends)).toEqual(['0', '0', '0'])
    expect(createFileTrustStore(dir).list('local')).toHaveLength(3 * N)
  }, 60_000)

  it('남이 잠금을 쥔 동안에는 쓰지 않고, 감사 탓으로 말하지 않는다', () => {
    const release = trustLock(200)(path.join(dir, 'local.json.lock'))
    try {
      const s = createFileTrustStore(dir, trustLock(200))
      expect(() => s.put('local', entry('web1', SAME))).toThrow(/신뢰 저장소의 잠금을 쥐고 있다/)
      expect(() => createFileTrustStore(dir).put('local', entry('web1', SAME)), '기본값도 잠근다').toThrow(/신뢰 저장소의 잠금/)
      expect(s.list('local')).toEqual([])
    } finally {
      release()
    }
    createFileTrustStore(dir).put('local', entry('web1', SAME))
    expect(createFileTrustStore(dir).list('local')).toHaveLength(1)
  })

  it('잠금 파일을 못 열면 어느 파일인지 말한다', () => {
    const at = path.join(dir, 'local.json.lock')
    fs.writeFileSync(at, '', { mode: 0o444 })
    let thrown: unknown
    try {
      createFileTrustStore(dir).put('local', entry('web1', SAME))
    } catch (e) {
      thrown = e
    }
    expect(thrown).toMatchObject({ code: 'TRUST_STORE_UNREADABLE' })
    expect(String((thrown as SentinelError).detail?.['why'])).toContain('local.json.lock')
  })

  it('쓰다 실패해도 잠금을 놓는다', () => {
    const s = createFileTrustStore(dir, trustLock(200))
    vi.spyOn(fs, 'fsyncSync').mockImplementationOnce(() => {
      throw new Error('disk')
    })
    expect(() => s.put('local', entry('web1', SAME))).toThrow('disk')
    expect(() => s.put('local', entry('web1', SAME))).not.toThrow()
  })
})

/** 사람이 화면을 보는 동안 등록이 바뀌면, 그 사람은 지금 지우는 키를 본 적이 없다(불변조건 2). */
describe.each(both)('%s — 사람이 본 것과 저장된 것이 다르면 쓰지 않는다', (_k, make) => {
  it('본 것이 없었는데 다른 키가 등록돼 있으면 그대로 둔다', () => {
    const s = make()
    s.put('local', entry('web1', SAME))
    expect(s.put('local', entry('web1', OTHER), { seen: undefined })).toBe(false)
    expect(s.list('local').map((e) => e.keyBlobBase64)).toEqual([SAME])
  })

  it('본 키를 바꾸는 것은 된다 — 표기만 달라도 본 키다', () => {
    const s = make()
    s.put('local', entry('web1', SAME))
    expect(s.put('local', entry('web1', OTHER), { seen: entry('web1', SHAPES[0] ?? '') })).toBe(true)
    expect(s.list('local').map((e) => e.keyBlobBase64)).toEqual([OTHER])
  })

  it('그 사이 같은 키가 등록됐거나 등록이 사라졌으면 쓴다', () => {
    const s = make()
    s.put('local', entry('web1', SAME))
    expect(s.put('local', entry('web1', SAME), { seen: undefined })).toBe(true)
    expect(s.put('local', entry('web2', OTHER), { seen: entry('web2', SAME) })).toBe(true)
    expect(s.list('local')).toHaveLength(2)
  })

  it('다른 호스트의 등록은 견주지 않는다', () => {
    const s = make()
    s.put('local', entry('web1', SAME))
    expect(s.put('local', entry('web2', OTHER), { seen: undefined })).toBe(true)
  })
})

describe('파일 저장소', () => {
  it.each(['EPERM', 'EACCES', 'EBUSY'])('남이 잠깐 읽어 교체가 %s 면 다시 한다', (code) => {
    const rename = fs.renameSync
    let left = 3
    vi.spyOn(fs, 'renameSync').mockImplementation((a, b) => {
      if (left-- > 0) throw Object.assign(new Error('busy'), { code })
      rename(a, b)
    })
    const s = createFileTrustStore(dir)
    s.put('local', entry('web1', SAME))
    expect(s.list('local')).toHaveLength(1)
  })

  it('금방 풀리지 않는 오류는 다시 하지 않는다', () => {
    const spy = vi.spyOn(fs, 'renameSync').mockImplementation(() => {
      throw Object.assign(new Error('no space'), { code: 'ENOSPC' })
    })
    expect(() => createFileTrustStore(dir).put('local', entry('web1', SAME))).toThrow('no space')
    expect(spy).toHaveBeenCalledTimes(1)
  })

  it('끝내 안 풀리면 던지고, 옛 등록과 디렉터리를 그대로 둔다', () => {
    const s = createFileTrustStore(dir)
    s.put('local', entry('web1', SAME))
    const names = fs.readdirSync(dir)
    vi.spyOn(fs, 'renameSync').mockImplementation(() => {
      throw Object.assign(new Error('busy'), { code: 'EPERM' })
    })
    expect(() => s.put('local', entry('web2', OTHER))).toThrow('busy')
    expect(s.list('local').map((e) => e.hostId)).toEqual(['web1'])
    expect(fs.readdirSync(dir)).toEqual(names)
  })

  it.each(SHAPES)('표기만 다른 같은 키 둘은 갈린 키가 아니다 — %j', (shape) => {
    fs.writeFileSync(path.join(dir, 'local.json'), JSON.stringify([entry('web1', SAME), entry('web1', shape)]))
    expect(createFileTrustStore(dir).get('local', 'web1', 'h.example', 22)).toBeDefined()
  })

  it('손으로 넣은 표기 둘 가운데 하나라도 본 적 없는 키면 쓰지 않는다', () => {
    const at = path.join(dir, 'local.json')
    fs.writeFileSync(at, JSON.stringify([entry('web1', SAME), entry('web1', OTHER)]))
    const before = fs.readFileSync(at)
    const next = entry('web1', Buffer.from([9]).toString('base64'))
    expect(createFileTrustStore(dir).put('local', next, { seen: entry('web1', SAME) })).toBe(false)
    expect(fs.readFileSync(at)).toEqual(before)
  })

  /** `umask 002` 인 배포판에서 0775 로 만들면 아래 경고를 우리가 만든다. */
  it.skipIf(process.platform === 'win32')('만드는 상태 디렉터리는 umask 와 무관하게 남이 못 쓴다', () => {
    const old = process.umask(0)
    try {
      const at = path.join(dir, 'state')
      createFileTrustStore(at).put('local', entry('web1', SAME))
      expect(fs.statSync(at).mode & 0o777).toBe(0o700)
      expect(fs.statSync(path.join(at, 'local.json.lock')).mode & 0o777).toBe(0o600)
    } finally {
      process.umask(old)
    }
  })
})
