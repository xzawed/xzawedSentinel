import type { SentinelError } from '../errors.js'
import type { Socket } from 'node:net'
import { createClient, endClient } from './client.js'
import { connectReady } from './connect.js'
import type { ConnectConfig } from './exec.js'
import type { ResolvedHost } from '../inventory/types.js'
import type { ForwardingClient, Uplink } from '../tunnel/open.js'
import type { HostKeyStore } from './trust-store.js'

/**
 * ssh2 `Client` 중 터널 커넥터가 쓰는 부분. `ForwardingClient` + 연결 수명이다.
 * 테스트가 갈아끼우는 것은 **전송**이고 검증자는 `connectReady` 가 붙인다 — 그 구분이 요점이다.
 */
export type TunnelClientLike = ForwardingClient & {
  on(event: string, cb: (...args: never[]) => void): unknown
  connect(cfg: ConnectConfig): unknown
  destroy(): void
  end(): void
}

export type TunnelConnection = {
  readonly client: ForwardingClient
  readonly uplink: Uplink
  /** 선 뒤의 키 재협상에서 호스트키가 거절됐으면 그 오류다. 그냥 끊긴 것과 가르는 유일한 자리다(불변조건 2). */
  hostKeyRefusal(): SentinelError | undefined
  /** 터널이 닫힐 때 부른다. **터널당 한 연결**이므로 SSH 도 같이 닫는다. */
  end(): void
}

export type TunnelConnector = {
  connect(
    host: ResolvedHost,
    opts: { readonly signal: AbortSignal; readonly timeoutMs: number },
  ): Promise<TunnelConnection>
}

/**
 * ssh2 가 받았지만 아직 커널에 못 넘긴 바이트. ssh2 는 채널의 완료 콜백을 **줄에 세운 순간** 부르므로 원격이
 * 읽기를 멈춘 것이 여기서만 보인다(B-183). 줄은 둘이다 — TCP 소켓의 것과, 키 재협상 동안 쓰는 ssh2 안쪽의 것.
 * 뒤의 것은 원격이 재협상을 멈추면 끝없이 자라고 닫으면 버려진다(라운드118). 공개 표면이 없어 안쪽을 본다 —
 * `tunnel-real.test.ts` 가 잠근다.
 */
function uplinkOf(client: TunnelClientLike): Uplink {
  const inner = client as { _sock?: Socket; _protocol?: { _queue?: readonly Uint8Array[] } }
  // 안쪽 줄은 뒤로만 자라다가 통째로 비워진다. 매번 처음부터 더하면 작은 조각이 많을 때 제곱으로 느려진다.
  let seen: readonly Uint8Array[] | undefined
  let counted = 0
  let queued = 0
  return {
    pending: () => {
      const q = inner._protocol?._queue
      if (q !== seen) {
        seen = q
        counted = 0
        queued = 0
      }
      for (; q !== undefined && counted < q.length; counted += 1) queued += q[counted]?.length ?? 0
      return (inner._sock?.writableLength ?? 0) + queued
    },
  }
}

/**
 * **호스트키가 검증된 연결만 터널에 준다 (R55-A1 · CRITICAL).**
 *
 * ssh2 는 `hostVerifier` 가 없으면 **호스트키를 무조건 수락한다**(`kex.js:1194-1196`).
 * 라운드56이 실 sshd 로 재현했다 — 빈 신뢰 저장소인데 터널이 열렸고, 제품의
 * `makeHostVerifier` 를 붙이자 `Host denied` 가 됐다. 불변조건 2 는 **실제로 우회
 * 가능했다.**
 *
 * exec 은 `createSsh2Adapter` 가 연결마다 검증자를 붙이는데, 터널의 `ForwardingClient`
 * 는 `forwardOut` 하나뿐이라 **자유 주입이면 미검증 `Client` 가 그대로 들어온다.**
 * 그래서 터널도 자기 커넥터를 갖는다 — 연결을 만드는 자리가 검증을 붙이는 자리다.
 *
 * ## verifier 는 **연결 하나짜리**다
 *
 * `host-verifier.ts` 가 적는다: *"하나를 여러 연결에 재사용하면 남의 결말을 읽는다."*
 * 그래서 부팅에서 한 인스턴스를 만들어 두는 안은 틀렸고, 라운드56이 그것을 짚었다 —
 * `makeHostVerifier(store, tenantId, host)` 가 `HostConfig` 를 요구하는데 **부팅에는
 * 어느 호스트인지가 없다.** 문법적으로도 불가능하다. `connectReady` 가 연결마다 만든다.
 *
 * ## rekey 는 재검증하지만 리스너를 닫지는 않는다
 *
 * ssh2 는 rekey 때 `_hostVerified = false` 로 되돌려(`kex.js:548`) 호스트키를 다시
 * 검증한다. 그러나 **실패하면 소켓만 죽고** 로컬 리스너는 살아남는다 — 그 뒤를 받는 것이
 * `openTunnel` 의 `client.on('close')` 다. 까닭은 `hostKeyRefusal()` 이 준다. 그리고 **신뢰 저장소에서 항목을 지워도 다음
 * KEX 까지는 아무 일도 일어나지 않는다.** 즉시 끊어야 하면 프로세스를 재시작한다.
 */
export function createSsh2TunnelConnector(deps: {
  readonly store: HostKeyStore
  readonly tenantId: string
  /** 테스트가 전송만 갈아끼운다. 기본은 ssh2 `Client` 다. */
  readonly makeClient?: () => TunnelClientLike
}): TunnelConnector {
  return {
    async connect(host, opts) {
      const { client, hostKeyRefusal } = await connectReady<TunnelClientLike>(deps.makeClient ?? createClient, host, deps, opts)
      return { client, uplink: uplinkOf(client), hostKeyRefusal, end: () => endClient(client) }
    },
  }
}
