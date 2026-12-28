import { readFileSync, readdirSync } from 'node:fs'
import path from 'node:path'
import { PassThrough } from 'node:stream'
import { fileURLToPath } from 'node:url'
import {
  APPROVAL_TIMEOUT_MS,
  createFileInventory,
  createGrantStore,
  createMemoryAuditSink,
  createPolicyEngine,
  createSlots,
  createTaintSession,
  denial,
  localPrincipal,
  parseConfig,
  runPipeline,
  type PipelineDeps,
} from '@sentinel-ssh/core'
import { McpServer, type Transport } from '@modelcontextprotocol/server'
import { StdioServerTransport } from '@modelcontextprotocol/server/stdio'
import { AjvJsonSchemaValidator } from '@modelcontextprotocol/server/validators/ajv'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createElicitApprover } from '../src/approver/elicit.js'
import { createTransferApprover } from '../src/approver/transfer-elicit.js'
import { createTunnelApprover } from '../src/approver/tunnel-elicit.js'
import { connectStdio } from '../src/stdio.js'

/**
 * **진짜 SDK 를 진짜 전송 바이트로 돈다 (B-163).**
 *
 * 2026-07-28 판에서는 서버가 사람에게 묻는 요청을 보낼 수 없어 승인이 전부 자동 거부됐다.
 * 유닛 전부와 실물 CLI 시험이 초록이었다 — 아무도 새 판으로 말을 걸지 않았기 때문이다.
 * 그래서 여기서는 등록기 페이크를 쓰지 않고 줄 단위 JSON 을 그대로 주고받는다.
 */

const MODERN = '2026-07-28'
/** 새 판 클라이언트가 요청마다 싣는 봉투. */
const ENVELOPE = {
  _meta: {
    'io.modelcontextprotocol/protocolVersion': MODERN,
    'io.modelcontextprotocol/clientInfo': { name: 't', version: '0' },
    'io.modelcontextprotocol/clientCapabilities': { elicitation: { form: {} } },
  },
}

type Msg = {
  id?: unknown
  method?: string
  result?: Record<string, unknown>
  error?: { code: number; message: string; data?: { supported?: string[]; requested?: string } }
}

type Wire = {
  readonly failOut: (code: string) => void
  readonly notes: string[]
  readonly broken: string[]
  /** 닫힘을 알린 때마다 한 줄 — 그때까지 중단이 전해진 툴. */
  readonly closed: string[]
  readonly server: McpServer
  readonly aborted: string[]
  readonly hangUp: () => void
  /** 진입점이 신호를 받았을 때 부르는 끊기. */
  readonly cut: () => void
  /** 클라이언트가 stdout 을 읽지 않아 버퍼가 찼다. */
  readonly jam: () => void
  readonly outEnded: () => boolean
  readonly calls: string[]
  readonly raw: (s: string) => void
  readonly send: (m: Record<string, unknown>) => void
  readonly reply: (id: unknown) => Promise<Msg>
  /** 같은 id 로 온 답 전부. */
  readonly replies: (id: unknown) => readonly Msg[]
  readonly request: (method: string) => Promise<Msg>
  readonly seen: (method: string) => readonly Msg[]
}

const open: McpServer[] = []
const REFUSE = denial('거부', undefined, { tenantId: 'local', principalId: 'local', hostId: 'h' })
/** 시계를 멈춘 시험에서도 응답은 진짜로 기다린다. */
const realSetTimeout = setTimeout
afterEach(async () => {
  vi.useRealTimers()
  for (const s of open.splice(0)) await s.close()
})

type More = (s: McpServer, marks: { readonly calls: string[]; readonly aborted: string[] }) => void

/** 새 판의 서버는 자리만 채운다. */
const pair = (legacy: McpServer) => ({ legacy, modern: new McpServer({ name: 'modern', version: '0' }) })

/** 중단을 받고도 안 끝나는 툴 — 끊기를 기다리는 것과 끝나기를 기다리는 것을 가른다. */
const hang: More = (s, { calls, aborted }) => {
  s.registerTool('hang', { description: 'x' }, (ctx) => {
    calls.push('hang')
    const { signal } = ctx.mcpReq
    const mark = (): void => void aborted.push('hang')
    // 요청과 취소가 한 덩이로 오면 부를 때 이미 중단돼 있다.
    if (signal.aborted) mark()
    else signal.addEventListener('abort', mark)
    return new Promise(() => undefined)
  })
}

/**
 * 승인을 묻는 툴 하나를 단 서버를 띄우고 줄 단위로 말을 건다. 새 판의 서버는 부른 것만 적는다 — 거기서 묻는 길은 `parking.test.ts` 와
 * `boot-modern.test.ts` 가 잰다.
 */
const dial = async (early: readonly Record<string, unknown>[] = [], more?: More): Promise<Wire> => {
  const calls: string[] = []
  const aborted: string[] = []
  const server = new McpServer({ name: 'sentinel-ssh', version: '0.1.0' })
  server.registerTool('ask', { description: 'x' }, async (ctx) => {
    calls.push('ask')
    ctx.mcpReq.signal.addEventListener('abort', () => aborted.push('ask'))
    const r = await ctx.mcpReq.elicitInput({
      message: '승인?',
      requestedSchema: { type: 'object', properties: { ok: { type: 'string' } } },
    })
    return { content: [{ type: 'text', text: r.action }] }
  })
  server.registerTool('grant', { description: 'x' }, async (ctx) => {
    const a = await createTunnelApprover(ctx as never, 60_000, () => undefined).request({
      hostId: 'h', remoteHost: 'r', remotePort: 1, reason: 'x', recentTaints: [], refuse: REFUSE,
    })
    return { content: [{ type: 'text', text: JSON.stringify(a) }] }
  })
  const modern = new McpServer({ name: 'sentinel-ssh', version: '0.1.0' })
  modern.registerTool('ask', { description: 'x' }, () => {
    calls.push('새 판의 ask')
    return { content: [] }
  })
  for (const s of [server, modern]) {
    more?.(s, { calls, aborted })
    open.push(s)
  }

  const stdin = new PassThrough()
  const stdout = new PassThrough()
  for (const m of early) stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...m })}\n`)
  const seen: Msg[] = []
  let buf = ''
  stdout.on('data', (d: Buffer) => {
    buf += d.toString('utf8')
    for (let i = buf.indexOf('\n'); i >= 0; i = buf.indexOf('\n')) {
      seen.push(JSON.parse(buf.slice(0, i)) as Msg)
      buf = buf.slice(i + 1)
    }
  })
  const notes: string[] = []
  const broken: string[] = []
  const closed: string[] = []
  const line = connectStdio(
    { legacy: server, modern },
    { warn: (m) => notes.push(m), broken: () => broken.push('x'), closed: () => closed.push(aborted.join() || 'x') },
    new StdioServerTransport(stdin, stdout, { maxBufferSize: 4096 }),
  )
  await line.started

  const until = async (what: string, pick: (m: Msg) => boolean): Promise<Msg> => {
    for (let n = 0; n < 200; n++) {
      const m = seen.find(pick)
      if (m !== undefined) return m
      await new Promise((r) => realSetTimeout(r, 5))
    }
    throw new Error(`${what} 이 오지 않았다: ${JSON.stringify(seen)}`)
  }
  return {
    failOut: (code) => void stdout.emit('error', Object.assign(new Error(code), { code })),
    notes,
    broken,
    closed,
    server,
    aborted,
    hangUp: () => void stdin.end(),
    cut: line.hangUp,
    jam: () => {
      stdout.pause()
      while (stdout.write(' '.repeat(4096)));
    },
    outEnded: () => stdin.listenerCount('data') === 0,
    calls,
    raw: (s) => void stdin.write(s),
    send: (m) => void stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...m })}\n`),
    reply: (id) => until(`${String(id)} 의 응답`, (m) => m.id === id && m.method === undefined),
    replies: (id) => seen.filter((m) => m.id === id && m.method === undefined),
    request: (method) => until(method, (m) => m.method === method),
    seen: (method) => seen.filter((m) => m.method === method),
  }
}

const init = (protocolVersion: string, capabilities: object = { elicitation: { form: {} } }): Record<string, unknown> => ({
  id: 'init',
  method: 'initialize',
  params: {
    protocolVersion,
    capabilities,
    clientInfo: { name: 't', version: '0' },
  },
})
const ask = (id: string, extra: Record<string, unknown> = {}): Record<string, unknown> => ({
  id,
  method: 'tools/call',
  params: { name: 'ask', arguments: {}, ...extra },
})

describe('stdio 연결 — 승인을 물을 수 있는 판으로만 말한다 (B-163)', () => {
  it('discover 를 먼저 보낸 클라이언트가 옛 판을 골라도 사람에게 질문이 간다', async () => {
    const w = await dial()
    w.send({ id: 'probe', method: 'server/discover', params: ENVELOPE })
    expect((await w.reply('probe')).result?.['supportedVersions']).toEqual([MODERN])

    w.send(init('2025-11-25'))
    expect((await w.reply('init')).result?.['protocolVersion']).toBe('2025-11-25')
    w.send({ method: 'notifications/initialized' })

    w.send(ask('call'))
    const q = await w.request('elicitation/create')
    w.send({ id: q.id, result: { action: 'accept', content: { ok: 'y' } } })
    expect((await w.reply('call')).result?.['content']).toEqual([{ type: 'text', text: 'accept' }])
  })

  /** 둘 다 SDK 가 같은 코드로 던진다 — 하나는 답이 틀린 것이고 하나는 묻지도 못한 것이다(B-195). */
  it.each([
    [{ result: { action: 'accept', content: {} } }, { kind: 'unavailable', why: 'form' }],
    [{ error: { code: -32602, message: 'unsupported schema' } }, { kind: 'unavailable' }],
    // 거부와 달리 딸린 값을 떼지 않는다 — 떼면 틀린 승인이 「한 번」 의 승인이 된다(B-209).
    [{ result: { action: 'accept', content: { grant: {} } } }, { kind: 'unavailable' }],
    [{ result: { action: 'accept', content: 'session' } }, { kind: 'unavailable' }],
  ])('양식이 틀린 답과 질문을 거절한 클라이언트를 가른다 — %j', async (answer, want) => {
    const w = await dial()
    w.send(init('2025-11-25'))
    await w.reply('init')
    w.send({ method: 'notifications/initialized' })
    w.send(ask('call', { name: 'grant' }))
    const q = await w.request('elicitation/create')
    w.send({ id: q.id, ...answer })
    expect((await w.reply('call')).result?.['content']).toEqual([{ type: 'text', text: JSON.stringify(want) }])
  })

  /** 전송 화면은 고를 것이 없는 빈 양식이다. SDK 가 그것을 거절하면 전송은 전부 「묻지 못했다」 가 된다. */
  it.each([
    [{ action: 'accept', content: {} }, 'accept'],
    [{ action: 'accept' }, 'accept'],
    [{ action: 'decline' }, 'decline'],
    [{ action: 'cancel' }, 'decline'],
    [{ action: 'decline', content: 'x' }, 'decline'],
  ])('전송의 빈 양식도 SDK 를 지나 답이 온다 — %j', async (result, kind) => {
    const w = await dial([], (s) => {
      s.registerTool('send', { description: 'x' }, async (ctx) => {
        const a = await createTransferApprover(ctx as never, () => undefined).request({
          principal: localPrincipal('local'), direction: 'download', hostId: 'h', localResolved: '/w/a', remotePath: '/srv/a',
          remoteRoot: '/srv', maxBytes: 1, recentTaints: [], refuse: REFUSE,
        })
        return { content: [{ type: 'text', text: a.kind }] }
      })
    })
    w.send(init('2025-11-25'))
    await w.reply('init')
    w.send({ method: 'notifications/initialized' })
    w.send(ask('call', { name: 'send' }))
    const q = await w.request('elicitation/create')
    w.send({ id: q.id, result })
    expect((await w.reply('call')).result?.['content']).toEqual([{ type: 'text', text: kind }])
  })

  /** 이것도 SDK 자신의 오류로 온다 — 만료로 읽으면 자리에 없던 사람을 찾게 된다. */
  it('물을 줄 모르는 클라이언트를 시한 만료로 읽지 않는다', async () => {
    const w = await dial()
    w.send(init('2025-11-25', {}))
    await w.reply('init')
    w.send({ method: 'notifications/initialized' })
    w.send(ask('call', { name: 'grant' }))
    const want = [{ type: 'text', text: JSON.stringify({ kind: 'unavailable' }) }]
    expect((await w.reply('call')).result?.['content']).toEqual(want)
  })

  /** 거두지 않으면 죽은 화면이 남고, 사람이 그것을 승인한다(B-168 · B-170). */
  it('승인 시한이 지나면 클라이언트에게 화면을 거두라고 알리고, 만료라고 답한다', async () => {
    const w = await dial()
    w.send(init('2025-11-25'))
    await w.reply('init')
    w.send({ method: 'notifications/initialized' })
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    w.send(ask('call', { name: 'grant' }))
    const q = await w.request('elicitation/create')
    vi.advanceTimersByTime(APPROVAL_TIMEOUT_MS - 1)
    w.send({ id: 'p', method: 'ping' })
    await w.reply('p')
    expect(w.seen('notifications/cancelled'), '시한 전에 거뒀다').toEqual([])
    vi.advanceTimersByTime(1)
    const want = [{ type: 'text', text: JSON.stringify({ kind: 'unavailable', why: 'timeout' }) }]
    expect((await w.reply('call')).result?.['content']).toEqual(want)
    await w.request('notifications/cancelled')
    expect(w.seen('notifications/cancelled')).toMatchObject([{ params: { requestId: q.id } }])
  })

  it('initialize 가 새 판을 요구해도 옛 판으로 답하고 질문이 간다', async () => {
    const w = await dial()
    w.send(init(MODERN))
    const v = (await w.reply('init')).result?.['protocolVersion']
    expect(v).toBe('2025-11-25')
    // 답만 보면 부족하다 — 문이 이 클라이언트에게만 닫혀 있어도 답은 온다(라운드109).
    w.send(ask('call'))
    await w.request('elicitation/create')
  })

  it('연결하기 전에 이미 도착해 있던 요청도 문을 지난다', async () => {
    const w = await dial([ask('early')])
    expect((await w.reply('early')).error?.code).toBe(-32600)
    expect(w.calls).toEqual([])
  })

  it('봉투도 initialize 도 없는 요청은 툴에 닿지 않는다', async () => {
    const w = await dial()
    w.send(ask('early'))
    expect((await w.reply('early')).error?.code).toBe(-32600)
    expect(w.calls).toEqual([])
  })

  it('거절한 뒤에도 initialize 하면 정상으로 이어진다', async () => {
    const w = await dial()
    w.send(ask('early'))
    await w.reply('early')
    w.send(init('2025-11-25'))
    await w.reply('init')
    w.send(ask('call'))
    expect((await w.request('elicitation/create')).method).toBe('elicitation/create')
  })

  it('실패한 initialize 는 문을 열지 않는다 — 클라이언트 능력을 모르는 채 실행된다', async () => {
    const w = await dial()
    w.send({ id: 'init', method: 'initialize', params: { protocolVersion: '2025-11-25' } })
    expect((await w.reply('init')).error).toBeDefined()
    w.send(ask('call'))
    expect((await w.reply('call')).error?.code).toBe(-32600)
    expect(w.calls).toEqual([])
  })

  it('앞선 요청의 응답을 initialize 의 성공으로 읽지 않는다', async () => {
    const w = await dial()
    w.send({ id: 'p', method: 'ping' })
    w.send({ id: 'init', method: 'initialize', params: { protocolVersion: '2025-11-25' } })
    await w.reply('p')
    await w.reply('init')
    w.send(ask('call'))
    expect((await w.reply('call')).error?.code).toBe(-32600)
  })

  /** 없는 메서드의 거절은 `initialize` 의 답보다 먼저 나간다. 그것을 첫 인사의 거절로 읽으면 문이 도로 닫힌다. */
  it('initialize 에 붙여 보낸 요청이 거절돼도 문은 열려 있다', async () => {
    const w = await dial()
    w.raw([init('2025-11-25'), { id: 'x', method: 'no/such' }].map((m) => `${JSON.stringify({ jsonrpc: '2.0', ...m })}\n`).join(''))
    expect((await w.reply('x')).error?.code).toBe(-32601)
    await w.reply('init')
    w.send(ask('call'))
    await w.request('elicitation/create')
  })

  it('클라이언트가 떠나면 답을 기다리던 툴이 중단된다', async () => {
    const w = await dial()
    w.send(init('2025-11-25'))
    await w.reply('init')
    w.send(ask('call'))
    await w.request('elicitation/create')
    w.hangUp()
    await vi.waitFor(() => expect(w.aborted).toEqual(['ask']))
  })

  it('서버를 닫으면 전송도 닫힌다', async () => {
    const w = await dial()
    w.send(init('2025-11-25'))
    await w.reply('init')
    await w.server.close()
    await vi.waitFor(() => expect(w.outEnded()).toBe(true))
  })

  it('전송의 오류가 서버까지 올라온다', async () => {
    const w = await dial()
    const errors: string[] = []
    w.server.server.onerror = (e) => errors.push(e.message)
    w.send(init('2025-11-25'))
    await w.reply('init')
    w.raw('{"jsonrpc":"1.0"}\n')
    await vi.waitFor(() => expect(errors).toHaveLength(1))
  })

  it('initialize 바로 뒤에 붙여 보낸 요청을 막지 않는다 (오탐 가드)', async () => {
    const w = await dial()
    w.send(init('2025-06-18'))
    w.send({ id: 'list', method: 'tools/list', params: {} })
    expect((await w.reply('list')).result?.['tools']).toHaveLength(2)
  })

  it('initialize 앞의 ping 은 답한다 — 2025 규격이 허용한다 (오탐 가드)', async () => {
    const w = await dial()
    w.send({ id: 'p', method: 'ping' })
    expect((await w.reply('p')).result).toEqual({})
  })

  /** `serveStdio` 는 봉투 없는 알림 하나로도 능력을 모르는 채 옛 판으로 굳는다. */
  it.each([
    { method: 'notifications/initialized' },
    { method: 'notifications/initialized', params: ENVELOPE },
    { id: 0, result: {} },
  ])('initialize 앞의 알림과 떠도는 응답은 아무 일도 하지 않는다 — %j', async (m) => {
    const w = await dial()
    w.send(m)
    w.send(init('2025-11-25'))
    expect((await w.reply('init')).result?.['protocolVersion']).toBe('2025-11-25')
    w.send(ask('call'))
    await w.request('elicitation/create')
    expect(w.notes).toEqual([])
  })

  /** SDK 는 이것을 새 판의 요청으로 가른다. 그대로 넘기면 지금 붙던 클라이언트가 못 붙는다. */
  it('새 판의 봉투를 실은 initialize 도 옛 판으로 답하고 질문이 간다', async () => {
    const w = await dial()
    const m = init('2025-11-25')
    w.send({ ...m, params: { ...(m['params'] as object), ...ENVELOPE } })
    expect((await w.reply('init')).result?.['protocolVersion']).toBe('2025-11-25')
    w.send(ask('call'))
    await w.request('elicitation/create')
  })

  it('initialize 가 거절된 뒤에도 다시 initialize 하면 이어진다', async () => {
    const w = await dial()
    w.send({ id: 'bad', method: 'initialize', params: { protocolVersion: '2025-11-25' } })
    expect((await w.reply('bad')).error).toBeDefined()
    w.send({ id: 'p', method: 'ping' })
    expect((await w.reply('p')).result).toEqual({})
    w.send(init('2025-11-25'))
    await w.reply('init')
    w.send(ask('call'))
    await w.request('elicitation/create')
  })

  /** 취소된 요청에는 답이 안 나간다. 그 답으로 문을 도로 닫으므로, 취소를 넘기면 능력을 모르는 채 열린 문이 남는다. */
  it('거절될 initialize 의 취소가 한 덩이로 와도 답이 나가고 문은 도로 닫힌다', async () => {
    const w = await dial()
    const bad = { id: 'bad', method: 'initialize', params: { protocolVersion: '2025-11-25' } }
    const cancel = { method: 'notifications/cancelled', params: { requestId: 'bad' } }
    w.raw([bad, cancel].map((m) => `${JSON.stringify({ jsonrpc: '2.0', ...m })}\n`).join(''))
    w.send({ id: 'p', method: 'ping' })
    await w.reply('p')
    w.send(ask('call'))
    expect((await w.reply('call')).error?.code).toBe(-32600)
    expect((await w.reply('bad')).error).toBeDefined()
    expect(w.calls).toEqual([])
  })

  /** 앞의 것이 거절되고 뒤의 것이 받아들여지면 클라이언트는 붙었다고 안다. 문만 닫혀 있으면 그 뒤가 전부 거절된다. */
  it('initialize 둘이 한 덩이로 와 앞의 것만 거절돼도 뒤의 것으로 붙는다', async () => {
    const w = await dial()
    const two = [{ id: 'bad', method: 'initialize', params: {} }, { ...init('2025-11-25'), id: 'good' }]
    w.raw(two.map((m) => `${JSON.stringify({ jsonrpc: '2.0', ...m })}\n`).join(''))
    expect((await w.reply('bad')).error).toBeDefined()
    expect((await w.reply('good')).error).toBeUndefined()
    w.send(ask('call'))
    await w.request('elicitation/create')
  })

  it('답을 기다리는 둘째 initialize 의 취소도 버린다 — 둘 다 답을 받고 문은 도로 닫힌다', async () => {
    const w = await dial()
    const bad = (id: string) => ({ id, method: 'initialize', params: {} })
    const cancel = { method: 'notifications/cancelled', params: { requestId: 'b' } }
    w.raw([bad('a'), bad('b'), cancel].map((m) => `${JSON.stringify({ jsonrpc: '2.0', ...m })}\n`).join(''))
    for (const id of ['a', 'b']) expect((await w.reply(id)).error).toBeDefined()
    w.send(ask('call'))
    expect((await w.reply('call')).error?.code).toBe(-32600)
    expect(w.calls).toEqual([])
  })

  it('열린 옛 판의 연결에 다시 보낸 initialize 도 취소되지 않고 답을 받는다', async () => {
    const w = await dial()
    w.send(init('2025-11-25'))
    await w.reply('init')
    const again = [{ id: 'again', method: 'initialize', params: {} }, { method: 'notifications/cancelled', params: { requestId: 'again' } }]
    w.raw(again.map((m) => `${JSON.stringify({ jsonrpc: '2.0', ...m })}\n`).join(''))
    expect((await w.reply('again')).error).toBeDefined()
    w.send(ask('call'))
    await w.request('elicitation/create')
  })

  /** id `1` 과 `"1"` 은 다른 요청이다. */
  it('initialize 와 글자만 같은 id 의 취소는 도는 요청에 닿는다', async () => {
    const w = await dial([], hang)
    const cancel = { method: 'notifications/cancelled', params: { requestId: '1' } }
    w.raw([{ ...init('2025-11-25'), id: 1 }, ask('1', { name: 'hang' }), cancel].map((m) => `${JSON.stringify({ jsonrpc: '2.0', ...m })}\n`).join(''))
    await vi.waitFor(() => expect(w.aborted).toEqual(['hang']))
  })

  it('답이 나간 initialize 의 id 를 이어받은 요청은 취소된다 (오탐 가드)', async () => {
    const w = await dial([], hang)
    w.send(init('2025-11-25'))
    await w.reply('init')
    w.send(ask('init', { name: 'hang' }))
    await vi.waitFor(() => expect(w.calls).toEqual(['hang']))
    w.send({ method: 'notifications/cancelled', params: { requestId: 'init' } })
    await vi.waitFor(() => expect(w.aborted).toEqual(['hang']))
  })

  /** 거절될 `initialize` 에 붙어 온 요청은 이미 돌고 있다. 문을 다시 닫으며 취소까지 막으면 멈출 길이 없다. */
  it('initialize 가 거절된 뒤에 온 취소도 도는 요청에 닿는다', async () => {
    const w = await dial([], hang)
    w.send({ id: 'bad', method: 'initialize', params: { protocolVersion: '2025-11-25' } })
    w.send(ask('call', { name: 'hang' }))
    expect((await w.reply('bad')).error).toBeDefined()
    await vi.waitFor(() => expect(w.calls).toEqual(['hang']))
    w.send({ method: 'notifications/cancelled', params: { requestId: 'call' } })
    await vi.waitFor(() => expect(w.aborted).toEqual(['hang']))
  })

  /** 진입점은 한 덩이를 메시지마다 쉬어 가며 넘긴다 — 사이에 낀 것이 많으면 취소는 툴이 돌기 시작한 뒤에 온다. 그래도 닿아야 한다. */
  it.each([0, 2, 40])('initialize 와 한 덩이로 온 요청과 그 취소도 순서대로 닿는다 — 사이에 %i 개', async (between) => {
    const w = await dial([], hang)
    const lines = [
      init('2025-11-25'),
      { method: 'notifications/initialized' },
      ask('call', { name: 'hang' }),
      ...Array.from({ length: between }, (_, n) => ({ id: n, method: 'ping' })),
      { method: 'notifications/cancelled', params: { requestId: 'call' } },
      { id: 'p', method: 'ping' },
    ]
    w.raw(lines.map((m) => `${JSON.stringify({ jsonrpc: '2.0', ...m })}\n`).join(''))
    await w.reply('p')
    await vi.waitFor(() => expect(w.aborted).toEqual(['hang']))
  })

  /** 이미 열린 문은 뒤에 온 `initialize` 가 닫지 못한다. 닫히면 되던 연결이 통째로 막힌다. */
  it.each([
    ['따로', false],
    ['한 덩이로', true],
  ])('이어진 뒤 깨진 initialize 가 %s 와도 문은 열려 있다 (오탐 가드)', async (_n, together) => {
    const w = await dial()
    const bad = { id: 'bad', method: 'initialize', params: { protocolVersion: '2025-11-25' } }
    if (together) w.raw([init('2025-11-25'), bad].map((m) => `${JSON.stringify({ jsonrpc: '2.0', ...m })}\n`).join(''))
    else w.send(init('2025-11-25'))
    expect((await w.reply('init')).result).toBeDefined()
    if (!together) w.send(bad)
    expect((await w.reply('bad')).error).toBeDefined()
    w.send(ask('call'))
    await w.request('elicitation/create')
  })

  it('이어진 뒤의 discover 도 새 판을 광고하지 않는다', async () => {
    const w = await dial()
    w.send(init('2025-11-25'))
    await w.reply('init')
    w.send({ id: 'late', method: 'server/discover', params: ENVELOPE })
    expect((await w.reply('late')).error?.code).toBe(-32601)
  })
})

/** 설계 §8 의 표. 여는 순서의 전수는 `stdio-order.test.ts` 가 센다. */
describe('두 판을 한 stdio 에서 — 판은 연결의 것이다 (B-164)', () => {
  /** 요청마다 싣는 봉투의 한 칸만 바꾼다. */
  const claim = (over: Record<string, unknown>) => ({ _meta: { ...ENVELOPE._meta, ...over } })
  const other = (v: string) => claim({ 'io.modelcontextprotocol/protocolVersion': v })
  const modernOf = async (more?: More): Promise<Wire> => {
    const w = await dial([], more)
    w.send(ask('first', ENVELOPE))
    expect((await w.reply('first')).error).toBeUndefined()
    expect(w.calls.splice(0), '전제: 새 판의 서버가 받았다').toEqual(['새 판의 ask'])
    return w
  }

  it.each([
    ['바로 온', async () => await dial([ask('call', ENVELOPE)])],
    ['discover 뒤에 온', async () => {
      const w = await dial()
      w.send({ id: 'probe', method: 'server/discover', params: ENVELOPE })
      await w.reply('probe')
      w.send(ask('call', ENVELOPE))
      return w
    }],
  ])('%s 새 판의 요청은 새 판의 서버가 받는다', async (_n, start) => {
    const w = await start()
    expect((await w.reply('call')).error).toBeUndefined()
    expect(w.calls).toEqual(['새 판의 ask'])
    expect(w.notes).toEqual([])
  })

  /** 여기서 새 판으로 굳었다고 세면, 거절당하고 `initialize` 로 내려온 클라이언트가 막힌다. SDK 의 판정 함수는 모르는 판에도 새 판이라고 답한다. */
  describe.each([
    ['모르는 판', other('2027-01-01'), -32022],
    ['옛 판을 실은 봉투', other('2025-11-25'), -32022],
    ['깨진 봉투', claim({ 'io.modelcontextprotocol/clientCapabilities': 'x' }), -32602],
    ['판이 문자열이 아닌 봉투', claim({ 'io.modelcontextprotocol/protocolVersion': 7 }), -32602],
  ])('%s — SDK 가 거절하고 판은 정해지지 않는다', (_n, params, code) => {
    const refused = async (): Promise<Wire> => {
      const w = await dial()
      w.send(ask('odd', params))
      const e = (await w.reply('odd')).error
      expect(e?.code).toBe(code)
      if (code === -32022) expect(e?.data?.supported).toEqual([MODERN])
      expect(w.calls).toEqual([])
      return w
    }

    it('그 뒤에 initialize 하면 옛 판으로 붙는다', async () => {
      const w = await refused()
      w.send(init('2025-11-25'))
      expect((await w.reply('init')).result?.['protocolVersion']).toBe('2025-11-25')
      w.send(ask('call'))
      await w.request('elicitation/create')
    })

    it('그 뒤에 옳은 봉투를 실으면 새 판으로 붙는다', async () => {
      const w = await refused()
      w.send(ask('call', ENVELOPE))
      expect((await w.reply('call')).error).toBeUndefined()
      expect(w.calls).toEqual(['새 판의 ask'])
    })
  })

  /** 탐침은 판을 정하지 않는다. 봉투 없는 것이 새면 능력을 모르는 채 옛 판으로 굳는다. */
  it('discover 만 온 뒤에도 봉투 없는 것은 문이 막는다', async () => {
    const w = await dial()
    w.send({ id: 'probe', method: 'server/discover', params: ENVELOPE })
    await w.reply('probe')
    w.send({ method: 'notifications/initialized' })
    w.send({ id: 'p', method: 'ping' })
    expect((await w.reply('p')).result).toEqual({})
    w.send(ask('call'))
    expect((await w.reply('call')).error?.code).toBe(-32600)
    expect([w.calls, w.notes]).toEqual([[], []])
  })

  it('옛 판의 연결은 새 판의 봉투와 미리 실은 답을 읽지 않고 사람에게 묻는다', async () => {
    const w = await dial()
    w.send(init('2025-11-25'))
    await w.reply('init')
    w.send(ask('call', { ...ENVELOPE, inputResponses: { approval: { action: 'accept', content: { ok: 'y' } } }, requestState: 'x' }))
    const q = await w.request('elicitation/create')
    expect([w.calls, w.replies('call')]).toEqual([['ask'], []])
    w.send({ id: q.id, result: { action: 'decline' } })
    expect((await w.reply('call')).result?.['content']).toEqual([{ type: 'text', text: 'decline' }])
  })

  /** SDK 는 거절된 `initialize` 로도 옛 판에 굳는다. 새 판의 요청을 넘기면 능력을 모르는 채 옛 판의 서버가 받는다. */
  it.each([
    ask('call', ENVELOPE),
    { id: 'call', method: 'server/discover', params: ENVELOPE },
  ])('initialize 가 거절된 뒤의 새 판 요청($method)은 되는 판을 말하며 거절한다', async (m) => {
    const w = await dial()
    w.send({ id: 'bad', method: 'initialize', params: { protocolVersion: '2025-11-25' } })
    expect((await w.reply('bad')).error).toBeDefined()
    w.send(m)
    const e = (await w.reply('call')).error
    expect([e?.code, e?.data?.requested]).toEqual([-32022, MODERN])
    expect(e?.data?.supported).toContain('2025-11-25')
    expect(e?.data?.supported).not.toContain(MODERN)
    expect(w.calls).toEqual([])
  })

  /** 판이 굳은 뒤에는 SDK 가 요청이 말한 판을 보지 않는다. */
  it('새 판의 연결에서 다른 판을 주장하는 요청은 툴에 닿지 않고, 되는 판을 말하며 거절한다', async () => {
    const w = await modernOf()
    for (const v of ['2025-11-25', '2027-01-01']) {
      w.send(ask(v, other(v)))
      const e = (await w.reply(v)).error
      expect([e?.code, e?.data]).toEqual([-32022, { supported: [MODERN], requested: v }])
    }
    expect(w.calls).toEqual([])
    w.send(ask('call', ENVELOPE))
    expect((await w.reply('call')).error).toBeUndefined()
  })

  it.each([
    ['봉투 없는 요청', ask('call')],
    ['깨진 봉투', ask('call', claim({ 'io.modelcontextprotocol/protocolVersion': 7 }))],
    ['initialize', { ...init('2025-11-25'), id: 'call' }],
  ])('새 판의 연결에 온 %s 은 툴에 닿지 않는다', async (_n, m) => {
    const w = await modernOf()
    w.send(m)
    expect((await w.reply('call')).error).toBeDefined()
    w.send(ask('after'))
    expect((await w.reply('after')).error, '옛 판이 열리지 않았다').toBeDefined()
    expect(w.calls).toEqual([])
  })

  it('새 판의 연결에서 봉투 없는 취소가 도는 요청에 닿는다', async () => {
    const w = await modernOf(hang)
    w.send(ask('call', { name: 'hang', ...ENVELOPE }))
    await vi.waitFor(() => expect(w.calls).toEqual(['hang']))
    w.send({ method: 'notifications/cancelled', params: { requestId: 'call' } })
    await vi.waitFor(() => expect(w.aborted).toEqual(['hang']))
  })

  it('새 판에서도 도는 요청의 id 를 다시 쓰면 거절하고, 끊으면 그 자리에서 중단된다', async () => {
    const w = await modernOf(hang)
    w.send(ask('call', { name: 'hang', ...ENVELOPE }))
    await vi.waitFor(() => expect(w.calls).toEqual(['hang']))
    w.send(ask('call', ENVELOPE))
    expect((await w.reply('call')).error?.code).toBe(-32600)
    expect(w.calls).toEqual(['hang'])
    w.jam()
    w.cut()
    expect([w.aborted, w.closed]).toEqual([['hang'], ['hang']])
  })

  /** SDK 의 손잡이는 열린 구독에 마지막 답을 다 쓴 뒤에야 도는 요청을 중단한다. stdout 이 막히면 영영 안 끝난다. */
  it('열린 구독이 있고 stdout 이 막혀도 끊으면 그 자리에서 중단된다', async () => {
    const w = await modernOf(hang)
    w.send({ id: 'sub', method: 'subscriptions/listen', params: { notifications: { toolsListChanged: true }, ...ENVELOPE } })
    await w.request('notifications/subscriptions/acknowledged')
    w.send(ask('call', { name: 'hang', ...ENVELOPE }))
    await vi.waitFor(() => expect(w.calls).toEqual(['hang']))
    w.jam()
    w.cut()
    expect(w.aborted).toEqual(['hang'])
  })
})

/**
 * 사람이 거부하고 바로 멈추면 답과 취소가 한 덩이로 온다. SDK 는 답을 먼저 넘기지만 취소 신호가 이어서 선다 (B-196).
 * 거부에 스키마를 깨는 값이 딸려 오면 SDK 는 답을 통째로 버린다 — 거부한 명령이 열린 창을 탔다 (B-209).
 */
describe('옛 판의 거부는 스키마를 깨는 값이 딸려 와도 거부다 (B-196 · B-209)', () => {
  it.each([
    [{ action: 'decline' }, true],
    [{ action: 'cancel' }, true],
    [{ action: 'decline', content: { grant: null } }, false],
    [{ action: 'decline', content: { grant: null } }, true],
    [{ action: 'decline', content: 'session' }, false],
    [{ action: 'decline', content: [{}], resultType: 'input_required' }, false],
    [{ action: 'decline', _meta: { progressToken: {} } }, false],
    [{ action: 'cancel', content: { grant: {} } }, false],
  ])('%j · 취소가 뒤따름=%s — 거부로 적히고 창이 닫혀 다시 묻는다', async (result, cancelled) => {
    const config = parseConfig({
      tenantId: 'local',
      hosts: [{ id: 'web1', hostname: '10.0.0.11', user: 'deploy', auth: { kind: 'agent' } }],
      policy: { autoAllow: [] },
    })
    const audit = createMemoryAuditSink(() => new Date(0))
    const deps: PipelineDeps = {
      inventory: createFileInventory(config),
      policy: createPolicyEngine(config),
      adapter: {
        exec: () => Promise.resolve({
          stdout: Buffer.from(''), stderr: Buffer.from(''), bytesRawStdout: 0, bytesRawStderr: 0, truncated: false,
          exitCode: 0, exitSignal: null, coreDumped: false, timedOut: false, noExitStatus: false, aborted: false,
        }),
      },
      audit,
      taint: createTaintSession(),
      slots: createSlots(10, 'x'),
      grants: createGrantStore(() => 1_000),
      now: () => 1_000,
      warn: () => undefined,
    }
    const w = await dial([], (server) => {
      for (const name of ['first', 'evil', 'after']) {
        server.registerTool(name, { description: 'x' }, async (ctx) => {
          const approver = createElicitApprover(ctx as never, 60_000, () => undefined)
          const intent = { kind: 'exec', argv: [name] } as const
          await runPipeline({ ...deps, approver }, localPrincipal('local'), 'web1', intent, ctx.mcpReq.signal)
          return { content: [] }
        })
      }
    })
    const call = (name: string): void => w.send({ id: name, method: 'tools/call', params: { name, arguments: {} } })
    const screens = async (n: number) => {
      await vi.waitFor(() => expect(w.seen('elicitation/create')).toHaveLength(n))
      return w.seen('elicitation/create')[n - 1]?.id
    }
    w.send(init('2025-11-25'))
    await w.reply('init')
    w.send({ method: 'notifications/initialized' })

    // 창이 열린 뒤에 보내면 묻지 않고 타 버린다 — 거부할 화면을 먼저 띄운다.
    call('evil')
    const evil = await screens(1)
    call('first')
    w.send({ id: await screens(2), result: { action: 'accept', content: { grant: 'session' } } })
    await w.reply('first')

    const lines = [
      { jsonrpc: '2.0', id: evil, result },
      ...(cancelled ? [{ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 'evil' } }] : []),
    ]
    w.raw(lines.map((m) => `${JSON.stringify(m)}\n`).join(''))
    const refusals = () => audit.read('local').filter((r) => r.type === 'security')
    await vi.waitFor(() => expect(refusals()).toHaveLength(1))
    expect(refusals()).toMatchObject([{ code: 'APPROVAL_DENIED', detail: { windowsClosed: 1 } }])
    call('after')
    await screens(3)
    w.send({ id: 'evil again', method: 'tools/call', params: { name: 'evil', arguments: {} } })
    // 첫 질문만이 아니라 그 답이 온 질문에 닿는다.
    w.send({ id: await screens(4), result })
    await w.reply('evil again')
    expect(refusals()).toMatchObject([{ code: 'APPROVAL_DENIED' }, { code: 'APPROVAL_DENIED' }])
  })
})

/** SDK 의 검사기는 받은 양식 객체마다 하나를 만들어 서버가 끝날 때까지 쥔다 — 물을 때마다 새 객체를 주면 승인마다 는다. */
describe('같은 양식은 몇 번을 물어도 검사기가 하나다 (B-210)', () => {
  const COMMON = { principal: localPrincipal('local'), hostId: 'h', reason: 'x', recentTaints: [], refuse: REFUSE }
  const EXEC = { ...COMMON, wireHash: 'w', sourceKind: 'exec', argvCanonical: ['ls'], cwd: null, env: [], repeat: undefined }
  it.each([
    ['터널', (c: never) => createTunnelApprover(c, 60_000, () => undefined).request({ ...COMMON, remoteHost: 'r', remotePort: 1 })],
    ['명령', (c: never) => createElicitApprover(c, 60_000, () => undefined).request({ ...EXEC, sessionOffered: true } as never)],
    ['창을 못 여는 명령', (c: never) => createElicitApprover(c, 60_000, () => undefined).request({ ...EXEC, sessionOffered: false } as never)],
    ['전송', (c: never) => createTransferApprover(c, () => undefined).request({
      ...COMMON, direction: 'download', localResolved: '/w/a', remotePath: '/srv/a', remoteRoot: '/srv', maxBytes: 1,
    })],
  ])('%s', async (_what, request) => {
    const made = vi.spyOn(AjvJsonSchemaValidator.prototype, 'getValidator')
    try {
      const w = await dial([], (s) => {
        s.registerTool('form', { description: 'x' }, async (ctx) => ({ content: [{ type: 'text', text: (await request(ctx as never)).kind }] }))
      })
      w.send(init('2025-11-25'))
      await w.reply('init')
      w.send({ method: 'notifications/initialized' })
      made.mockClear()
      for (const id of ['a', 'b']) {
        const n = w.seen('elicitation/create').length
        w.send(ask(id, { name: 'form' }))
        await vi.waitFor(() => expect(w.seen('elicitation/create')).toHaveLength(n + 1))
        w.send({ id: w.seen('elicitation/create')[n]?.id, result: { action: 'accept', content: { grant: 'once' } } })
        expect((await w.reply(id)).result?.['content']).toEqual([{ type: 'text', text: 'accept' }])
      }
      const forms = made.mock.calls.map(([schema]) => schema)
      expect(forms).toHaveLength(2)
      expect(forms[1]).toBe(forms[0])
      // 나눠 쓰는 것이라 하나가 고치면 다음 화면이 바뀐다.
      expect(Object.isFrozen((forms[0] as { properties: object }).properties)).toBe(true)
    } finally {
      made.mockRestore()
    }
  })
})

/**
 * **말없이 끝나지 않는다 (B-165 F342).** 상한을 넘는 한 줄이 오면 SDK 가 전송을 닫는다. 이유를 아무도
 * 말하지 않아 서버가 응답도 통보도 없이 종료코드 0 으로 사라졌다.
 */
describe('전송이 오류로 닫힐 때 (B-165)', () => {
  it('상한을 넘는 한 줄 — 이유를 한 줄로 말하고 비정상 종료로 표시한다', async () => {
    const w = await dial()
    w.raw('x'.repeat(5000))
    await vi.waitFor(() => expect(w.broken).toEqual(['x']))
    expect(w.closed).toEqual(['x'])
    expect(w.notes).toHaveLength(1)
    expect(w.notes[0]).not.toContain('\n')
  })

  it('클라이언트가 정상으로 떠나면 비정상이 아니다 (오탐 가드)', async () => {
    const w = await dial()
    w.hangUp()
    await vi.waitFor(() => expect(w.outEnded()).toBe(true))
    expect(w.broken).toEqual([])
    expect(w.notes).toEqual([])
    expect(w.closed, '닫혔다는 것은 언제나 알린다 (B-174)').toEqual(['x'])
  })

  it('쓰는 중에 클라이언트가 떠난 EPIPE 도 비정상이 아니다', async () => {
    const w = await dial()
    w.failOut('EPIPE')
    await vi.waitFor(() => expect(w.outEnded()).toBe(true))
    expect(w.broken).toEqual([])
  })

  it('그 밖의 stdout 오류는 비정상이다', async () => {
    const w = await dial()
    w.failOut('EIO')
    expect(w.broken).toEqual(['x'])
  })

  it('형식이 틀린 줄은 알리되 끝낸 것으로 보지 않고, 나중의 정상 종료에 묻히지 않는다', async () => {
    const w = await dial()
    w.raw('{"jsonrpc":"1.0"}\n')
    await vi.waitFor(() => expect(w.notes).toHaveLength(1))
    expect(w.notes[0]).not.toContain('\n')
    w.hangUp()
    await vi.waitFor(() => expect(w.outEnded()).toBe(true))
    expect(w.broken).toEqual([])
  })

  it('같은 이유는 한 번만 말한다', async () => {
    const w = await dial()
    for (let i = 0; i < 5; i++) w.raw('{"jsonrpc":"1.0"}\n')
    w.send({ id: 'p', method: 'ping' })
    await w.reply('p')
    expect(w.notes).toHaveLength(1)
  })
})

/**
 * SDK 는 같은 id 가 다시 오면 앞 요청의 취소 손잡이를 덮어쓴다 — 앞의 명령은 취소해도, 클라이언트가 떠나도 `timeoutMs` 까지 돈다.
 */
describe('진행 중인 요청의 id 를 다시 쓰면 거절한다 (B-185)', () => {
  const running = async (id: unknown, name = 'hang'): Promise<Wire> => {
    const w = await dial([], hang)
    w.send(init('2025-11-25'))
    await w.reply('init')
    w.send({ method: 'notifications/initialized' })
    w.send({ ...ask('x', { name }), id })
    await vi.waitFor(() => expect(w.calls).toEqual([name]))
    return w
  }
  const list = (id: unknown): Record<string, unknown> => ({ id, method: 'tools/list', params: {} })

  /** 손잡이는 메서드를 가리지 않고 덮인다. 문이 따로 다루는 메서드가 거절을 비켜 가면 같은 구멍이다. */
  it.each([
    ask('call'),
    { id: 'call', method: 'ping' },
    { ...init('2025-11-25'), id: 'call' },
    { id: 'call', method: 'server/discover', params: ENVELOPE },
  ])('겹친 요청($method)은 SDK 에 닿지 않고, 앞의 요청은 클라이언트가 떠날 때 중단된다', async (again) => {
    const w = await running('call')
    // 두 번 보낸다 — 거절의 답이 앞 요청의 답으로 읽히면 둘째가 통과한다.
    w.send(again)
    w.send(again)
    await vi.waitFor(() => expect(w.replies('call')).toHaveLength(2))
    expect(w.replies('call').map((m) => m.error?.code)).toEqual([-32600, -32600])
    expect(w.calls).toEqual(['hang'])
    w.hangUp()
    await vi.waitFor(() => expect(w.aborted).toEqual(['hang']))
  })

  it('거절된 initialize 뒤에 다시 온 initialize 도, 거기 붙어 와 도는 요청의 id 를 쓰면 거절한다', async () => {
    const w = await dial([], hang)
    w.send({ id: 'bad', method: 'initialize', params: { protocolVersion: '2025-11-25' } })
    w.send(ask('call', { name: 'hang' }))
    expect((await w.reply('bad')).error).toBeDefined()
    await vi.waitFor(() => expect(w.calls).toEqual(['hang']))
    w.send({ ...init('2025-11-25'), id: 'call' })
    expect((await w.reply('call')).error?.code).toBe(-32600)
    w.hangUp()
    await vi.waitFor(() => expect(w.aborted).toEqual(['hang']))
  })

  it('한 덩이로 온 겹침도 거절하고, 그 거절을 initialize 의 거절로 읽지 않는다', async () => {
    const w = await dial()
    w.raw([init('2025-11-25'), list('init')].map((m) => `${JSON.stringify({ jsonrpc: '2.0', ...m })}\n`).join(''))
    await vi.waitFor(() => expect(w.replies('init')).toHaveLength(2))
    expect(w.replies('init').map((m) => m.error?.code ?? 'ok').sort()).toEqual([-32600, 'ok'])
    w.send(ask('call'))
    await w.request('elicitation/create')
  })

  it('답이 나간 id 는 다시 쓸 수 있다 — 결과든 오류든 문의 거절이든 (오탐 가드)', async () => {
    const w = await dial()
    w.send(list('a'))
    expect((await w.reply('a')).error?.code).toBe(-32600)
    w.send({ id: 'a', method: 'initialize', params: { protocolVersion: '2025-11-25' } })
    await vi.waitFor(() => expect(w.replies('a')).toHaveLength(2))
    w.send({ ...init('2025-11-25'), id: 'a' })
    await vi.waitFor(() => expect(w.replies('a')).toHaveLength(3))
    w.send(list('a'))
    await vi.waitFor(() => expect(w.replies('a')).toHaveLength(4))
    expect(w.replies('a')[3]?.result?.['tools']).toBeDefined()
  })

  /** SDK 는 없는 메서드에 **넘겨받은 그 자리에서** 답한다 — id 를 넘긴 뒤에 적으면 지운 다음에 적힌다. 첫 인사의 답은 이미 나갔다. */
  it('이어진 뒤 첫 인사의 id 로 보낸 요청이 거절돼도 문은 열려 있고 그 id 를 또 쓸 수 있다 (오탐 가드)', async () => {
    const w = await dial()
    w.send(init('2025-11-25'))
    await w.reply('init')
    w.send({ id: 'init', method: 'no/such' })
    await vi.waitFor(() => expect(w.replies('init')).toHaveLength(2))
    expect(w.replies('init')[1]?.error?.code).toBe(-32601)
    w.send(list('init'))
    await vi.waitFor(() => expect(w.replies('init')).toHaveLength(3))
    expect(w.replies('init')[2]?.result?.['tools']).toBeDefined()
  })

  /** 취소된 요청에는 답이 없어 언제 끝났는지 문이 모른다. 규격도 한 번 쓴 id 를 다시 쓰지 말라고 한다. */
  it('취소되어 답이 없는 id 는 계속 쓴 것으로 둔다', async () => {
    const w = await running('call')
    w.send({ method: 'notifications/cancelled', params: { requestId: 'call' } })
    await vi.waitFor(() => expect(w.aborted).toEqual(['hang']))
    w.send(list('call'))
    expect((await w.reply('call')).error?.code).toBe(-32600)
  })

  it('숫자 1 과 문자열 "1" 은 다른 id 다', async () => {
    const w = await running(1)
    w.send(list('1'))
    expect((await w.reply('1')).result?.['tools']).toBeDefined()
    w.send(list(1))
    expect((await w.reply(1)).error?.code).toBe(-32600)
  })

  /** 서버도 자기 요청에 0 부터 번호를 매긴다. 같은 숫자라도 방향이 다르면 다른 요청이다. */
  it('서버가 보낸 요청과 그 답의 id 는 세지 않는다', async () => {
    const w = await running(0, 'ask')
    const q = await w.request('elicitation/create')
    expect(q.id).toBe(0)
    w.send(list(0))
    expect((await w.reply(0)).error?.code).toBe(-32600)
    w.send({ id: 0, result: { action: 'accept', content: { ok: 'y' } } })
    await vi.waitFor(() => expect(w.replies(0)).toHaveLength(2))
    expect(w.replies(0)[1]?.result?.['content']).toEqual([{ type: 'text', text: 'accept' }])
  })

  it('서버의 질문에 답한 번호로 새 요청을 보낼 수 있다 (오탐 가드)', async () => {
    const w = await running('call', 'ask')
    const q = await w.request('elicitation/create')
    w.send({ id: q.id, result: { action: 'decline' } })
    await w.reply('call')
    w.send(list(q.id))
    expect((await w.reply(q.id)).result?.['tools']).toBeDefined()
  })
})

describe('시작과 끊기 — SDK 의 진입점이 대신해 주지 않는다 (B-164)', () => {
  /** `serveStdio` 는 이 실패를 삼킨다. 버리면 아무도 못 듣는 서버가 부팅에 성공한 것으로 남는다(불변조건 9). */
  it('전송이 시작하지 못하면 started 가 그 까닭으로 거절된다', async () => {
    const dead: Transport = {
      start: () => Promise.reject(new Error('stdin 을 못 잡았다')),
      send: () => Promise.resolve(),
      close: () => Promise.resolve(),
    }
    const sinks = { warn: () => undefined, broken: () => undefined, closed: () => undefined }
    const server = new McpServer({ name: 'sentinel-ssh', version: '0.1.0' })
    await expect(connectStdio(pair(server), sinks, dead).started).rejects.toThrow('stdin 을 못 잡았다')
  })

  /** 처리되지 않은 거절 하나면 Node 가 프로세스를 끝내고, 돌던 명령의 결말이 사라진다. */
  it('문의 답을 보내지 못해도 처리되지 않은 거절을 남기지 않는다', async () => {
    const sent: unknown[] = []
    const broken: Transport = {
      start: () => Promise.resolve(),
      send: (m) => (sent.push(m), Promise.reject(new Error('못 보냈다'))),
      close: () => Promise.resolve(),
    }
    const lost: unknown[] = []
    const onLost = (e: unknown): void => void lost.push(e)
    process.on('unhandledRejection', onLost)
    try {
      const sinks = { warn: () => undefined, broken: () => undefined, closed: () => undefined }
      await connectStdio(pair(new McpServer({ name: 'sentinel-ssh', version: '0.1.0' })), sinks, broken).started
      broken.onmessage?.({ jsonrpc: '2.0', id: 'p', method: 'ping' })
      await new Promise((r) => setImmediate(r))
    } finally {
      process.off('unhandledRejection', onLost)
    }
    expect(sent).toEqual([{ jsonrpc: '2.0', id: 'p', result: {} }])
    expect(lost).toEqual([])
  })

  /**
   * 닫힘을 알리는 쪽은 터널을 적기 시작하고 그 기록은 잠금을 기다릴 수 있다 — 명령의 중단이 먼저다(B-174).
   * 신호를 받은 진입점의 끊기는 **부른 그 자리에서** 중단한다. 답을 기다리는 길이면 막힌 stdout 이 그것을 붙든다.
   */
  it.each([
    ['클라이언트가 떠난다', (w: Wire) => w.hangUp(), []],
    ['stdout 이 끊긴다', (w: Wire) => w.failOut('EPIPE'), []],
    ['stdout 이 고장 난다', (w: Wire) => w.failOut('EIO'), ['x']],
    ['진입점이 끊는다', (w: Wire) => (w.cut(), expect(w.aborted).toEqual(['hang'])), []],
    ['stdout 이 막힌 채 진입점이 끊는다', (w: Wire) => (w.jam(), w.cut(), expect(w.aborted).toEqual(['hang'])), []],
  ] as const)('%s — 도는 요청을 중단한 뒤 닫힘을 한 번 알린다', async (_n, leave, broken) => {
    const w = await dial([], hang)
    w.send(init('2025-11-25'))
    await w.reply('init')
    w.send(ask('call', { name: 'hang' }))
    await vi.waitFor(() => expect(w.calls).toEqual(['hang']))
    leave(w)
    await vi.waitFor(() => expect(w.outEnded()).toBe(true))
    w.cut()
    expect(w.closed).toEqual(['hang'])
    expect(w.broken).toEqual(broken)
  })

  it('아무도 말을 걸지 않은 연결을 끊어도 닫힘을 알린다', async () => {
    const w = await dial()
    w.cut()
    expect(w.closed).toEqual(['x'])
    expect(w.broken).toEqual([])
  })
})

describe('배선 — SDK 의 진입점은 문 뒤에서만 연다 (B-163 · B-164)', () => {
  /**
   * `cli.ts` 는 최상위 `await` 로 프로세스를 띄우므로 import 할 수 없다. 실물은
   * `test/integration/cli-smoke.test.ts` 가 재지만 `npm run check` 는 그것을 돌리지 않는다.
   */
  const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../src')
  const code = (f: string): string =>
    readFileSync(path.join(SRC, f), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')

  it('serveStdio 는 stdio.ts 에만 있고 cli 는 connectStdio 의 시작을 기다린다', () => {
    const files = readdirSync(SRC, { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.ts'))
    expect(files.length).toBeGreaterThan(5)
    expect(files.filter((f) => /\bserveStdio\b/.test(code(f)))).toEqual(['stdio.ts'])
    // **통보 하나가 서버를 죽이지 않는다 (B-165 F339).** 닫힌 stderr 에 쓰면 EPIPE 가 `'error'` 로 오고,
    // 듣는 이가 없으면 진행 중이던 명령의 `end` 와 터널 닫힘까지 함께 사라진다.
    expect(code('cli.ts')).toMatch(/process\.stderr\.on\('error', /)
    expect(files.filter((f) => /\bconsole\.(error|warn)\b/.test(code(f)))).toEqual([])
    expect(code('cli.ts')).toMatch(
      /connect: \(legacy, modern\) => \{\s*const line = connectStdio\(\{ legacy: legacy as McpServer, modern: modern as McpServer \}, \{[\s\S]*?\n {8}\}\)\s*hangUp = line\.hangUp\s*return line\.started\s*\}/,
    )
  })
})
