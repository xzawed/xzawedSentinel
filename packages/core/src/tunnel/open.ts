import type { AuditSink } from '../audit/chain.js'

/**
 * 로컬 리스너의 최소 표면. **주입받는다** — 테스트가 소켓 없이 연결을 쏠 수 있어야
 * 순서 계약(`append` → `listen` → `append` → `forwardOut`)을 흔들 수 있다.
 */
export type TunnelServer = {
  listen(port: number, host: string, cb: () => void): void
  address(): { port: number } | null
  onConnection(cb: (socket: unknown) => void): void
  close(): void
}

/** `forwardOut` 만 쓴다. ssh2 `Client` 의 그 메서드와 시그니처가 같다. */
export type ForwardingClient = {
  forwardOut(srcIP: string, srcPort: number, dstIP: string, dstPort: number, cb?: unknown): void
}

/** **설정에서 온 동결 튜플.** 이 셋이 `allowOpen` 항목 그대로다. */
export type FrozenResource = {
  readonly hostId: string
  readonly remoteHost: string
  readonly remotePort: number
}

export type TunnelDeps = {
  readonly client: ForwardingClient
  readonly audit: AuditSink
  readonly makeServer: () => TunnelServer
  readonly frozen: FrozenResource
  readonly principalId: string
  readonly tenantId: string
  readonly tunnelId: string
  readonly grantId: string
}

/** 모델·툴이 요청한 값. **로그와 대조용으로만 받는다 — 연결에 쓰지 않는다.** */
export type RequestedResource = {
  readonly remoteHost: string
  readonly remotePort: number
}

export type OpenedTunnel = {
  readonly tunnelId: string
  readonly localPort: number
  readonly server: TunnelServer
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
  const { audit, frozen, tenantId, principalId, tunnelId, grantId } = deps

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
    grantId,
  })

  // ── 2. 로컬 리스너. **127.0.0.1 에만** 묶고 포트는 커널이 준다.
  //      `0.0.0.0` 은 옵션으로도 두지 않는다 — 운영자 기계의 터널이 사내망에 열리는 것이
  //      이 기능의 최악 사고다. 포트를 모델이 고르게 하면 충돌·특권 포트 판정이 새 표면이 된다.
  const server = deps.makeServer()
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', resolve)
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
  server.onConnection(() => {
    deps.client.forwardOut('127.0.0.1', 0, frozen.remoteHost, frozen.remotePort)
  })

  return { tunnelId, localPort, server }
}
