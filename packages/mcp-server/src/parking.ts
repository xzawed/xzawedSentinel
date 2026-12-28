import { randomBytes } from 'node:crypto'
import {
  canonicalJson,
  deniedUnasked,
  recordAnswerRefusal,
  unavailableError,
  type AuditSink,
  type GrantStore,
  type Principal,
  type Refuse,
  type SentinelError,
  type UnansweredWhy,
} from '@sentinel-ssh/core'
import {
  CLIENT_CAPABILITIES_META_KEY,
  fromJsonSchema,
  inputRequired,
  specTypeSchemas,
  type InputRequiredResult,
  type ServerContext,
} from '@modelcontextprotocol/server'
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

/**
 * 끝난 표를 기억하는 수. 밀려난 표의 거부는 어느 명령의 것인지 모르게 된다 — 거부의 기억(`DECLINED_MAX`)과 같은 크기로 둔다. 작게
 * 잡으면 만료된 화면의 거부가 그사이의 승인들에 밀려 버려진다.
 */
export const SETTLED_MAX = 1000

type Answer = Awaited<ReturnType<HandlerCtx['mcpReq']['elicitInput']>>
type Callback = (args: unknown, ctx: HandlerCtx) => unknown

/** 답을 기다리는 호출. */
type Waiting = {
  /** 물었던 툴과 인자. 견주기만 한다. */
  readonly call: string
  readonly deadline: number
  readonly timer: NodeJS.Timeout
  readonly abort: AbortController
  readonly refuse: Refuse
  /** 승인자가 만든 양식에 맞나. */
  readonly fits: (content: unknown) => boolean
  readonly resolve: (answer: Answer) => void
  readonly reject: (e: Unanswered) => void
  /** 파이프라인의 결과. */
  readonly finished: Promise<unknown>
}

/**
 * 끝난 표. `refuse` 가 있으면 뒤에 온 거부를 한 번 듣는다. **`Waiting` 을 통째로 들지 않는다** — 인자의 글과 툴의 결과가 표의 수만큼 남는다.
 */
type Settled = { readonly why: NonNullable<Parameters<Refuse>[0]>; readonly refuse?: Refuse }

/**
 * **끝난 질문(`over`)에 온 거부도 거부로 센다 — 설계 §15 의 2, 소유자 질문이다.** 답이 다르면 이 줄과 아래 문장이 바뀐다. `cancel` 은
 * 고르지 않고 닫은 것이라 끝난 화면을 치웠을 뿐일 수 있다 — 기다리는 동안에만 거부다.
 */
const refuses = (answer: Answer | undefined, over: boolean): boolean => answer?.action === 'decline' || (!over && answer?.action === 'cancel')
const AFTER_THAT = '그 뒤에 누른 승인은 받지 않는다. 거부는 늦어도 받는다.'

const callOf = (tool: string, args: unknown): string => canonicalJson([tool, args])

const follow = (from: AbortSignal, to: AbortController): void => {
  if (from.aborted) to.abort(from.reason)
  else from.addEventListener('abort', () => to.abort(from.reason), { once: true })
}

const own = (from: unknown, key: string): unknown =>
  typeof from === 'object' && from !== null && Object.hasOwn(from, key) ? (from as Readonly<Record<string, unknown>>)[key] : undefined

/**
 * 실어 온 답. **자기 프로퍼티만 읽는다** — SDK 는 `__proto__` 로 온 것을 프로토타입으로 만든다. 이 판의 SDK 는 답의 모양을 보지 않고
 * 넘기므로 여기서 본다.
 *
 * **승인만 모양을 본다.** 거부와 닫음에 딸린 값은 뜻이 없다. 그것이 틀렸다고 버리면 사람의 거부가 창을 안 닫는다.
 */
const answerIn = (c: ServerContext): Answer | undefined => {
  const sent = own(c.mcpReq.inputResponses, KEY)
  const action = own(sent, 'action')
  if (action === 'decline' || action === 'cancel') return { action }
  const read = specTypeSchemas.ElicitResult['~standard'].validate(sent)
  return read.issues === undefined ? (read.value as Answer) : undefined
}

export type ParkingDeps = {
  readonly audit: AuditSink
  /** 모르는 표의 거부가 창을 닫는다. 창을 찾거나 열 수는 없게 이것만 받는다. */
  readonly grants: Pick<GrantStore, 'declineAll'> | undefined
  readonly principal: Principal
  /** 거절한 답의 까닭을 운영자에게. 되풀이를 누르는 것은 부르는 쪽이다 — 클라이언트가 같은 것을 끝없이 보낼 수 있다. */
  readonly warn: (message: string) => void
  /** 시한을 세는 시계. 타이머는 절전한 시간을 못 셀 수 있다. */
  readonly now: () => number
  /** 화면에 적을 벽시계. 시험만 바꾼다. */
  readonly wall?: () => number
}

export type Parking = {
  /** 이 등록기로 등록하는 툴은 전부 세워진다. 툴마다 감싸면 하나가 빠진다. */
  over(registrar: ToolRegistrar): ToolRegistrar
  /** 도는 것과 기다리는 것을 전부 중단한다. 뒤에 오는 호출은 태어날 때 중단돼 있다. */
  hangUp(): void
  /** 새는 것을 시험이 센다. */
  readonly size: { readonly live: number; readonly waiting: number; readonly settled: number }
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
  const who = { tenantId: deps.principal.tenantId, principalId: deps.principal.id }
  const live = new Set<AbortController>()
  const waiting = new Map<string, Waiting>()
  /** 넣은 순서가 곧 끝난 순서다. */
  const settled = new Map<string, Settled>()
  /**
   * 양식마다 하나. SDK 의 검사기는 만든 것을 모두 기억하고 놓지 않아, 물을 때마다 만들면 서버가 끝날 때까지 는다. 양식은 승인자가 정한
   * 몇 가지뿐이고 요청의 글자가 들지 않는다.
   */
  const forms = new Map<string, Waiting['fits']>()
  let gone = false

  const fitsOf = (form: unknown): Waiting['fits'] => {
    const key = canonicalJson(form)
    const known = forms.get(key)
    if (known !== undefined) return known
    const schema = fromJsonSchema(form as never)
    const fits: Waiting['fits'] = (content) => {
      const r = schema['~standard'].validate(content)
      return !(r instanceof Promise) && r.issues === undefined
    }
    forms.set(key, fits)
    return fits
  }

  /** 표를 기다리는 목록에서 빼고 끝난 표로 기억한다. */
  const settle = (ticket: string, as: Settled): void => {
    clearTimeout(waiting.get(ticket)?.timer)
    waiting.delete(ticket)
    settled.set(ticket, as)
    for (const oldest of settled.keys()) {
      if (settled.size <= SETTLED_MAX) break
      settled.delete(oldest)
    }
  }

  const start = (tool: string, cb: Callback, args: unknown, c: ServerContext): Promise<unknown> => {
    // 파이프라인은 첫 요청보다 오래 산다. 질문을 돌려준 뒤에는 SDK 가 첫 요청의 신호를 놓으므로 제 것이 있어야 끊을 수 있다.
    const abort = new AbortController()
    live.add(abort)
    if (gone) abort.abort(new Error('연결이 끝났다'))
    follow(c.mcpReq.signal, abort)

    let show: (question: InputRequiredResult) => void
    const asked = new Promise<InputRequiredResult>((r) => {
      show = r
    })
    let once = false
    let cannotAsk: InputRequiredResult | undefined

    const elicitInput: HandlerCtx['mcpReq']['elicitInput'] = (question, { signal, timeout, refuse }) =>
      new Promise<Answer>((resolve, reject) => {
        if (once) throw new Error('한 호출은 한 번만 묻는다')
        once = true
        // 서버의 시각과 길이를 같이 적는다. 클라이언트는 화면을 차례로 띄울 수 있어, 늦게 뜬 것을 길이만으로 읽으면 틀린다.
        const until = new Date((deps.wall ?? Date.now)() + timeout).toTimeString().slice(0, 8)
        const inputRequests = {
          [KEY]: inputRequired.elicit({
            message: `${question.message}\n이 화면은 ${until} 까지 유효하다(물은 때부터 ${String(timeout / 60_000)}분) — ${AFTER_THAT}`,
            requestedSchema: question.requestedSchema as never,
          }),
        }
        // 세우기 **전에** 본다. SDK 의 판정은 결과가 나온 뒤라, 그것만 믿으면 답이 올 수 없는 호출이 자리를 쥔다.
        if (!rendersForm(c)) {
          cannotAsk = inputRequired({ inputRequests })
          throw new Error('클라이언트가 양식을 그리지 못한다')
        }
        signal.throwIfAborted()

        const fits = fitsOf(question.requestedSchema)
        // 표는 아무 데도 적지 않는다. 가진 것만으로 답할 수 있는 값이다.
        const ticket = randomBytes(32).toString('base64url')
        // 이 판에는 화면을 거둘 길이 없다. 버려진 화면의 자리를 비우는 것은 이 타이머뿐이다.
        const timer = setTimeout(() => {
          settle(ticket, { why: 'timeout', refuse })
          reject(new Unanswered('timeout'))
        }, timeout)
        timer.unref()
        signal.addEventListener('abort', () => {
          // 화면이 이미 나간 뒤일 수 있다 — 취소와 엇갈린 질문이다. 답을 받은 뒤의 취소면 표는 그때 끝났고 여기서 고쳐 적지 않는다.
          if (waiting.has(ticket)) settle(ticket, { why: 'unasked', refuse })
          reject(signal.reason as Error)
        }, { once: true })
        waiting.set(ticket, {
          call: callOf(tool, args),
          deadline: deps.now() + timeout,
          timer,
          abort,
          refuse,
          fits,
          resolve,
          reject,
          finished,
        })
        show(inputRequired({ inputRequests, requestState: ticket }))
      })

    const finished: Promise<unknown> = Promise.resolve()
      .then(() => cb(args, { mcpReq: { signal: abort.signal, elicitInput } }))
      // 못 물은 결과는 감사에 남았다. 규격이 정한 `-32021` 은 SDK 가 이 질문을 보고 낸다.
      .then((result) => cannotAsk ?? result)
      .finally(() => live.delete(abort))
    return Promise.race([asked, finished])
  }

  /** 기록에는 **실어 온 요청**이 말한 툴과 호스트의 이름만 남긴다. */
  const record = (tool: string, args: unknown, e: SentinelError): void =>
    recordAnswerRefusal(deps.audit, { ...who, tool, host: (args as { readonly host?: unknown } | undefined)?.host }, e)

  /** 기다리는 것이 없는 표의 답. 무엇이 와도 실행은 없다. */
  const stray = (ticket: string | undefined, answer: Answer | undefined): SentinelError => {
    const past = ticket === undefined ? undefined : settled.get(ticket)
    if (!refuses(answer, true)) return unavailableError({ why: past?.why ?? 'unasked' })
    if (ticket === undefined || past === undefined) return deniedUnasked(deps.grants, who)
    if (past.refuse === undefined) return unavailableError({ why: 'used' })
    // 한 번만 듣는다. 같은 거부를 또 세면 사람이 그 뒤에 연 창이 아무도 누르지 않은 거부로 닫힌다.
    settled.set(ticket, { why: 'used' })
    return past.refuse(past.why)
  }

  /** 시한 안에 온 답 하나의 뜻. **위에서부터 본다** — 인자가 바뀌었어도 거부는 거부다(설계 §3-2). */
  const judge = (w: Waiting, tool: string, args: unknown, answer: Answer | undefined): Answer | UnansweredWhy => {
    if (refuses(answer, false)) return { action: 'decline' }
    if (w.call !== callOf(tool, args)) return 'changed'
    // `content` 가 아예 없는 승인은 2025 판과 같이 이번 한 번이다.
    return answer === undefined || (answer.content !== undefined && !w.fits(answer.content)) ? 'form' : answer
  }

  /**
   * **답을 실어 온 요청. 그 인자는 견주기만 하고 어디에도 넘기지 않는다.** 표를 없애기까지 `await` 가 없다 — 있으면 한 덩이로 온 두
   * 답이 같은 표를 쓴다.
   */
  const resume = (tool: string, args: unknown, c: ServerContext): unknown => {
    const answer = answerIn(c)
    const ticket = c.mcpReq.requestState<string>()
    let w = ticket === undefined ? undefined : waiting.get(ticket)
    // 타이머가 늦었다. 제때 울린 것과 똑같이 끝내고, 이 답은 끝난 화면의 답으로 본다.
    if (ticket !== undefined && w !== undefined && deps.now() > w.deadline) {
      settle(ticket, { why: 'timeout', refuse: w.refuse })
      w.reject(new Unanswered('timeout'))
      w = undefined
    }
    if (ticket === undefined || w === undefined) {
      const e = stray(ticket, answer)
      record(tool, args, e)
      if (e.code !== 'APPROVAL_DENIED') deps.warn(`승인 답을 받지 않았다: ${e.message}`)
      return errorToMcpResult(e)
    }
    const verdict = judge(w, tool, args, answer)
    // 거부가 아닌 것으로 끝난 표는 뒤에 올 거부를 아직 듣는다.
    settle(ticket, refuses(answer, false) ? { why: 'used' } : { why: 'used', refuse: w.refuse })
    // 파이프라인은 물었던 것만 적는다. 실려 온 것은 여기서만 보인다.
    if (verdict === 'changed') record(tool, args, unavailableError({ why: verdict }))
    if (typeof verdict === 'string') w.reject(new Unanswered(verdict))
    else w.resolve(verdict)
    // **건넨 뒤에 잇는다.** 먼저 이으면 거부 바로 뒤의 취소가 거부를 지우고 창이 열린 채 남는다.
    follow(c.mcpReq.signal, w.abort)
    return w.finished
  }

  return {
    over: (registrar) => ({
      registerTool: (name, config, cb) =>
        registrar.registerTool(name, config, ((args: unknown, c: ServerContext) =>
          // **키의 수로 가르지 않는다.** SDK 는 `__proto__` 로 온 답을 프로토타입으로 만들어, 답이 없는 것처럼 보인다.
          c.mcpReq.requestState() === undefined && c.mcpReq.inputResponses === undefined
            ? start(name, cb as unknown as Callback, args, c)
            : resume(name, args, c))),
    }),
    hangUp: () => {
      gone = true
      for (const abort of [...live]) abort.abort(new Error('연결이 끝났다'))
    },
    get size() {
      return { live: live.size, waiting: waiting.size, settled: settled.size }
    },
  }
}
