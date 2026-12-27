import fs from 'node:fs'
import path from 'node:path'
import {
  BrokenChain,
  FIRST_HEAD,
  eachLine,
  namesIn,
  parseLine,
  readHead,
  scan,
  startOf,
  traceOf,
  type Anchor,
  type Head,
  type Tail,
  type VerifyResult,
} from './chain.js'
import { auditFilesOf, auditSegmentOf, auditSegmentsIn } from './files.js'

/**
 * `missing` 은 `broken` 이 아니다 — 닫힌 조각은 운영자가 옮길 수 있다. `unreadable` 도 아니다 — 모르는 것이다.
 *
 * ⚠ 체인에서 온 값은 **수만** 싣는다(`first` 는 정수임을 확인한 것이다). 레코드의 내용은 원격과 모델이 고른 바이트라 이 결과에
 * 들어가지 않는다.
 */
export type SegmentCheck = {
  readonly file: string
  /** 이어서 없는 조각이 둘 이상이면 그 마지막이다(`missing` 만). */
  readonly to?: string
  readonly result: 'ok' | 'missing' | 'broken' | 'unreadable'
  /** 이어진다고 확인한 기록의 수. */
  readonly records: number
  /** 그 첫 기록의 `seq`. 하나도 없으면 없다. */
  readonly first?: number
  /** 깨진 줄 — 이 파일 안에서 센다. */
  readonly line?: number
  readonly reason?: string
}
export type AuditCheck = {
  readonly segments: readonly SegmentCheck[]
  /** 앵커에서 막혔다. 끝을 모르므로 조각을 세지 않았다. */
  readonly anchor?: { readonly result: 'broken' | 'unreadable'; readonly reason: string }
  /** 다음 부팅이 이을 흔적이다. 도는 서버가 지금 적고 있는 줄일 수도 있다. */
  readonly trace?: 'anchor-behind' | 'torn-tail'
}

const broken = (reason: string, brokenAt?: number): BrokenChain =>
  new BrokenChain({ ok: false, reason, ...(brokenAt === undefined ? {} : { brokenAt }) })
const same = (a: Anchor, b: Anchor): boolean => a.seq === b.seq && a.hash === b.hash

/**
 * **모든 조각을 처음부터 앵커까지 센다. 아무것도 만들거나 고치지 않는다 (B-175).**
 *
 * **잠금을 잡지 않는다** — 잡으려면 잠금 파일을 만들어야 하고, 큰 체인을 세는 동안 도는 서버의 기록을 막는다. 대신 순서에
 * 기댄다: 앵커는 줄이 디스크에 닿은 뒤에만 옮겨지고 앵커까지의 줄은 다시 바뀌지 않는다. 그래서 앵커를 **먼저** 읽고 센 뒤
 * 다시 읽어, 그대로면 그 사이의 체인은 앵커의 것이거나 한 줄 앞이다(`traceOf`). 바뀌었으면 늘어난 만큼 더 센다.
 *
 * 앞 조각이 없거나 깨졌으면 다음 조각은 첫 줄이 말하는 시작을 받아 센다. 그 값은 믿을 수 없지만 뒤로 앵커까지 이어지면
 * 해시가 묶는다. 뒤에 빈 자리가 있는 조각은 안에서만 맞는 것이고, 그 빈 자리가 `missing` 으로 남는다.
 */
export function checkAudit(dir: string, tenantId: string): AuditCheck {
  const fileOf = (n: number): string => auditSegmentOf(dir, tenantId, n)
  const anchorFile = auditFilesOf(dir, tenantId).anchor
  const done: SegmentCheck[] = []
  /** 다음에 볼 조각. */
  let next = 1
  /** 앞 조각의 끝. 모르면 `undefined` 다. */
  let known: Anchor | undefined = FIRST_HEAD.from

  const report = (n: number, from: Anchor | undefined, tail: Anchor | undefined, e?: unknown): SegmentCheck => {
    const file = path.basename(fileOf(n))
    const counted = (records: number) => ({ records, ...(records > 0 && from !== undefined ? { first: from.seq + 1 } : {}) })
    if (e === undefined) return { file, result: 'ok', ...counted((tail?.seq ?? 0) - (from?.seq ?? 0)) }
    if (!(e instanceof BrokenChain)) return { file, result: 'unreadable', records: 0, reason: messageOf(e) }
    const { brokenAt, reason = '' }: VerifyResult = e.verdict
    if (brokenAt === undefined) return { file, result: 'broken', ...counted((tail?.seq ?? from?.seq ?? 0) - (from?.seq ?? 0)), reason }
    const line = brokenAt - (from?.seq ?? 0)
    // 첫 줄이 앞을 가리키지 않는 것은 이 조각보다 앞 조각의 끝이 달라진 것일 때가 많다.
    const start = line === 1 && (reason === 'seq' || reason === 'prevHash')
    return { file, result: 'broken', ...counted(line - 1), line, reason: start ? 'start' : reason }
  }

  const missing = (first: number, last: number): void => {
    const to = first === last ? {} : { to: path.basename(fileOf(last)) }
    done.push({ file: path.basename(fileOf(first)), ...to, result: 'missing', records: 0 })
    known = undefined
  }

  const closed = (n: number): void => {
    const file = fileOf(n)
    let from = known
    known = undefined
    try {
      from ??= claimedStart(file, n)
      const { tail, torn } = scan(file, tenantId, startOf(n, from))
      if (torn.length > 0) throw broken('끝나지 않은 줄', tail.seq + 1)
      // 회전은 찬 조각만 닫는다.
      if (tail.size === 0) throw broken('empty')
      done.push(report(n, from, tail))
      known = tail
    } catch (e) {
      // 이름을 읽은 뒤에 옮겼을 수 있고, 없는 파일은 빈 파일로 읽힌다. 깨진 줄을 봤으면 그 뒤에 옮겨졌어도 깨진 것이다.
      if (e instanceof BrokenChain && e.verdict.reason === 'empty' && !fs.existsSync(file)) return missing(n, n)
      done.push(report(n, from, undefined, e))
    }
  }

  const present = (): number[] => auditSegmentsIn(namesIn(dir), tenantId)
  /** `end` 앞의 조각들. 있는 파일을 따라간다 — 번호를 하나씩 세면 앵커의 숫자 하나가 이 명령을 끝나지 않게 한다. */
  const closedBefore = (end: number): void => {
    for (const n of present().filter((n) => n >= next && n < end)) {
      if (next < n) missing(next, n - 1)
      closed(n)
      next = n + 1
    }
    if (next < end) missing(next, end - 1)
    next = end
  }

  let head: Head | undefined
  try {
    head = readHead(anchorFile)
    if (head === undefined && present().length === 0) return { segments: [] }
  } catch (e) {
    return { segments: [], anchor: anchorProblem(e) }
  }

  /** 이 조각에서 이미 센 곳. 앵커가 옮겨졌으면 거기서 잇는다 — 처음부터 다시 세면 바쁜 서버를 따라잡지 못한다. */
  let from: Tail | undefined
  for (;;) {
    const at: Head = head ?? FIRST_HEAD
    if (next < at.segment) {
      from = undefined
      try {
        closedBefore(at.segment)
      } catch (e) {
        return { segments: done, anchor: anchorProblem(e) }
      }
    }
    const start = startOf(at.segment, at.from)
    let got: { tail: Tail; torn: Buffer } | undefined
    let problem: unknown
    let later: number[]
    let now: Head | undefined
    try {
      if (known !== undefined && !same(known, at.from)) throw broken('start')
      got = scan(fileOf(at.segment), tenantId, from ?? start)
    } catch (e) {
      problem = e
    }
    try {
      later = present().filter((n) => n > at.segment)
      now = readHead(anchorFile)
    } catch (e) {
      return { segments: done, anchor: anchorProblem(e) }
    }
    // 우리 코드는 앵커를 갈아 끼울 뿐 지우지 않는다. 옛 앵커와 맞는다고 온전하다 하면 지운 것이 0 으로 나간다.
    if (head !== undefined && now === undefined) {
      return { segments: done, anchor: { result: 'broken', reason: '세는 사이에 앵커가 없어졌다' } }
    }
    const moved = now !== undefined && (now.segment !== at.segment || !same(now, at))
    // 앵커까지의 줄은 다시 바뀌지 않는다. 처음부터 세다가 그 안에서 막혔으면 앵커가 움직여도 답은 같다.
    const settled =
      problem !== undefined && from === undefined && !(problem instanceof BrokenChain && (problem.verdict.brokenAt ?? 0) > at.seq)
    if (moved && !settled) {
      head = now
      from = got?.tail
      continue
    }
    let trace: AuditCheck['trace']
    try {
      if (got !== undefined) trace = traceOf(got.tail, got.torn, at)
    } catch (e) {
      problem = e
    }
    // 이어서 센 것이 어긋났으면 그 사이 되돌려진 줄을 물고 있었을 수 있다. 처음부터 한 번 더 센다.
    if (problem !== undefined && from !== undefined) {
      from = undefined
      continue
    }
    done.push(report(at.segment, start, got?.tail, problem))
    if (!moved) for (const n of later) done.push({ file: path.basename(fileOf(n)), result: 'broken', records: 0, reason: 'later' })
    return { segments: done, ...(trace === undefined ? {} : { trace }) }
  }
}

const messageOf = (e: unknown): string => (e instanceof Error ? e.message : String(e))
const anchorProblem = (e: unknown): NonNullable<AuditCheck['anchor']> =>
  e instanceof BrokenChain
    ? { result: 'broken', reason: e.verdict.reason ?? '' }
    : { result: 'unreadable', reason: messageOf(e) }

/** 앞을 모르는 `n` 번째 조각의 첫 줄이 말하는 시작. 앞의 조각마다 적어도 한 줄이 있었다. */
function claimedStart(file: string, n: number): Anchor {
  let got: Anchor | undefined
  eachLine(file, 0, (bytes) => {
    const row = parseLine(bytes, 1)
    if (!Number.isSafeInteger(row.seq) || row.seq < n) throw broken('seq', 1)
    got = { seq: row.seq - 1, hash: row.prevHash }
    return false
  })
  if (got === undefined) throw broken('empty')
  return got
}
