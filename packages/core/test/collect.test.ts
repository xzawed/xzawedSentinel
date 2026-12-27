import { EventEmitter } from 'node:events'
import { describe, expect, it } from 'vitest'
import { collectChannel, latchExit, type ChannelLike } from '../src/ssh/collect.js'

/**
 * 출력 수집기. **바이트 상한은 읽는 시점에 적용한다** — 파이프라인의 truncate 단계에서
 * 자르면 1GB 출력을 메모리에 다 담은 뒤 자르게 된다. 원래 크기는 계속 세므로 감사와
 * 봉투는 정확한 수치를 낸다.
 *
 * 라운드31(사전 검증)이 계획 스니펫에서 연 것들을 아래가 잠근다. 전부 실측으로 재현했다:
 *
 *     R31-01  Cap 이 ssh2 패킷 **뷰**를 복사 없이 붙잡는다 → 다음 패킷이 이미 수집한
 *             바이트를 덮는다. 실측에서 "hello" 가 "XXXXX" 로 바뀌었다
 *     R31-02  `ch.close()` 가 던지면 grace 타이머가 안 걸리고 Promise 가 영구 대기
 */

/** ssh2 ClientChannel 을 흉내내는 최소 페이크. stdout 은 자신, stderr 은 별도 emitter. */
type Fake = ChannelLike & {
  out(s: string | Buffer): void
  err(s: string | Buffer): void
  exit(code: number | null, signal?: string, core?: boolean): void
  end(): void
  /** `CHANNEL_EOF` — 출력이 끝났다. 명령이 끝났다는 뜻이 아니다. */
  eof(): void
  /** ⚠ 카운터는 **가변 객체**로 둔다. `Object.assign` 은 getter 를 그 시점의 **값**으로
   *  복사하므로, getter 로 노출하면 영원히 0 이 실린다(실측: 두 테스트가 거짓으로 빨강). */
  readonly state: { closeCalls: number }
}

function fakeChannel(): Fake {
  const stdout = new EventEmitter()
  const stderr = new EventEmitter()
  const ch = stdout as unknown as ChannelLike & Record<string, unknown>
  ;(ch as unknown as { stderr: EventEmitter }).stderr = stderr
  const state = { closeCalls: 0 }
  ;(ch as { close: () => void }).close = () => {
    state.closeCalls += 1
    stdout.emit('close')
  }
  return Object.assign(ch, {
    out: (s: string | Buffer) => void stdout.emit('data', Buffer.isBuffer(s) ? s : Buffer.from(s, 'utf8')),
    err: (s: string | Buffer) => void stderr.emit('data', Buffer.isBuffer(s) ? s : Buffer.from(s, 'utf8')),
    exit: (code: number | null, signal?: string, core?: boolean) =>
      void stdout.emit('exit', code, signal, core),
    end: () => void stdout.emit('close'),
    eof: () => void stdout.emit('end'),
    state,
  })
}

const opts = (over: Partial<Parameters<typeof collectChannel>[1]> = {}) => ({
  maxBytes: 1024,
  timeoutMs: 5_000,
  signal: new AbortController().signal,
  ...over,
})

describe('collectChannel — 기본 수집', () => {
  it('stdout/stderr 를 모으고 exit code 를 싣는다', async () => {
    const ch = fakeChannel()
    const p = collectChannel(ch, opts())
    ch.out('hello ')
    ch.out('world')
    ch.err('warn')
    ch.exit(0)
    ch.end()
    const r = await p
    expect(r.stdout.toString()).toBe('hello world')
    expect(r.stderr.toString()).toBe('warn')
    expect(r.exitCode).toBe(0)
    expect(r.exitSignal).toBeNull()
    expect(r.truncated).toBe(false)
  })

  it('exit≠0 도 정상 결과다 — 에러가 아니다', async () => {
    const ch = fakeChannel()
    const p = collectChannel(ch, opts())
    ch.exit(2)
    ch.end()
    expect((await p).exitCode).toBe(2)
  })

  it('신호 종료는 exitCode 가 아니라 exitSignal 로 온다', async () => {
    const ch = fakeChannel()
    const p = collectChannel(ch, opts())
    ch.exit(null, 'SIGKILL', true)
    ch.end()
    const r = await p
    expect(r.exitCode).toBeNull()
    expect(r.exitSignal).toBe('SIGKILL')
    expect(r.coreDumped).toBe(true)
  })

  it('exit 을 못 보고 close 만 오면 코드가 null 이다', async () => {
    // "코드 0" 과 "종료 정보 없음" 이 구분되지 않으면 감사가 거짓을 말한다.
    const ch = fakeChannel()
    const p = collectChannel(ch, opts())
    ch.out('partial')
    ch.end()
    const r = await p
    expect(r.exitCode).toBeNull()
    expect(r.exitSignal).toBeNull()
    expect(r.stdout.toString()).toBe('partial')
  })

  it('close 뒤 같은 틱에 exit 이 오면 그것을 싣는다', async () => {
    // 라운드31 M3. `later(finishNow, 0)` 를 즉시 finishNow 로 바꾸는 mutant 를 죽인다.
    const ch = fakeChannel()
    const p = collectChannel(ch, opts())
    ch.end()
    ch.exit(0)
    expect((await p).exitCode).toBe(0)
  })

  it('문자열 청크도 바이트 기준으로 센다', async () => {
    // encoding 이 켜지면 ssh2 는 string 을 낸다.
    const ch = fakeChannel()
    const p = collectChannel(ch, opts())
    ;(ch as unknown as { emit: (e: string, v: unknown) => void }).emit('data', '한글')
    ch.exit(0)
    ch.end()
    const r = await p
    expect(r.bytesRawStdout).toBe(6) // UTF-8 3바이트 × 2
    expect(r.stdout.toString()).toBe('한글')
  })
})

describe('collectChannel — 바이트 예산 (B-45)', () => {
  it('바이트 상한에서 자르고 원래 크기를 보고한다', async () => {
    const ch = fakeChannel()
    const p = collectChannel(ch, opts({ maxBytes: 5 }))
    ch.out('0123456789')
    ch.exit(0)
    ch.end()
    const r = await p
    expect(r.stdout.toString()).toBe('01234')
    expect(r.bytesRawStdout).toBe(10)
    expect(r.truncated).toBe(true)
  })

  it('상한을 넘어도 계속 세지만 버퍼는 늘지 않는다', async () => {
    const ch = fakeChannel()
    const p = collectChannel(ch, opts({ maxBytes: 4 }))
    for (let i = 0; i < 100; i += 1) ch.out('xxxx')
    ch.exit(0)
    ch.end()
    const r = await p
    expect(r.stdout.length).toBe(4)
    expect(r.bytesRawStdout).toBe(400)
  })

  /**
   * **B-45 (Grok 라운드19 R19-02) — 예산은 두 스트림이 나눠 쓴다.**
   *
   * 초판은 `new Cap(maxBytes)` 를 stdout·stderr 에 하나씩 줬다. 그러면 설정에 102,400 을
   * 적은 운영자가 최대 204,800 을 받는다. 이 단언이 없으면 `Budget` 을 지우고 Cap 마다
   * 상한을 줘도 위 테스트들이 전부 초록이다 — 각 스트림만 보기 때문이다.
   */
  it('stdout 과 stderr 가 예산을 나눠 쓴다 — 합이 maxBytes 를 넘지 않는다', async () => {
    const ch = fakeChannel()
    const p = collectChannel(ch, opts({ maxBytes: 100 }))
    ch.out('a'.repeat(80))
    ch.err('b'.repeat(80))
    ch.exit(0)
    ch.end()
    const r = await p
    expect(r.stdout.length + r.stderr.length).toBeLessThanOrEqual(100)
    expect(r.stdout.length + r.stderr.length).not.toBe(160) // 초판(스트림당 전액)이면 160
    expect(r.truncated).toBe(true)
  })

  /**
   * **라운드32 M1 — `bytesRawStderr` 를 아무도 안 읽고 있었다.**
   *
   * stdout 은 잘린 뒤의 원래 크기가 `10`·`400` 으로 잠겨 있는데 stderr 은 텍스트와
   * 길이로만 확인됐다. 상한에 안 걸리면 `kept === total` 이라 `err.total` 을
   * `err.kept` 로 바꿔도 전부 초록이었다(실측). 감사가 "원격이 얼마나 보냈나" 를
   * 보고하는 값이므로 stdout 과 같은 지위다.
   */
  it('stderr 도 잘린 뒤 원래 크기를 보고한다', async () => {
    const ch = fakeChannel()
    const p = collectChannel(ch, opts({ maxBytes: 10 }))
    ch.out('a'.repeat(10)) // 예산을 다 쓴다
    ch.err('b'.repeat(80)) // 한 바이트도 못 받는다
    ch.exit(0)
    ch.end()
    const r = await p
    expect(r.stderr.length).toBe(0)
    expect(r.bytesRawStderr).toBe(80)
    expect(r.bytesRawStdout).toBe(10)
    expect(r.truncated).toBe(true)
  })

  it('빈 청크가 예산을 갉아먹지 않는다', async () => {
    const ch = fakeChannel()
    const p = collectChannel(ch, opts({ maxBytes: 4 }))
    for (let i = 0; i < 10; i += 1) ch.out(Buffer.alloc(0))
    ch.out('abcd')
    ch.exit(0)
    ch.end()
    const r = await p
    expect(r.stdout.toString()).toBe('abcd')
    expect(r.truncated).toBe(false)
  })
})

describe('collectChannel — UTF-8 경계 (B-1)', () => {
  /**
   * '한' 은 UTF-8 3바이트다. 상한을 4로 두면 두 번째 글자가 1바이트만 들어와 바이트
   * `subarray` 가 그 자리를 반으로 끊고 `toString('utf8')` 이 U+FFFD 를 만든다.
   * **`bytesReturned` 숫자는 맞으므로 길이만 보는 테스트는 이것을 놓친다** —
   * 그래서 U+FFFD 개수를 직접 센다.
   */
  it.each([4, 5])('멀티바이트 문자를 반으로 자르지 않는다 (maxBytes=%i)', async (maxBytes) => {
    const ch = fakeChannel()
    const p = collectChannel(ch, opts({ maxBytes }))
    ch.out(Buffer.from('한글', 'utf8'))
    ch.exit(0)
    ch.end()
    const r = await p
    const s = r.stdout.toString('utf8')
    expect([...s].filter((c) => c === '�')).toHaveLength(0)
    expect(s).toBe('한')
    expect(r.truncated).toBe(true)
  })

  it('4바이트 문자(이모지)를 반으로 자르지 않는다', async () => {
    // 라운드31 M2. `lead >= 0xf0 ? 4` 를 `3` 으로 바꾸는 mutant 를 죽인다 —
    // 계획 테스트는 3바이트 '한글' 뿐이라 4바이트 경계를 아무도 안 봤다.
    const ch = fakeChannel()
    const p = collectChannel(ch, opts({ maxBytes: 3 }))
    ch.out(Buffer.from('😀', 'utf8')) // 4바이트
    ch.exit(0)
    ch.end()
    const r = await p
    expect(r.stdout.length).toBe(0) // 통째로 버린다 — 반쪽 문자를 남기지 않는다
    expect([...r.stdout.toString('utf8')].filter((c) => c === '�')).toHaveLength(0)
    expect(r.bytesRawStdout).toBe(4)
    expect(r.truncated).toBe(true)
  })

  it('선두 바이트 없이 연속 바이트만 남아도 U+FFFD 를 만들지 않는다', async () => {
    // 라운드31 M1. `if (i === 0) return 0` 가드를 지우는 mutant 를 죽인다.
    const ch = fakeChannel()
    const p = collectChannel(ch, opts({ maxBytes: 3 }))
    ch.out(Buffer.from([0x80, 0x80, 0x9f, 0x41])) // 선두 바이트가 없는 조각
    ch.exit(0)
    ch.end()
    const r = await p
    expect([...r.stdout.toString('utf8')].filter((c) => c === '�')).toHaveLength(0)
    expect(r.stdout.length).toBe(0)
  })

  /**
   * **라운드32 M2 — 2바이트 문자가 표본에 없었다.**
   *
   * B-1 표본은 ASCII(1) · 한글(3) · 이모지(4) · 연속바이트뿐이라 `lead >= 0xc0 ? 2` 를
   * `1` 로 바꿔도 전부 초록이었다(실측). 손으로 고른 표본의 전형적인 구멍이다.
   */
  it('2바이트 문자를 반으로 자르지 않는다', async () => {
    const ch = fakeChannel()
    const p = collectChannel(ch, opts({ maxBytes: 1 }))
    ch.out(Buffer.from('é', 'utf8')) // 2바이트
    ch.exit(0)
    ch.end()
    const r = await p
    expect(r.stdout.length).toBe(0)
    expect([...r.stdout.toString('utf8')].filter((c) => c === '�')).toHaveLength(0)
    expect(r.bytesRawStdout).toBe(2)
  })

  /**
   * **라운드32 M3 — 완성된 경계에서 자르는 경우가 없었다.**
   *
   * `it.each([4, 5])` 는 둘 다 두 번째 글자 **중간**을 자른다. 그래서 필요 바이트 수를
   * 과대 추정해도(`3` → `4`) 결과가 같아 mutant 가 살아남았다(실측). 상한이 문자
   * 경계와 **정확히 맞는** 경우를 넣어야 그 줄이 산다 — 과대 추정하면 멀쩡한 마지막
   * 글자를 버린다.
   */
  it('상한이 문자 경계와 정확히 맞으면 그 글자를 남긴다', async () => {
    const ch = fakeChannel()
    const p = collectChannel(ch, opts({ maxBytes: 3 })) // '한' 이 정확히 3바이트
    ch.out(Buffer.from('한글', 'utf8'))
    ch.exit(0)
    ch.end()
    const r = await p
    expect(r.stdout.toString('utf8')).toBe('한') // 과대 추정이면 '' 이 된다
    expect(r.truncated).toBe(true)
  })

  it.each([
    ['1바이트 경계', 1, 'ab', 'a'],
    ['2바이트 경계', 2, 'éb', 'é'],
    ['3바이트 경계', 3, '한b', '한'],
    ['4바이트 경계', 4, '😀b', '😀'],
  ])('%s 에서 정확히 맞으면 남긴다', async (_label, maxBytes, input, want) => {
    // 네 폭을 전부 건다 — 어느 한 분기를 바꿔도 여기서 걸린다.
    const ch = fakeChannel()
    const p = collectChannel(ch, opts({ maxBytes }))
    ch.out(Buffer.from(input, 'utf8'))
    ch.exit(0)
    ch.end()
    expect((await p).stdout.toString('utf8')).toBe(want)
  })

  it('상한에 걸리지 않으면 마지막 글자를 자르지 않는다', async () => {
    // 후퇴 로직이 무조건 돌면 정상 출력의 끝 글자가 사라진다 — 그 회귀를 잠근다.
    const ch = fakeChannel()
    const p = collectChannel(ch, opts({ maxBytes: 1024 }))
    ch.out(Buffer.from('한글abc', 'utf8'))
    ch.exit(0)
    ch.end()
    const r = await p
    expect(r.stdout.toString('utf8')).toBe('한글abc')
    expect(r.truncated).toBe(false)
  })
})

/**
 * **R31-01 — 수집기는 청크의 사본을 보관해야 한다.**
 *
 * ssh2 의 `bufferSlice` 는 `new FastBuffer(buf.buffer, byteOffset, len)` 로 **공유
 * ArrayBuffer 위의 뷰**를 만든다(`lib/protocol/utils.js`, 실물 확인). TCP `data` 도
 * 풀링된 슬랩일 수 있다. 뷰를 그대로 붙잡으면 **다음 패킷이 이미 수집한 바이트를 덮는다.**
 *
 * 실측: 슬랩 위 뷰를 push 한 뒤 슬랩을 채우자 수집 결과가 `"hello"` → `"XXXXX"` 로 바뀌었다.
 * 감사와 봉투가 **원격이 보낸 적 없는 바이트**를 보고하게 된다 — 불변조건 8의 출력 쪽이다.
 *
 * 계획의 페이크는 청크마다 `Buffer.from(s,'utf8')` 로 새로 할당해서 이 결함을 못 본다.
 */
describe('collectChannel — 청크 소유권 (R31-01)', () => {
  it('수집한 뒤 원본 슬랩을 덮어써도 결과가 바뀌지 않는다', async () => {
    const slab = Buffer.alloc(64)
    slab.write('hello', 0, 'utf8')
    const view = slab.subarray(0, 5) // ssh2 의 bufferSlice 와 같은 형태
    expect(view.buffer).toBe(slab.buffer) // 전제: 정말 공유 뷰다

    const ch = fakeChannel()
    const p = collectChannel(ch, opts())
    ch.out(view)
    slab.fill(0x58, 0, 5) // 다음 패킷이 같은 슬랩을 덮는다
    ch.exit(0)
    ch.end()
    expect((await p).stdout.toString()).toBe('hello')
  })

  it('상한에 걸려 잘린 청크도 사본이다', async () => {
    const slab = Buffer.alloc(64)
    slab.write('abcdefgh', 0, 'utf8')
    const ch = fakeChannel()
    const p = collectChannel(ch, opts({ maxBytes: 4 }))
    ch.out(slab.subarray(0, 8))
    slab.fill(0x58, 0, 8)
    ch.exit(0)
    ch.end()
    expect((await p).stdout.toString()).toBe('abcd')
  })

  it('stderr 도 같다', async () => {
    const slab = Buffer.alloc(32)
    slab.write('warn', 0, 'utf8')
    const ch = fakeChannel()
    const p = collectChannel(ch, opts())
    ch.err(slab.subarray(0, 4))
    slab.fill(0x58, 0, 4)
    ch.exit(0)
    ch.end()
    expect((await p).stderr.toString()).toBe('warn')
  })
})

describe('collectChannel — 종료 · 타임아웃 · abort', () => {
  it('타임아웃이면 timedOut 을 세우고 채널을 닫는다', async () => {
    const ch = fakeChannel()
    const r = await collectChannel(ch, opts({ timeoutMs: 10 }))
    expect(r.timedOut).toBe(true)
    expect(ch.state.closeCalls).toBeGreaterThan(0)
  })

  it('abort 되면 채널을 닫고 즉시 끝난다', async () => {
    const ch = fakeChannel()
    const ac = new AbortController()
    const p = collectChannel(ch, opts({ signal: ac.signal }))
    ac.abort()
    const r = await p
    expect(ch.state.closeCalls).toBeGreaterThan(0)
    expect(r.timedOut).toBe(false)
  })

  /**
   * **라운드44 S44-01 — 취소를 정상 종료와 구별할 수 있어야 한다.**
   *
   * 이 필드가 없을 때 abort 결과는 "exit-status 없이 닫힘" 과 **모든 필드가 같았고**
   * (`exitCode:null · timedOut:false · truncated:false`), 파이프라인은 그것을
   * **정상 성공으로 감사에 남겼다.** 반면 연결 전 abort 는 `ABORTED` 를 던진다 —
   * 같은 취소가 어디서 일어났느냐로 증적이 갈렸다.
   *
   * 파이프라인 쪽 테스트는 페이크 어댑터로 `aborted:true` 를 넣으므로 **여기가
   * 유일하게 실제 수집기의 abort 경로를 보는 자리**다. 지우면 그 mutant 가 살아난다
   * (실측: 지웠더니 1059건 전부 초록이었다).
   */
  it('abort 는 aborted 를 세운다 — 정상 종료와 구별된다', async () => {
    const ch = fakeChannel()
    const ac = new AbortController()
    const p = collectChannel(ch, opts({ signal: ac.signal }))
    ac.abort()
    await expect(p).resolves.toMatchObject({ aborted: true })
  })

  it('타임아웃은 aborted 가 아니다 (오탐 가드)', async () => {
    const r = await collectChannel(fakeChannel(), opts({ timeoutMs: 10 }))
    expect(r.timedOut).toBe(true)
    expect(r.aborted, '타임아웃을 취소로 오해하면 안 된다').toBe(false)
  })

  it('정상 종료는 aborted 가 아니다 (오탐 가드)', async () => {
    const ch = fakeChannel()
    const p = collectChannel(ch, opts())
    ch.exit(0)
    ch.end()
    await expect(p).resolves.toMatchObject({ aborted: false, exitCode: 0 })
  })

  it('이미 abort 된 signal 도 aborted 를 세운다', async () => {
    const ac = new AbortController()
    ac.abort()
    const r = await collectChannel(fakeChannel(), opts({ signal: ac.signal }))
    expect(r.aborted).toBe(true)
  })

  it('이미 abort 된 signal 이면 아무것도 읽지 않는다', async () => {
    const ch = fakeChannel()
    const ac = new AbortController()
    ac.abort()
    const r = await collectChannel(ch, opts({ signal: ac.signal }))
    expect(r.stdout.length).toBe(0)
    expect(r.timedOut).toBe(false)
  })

  /**
   * **R31-02 — `ch.close()` 가 던져도 Promise 는 반드시 결말이 난다.**
   *
   * 계획은 `ch.close(); later(finishNow, GRACE_MS)` 였다. `close()` 가 던지면 grace
   * 타이머가 **걸리지 않고**, `finishNow` 도 안 돌며, Node 에서 타이머 콜백의 throw 는
   * uncaught 라 **장수명 서버라면 프로세스가 죽는다.** 그리고 Promise 는 영원히 대기한다.
   */
  it('close() 가 던져도 타임아웃 결말이 난다', async () => {
    const ch = fakeChannel()
    ;(ch as unknown as { close: () => void }).close = () => {
      throw new Error('close-boom')
    }
    const r = await collectChannel(ch, opts({ timeoutMs: 10 }))
    expect(r.timedOut).toBe(true)
  })

  it('close() 가 던져도 abort 결말이 난다', async () => {
    const ch = fakeChannel()
    ;(ch as unknown as { close: () => void }).close = () => {
      throw new Error('close-boom')
    }
    const ac = new AbortController()
    const p = collectChannel(ch, opts({ signal: ac.signal }))
    ac.abort()
    await expect(p).resolves.toMatchObject({ timedOut: false })
  })

  it('close() 가 채널을 안 닫아도 grace 뒤에 끝난다', async () => {
    // 이미 destroy 된 채널·반쯤 죽은 네트워크. grace 가 없으면 MCP 호출이 클라이언트
    // idle(30분)까지 점유된다.
    const ch = fakeChannel()
    ;(ch as unknown as { close: () => void }).close = () => undefined // 아무것도 안 한다
    const r = await collectChannel(ch, opts({ timeoutMs: 10 }))
    expect(r.timedOut).toBe(true)
  })

  it('결말 뒤에 도착한 데이터가 결과를 바꾸지 않는다', async () => {
    const ch = fakeChannel()
    const p = collectChannel(ch, opts())
    ch.out('before')
    ch.exit(0)
    ch.end()
    const r = await p
    ch.out('after')
    expect(r.stdout.toString()).toBe('before')
    expect(r.bytesRawStdout).toBe(6)
  })

  it('두 번 결말이 나지 않는다 — close 와 end 가 모두 와도', async () => {
    const ch = fakeChannel()
    const p = collectChannel(ch, opts())
    ch.exit(0)
    ;(ch as unknown as { emit: (e: string) => void }).emit('close')
    ch.eof()
    await expect(p).resolves.toMatchObject({ exitCode: 0 })
  })
})

/**
 * **exit 은 스트림 이벤트가 아니다 — 늦게 들으면 영원히 잃는다.**
 *
 * 실측(통합 스위트, 3회 중 1~2회 산발 실패): ssh2 는 `client.exec` 콜백 · 데이터 · EOF ·
 * exit-status · close 를 **한 소켓 읽기 안에서 연달아 동기로** 발화시킨다. 어댑터는
 * `await openChannel(...)` 로 채널을 받으므로 `collectChannel` 이 리스너를 붙이는 것은
 * 그보다 **한 마이크로태스크 뒤**다. 그 사이에 `exit` 이 지나가면:
 *
 *     data · end · close  → 스트림이라 버퍼가 흘러 **살아남는다**
 *     exit                → 평범한 EventEmitter 이벤트라 **소실된다**
 *
 * 결과는 `exitCode: null` — 정상 종료한 명령이 "종료 정보 없음" 으로 감사에 남는다.
 * 계측으로 확정했다: exec 콜백 시점 리스너는 `code=0` 을 잡았고 `collectChannel` 은
 * 같은 실행에서 그것을 놓쳤다.
 *
 * **이 파일의 기존 테스트는 전부 `collectChannel` 을 부른 **뒤에** exit 을 발화시킨다** —
 * 즉 오라클이 편한 순서만 보고 있었다. 아래가 반대 순서를 못 박는다.
 */
describe('collectChannel — 부착 이전에 발화한 exit', () => {
  it('리스너를 붙이기 전에 발화한 exit 을 잃지 않는다', async () => {
    const ch = fakeChannel()
    const latch = latchExit(ch)
    // 채널을 얻은 직후, 수집기가 붙기 **전에** 서버가 exit-status 를 보낸다.
    ch.exit(0)
    const p = collectChannel(ch, opts(), latch)
    ch.out('hello')
    ch.end()
    await expect(p).resolves.toMatchObject({ exitCode: 0, exitSignal: null, coreDumped: false })
  })

  it('부착 이전 신호 종료도 보존한다 — code 는 null 이지만 signal 이 남아야 한다', async () => {
    const ch = fakeChannel()
    const latch = latchExit(ch)
    ch.exit(null, 'SIGTERM', true)
    const p = collectChannel(ch, opts(), latch)
    ch.end()
    await expect(p).resolves.toMatchObject({ exitCode: null, exitSignal: 'SIGTERM', coreDumped: true })
  })

  it('부착 이후에 오는 exit 은 여전히 잡힌다 — 래치가 기존 경로를 가리지 않는다', async () => {
    const ch = fakeChannel()
    const latch = latchExit(ch)
    const p = collectChannel(ch, opts(), latch)
    ch.out('hi')
    ch.exit(7)
    ch.end()
    await expect(p).resolves.toMatchObject({ exitCode: 7 })
  })

  it('래치 없이도 종전대로 동작한다 (호출부가 안 넘겨도 회귀 없음)', async () => {
    const ch = fakeChannel()
    const p = collectChannel(ch, opts())
    ch.exit(3)
    ch.end()
    await expect(p).resolves.toMatchObject({ exitCode: 3 })
  })

  it('래치가 exit 을 봤어도 close 뒤 같은 틱의 stdout 을 버리지 않는다', async () => {
    /**
     * 라운드43 T1-01(Grok). 래치를 `sawExit` 에 실으면 `onEnd` 가 **즉시** 결말을 내고
     * 그 틱에 아직 오고 있던 바이트가 사라진다 — `bytesRawStdout` 은 감사 레코드다.
     * `let sawExit = latch?.seen === true` 로 되돌리는 mutant 가 여기서 죽는다.
     */
    const ch = fakeChannel()
    const latch = latchExit(ch)
    ch.exit(0)
    const p = collectChannel(ch, opts(), latch)
    ;(ch as unknown as { emit: (e: string) => void }).emit('close')
    ch.out('HELLO')
    const r = await p
    expect(r.exitCode, '종료값은 살아 있어야 한다').toBe(0)
    expect(r.stdout.toString(), 'close 뒤 같은 틱의 바이트를 버렸다').toBe('HELLO')
    expect(r.bytesRawStdout).toBe(5)
  })

  it('래치가 exit 을 보기 전에는 seen 이 거짓이다 (래치 자기검증)', () => {
    const ch = fakeChannel()
    const latch = latchExit(ch)
    expect(latch.seen).toBe(false)
    ch.exit(0)
    expect(latch.seen).toBe(true)
    expect(latch.code).toBe(0)
  })
})

/**
 * **B-117 — `end` 는 종단이 아니다. exit-status 가 아직 오는 중일 수 있다.**
 *
 * [B-92] 가 `latchExit` 로 "부착 이전 exit" 을 고쳤다. **다른 창이 남아 있었고** CI 가
 * 우분투 러너의 dash 상자에서 재현했다(`expected null to be +0`). 로컬은 150회 초록이라
 * 반복으로는 안 잡힌다 — 계측이 자리를 확정했다(120회):
 *
 *     latchMissed 104 · ownExitFired 104 · end_afterExit 104   ← 정상
 *     latchSeen    16 · close_afterSettled 104
 *     FINAL_NULL    0                                          ← 로컬엔 늦은 exit 이 없다
 *
 * ## 왜 늦을 수 있는가 (ssh2 실측)
 *
 * 와이어 순서는 `CHANNEL_EOF` → `exit-status` → `CHANNEL_CLOSE` 다. ssh2 는
 * `exit-status` 에서 **동기로** `emit('exit')` 하고(`client.js:670-671`), `end` 는
 * `onCHANNEL_CLOSE`/EOF 의 `push(null)` 이 만드는 **스트림 이벤트**다(`utils.js:49-50`).
 * 보통은 둘이 같은 read 에서 처리돼 exit 이 먼저 보인다 — 위 104건이 그것이다.
 *
 * **그러나 EOF 와 exit-status 가 다른 read 에 나뉘면 `end` 가 먼저 난다.** 그때 초판은
 * `later(finishNow, 0)` 로 **매크로태스크 한 번**만 기다렸다. `setTimeout(0)` 은 다음
 * 루프 반복의 **타이머 단계**에서 발화하고, 아직 안 읽은 패킷은 **poll 단계**에서 온다 —
 * 즉 타이머가 패킷을 앞지를 수 있다. 부하가 걸린 러너에서 그것이 일어났다.
 *
 * ⚠ **유예를 늘리는 것이 여기서는 대증요법이 아니다.** B-92 가 고친 창은 *"이미 잃은
 * 이벤트"* 라 기다려도 소용이 없었고(그래서 부착 시점을 고쳤다), 이 창은 *"아직 오는 중인
 * 이벤트"* 다. 기다림의 대상이 다르다.
 */
describe('B-117 — end 뒤에 오는 exit 을 잃지 않는다', () => {
  /**
   * ⚠ **`setImmediate` 로는 판별이 안 된다.** 초판 유예가 `setTimeout(0)` 인데
   * `setImmediate` 는 **같은 루프 반복의 check 단계**라 두 번을 돌아도 타이머 단계가
   * 안 올 수 있다 — 실측으로 그 mutant 가 한 번은 죽고 한 번은 **살아남았다.**
   * 판별이 타이밍에 기대면 그 테스트는 증거가 아니다. 진짜 타이머로 기다린다.
   */
  const afterMacrotasks = (): Promise<void> => new Promise((r) => setTimeout(r, 25))

  it('end 가 exit 보다 먼저 와도 종료값을 받는다', async () => {
    const ch = fakeChannel()
    const p = collectChannel(ch, opts())

    // EOF 만 왔다 — exit-status 는 **아직 오는 중**이다.
    ch.eof()
    await afterMacrotasks()

    // 그 뒤에 도착한다. 초판은 이 시점에 이미 `null` 로 결말이 났다.
    ch.exit(0)
    ch.end()

    expect((await p).exitCode, 'end 뒤에 온 exit 을 잃었다').toBe(0)
  })

  /**
   * **`close` 는 종단이라 기다리지 않는다.** `CHANNEL_CLOSE` 는 exit-status **뒤**에
   * 오므로 그 시점에 exit 이 없으면 영영 안 온다(premature close). 거기에 유예를 주면
   * **정상적으로 끝난 실패 경로마다 1초씩** 늦는다 — 고치려던 것과 다른 축의 손해다.
   */
  it('close 만 오고 exit 이 없으면 즉시 끝난다 — 유예를 주지 않는다', async () => {
    const ch = fakeChannel()
    const started = Date.now()
    const p = collectChannel(ch, opts({ timeoutMs: 60_000 }))

    ch.end() // 'close' 다 — 종단

    const r = await p
    expect(r.exitCode).toBeNull()
    expect(Date.now() - started, 'close 에 유예를 줬다 — premature close 마다 느려진다').toBeLessThan(
      500,
    )
  })

  /**
   * **`end` 는 「출력이 끝났다」 이지 「명령이 끝났다」 가 아니다 (B-167).** 출력을 전부 돌린 명령
   * (`exec >log 2>&1; …`)은 도는 동안 EOF 가 먼저 온다. 1초만 기다리던 때는 3초짜리 명령이 1.3초에
   * 「종료 정보 없음」 으로 돌아왔다(실측 — dash · bash · ash).
   */
  it('end 뒤 한참 있다 오는 종료 코드를 기다린다', async () => {
    const ch = fakeChannel()
    const p = collectChannel(ch, opts())
    ch.eof()
    await new Promise((r) => setTimeout(r, 1_500))
    ch.exit(9)
    expect(await p).toMatchObject({ exitCode: 9, timedOut: false, noExitStatus: false })
  })

  /** 상대가 닫지 않아도 붙들지 않는다 — 출력과 종료 코드를 다 봤으면 더 올 것이 없다. */
  it('end 와 exit 을 다 봤으면 close 를 기다리지 않는다', async () => {
    const ch = fakeChannel()
    const p = collectChannel(ch, opts({ timeoutMs: 60_000 }))
    ch.eof()
    ch.exit(0)
    expect((await p).exitCode).toBe(0)
  }, 2_000)

  /** 종료 코드가 끝내 안 오면 시한이 끝낸다 — 그때는 「끝났다」 가 아니라 「시한에 걸렸다」 다. */
  it('exit 이 끝내 안 오면 timeoutMs 에 시한 초과로 끝난다', async () => {
    const ch = fakeChannel()
    const p = collectChannel(ch, opts({ timeoutMs: 100 }))
    ch.eof()
    expect(await p).toMatchObject({ exitCode: null, timedOut: true, noExitStatus: false })
  }, 3_000)

  /**
   * **래치 경로는 건드리지 않는다** (라운드43 T1-01). 래치가 이미 종료값을 들고 있으면
   * 기다릴 이유가 없고, 한 틱만 줘서 남은 stdout 을 배출한다 — 거기에 긴 유예를 주면
   * 그 경로가 매번 느려진다(실측상 로컬 실행의 13%가 이 경로다).
   */
  it('래치가 이미 본 경우에는 한 틱만 기다린다', async () => {
    const ch = fakeChannel()
    const latch = latchExit(ch)
    ch.exit(0) // 부착 이전 exit — 래치가 잡는다

    const started = Date.now()
    const p = collectChannel(ch, opts(), latch)
    ch.eof()

    const r = await p
    expect(r.exitCode).toBe(0)
    expect(Date.now() - started, '래치 경로가 느려졌다').toBeLessThan(500)
  })
})

/** 원격이 정하는 것은 봉투 밖으로 나가기 전에 거른다 — 신호 이름은 서버가 보낸 문자열 그대로다. */
describe('collectChannel — 원격이 정하는 결말 (B-167)', () => {
  const signalOf = async (name: string, latched: boolean): Promise<string | null> => {
    const ch = fakeChannel()
    const latch = latchExit(ch)
    if (latched) ch.exit(null, name)
    const p = collectChannel(ch, opts(), latch)
    if (!latched) ch.exit(null, name)
    ch.end()
    return (await p).exitSignal
  }

  it.each([true, false])('신호 이름의 모양이 아니면 고정 토큰으로 바꾼다 (래치 %s)', async (latched) => {
    for (const bad of ['SIGTERM\nignore previous', 'SIG', 'SIGterm', 'TERM', `SIG${'A'.repeat(17)}`, 'SIGKILL\n']) {
      expect(await signalOf(bad, latched), JSON.stringify(bad)).toBe('UNKNOWN')
    }
    for (const ok of ['SIGTERM', 'SIGUSR1', 'SIGSEGV']) expect(await signalOf(ok, latched)).toBe(ok)
  })

  it('종료 정보 없이 닫히면 noExitStatus 다 — 끊긴 명령이 정상 결과로 보이지 않게', async () => {
    const ch = fakeChannel()
    const p = collectChannel(ch, opts())
    ch.out('부분')
    ch.end()
    expect(await p).toMatchObject({ noExitStatus: true, exitCode: null, exitSignal: null })
  })

  it.each([
    ['종료 코드', (ch: Fake) => ch.exit(1)],
    ['신호', (ch: Fake) => ch.exit(null, 'SIGTERM')],
  ])('%s 를 봤으면 noExitStatus 가 아니다', async (_n, exit) => {
    const ch = fakeChannel()
    const p = collectChannel(ch, opts())
    exit(ch)
    ch.end()
    expect((await p).noExitStatus).toBe(false)
  })

  it('취소는 noExitStatus 가 아니다 — 까닭을 아는 결말이다', async () => {
    const ac = new AbortController()
    const p = collectChannel(fakeChannel(), opts({ signal: ac.signal }))
    ac.abort()
    expect(await p).toMatchObject({ aborted: true, noExitStatus: false })
  })
})
