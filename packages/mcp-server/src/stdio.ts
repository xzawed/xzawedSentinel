import {
  PROTOCOL_VERSION_META_KEY,
  ProtocolErrorCode,
  SUPPORTED_PROTOCOL_VERSIONS,
  isJSONRPCRequest,
  type McpServer,
  type Transport,
} from '@modelcontextprotocol/server'
import { forMessage } from '@sentinel-ssh/core'
import { StdioServerTransport, serveStdio } from '@modelcontextprotocol/server/stdio'
import { onceByReason } from './server.js'

/**
 * **stdio 연결을 2025 판에 고정한다 (B-163).**
 *
 * SDK 의 두 판 진입점은 2026-07-28 을 함께 광고하고, 권장 클라이언트는 그것을 먼저 고른다.
 * 그 판에는 **서버가 사람에게 묻는 요청이 없다.** 거기서 묻는 길은 `parking.ts` 이고 그 서버도 부팅에서 만들지만,
 * 실물 CLI 와 실제 클라이언트로 재기 전이라 아직 열지 않는다.
 *
 * 진입점은 쓴다 — 새 판을 열 수 있는 길이 stdio 에는 그것뿐이고, 여는 것은 [B-164] 의 마지막 PR 이 한다. 대신
 * **앞에 문을 세워 새 판이 진입점에 닿지 않게 한다**:
 *
 *   `server/discover`       "그런 메서드가 없다". 클라이언트는 이 답을 옛 판 서버로 읽고
 *                           `initialize` 로 내려온다
 *   `initialize` 앞의 요청  거절한다. 새 판을 기억하는 클라이언트는 탐침 없이 바로 툴을 부른다 —
 *                           받아 주면 클라이언트 능력을 모르는 채 실행돼 승인이 다시 말없이 막힌다
 *   `initialize` 앞의 알림  버린다. 진입점은 알림 하나로도 옛 판으로 굳는다. `ping` 도 그래서 문이 답한다
 *   도는 요청과 같은 id     위의 것보다 먼저 거절한다. 까닭은 `inFlight` 에 있다 (B-185)
 *
 * 새 판만 말하는 클라이언트는 붙지 못한다.
 */
type Message = Parameters<NonNullable<Transport['onmessage']>>[0]
type Id = string | number
type Reply = { result: Record<string, never> } | { error: { code: number; message: string; data?: Record<string, unknown> } }

/** 요청이 스스로 밝힌 판. 봉투가 없으면 `undefined`. */
function claimedVersion(m: Message): string | undefined {
  const params = 'params' in m ? (m.params as { _meta?: Record<string, unknown> } | undefined) : undefined
  const v = params?._meta?.[PROTOCOL_VERSION_META_KEY]
  return typeof v === 'string' ? v : undefined
}

/** 진입점은 새 판의 봉투를 실은 `initialize` 를 새 판의 요청으로 가른다. 여기서는 옛 판의 첫 인사다 — 그 주장만 뗀다. */
function withoutClaim(m: Message): Message {
  if (claimedVersion(m) === undefined || !('params' in m)) return m
  const _meta: Record<string, unknown> = { ...m.params?._meta }
  delete _meta[PROTOCOL_VERSION_META_KEY]
  return { ...m, params: { ...m.params, _meta } }
}

/**
 * 전송 앞에 문을 세운다. **감싼 전송이 `start` 하기 전에 문이 서 있다** — 연결이 끝난 뒤에 끼우면
 * 이미 도착해 있던 요청이 지나가는지가 SDK 의 내부 실행 순서에 달린다.
 */
function initializeFirst(wire: Transport, sinks: StdioSinks) {
  /** 방금 난 오류. SDK 는 치명적일 때 **같은 틱에** 이어서 닫는다 — 틱이 지나면 닫힘과 무관하다. */
  let failing = false
  let gate: 'closed' | 'opening' | 'open' | 'refused' = 'closed'
  let openingId: unknown
  let started: Promise<void> | undefined
  /**
   * SDK 에 넘겼고 아직 답이 안 나간 요청의 id (B-185). 겹치면 SDK 가 앞 요청의 취소 손잡이를 덮어써, 그 명령은 취소해도 클라이언트가
   * 떠나도 멈추지 않는다. 취소된 요청에는 답이 나가지 않으므로 그 id 는 연결이 끝날 때까지 남는다 — 규격도 다시 쓰지 말라고 한다.
   */
  const inFlight = new Set<Id>()

  /** `pass` 는 넘기고 `reply` 는 문이 답한다. 버리면 `undefined`. */
  const judge = (m: Message): { pass: Message } | { id: Id; reply: Reply } | undefined => {
    // 거절된 뒤에는 넘긴다 — 그 `initialize` 에 붙어 온 요청이 돌고 있을 수 있고, 취소가 거기 닿아야 한다.
    if (!isJSONRPCRequest(m)) return gate === 'closed' ? undefined : { pass: m }
    const { id } = m
    if (inFlight.has(id)) {
      return { id, reply: { error: { code: ProtocolErrorCode.InvalidRequest, message: '진행 중인 요청의 id 를 다시 썼다' } } }
    }
    if (m.method === 'server/discover') {
      return { id, reply: { error: { code: ProtocolErrorCode.MethodNotFound, message: 'Method not found' } } }
    }
    if (m.method === 'initialize') {
      // **받는 순간 연다.** 응답을 기다리면 `initialize` 에 붙여 보낸 정상 요청이 거절된다.
      if (gate === 'closed' || gate === 'refused') {
        gate = 'opening'
        openingId = id
      }
      return { pass: withoutClaim(m) }
    }
    if (gate === 'opening' || gate === 'open') return { pass: m }
    if (m.method === 'ping') return { id, reply: { result: {} } }
    const requested = claimedVersion(m)
    return {
      id,
      reply: {
        error:
          requested === undefined
            ? { code: ProtocolErrorCode.InvalidRequest, message: 'initialize 를 먼저 보내야 한다' }
            : {
                code: ProtocolErrorCode.UnsupportedProtocolVersion,
                message: `Unsupported protocol version: ${requested}`,
                data: { supported: [...SUPPORTED_PROTOCOL_VERSIONS], requested },
              },
      },
    }
  }

  const gated: Transport = {
    start: () => {
      wire.onclose = () => {
        if (failing) sinks.broken()
        gated.onclose?.()
        sinks.closed()
      }
      wire.onerror = (e) => {
        // EPIPE 는 읽던 쪽이 떠났다는 뜻일 뿐이다 — 정상 이탈이 쓰는 도중에 겹친 것이다.
        failing = (e as NodeJS.ErrnoException).code !== 'EPIPE'
        queueMicrotask(() => {
          failing = false
        })
        sinks.warn(forMessage(e.message))
        gated.onerror?.(e)
      }
      wire.onmessage = (m, extra) => {
        const verdict = judge(m)
        if (verdict === undefined) return
        if ('pass' in verdict) {
          if (isJSONRPCRequest(m)) inFlight.add(m.id)
          gated.onmessage?.(verdict.pass, extra)
          return
        }
        // 못 보내면 전송이 닫힌 것이고 그 처리는 전송이 한다. 문의 답은 `gated.send` 를 지나지 않는다 — 앞 요청의 답이 아니다.
        wire.send({ jsonrpc: '2.0', id: verdict.id, ...verdict.reply }).catch(() => undefined)
      }
      started = wire.start()
      return started
    },
    send: (m, opts) => {
      if (!('method' in m)) {
        if (m.id !== undefined) inFlight.delete(m.id)
        // 거절된 `initialize` 는 없던 일이다 — 열어 두면 클라이언트 능력을 모르는 채 툴이 돈다.
        if (gate === 'opening' && m.id === openingId) gate = 'error' in m ? 'refused' : 'open'
      }
      return wire.send(m, opts)
    },
    close: () => wire.close(),
  }
  return { gated, started: () => started, greeted: () => gate !== 'closed' }
}

/**
 * 전송의 오류가 가는 곳. **필수다** — 잊으면 서버가 말없이 사라진다 (B-165 F342).
 * SDK 는 상한을 넘는 한 줄이나 stdout 오류에 전송을 닫기만 하고 이유를 아무에게도 말하지 않는다.
 */
export type StdioSinks = {
  /** 운영자에게 갈 한 줄. 같은 이유는 한 번만 온다. */
  readonly warn: (message: string) => void
  /** 전송이 **오류로** 닫혔다. 클라이언트가 정상으로 떠난 것은 부르지 않는다. */
  readonly broken: () => void
  /** 전송이 닫혔다 — 정상이든 오류든. 하던 요청의 중단은 이보다 먼저 전해진다. */
  readonly closed: () => void
}

export type StdioLine = {
  /** 감싼 전송이 시작한 결과. `serveStdio` 는 실패를 삼키므로 **부르는 쪽이 이것을 기다린다**(불변조건 9). */
  readonly started: Promise<void>
  /**
   * 하던 요청을 그 자리에서 전부 중단하고 전송을 닫는다. `serveStdio` 가 주는 손잡이를 닫지 않는다 —
   * 그쪽은 쓸 것을 다 쓴 뒤에 중단하는 길이 있어, stdout 이 막히면 영영 중단하지 않는다.
   */
  readonly hangUp: () => void
}

/** 부팅이 판마다 하나씩 만든 서버. */
export type EraServers = {
  readonly legacy: McpServer
  /** **아직 아무에게도 주지 않는다** — 위의 문이 새 판을 거절한다. */
  readonly modern: McpServer
}

export function connectStdio(servers: EraServers, sinks: StdioSinks, transport: Transport = new StdioServerTransport()): StdioLine {
  const warn = onceByReason(sinks.warn)
  const { gated, started, greeted } = initializeFirst(transport, { ...sinks, warn })
  serveStdio(
    ({ era }) => {
      if (era === 'legacy' && greeted()) return servers.legacy
      // 어느 메시지가 판을 정하는지는 SDK 안의 일이라 문과 갈릴 수 있다. SDK 는 이것을 "Internal server error" 로만 답한다.
      warn(`MCP SDK 가 문이 열지 않은 판(${era})의 서버를 달라고 해서 요청을 처리하지 않았다. 설치된 SDK 의 버전을 확인하라`)
      throw new Error('문이 열지 않은 판이다')
    },
    { transport: gated },
  )
  const starting = started()
  if (starting === undefined) throw new Error('MCP SDK 가 전송을 시작하지 않았다')
  return { started: starting, hangUp: () => void transport.close() }
}
