import { randomBytes } from 'node:crypto'
import {
  recordAnswerRefusal,
  unavailableError,
  type AuditSink,
  type Principal,
  type UnansweredWhy,
} from '@sentinel-ssh/core'
import { CLIENT_CAPABILITIES_META_KEY, inputRequired, type InputRequiredResult, type ServerContext } from '@modelcontextprotocol/server'
import { Unanswered } from './approver/unavailable.js'
import { errorToMcpResult } from './register.js'
import type { HandlerCtx, ToolRegistrar } from './server.js'

/**
 * **`2026-07-28` 판의 승인 (B-164).** 이 판에는 서버가 거는 요청이 없다. 툴이 질문을 **결과로** 돌려주고, 클라이언트는 답을 실어 같은
 * 툴을 다시 부른다. 그 두 번째 요청을 핸들러에 넣으면 승인받은 것과 도는 것이 다를 수 있다 — 인자를 다시 고르기 때문이다. 그래서
 * **첫 요청의 파이프라인을 `elicitInput` 안에 세워 둔다.** 조립은 한 번이고, 다시 온 요청은 답을 나를 뿐이다.
 *
 * `requestState` 와 `inputResponses` 를 읽는 곳은 이 파일뿐이다.
 */

/** 질문의 이름. 한 호출은 한 번만 묻는다. */
const KEY = 'approval'

type Answer = Awaited<ReturnType<HandlerCtx['mcpReq']['elicitInput']>>
type Callback = (args: unknown, ctx: HandlerCtx) => unknown

export type ParkingDeps = {
  readonly audit: AuditSink
  readonly principal: Principal
  /** 거절한 답의 까닭을 운영자에게. 되풀이를 누르는 것은 부르는 쪽이다 — 클라이언트가 같은 것을 끝없이 보낼 수 있다. */
  readonly warn: (message: string) => void
  /** 화면에 적을 벽시계. 시험만 바꾼다. */
  readonly wall?: () => number
}

export type Parking = {
  /** 이 등록기로 등록하는 툴은 전부 세워진다. 툴마다 감싸면 하나가 빠진다. */
  over(registrar: ToolRegistrar): ToolRegistrar
  /** 도는 것과 기다리는 것을 전부 중단한다. 뒤에 오는 호출은 태어날 때 중단돼 있다. */
  hangUp(): void
  /** 새는 것을 시험이 센다. */
  readonly size: { readonly live: number; readonly waiting: number }
}

/**
 * 양식을 그릴 수 있나. SDK 가 `-32021` 을 내는 판정과 같아야 하는데 그 함수는 공개되지 않아 부를 수 없다. 갈리면 `parking.test.ts` 가
 * 진짜 SDK 로 알린다. `elicitation: {}` 는 양식이라는 뜻이다.
 */
const rendersForm = (c: ServerContext): boolean => {
  const envelope = c.mcpReq.envelope as Readonly<Record<string, { readonly elicitation?: { readonly form?: unknown; readonly url?: unknown } }>> | undefined
  const can = envelope?.[CLIENT_CAPABILITIES_META_KEY]?.elicitation
  return can !== undefined && (can.form !== undefined || can.url === undefined)
}

export function createParking(deps: ParkingDeps): Parking {
  const live = new Set<AbortController>()
  const waiting = new Set<string>()
  let gone = false

  const start = (cb: Callback, args: unknown, c: ServerContext): Promise<unknown> => {
    // 파이프라인은 첫 요청보다 오래 산다. 질문을 돌려준 뒤에는 SDK 가 첫 요청의 신호를 놓으므로 제 것이 있어야 끊을 수 있다.
    const abort = new AbortController()
    live.add(abort)
    const first = c.mcpReq.signal
    if (gone) abort.abort(new Error('연결이 끝났다'))
    else if (first.aborted) abort.abort(first.reason)
    else first.addEventListener('abort', () => abort.abort(first.reason), { once: true })

    let show: (question: InputRequiredResult) => void
    const asked = new Promise<InputRequiredResult>((r) => {
      show = r
    })
    let once = false
    let cannotAsk: InputRequiredResult | undefined

    const elicitInput: HandlerCtx['mcpReq']['elicitInput'] = (question, { signal, timeout }) =>
      new Promise<Answer>((_answer, reject) => {
        if (once) throw new Error('한 호출은 한 번만 묻는다')
        once = true
        // 서버의 시각과 길이를 같이 적는다. 클라이언트는 화면을 차례로 띄울 수 있어, 늦게 뜬 것을 길이만으로 읽으면 틀린다.
        const until = new Date((deps.wall ?? Date.now)() + timeout).toTimeString().slice(0, 8)
        const inputRequests = {
          [KEY]: inputRequired.elicit({
            message: `${question.message}\n이 화면은 ${until} 까지 유효하다(물은 때부터 ${String(timeout / 60_000)}분) — 그 뒤에 누른 승인은 받지 않는다.`,
            requestedSchema: question.requestedSchema as never,
          }),
        }
        // 세우기 **전에** 본다. SDK 의 판정은 결과가 나온 뒤라, 그것만 믿으면 답이 올 수 없는 호출이 자리를 쥔다.
        if (!rendersForm(c)) {
          cannotAsk = inputRequired({ inputRequests })
          throw new Error('클라이언트가 양식을 그리지 못한다')
        }
        signal.throwIfAborted()

        // 표는 아무 데도 적지 않는다. 가진 것만으로 답할 수 있는 값이다.
        const ticket = randomBytes(32).toString('base64url')
        const leave = (): void => {
          waiting.delete(ticket)
          clearTimeout(timer)
          signal.removeEventListener('abort', left)
        }
        const fail = (why: UnansweredWhy): void => {
          leave()
          reject(new Unanswered(why))
        }
        const left = (): void => {
          leave()
          reject(signal.reason as Error)
        }
        // 이 판에는 화면을 거둘 길이 없다. 버려진 화면의 자리를 비우는 것은 이 타이머뿐이다.
        const timer = setTimeout(() => fail('timeout'), timeout)
        timer.unref()
        signal.addEventListener('abort', left, { once: true })
        waiting.add(ticket)
        show(inputRequired({ inputRequests, requestState: ticket }))
      })

    const finished = Promise.resolve()
      .then(() => cb(args, { mcpReq: { signal: abort.signal, elicitInput } }))
      // 못 물은 결과는 감사에 남았다. 규격이 정한 `-32021` 은 SDK 가 이 질문을 보고 낸다.
      .then((result) => cannotAsk ?? result)
      .finally(() => live.delete(abort))
    return Promise.race([asked, finished])
  }

  /** 답을 실어 온 요청의 인자는 **어디에도 넘기지 않는다** — 기록에 툴과 호스트의 이름만 남긴다. */
  const resume = (tool: string, args: unknown): unknown => {
    const e = unavailableError({ why: 'unasked' })
    const host = (args as { readonly host?: unknown } | undefined)?.host
    recordAnswerRefusal(deps.audit, { tenantId: deps.principal.tenantId, principalId: deps.principal.id, tool, host }, e)
    deps.warn(`승인 답을 받지 않았다: ${e.message}`)
    return errorToMcpResult(e)
  }

  return {
    over: (registrar) => ({
      registerTool: (name, config, cb) =>
        registrar.registerTool(name, config, ((args: unknown, c: ServerContext) =>
          // **키의 수로 가르지 않는다.** SDK 는 `__proto__` 로 온 답을 프로토타입으로 만들어, 답이 없는 것처럼 보인다.
          c.mcpReq.requestState() === undefined && c.mcpReq.inputResponses === undefined
            ? start(cb as unknown as Callback, args, c)
            : resume(name, args))),
    }),
    hangUp: () => {
      gone = true
      for (const abort of [...live]) abort.abort(new Error('연결이 끝났다'))
    },
    get size() {
      return { live: live.size, waiting: waiting.size }
    },
  }
}
