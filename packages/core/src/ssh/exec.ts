import fs from 'node:fs'
import ssh2, { type Algorithms } from 'ssh2'
import { SentinelError } from '../errors.js'
import { ALGORITHMS, createClient, endClient } from './client.js'
import type { HostConfig } from '../config/schema.js'
import type { ResolvedHost } from '../inventory/types.js'
import { vetRecordOf, type Vetted } from '../policy/vet.js'
import { collectChannel, type ChannelLike, type RawResult, latchExit, type ExitLatch } from './collect.js'
import { TIMED_OUT, connectReason } from './connect-reason.js'
import { hostKeyErrorOf, makeHostVerifier, type HostVerifier } from './host-verifier.js'
import type { HostKeyStore } from './trust-store.js'

export interface SshAdapter {
  exec(
    host: ResolvedHost,
    vetted: Vetted,
    signal: AbortSignal,
    opts: { readonly timeoutMs: number },
  ): Promise<RawResult>
}

/** ssh2 `Client` 중 우리가 쓰는 표면만. 테스트에서 페이크로 대체 가능하게 좁혔다. */
export type ClientLike = {
  on(event: string, listener: (...args: never[]) => void): ClientLike
  connect(cfg: ConnectConfig): ClientLike
  exec(command: string, cb: (err: Error | undefined, channel: ChannelLike) => void): void
  destroy(): void
  end(): void
}

export type ConnectConfig = {
  readonly host: string
  readonly port: number
  readonly username: string
  readonly hostVerifier: (key: Buffer) => boolean
  readonly readyTimeout?: number
  readonly privateKey?: Buffer
  readonly agent?: string
  readonly algorithms?: Algorithms
}

/**
 * 채널과, **그 채널을 손에 넣은 순간 걸어 둔** 종료 래치.
 *
 * 래치를 `openChannel` 안에서 만드는 것이 요점이다 — 호출부로 돌아간 뒤에 만들면
 * 이미 늦다(`collect.ts` 의 `latchExit` 주석에 실측 근거).
 */
export type Opened = { readonly channel: ChannelLike; readonly latch: ExitLatch }

/**
 * 연결 → `exec` 까지를 **분리한 조각**. 이유는 검증 가능성이다.
 *
 * 계획은 "어댑터 검증은 Task 13(Docker)" 이라고 적었고 그것은 *실제 sshd 동작*에 대해서는
 * 맞다. 그러나 여기 있는 것은 **이벤트 배선 논리**이고, 그것은 sshd 없이도 틀릴 수 있다 —
 * 라운드31 R31-03 이 정확히 그 자리였다.
 *
 * **ssh2 는 소켓이 조용히 닫히면 `'error'` 를 내지 않는다.** 실물 확인
 * (`node_modules/ssh2/lib/client.js:806-820`):
 *
 *     sock.on('end')   → clearTimeout(this._readyTimeout); this.emit('end')
 *     sock.on('close') → clearTimeout(this._readyTimeout); this.emit('close')
 *
 * 즉 `ready`/`error` 만 듣는 초판은 서버가 greeting 직후 끊으면 **영원히 대기**하고
 * `destroy()` 도 안 부른다. A단계는 호출마다 새 연결을 여므로 누수가 호출 수만큼 쌓인다.
 *
 * `readyTimeout` 도 넘긴다 — ssh2 기본값 20,000ms 는 우리 `timeoutMs` 와 무관하다
 * (`client.js:141-144`). 상한을 하나로 만든다.
 */
export function openChannel(
  client: ClientLike,
  cfg: ConnectConfig,
  verifier: HostVerifier,
  wireText: string,
  opts: { readonly signal: AbortSignal; readonly timeoutMs: number },
): Promise<Opened> {
  return new Promise<Opened>((resolve, reject) => {
    let settled = false
    /**
     * **명령을 보냈는가 (B-167).** 보낸 뒤의 실패는 「연결하지 못했다」 가 아니다 — 답만 못 받았을 뿐 원격은
     * 이미 돌고 있을 수 있다. 모델이 안 돌았다고 믿고 다시 보내면 두 번 돈다.
     */
    let sent = false
    /**
     * **자체 시한 (B-167).** ssh2 의 `readyTimeout` 은 `ready` 에서 풀리고 수집기의 시한은 채널을 얻은 뒤에
     * 돈다. 그 사이 — 채널 열기와 exec 의 답 — 에는 시계가 없어, 인증만 해 주고 침묵하는 원격이 호출을 끝없이 붙들었다.
     */
    const deadline = setTimeout(
      () => fail(hostKeyError(sent ? '시한 안에 원격이 답하지 않았다' : TIMED_OUT)),
      opts.timeoutMs,
    )

    /**
     * **P2-08 — 연결이 실패해도 Client 를 반드시 정리한다.**
     *
     * 초판은 `client.end()` 가 `collectChannel` 뒤의 `finally` 에만 있었다. 그 `finally` 는
     * **채널을 얻은 뒤에만** 도달한다 — 즉 연결이 실패하면 소켓·타이머가 살아남는다.
     *
     * 그리고 이 경로는 예외가 아니다. `HOST_KEY_UNKNOWN`(미등록)·`TRUST_STORE_UNREADABLE`·`HOST_KEY_MALFORMED` 과 `HOST_KEY_MISMATCH`
     * (키 변경)는 이 설계가 **기대하는** 실패다 — 운영자가 `trust add` 를 하기 전까지
     * 모든 호출이 여기로 온다.
     *
     * `destroy()` 를 쓰는 이유: `end()` 는 정상 종료 핸드셰이크를 시도하는데, 연결이 서지
     * 않은 상태에서는 그 자체가 걸릴 수 있다.
     */
    const fail = (e: SentinelError): void => {
      if (settled) return
      settled = true
      clearTimeout(deadline)
      opts.signal.removeEventListener('abort', onAbort)
      try {
        client.destroy()
      } catch {
        // 이미 죽은 소켓을 destroy 하는 것은 무해하다. 원래 오류를 가리지 않는다.
      }
      // 코드가 무엇이든 붙인다 — 호스트키 실패도 보낸 뒤에 날 수 있다(라운드114).
      reject(sent ? new SentinelError(e.code, `${e.message} — 명령은 이미 보냈으므로 실행됐을 수 있다`, e.detail) : e)
    }

    const succeed = (opened: Opened): void => {
      if (settled) return
      settled = true
      clearTimeout(deadline)
      opts.signal.removeEventListener('abort', onAbort)
      resolve(opened)
    }

    const onAbort = (): void => fail(new SentinelError('ABORTED', sent ? '원격의 답을 기다리다 취소됐다' : '연결 중 취소됐다'))

    /**
     * 호스트키 판정을 오류 코드로 옮긴다. 판정은 이미 `verifier` 안에서 끝났다.
     * **술어는 `hostKeyErrorOf` 하나다** — 터널도 같은 것을 쓴다(1-T Task 7b).
     */
    const hostKeyError = (fallback: string, detail?: Record<string, unknown>): SentinelError =>
      hostKeyErrorOf(verifier.outcome(), fallback, detail)

    /**
     * **라이브러리 원문을 모델 문안에 싣지 않는다 (B-139).**
     *
     * `err.message` 는 ssh2·libuv 가 만드는 **경계 없는 문자열**이다. 실측:
     * `getaddrinfo EAI_AGAIN leak-canary.invalid` — 오늘은 이 모양이지만 내일
     * 무엇이 들어올지는 라이브러리가 정한다. `forMessage` 는 길이·제어문자만 막고
     * **내용은 못 막는다.**
     *
     * 모델에게는 **errno 분류**를 준다 — `identityFile` 이 이미 그렇게 한다
     * (`resolveAuth`). 원문은 `detail.why` 로 옮겨 **감사와 운영자 stderr** 가 받는다.
     *
     * ⚠ 이것은 "주소가 비밀" 이라서가 아니다 — `ssh_list_hosts` 가 같은 hostname·
     * port 를 이미 모델에게 준다(의도된 표면). 막는 것은 **경계 없는 통과**다.
     */
    const connectFailure = (err: Error, what: string): SentinelError => {
      const code = (err as NodeJS.ErrnoException).code ?? 'UNKNOWN'
      return hostKeyError(`${what} (${code})`, { why: err.message })
    }

    if (opts.signal.aborted) {
      queueMicrotask(onAbort)
      return
    }
    opts.signal.addEventListener('abort', onAbort, { once: true })

    client
      .on('ready', (() => {
        // 원격이 인증 성공을 되풀이하면 `ready` 도 되풀이된다. 승인 한 번에 실행도 한 번이다(B-184).
        if (settled || sent) return
        sent = true
        // 어댑터는 **재조립하지 않는다.** `vetted.wire.text` 를 그대로 보낸다(불변조건 8).
        client.exec(wireText, (err, ch) => {
          if (err) {
            fail(connectFailure(err, '원격이 명령 채널을 열지 못했다'))
            return
          }
          /**
           * **`resolve` 보다 먼저 듣는다.** `succeed` 는 Promise 를 이행시킬 뿐이고
           * 기다리던 쪽은 **마이크로태스크 뒤에야** 재개된다. 그런데 ssh2 의 파서는
           * 이 콜백이 반환된 뒤에도 **같은 소켓 읽기 안에서 동기로** 계속 돌며
           * exit-status 를 발화시킨다 — 그 사이에 리스너가 없으면 영원히 잃는다.
           * 그러므로 래치는 반드시 **여기서** 건다.
           */
          succeed({ channel: ch, latch: latchExit(ch) })
        })
      }))
      .on('error', ((err: Error) =>
        fail(sent ? connectFailure(err, '연결이 끊겼다') : hostKeyError(connectReason(err), { why: err.message }))))
      // **R31-03.** 이 둘이 없으면 조용히 닫힌 소켓에서 영원히 대기한다.
      .on('close', (() =>
        fail(hostKeyError(sent ? '원격이 답하기 전에 연결이 닫혔다' : connectReason(undefined)))))
      .on('end', (() =>
        fail(hostKeyError(sent ? '원격이 답하기 전에 연결이 끝났다' : connectReason(undefined)))))
    try {
      client.connect({ ...cfg, algorithms: ALGORITHMS, readyTimeout: opts.timeoutMs })
    } catch (e) {
      // 설정 오류는 이벤트가 아니라 여기로 온다. 놓치면 시계와 취소 리스너가 시한까지 남고 코드도 없다.
      fail(connectFailure(e as Error, 'SSH 연결을 시작하지 못했다'))
    }
  })
}

/**
 * **인증 재료를 `Client` 생성 전에 만든다 (P2-08 인접). exec 과 터널이 공유한다.**
 *
 * `fs.readFileSync` 는 동기로 던진다(파일 부재 · 권한 오류). `connect({...})` 의 인자
 * 안에서 부르면 그 throw 가 Promise executor 를 빠져나가 `destroy()` 가 불리지 않는다 —
 * 실패 종류에 따라 정리 여부가 갈리는 비대칭이 생긴다. **자원을 잡기 전에 실패시킨다.**
 *
 * 1-T Task 7b 가 꺼냈다. 터널도 같은 재료가 필요한데 복사하면 **두 번째 해석기**가 되고,
 * 그러면 아래 두 함정 중 하나를 한쪽만 고치는 날이 온다.
 */
export function resolveAuth(config: HostConfig): { privateKey: Buffer } | { agent: string } {
  if (config.auth.kind === 'key') {
    const file = config.auth.identityFile
    let privateKey: Buffer
    try {
      privateKey = fs.readFileSync(file)
    } catch (e) {
      /**
       * **경로를 되싣지 않는다** (라운드44 S44-04).
       *
       * `${String(e)}` 는 ENOENT 문구에 **전체 경로**를 담고, `errorToMcpResult` 는
       * `e.message` 를 그대로 텍스트로 만든다 — 즉 운영자의 개인키 경로가
       * **모델 컨텍스트로 나간다**(실측으로 재현했다).
       *
       * 운영자에게 필요한 것은 **왜 못 읽었는가**다. 경로는 자기 설정에 이미 있다.
       */
      const why = (e as NodeJS.ErrnoException | undefined)?.code ?? 'UNKNOWN'
      throw new SentinelError(
        'SSH_CONNECT_FAILED',
        `identityFile 을 읽을 수 없다 (${why}) — 설정의 auth.identityFile 을 확인하라`,
      )
    }
    // 못 쓰는 키면 ssh2 의 `connect` 가 **동기로** 던져 코드 없는 오류가 된다. 여기서 먼저 판정한다.
    // 한 파일에 키가 여럿이면 배열로 온다(타입에는 없다) — ssh2 처럼 첫째를 본다.
    const [parsed] = [ssh2.utils.parseKey(privateKey)].flat()
    if (parsed === undefined || parsed instanceof Error || !parsed.isPrivateKey()) {
      throw new SentinelError(
        'SSH_CONNECT_FAILED',
        'identityFile 이 쓸 수 있는 개인키가 아니다 — 암호가 걸린 키는 에이전트에 넣고 auth 를 agent 로 바꾸라',
        { why: parsed instanceof Error ? parsed.message : '개인키가 아니다' },
      )
    }
    return { privateKey }
  }
  // ssh2 는 `agent` 가 문자열이 아니면 **조용히 버리고** 인증 방법을 'none' 으로
  // 낮춘다(`client.js`). 그러면 운영자는 "All configured authentication methods
  // failed" 만 보고 원인을 모른다. 여기서 먼저 말한다.
  const sock = process.env['SSH_AUTH_SOCK']
  if (sock === undefined || sock === '') {
    throw new SentinelError(
      'SSH_CONNECT_FAILED',
      'auth.kind 가 agent 인데 SSH_AUTH_SOCK 이 없다 — MCP 클라이언트는 이 값을 넘기지 않는다. ' +
        '서버 항목의 env 에 적거나 auth 를 key 로 바꾸라',
    )
  }
  return { agent: sock }
}

export function createSsh2Adapter(deps: { store: HostKeyStore; tenantId: string }): SshAdapter {
  // 타입을 먼저 붙이고 얼린다 — `Object.freeze({…})` 를 바로 return 하면 반환 타입에서
  // 오던 문맥 타입이 끊겨 인자가 암묵 any 가 된다(engine.ts·trust-store.ts 와 같은 자리).
  const adapter: SshAdapter = {
    async exec(host, vetted, signal, opts): Promise<RawResult> {
      /**
       * **런타임 토큰 + 호스트 결합을 함께 확인한다.**
       *
       * `vetRecordOf(op, host)` 는 **2인자다.** 계획 스니펫은 1인자로 불렀고 주석도
       * "런타임 토큰 확인" 이라고만 적었는데, 이 호출의 요점은 그것이 아니라
       * **검증 기록의 호스트와 실제 접속 대상이 같은가**다. 편의 오버로드가 생기면
       * 어댑터가 그것을 쓰고 결합 검사는 죽은 코드가 된다(`wire-and-vet.md`, P2-01).
       */
      vetRecordOf(vetted, host)

      const verifier = makeHostVerifier(deps.store, deps.tenantId, host.config)

      /**
       * **개인키를 `Client` 생성 전에 읽는다 (P2-08 인접).**
       *
       * `fs.readFileSync` 는 동기로 던진다(파일 부재 · 권한 오류). `connect({...})` 의
       * 인자 안에서 부르면 그 throw 가 Promise executor 를 빠져나가 `destroy()` 가
       * 불리지 않는다 — 실패 종류에 따라 정리 여부가 갈리는 비대칭이 생긴다.
       * 그리고 코드 없는 Node 예외로 새면 파이프라인의 `SentinelError` 매핑과 감사
       * `securityEvent(e.code)` 가 깨진다(B-2). **자원을 잡기 전에 실패시킨다.**
       */
      const auth = resolveAuth(host.config)

      // **시한은 호출 하나에 하나다 (B-167).** 연결과 수집이 각자 `timeoutMs` 를 들면 실제 상한이 두 배가 된다.
      const until = performance.now() + opts.timeoutMs
      const client = createClient() as unknown as ClientLike
      const { channel, latch } = await openChannel(
        client,
        {
          host: host.config.hostname,
          port: host.config.port,
          username: host.config.user,
          // hostHash 를 설정하지 않는다 — 그래야 key 가 원본 blob Buffer 다.
          hostVerifier: (key: Buffer) => verifier.verify(key),
          ...auth,
        },
        verifier,
        vetted.wire.text,
        { signal, timeoutMs: opts.timeoutMs },
      )

      /**
       * 연결의 `close` 는 ssh2 가 남은 채널을 닫기 **전에** 온다. 그때 원격이 아직 출력의 끝(EOF)을 말하지 않았으면
       * 뒤가 잘린 것이다(B-191). `incoming` 은 공개 타입에 없다 — `ssh-adapter.test.ts` 가 실물로 잠근다.
       */
      let cut = false
      client.on('close', () => {
        cut = (channel as unknown as { incoming: { state: string } }).incoming.state === 'open'
      })

      try {
        const collected = await collectChannel(
          channel,
          {
            maxBytes: host.config.maxOutputBytes,
            timeoutMs: Math.max(1, until - performance.now()),
            signal,
          },
          latch,
        )
        const ours = collected.timedOut || collected.aborted
        const result: RawResult = cut && !ours ? { ...collected, outputCut: true } : collected
        /**
         * **도는 동안 키가 바뀌었으면 결과를 믿지 않는다 (B-184 · 불변조건 2).** 원격은 재키에서 다른 키를 낼 수
         * 있다. 연결은 끊기지만, 여기서 안 보면 그 사건이 「종료 정보 없음」 으로만 남는다. **던지지 않고 단다** —
         * 던지면 이미 아는 종료 코드와 바이트가 감사에서 0 이 된다(라운드114).
         */
        if (verifier.outcome()?.kind !== 'ok') {
          const e = hostKeyErrorOf(verifier.outcome(), '호스트 키를 다시 확인하지 못했다')
          const failure = new SentinelError(e.code, `실행 도중에 드러났다 — 명령은 이미 돌았을 수 있다. ${e.message}`, e.detail)
          return { ...result, failure }
        }
        return result
      } finally {
        endClient(client)
      }
    },
  }
  return Object.freeze(adapter)
}
