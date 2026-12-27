import {
  ProtocolErrorCode,
  SUPPORTED_PROTOCOL_VERSIONS,
  isJSONRPCRequest,
  type McpServer,
  type Transport,
} from '@modelcontextprotocol/server'
import { forMessage } from '@sentinel-ssh/core'
import { StdioServerTransport } from '@modelcontextprotocol/server/stdio'
import { onceByReason } from './server.js'

/**
 * **stdio 연결을 2025 판에 고정한다 (B-163).**
 *
 * SDK 의 두 판 진입점은 2026-07-28 을 함께 광고하고, 권장 클라이언트는 그것을 먼저 고른다.
 * 그 판에는 **서버가 사람에게 묻는 요청이 없다** — `elicitInput` 이 던지고, 승인자는 그것을
 * 거부로 접으므로(불변조건 3) 승인이 필요한 exec · 셸 · 터널이 묻지도 않고 전부 막힌다.
 * 닫힌 쪽으로 실패하지만 제품이 동작하지 않는다.
 *
 * 그래서 전송에 직접 붙이고 앞에 문을 하나 둔다. 문이 하는 일은 둘이다:
 *
 *   `server/discover`       언제나 "그런 메서드가 없다". 클라이언트는 이 답을 옛 판 서버로 읽고
 *                           `initialize` 로 내려온다. SDK 기본값도 지금은 같은 답이지만 SDK 가 기본
 *                           목록을 넓히는 날 조용히 다시 광고하게 되므로 우리가 답한다
 *   `initialize` 앞의 요청  거절한다. 새 판을 기억하는 클라이언트는 탐침 없이 바로 툴을 부른다 —
 *                           받아 주면 클라이언트 능력을 모르는 채 실행돼 승인이 다시 말없이 막힌다
 *
 * 새 판만 말하는 클라이언트는 붙지 못한다. 그 판의 승인 흐름은 [B-164] 가 갖는다.
 */
const VERSION_KEY = 'io.modelcontextprotocol/protocolVersion'

type Message = Parameters<NonNullable<Transport['onmessage']>>[0]
type Refusal = { code: number; message: string; data?: Record<string, unknown> }

/** 요청이 스스로 밝힌 판. 봉투가 없으면 `undefined`. */
function claimedVersion(m: Message): string | undefined {
  const params = 'params' in m ? (m.params as { _meta?: Record<string, unknown> } | undefined) : undefined
  const v = params?._meta?.[VERSION_KEY]
  return typeof v === 'string' ? v : undefined
}

/**
 * 전송 앞에 문을 세운다. **감싼 전송이 `start` 하기 전에 문이 서 있다** — 연결이 끝난 뒤에 끼우면
 * 이미 도착해 있던 요청이 지나가는지가 SDK 의 내부 실행 순서에 달린다.
 */
function initializeFirst(wire: Transport, sinks: StdioSinks): Transport {
  const warn = onceByReason(sinks.warn)
  /** 방금 난 오류. SDK 는 치명적일 때 **같은 틱에** 이어서 닫는다 — 틱이 지나면 닫힘과 무관하다. */
  let failing = false
  let gate: 'closed' | 'opening' | 'open' = 'closed'
  let openingId: unknown

  const refusalOf = (m: Message): Refusal | undefined => {
    if (!isJSONRPCRequest(m)) return undefined
    if (m.method === 'server/discover') {
      return { code: ProtocolErrorCode.MethodNotFound, message: 'Method not found' }
    }
    if (m.method === 'initialize') {
      // **받는 순간 연다.** 응답을 기다리면 `initialize` 에 붙여 보낸 정상 요청이 거절된다.
      if (gate === 'closed') {
        gate = 'opening'
        openingId = m.id
      }
      return undefined
    }
    if (gate !== 'closed' || m.method === 'ping') return undefined
    const requested = claimedVersion(m)
    return requested === undefined
      ? { code: ProtocolErrorCode.InvalidRequest, message: 'initialize 를 먼저 보내야 한다' }
      : {
          code: ProtocolErrorCode.UnsupportedProtocolVersion,
          message: `Unsupported protocol version: ${requested}`,
          data: { supported: [...SUPPORTED_PROTOCOL_VERSIONS], requested },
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
        warn(forMessage(e.message))
        gated.onerror?.(e)
      }
      wire.onmessage = (m, extra) => {
        const refusal = refusalOf(m)
        if (refusal === undefined) {
          gated.onmessage?.(m, extra)
          return
        }
        // 거절되는 것은 요청뿐이라 id 가 있다. 못 보내면 전송이 닫힌 것이고 그 처리는 전송이 한다.
        const id = (m as { id: string | number }).id
        wire.send({ jsonrpc: '2.0', id, error: refusal }).catch(() => undefined)
      }
      return wire.start()
    },
    send: (m, opts) => {
      // 거절된 `initialize` 는 없던 일이다 — 열어 두면 클라이언트 능력을 모르는 채 툴이 돈다.
      if (gate === 'opening' && !('method' in m) && m.id === openingId) gate = 'error' in m ? 'closed' : 'open'
      return wire.send(m, opts)
    },
    close: () => wire.close(),
  }
  return gated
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

export const connectStdio = (
  server: McpServer,
  sinks: StdioSinks,
  transport: Transport = new StdioServerTransport(),
): Promise<void> => server.connect(initializeFirst(transport, sinks))
