import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { PassThrough } from 'node:stream'
import {
  APPROVAL_TIMEOUT_MS,
  MAX_COMMANDS_IN_FLIGHT,
  MAX_CONCURRENT_TRANSFERS,
  MAX_TUNNELS,
  createFileInventory,
  createGrantStore,
  createMemoryAuditSink,
  createPolicyEngine,
  createSlots,
  createTaintSession,
  localPrincipal,
  parseConfig,
  realLocalFs,
  runPipeline,
  runTransfer,
  type RawResult,
} from '@sentinel-ssh/core'
import { McpServer } from '@modelcontextprotocol/server'
import { StdioServerTransport, serveStdio } from '@modelcontextprotocol/server/stdio'
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { createParking } from '../src/parking.js'
import { registerAll, type ToolRegistrar } from '../src/server.js'

/**
 * **새 판의 승인 — 첫 요청을 세우고 다시 온 요청으로 잇는다 (B-164).**
 *
 * 진짜 SDK 를 stdio 바이트로 몰고 진짜 `registerAll` 과 `runPipeline` 을 쓴다. 손으로 만든 문맥으로는 SDK 가 답을 어떻게 고치고 신호를 언제
 * 놓는지가 안 보이고, 이 설계의 구멍은 거기에 있었다. 원격만 페이크다.
 */

const MODERN = '2026-07-28'
const FORM: object = { elicitation: { form: {} } }

type Result = {
  readonly resultType?: string
  readonly isError?: boolean
  readonly content?: readonly { readonly text: string }[]
  readonly _meta?: Record<string, string>
  readonly requestState?: string
  readonly inputRequests?: { readonly approval?: { readonly method: string; readonly params: { readonly message: string; readonly requestedSchema: object } } }
}
type Reply = { readonly id?: unknown; readonly result?: Result; readonly error?: { readonly code: number; readonly message: string } }

const base = realpathSync.native(mkdtempSync(path.join(tmpdir(), 'sentinel-parking-')))
afterAll(() => rmSync(base, { recursive: true, force: true }))
const open: McpServer[] = []
/** 시계를 멈춘 시험에서도 응답은 진짜로 기다린다. */
const realSetTimeout = setTimeout
afterEach(async () => {
  vi.useRealTimers()
  for (const s of open.splice(0)) await s.close()
})

const raw = (): RawResult => ({
  stdout: Buffer.from('hello'), stderr: Buffer.alloc(0), bytesRawStdout: 5, bytesRawStderr: 0, truncated: false,
  exitCode: 0, exitSignal: null, coreDumped: false, timedOut: false, noExitStatus: false, aborted: false,
})

const TOOL = {
  exec: ['ssh_exec', { host: 'web1', argv: ['id'] }],
  tunnel: ['ssh_tunnel_open', { host: 'web1', remoteHost: 'db', remotePort: 5432 }],
  upload: ['ssh_upload', { host: 'web1', localPath: 'a.txt', remotePath: '/srv/app/a.txt' }],
} as const

type Over = {
  readonly wall?: () => number
  readonly exec?: (signal: AbortSignal) => Promise<RawResult>
  readonly more?: (r: ToolRegistrar) => void
}

/** 새 판으로 말을 거는 클라이언트 하나와, 부팅이 조립하는 것과 같은 모양의 서버 하나. */
const dial = (over: Over = {}) => {
  const root = mkdtempSync(path.join(base, 'w-'))
  mkdirSync(path.join(root, 'cfg'))
  writeFileSync(path.join(root, 'a.txt'), 'hello')
  const config = parseConfig({
    tenantId: 'local',
    hosts: ['web1', 'web2'].map((id) => ({ id, hostname: `${id}.example`, user: 'u', auth: { kind: 'agent' } })),
    policy: { autoAllow: [{ argv0: 'df', args: [] }] },
    tunnels: { allowOpen: [{ hostId: 'web1', remoteHost: 'db', remotePort: 5432 }] },
    transfer: { localRoot: root, remoteRoots: ['/srv/app'] },
  })
  const principal = localPrincipal('local')
  const audit = createMemoryAuditSink(() => new Date(0))
  const inventory = createFileInventory(config)
  const [taint, grants] = [createTaintSession(), createGrantStore(() => 0)]
  /** 원격이 받은 것. */
  const remote: string[] = []
  const warns: string[] = []
  const warn = (m: string): void => void warns.push(m)
  const deaf = (what: string) => () => {
    remote.push(what)
    return Promise.reject(new Error('시험의 원격은 답하지 않는다'))
  }
  const parking = createParking({ audit, principal, warn, ...(over.wall === undefined ? {} : { wall: over.wall }) })
  const server = new McpServer({ name: 'sentinel-ssh', version: '0.1.0' }, { inputRequired: { legacyShim: false } })
  open.push(server)
  const wrapped = parking.over(server)
  registerAll(wrapped, {
    config,
    principal,
    runPipeline,
    runTransfer,
    listHosts: () => [],
    warn,
    deps: {
      inventory, audit, taint, grants, warn,
      policy: createPolicyEngine(config),
      adapter: {
        exec: (_h, vetted, signal) => {
          remote.push(vetted.wire.text)
          return over.exec?.(signal) ?? Promise.resolve(raw())
        },
      },
      slots: createSlots(MAX_COMMANDS_IN_FLIGHT, '명령의 자리가 찼다'),
      now: () => 0,
    },
    tunnels: {
      registry: { add: () => undefined, list: () => [], closeNow: () => undefined } as never,
      connector: { connect: deaf('tunnel') },
      makeServer: () => {
        throw new Error('여기 오면 안 된다')
      },
      slots: createSlots(MAX_TUNNELS, '터널의 자리가 찼다'),
      now: () => 0,
      warn,
      ttlMs: 300_000,
      connectTimeoutMs: 1_000,
    },
    transfer: {
      config, inventory, audit, taint, grants, warn,
      transferAdapter: { upload: deaf('upload'), download: deaf('download') },
      slots: createSlots(MAX_CONCURRENT_TRANSFERS, '전송의 자리가 찼다'),
      local: realLocalFs,
      configPath: path.join(root, 'cfg', 'config.json'),
      stateDir: path.join(root, 'cfg', 'state'),
    },
  })
  over.more?.(wrapped)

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
  serveStdio(() => server, { transport: new StdioServerTransport(stdin, stdout) })

  let n = 0
  /** `extra` 는 `params` 에 덧붙는 글자 그대로의 JSON 이다 — `__proto__` 는 객체 리터럴로 적을 수 없다. */
  const line = (name: string, args: unknown, { extra = '', caps = FORM } = {}): { readonly id: number; readonly text: string } => {
    n += 1
    const meta = JSON.stringify({ 'io.modelcontextprotocol/protocolVersion': MODERN, 'io.modelcontextprotocol/clientCapabilities': caps })
    return {
      id: n,
      text: `{"jsonrpc":"2.0","id":${String(n)},"method":"tools/call","params":{"name":"${name}","arguments":${JSON.stringify(args)},"_meta":${meta}${extra}}}\n`,
    }
  }
  const until = async <T>(what: string, pick: () => T | undefined): Promise<T> => {
    for (let i = 0; i < 400; i += 1) {
      const v = pick()
      if (v !== undefined) return v
      await new Promise((r) => realSetTimeout(r, 5))
    }
    throw new Error(`${what} 이 오지 않았다: ${JSON.stringify(seen)} · ${JSON.stringify(audit.read('local'))}`)
  }
  const reply = (id: number): Promise<Reply> => until(`${String(id)} 의 응답`, () => seen.find((m) => m.id === id))
  const call = (name: string, args: unknown, o?: Parameters<typeof line>[2]): Promise<Reply> => {
    const m = line(name, args, o)
    stdin.write(m.text)
    return reply(m.id)
  }
  return {
    call,
    line,
    reply,
    send: (text: string) => void stdin.write(text),
    /** 물었어야 한다. 표와 화면을 준다. */
    ask: async (name: string, args: unknown, o?: Parameters<typeof line>[2]) => {
      const { result, error } = await call(name, args, o)
      const params = result?.inputRequests?.approval?.params
      if (result?.requestState === undefined || params === undefined) throw new Error(`묻지 않았다: ${JSON.stringify(result ?? error)}`)
      return { ticket: result.requestState, message: params.message, schema: params.requestedSchema }
    },
    /** 파이프라인이 적은 것이 `count` 줄이 될 때까지. */
    recorded: async (count: number) => {
      await until(`감사 ${String(count)}줄`, () => (audit.read('local').length >= count ? true : undefined))
      return audit.read('local')
    },
    settledDown: () => until('도는 것이 다 끝나기', () => (parking.size.live === 0 ? true : undefined)),
    audit: () => audit.read('local'),
    parking,
    remote,
    warns,
    seen,
  }
}

const codeOf = (r: Reply): unknown => r.result?._meta?.['sentinel-ssh/code']
const textOf = (r: Reply): string => r.result?.content?.[0]?.text ?? ''
const answered = (grant = 'once', state?: string): string =>
  `,"inputResponses":{"approval":{"action":"accept","content":{"grant":"${grant}"}}}${state === undefined ? '' : `,"requestState":"${state}"`}`

describe('첫 요청 — 물을 것이 있으면 세워 두고 질문을 돌려준다', () => {
  it('원격에 닿지 않고 화면과 표를 준다 — 화면은 승인자가 만든 그것이다', async () => {
    const w = dial()
    const q = await w.ask(...TOOL.exec)
    expect(q.message).toContain('호스트 "web1" 에서 실행: "id"')
    expect(q.schema).toMatchObject({ properties: { grant: { enum: ['once', 'session'] } }, required: ['grant'] })
    expect([w.remote, w.audit(), w.parking.size]).toEqual([[], [], { live: 1, waiting: 1 }])
  })

  it('물을 것이 없으면 그대로 결과가 나가고 남는 것이 없다 (오탐 가드)', async () => {
    const w = dial()
    const r = await w.call('ssh_exec', { host: 'web1', argv: ['df'] })
    expect([r.result?.isError, w.remote, w.audit().map((e) => e.type)]).toEqual([false, ["'df'"], ['begin', 'end']])
    expect(w.parking.size).toEqual({ live: 0, waiting: 0 })
  })

  it('표는 물을 때마다 새것이고 추측할 만큼 짧지 않다', async () => {
    const w = dial()
    const tickets = [(await w.ask(...TOOL.exec)).ticket, (await w.ask(...TOOL.exec)).ticket]
    expect(new Set(tickets).size).toBe(2)
    for (const t of tickets) expect(Buffer.from(t, 'base64url').length).toBeGreaterThanOrEqual(32)
  })

  /** 서버의 시각과 길이를 같이 적는다 — 클라이언트는 화면을 차례로 띄울 수 있어, 늦게 뜬 화면은 길이만으로 읽으면 틀린다. */
  it('질문 끝에 언제까지 유효한지를 적는다', async () => {
    const w = dial({ wall: () => new Date(2026, 11, 27, 14, 27, 10).getTime() })
    for (const [name, args] of Object.values(TOOL)) {
      const { message } = await w.ask(name, args)
      expect(message.split('\n').at(-1), name).toMatch(/^이 화면은 14:32:10 까지 유효하다\(물은 때부터 5분\) — 그 뒤에 누른 승인은 받지 않는다/)
    }
  })

  /** 한 화면의 답이 두 질문에 쓰이면 사람이 못 본 것을 승인한다. 지금 두 번 묻는 툴은 없다. */
  it('한 요청에서 두 번째로 물으면 던진다 — 첫 질문은 그대로 기다린다', async () => {
    const second: string[] = []
    const w = dial({
      more: (r) =>
        r.registerTool('twice', { inputSchema: z.object({}) as never }, (async (_a: never, c: { mcpReq: { signal: AbortSignal; elicitInput: (...a: unknown[]) => Promise<unknown> } }) => {
          const ask = () => c.mcpReq.elicitInput({ message: 'q', requestedSchema: { type: 'object', properties: {} } }, { signal: c.mcpReq.signal, timeout: 60_000 })
          await Promise.all([ask(), ask().catch((e: unknown) => second.push(String(e)))])
        })),
    })
    await w.ask('twice', {})
    expect(second).toEqual([expect.stringContaining('한 번만 묻는다')])
    expect(w.parking.size).toEqual({ live: 1, waiting: 1 })
  })
})

/** 답을 읽는 핸들러라면 묻지 않은 명령이 여기서 돈다. */
describe('물은 적 없는 답 — 첫 요청으로 다루지 않는다', () => {
  it.each([
    ['승인', answered()],
    ['지어낸 표', answered('session', 'nope')],
    ['표만', ',"requestState":"nope"'],
    ['빈 답', ',"inputResponses":{}'],
    ['프로토타입으로 실은 승인', ',"inputResponses":{"__proto__":{"approval":{"action":"accept","content":{"grant":"once"}}}}'],
  ])('%s — 돌지도 묻지도 않고, 무엇에 실려 왔는지를 적는다', async (_n, extra) => {
    const w = dial()
    const r = await w.call(...TOOL.exec, { extra })
    expect([codeOf(r), r.result?.isError, r.result?.inputRequests]).toEqual(['APPROVAL_UNAVAILABLE', true, undefined])
    expect(textOf(r)).toMatch(/맞는 질문이 없다.*새로 묻는다/)
    expect(w.audit()).toMatchObject([
      { type: 'security', principalId: 'local', code: 'APPROVAL_UNAVAILABLE', detail: { op: 'approval.answer', tool: 'ssh_exec', host: 'web1', approval: 'unasked' } },
    ])
    expect([w.remote, w.parking.size, w.warns.length]).toEqual([[], { live: 0, waiting: 0 }, 1])
  })

  it('묻지 않아도 되는 명령도 같다 — 툴마다 예외를 두지 않는다', async () => {
    const w = dial()
    expect(codeOf(await w.call('ssh_exec', { host: 'web1', argv: ['df'] }, { extra: answered() }))).toBe('APPROVAL_UNAVAILABLE')
    expect(codeOf(await w.call('ssh_list_hosts', {}, { extra: answered() }))).toBe('APPROVAL_UNAVAILABLE')
    expect(w.remote).toEqual([])
  })

  it('감사 · 운영자 · 모델 어디에도 실어 온 표와 스크립트가 없다', async () => {
    const w = dial()
    const r = await w.call('ssh_exec_shell', { host: 'web1', script: 'export T=hunter2' }, { extra: answered('once', 'secret-ticket') })
    const said = JSON.stringify([r, w.audit(), w.warns])
    expect(said).not.toContain('secret-ticket')
    expect(said).not.toContain('hunter2')
  })
})

describe('묻지 못하면 세워 두지 않는다', () => {
  /** 이 판정은 SDK 의 것과 같아야 한다. 우리만 된다고 하면 호출이 세워진 채 답은 `-32021` 로 나가고 자리가 시한까지 찬다. */
  it.each([
    ['능력이 없다', {}],
    ['URL 만 연다', { elicitation: { url: {} } }],
  ])('%s — 감사에 남고, 자리가 비고, SDK 가 -32021 로 답한다', async (_n, caps) => {
    const w = dial()
    for (const [name, args] of Object.values(TOOL)) {
      expect((await w.call(name, args, { caps })).error?.code, name).toBe(-32021)
      expect(w.parking.size, name).toEqual({ live: 0, waiting: 0 })
    }
    expect(w.audit().map((r) => (r.type === 'security' ? r.code : r.type))).toEqual(Array(3).fill('APPROVAL_UNAVAILABLE'))
    expect(w.warns).toHaveLength(3)
    // 전송의 자리는 둘이다. 하나라도 쥐고 있으면 여기서 찬다.
    for (let i = 0; i < MAX_CONCURRENT_TRANSFERS; i += 1) await w.ask(...TOOL.upload)
  })

  it.each([
    ['빈 elicitation 은 양식을 그린다는 뜻이다', { elicitation: {} }],
    ['둘 다', { elicitation: { form: {}, url: {} } }],
  ])('%s — 묻는다 (오탐 가드)', async (_n, caps) => {
    const w = dial()
    await w.ask(...TOOL.exec, { caps })
    expect(w.parking.size).toEqual({ live: 1, waiting: 1 })
  })
})

describe('시한', () => {
  /** 화면을 거둘 수 없으므로 버려진 화면의 자리는 이것만이 비운다. */
  it.each([
    ['명령', 'exec', MAX_COMMANDS_IN_FLIGHT],
    ['전송', 'upload', MAX_CONCURRENT_TRANSFERS],
    ['터널', 'tunnel', MAX_TUNNELS],
  ] as const)('%s — 답이 없으면 만료로 적고 자리를 비운다', async (_n, kind, max) => {
    const w = dial()
    const [name, args] = TOOL[kind]
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    for (let i = 0; i < max; i += 1) await w.ask(name, args)
    expect(codeOf(await w.call(name, args)), '전제: 자리가 찼다').toBe('TOO_MANY_IN_FLIGHT')
    vi.advanceTimersByTime(APPROVAL_TIMEOUT_MS - 1)
    expect(w.parking.size, '시한 전에 끝냈다').toEqual({ live: max, waiting: max })
    vi.advanceTimersByTime(1)
    const told = (await w.recorded(max + 1)).slice(1)
    expect(told).toHaveLength(max)
    for (const r of told) expect(r).toMatchObject({ type: 'security', code: 'APPROVAL_UNAVAILABLE', detail: { approval: 'timeout' } })
    await w.settledDown()
    expect([w.parking.size, w.remote]).toEqual([{ live: 0, waiting: 0 }, []])
    await w.ask(name, args)
  })
})

describe('취소와 끝', () => {
  it('떠난 질문은 시한 타이머를 남기지 않는다', async () => {
    const w = dial()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    await w.ask(...TOOL.exec)
    expect(vi.getTimerCount(), '전제: 시한이 걸렸다').toBe(1)
    w.parking.hangUp()
    await w.settledDown()
    expect(vi.getTimerCount()).toBe(0)
  })

  /** 잡아 두면 끊지 못한 채 끝나는 길에서 프로세스가 5분을 더 산다. */
  it('기다리는 시한이 프로세스를 붙잡지 않는다', async () => {
    const holding = (): number => process.getActiveResourcesInfo().filter((r) => r === 'Timeout').length
    const w = dial()
    await w.call('ssh_list_hosts', {})
    const before = holding()
    await w.ask(...TOOL.exec)
    expect(holding()).toBe(before)
  })

  it('첫 요청과 그 취소가 한 덩이로 오면 물은 채 남지 않는다', async () => {
    const w = dial()
    const m = w.line(...TOOL.exec)
    w.send(`${m.text}{"jsonrpc":"2.0","method":"notifications/cancelled","params":{"requestId":${String(m.id)}}}\n`)
    expect(await w.recorded(1)).toMatchObject([{ type: 'security', code: 'ABORTED' }])
    await w.settledDown()
    expect([w.parking.size, w.remote]).toEqual([{ live: 0, waiting: 0 }, []])
  })

  it('도는 중의 취소가 그 명령에 닿는다', async () => {
    const w = dial({ exec: (signal) => new Promise((r) => signal.addEventListener('abort', () => r({ ...raw(), exitCode: null, aborted: true }))) })
    const m = w.line('ssh_exec', { host: 'web1', argv: ['df'] })
    w.send(m.text)
    await w.recorded(1)
    w.send(`{"jsonrpc":"2.0","method":"notifications/cancelled","params":{"requestId":${String(m.id)}}}\n`)
    expect(await w.recorded(2)).toMatchObject([{ type: 'begin' }, { type: 'end' }])
    await w.settledDown()
  })

  it('끊으면 도는 것과 기다리는 것이 모두 중단된다', async () => {
    const w = dial({ exec: (signal) => new Promise((r) => signal.addEventListener('abort', () => r({ ...raw(), exitCode: null, aborted: true }))) })
    w.send(w.line('ssh_exec', { host: 'web1', argv: ['df'] }).text)
    await w.recorded(1)
    for (const [name, args] of Object.values(TOOL)) await w.ask(name, args)
    expect(w.parking.size).toEqual({ live: 4, waiting: 3 })
    w.parking.hangUp()
    const told = await w.recorded(5)
    expect(told.map((r) => (r.type === 'security' ? r.code : r.type)).sort()).toEqual(['ABORTED', 'ABORTED', 'ABORTED', 'begin', 'end'])
    await w.settledDown()
    expect(w.parking.size.waiting).toBe(0)
    expect(w.warns, '떠난 것은 묻지 못한 것이 아니다').toEqual([])
  })

  /** 종료 신호와 전송이 닫히는 사이에 온 것이다. 받아 주면 닫을 사람이 없는 일이 시작된다. */
  it('끊은 뒤에 도착한 호출은 태어날 때 중단돼 있다', async () => {
    const w = dial()
    w.parking.hangUp()
    for (const [name, args] of [...Object.values(TOOL), ['ssh_exec', { host: 'web1', argv: ['df'] }] as const]) {
      expect(codeOf(await w.call(name, args)), name).toBe('ABORTED')
    }
    expect([w.parking.size, w.remote]).toEqual([{ live: 0, waiting: 0 }, []])
  })
})
