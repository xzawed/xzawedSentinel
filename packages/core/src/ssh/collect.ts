export type RawResult = {
  readonly stdout: Buffer
  readonly stderr: Buffer
  readonly bytesRawStdout: number
  readonly bytesRawStderr: number
  readonly truncated: boolean
  readonly exitCode: number | null
  readonly exitSignal: string | null
  readonly coreDumped: boolean
  readonly timedOut: boolean
}

/** ssh2 `ClientChannel` 중 우리가 쓰는 표면만. 테스트에서 페이크로 대체 가능하게 좁혔다. */
export type ChannelLike = {
  on(event: string, listener: (...args: never[]) => void): unknown
  close(): void
  stderr: { on(event: string, listener: (...args: never[]) => void): unknown }
}

type CollectOptions = {
  readonly maxBytes: number
  readonly timeoutMs: number
  readonly signal: AbortSignal
}

/**
 * 두 스트림이 나눠 쓰는 **공유 예산** (B-45 · Grok 라운드19 R19-02).
 *
 * 초판은 `new Cap(opts.maxBytes)` 를 stdout·stderr 에 하나씩 줬다. 그러면 설정에
 * `maxOutputBytes: 102400` 을 적은 운영자가 **최대 204,800 바이트**를 받는다 —
 * 스펙 §6-5 는 상수를 하나로 규정하는데 구현이 둘로 늘렸다. 적대적 원격은 두 스트림을
 * 모두 채워 이를 확정적으로 유발할 수 있고, `bytesReturned` 가 설정 상한을 넘는 숫자로
 * 감사에 남는다.
 */
class Budget {
  private remaining: number
  constructor(max: number) {
    this.remaining = max
  }
  /** 이번 청크에 내줄 수 있는 바이트. 음수가 되지 않는다. */
  take(want: number): number {
    const give = Math.min(want, this.remaining)
    this.remaining -= give
    return give
  }
}

/** 상한을 넘어도 총 바이트는 계속 센다 — 감사·봉투가 원래 크기를 보고해야 하기 때문. */
class Cap {
  private readonly parts: Buffer[] = []
  private kept = 0
  total = 0

  constructor(private readonly budget: Budget) {}

  push(chunk: Buffer | string): void {
    // encoding 이 켜지면 ssh2 는 string 을 낸다. Buffer 로 정규화하지 않으면
    // subarray 가 없어 던지고, 바이트 상한이 문자 길이로 바뀐다.
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), 'utf8')
    this.total += buf.length
    const room = this.budget.take(buf.length)
    if (room <= 0) return
    const wanted = buf.length <= room ? buf : buf.subarray(0, room)
    /**
     * **R31-01 — 반드시 사본을 보관한다 (라운드31, 실측).**
     *
     * ssh2 의 `bufferSlice` 는 `new FastBuffer(buf.buffer, byteOffset, len)` 로
     * **공유 ArrayBuffer 위의 뷰**를 만든다(`lib/protocol/utils.js`, 실물 확인).
     * TCP `data` 도 풀링된 슬랩일 수 있다. 뷰를 그대로 붙잡으면 **다음 패킷이 이미
     * 수집한 바이트를 덮는다.** 실측에서 `"hello"` 가 `"XXXXX"` 로 바뀌었다.
     *
     * 감사와 봉투가 **원격이 보낸 적 없는 바이트**를 보고하게 된다 —
     * 불변조건 8("검사한 값 = 실행된 값")의 출력 쪽이다.
     *
     * `Buffer.concat` 시점에 복사하는 것으로는 늦다 — 그때는 이미 덮인 뒤다.
     */
    const slice = Buffer.from(wanted)
    this.parts.push(slice)
    this.kept += slice.length
  }

  get truncated(): boolean {
    return this.total > this.kept
  }

  /**
   * **B-1 — UTF-8 코드포인트 경계까지 후퇴시킨 뒤 돌려준다.**
   *
   * 바이트 `subarray` 는 멀티바이트 문자 중간에서 끊는다. 그 상태로 `toString('utf8')`
   * 하면 U+FFFD 가 생겨 **봉투 본문의 마지막 글자가 원본과 다른 바이트**가 된다.
   * `bytesReturned` 숫자는 맞으므로 길이만 보는 테스트는 이것을 놓친다.
   *
   * 후퇴로 버린 바이트는 `truncated: true` 에 이미 포함되므로 새 필드는 없다.
   * 상한에 걸리지 않았으면 후퇴하지 않는다 — 정상 출력의 마지막 글자를 잘라내면 안 된다.
   */
  buffer(): Buffer {
    const b = Buffer.concat(this.parts, this.kept)
    return this.truncated ? b.subarray(0, utf8BoundaryBefore(b, b.length)) : b
  }
}

/**
 * `buf` 의 `end` 위치가 UTF-8 문자 경계가 되도록 뒤로 물린 인덱스.
 *
 * UTF-8 연속 바이트는 `10xxxxxx`(0x80~0xBF)다. 선두 바이트를 만날 때까지 물린 뒤,
 * 그 문자가 통째로 들어와 있으면 그대로 두고 아니면 그 문자를 통째로 버린다.
 * 최대 3바이트만 물리므로 유계다.
 *
 * `i === 0` 은 **선두 바이트가 아예 없는 조각**이다(연속 바이트로만 시작하는 절단).
 * 그때 `end` 를 그대로 주면 `toString('utf8')` 이 U+FFFD 를 만든다 — 0 이 맞다.
 */
function utf8BoundaryBefore(buf: Buffer, end: number): number {
  let i = end
  while (i > 0 && ((buf[i - 1] ?? 0) & 0xc0) === 0x80) i--
  if (i === 0) return 0
  const lead = buf[i - 1] ?? 0
  const need = lead >= 0xf0 ? 4 : lead >= 0xe0 ? 3 : lead >= 0xc0 ? 2 : 1
  return i - 1 + need <= end ? end : i - 1
}

export function collectChannel(ch: ChannelLike, opts: CollectOptions): Promise<RawResult> {
  return new Promise<RawResult>((resolve) => {
    // B-45. 예산은 **하나**다. 두 Cap 이 각자 maxBytes 를 들면 총량이 2배가 된다.
    const budget = new Budget(opts.maxBytes)
    const out = new Cap(budget)
    const err = new Cap(budget)
    let exitCode: number | null = null
    let exitSignal: string | null = null
    let coreDumped = false
    let timedOut = false
    let settled = false

    const timers: NodeJS.Timeout[] = []
    const later = (fn: () => void, ms: number): void => {
      const t = setTimeout(fn, ms)
      // 장수명 프로세스에서 타이머가 이벤트 루프를 잡지 않게 한다.
      if (typeof (t as { unref?: () => void }).unref === 'function') {
        ;(t as { unref: () => void }).unref()
      }
      timers.push(t)
    }

    /**
     * `ch.close()` 를 부른 뒤에도 채널이 close/end 를 내지 않는 상태가 있다(이미 destroy
     * 됐거나 네트워크가 반쯤 죽은 경우). grace 없이 두면 Promise 가 영원히 대기해 MCP
     * 호출이 클라이언트 idle(30분)까지 점유된다.
     *
     * **R31-02 — `close()` 자체가 던질 수 있다 (라운드31, 실측).**
     * 초판은 `ch.close()` 를 감싸지 않았다. 던지면 **grace 타이머가 걸리지 않고**
     * `finishNow` 도 안 돌아 Promise 가 영원히 대기하며, 그 throw 는 타이머 콜백에서
     * 나오므로 Node 에서 **uncaught** 다 — 장수명 서버라면 프로세스가 죽는다.
     * 닫기는 최선 노력이고, 결말은 최선 노력에 걸지 않는다.
     */
    const GRACE_MS = 1_000
    const closeThenFinish = (): void => {
      try {
        ch.close()
      } catch {
        // 이미 죽은 채널을 닫는 것은 무해하다. 결말을 막지 못하게 한다.
      }
      later(finishNow, GRACE_MS)
    }

    later(() => {
      timedOut = true
      closeThenFinish()
    }, opts.timeoutMs)

    const onAbort = (): void => closeThenFinish()
    if (opts.signal.aborted) {
      queueMicrotask(onAbort)
    } else {
      opts.signal.addEventListener('abort', onAbort, { once: true })
    }

    function finishNow(): void {
      if (settled) return
      settled = true
      for (const t of timers) clearTimeout(t)
      opts.signal.removeEventListener('abort', onAbort)
      resolve({
        stdout: out.buffer(),
        stderr: err.buffer(),
        bytesRawStdout: out.total,
        bytesRawStderr: err.total,
        truncated: out.truncated || err.truncated,
        exitCode,
        exitSignal,
        coreDumped,
        timedOut,
      })
    }

    let sawExit = false

    // 결말 뒤에 도착한 청크는 버린다. 결과 버퍼는 이미 스냅샷이지만, 계속 담으면
    // 채널이 안 닫힌 경우 메모리가 무한정 는다.
    ch.on('data', ((chunk: Buffer | string) => {
      if (!settled) out.push(chunk)
    }) as (...a: never[]) => void)
    ch.stderr.on('data', ((chunk: Buffer | string) => {
      if (!settled) err.push(chunk)
    }) as (...a: never[]) => void)
    ch.on('exit', ((code: unknown, signal: unknown, core: unknown) => {
      sawExit = true
      exitCode = typeof code === 'number' ? code : null
      exitSignal = typeof signal === 'string' ? signal : null
      coreDumped = core === true
    }) as (...a: never[]) => void)

    /**
     * ssh2 관례는 exit → close 이지만, premature close 시 close 만 오기도 한다.
     * exit 을 못 본 상태로 즉시 resolve 하면 "정상 종료 코드 0" 과 "종료 정보 없음" 이
     * 구분되지 않는다. 한 틱만 더 기다렸다가 마무리한다.
     */
    const onEnd = (): void => {
      if (sawExit) finishNow()
      else later(finishNow, 0)
    }
    ch.on('close', onEnd as (...a: never[]) => void)
    ch.on('end', onEnd as (...a: never[]) => void)
  })
}
