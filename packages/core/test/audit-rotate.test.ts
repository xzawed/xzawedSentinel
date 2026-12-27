import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ROTATE_BYTES, createFileAuditSink, createMemoryAuditSink, type AuditEvent } from '../src/audit/chain.js'
import { checkAudit } from '../src/audit/check.js'
import { auditFilesOf, auditSegmentOf, auditSegmentsIn } from '../src/audit/files.js'
import { defaultLock } from '../src/audit/lock.js'
import { canonicalJson } from '../src/config/load.js'
import { isValidTenantId } from '../src/config/schema.js'

/**
 * **감사 체인의 회전 (B-175).** 새 조각으로 넘어가는 일은 앵커 교체 **한 번**이다 — 그 앞뒤 어디서 죽어도 뜨고, 크래시로
 * 생길 수 없는 모양은 여전히 거부한다.
 */
const NL = '\n'
const DIST = pathToFileURL(path.resolve(import.meta.dirname, '../dist/index.js')).href
const LOCK_DIST = pathToFileURL(path.resolve(import.meta.dirname, '../dist/audit/lock.js')).href
const clock = (): Date => new Date(0)
const ev = (code: string): AuditEvent => ({ type: 'security', principalId: 'p', tenantId: 'local', code })
/** 레코드 하나가 300바이트쯤이다 — 두 줄마다 넘어간다. */
const LIMIT = 400

let dir: string
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sentinel-audit-rot-'))
})
afterEach(() => {
  vi.restoreAllMocks()
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
})
const sink = (limit = LIMIT) => createFileAuditSink(dir, clock, defaultLock(), limit)
const seg = (n: number): string => auditSegmentOf(dir, 'local', n)
const anchorFile = (): string => auditFilesOf(dir, 'local').anchor
const anchor = (): string => fs.readFileSync(anchorFile(), 'utf8')
const linesOf = (n: number): string[] => fs.readFileSync(seg(n), 'utf8').split(NL).slice(0, -1)
const put = (n: number, l: string[]): void => fs.writeFileSync(seg(n), l.map((x) => x + NL).join(''))
const seed = (n: number, from = 0): void => {
  const s = sink()
  for (let i = 0; i < n; i += 1) s.append('local', ev(`E${String(from + i)}`))
}
const segments = (): number[] => auditSegmentsIn(fs.readdirSync(dir), 'local')
const notOk = () => checkAudit(dir, 'local').segments.filter((s) => s.result !== 'ok')
const codes = (): (string | undefined)[] => sink().read('local').map((r) => (r as { code?: string }).code)

describe('크기를 넘으면 다음 기록은 새 조각으로 간다', () => {
  it('앞 조각은 더 바뀌지 않고, 번호와 해시는 이어진다', () => {
    seed(2)
    expect(segments()).toEqual([1])
    const closed = fs.readFileSync(seg(1))
    seed(3, 2)
    expect(segments()).toEqual([1, 2, 3])
    expect(fs.readFileSync(seg(1))).toEqual(closed)
    const rows = sink().read('local')
    expect(rows.map((r) => r.seq)).toEqual([1, 2, 3, 4, 5])
    expect(rows.slice(1).map((r) => r.prevHash)).toEqual(rows.slice(0, -1).map((r) => r.hash))
    expect(sink().verify('local')).toEqual({ ok: true })
  })

  it('앵커가 지금 조각과 이어받은 끝을 묶는다', () => {
    seed(3)
    const rows = sink().read('local')
    expect(JSON.parse(anchor())).toEqual({
      segment: 2,
      from: { seq: 2, hash: rows[1]?.hash },
      tail: { seq: 3, hash: rows[2]?.hash },
    })
  })

  /** 옛 판은 앵커에서 `seq` 와 `hash` 만 본다. 회전 직후의 끝은 첫 조각의 끝과 같으므로, 그 자리에 두면 옛 판이 첫 조각에 이어 쓴다. */
  it('회전한 앵커에는 옛 판이 읽을 seq · hash 가 없고, 회전하지 않은 앵커는 옛 모양 그대로다', () => {
    seed(2)
    expect(Object.keys(JSON.parse(anchor()) as object)).toEqual(['seq', 'hash'])
    seed(1)
    expect(JSON.parse(anchor())).not.toHaveProperty('seq')
    expect(JSON.parse(anchor())).not.toHaveProperty('hash')
  })

  /** 이미 쓰던 설치다. 옮기는 절차가 없다. */
  it('크기를 넘긴 채로 쓰던 파일 하나도 그대로 뜨고, 다음 기록부터 새 조각이다', () => {
    const old = createFileAuditSink(dir, clock, defaultLock(), Infinity)
    for (let i = 0; i < 9; i += 1) old.append('local', ev('OLD'))
    const before = fs.readFileSync(seg(1))
    const s = sink()
    expect(s.verify('local')).toEqual({ ok: true })
    expect(s.probeWritable('local')).toEqual({ ok: true })
    expect(segments()).toEqual([1])
    expect(s.append('local', ev('NEW')).seq).toBe(10)
    expect(fs.readFileSync(seg(1))).toEqual(before)
    expect(linesOf(2)).toHaveLength(1)
  })

  it.skipIf(process.platform === 'win32')('새 조각도 0600 이다', () => {
    seed(3)
    expect(fs.statSync(seg(2)).mode & 0o777).toBe(0o600)
  })

  it('따로 주지 않으면 ROTATE_BYTES 에서 넘어간다', () => {
    const big = (bytes: number): void => {
      fs.rmSync(dir, { recursive: true, force: true })
      fs.mkdirSync(dir)
      const rec = createMemoryAuditSink(clock).append('local', ev('x'.repeat(bytes)))
      fs.writeFileSync(seg(1), canonicalJson(rec) + NL)
      fs.writeFileSync(anchorFile(), JSON.stringify({ seq: 1, hash: rec.hash }))
      createFileAuditSink(dir, clock).append('local', ev('NEXT'))
    }
    big(ROTATE_BYTES - 1000)
    expect(segments()).toEqual([1])
    big(ROTATE_BYTES)
    expect(segments()).toEqual([1, 2])
  }, 60_000)

  it('부팅은 지금 조각만 읽는다 — 앞 조각이 없어도 뜬다', () => {
    seed(5)
    fs.rmSync(seg(1))
    fs.writeFileSync(seg(2), '')
    expect(sink().verify('local')).toEqual({ ok: true })
    expect(sink().append('local', ev('NEXT')).seq).toBe(6)
    expect(sink().read('local').map((r) => r.seq)).toEqual([5, 6])
  })
})

/** 첫 조각을 옮겨 둔 자리에 빈 파일을 만들면 `audit verify` 가 그것을 깨진 조각으로 읽는다. */
it('부팅 탐침은 지금 조각을 연다 — 옮겨 둔 조각을 되살리지 않는다', () => {
  seed(3)
  fs.rmSync(seg(1))
  expect(sink().probeWritable('local')).toEqual({ ok: true })
  expect(segments()).toEqual([2])
  fs.rmSync(seg(2))
  fs.mkdirSync(seg(2))
  expect(sink().probeWritable('local').ok).toBe(false)
})

describe('조각의 이름', () => {
  it('다른 테넌트의 파일과 겹치지 않는다', () => {
    expect(isValidTenantId(path.basename(seg(2), '.jsonl'))).toBe(false)
    const theirs = ['local-2', 'local.2', 'local2', 'loca'].flatMap((t) => [1, 2].map((n) => path.basename(auditSegmentOf(dir, t, n))))
    expect(auditSegmentsIn(theirs, 'local')).toEqual([])
  })

  it('우리가 짓지 않는 이름은 세지 않고, 번호 차례로 돌려준다', () => {
    const names = ['local+10.jsonl', 'local+2.jsonl', 'local.jsonl', 'local+02.jsonl', 'local+1.jsonl', 'local+2.jsonl.bak', 'local.anchor.json']
    expect(auditSegmentsIn(names, 'local')).toEqual([1, 2, 10])
  })
})

/** 진짜 프로세스를 그 자리에서 죽인다. 이 append 가 회전한다. */
const killed = (body: string): void => {
  const r = spawnSync(process.execPath, [
    '--input-type=module',
    '-e',
    `import fs from 'node:fs'
     import { createFileAuditSink } from ${JSON.stringify(DIST)}
     const die = () => process.kill(process.pid, 'SIGKILL')
     const real = { ...fs }
     let renames = 0
     const s = createFileAuditSink(${JSON.stringify(dir)}, () => new Date(0), undefined, ${String(LIMIT)})
     ${body}
     s.append('local', { type: 'security', principalId: 'p', tenantId: 'local', code: 'KILLED' })
     console.log('살았다')`,
  ])
  expect(r.stderr.toString()).toBe('')
  expect(r.stdout.toString()).toBe('')
}
const atRename = (n: number, when: 'before' | 'after'): string =>
  `fs.renameSync = (a, b) => { renames += 1; if (renames === ${String(n)} && '${when}' === 'before') die(); real.renameSync(a, b); if (renames === ${String(n)}) die() }`
const STAGES: readonly [string, string, number[]][] = [
  ['회전 앵커를 쓰는 중', `fs.writeFileSync = (fd, b) => { real.writeFileSync(fd, b.slice(0, 9)); die() }`, [1]],
  ['회전 앵커로 바꾸기 직전', atRename(1, 'before'), [1]],
  ['회전 앵커로 바꾼 직후', atRename(1, 'after'), [1]],
  ['새 조각을 만든 직후', `fs.openSync = (p, ...a) => { const fd = real.openSync(p, ...a); if (String(p).endsWith('+2.jsonl')) die(); return fd }`, [1, 2]],
  ['새 조각의 첫 줄을 반만 쓰고', `fs.writeSync = (fd, b) => { real.writeSync(fd, b, 0, 20); die() }`, [1, 2]],
  ['새 조각의 첫 줄을 쓴 뒤 fsync 전', `fs.writeSync = (...a) => { real.writeSync(...a); die() }`, [1, 2]],
  ['첫 줄의 앵커로 바꾸기 직전', atRename(2, 'before'), [1, 2]],
  ['첫 줄의 앵커로 바꾼 직후', atRename(2, 'after'), [1, 2]],
]

describe('회전의 단계마다 죽인 뒤 다시 뜬다', () => {
  it.each(STAGES)('%s', (_name, body, left) => {
    seed(2)
    killed(body)
    expect(segments(), '이 단계가 그 자리에서 죽었다').toEqual(left)
    expect(notOk(), '이어지기 전에도 깨졌다고 읽지 않는다').toEqual([])
    const s = sink()
    expect(s.verify('local')).toMatchObject({ ok: true })
    expect(s.probeWritable('local')).toMatchObject({ ok: true })
    s.append('local', ev('NEXT'))
    expect(sink().verify('local')).toEqual({ ok: true })
    expect(codes().slice(0, 2)).toEqual(['E0', 'E1'])
    expect(codes().at(-1)).toBe('NEXT')
    expect(checkAudit(dir, 'local')).not.toHaveProperty('trace')
    expect(notOk()).toEqual([])
  }, 30_000)

  /** 죽은 흔적을 이으면서 회전한다 — 그 도중에 또 죽는다. */
  const SHAPES: readonly [string, () => void][] = [
    ['앵커가 한 줄 뒤', () => {
      seed(1)
      const behind = anchor()
      seed(1, 1)
      fs.writeFileSync(anchorFile(), behind)
    }],
    ['끝나지 않은 줄', () => {
      seed(2)
      fs.appendFileSync(seg(1), '{"half')
    }],
  ]
  it.each(SHAPES.flatMap(([shape, make]) => STAGES.map(([stage, body]) => [shape, stage, make, body] as const)))(
    '%s · %s',
    (_shape, _stage, make, body) => {
      make()
      killed(body)
      expect(sink().verify('local')).toMatchObject({ ok: true })
      sink().append('local', ev('NEXT'))
      expect(sink().verify('local')).toEqual({ ok: true })
      expect(codes().slice(0, 2)).toEqual(['E0', 'E1'])
      expect(notOk()).toEqual([])
    },
    30_000,
  )
})

describe('정전에도 순서가 선다', () => {
  /** 디스크에 닿는 일과 이름이 바뀌는 일의 차례. 내구성의 증명이 아니라 순서의 유지다. */
  const ordered = (run: () => void): string[] => {
    const order: string[] = []
    const real = { open: fs.openSync, sync: fs.fsyncSync, rename: fs.renameSync }
    const names = new Map<number, string>()
    vi.spyOn(fs, 'openSync').mockImplementation((...a: Parameters<typeof fs.openSync>) => {
      // Windows 는 디렉터리를 열지 못한다. 시도한 자리를 센다.
      if (a[0] === path.resolve(dir)) order.push('dir')
      const fd = real.open(...a)
      names.set(fd, path.basename(String(a[0])))
      return fd
    })
    vi.spyOn(fs, 'fsyncSync').mockImplementation((fd) => {
      const n = names.get(fd) ?? '?'
      if (n.endsWith('.jsonl')) order.push(n)
      real.sync(fd)
    })
    vi.spyOn(fs, 'renameSync').mockImplementation((a, b) => {
      order.push('anchor')
      real.rename(a, b)
    })
    run()
    vi.restoreAllMocks()
    return order
  }

  it('닫을 조각 → 회전 앵커 → 그 이름 → 새 조각 → 그 이름 → 앵커', () => {
    seed(2)
    expect(ordered(() => sink().append('local', ev('X')))).toEqual([
      'local.jsonl', 'dir', 'anchor', 'dir', 'local+2.jsonl', 'dir', 'anchor',
    ])
  })

  /** 자른 것이 디스크에 닿기 전에 앵커가 새 조각으로 넘어가면, 정전 뒤 닫힌 조각에 반쪽이 되살아난다. */
  it('반쪽을 자른 조각을 닫을 때도 앵커보다 먼저 내린다', () => {
    seed(2)
    fs.appendFileSync(seg(1), '{"half')
    expect(ordered(() => sink().append('local', ev('X'))).slice(0, 4)).toEqual(['local.jsonl', 'dir', 'anchor', 'dir'])
  })
})

describe('회전하지 못하면 아무것도 바뀌지 않는다', () => {
  it('앵커 교체가 실패하면 기록이 실패하고, 풀리면 이어 쓴다', () => {
    seed(2)
    const before = [anchor(), fs.readFileSync(seg(1), 'utf8')]
    const spy = vi.spyOn(fs, 'renameSync').mockImplementation(() => {
      throw Object.assign(new Error('no space'), { code: 'ENOSPC' })
    })
    const s = sink()
    expect(() => s.append('local', ev('X'))).toThrow(/감사 앵커를 쓸 수 없다/)
    spy.mockRestore()
    expect([anchor(), fs.readFileSync(seg(1), 'utf8')]).toEqual(before)
    expect(segments()).toEqual([1])
    expect(s.append('local', ev('X')).seq).toBe(3)
  })

  it('회전 뒤의 기록이 실패하면 그 줄만 되돌린다', () => {
    seed(2)
    const s = sink()
    const real = fs.writeSync
    const spy = vi.spyOn(fs, 'writeSync').mockImplementation((fd: number, b: unknown) => {
      real(fd, b as Buffer, 0, 10)
      throw Object.assign(new Error('no space'), { code: 'ENOSPC' })
    })
    expect(() => s.append('local', ev('X'))).toThrow(/감사 레코드를 쓸 수 없다/)
    spy.mockRestore()
    expect(s.append('local', ev('Y')).seq).toBe(3)
    expect(codes()).toEqual(['E0', 'E1', 'Y'])
    expect(sink().verify('local')).toEqual({ ok: true })
  })

  /** 되돌리지 못하면 실패를 들은 시작이 체인에 남고, 다음 기록이 그것을 크래시의 흔적으로 잇는다. */
  it('새 조각에서 앵커 교체가 실패하면 그 조각의 줄을 되돌린다', () => {
    seed(3)
    const before = [seg(1), seg(2)].map((f) => fs.readFileSync(f, 'utf8'))
    const spy = vi.spyOn(fs, 'renameSync').mockImplementation(() => {
      throw Object.assign(new Error('no space'), { code: 'ENOSPC' })
    })
    const s = sink()
    expect(() => s.append('local', ev('GHOST'))).toThrow(/감사 앵커를 쓸 수 없다/)
    spy.mockRestore()
    expect([seg(1), seg(2)].map((f) => fs.readFileSync(f, 'utf8'))).toEqual(before)
    s.append('local', ev('NEXT'))
    expect(codes()).toEqual(['E0', 'E1', 'E2', 'NEXT'])
  })
})

/** 넘어간 뒤에도 지금 조각을 봐야 한다. 첫 조각을 보면 결과는 같고, 기록마다 조각 하나를 잠금 안에서 다시 센다. */
describe('회전한 뒤에도 잠금 안에서 조각 전체를 다시 읽지 않는다', () => {
  const WINDOW = 64 * 1024
  const wide = ev('x'.repeat(30_000))
  let inside = false
  let read = 0
  const big = () =>
    createFileAuditSink(
      dir,
      clock,
      () => {
        inside = true
        return () => {
          inside = false
        }
      },
      400_000,
    )
  beforeEach(() => {
    const s = big()
    for (let i = 0; i < 25; i += 1) s.append('local', wide)
    expect(segments()).toEqual([1, 2])
    expect(fs.statSync(seg(2)).size).toBeGreaterThan(4 * WINDOW)
    read = 0
    const real = fs.readSync as (...a: unknown[]) => number
    vi.spyOn(fs, 'readSync').mockImplementation(((...a: unknown[]) => {
      const n = real(...a)
      if (inside) read += n
      return n
    }))
  })

  it('이어 쓰는 기록', () => {
    const s = big()
    s.append('local', ev('COLD'))
    read = 0
    s.append('local', ev('WARM'))
    expect(read).toBeGreaterThan(0)
    expect(read).toBeLessThanOrEqual(WINDOW)
  })

  it('부팅 검증 — 앞부분은 잠금 밖에서 센다', () => {
    expect(big().verify('local')).toEqual({ ok: true })
    expect(read).toBeGreaterThan(0)
    expect(read).toBeLessThanOrEqual(WINDOW)
  })
})

describe('상태 디렉터리를 나눠 쓴다', () => {
  it('옛 조각을 캐시한 쪽도 새 조각에 이어 쓴다', () => {
    const a = sink()
    const b = sink()
    a.append('local', ev('A'))
    b.append('local', ev('B'))
    const closed = fs.readFileSync(seg(1))
    expect(a.append('local', ev('A')).seq).toBe(3)
    expect(b.append('local', ev('B')).seq).toBe(4)
    expect(a.append('local', ev('A')).seq).toBe(5)
    expect(b.append('local', ev('B')).seq).toBe(6)
    expect(fs.readFileSync(seg(1))).toEqual(closed)
    expect(segments()).toEqual([1, 2, 3])
    expect(sink().verify('local')).toEqual({ ok: true })
  })

  it('프로세스 셋이 함께 넘기는 동안 audit verify 가 깨졌다고 하지 않는다', async () => {
    const N = 40
    // 잠금에는 줄이 없어, 느린 디스크에서 셋이 쉬지 않고 쓰면 하나가 2초를 기다리기도 한다. 여기서 보는 것은 그 상한이 아니다.
    const script = `
      import { createFileAuditSink } from ${JSON.stringify(DIST)}
      import { defaultLock } from ${JSON.stringify(LOCK_DIST)}
      const s = createFileAuditSink(${JSON.stringify(dir)}, () => new Date(0), defaultLock(20_000), 1500)
      for (let i = 0; i < ${String(N)}; i++) s.append('local', { type: 'security', principalId: 'p', tenantId: 'local', code: 'OK' })`
    let live = 3
    const ends = [0, 1, 2].map(
      () =>
        new Promise<string>((r) => {
          const p = spawn(process.execPath, ['--input-type=module', '-e', script], { stdio: ['ignore', 'ignore', 'pipe'] })
          let err = ''
          p.stderr.on('data', (b: Buffer) => (err += b.toString('utf8')))
          p.once('close', (c) => {
            live -= 1
            r(`${String(c)} ${err}`.trim())
          })
        }),
    )
    const bad: unknown[] = []
    let checks = 0
    while (live > 0) {
      const got = checkAudit(dir, 'local')
      checks += 1
      if (got.anchor !== undefined || got.segments.some((s) => s.result !== 'ok')) bad.push(got)
      await new Promise((r) => setTimeout(r, 1))
    }
    expect(await Promise.all(ends)).toEqual(['0', '0', '0'])
    expect(bad).toEqual([])
    expect(checks).toBeGreaterThan(5)
    expect(sink(1500).read('local').map((r) => r.seq)).toEqual(Array.from({ length: 3 * N }, (_, i) => i + 1))
    expect(segments().length).toBeGreaterThan(5)
    expect(sink().verify('local')).toEqual({ ok: true })
  }, 60_000)
})

describe('크래시로 생길 수 없는 모양은 거부하고 손대지 않는다', () => {
  const refuses = (reason: string | RegExp): void => {
    const snap = (): unknown => fs.readdirSync(dir).filter((f) => !f.endsWith('.lock')).map((f) => [f, fs.readFileSync(path.join(dir, f), 'utf8')])
    const before = snap()
    expect(sink().verify('local')).toMatchObject({ ok: false, reason: typeof reason === 'string' ? reason : (expect.stringMatching(reason) as unknown) })
    expect(() => sink().append('local', ev('X'))).toThrow()
    expect(snap()).toEqual(before)
  }

  it('지금 조각이 잘렸다', () => {
    seed(4)
    put(2, linesOf(2).slice(0, 1))
    // 한 줄이 모자라면 앵커가 앞선 것이다 — 우리 순서로는 생기지 않는다.
    refuses('anchor')
  })
  it('지금 조각이 지워졌다', () => {
    seed(3)
    fs.rmSync(seg(2))
    refuses('anchor')
  })
  it('앞 조각을 지금 조각 자리에 놓았다', () => {
    seed(4)
    fs.copyFileSync(seg(1), seg(2))
    refuses('seq')
  })
  it('지금 조각의 첫 줄이 이어받은 끝에 이어지지 않는다', () => {
    seed(3)
    const a = JSON.parse(anchor()) as { from: { hash: string } }
    a.from.hash = 'a'.repeat(64)
    fs.writeFileSync(anchorFile(), JSON.stringify(a))
    refuses('prevHash')
  })
  /** 앵커와 앞 조각만 옛것으로 되돌리면 그 둘은 서로 맞는다. 뒤의 조각이 남아 있어 드러난다. */
  it('앵커가 회전 전으로 되돌아갔다', () => {
    seed(2)
    const old = anchor()
    seed(1, 2)
    fs.writeFileSync(anchorFile(), old)
    refuses(/뒤의 조각/)
  })
  it('조각이 여럿인데 앵커가 지워졌다', () => {
    seed(3)
    fs.rmSync(anchorFile())
    refuses(/뒤의 조각/)
  })
  /** 받아들이면 새 체인이 1번부터 시작하고, 옮겨 둔 조각의 이름을 다시 쓴다. */
  it('앞 조각을 옮겨 둔 뒤 앵커가 지워졌다', () => {
    seed(5)
    fs.rmSync(seg(1))
    fs.rmSync(seg(2))
    fs.rmSync(anchorFile())
    refuses(/뒤의 조각/)
    expect(sink().probeWritable('local').ok).toBe(false)
  })
  it.each([
    ['첫 조각', '{"segment":1,"from":{"seq":0,"hash":"x"},"tail":{"seq":3,"hash":"x"}}'],
    ['0번 조각', '{"segment":0,"from":{"seq":2,"hash":"x"},"tail":{"seq":3,"hash":"x"}}'],
    ['수가 아닌 조각', '{"segment":"2","from":{"seq":2,"hash":"x"},"tail":{"seq":3,"hash":"x"}}'],
    ['이어받은 끝이 없다', '{"segment":2,"tail":{"seq":3,"hash":"x"}}'],
  ])('앵커의 모양이 틀렸다 — %s', (_n, raw) => {
    seed(3)
    fs.writeFileSync(anchorFile(), raw)
    refuses(/앵커가 손상됐다/)
  })
})
