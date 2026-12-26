import { readFileSync, readdirSync } from 'node:fs'
import path from 'node:path'
import { PassThrough } from 'node:stream'
import { fileURLToPath } from 'node:url'
import { McpServer } from '@modelcontextprotocol/server'
import { StdioServerTransport } from '@modelcontextprotocol/server/stdio'
import { afterEach, describe, expect, it, vi } from 'vitest'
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
  readonly server: McpServer
  readonly aborted: string[]
  readonly hangUp: () => void
  readonly outEnded: () => boolean
  readonly calls: string[]
  readonly raw: (s: string) => void
  readonly send: (m: Record<string, unknown>) => void
  readonly reply: (id: unknown) => Promise<Msg>
  readonly request: (method: string) => Promise<Msg>
}

const open: McpServer[] = []
afterEach(async () => {
  for (const s of open.splice(0)) await s.close()
})

/** 승인을 묻는 툴 하나를 단 서버를 띄우고 줄 단위로 말을 건다. */
const dial = async (early: readonly Record<string, unknown>[] = []): Promise<Wire> => {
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
  open.push(server)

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
  await connectStdio(server, new StdioServerTransport(stdin, stdout))

  const until = async (what: string, pick: (m: Msg) => boolean): Promise<Msg> => {
    for (let n = 0; n < 200; n++) {
      const m = seen.find(pick)
      if (m !== undefined) return m
      await new Promise((r) => setTimeout(r, 5))
    }
    throw new Error(`${what} 이 오지 않았다: ${JSON.stringify(seen)}`)
  }
  return {
    server,
    aborted,
    hangUp: () => void stdin.end(),
    outEnded: () => stdin.listenerCount('data') === 0,
    calls,
    raw: (s) => void stdin.write(s),
    send: (m) => void stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...m })}\n`),
    reply: (id) => until(`${String(id)} 의 응답`, (m) => m.id === id && m.method === undefined),
    request: (method) => until(method, (m) => m.method === method),
  }
}

const init = (protocolVersion: string): Record<string, unknown> => ({
  id: 'init',
  method: 'initialize',
  params: {
    protocolVersion,
    capabilities: { elicitation: { form: {} } },
    clientInfo: { name: 't', version: '0' },
  },
})
const ask = (id: string, extra: Record<string, unknown> = {}): Record<string, unknown> => ({
  id,
  method: 'tools/call',
  params: { name: 'ask', arguments: {}, ...extra },
})

describe('stdio 연결 — 승인을 물을 수 있는 판으로만 말한다 (B-163)', () => {
  it('discover 를 먼저 보내는 클라이언트도 옛 판으로 내려와 사람에게 질문이 간다', async () => {
    const w = await dial()
    w.send({ id: 'probe', method: 'server/discover', params: ENVELOPE })
    // 권장 클라이언트는 -32601 을 "옛 판 서버" 로 읽고 `initialize` 로 내려온다.
    expect((await w.reply('probe')).error?.code).toBe(-32601)

    w.send(init('2025-11-25'))
    expect((await w.reply('init')).result?.['protocolVersion']).toBe('2025-11-25')
    w.send({ method: 'notifications/initialized' })

    w.send(ask('call'))
    const q = await w.request('elicitation/create')
    w.send({ id: q.id, result: { action: 'accept', content: { ok: 'y' } } })
    expect((await w.reply('call')).result?.['content']).toEqual([{ type: 'text', text: 'accept' }])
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

  it('initialize 없이 온 새 판 요청은 툴에 닿지 않고, 되는 판을 말하며 거절한다', async () => {
    const w = await dial()
    w.send(ask('early', ENVELOPE))
    const e = (await w.reply('early')).error
    expect(e?.code).toBe(-32022)
    expect(e?.data?.requested).toBe(MODERN)
    expect(e?.data?.supported).toContain('2025-11-25')
    expect(e?.data?.supported).not.toContain(MODERN)
    expect(w.calls).toEqual([])
  })

  it('연결하기 전에 이미 도착해 있던 요청도 문을 지난다', async () => {
    const w = await dial([ask('early', ENVELOPE)])
    expect((await w.reply('early')).error?.code).toBe(-32022)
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
    w.send(ask('early', ENVELOPE))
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
    await w.server.close()
    expect(w.outEnded()).toBe(true)
  })

  it('전송의 오류가 서버까지 올라온다', async () => {
    const w = await dial()
    const errors: string[] = []
    w.server.server.onerror = (e) => errors.push(e.message)
    w.raw('{"jsonrpc":"1.0"}\n')
    await vi.waitFor(() => expect(errors).toHaveLength(1))
  })

  it('initialize 바로 뒤에 붙여 보낸 요청을 막지 않는다 (오탐 가드)', async () => {
    const w = await dial()
    w.send(init('2025-06-18'))
    w.send({ id: 'list', method: 'tools/list', params: {} })
    expect((await w.reply('list')).result?.['tools']).toHaveLength(1)
  })

  it('initialize 앞의 ping 은 답한다 — 2025 규격이 허용한다 (오탐 가드)', async () => {
    const w = await dial()
    w.send({ id: 'p', method: 'ping' })
    expect((await w.reply('p')).result).toEqual({})
  })

  it('이어진 뒤의 discover 도 새 판을 광고하지 않는다', async () => {
    const w = await dial()
    w.send(init('2025-11-25'))
    await w.reply('init')
    w.send({ id: 'late', method: 'server/discover', params: ENVELOPE })
    expect((await w.reply('late')).error?.code).toBe(-32601)
  })
})

describe('배선 — 두 판을 함께 여는 진입점을 쓰지 않는다 (B-163)', () => {
  /**
   * `cli.ts` 는 최상위 `await` 로 프로세스를 띄우므로 import 할 수 없다. 실물은
   * `test/integration/cli-smoke.test.ts` 가 재지만 `npm run check` 는 그것을 돌리지 않는다.
   */
  const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../src')
  const code = (f: string): string =>
    readFileSync(path.join(SRC, f), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')

  it('src 어디에도 serveStdio 호출이 없고 cli 는 connectStdio 를 부른다', () => {
    const files = readdirSync(SRC, { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.ts'))
    expect(files.length).toBeGreaterThan(5)
    expect(files.filter((f) => /\bserveStdio\b/.test(code(f)))).toEqual([])
    expect(code('cli.ts')).toMatch(/connect: \(registrar\) => connectStdio\(registrar as McpServer\)/)
  })
})
