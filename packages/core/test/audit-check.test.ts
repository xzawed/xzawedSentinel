import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createFileAuditSink, verifyChain, type AuditEvent, type AuditRecord } from '../src/audit/chain.js'
import { checkAudit } from '../src/audit/check.js'
import { auditFilesOf, auditSegmentOf } from '../src/audit/files.js'
import { defaultLock } from '../src/audit/lock.js'

/** **모든 조각을 세는 읽기 전용 검증 (B-175).** 부팅은 지금 조각만 센다 — 닫힌 조각의 조작은 여기서만 드러난다. */
const NL = '\n'
const ev = (code: string): AuditEvent => ({ type: 'security', principalId: 'p', tenantId: 'local', code })

let dir: string
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sentinel-audit-chk-'))
})
afterEach(() => {
  vi.restoreAllMocks()
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
})
const sink = () => createFileAuditSink(dir, () => new Date(0), defaultLock(), 400)
const seg = (n: number): string => auditSegmentOf(dir, 'local', n)
const anchorFile = (): string => auditFilesOf(dir, 'local').anchor
const linesOf = (n: number): string[] => fs.readFileSync(seg(n), 'utf8').split(NL).slice(0, -1)
const put = (n: number, l: string[]): void => fs.writeFileSync(seg(n), l.map((x) => x + NL).join(''))
/** 두 줄마다 넘어간다 — 일곱 줄이면 조각이 넷이다. */
const seed = (n: number): void => {
  const s = sink()
  for (let i = 0; i < n; i += 1) s.append('local', ev(`E${String(i)}`))
}
const results = (): string[] => checkAudit(dir, 'local').segments.map((s) => s.result)
const boots = (): boolean => createFileAuditSink(dir, () => new Date(0)).verify('local').ok

it('조각마다 기록 수와 범위를 말한다', () => {
  seed(7)
  expect(checkAudit(dir, 'local')).toEqual({
    segments: [
      { file: 'local.jsonl', result: 'ok', records: 2, first: 1 },
      { file: 'local+2.jsonl', result: 'ok', records: 2, first: 3 },
      { file: 'local+3.jsonl', result: 'ok', records: 2, first: 5 },
      { file: 'local+4.jsonl', result: 'ok', records: 1, first: 7 },
    ],
  })
})

it('회전한 적 없는 체인도 센다', () => {
  seed(2)
  expect(checkAudit(dir, 'local').segments).toEqual([{ file: 'local.jsonl', result: 'ok', records: 2, first: 1 }])
})

describe('닫힌 조각의 조작을 잡는다 — 부팅은 못 본다', () => {
  beforeEach(() => seed(7))
  afterEach(() => expect(boots(), '전제: 부팅은 지금 조각만 센다').toBe(true))

  it('가운데 조각의 줄을 같은 크기로 바꿨다 — 어느 줄인지 말하고 나머지도 센다', () => {
    put(2, linesOf(2).map((l) => l.replace('E3', 'XX')))
    const { segments } = checkAudit(dir, 'local')
    expect(segments[1]).toMatchObject({ file: 'local+2.jsonl', result: 'broken', records: 1, line: 2, reason: 'hash' })
    expect([segments[0], segments[2], segments[3]].map((s) => s?.result)).toEqual(['ok', 'ok', 'ok'])
  })

  it('닫힌 조각 둘을 맞바꿨다', () => {
    const [a, b] = [linesOf(1), linesOf(2)]
    put(1, b)
    put(2, a)
    expect(results().slice(0, 2)).toEqual(['broken', 'broken'])
  })

  it('닫힌 조각의 끝이 잘렸다 — 다음 조각의 시작에서 드러난다', () => {
    put(2, linesOf(2).slice(0, 1))
    expect(checkAudit(dir, 'local').segments[2]).toMatchObject({ result: 'broken', line: 1, reason: 'start' })
  })

  it('지금 조각 바로 앞의 끝이 잘렸다 — 앵커가 이어받은 끝과 다르다', () => {
    put(3, linesOf(3).slice(0, 1))
    expect(checkAudit(dir, 'local').segments[3]).toMatchObject({ result: 'broken', reason: 'start' })
  })

  it('닫힌 조각이 비었다', () => {
    put(2, [])
    expect(checkAudit(dir, 'local').segments[1]).toMatchObject({ result: 'broken', reason: 'empty' })
  })

  it('닫힌 조각에 반쪽 줄이 있다 — 크래시의 흔적은 지금 조각에만 생긴다', () => {
    fs.appendFileSync(seg(1), '{"half')
    expect(checkAudit(dir, 'local').segments[0]).toMatchObject({ result: 'broken', line: 3 })
  })

  /** 읽혔는데 우리 것이 아닌 줄이다. 「읽지 못했다」 로 말하면 운영자가 그 조각을 옮긴다. */
  it('깊게 겹친 줄도 깨진 줄이다', () => {
    put(2, [linesOf(2)[0] ?? '', `{"a":${'['.repeat(20_000)}${']'.repeat(20_000)}}`])
    expect(checkAudit(dir, 'local').segments[1]).toMatchObject({ result: 'broken', records: 1, line: 2, reason: '손상된 줄' })
  })

  /** 앞 조각이 없으면 첫 줄이 스스로 말하는 시작을 받는다. 그 값은 믿을 수 없는 바이트다. */
  it.each([['글자', '"3"'], ['음수', '-3'], ['0', '0']])('시작을 알 수 없는 조각의 seq 가 %s 면 깨진 것이다', (_n, v) => {
    fs.rmSync(seg(1))
    put(2, linesOf(2).map((l) => l.replace('"seq":3', `"seq":${v}`)))
    expect(checkAudit(dir, 'local').segments[1]).toMatchObject({ result: 'broken', line: 1 })
  })
})

/** 정규형 비교를 겨우 지난 깊이가 해시 계산에서 넘칠 수 있다. */
it('해시를 셈할 수 없는 레코드는 깨진 것이다', () => {
  let deep: unknown = 0
  for (let i = 0; i < 20_000; i += 1) deep = [deep]
  const row = sink().append('local', ev('A'))
  expect(verifyChain([{ ...row, detail: deep } as unknown as AuditRecord], undefined, 'local')).toEqual({ ok: false, brokenAt: 1, reason: 'hash' })
})

describe('옮겨 둔 조각은 조작이 아니라 「없다」 다', () => {
  it('앞에서부터 옮겼다 — 남은 것은 앵커까지 이어진다', () => {
    seed(7)
    fs.rmSync(seg(1))
    fs.rmSync(seg(2))
    expect(checkAudit(dir, 'local').segments).toEqual([
      { file: 'local.jsonl', to: 'local+2.jsonl', result: 'missing', records: 0 },
      { file: 'local+3.jsonl', result: 'ok', records: 2, first: 5 },
      { file: 'local+4.jsonl', result: 'ok', records: 1, first: 7 },
    ])
  })

  it('가운데 하나만 없다', () => {
    seed(7)
    fs.rmSync(seg(2))
    expect(checkAudit(dir, 'local').segments.map((s) => [s.file, s.result])).toEqual([
      ['local.jsonl', 'ok'],
      ['local+2.jsonl', 'missing'],
      ['local+3.jsonl', 'ok'],
      ['local+4.jsonl', 'ok'],
    ])
    expect(checkAudit(dir, 'local').segments[1]).not.toHaveProperty('to')
  })

  /** 하나씩 세면 앵커의 숫자 하나가 이 명령을 끝나지 않게 한다. */
  it('앵커의 조각 번호가 아무리 커도 있는 파일만큼만 센다', () => {
    seed(3)
    const last = { seq: 3, hash: 'x' }
    fs.writeFileSync(anchorFile(), JSON.stringify({ segment: Number.MAX_SAFE_INTEGER, from: last, tail: last }))
    expect(checkAudit(dir, 'local').segments).toEqual([
      { file: 'local.jsonl', result: 'ok', records: 2, first: 1 },
      { file: 'local+2.jsonl', result: 'ok', records: 1, first: 3 },
      { file: 'local+3.jsonl', to: 'local+9007199254740990.jsonl', result: 'missing', records: 0 },
      { file: 'local+9007199254740991.jsonl', result: 'ok', records: 0 },
    ])
  })

  it('옮긴 뒤 남은 조각의 조작은 여전히 잡는다', () => {
    seed(7)
    fs.rmSync(seg(1))
    put(2, linesOf(2).slice(0, 1))
    expect(results()).toEqual(['missing', 'ok', 'broken', 'ok'])
  })

  describe('세는 사이에 옮겼다', () => {
    /** `file` 을 `n` 번째로 열기 직전에 옮긴다. */
    const movedBeforeOpen = (file: string, n: number): void => {
      const real = fs.openSync
      let seen = 0
      vi.spyOn(fs, 'openSync').mockImplementation(((...a: Parameters<typeof fs.openSync>) => {
        if (a[0] === file && ++seen === n) fs.rmSync(file)
        return real(...a)
      }))
    }

    it('이름을 읽은 뒤 열기 전', () => {
      seed(7)
      movedBeforeOpen(seg(1), 1)
      expect(results()).toEqual(['missing', 'ok', 'ok', 'ok'])
    })

    it.each([1, 2])('앞을 모르는 조각은 두 번 연다 — %i 번째 앞', (n) => {
      seed(7)
      fs.rmSync(seg(1))
      movedBeforeOpen(seg(2), n)
      expect(results()).toEqual(['missing', 'missing', 'ok', 'ok'])
    })

    it('깨진 줄을 이미 봤으면 깨진 것이다', () => {
      seed(7)
      put(2, linesOf(2).map((l) => l.replace('E3', 'XX')))
      const [open, close] = [fs.openSync, fs.closeSync]
      let fd: number | undefined
      vi.spyOn(fs, 'openSync').mockImplementation(((...a: Parameters<typeof fs.openSync>) => {
        const got = open(...a)
        if (a[0] === seg(2)) fd = got
        return got
      }))
      vi.spyOn(fs, 'closeSync').mockImplementation((x) => {
        close(x)
        if (x !== fd) return
        fd = undefined // 번호는 다시 쓰인다
        fs.rmSync(seg(2))
      })
      expect(results()).toEqual(['ok', 'broken', 'ok', 'ok'])
      expect(fs.existsSync(seg(2)), '전제: 정말 옮겨졌다').toBe(false)
    })
  })

  it('지금 조각이 없는 것은 깨진 것이다 — 부팅도 거부한다', () => {
    seed(7)
    fs.rmSync(seg(4))
    expect(results()).toEqual(['ok', 'ok', 'ok', 'broken'])
    expect(boots()).toBe(false)
  })
})

describe('크래시의 흔적', () => {
  it('끝나지 않은 줄 — 깨진 것이 아니라 다음 부팅이 잇는 것이다', () => {
    seed(3)
    fs.appendFileSync(seg(2), '{"half')
    expect(checkAudit(dir, 'local')).toMatchObject({ trace: 'torn-tail', segments: [{ result: 'ok' }, { result: 'ok', records: 1 }] })
    expect(boots()).toBe(true)
  })
  it('앵커가 한 줄 뒤', () => {
    seed(3)
    const behind = fs.readFileSync(anchorFile())
    sink().append('local', ev('LAST'))
    fs.writeFileSync(anchorFile(), behind)
    expect(checkAudit(dir, 'local')).toMatchObject({ trace: 'anchor-behind', segments: [{ result: 'ok' }, { result: 'ok', records: 2 }] })
    expect(boots()).toBe(true)
  })
  it('첫 줄만 적고 죽어 앵커가 아직 없다 — 지워진 앵커가 아니다', () => {
    seed(1)
    fs.rmSync(anchorFile())
    expect(checkAudit(dir, 'local')).toEqual({
      segments: [{ file: 'local.jsonl', result: 'ok', records: 1, first: 1 }],
      trace: 'anchor-behind',
    })
    expect(boots()).toBe(true)
  })

  it('두 줄 뒤처진 것은 흔적이 아니다', () => {
    const s = createFileAuditSink(dir, () => new Date(0))
    s.append('local', ev('A'))
    const behind = fs.readFileSync(anchorFile())
    s.append('local', ev('B'))
    s.append('local', ev('C'))
    fs.writeFileSync(anchorFile(), behind)
    expect(checkAudit(dir, 'local')).toMatchObject({ segments: [{ result: 'broken', reason: 'anchor' }] })
    expect(boots()).toBe(false)
  })
})

describe('앵커', () => {
  it('앵커보다 뒤의 조각이 있으면 깨진 것이다', () => {
    seed(2)
    const old = fs.readFileSync(anchorFile())
    sink().append('local', ev('C'))
    fs.writeFileSync(anchorFile(), old)
    expect(checkAudit(dir, 'local').segments).toMatchObject([{ result: 'ok' }, { file: 'local+2.jsonl', result: 'broken', reason: 'later' }])
    expect(boots()).toBe(false)
  })
  it('손상된 앵커는 깨진 것이고 읽지 못한 앵커는 모르는 것이다', () => {
    seed(3)
    fs.writeFileSync(anchorFile(), '{"seq":')
    expect(checkAudit(dir, 'local')).toMatchObject({ anchor: { result: 'broken' } })
    fs.rmSync(anchorFile())
    fs.mkdirSync(anchorFile())
    expect(checkAudit(dir, 'local')).toMatchObject({ anchor: { result: 'unreadable' } })
  })
  it('기록이 없으면 조각도 없다', () => {
    expect(checkAudit(dir, 'local')).toEqual({ segments: [] })
    expect(checkAudit(path.join(dir, 'none'), 'local')).toEqual({ segments: [] })
  })
  it('서버가 뜨기만 했으면 빈 조각 하나다', () => {
    sink().probeWritable('local')
    expect(checkAudit(dir, 'local')).toEqual({ segments: [{ file: 'local.jsonl', result: 'ok', records: 0 }] })
  })
})

it('읽지 못한 조각을 깨졌다고 하지 않는다', () => {
  seed(7)
  fs.rmSync(seg(2))
  fs.mkdirSync(seg(2))
  expect(results()).toEqual(['ok', 'unreadable', 'ok', 'ok'])
})

/** 도는 서버가 앵커를 옮기는 사이에 읽는다. 앞선 읽기의 끝에서 이어 세고, 그 사이 지워진 줄에 속지 않는다. */
describe('읽는 동안 체인이 자란다', () => {
  /** 앵커를 `n` 번째로 읽은 직후에 `act` 를 한 번 한다. */
  const afterAnchorRead = (n: number, act: () => void): void => {
    const real = fs.readFileSync
    let seen = 0
    vi.spyOn(fs, 'readFileSync').mockImplementation(((...a: Parameters<typeof fs.readFileSync>) => {
      const got = real(...a)
      if (a[0] === anchorFile()) {
        seen += 1
        if (seen === n) act()
      }
      return got
    }))
  }

  it('여러 줄이 더 붙었다', () => {
    seed(1)
    const s = createFileAuditSink(dir, () => new Date(0))
    afterAnchorRead(1, () => {
      for (let i = 0; i < 5; i += 1) s.append('local', ev('MORE'))
    })
    const got = checkAudit(dir, 'local')
    expect(got).toEqual({ segments: [{ file: 'local.jsonl', result: 'ok', records: 6, first: 1 }] })
  })

  /** 앵커는 언제나 갈아 끼우므로 없는 순간이 없다 — 없어졌으면 누가 지운 것이다. */
  it('앵커가 없어졌다 — 온전하다고 하지 않는다', () => {
    seed(7)
    afterAnchorRead(1, () => fs.rmSync(anchorFile()))
    expect(checkAudit(dir, 'local').anchor).toEqual({ result: 'broken', reason: '세는 사이에 앵커가 없어졌다' })
  })

  it('조각이 넘어갔다', () => {
    seed(1)
    afterAnchorRead(1, () => seed(6))
    expect(checkAudit(dir, 'local').segments.map((s) => [s.result, s.records])).toEqual([['ok', 2], ['ok', 2], ['ok', 2], ['ok', 1]])
  })

  /** 회전한 앵커의 끝은 앞 조각의 끝과 같다 — 조각 번호를 보지 않으면 앵커가 그대로인 줄 안다. */
  describe('회전만 하고 첫 줄의 앵커는 아직이다', () => {
    let rotated: () => void
    beforeEach(() => {
      seed(2)
      const before = fs.readFileSync(anchorFile())
      sink().append('local', ev('C'))
      const { segment, from } = JSON.parse(fs.readFileSync(anchorFile(), 'utf8')) as { segment: number; from: unknown }
      const first = fs.readFileSync(seg(2))
      fs.rmSync(seg(2))
      fs.writeFileSync(anchorFile(), before)
      rotated = () => {
        fs.writeFileSync(anchorFile(), JSON.stringify({ segment, from, tail: from }))
        fs.writeFileSync(seg(2), first)
      }
    })

    it('새 조각을 앵커보다 뒤의 조각이라 하지 않는다', () => {
      afterAnchorRead(1, () => rotated())
      expect(checkAudit(dir, 'local')).toEqual({
        segments: [
          { file: 'local.jsonl', result: 'ok', records: 2, first: 1 },
          { file: 'local+2.jsonl', result: 'ok', records: 1, first: 3 },
        ],
        trace: 'anchor-behind',
      })
    })

    it('앞 조각이 깨졌어도 그렇다', () => {
      put(1, linesOf(1).map((l) => l.replace('E1', 'XX')))
      afterAnchorRead(1, () => rotated())
      expect(checkAudit(dir, 'local').segments).toMatchObject([{ file: 'local.jsonl', result: 'broken', line: 2 }])
    })
  })

  /** 앵커 뒤의 줄은 아직 바뀔 수 있다 — 거기서 막힌 것으로 답하지 않는다. */
  it('앵커 뒤의 줄이 바뀌는 중이었다', () => {
    const wide = () => createFileAuditSink(dir, () => new Date(0))
    wide().append('local', ev('A'))
    const kept = fs.readFileSync(seg(1))
    fs.appendFileSync(seg(1), `{"half${NL}`)
    const real = fs.closeSync
    let done = false
    vi.spyOn(fs, 'closeSync').mockImplementation((fd) => {
      real(fd)
      if (done) return
      done = true
      fs.writeFileSync(seg(1), kept)
      for (const c of ['B', 'C']) wide().append('local', ev(c))
    })
    expect(checkAudit(dir, 'local')).toEqual({ segments: [{ file: 'local.jsonl', result: 'ok', records: 3, first: 1 }] })
  })

  /** 다시 세기를 앵커가 멈출 때까지 미루면, 깨진 체인에 서버가 계속 적는 동안 끝나지 않는다. */
  it('가운데 줄이 깨졌으면 앵커가 계속 움직여도 답한다', () => {
    const s = createFileAuditSink(dir, () => new Date(0))
    for (const c of ['A', 'B', 'C']) s.append('local', ev(c))
    put(1, linesOf(1).map((l) => l.replace('"B"', '"X"')))
    const real = fs.readFileSync
    let reads = 0
    vi.spyOn(fs, 'readFileSync').mockImplementation(((...a: Parameters<typeof fs.readFileSync>) => {
      const got = real(...a)
      if (a[0] === anchorFile() && (reads += 1) < 50) {
        vi.mocked(fs.readFileSync).mockImplementationOnce(real)
        s.append('local', ev('MORE'))
      }
      return got
    }))
    expect(checkAudit(dir, 'local').segments).toMatchObject([{ result: 'broken', line: 2, reason: 'hash' }])
    expect(reads).toBeLessThan(10)
  })

  /** 앵커를 못 옮긴 기록은 되돌려지고 다른 줄이 그 자리에 온다. 되돌려진 줄을 센 채로 이어 읽으면 멀쩡한 체인을 깨졌다고 한다. */
  it('되돌려진 줄을 읽었다가 다른 줄이 그 자리에 왔다', () => {
    const wide = () => createFileAuditSink(dir, () => new Date(0))
    wide().append('local', ev('A'))
    const kept = [fs.readFileSync(seg(1)), fs.readFileSync(anchorFile())] as const
    wide().append('local', ev('ROLLED-BACK'))
    fs.writeFileSync(anchorFile(), kept[1]) // 줄은 있고 앵커는 아직이다
    const real = fs.closeSync
    let done = false
    vi.spyOn(fs, 'closeSync').mockImplementation((fd) => {
      real(fd)
      if (done) return
      done = true
      fs.writeFileSync(seg(1), kept[0])
      for (const c of ['B', 'C']) wide().append('local', ev(c))
    })
    expect(checkAudit(dir, 'local')).toEqual({ segments: [{ file: 'local.jsonl', result: 'ok', records: 3, first: 1 }] })
  })
})

it('아무것도 만들거나 고치지 않는다 — 흔적이 있어도 잠금 파일이 없어도', () => {
  seed(3)
  fs.appendFileSync(seg(2), '{"half')
  fs.rmSync(auditFilesOf(dir, 'local').lock)
  const snap = (): unknown => fs.readdirSync(dir).map((f) => [f, fs.readFileSync(path.join(dir, f), 'utf8'), fs.statSync(path.join(dir, f)).mtimeMs])
  const before = snap()
  const opened: unknown[] = []
  const real = fs.openSync
  vi.spyOn(fs, 'openSync').mockImplementation((...a: Parameters<typeof fs.openSync>) => {
    opened.push(a[1])
    return real(...a)
  })
  checkAudit(dir, 'local')
  vi.restoreAllMocks()
  expect(opened.length).toBeGreaterThan(0)
  expect(new Set(opened)).toEqual(new Set(['r']))
  expect(snap()).toEqual(before)
})
