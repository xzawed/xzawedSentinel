import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createFileAuditSink, type AuditEvent, type AuditRecord } from '../src/audit/chain.js'
import { auditFilesOf } from '../src/audit/files.js'
import { defaultLock, flockLock } from '../src/audit/lock.js'
import { canonicalJson } from '../src/config/load.js'

/**
 * **감사 체인의 잠금과 쓰기의 원자성 (B-172).**
 *
 * 프로세스가 둘이어야 보이는 것은 진짜 프로세스로 본다 — 자식은 빌드된 `dist` 를 읽는다(`npm run check` 는 시험 전에 빌드한다).
 */
const NL = '\n'
const DIST = pathToFileURL(path.resolve(import.meta.dirname, '../dist/index.js')).href
const LOCK_DIST = pathToFileURL(path.resolve(import.meta.dirname, '../dist/audit/lock.js')).href
const EV: AuditEvent = { type: 'security', principalId: 'p', tenantId: 'local', code: 'OK' }
const clock = (): Date => new Date(0)

let dir: string
const kids: ChildProcess[] = []
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sentinel-audit-lock-'))
})
afterEach(() => {
  vi.restoreAllMocks()
  for (const k of kids.splice(0)) k.kill('SIGKILL')
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
})
const files = () => auditFilesOf(dir, 'local')
const node = (script: string): ChildProcess => {
  const p = spawn(process.execPath, ['--input-type=module', '-e', script], { stdio: ['ignore', 'pipe', 'pipe'] })
  kids.push(p)
  return p
}
/** 끝난 코드와 stderr — 빨간 CI 에서 까닭이 보이게 한다. */
const endOf = (p: ChildProcess): Promise<string> => {
  let err = ''
  p.stderr?.on('data', (b: Buffer) => (err += b.toString('utf8')))
  return new Promise((r) => p.once('close', (c) => r(`${String(c)} ${err}`.trim())))
}
const exitOf = (p: ChildProcess): Promise<number | null> => new Promise((r) => p.once('exit', (c) => r(c)))
const firstOutput = (p: ChildProcess): Promise<string> =>
  new Promise((r, j) => {
    p.stdout?.once('data', (b: Buffer) => r(b.toString('utf8')))
    p.once('exit', (c) => j(new Error(`먼저 끝났다: ${String(c)}`)))
  })

describe('프로세스 둘이 한 체인을 쓴다', () => {
  it('동시에 써도 체인이 갈리지 않고 다시 부팅된다', async () => {
    const N = 25
    // 잠금에는 줄이 없어, 느린 디스크에서 셋이 쉬지 않고 쓰면 하나가 2초를 기다리기도 한다. 여기서 보는 것은 그 상한이 아니다.
    const script = `
      import { createFileAuditSink } from ${JSON.stringify(DIST)}
      import { defaultLock } from ${JSON.stringify(LOCK_DIST)}
      const s = createFileAuditSink(${JSON.stringify(dir)}, () => new Date(0), defaultLock(20_000))
      for (let i = 0; i < ${String(N)}; i++) s.append('local', { type: 'security', principalId: 'p', tenantId: 'local', code: 'OK' })
      if (!s.verify('local').ok) process.exit(7)`
    expect(await Promise.all([node(script), node(script), node(script)].map(endOf))).toEqual(['0', '0', '0'])
    const s = createFileAuditSink(dir, clock)
    expect(s.verify('local')).toMatchObject({ ok: true })
    expect(s.read('local').map((r) => r.seq)).toEqual(Array.from({ length: 3 * N }, (_, i) => i + 1))
  }, 60_000)

  it('남이 쥔 동안에는 쓰지도 판정하지도 않는다 — 깨졌다고 말하지 않는다 · 쥔 프로세스가 죽으면 바로 풀린다', async () => {
    createFileAuditSink(dir, clock).append('local', EV)
    const p = node(`
      import { defaultLock } from ${JSON.stringify(LOCK_DIST)}
      defaultLock()(${JSON.stringify(files().lock)})
      console.log('held')
      setInterval(() => {}, 1000)`)
    expect(await firstOutput(p)).toContain('held')

    const s = createFileAuditSink(dir, clock, defaultLock(200))
    const before = fs.readFileSync(files().chain)
    expect(() => s.append('local', EV)).toThrow(/감사 잠금을 쥐고 있다/)
    expect(fs.readFileSync(files().chain)).toEqual(before)
    const v = s.verify('local')
    expect(v).toMatchObject({ ok: false, unreadable: true })
    expect(v.reason).toMatch(/감사 잠금을 쥐고 있다/)

    const gone = exitOf(p)
    p.kill('SIGKILL')
    await gone
    expect(() => s.append('local', EV)).not.toThrow()
    expect(s.verify('local')).toMatchObject({ ok: true })
  }, 30_000)

  it('잠금 파일은 남는다 — 지우면 옛 파일을 쥔 쪽과 새 파일을 쥔 쪽이 함께 쓴다', () => {
    const s = createFileAuditSink(dir, clock)
    s.append('local', EV)
    const { ino } = fs.statSync(files().lock, { bigint: true })
    s.append('local', EV)
    expect(fs.statSync(files().lock, { bigint: true }).ino).toBe(ino)
  })

  it.skipIf(process.platform === 'win32')('잠금 파일도 0600 이다', () => {
    createFileAuditSink(dir, clock).append('local', EV)
    expect(fs.statSync(files().lock).mode & 0o777).toBe(0o600)
  })

  it.skipIf(process.platform === 'win32')('만드는 감사 디렉터리는 umask 와 무관하게 남이 못 쓴다 (B-198)', () => {
    const old = process.umask(0)
    try {
      const at = path.join(dir, 'state', 'audit')
      createFileAuditSink(at, clock).append('local', EV)
      expect(fs.statSync(at).mode & 0o777).toBe(0o700)
      expect(fs.statSync(path.dirname(at)).mode & 0o777).toBe(0o700)
    } finally {
      process.umask(old)
    }
  })

  it('flock 명령이 없으면 무엇을 설치할지 말하고 거부한다', () => {
    expect(() => flockLock(200, 'sentinel-no-such-flock')(files().lock)).toThrow(/flock.*util-linux/s)
  })

  it('다른 테넌트의 잠금은 서로 막지 않는다', () => {
    const release = defaultLock(200)(files().lock)
    try {
      expect(() => defaultLock(200)(auditFilesOf(dir, 'other').lock)()).not.toThrow()
      expect(() => defaultLock(200)(files().lock)).toThrow(/감사 잠금을 쥐고 있다/)
    } finally {
      release()
    }
  })
})

describe('쓰다 만 것을 남기지 않는다', () => {
  it('줄이 반만 써지고 실패하면 그 반쪽을 지우고, 공간이 돌아오면 이어 쓴다', () => {
    const s = createFileAuditSink(dir, clock)
    s.append('local', EV)
    const before = fs.readFileSync(files().chain)
    const real = fs.writeSync
    const spy = vi.spyOn(fs, 'writeSync').mockImplementation((fd: number, b: unknown) => {
      real(fd, b as Buffer, 0, 10)
      throw Object.assign(new Error('no space'), { code: 'ENOSPC' })
    })
    expect(() => s.append('local', EV)).toThrow(/감사 레코드를 쓸 수 없다/)
    expect(spy).toHaveBeenCalled()
    spy.mockRestore()
    expect(fs.readFileSync(files().chain)).toEqual(before)
    expect(s.append('local', EV).seq).toBe(2)
    expect(createFileAuditSink(dir, clock).verify('local')).toMatchObject({ ok: true })
  })

  it('write 가 일부만 받아도 줄을 끝까지 쓴다', () => {
    const real = fs.writeSync
    vi.spyOn(fs, 'writeSync').mockImplementation((fd: number, b: unknown, at?: unknown, len?: unknown) =>
      real(fd, b as Buffer, at as number, Math.min(len as number, 7)),
    )
    createFileAuditSink(dir, clock).append('local', EV)
    vi.restoreAllMocks()
    expect(createFileAuditSink(dir, clock).verify('local')).toMatchObject({ ok: true })
  })

  /** 내구성의 증명이 아니라 호출과 순서의 유지다. 체인이 먼저 닿아야 「앵커가 앞섰다」 가 크래시일 수 없다. */
  it('체인을 fsync 한 뒤 앵커를 fsync 하고 바꾼다', () => {
    const s = createFileAuditSink(dir, clock)
    s.append('local', EV)
    const order: string[] = []
    const sync = fs.fsyncSync
    const rename = fs.renameSync
    vi.spyOn(fs, 'fsyncSync').mockImplementation((fd) => {
      order.push(fs.fstatSync(fd, { bigint: true }).ino === fs.statSync(files().chain, { bigint: true }).ino ? 'chain' : 'anchor')
      sync(fd)
    })
    vi.spyOn(fs, 'renameSync').mockImplementation((a, b) => {
      order.push('rename')
      rename(a, b)
    })
    s.append('local', EV)
    expect(order).toEqual(['chain', 'anchor', 'rename'])
  })

  it('앵커가 이미 바뀐 뒤의 오류로 줄을 지우지 않는다', () => {
    const s = createFileAuditSink(dir, clock)
    s.append('local', EV)
    const rename = fs.renameSync
    vi.spyOn(fs, 'renameSync').mockImplementation((a, b) => {
      rename(a, b)
      throw Object.assign(new Error('late'), { code: 'EIO' })
    })
    expect(s.append('local', EV).seq).toBe(2)
    vi.restoreAllMocks()
    expect(createFileAuditSink(dir, clock).verify('local')).toMatchObject({ ok: true })
  })

  it('앵커가 어디를 가리키는지 확인할 수 없으면 줄을 지우지 않는다 — 앵커가 앞서면 되돌릴 길이 없다', () => {
    const s = createFileAuditSink(dir, clock)
    s.append('local', EV)
    const rename = fs.renameSync
    const read = fs.readFileSync
    vi.spyOn(fs, 'renameSync').mockImplementation((a, b) => {
      rename(a, b)
      vi.spyOn(fs, 'readFileSync').mockImplementation(((...x: Parameters<typeof fs.readFileSync>) => {
        if (x[0] === files().anchor) throw Object.assign(new Error('busy'), { code: 'EBUSY' })
        return read(...x)
      }))
      throw Object.assign(new Error('late'), { code: 'EIO' })
    })
    expect(() => s.append('local', EV)).toThrow(/감사 앵커를 쓸 수 없다/)
    vi.restoreAllMocks()
    expect(createFileAuditSink(dir, clock).verify('local')).toMatchObject({ ok: true })
  })

  it('남이 앵커를 잠깐 읽어 교체가 EPERM 이면 다시 한다 (B-198)', () => {
    const rename = fs.renameSync
    let left = 3
    vi.spyOn(fs, 'renameSync').mockImplementation((a, b) => {
      if (left-- > 0) throw Object.assign(new Error('busy'), { code: 'EPERM' })
      rename(a, b)
    })
    expect(createFileAuditSink(dir, clock).append('local', EV).seq).toBe(1)
  })
})

describe('판독', () => {
  const seed = (n: number): void => {
    const s = createFileAuditSink(dir, clock)
    for (let i = 0; i < n; i += 1) s.append('local', EV)
  }
  const verdict = () => createFileAuditSink(dir, clock).verify('local')
  const lines = (): string[] => fs.readFileSync(files().chain, 'utf8').split(NL).slice(0, -1)
  const put = (l: string[]): void => fs.writeFileSync(files().chain, l.join(NL) + NL)

  it('가운데 줄을 바꾸고 그 줄의 해시까지 다시 셈하면 다음 줄의 prevHash 가 잡는다', () => {
    seed(3)
    const l = lines()
    const forged: Partial<AuditRecord> = { ...(JSON.parse(l[0] ?? '') as AuditRecord), ts: 'forged' }
    delete (forged as { hash?: string }).hash
    const hash = createHash('sha256').update(canonicalJson(forged)).digest('hex')
    l[0] = canonicalJson({ ...forged, hash })
    put(l)
    expect(verdict()).toMatchObject({ ok: false, reason: 'prevHash', brokenAt: 2 })
  })

  it('꼬리를 자르면 앵커가 잡는다', () => {
    seed(3)
    put(lines().slice(0, 2))
    expect(verdict()).toMatchObject({ ok: false, reason: 'anchor' })
  })

  it('두 줄 넘게 있는데 앵커가 없으면 거부한다 — 앵커를 지우는 것으로 꼬리 자름이 통과하지 않는다', () => {
    seed(3)
    put(lines().slice(0, 2))
    fs.rmSync(files().anchor)
    expect(verdict()).toMatchObject({ ok: false, reason: 'anchor' })
  })

  /** 0번 앵커를 두지 않던 판이 첫 줄을 쓰고 죽은 모양이다. 그 판은 이것으로 부팅했다. */
  it('한 줄뿐이고 앵커가 없으면 이어 쓴다', () => {
    seed(1)
    fs.rmSync(files().anchor)
    const s = createFileAuditSink(dir, clock)
    expect(s.verify('local')).toMatchObject({ ok: true, recovered: 'anchor-behind' })
    expect(s.append('local', EV).seq).toBe(3)
  })

  it('첫 줄보다 앵커가 먼저 놓인다', () => {
    vi.spyOn(fs, 'writeSync').mockImplementation(() => {
      expect(JSON.parse(fs.readFileSync(files().anchor, 'utf8'))).toMatchObject({ seq: 0 })
      throw new Error('여기서 멈춘다')
    })
    expect(() => createFileAuditSink(dir, clock).append('local', EV)).toThrow(/여기서 멈춘다/)
  })

  it.each<[string, (b: Buffer) => Buffer]>([
    ['마지막 개행이 없다', (b) => b.subarray(0, b.length - 1)],
    ['빈 줄이 있다', (b) => Buffer.concat([b, Buffer.from(NL)])],
    ['null 줄', (b) => Buffer.concat([b, Buffer.from(`null${NL}`)])],
    ['배열 줄', (b) => Buffer.concat([b, Buffer.from(`[]${NL}`)])],
  ])('%s — 거부한다', (_n, f) => {
    seed(1)
    fs.writeFileSync(files().chain, f(fs.readFileSync(files().chain)))
    const v = verdict()
    expect(v.ok).toBe(false)
    expect(v.unreadable, '읽지 못한 것이 아니라 깨진 것이다').toBeUndefined()
  })

  it('바이트로 견준다 — 잘못된 UTF-8 이 대체 문자로 접혀 통과하지 않는다', () => {
    const s = createFileAuditSink(dir, clock)
    s.append('local', { ...EV, code: String.fromCharCode(0xfffd) })
    const b = fs.readFileSync(files().chain)
    const at = b.indexOf(Buffer.from([0xef, 0xbf, 0xbd]))
    expect(at).toBeGreaterThan(0)
    fs.writeFileSync(files().chain, Buffer.concat([b.subarray(0, at), Buffer.from([0xff]), b.subarray(at + 3)]))
    expect(verdict().ok).toBe(false)
  })

  it('이미 쓰던 싱크의 verify 도 처음부터 센다 — 캐시를 태우면 가운데 줄의 변조를 못 본다', () => {
    const s = createFileAuditSink(dir, clock)
    for (let i = 0; i < 3; i += 1) s.append('local', EV)
    const l = lines()
    l[0] = (l[0] ?? '').replace('"OK"', '"NO"')
    put(l)
    expect(s.verify('local')).toMatchObject({ ok: false, reason: 'hash', brokenAt: 1 })
  })

  it('남이 덧붙인 만큼만 다시 센다', () => {
    const a = createFileAuditSink(dir, clock)
    const b = createFileAuditSink(dir, clock)
    for (let i = 0; i < 40; i += 1) a.append('local', EV)
    b.append('local', EV)
    a.append('local', EV)
    const size = fs.statSync(files().chain).size
    let read = 0
    const real = fs.readSync
    vi.spyOn(fs, 'readSync').mockImplementation((...x: Parameters<typeof fs.readSync>) => {
      const n = real(...x)
      read += n
      return n
    })
    b.append('local', EV)
    expect(size).toBeGreaterThan(8000)
    // 꼬리 확인 한 번과 새 줄 하나. 전체를 다시 읽으면 그 곱절이다.
    expect(read).toBeLessThan(size * 1.5)
  })
})

describe('부팅 탐침', () => {
  const probe = () => createFileAuditSink(dir, clock).probeWritable('local')

  it('같은 PID 의 앞선 실행이 남긴 임시 앵커에 걸리지 않고 치운다', () => {
    const mine = `${files().anchor}.${String(process.pid)}.tmp`
    const other = `${files().anchor}.1.tmp`
    fs.writeFileSync(mine, 'x')
    fs.writeFileSync(other, 'x')
    expect(probe()).toMatchObject({ ok: true })
    expect(fs.existsSync(mine)).toBe(false)
    expect(fs.existsSync(other)).toBe(false)
  })

  it('떠 있는 동안 남은 임시 앵커가 있어도 기록이 막히지 않는다', () => {
    const s = createFileAuditSink(dir, clock)
    s.append('local', EV)
    fs.writeFileSync(`${files().anchor}.${String(process.pid)}.tmp`, 'x')
    expect(s.append('local', EV).seq).toBe(2)
  })

  it('다른 테넌트의 임시 앵커는 두고 간다', () => {
    const theirs = `${auditFilesOf(dir, 'other').anchor}.1.tmp`
    fs.writeFileSync(theirs, 'x')
    expect(probe()).toMatchObject({ ok: true })
    expect(fs.existsSync(theirs)).toBe(true)
  })

  it.runIf(process.platform === 'win32')('읽기 전용 앵커를 부팅에서 잡는다', () => {
    createFileAuditSink(dir, clock).append('local', EV)
    fs.chmodSync(files().anchor, 0o444)
    try {
      expect(probe().ok).toBe(false)
    } finally {
      fs.chmodSync(files().anchor, 0o666)
    }
  })

  it('앵커의 값을 바꾸지 않는다', () => {
    createFileAuditSink(dir, clock).append('local', EV)
    const before = fs.readFileSync(files().anchor)
    expect(probe()).toMatchObject({ ok: true })
    expect(fs.readFileSync(files().anchor)).toEqual(before)
  })
})

it('빌드된 dist 가 있다 — 없으면 위의 프로세스 시험이 엉뚱한 까닭으로 빨갛다', () => {
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', `await import(${JSON.stringify(LOCK_DIST)})`], { encoding: 'utf8' })
  expect(r.stderr).toBe('')
})
