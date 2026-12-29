import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createFileAuditSink, type AuditEvent } from '../src/audit/chain.js'
import { auditFilesOf } from '../src/audit/files.js'

/**
 * **강제 종료의 흔적을 잇는다 (B-173 · 소유자 결정 1).**
 *
 * 잇는 것은 크래시로 생기는 **두 모양뿐**이다. 나머지를 거부하는 쪽이 이 파일의 절반이다.
 */
const NL = '\n'
const DIST = pathToFileURL(path.resolve(import.meta.dirname, '../dist/index.js')).href
const ev = (code: string): AuditEvent => ({ type: 'security', principalId: 'p', tenantId: 'local', code })

let dir: string
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sentinel-audit-rec-'))
})
afterEach(() => {
  vi.restoreAllMocks()
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
})
const files = () => auditFilesOf(dir, 'local')
const sink = () => createFileAuditSink(dir, () => new Date(0))
const anchor = (): string => fs.readFileSync(files().anchor, 'utf8')
const lines = (): string[] => fs.readFileSync(files().chain, 'utf8').split(NL).slice(0, -1)
const put = (l: string[]): void => fs.writeFileSync(files().chain, l.map((x) => x + NL).join(''))
const seed = (n: number): void => {
  const s = sink()
  for (let i = 0; i < n; i += 1) s.append('local', ev(`E${String(i)}`))
}
const last = () => sink().read('local').at(-1)

/** 진짜 프로세스를 그 자리에서 죽인다. `n` 은 체인에 쓰기 시작했는가다 — 그 앞에도 앵커를 쓰는 일이 있다. */
const killed = (body: string): void => {
  const r = spawnSync(process.execPath, [
    '--input-type=module',
    '-e',
    `import fs from 'node:fs'
     import { createFileAuditSink } from ${JSON.stringify(DIST)}
     const die = () => process.kill(process.pid, 'SIGKILL')
     const real = { ...fs }
     const s = createFileAuditSink(${JSON.stringify(dir)}, () => new Date(0))
     ${body}
     s.append('local', { type: 'security', principalId: 'p', tenantId: 'local', code: 'KILLED' })
     console.log('살았다')`,
  ])
  expect(r.stdout.toString()).toBe('')
}
const STAGES: readonly [string, string][] = [
  ['줄을 쓰기 전', `fs.writeSync = die`],
  ['줄을 반만 쓰고', `fs.writeSync = (fd, b) => { real.writeSync(fd, b, 0, 20); die() }`],
  ['줄을 쓴 뒤 fsync 전', `fs.writeSync = (...a) => { real.writeSync(...a); die() }`],
  ['체인 fsync 뒤', `let n = 0; fs.writeSync = (...a) => { n = 1; return real.writeSync(...a) }; fs.fsyncSync = (fd) => { real.fsyncSync(fd); if (n) die() }`],
  ['앵커를 바꾸기 직전', `let n = 0; fs.writeSync = (...a) => { n = 1; return real.writeSync(...a) }; fs.renameSync = (a, b) => { if (n) die(); real.renameSync(a, b) }`],
  ['앵커를 바꾼 직후', `let n = 0; fs.writeSync = (...a) => { n = 1; return real.writeSync(...a) }; fs.renameSync = (a, b) => { real.renameSync(a, b); if (n) die() }`],
]

describe('쓰기 단계마다 죽인 뒤 다시 뜬다', () => {
  it.each([0, 3].flatMap((n) => STAGES.map(([name, body]) => [name, n, body] as const)))(
    '%s (앞선 줄 %i)',
    (_name, n, body) => {
      seed(n)
      killed(body)
      const s = sink()
      expect(s.verify('local')).toMatchObject({ ok: true })
      expect(s.probeWritable('local')).toMatchObject({ ok: true })
      s.append('local', ev('NEXT'))
      expect(sink().verify('local')).toEqual({ ok: true }) // 두 번 잇지 않는다
      expect(sink().read('local').slice(0, n).map((r) => (r as { code?: string }).code)).toEqual(
        Array.from({ length: n }, (_, i) => `E${String(i)}`),
      )
    },
    30_000,
  )
})

describe('잇는 도중에 또 죽어도 다시 뜬다', () => {
  const SHAPES: readonly [string, () => void][] = [
    ['한 줄 뒤', () => {
      seed(2)
      const behind = anchor()
      seed(1)
      fs.writeFileSync(files().anchor, behind)
    }],
    ['끝나지 않은 줄', () => {
      seed(3)
      fs.appendFileSync(files().chain, '{"half')
    }],
  ]
  it.each(SHAPES.flatMap(([shape, make]) => STAGES.map(([stage, body]) => [shape, stage, make, body] as const)))(
    '%s · %s',
    (_shape, _stage, make, body) => {
      make()
      killed(body)
      expect(sink().verify('local')).toMatchObject({ ok: true })
      expect(sink().read('local').length).toBeGreaterThanOrEqual(3)
      sink().append('local', ev('NEXT'))
      expect(sink().verify('local')).toEqual({ ok: true })
    },
    30_000,
  )
})

describe('이은 사실이 증적에 남는다', () => {
  it('앵커가 한 줄 뒤 — 그 줄을 살리고 까닭을 적는다', () => {
    seed(2)
    const behind = anchor()
    seed(1)
    fs.writeFileSync(files().anchor, behind)
    expect(sink().verify('local')).toEqual({ ok: true, recovered: 'anchor-behind' })
    expect(sink().read('local')).toHaveLength(4)
    expect(last()).toMatchObject({ type: 'audit.recovered', tenantId: 'local', kind: 'anchor-behind', seq: 4 })
  })

  /** 그 줄은 쓰기만 하고 죽었을 수 있다. 앵커가 먼저 디스크에 닿으면 이어진 정전에 앵커가 앞서고, 그것은 못 잇는다. */
  it('앵커를 밀기 전에 체인을 fsync 한다', () => {
    seed(1)
    const before = anchor()
    sink().append('local', ev('LAST'))
    fs.writeFileSync(files().anchor, before)
    const order: string[] = []
    const sync = fs.fsyncSync
    const rename = fs.renameSync
    vi.spyOn(fs, 'fsyncSync').mockImplementation((fd) => {
      if (fs.fstatSync(fd, { bigint: true }).ino === fs.statSync(files().chain, { bigint: true }).ino) order.push('chain')
      sync(fd)
    })
    vi.spyOn(fs, 'renameSync').mockImplementation((a, b) => {
      order.push('anchor')
      rename(a, b)
    })
    expect(sink().verify('local')).toMatchObject({ ok: true })
    expect(order).toEqual(['chain', 'anchor', 'chain', 'anchor'])
  })

  it('끝나지 않은 줄 — 잘라 낸 것의 크기와 해시를 적는다', () => {
    seed(2)
    const torn = '{"code":"HALF'
    fs.appendFileSync(files().chain, torn)
    expect(sink().verify('local')).toEqual({ ok: true, recovered: 'torn-tail' })
    expect(sink().read('local')).toHaveLength(3)
    expect(last()).toMatchObject({
      type: 'audit.recovered',
      kind: 'torn-tail',
      tornBytes: torn.length,
      tornSha256: createHash('sha256').update(torn).digest('hex'),
    })
  })

  it('떠 있는 서버도 옆 서버가 죽으며 남긴 것을 잇는다', () => {
    const s = sink()
    s.append('local', ev('A'))
    fs.appendFileSync(files().chain, '{"half')
    expect(s.append('local', ev('B')).seq).toBe(3)
    expect(sink().read('local').map((r) => r.type)).toEqual(['security', 'audit.recovered', 'security'])
  })
})

describe('크래시로 생길 수 없는 모양은 전부 거부하고 손대지 않는다', () => {
  const refuses = (reason?: string): void => {
    const before = [fs.readFileSync(files().chain), fs.existsSync(files().anchor) ? anchor() : undefined]
    const v = sink().verify('local')
    expect(v.ok).toBe(false)
    if (reason !== undefined) expect(v.reason).toBe(reason)
    expect(() => sink().append('local', ev('X'))).toThrow()
    expect([fs.readFileSync(files().chain), fs.existsSync(files().anchor) ? anchor() : undefined]).toEqual(before)
  }

  it('꼬리가 잘렸다', () => {
    seed(3)
    put(lines().slice(0, 2))
    refuses('anchor')
  })
  it('앵커가 두 줄 뒤다', () => {
    seed(1)
    const behind = anchor()
    seed(2)
    fs.writeFileSync(files().anchor, behind)
    refuses('anchor')
  })
  it('한 줄 뒤인데 앞 줄이 앵커와 다르다', () => {
    seed(3)
    fs.writeFileSync(files().anchor, `{"seq":2,"hash":"${'a'.repeat(64)}"}`)
    refuses('anchor')
  })
  it('마지막 줄이 바뀌었다', () => {
    seed(2)
    const l = lines()
    put([l[0] ?? '', (l[1] ?? '').replace('E1', 'XX')])
    refuses('hash')
  })
  it('앵커보다 한 줄 앞선 데다 반쪽도 있다', () => {
    seed(1)
    const behind = anchor()
    seed(1)
    fs.writeFileSync(files().anchor, behind)
    fs.appendFileSync(files().chain, '{"half')
    refuses()
  })
  it('마지막 줄의 개행만 사라졌다 — 끝난 줄을 자르지 않는다', () => {
    seed(2)
    const b = fs.readFileSync(files().chain)
    fs.writeFileSync(files().chain, b.subarray(0, b.length - 1))
    refuses()
  })
  it('앵커가 지워졌다', () => {
    seed(2)
    fs.rmSync(files().anchor)
    refuses('anchor')
  })
  it('체인이 통째로 지워졌다', () => {
    seed(2)
    put([])
    refuses('anchor')
  })
})
