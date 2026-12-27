import type { AuditSink, TunnelGrantRef } from '../audit/chain.js'
import { Socket } from 'node:net'
import type { Duplex } from 'node:stream'
import { SentinelError } from '../errors.js'
import { forMessage } from '../inventory/file-inventory.js'

/**
 * 바이트가 흐르는 양끝. **`Duplex` 를 그대로 쓴다** — `net.Socket` 과 ssh2 `ClientChannel`
 * 이 둘 다 `Duplex` 를 상속하므로(`@types/ssh2`: `Channel extends Duplex`) 구조 타입을
 * 따로 좁히면 실물이 안 맞거나, 맞추려고 감싸다가 **페이크만 만족하는 모양**이 된다.
 * 라운드56이 잡은 것이 그 형태였다.
 */
export type TunnelStream = Duplex

/**
 * 로컬 리스너의 최소 표면. **주입받는다** — 테스트가 소켓 없이 연결을 쏠 수 있어야
 * 순서 계약(`append` → `listen` → `append` → `forwardOut`)을 흔들 수 있다.
 * 실물은 `createNetTunnelServer` 다.
 */
export type TunnelServer = {
  listen(port: number, host: string, cb: (err?: Error) => void): void
  address(): { port: number } | null
  onConnection(cb: (socket: TunnelStream) => void): void
  /** **새 연결만 막는다.** 살아 있는 소켓을 끊는 것은 `OpenedTunnel.close()` 다. */
  close(): void
}

/**
 * ssh2 `Client` 중 터널이 쓰는 부분.
 *
 * ⚠ **콜백은 선택이 아니다.** ssh2 는 콜백이 함수가 아니면 `cb = noop` 으로 바꾸므로
 * (`client.js:1411-1412`, 실측) 채널을 못 열어도 **아무도 모른다**. 타입에서 `?` 를
 * 빼는 것이 그 사고를 막는 가장 싼 자리다.
 *
 * `on`/`off` 는 **SSH 사망**을 듣기 위한 것이다 — 소켓이 죽으면 ssh2 는 `error` 뒤에
 * 반드시 `close` 를 낸다(`client.js:805·819`, DNS 실패 경로는 `1152-1153`). 그래서
 * `close` 하나만 듣는다.
 */
export type ForwardingClient = {
  forwardOut(
    srcIP: string,
    srcPort: number,
    dstIP: string,
    dstPort: number,
    cb: (err: Error | undefined, channel: TunnelStream | undefined) => void,
  ): void
  on(event: 'close', cb: () => void): unknown
  off(event: 'close', cb: () => void): unknown
}

/** SSH 연결 하나가 아직 원격에 넘기지 못한 바이트 (B-183). */
export type Uplink = {
  pending(): number
}

/** 원격이 채널 요청에 답할 때까지 기다리는 시간. 목적지가 답 없는 주소면 sshd 는 TCP 의 기한까지 붙든다. */
const CHANNEL_ANSWER_MS = 30_000

/** 이만큼 밀리면 로컬을 멈춘다. 넘치는 양은 연결마다 한 청크다. */
const MAX_PENDING = 1024 * 1024

/**
 * 밀린 줄을 다시 보는 간격. 소켓의 `drain` 을 듣지 않는다 — 그것은 줄이 **다 비어야** 와서 같은 SSH 를 쓰는
 * 다른 연결이 채우고 있으면 굶고, 키 재협상 동안의 줄에는 아예 없다(라운드118).
 */
const RECHECK_MS = 5

/** **설정에서 온 동결 튜플.** 이 셋이 `allowOpen` 항목 그대로다. */
export type FrozenResource = {
  readonly hostId: string
  readonly remoteHost: string
  readonly remotePort: number
}

export type TunnelDeps = {
  readonly client: ForwardingClient
  readonly uplink: Uplink
  readonly audit: AuditSink
  readonly makeServer: () => TunnelServer
  readonly frozen: FrozenResource
  readonly principalId: string
  readonly tenantId: string
  readonly tunnelId: string
  /**
   * 무엇이 이 open 을 허가했는가. **`{kind:'once'}` 가 일급 값이라 민트할 이유가 없다**
   * (B-121) — 필수 문자열이던 시절엔 필드를 채우려고 민트하는 것이 가장 쌌다.
   */
  readonly grant: TunnelGrantRef
  /**
   * 연결 단위 실패를 **사람에게** 알린다. stderr 다 — `stdout` 은 불변조건 10 이 막는다.
   *
   * 연결마다 감사 레코드를 남기지 **않는** 것은 설계다(스펙 §7: 터널 감사는 수명주기이지
   * 실행이 아니다). 로컬 포트를 두드리면 누구나 체인에 줄을 쓸 수 있게 되는 것도 피한다.
   */
  readonly warn: (message: string) => void
  /**
   * **동시 연결 상한 (B-123 · 설정 `tunnels.maxConcurrent`).**
   *
   * 라운드59 실측: 리스너는 무한히 accept 했고 **누수는 없지만**(정리 뒤 채널 0)
   * listen 백로그가 ~297에서 먼저 무너진다 — 무너지는 방식을 **OS 가 골랐다.**
   * 상한이 있으면 우리가 고른 방식으로 끊는다. 값은 **설정에서 온다**(B-105 클래스).
   */
  readonly maxConcurrent: number
  /** 승인된 시간이 끝났는가. 청소는 타이머라 늦을 수 있다 — 새 연결은 붙는 순간에 다시 묻는다(라운드123). */
  readonly expired: () => boolean
}

/**
 * **채널 실패를 운영자가 고칠 수 있는 문장으로 옮긴다 (1-T Task 8).**
 *
 * `AllowTcpForwarding no` 는 흔한데, 그때 ssh2 가 주는 것은
 * `(SSH) Channel open failure: open failed` 뿐이다 — 그것만 보면 운영자는 우리 코드를
 * 의심한다.
 *
 * ⚠ **문자열을 긁지 않는다.** ssh2 는 RFC 4254 의 **숫자 reason 코드**를 `err.reason` 에
 * 그대로 싣는다(실측: `handlers.misc.js:866` 이 `readUInt32BE` 로 읽고 `client.js:569` 가
 * `{reason, description}` 로 넘기며 `utils.js:16-17` 이 붙인다). `description` 은
 * **서버가 고르는 자유 문자열**이라 그것으로 판정하면 서버 구현마다 갈린다.
 *
 * ⚠ **모르는 것을 지어내지 않는다.** 코드가 없거나 우리가 모르는 값이면 원문만 전한다 —
 * 틀린 원인을 단정하면 운영자가 엉뚱한 곳을 고치고, 그것이 이 저장소가 B-105 로 겪은 형태다.
 */
export function tunnelChannelHint(err: Error | undefined): string {
  // 문구는 원격이 고른다. 운영자의 터미널에 그대로 찍지 않는다(B-169).
  const base = err === undefined ? '채널이 열리지 않았다' : forMessage(err.message)
  const reason = (err as (Error & { reason?: unknown }) | undefined)?.reason
  // 1 = ADMINISTRATIVELY_PROHIBITED · 2 = CONNECT_FAILED (RFC 4254 §5.1)
  if (reason === 1) {
    return (
      `${base} — 원격 sshd 가 **관리상 금지**로 거절했다. ` +
      '`AllowTcpForwarding yes` 인지, 그리고 그 계정의 `permitopen` 이 이 목적지를 ' +
      '허용하는지 확인하라 (authorized_keys 항목에도 걸 수 있다)'
    )
  }
  if (reason === 2) {
    return `${base} — 원격이 **목적지에 못 닿았다.** 그쪽에서 그 주소·포트가 살아 있는지 확인하라`
  }
  return base
}

/** 모델·툴이 요청한 값. **로그와 대조용으로만 받는다 — 연결에 쓰지 않는다.** */
export type RequestedResource = {
  readonly remoteHost: string
  readonly remotePort: number
}

/** `pending` 은 `up` 에 셌지만 아직 이 프로세스를 못 떠난 양이다. */
export type TunnelBytes = { readonly up: number; readonly down: number; readonly pending: number }

export type OpenedTunnel = {
  readonly tunnelId: string
  readonly localPort: number
  readonly server: TunnelServer
  /** 수명주기 합계. `tunnel.close` 가 싣는 값이고 **모델에게는 가지 않는다**(설계 §5-1). */
  bytes(): TunnelBytes
  /** SSH 가 끊겨 터널이 죽었을 때 한 번 부른다. 이미 죽었으면 바로 부른다. 우리가 닫은 것은 아니다. */
  onDisconnect(cb: () => void): void
  /** 새 연결만 막는다. 하던 연결은 흐른다 — 유예의 뜻이 그것이다. */
  refuseNew(): void
  /** 리스너를 닫고 **살아 있는 연결도 끊는다.** 둘째 절이 B-115 를 연극이 아니게 한다. */
  close(): void
}

/**
 * **터널을 연다 — dst 는 동결 튜플에서만 온다 (B-113).**
 *
 * 라운드52가 **실물 피벗을 재현했다**: `forwardOut(srcIP, srcPort, dstIP, dstPort)` 의
 * `dstIP` 는 **원격이 해석**하고, 측정된 sshd 는 `permitopen any`(기본값)다. 그래서
 * `remotePort` 만 핀하면 등재된 포트 하나가 **배스천이 닿는 모든 호스트**로 번진다.
 *
 * 이 함수는 `requested` 를 **받기만 하고 연결에 쓰지 않는다.** 검사를 통과한 뒤 툴
 * 인자를 다시 읽지 않는다 — `assemble`/`vet` 이 와이어에 대해 막는 것과 같은 TOCTOU
 * 클래스다(불변조건 8 의 정의역은 아니지만 형태가 같다).
 *
 * ## 순서가 계약이다 (불변조건 1 · 라운드53 A4)
 *
 *     append(tunnel.open)  → 실패하면 여기서 끝. listen 도 forwardOut 도 없다
 *     listen(0,'127.0.0.1')
 *     append(tunnel.bound) → 실패하면 **리스너를 닫고** 끝
 *     연결마다 forwardOut(…, 동결.remoteHost, 동결.remotePort)
 *
 * `bound` 가 `open` 과 분리된 이유가 이 순서다. `open` 이 `localPort` 를 요구하면
 * `listen` 이 append 보다 앞서고, **append 가 실패하는 시점에 리스너가 이미 묶여 있다** —
 * 안 닫으면 감사 없는 로컬 포트가 남는다.
 *
 * ⚠ `securityEvent` 의 베스트에포트 try/catch 를 **복사하면 안 된다.** 그것은 흔적용이고
 * 이것은 게이트다 — 터널 open 은 `audit.begin` 과 동급이다(GOVERNANCE 불변조건 1).
 */
export async function openTunnel(
  deps: TunnelDeps,
  requested: RequestedResource,
): Promise<OpenedTunnel> {
  const { audit, frozen, tenantId, principalId, tunnelId, grant } = deps

  // ── 1. 감사가 먼저다. 던지면 아무것도 열리지 않는다.
  audit.append(tenantId, {
    type: 'tunnel.open',
    principalId,
    tenantId,
    hostId: frozen.hostId,
    // **동결 값**을 싣는다. 증적이 요청을 적으면 IR 이 실제 목적지를 못 본다.
    remoteHost: frozen.remoteHost,
    remotePort: frozen.remotePort,
    tunnelId,
    grant,
  })

  // ── 2. 로컬 리스너. **127.0.0.1 에만** 묶고 포트는 커널이 준다.
  //      `0.0.0.0` 은 옵션으로도 두지 않는다 — 운영자 기계의 터널이 사내망에 열리는 것이
  //      이 기능의 최악 사고다. 포트를 모델이 고르게 하면 충돌·특권 포트 판정이 새 표면이 된다.
  const server = deps.makeServer()
  await new Promise<void>((resolve, reject) => {
    server.listen(0, '127.0.0.1', (e) => {
      if (e === undefined) resolve()
      else reject(new SentinelError('INTERNAL', `로컬 포트를 열지 못했다: ${e.message}`))
    })
  })
  const localPort = server.address()?.port ?? 0

  // ── 3. 배정된 포트를 남긴다. 실패하면 **리스너를 닫는다.**
  try {
    audit.append(tenantId, { type: 'tunnel.bound', principalId, tenantId, tunnelId, localPort })
  } catch (e) {
    server.close()
    throw e
  }

  // ── 4. 연결마다 채널을 연다. **dst 는 `frozen` 에서만 온다.**
  //      `requested` 는 여기서 읽히지 않는다 — 그것이 이 함수의 요점이다.
  void requested

  let up = 0
  let down = 0
  let closed = false

  /**
   * 살아 있는 짝. **`server.close()` 는 새 연결만 막는다**(실측) — 이미 붙은 소켓은
   * 그대로 산다. 그래서 짝을 여기서 들고 있다가 `close()` 가 직접 끊는다. 이것이
   * 없으면 만료·강화로 "닫은" 터널에서 바이트가 계속 흘러 B-115 가 연극이 된다.
   */
  type Pair = { readonly socket: TunnelStream; channel?: TunnelStream }
  const live = new Set<Pair>()

  /** 도중에 끊는 것은 RST 로 알린다. FIN 이면 로컬은 잘린 덤프를 끝까지 받은 것으로 안다(B-169). */
  const cut = (s: TunnelStream): void => {
    if (s instanceof Socket) s.resetAndDestroy()
    else s.destroy()
  }

  const cutAll = (): void => {
    for (const p of live) {
      cut(p.socket)
      p.channel?.destroy()
    }
    live.clear()
  }

  /** 리스너를 닫고 살아 있는 연결을 끊는다. 두 번 불려도 한 번만 한다. */
  const shutdown = (why?: string): void => {
    if (closed) return
    closed = true
    deps.client.off('close', onSshDeath)
    server.close()
    cutAll()
    if (why !== undefined) deps.warn(why)
  }

  /**
   * **SSH 가 죽으면 리스너도 죽는다 (라운드56 A1b).**
   *
   * 안 하면 소켓만 죽고 **리스너는 살아남아** 붙는 사람마다 조용히 실패한다. rekey 는
   * 호스트키를 재검증하지만(`kex.js:548` 이 `_hostVerified=false` 로 되돌린다) **실패하면
   * 소켓만 죽는다** — 그 뒤를 받는 것이 이 핸들러다. 그리고 신뢰 저장소에서 항목을
   * 지워도 **다음 KEX 까지는** 아무 일도 일어나지 않는다.
   */
  let disconnected = false
  let tellDisconnect: (() => void) | undefined
  function onSshDeath(): void {
    disconnected = true
    shutdown(`SSH 연결이 끊겼다 — 터널 ${tunnelId} 의 로컬 리스너를 닫는다`)
    tellDisconnect?.()
  }
  deps.client.on('close', onSshDeath)

  const lenOf = (chunk: unknown): number => {
    if (typeof chunk === 'string') return Buffer.byteLength(chunk)
    if (chunk instanceof Uint8Array) return chunk.byteLength
    return 0
  }

  /** 넘침 경고를 **합친다.** 연결마다 한 줄이면 경고가 곧 다음 남용 표면이 된다. */
  let overflowWarned = false

  server.onConnection((socket) => {
    if (closed || deps.expired()) {
      socket.destroy()
      return
    }
    /**
     * **상한 (B-123).** 넘친 연결은 **감사 레코드를 남기지 않고** 끊는다 — 터널
     * 감사는 수명주기이지 연결 단위가 아니고(스펙 §7), 남기면 로컬 포트를 두드리는
     * 것만으로 누구나 체인에 줄을 쓸 수 있다. 막으려던 것과 같은 축의 남용이 된다.
     */
    if (live.size >= deps.maxConcurrent) {
      socket.destroy()
      if (!overflowWarned) {
        overflowWarned = true
        deps.warn(
          `터널 ${tunnelId} 가 동시 연결 상한(${String(deps.maxConcurrent)})에 닿았다 — ` +
            '넘치는 연결을 끊는다. 늘리려면 tunnels.maxConcurrent 를 올려라',
        )
      }
      return
    }
    const pair: Pair = { socket }
    live.add(pair)
    // 소켓 오류로 프로세스가 죽지 않게 한다. 끊기는 것 자체가 우리가 원하는 결말이다.
    socket.on('error', () => undefined)
    socket.on('close', () => {
      clearTimeout(unanswered)
      live.delete(pair)
      pair.channel?.destroy()
    })

    /** **실패를 소유한다.** 채널이 없는 소켓을 열어 두면 붙은 쪽이 영원히 기다린다. */
    let failed = false
    const fail = (why: string): void => {
      if (!failed) deps.warn(`터널 ${tunnelId} 의 연결을 잇지 못했다: ${why}`)
      failed = true
      cut(socket)
    }
    // 채널이 없는 동안은 소켓을 읽지 않아 **떠난 클라이언트도 안 보인다.** 기한이 없으면 그 자리가 안 돌아온다.
    const unanswered = setTimeout(
      () => fail(`원격이 ${String(CHANNEL_ANSWER_MS / 1000)}초 동안 답하지 않았다`),
      CHANNEL_ANSWER_MS,
    )

    try {
      deps.client.forwardOut(
        '127.0.0.1',
        0,
        frozen.remoteHost,
        frozen.remotePort,
        (err, channel) => {
          clearTimeout(unanswered)
          if (err !== undefined || channel === undefined) {
            // **운영자 언어로 옮긴다** — `open failed` 만으로는 아무도 못 고친다.
            fail(tunnelChannelHint(err))
            return
          }
          /**
           * ⚠ **`socket.destroyed` 도 본다 (라운드59 F1).** 소켓이 먼저 죽으면 위
           * `socket.on('close')` 가 이미 `live.delete(pair)` 를 했고, 그때 `pair.channel`
           * 은 **아직 없다.** 그 뒤 도착한 채널을 이으면 `cutAll()` 이 그 짝을 영영 못
           * 보는 **고아 채널**이 된다 — ssh2 채널은 `allowHalfOpen` 이라 EOF 만으로 닫히지
           * 않으므로 원격 세션이 그대로 산다(Grok 실측: 30개가 `close()` 뒤에도 생존).
           */
          if (closed || socket.destroyed) {
            channel.destroy()
            socket.destroy()
            return
          }
          pair.channel = channel
          channel.on('error', () => undefined)
          /**
           * **흘려보낸 뒤에 끊는다 (B-169).** 원격이 보내고 바로 닫으면 마지막 바이트가 아직 로컬 소켓의 줄에
           * 있다. 여기서 부수면 그것이 사라지는데 로컬은 깨끗한 EOF 를 본다. 끝까지 안 읽는 로컬은 `live` 에
           * 남으므로 `cutAll()` 이 끊는다.
           */
          channel.on('close', () => {
            if (socket.writableFinished) socket.destroy()
            else socket.end(() => socket.destroy())
          })

          /**
           * **상행은 직접 편다 — `pipe` 는 "썼다" 만 알고 "전달됐다" 는 모른다 (라운드59 F2).**
           *
           * 소켓의 `'data'` 에서 세면 그것은 *"우리가 읽었다"* 이지 *"원격에 갔다"* 가
           * 아니다. 터널은 명령이 없어 **바이트 수가 유일한 증적**이므로(설계 §2-1)
           * 그 차이가 곧 **부풀려진 증적**이다 — Grok 이 `up: 16384` · `sent: 0` 을 실측했다.
           *
           * 그래서 `write` 의 **완료 콜백**에서 센다. 채널이 받아들이지 않은 바이트는
           * 영영 세어지지 않는다. 역압은 `pause`/`drain` 으로 직접 받는다 — `pipe` 가
           * 해 주던 일이다.
           */
          // 채널이 밀린 것(원격의 창)과 SSH 소켓이 밀린 것(원격이 안 읽음)은 따로 풀린다. 둘 다 풀려야 잇는다.
          let holds = 0
          const hold = (untilFree: (free: () => void) => void): void => {
            holds += 1
            socket.pause()
            untilFree(() => {
              holds -= 1
              if (holds === 0) socket.resume()
            })
          }
          const whenUplinkFree = (free: () => void): void => {
            const again = setInterval(() => {
              if (!socket.destroyed && deps.uplink.pending() > MAX_PENDING / 2) return
              clearInterval(again)
              free()
            }, RECHECK_MS)
          }
          socket.on('data', (c: unknown) => {
            const n = lenOf(c)
            if (!channel.write(c, () => (up += n))) hold((free) => channel.once('drain', free))
            if (deps.uplink.pending() > MAX_PENDING) hold(whenUplinkFree)
          })
          // EOF 도 `pipe` 가 해 주던 것이다 — 안 넘기면 원격이 반쯤 닫힌 채로 기다린다.
          socket.on('end', () => {
            channel.end()
          })

          // **하행은 `pipe` 로 둔다** — 우리가 **받은** 바이트는 이미 건너온 것이므로
          //   `'data'` 에서 세는 것이 정확하다. 계수기를 `pipe` 앞에 달아 순서를
          //   결정론으로 만든다(리스너는 등록 순서로 불린다).
          channel.on('data', (c: unknown) => {
            down += lenOf(c)
          })
          channel.pipe(socket)
        },
      )
    } catch (e) {
      // SSH 가 죽은 뒤의 `forwardOut` 은 **동기로 던진다**(`client.js:1399-1400`, 실측).
      // 안 잡으면 `net` 의 connection 핸들러 안이라 **프로세스가 죽는다.**
      fail(e instanceof Error ? e.message : String(e))
    }
  })

  return {
    tunnelId,
    localPort,
    server,
    bytes: () => ({ up, down, pending: deps.uplink.pending() }),
    onDisconnect: (cb) => {
      if (disconnected) cb()
      else tellDisconnect = cb
    },
    refuseNew: () => server.close(),
    close: () => {
      shutdown()
    },
  }
}
