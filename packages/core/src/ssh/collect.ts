import type { SentinelError } from '../errors.js'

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
  /**
   * **취소로 끝났다.** 라운드44 S44-01.
   *
   * 실측: 이 필드가 없을 때 수집 중 abort 는 "exit-status 없이 닫힘" 과 **필드가 전부
   * 같았다**(`exitCode:null · timedOut:false · truncated:false`). 그런데 **연결 전**
   * abort 는 `ABORTED` 를 던진다 — 같은 취소가 어디서 일어났느냐로 감사가 "정상 종료" 와
   * "취소" 로 갈렸다.
   *
   * 던지지 않고 **필드로** 알리는 이유: R31-02 가 "abort 는 반드시 결말이 난다" 를
   * 계약으로 못 박았고(`close()` 가 던져도), 그것을 깨면 Promise 가 영원히 대기하는
   * 경로가 되살아난다. 판정은 파이프라인이 한다.
   */
  readonly aborted: boolean
  /**
   * **종료 정보 없이 닫혔다 (B-167).** 시한도 취소도 아닌데 종료 코드도 신호도 못 봤다 — 보통 도중에 연결이
   * 끊긴 것이다. 명령이 끝났는지, 아직 도는지 우리는 모른다. 이 필드가 없던 때는 끊긴 명령이 정상 결과로 나갔다.
   */
  readonly noExitStatus: boolean
  /**
   * **출력이 오는 도중 연결이 끊겼다 (B-191).** 종료 코드는 남은 출력보다 먼저 오므로, 코드를 아는 것이 출력을 다
   * 받았다는 뜻이 아니다. 참일 때만 있다. 정하는 것은 어댑터다 — 채널만 봐서는 원격이 닫은 것과 갈리지 않는다.
   */
  readonly outputCut?: true
  /** 실행 뒤에 드러난 실패. 결과는 감사에 싣고, 모델에게는 이 오류가 간다(판정은 파이프라인). */
  readonly failure?: SentinelError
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

/**
 * **신호 이름은 원격이 보낸 문자열 그대로다 (B-167).** ssh2 는 앞에 `SIG` 만 붙인다. 이 값은 봉투 **밖**
 * (구조화 결과 · 감사)으로 나가므로, 이름 모양이 아니면 고정 토큰으로 바꾼다 — 안 그러면 악성 호스트가
 * 개행이나 지시문을 봉투 없이 내보낸다.
 */
const signalName = (signal: unknown): string | null =>
  typeof signal !== 'string' ? null : /^SIG[A-Z0-9]{1,16}$/.test(signal) ? signal : 'UNKNOWN'

type MutableExitLatch = {
  seen: boolean
  code: number | null
  signal: string | null
  coreDumped: boolean
}

/** `latchExit` 가 기록한 종료 정보. 읽는 쪽은 못 바꾼다. */
export type ExitLatch = Readonly<MutableExitLatch>

/**
 * 채널을 **손에 넣은 그 순간** `exit` 을 듣기 시작한다.
 *
 * **`exit` 은 스트림 이벤트가 아니다.** `data`·`end`·`close` 는 스트림이라 리스너가
 * 늦게 붙어도 버퍼가 흘러 살아남지만, `exit` 은 평범한 EventEmitter 이벤트라
 * **붙기 전에 발화하면 영원히 잃는다.**
 *
 * 실측(통합 스위트가 3회 중 1~2회 산발적으로 빨강이던 자리): ssh2 는 `client.exec` 의
 * 콜백 · 데이터 · EOF · exit-status · close 를 **한 소켓 읽기 안에서 연달아 동기로**
 * 발화시킨다. 어댑터는 `await openChannel(...)` 로 채널을 받으므로 `collectChannel` 이
 * 리스너를 붙이는 것은 그보다 **한 마이크로태스크 뒤**다. 그 사이를 exit 이 지나간다.
 * 계측이 확정했다 — exec 콜백 시점 리스너는 `code=0` 을 잡았고 같은 실행에서
 * `collectChannel` 은 그것을 놓쳤다. 증상은 `exitCode: null`:
 * **정상 종료한 명령이 "종료 정보 없음" 으로 감사와 봉투에 남는다.**
 *
 * 그러므로 유예 시간을 늘리는 것으로는 못 고친다(실측: 250ms 로 늘려도 그대로 빨강).
 * 고칠 자리는 **부착 시점**이지 대기 시간이 아니다.
 */
export function latchExit(ch: ChannelLike): ExitLatch {
  const latch: MutableExitLatch = { seen: false, code: null, signal: null, coreDumped: false }
  ch.on('exit', ((code: unknown, signal: unknown, core: unknown) => {
    latch.seen = true
    latch.code = typeof code === 'number' ? code : null
    latch.signal = signalName(signal)
    latch.coreDumped = core === true
  }))
  return latch
}

/**
 * `latch` 는 **호출부가 채널을 얻은 즉시** 걸어 둔 것이다(`latchExit`). 넘기지 않으면
 * 종전대로 이 함수가 직접 듣는다 — 그 경로는 부착 이전 exit 을 복구할 수 없다.
 */
export function collectChannel(ch: ChannelLike, opts: CollectOptions, latch?: ExitLatch): Promise<RawResult> {
  return new Promise<RawResult>((resolve) => {
    // B-45. 예산은 **하나**다. 두 Cap 이 각자 maxBytes 를 들면 총량이 2배가 된다.
    const budget = new Budget(opts.maxBytes)
    const out = new Cap(budget)
    const err = new Cap(budget)
    // **래치가 이미 본 것을 그대로 물려받는다.** 이 대입이 없으면 부착 이전 exit 이
    // 소실되고 정상 종료가 `exitCode: null` 로 남는다(`latchExit` 주석의 실측).
    let exitCode: number | null = latch?.seen === true ? latch.code : null
    let exitSignal: string | null = latch?.seen === true ? latch.signal : null
    let coreDumped = latch?.seen === true ? latch.coreDumped : false
    let timedOut = false
    let aborted = false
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

    const onAbort = (): void => {
      aborted = true
      closeThenFinish()
    }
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
        aborted,
        noExitStatus: !timedOut && !aborted && !sawExit && latch?.seen !== true,
      })
    }

    /**
     * **래치가 본 것을 `sawExit` 에는 싣지 않는다** (라운드43 T1-01, Grok 지적 → 채택).
     *
     * `sawExit` 는 `onEnd` 에서 "지금 끝낼까, 한 매크로태스크 더 기다릴까" 만 정한다.
     * 여기에 래치를 실으면 부착 이전 exit 경로가 **즉시 결말**로 바뀌고, 그 틱에 아직
     * 오고 있던 stdout 이 `Cap` 에 못 들어간다(실측: 래치 경로 `bytes=0` vs 유예 경로
     * `bytes=5`). `bytesRawStdout` 은 감사 레코드에 실리므로 **조용한 바이트 손실은
     * 고치려던 결함보다 나쁘다.**
     *
     * ⚠ 이 손실 자체는 새것이 아니다 — 구 코드도 `exit` 이 `close` 보다 먼저 오면
     * 똑같이 버렸다(실측 C행). 실제 ssh2 채널은 스트림이라 `close` 시점에 `data` 가 이미
     * 배출되므로 현실에서는 안 난다. 그래도 **더 관대한 쪽**을 고른다 — 이 수정이
     * 바꾸는 것은 "종료값을 잃지 않는다" 하나여야 하고, 타이밍은 건드리지 않는다.
     */
    let sawExit = false
    let ended = false

    // 결말 뒤에 도착한 청크는 버린다. 결과 버퍼는 이미 스냅샷이지만, 계속 담으면
    // 채널이 안 닫힌 경우 메모리가 무한정 는다.
    ch.on('data', ((chunk: Buffer | string) => {
      if (!settled) out.push(chunk)
    }))
    ch.stderr.on('data', ((chunk: Buffer | string) => {
      if (!settled) err.push(chunk)
    }))
    ch.on('exit', ((code: unknown, signal: unknown, core: unknown) => {
      sawExit = true
      exitCode = typeof code === 'number' ? code : null
      exitSignal = signalName(signal)
      coreDumped = core === true
      // 출력은 이미 끝났고 이제 종료 정보도 왔다. 상대가 닫아 주기를 기다릴 까닭이 없다.
      if (ended) later(finishNow, 0)
    }))

    /**
     * ssh2 관례는 exit → close 이지만, premature close 시 close 만 오기도 한다.
     * exit 을 못 본 상태로 즉시 resolve 하면 "정상 종료 코드 0" 과 "종료 정보 없음" 이
     * 구분되지 않는다. 한 틱만 더 기다렸다가 마무리한다.
     */
    /**
     * **`end` 는 종단이 아니다 — exit-status 가 아직 오는 중일 수 있다 (B-117).**
     *
     * 와이어 순서는 `CHANNEL_EOF` → `exit-status` → `CHANNEL_CLOSE` 다. ssh2 는
     * `exit-status` 에서 **동기로** `emit('exit')` 하고(`client.js:670-671`), `end` 는
     * `push(null)` 이 만드는 **스트림 이벤트**다(`utils.js:49-50`). 보통은 둘이 같은
     * read 에서 처리돼 exit 이 먼저 보인다 — 계측상 120회 중 104회가 그랬다.
     *
     * **그러나 EOF 와 exit-status 가 다른 read 에 나뉘면 `end` 가 먼저 난다.** 초판은
     * 그때 `later(finishNow, 0)` 로 **매크로태스크 한 번**만 기다렸는데, `setTimeout(0)`
     * 은 다음 루프 반복의 **타이머 단계**에서 발화하고 아직 안 읽은 패킷은 **poll 단계**
     * 에서 온다 — 타이머가 패킷을 앞지른다. CI 가 dash 상자에서 그것을 재현했고(B-117),
     * 로컬 150회는 전부 초록이었다.
     *
     * ⚠ **기다리는 유예를 두지 않는다 (B-167).** 한때 1초만 기다렸는데, 그것은 `end` 를 「명령이 끝났다」 로
     * 읽은 것이다. 출력을 전부 돌린 명령(`exec >log 2>&1; …`)은 **도는 동안** EOF 가 먼저 온다 — 3초짜리
     * 명령이 1.3초에 「종료 정보 없음」 으로 돌아왔다(실측). 이제 종료 정보나 `close` 가 올 때까지 기다리고,
     * 둘 다 안 오면 `timeoutMs` 가 끝낸다.
     *
     * 이미 종료 정보를 본 경우는 갈린다. `sawExit` 면 바로 끝내고, 래치만 봤으면 **한 틱**을 줘서 남은
     * stdout 을 배출한다(라운드43 T1-01: 즉시 끝내면 `bytes=0`, 한 틱 주면 `bytes=5`).
     */
    const onEnd = (terminal: boolean): void => {
      ended = true
      if (sawExit) finishNow()
      else if (terminal || latch?.seen === true) later(finishNow, 0)
    }
    /**
     * ⚠ **`close` 와 `end` 는 다른 패킷에서 온다 (실측).**
     *
     * `close` 는 `CHANNEL_CLOSE` 에서 오고 그 패킷은 **exit-status 뒤**다 — 이 시점에
     * exit 이 없으면 영영 안 온다(premature close). 그래서 **종단**이고 기다리지 않는다.
     *
     * `end` 는 `CHANNEL_EOF` 에서도 난다(`client.js:697-698` 의 `push(null)`). 그 패킷은
     * **exit-status 앞**이므로 `end` 뒤에 exit 이 올 수 있다 — 거기만 유예가 필요하다.
     *
     * 둘을 같은 핸들러로 묶어 두면 둘 중 하나가 반드시 틀린다: `close` 에서 기다리면
     * premature close 가 시한까지 붙들리고, `end` 에서 안 기다리면 B-117 이 되살아난다.
     */
    ch.on('close', (() => onEnd(true)))
    ch.on('end', (() => onEnd(false)))
  })
}
