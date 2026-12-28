import { PassThrough } from 'node:stream'
import { McpServer } from '@modelcontextprotocol/server'
import * as sdk from '@modelcontextprotocol/server/stdio'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { connectStdio } from '../src/stdio.js'

/**
 * **SDK 가 문과 갈렸을 때 (B-164).** 문이 제대로 서 있으면 일어나지 않으므로 SDK 의 진입점을 흉내로 바꿔 끼운다 —
 * 진짜 SDK 로 도는 시험(`stdio.test.ts`)과 섞이지 않게 파일을 따로 둔다.
 */
vi.mock('@modelcontextprotocol/server/stdio', async (original) => {
  const real = await original<typeof sdk>()
  return { ...real, serveStdio: vi.fn(real.serveStdio) }
})
const entry = vi.mocked(sdk.serveStdio)
const real = entry.getMockImplementation()
afterEach(() => entry.mockReset().mockImplementation(real as typeof sdk.serveStdio))

const dial = () => {
  const calls: string[] = []
  const notes: string[] = []
  const out: string[] = []
  const server = new McpServer({ name: 'sentinel-ssh', version: '0.1.0' })
  server.registerTool('run', { description: 'x' }, () => {
    calls.push('run')
    return { content: [] }
  })
  const modern = new McpServer({ name: 'sentinel-ssh', version: '0.1.0' })
  modern.registerTool('run', { description: 'x' }, () => {
    calls.push('새 판의 run')
    return { content: [] }
  })
  const stdout = new PassThrough()
  stdout.on('data', (d: Buffer) => out.push(d.toString('utf8')))
  const line = connectStdio(
    { legacy: server, modern },
    { warn: (m) => notes.push(m), broken: () => undefined, closed: () => undefined },
    new sdk.StdioServerTransport(new PassThrough(), stdout),
  )
  return { calls, notes, out, line }
}
const CALL = { jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name: 'run', arguments: {} } } as const
const ENVELOPE = {
  _meta: {
    'io.modelcontextprotocol/protocolVersion': '2026-07-28',
    'io.modelcontextprotocol/clientCapabilities': {},
  },
}

describe('문이 열지 않은 판의 서버는 주지 않는다 (B-164)', () => {
  it.each([
    ['봉투 없는 요청(옛 판으로 굳는다)', CALL],
    ['새 판의 요청', { ...CALL, params: { ...CALL.params, ...ENVELOPE } }],
  ])('%s 이 문을 지나지 않고 SDK 에 닿으면 툴은 돌지 않고, 운영자에게 한 번 말한다', async (_n, m) => {
    entry.mockImplementationOnce((factory, options) => {
      const handle = (real as typeof sdk.serveStdio)(factory, options)
      options?.transport?.onmessage?.(m)
      options?.transport?.onmessage?.(m)
      return handle
    })
    const w = dial()
    await w.line.started
    await vi.waitFor(() => expect(w.out).toHaveLength(2))
    expect(JSON.parse(w.out[0] ?? '')).toMatchObject({ id: 7, error: { code: -32603 } })
    expect(w.calls).toEqual([])
    // SDK 는 모델에게 "Internal server error" 만 준다. 이 줄이 없으면 까닭을 아무도 모른다.
    expect(w.notes).toHaveLength(1)
    expect(w.notes[0]).toMatch(/SDK/)
    expect(w.notes[0]).not.toContain('\n')
  })

  it('SDK 가 전송을 시작하지 않으면 부팅에 성공한 것으로 치지 않는다', () => {
    entry.mockImplementationOnce(() => ({ close: () => Promise.resolve() }))
    expect(dial).toThrow(/시작/)
  })
})
