import { PassThrough } from 'node:stream'
import type { McpServer } from '@modelcontextprotocol/server'
import { StdioServerTransport, serveStdio } from '@modelcontextprotocol/server/stdio'

/** 진짜 SDK 와 stdio 바이트로 말하는 시험이 나눠 쓴다. `parking.test.ts` · `boot-modern.test.ts` 와, 실물 CLI 를 띄우는 통합 시험이다. */

type Result = {
  readonly resultType?: string
  readonly isError?: boolean
  readonly content?: readonly { readonly text: string }[]
  readonly _meta?: Record<string, string>
  readonly requestState?: string
  readonly inputRequests?: { readonly approval?: { readonly method: string; readonly params: { readonly message: string; readonly requestedSchema: object } } }
}
export type Reply = {
  readonly id?: unknown
  readonly method?: string
  readonly result?: Result
  readonly error?: { readonly code: number; readonly message: string }
}

export const codeOf = (r: Reply): unknown => r.result?._meta?.['sentinel-ssh/code']
export const textOf = (r: Reply): string => r.result?.content?.[0]?.text ?? ''

const GRANT = (grant: string): string => `{"action":"accept","content":{"grant":"${grant}"}}`
export const [YES, SESSION, NO, ESC] = [GRANT('once'), GRANT('session'), '{"action":"decline"}', '{"action":"cancel"}']
/** 물은 요청에 답을 실어 다시 보낸다. 답은 글자 그대로의 JSON 이고, 없으면 표만 간다. */
export const back = (ticket: string, answer?: string): string =>
  `${answer === undefined ? '' : `,"inputResponses":{"approval":${answer}}`},"requestState":"${ticket}"`

/** 시계를 멈춘 시험에서도 응답은 진짜로 기다린다. */
const realSetTimeout = setTimeout

/** 줄 단위로 말을 거는 쪽. `why` 는 기다리던 것이 안 왔을 때 덧붙일 말이다. */
export const wire = (why: () => unknown = () => '') => {
  const [stdin, stdout] = [new PassThrough(), new PassThrough()]
  const seen: Reply[] = []
  let buf = ''
  stdout.on('data', (d: Buffer) => {
    buf += d.toString('utf8')
    for (let i = buf.indexOf('\n'); i >= 0; i = buf.indexOf('\n')) {
      seen.push(JSON.parse(buf.slice(0, i)) as Reply)
      buf = buf.slice(i + 1)
    }
  })
  const until = async <T>(what: string, pick: () => T | undefined): Promise<T> => {
    for (let i = 0; i < 600; i += 1) {
      const v = pick()
      if (v !== undefined) return v
      // 대개 바로 온다. 표 천 개를 쓰는 시험이 여기서 늙지 않게 한다.
      await new Promise((r) => (i < 200 ? setImmediate(r) : realSetTimeout(r, 5)))
    }
    throw new Error(`${what} 이 오지 않았다: ${JSON.stringify(seen)} · ${JSON.stringify(why())}`)
  }
  return {
    transport: new StdioServerTransport(stdin, stdout),
    seen,
    until,
    send: (text: string): void => void stdin.write(text),
    reply: (id: unknown): Promise<Reply> => until(`${String(id)} 의 응답`, () => seen.find((m) => m.id === id && m.method === undefined)),
  }
}

export const MODERN = '2026-07-28'

type Extra = { readonly extra?: string; readonly caps?: object }
/** 요청마다 싣는 봉투. */
export const envelope = (caps: object = { elicitation: { form: {} } }) => ({
  'io.modelcontextprotocol/protocolVersion': MODERN,
  'io.modelcontextprotocol/clientCapabilities': caps,
})
/** 툴을 부르는 한 줄. `extra` 는 `params` 에 덧붙는 글자 그대로의 JSON 이다 — `__proto__` 는 객체 리터럴로 적을 수 없다. */
export const callLine = (id: number, name: string, args: unknown, { extra = '', caps }: Extra = {}): string =>
  `{"jsonrpc":"2.0","id":${String(id)},"method":"tools/call","params":{"name":"${name}","arguments":${JSON.stringify(args)},"_meta":${JSON.stringify(envelope(caps))}${extra}}}\n`

/** `2026-07-28` 판으로 말을 거는 클라이언트. 서버를 주면 바로 붙고, 붙이는 함수를 주면 그 길로 붙는다. */
export const modernClient = (to: McpServer | ((transport: StdioServerTransport) => void), why?: () => unknown) => {
  const w = wire(why)
  if (typeof to === 'function') to(w.transport)
  else serveStdio(() => to, { transport: w.transport })
  let n = 0
  const line = (name: string, args: unknown, o?: Extra): { readonly id: number; readonly text: string } => {
    n += 1
    return { id: n, text: callLine(n, name, args, o) }
  }
  const call = (name: string, args: unknown, o?: Extra): Promise<Reply> => {
    const m = line(name, args, o)
    w.send(m.text)
    return w.reply(m.id)
  }
  return {
    ...w,
    line,
    call,
    /** 물었어야 한다. 표와 화면을 준다. */
    ask: async (name: string, args: unknown, o?: Extra) => {
      const { result, error } = await call(name, args, o)
      const params = result?.inputRequests?.approval?.params
      if (result?.requestState === undefined || params === undefined) throw new Error(`묻지 않았다: ${JSON.stringify(result ?? error)}`)
      return { ticket: result.requestState, message: params.message, schema: params.requestedSchema }
    },
  }
}
