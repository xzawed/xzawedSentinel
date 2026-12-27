/** 한 스트림에서 남긴 것. `gapAt` 이 있으면 그 자리에서 가운데가 빠졌다 — 앞은 처음부터, 뒤는 끝까지다. */
export type Kept = { readonly bytes: Buffer; readonly gapAt?: number }

/**
 * **한 스트림의 앞과 뒤를 유계로 쥔다 (B-193).** 상한은 읽는 시점에 적용한다 — 다 받고 자르면 1GB 를 메모리에 담는다.
 *
 * 앞만 남기면 로그의 끝과 진짜 오류가 사라진다. `max` 까지는 이어 담고, 넘으면 앞 반은 두고 뒤 반을 돌려 쓴다.
 * 조각마다 버퍼를 쥐지 않으므로 한 바이트씩 온 출력도 바이트만큼만 쓴다(B-203).
 *
 * **바이트를 복사해 담는다 (R31-01).** ssh2 가 주는 것은 공유 버퍼 위의 뷰라, 붙잡으면 다음 패킷이 덮는다.
 */
export class KeptOutput {
  private buf = Buffer.alloc(0)
  private used = 0
  /** 돌려 쓰는 구간에서 가장 오래된 바이트의 자리. */
  private oldest = 0
  private readonly headMax: number
  total = 0

  constructor(private readonly max: number) {
    this.headMax = Math.ceil(max / 2)
  }

  /** 지금 쥔 메모리. */
  get held(): number {
    return this.buf.length
  }

  push(chunk: Buffer): void {
    this.total += chunk.length
    const linear = Math.min(chunk.length, this.max - this.used)
    if (linear > 0) {
      this.reserve(this.used + linear)
      chunk.copy(this.buf, this.used, 0, linear)
      this.used += linear
    }
    const ring = this.max - this.headMax
    const extra = chunk.length - linear
    if (extra <= 0 || ring === 0) return
    // 한 바퀴를 넘는 조각은 마지막 한 바퀴만 남는다.
    const skip = Math.max(0, extra - ring)
    const rest = chunk.subarray(linear + skip)
    const at = (this.oldest + skip) % ring
    const first = Math.min(rest.length, ring - at)
    rest.copy(this.buf, this.headMax + at, 0, first)
    rest.copy(this.buf, this.headMax, first)
    this.oldest = (at + rest.length) % ring
  }

  /** `share` 바이트까지 돌려준다. `share` 는 `max` 를 넘지 않는다. */
  take(share: number): Kept {
    const ring = this.buf.subarray(this.headMax, this.used)
    const kept =
      this.oldest === 0
        ? this.buf.subarray(0, this.used)
        : Buffer.concat([this.buf.subarray(0, this.headMax), ring.subarray(this.oldest), ring.subarray(0, this.oldest)])
    if (this.total <= share) return { bytes: Buffer.from(kept) }
    const headEnd = utf8End(kept, Math.ceil(share / 2))
    const tailStart = utf8Start(kept, kept.length - Math.floor(share / 2))
    return { bytes: Buffer.concat([kept.subarray(0, headEnd), kept.subarray(tailStart)]), gapAt: headEnd }
  }

  private reserve(need: number): void {
    if (need <= this.buf.length) return
    const grown = Buffer.alloc(Math.min(this.max, Math.max(need, this.buf.length * 2, 4_096)))
    this.buf.copy(grown, 0, 0, this.used)
    this.buf = grown
  }
}

/**
 * 두 스트림이 예산 하나를 나눈다 (B-45). 짧은 쪽은 온전히, 남은 것을 긴 쪽에 — **도착한 순서를 보지 않는다.** 먼저 온
 * 쪽이 다 쓰면 긴 stdout 뒤의 오류 한 줄이 통째로 사라진다.
 */
export function shareBudget(max: number, stdout: number, stderr: number): readonly [number, number] {
  const half = Math.floor(max / 2)
  const err = Math.min(stderr, Math.max(half, max - stdout))
  return [Math.min(stdout, max - err), err]
}

const isContinuation = (b: number | undefined): boolean => b !== undefined && (b & 0xc0) === 0x80

/**
 * 문자 가운데서 끊지 않도록 `end` 를 뒤로 물린다 (B-1) — 안 그러면 본문의 글자가 원격이 낸 것과 달라진다.
 * 연속 바이트는 셋을 넘지 않으므로, 셋 안에 선두가 없으면 UTF-8 이 아니다. 그때는 바이트를 버리지 않는다.
 */
function utf8End(buf: Buffer, end: number): number {
  let i = end
  while (i > 0 && end - i < 3 && isContinuation(buf[i - 1])) i -= 1
  if (i === 0) return 0
  const lead = buf[i - 1] ?? 0
  if (isContinuation(lead)) return end
  const need = lead >= 0xf0 ? 4 : lead >= 0xe0 ? 3 : lead >= 0xc0 ? 2 : 1
  return i - 1 + need <= end ? end : i - 1
}

/** 뒤쪽 조각의 시작을 문자 경계까지 앞으로 민다. */
function utf8Start(buf: Buffer, start: number): number {
  let i = start
  while (i < buf.length && i - start < 3 && isContinuation(buf[i])) i += 1
  return i
}
