import {
  PROTOCOL_VERSION_META_KEY,
  ProtocolErrorCode,
  SUPPORTED_PROTOCOL_VERSIONS,
  classifyInboundRequest,
  isJSONRPCRequest,
  type McpServer,
  type Transport,
} from '@modelcontextprotocol/server'
import { forMessage } from '@sentinel-ssh/core'
import { StdioServerTransport, serveStdio } from '@modelcontextprotocol/server/stdio'
import { onceByReason } from './server.js'

/**
 * **두 판을 한 stdio 에서 말한다 (B-164).** `initialize` 로 여는 2025 판과, 요청마다 봉투에 판과 능력을 싣는 `2026-07-28` 판이다.
 * 둘을 여는 길은 SDK 의 진입점 하나뿐이고, **판은 연결의 것이다** — 한 번 정해지면 요청이 무엇을 주장해도 그 판의 서버만 받는다.
 *
 * 진입점만으로는 모자라 앞에 문을 세운다. 진입점은 봉투 없는 메시지가 먼저 오면 — 알림 하나라도 — 클라이언트가 무엇을 그릴 수 있는지
 * 모르는 채 옛 판으로 굳고, 그 뒤의 승인은 묻지도 않고 막힌다 (B-163). 상태마다 무엇을 하는지는 `judge` 에 있다. 까닭은 설계 §8 이다.
 *
 * 문이 내다본 판과 SDK 가 고른 판이 갈리면 안 된다. `stdio-order.test.ts` 가 여는 순서를 전수로 센다.
 */

/** SDK 는 자기가 말하는 새 판의 목록을 공개하지 않는다. */
const MODERN = '2026-07-28'
type Message = Parameters<NonNullable<Transport['onmessage']>>[0]
type Id = string | number
type Classified = ReturnType<typeof classifyInboundRequest>
type Reply = { result: Record<string, never> } | { error: { code: number; message: string; data?: Record<string, unknown> } }

/** 요청이 스스로 밝힌 판. 봉투가 없거나 판이 글자가 아니면 `undefined`. */
function claimedVersion(m: Message): string | undefined {
  const params = 'params' in m ? (m.params as { _meta?: Record<string, unknown> } | undefined) : undefined
  const v = params?._meta?.[PROTOCOL_VERSION_META_KEY]
  return typeof v === 'string' ? v : undefined
}

/**
 * 이 요청이 연결을 새 판으로 정하나. 봉투의 판정은 SDK 의 것을 부른다. **판의 이름까지 본다** — 그 함수는 모르는 판에도 새 판이라고
 * 답하는데 진입점은 그것을 거절하고 판을 정하지 않는다. 탐침(`server/discover`)도 판을 정하지 않는다.
 */
const opensModern = (seen: Classified, method: string): boolean =>
  seen.kind === 'modern' && seen.classification.revision === MODERN && method !== 'server/discover'

const unsupported = (requested: string, supported: readonly string[]): Reply => ({
  error: {
    code: ProtocolErrorCode.UnsupportedProtocolVersion,
    message: `Unsupported protocol version: ${requested}`,
    data: { supported: [...supported], requested },
  },
})

/** 진입점은 새 판의 봉투를 실은 `initialize` 를 새 판의 요청으로 가른다. 여기서는 옛 판의 첫 인사다 — 그 주장만 뗀다. */
function withoutClaim(m: Message): Message {
  if (claimedVersion(m) === undefined || !('params' in m)) return m
  const _meta: Record<string, unknown> = { ...m.params?._meta }
  delete _meta[PROTOCOL_VERSION_META_KEY]
  return { ...m, params: { ...m.params, _meta } }
}

/**
 * 거부와 닫음은 그 낱말만 넘긴다 ([B-209]). SDK 는 딸린 값이 스키마를 깨면 답을 통째로 버린다 — 사람의 거부가 「답이 없다」 가 되어
 * 창이 남고, 거부한 명령이 그 창을 탄다. 승인은 손대지 않는다: 틀린 승인은 SDK 가 버리는 것이 옳다. 서버가 보내는 요청은 승인을 묻는 것뿐이라
 * 다른 답과 섞이지 않는다.
 */
function bareRefusal(m: Message): Message {
  if (!('result' in m)) return m
  const { action } = m.result
  return action === 'decline' || action === 'cancel' ? { ...m, result: { action } } : m
}

/**
 * 전송 앞에 문을 세운다. **감싼 전송이 `start` 하기 전에 문이 서 있다** — 연결이 끝난 뒤에 끼우면
 * 이미 도착해 있던 요청이 지나가는지가 SDK 의 내부 실행 순서에 달린다.
 */
function gate(wire: Transport, sinks: StdioSinks) {
  /** 방금 난 오류. SDK 는 치명적일 때 **같은 틱에** 이어서 닫는다 — 틱이 지나면 닫힘과 무관하다. */
  let failing = false
  /** `opening` 은 `initialize` 를 넘기고 그 답을 기다리는 동안, `refused` 는 그것이 거절된 뒤다 — SDK 는 이미 옛 판으로 굳어 있다. */
  let era: 'undecided' | 'opening' | 'legacy' | 'refused' | 'modern' = 'undecided'
  /** 넘겼고 아직 답이 안 나간 `initialize` 들. 한 덩이로 둘이 올 수 있고, 하나라도 받아들여지면 붙은 것이다. */
  const greetings = new Set<unknown>()
  let started: Promise<void> | undefined
  /**
   * SDK 에 넘겼고 아직 답이 안 나간 요청의 id (B-185). 겹치면 SDK 가 앞 요청의 취소 손잡이를 덮어써, 그 명령은 취소해도 클라이언트가
   * 떠나도 멈추지 않는다. 취소된 요청에는 답이 나가지 않으므로 그 id 는 연결이 끝날 때까지 남는다 — 규격도 다시 쓰지 말라고 한다.
   */
  const inFlight = new Set<Id>()

  /**
   * 답을 기다리는 `initialize` 의 취소. 규격이 금하고, 넘기면 그 답이 안 나간다 — `send` 가 판을 매듭짓지 못해 거절된 `initialize` 뒤에도
   * 문이 열린 채 남는다.
   */
  const cancelsOpening = (m: Message): boolean =>
    'method' in m && m.method === 'notifications/cancelled' && greetings.has(m.params?.['requestId'])

  /** `pass` 는 넘기고 `reply` 는 문이 답한다. 버리면 `undefined`. */
  const judge = (m: Message): { pass: Message } | { id: Id; reply: Reply } | undefined => {
    // 봉투를 실은 알림도 버린다 — 진입점은 그것으로도 판을 정한다. 거절된 뒤에는 넘긴다: 그 `initialize` 에 붙어 온 요청이 돌고 있을 수
    // 있고, 취소가 거기 닿아야 한다.
    if (!isJSONRPCRequest(m)) return era === 'undecided' || cancelsOpening(m) ? undefined : { pass: bareRefusal(m) }
    const { id } = m
    if (inFlight.has(id)) {
      return { id, reply: { error: { code: ProtocolErrorCode.InvalidRequest, message: '진행 중인 요청의 id 를 다시 썼다' } } }
    }
    const requested = claimedVersion(m)
    if (era === 'modern') {
      // 판이 굳은 뒤에는 SDK 가 요청이 말한 판을 보지 않는다.
      return requested === undefined || requested === MODERN ? { pass: m } : { id, reply: unsupported(requested, [MODERN]) }
    }
    if (m.method === 'initialize') {
      // **받는 순간 연다.** 응답을 기다리면 `initialize` 에 붙여 보낸 정상 요청이 거절된다.
      if (era !== 'legacy') era = 'opening'
      greetings.add(id)
      return { pass: withoutClaim(m) }
    }
    if (era === 'opening' || era === 'legacy') return { pass: m }
    if (era === 'undecided') {
      const seen = classifyInboundRequest({ httpMethod: 'POST', body: m })
      if (opensModern(seen, m.method)) era = 'modern'
      // 봉투가 있으면 틀린 것도 넘긴다 — 진입점이 까닭을 대며 거절하고 판은 정하지 않는다.
      if (seen.kind !== 'legacy') return { pass: m }
    }
    // 봉투 없는 요청을 넘기면 옛 판으로 굳는다. `ping` 은 2025 규격이 첫 인사 앞에도 허용하므로 문이 답한다.
    if (m.method === 'ping') return { id, reply: { result: {} } }
    if (requested !== undefined) return { id, reply: unsupported(requested, SUPPORTED_PROTOCOL_VERSIONS) }
    return { id, reply: { error: { code: ProtocolErrorCode.InvalidRequest, message: 'initialize 를 먼저 보내야 한다' } } }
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
        if (greetings.delete(m.id) && era === 'opening') {
          if (!('error' in m)) era = 'legacy'
          else if (greetings.size === 0) era = 'refused'
        }
      }
      return wire.send(m, opts)
    },
    close: () => wire.close(),
  }
  return { gated, started: () => started, greeted: () => era === 'opening' }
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
  /**
   * 전송이 닫혔다 — 정상이든 오류든. 하던 요청의 중단은 이보다 먼저 전해진다. 새 판에서 답을 기다리는 호출은 요청이 이미 끝나 SDK 가
   * 모른다 — 받는 쪽이 끊는다.
   */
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
  /** `parking.ts` 로 감싼 것이어야 한다. 아니면 이 판에서는 승인을 물을 수 없어 전부 거부된다. */
  readonly modern: McpServer
}

export function connectStdio(servers: EraServers, sinks: StdioSinks, transport: Transport = new StdioServerTransport()): StdioLine {
  const warn = onceByReason(sinks.warn)
  const { gated, started, greeted } = gate(transport, { ...sinks, warn })
  serveStdio(
    ({ era }) => {
      if (era === 'modern' || greeted()) return servers[era]
      // 어느 메시지가 판을 정하는지는 SDK 안의 일이라 문과 갈릴 수 있다. SDK 는 이것을 "Internal server error" 로만 답한다. 새 판은 요청마다
      // 능력을 실으므로 확인할 것이 없다.
      warn('MCP SDK 가 initialize 없이 옛 판의 서버를 달라고 해서 요청을 처리하지 않았다. 설치된 SDK 의 버전을 확인하라')
      throw new Error('문이 열지 않은 판이다')
    },
    { transport: gated },
  )
  const starting = started()
  if (starting === undefined) throw new Error('MCP SDK 가 전송을 시작하지 않았다')
  return { started: starting, hangUp: () => void transport.close() }
}
