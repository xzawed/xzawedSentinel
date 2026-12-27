import { PassThrough } from 'node:stream'
import { McpServer } from '@modelcontextprotocol/server'
import { StdioServerTransport } from '@modelcontextprotocol/server/stdio'
import { describe, expect, it } from 'vitest'
import { connectStdio } from '../src/stdio.js'

/**
 * **여는 순서의 전수 (B-164).** 어느 메시지가 판을 정하는지는 SDK 안의 일이고 문은 그것을 앞에서 내다본다. 한 순서씩 떠올려서는 둘이 갈리는
 * 자리를 놓친다 — 메시지 스물한 가지의 둘 · 셋짜리 순서를 전부 문과 진짜 `serveStdio` 에 태운다. **SDK 를 올리면 여기가 먼저 안다.**
 */

const [VERSION, CAPS] = ['io.modelcontextprotocol/protocolVersion', 'io.modelcontextprotocol/clientCapabilities']
const envelope = (version: unknown = '2026-07-28', caps: unknown = { elicitation: {} }) => ({ _meta: { [VERSION]: version, [CAPS]: caps } })
const HELLO = { protocolVersion: '2025-11-25', capabilities: { elicitation: {} }, clientInfo: { name: 'c', version: '1' } }
const init = (extra: object = {}) => ({ method: 'initialize', params: { ...HELLO, ...extra } })
const call = (extra: object = {}) => ({ method: 'tools/call', params: { name: 'run', arguments: {}, ...extra } })

const REQUESTS: Readonly<Record<string, object>> = {
  init: init(),
  '깨진 init': { method: 'initialize', params: {} },
  '봉투를 실은 init': init(envelope()),
  '깨진 봉투를 실은 init': init(envelope('2026-07-28', null)),
  '옛 판의 봉투를 실은 init': init(envelope('2025-11-25')),
  '모르는 판의 봉투를 실은 init': init(envelope('2027-01-01')),
  discover: { method: 'server/discover', params: envelope() },
  '봉투 없는 discover': { method: 'server/discover' },
  call: call(envelope()),
  '봉투 없는 call': call(),
  '능력이 틀린 call': call(envelope('2026-07-28', { elicitation: null })),
  '옛 판의 봉투를 실은 call': call(envelope('2025-11-25')),
  '모르는 판의 call': call(envelope('2027-01-01')),
  '능력이 없는 call': call({ _meta: { [VERSION]: '2026-07-28' } }),
  '판이 숫자인 call': call({ _meta: { [VERSION]: 7 } }),
  ping: { method: 'ping' },
  listen: { method: 'subscriptions/listen', params: { notifications: { toolsListChanged: true }, ...envelope() } },
}
const OTHERS: Readonly<Record<string, object>> = {
  알림: { method: 'notifications/initialized' },
  '봉투를 실은 알림': { method: 'notifications/cancelled', params: { requestId: 99, ...envelope() } },
  '떠도는 응답': { id: 99, result: {} },
  '첫 요청의 취소': { method: 'notifications/cancelled', params: { requestId: 0 } },
}
const ALL = [...Object.keys(REQUESTS), ...Object.keys(OTHERS)]
const orders = ALL.flatMap((a) => ALL.flatMap((b) => [[a, b], ...ALL.map((c) => [a, b, c])]))

type Seen = { readonly id?: number; readonly method?: string; readonly params?: { readonly _meta?: object }; readonly error?: { readonly message: string } }
const ticks = async (n: number): Promise<void> => {
  for (let i = 0; i < n; i += 1) await new Promise((r) => setImmediate(r))
}

/** `together` 면 한 덩이로, 아니면 앞의 것이 답을 받은 뒤에 보낸다. 셈이 틀린 것만 준다. */
const play = async (order: readonly string[], together: boolean) => {
  const [stdin, stdout] = [new PassThrough(), new PassThrough()]
  const out: Seen[] = []
  // 전송은 답을 줄째로 쓴다. 두 줄이 붙어 올 수는 있어도 한 줄이 갈리지는 않는다.
  stdout.on('data', (d: Buffer) => out.push(...d.toString('utf8').trim().split('\n').map((l) => JSON.parse(l) as Seen)))
  const ran: string[] = []
  const [odd, notes]: [string[], string[]] = [[], []]
  const serve = (era: string): McpServer => {
    const s = new McpServer({ name: era, version: '1' }, { inputRequired: { legacyShim: false } })
    s.registerTool('run', { description: 'x' }, () => {
      ran.push(era)
      if (era === 'legacy' && s.server.getClientCapabilities() === undefined && !(together && order.includes('깨진 init'))) odd.push('능력을 모르는 채 돌았다')
      return { content: [] }
    })
    return s
  }
  const line = connectStdio(
    { legacy: serve('legacy'), modern: serve('modern') },
    { warn: (m) => notes.push(m), broken: () => undefined, closed: () => undefined },
    new StdioServerTransport(stdin, stdout),
  )
  await line.started

  // 받아들인 구독의 답은 끝날 때 온다. 그 전에는 받았다는 알림이 간다.
  const answers = (id: number): number =>
    out.filter((m) => m.id === id || (m.method === 'notifications/subscriptions/acknowledged' && Object.values(m.params?._meta ?? {}).includes(id))).length
  const text = order.map((k, n) => `${JSON.stringify({ jsonrpc: '2.0', ...(k in REQUESTS ? { id: n, ...REQUESTS[k] } : OTHERS[k]) })}\n`)
  // 취소한 요청에는 답이 안 나갈 수 있다. `initialize` 는 취소할 수 없는 요청이라 언제나 답이 있어야 한다.
  const cancelledBy = (upTo: number, n: number): boolean =>
    n === 0 && order.slice(0, upTo).includes('첫 요청의 취소') && !(order[0] ?? '').includes('init')
  const settle = async (upTo: number): Promise<void> => {
    const waits = (k: string, n: number): boolean => n < upTo && k in REQUESTS && answers(n) === 0 && !cancelledBy(upTo, n)
    for (let i = 0; i < 1000 && order.some(waits); i += 1) await ticks(1)
    await ticks(5)
  }
  if (together) stdin.write(text.join(''))
  else for (const [n, t] of text.entries()) {
    stdin.write(t)
    await settle(n + 1)
  }
  await settle(order.length)
  order.forEach((k, n) => {
    if (k in REQUESTS && answers(n) !== 1 && !(answers(n) === 0 && cancelledBy(order.length, n))) odd.push(`${k} 의 답이 ${String(answers(n))}개다`)
  })
  // SDK 의 진입점은 서버를 못 받으면 이 말만 한다. 서버가 스스로 낸 `-32603` 은 제 까닭을 적는다.
  if (out.some((m) => m.error?.message === 'Internal server error')) odd.push('SDK 안에서 던졌다')
  odd.push(...notes)
  line.hangUp()
  return { ran, odd: odd.map((o) => `${order.join(' → ')}: ${o}`) }
}

describe.each([
  ['한 덩이로', true],
  ['하나씩 답을 기다려', false],
])('여는 순서의 전수 — %s 보낸다', (_n, together) => {
  it('답 없는 요청도, SDK 와 갈린 문도, 능력을 모르는 채 돈 툴도 없다', { timeout: 120_000 }, async () => {
    expect([ALL.length, orders.length]).toEqual([21, 21 * 21 + 21 ** 3])
    const odd: string[] = []
    const ran = new Map<string, readonly string[]>()
    for (let i = 0; i < orders.length; i += 200) {
      const part = orders.slice(i, i + 200)
      const played = await Promise.all(part.map((o) => play(o, together)))
      played.forEach((p, n) => {
        odd.push(...p.odd)
        ran.set((part[n] ?? []).join(), p.ran)
      })
    }
    expect(odd).toEqual([])
    // 전부 거절하는 문도 위를 지난다. 두 판이 실제로 열렸는지 본다.
    const opened = (first: string, then: string) => orders.filter((o) => o[0] === first && o[1] === then).map((o) => ran.get(o.join())?.[0])
    expect(new Set(opened('call', 'ping'))).toEqual(new Set(['modern']))
    expect(new Set(opened('discover', 'call'))).toEqual(new Set(['modern']))
    for (const hello of ['init', '봉투를 실은 init', '깨진 봉투를 실은 init', '옛 판의 봉투를 실은 init', '모르는 판의 봉투를 실은 init']) {
      expect(new Set(opened(hello, 'call')), hello).toEqual(new Set(['legacy']))
      for (const before of ['discover', '모르는 판의 call', '능력이 없는 call', '봉투 없는 call', '알림', '깨진 init']) {
        expect(ran.get([before, hello, 'call'].join()), `${before} → ${hello}`).toEqual(['legacy'])
      }
    }
  })
})
