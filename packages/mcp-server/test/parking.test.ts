import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, truncateSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { setFlagsFromString } from 'node:v8'
import { runInNewContext } from 'node:vm'
import {
  APPROVAL_TIMEOUT_MS,
  MAX_COMMANDS_IN_FLIGHT,
  MAX_CONCURRENT_TRANSFERS,
  MAX_TUNNELS,
  createFileInventory,
  createGrantStore,
  createMemoryAuditSink,
  createMemoryTrustStore,
  createPolicyEngine,
  createSlots,
  createSsh2TransferAdapter,
  createTaintSession,
  localPrincipal,
  parseConfig,
  realLocalFs,
  runPipeline,
  runTransfer,
  type RawResult,
  type TransferAdapter,
} from '@sentinel-ssh/core'
import { McpServer, fromJsonSchema } from '@modelcontextprotocol/server'
import { Client } from 'ssh2'
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { advertised, dir, file, keyPair, startLoopbackSshd, type LoopbackSshd } from '../../core/test/helpers/loopback-sshd.js'
import { SETTLED_MAX, createParking } from '../src/parking.js'
import { registerAll, type ToolRegistrar } from '../src/server.js'
import { ESC, NO, SESSION, YES, back, codeOf, modernClient, textOf, type Reply } from './helpers/modern-client.js'

/**
 * **새 판의 승인 — 첫 요청을 세우고 다시 온 요청으로 잇는다 (B-164).**
 *
 * 진짜 SDK 를 stdio 바이트로 몰고 진짜 `registerAll` 과 `runPipeline` 을 쓴다. 손으로 만든 문맥으로는 SDK 가 답을 어떻게 고치고 신호를 언제
 * 놓는지가 안 보이고, 이 설계의 구멍은 거기에 있었다. 원격만 페이크다.
 */

/** 진짜를 그대로 부르고 부른 것만 센다. */
vi.mock('@modelcontextprotocol/server', async (load) => {
  const real = await load<typeof import('@modelcontextprotocol/server')>()
  return { ...real, fromJsonSchema: vi.fn(real.fromJsonSchema) }
})

const base = realpathSync.native(mkdtempSync(path.join(tmpdir(), 'sentinel-parking-')))
afterAll(() => rmSync(base, { recursive: true, force: true }))
const open: McpServer[] = []
const sshds: LoopbackSshd[] = []
afterEach(async () => {
  vi.useRealTimers()
  for (const s of open.splice(0)) await s.close()
  for (const s of sshds.splice(0)) {
    s.conn?.end()
    s.close()
  }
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
  /** `web1` 의 설정에 덮는다. */
  readonly web1?: object
  readonly transfer?: TransferAdapter
}

/** 설정에 적힌 id 와, 같은 이름의 다른 유니코드 정규형. */
const [COMPOSED, DECOMPOSED] = [String.fromCharCode(0xe9), `e${String.fromCharCode(0x301)}`]

/** 새 판으로 말을 거는 클라이언트 하나와, 부팅이 조립하는 것과 같은 모양의 서버 하나. */
const dial = (over: Over = {}) => {
  const root = mkdtempSync(path.join(base, 'w-'))
  mkdirSync(path.join(root, 'cfg'))
  writeFileSync(path.join(root, 'a.txt'), 'hello')
  const config = parseConfig({
    tenantId: 'local',
    hosts: ['web1', 'web2', COMPOSED].map((id) => ({
      id, hostname: 'h.example', user: 'u', auth: { kind: 'agent' }, ...(id === 'web1' ? over.web1 : {}),
    })),
    policy: { autoAllow: [{ argv0: 'df', args: [] }] },
    tunnels: { allowOpen: ['web1', COMPOSED].map((hostId) => ({ hostId, remoteHost: 'db', remotePort: 5432 })) },
    transfer: { localRoot: root, remoteRoots: ['/srv/app'] },
  })
  const principal = localPrincipal('local')
  const audit = createMemoryAuditSink(() => new Date(0))
  const inventory = createFileInventory(config)
  /** 창과 시한이 함께 보는 시계. 타이머는 따라오지 않는다 — 늦은 타이머가 그 모양이다. */
  const clock = { t: 0 }
  const now = (): number => clock.t
  const [taint, grants] = [createTaintSession(), createGrantStore(now)]
  /** 원격이 받은 것. */
  const remote: string[] = []
  const warns: string[] = []
  const warn = (m: string): void => void warns.push(m)
  const deaf = (what: string) => () => {
    remote.push(what)
    return Promise.reject(new Error('시험의 원격은 답하지 않는다'))
  }
  const parking = createParking({ audit, grants, principal, warn, now, ...(over.wall === undefined ? {} : { wall: over.wall }) })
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
      now,
    },
    tunnels: {
      registry: { add: () => undefined, list: () => [], closeNow: () => undefined } as never,
      connector: { connect: deaf('tunnel') },
      makeServer: () => {
        throw new Error('여기 오면 안 된다')
      },
      slots: createSlots(MAX_TUNNELS, '터널의 자리가 찼다'),
      now,
      warn,
      ttlMs: 300_000,
      connectTimeoutMs: 1_000,
    },
    transfer: {
      config, inventory, audit, taint, grants, warn,
      transferAdapter: over.transfer ?? { upload: deaf('upload'), download: deaf('download') },
      slots: createSlots(MAX_CONCURRENT_TRANSFERS, '전송의 자리가 찼다'),
      local: realLocalFs,
      configPath: path.join(root, 'cfg', 'config.json'),
      stateDir: path.join(root, 'cfg', 'state'),
    },
  })
  over.more?.(wrapped)

  const client = modernClient(server, () => audit.read('local'))
  return {
    ...client,
    /** 파이프라인이 적은 것이 `count` 줄이 될 때까지. */
    recorded: async (count: number) => {
      await client.until(`감사 ${String(count)}줄`, () => (audit.read('local').length >= count ? true : undefined))
      return audit.read('local')
    },
    clock,
    /** 쥐고 있는 자리. */
    busy: () => ({ live: parking.size.live, waiting: parking.size.waiting }),
    settledDown: () => client.until('도는 것이 다 끝나기', () => (parking.size.live === 0 ? true : undefined)),
    audit: () => audit.read('local'),
    parking,
    root,
    remote,
    warns,
  }
}

/** 쓰레기를 치운다. 실행 인자 없이도 부를 수 있게 켠다. */
setFlagsFromString('--expose-gc')
const gc = runInNewContext('gc') as () => void
const freed = async (what: string, gone: () => boolean): Promise<void> => {
  for (let i = 0; i < 100 && !gone(); i += 1) {
    await new Promise((r) => setImmediate(r))
    gc()
  }
  expect(gone(), what).toBe(true)
}

/** 표 없이 미리 실은 승인. */
const UNASKED = `,"inputResponses":{"approval":${YES}}`

describe('첫 요청 — 물을 것이 있으면 세워 두고 질문을 돌려준다', () => {
  it('원격에 닿지 않고 화면과 표를 준다 — 화면은 승인자가 만든 그것이다', async () => {
    const w = dial()
    const q = await w.ask(...TOOL.exec)
    expect(q.message).toContain('호스트 "web1" 에서 실행: "id"')
    expect(q.schema).toMatchObject({ properties: { grant: { enum: ['once', 'session'] } }, required: ['grant'] })
    expect([w.remote, w.audit(), w.busy()]).toEqual([[], [], { live: 1, waiting: 1 }])
  })

  it('물을 것이 없으면 그대로 결과가 나가고 남는 것이 없다 (오탐 가드)', async () => {
    const w = dial()
    const r = await w.call('ssh_exec', { host: 'web1', argv: ['df'] })
    expect([r.result?.isError, w.remote, w.audit().map((e) => e.type)]).toEqual([false, ["'df'"], ['begin', 'end']])
    expect(w.busy()).toEqual({ live: 0, waiting: 0 })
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
      expect(message.split('\n').at(-1), name).toMatch(/^이 화면은 14:32:10 까지 유효하다\(물은 때부터 5분\) — 그 뒤에 누른 승인은 받지 않는다\. 거부는 늦어도 받는다\.$/)
    }
  })

  /** SDK 의 검사기는 만든 것을 놓지 않는다. 물을 때마다 만들면 답이 없어도 서버가 끝날 때까지 는다. */
  it('같은 양식의 검사기는 한 번만 만들고, 양식이 다르면 따로 본다', async () => {
    const made = vi.mocked(fromJsonSchema)
    const w = dial()
    const before = made.mock.calls.length
    for (let i = 0; i < 3; i += 1) await w.ask(...run('id', String(i)))
    expect(made.mock.calls.length - before).toBe(1)
    const shell = ['ssh_exec_shell', { host: 'web1', script: 'id' }] as const
    const { ticket } = await w.ask(...shell)
    await w.call(...shell, { extra: back(ticket, SESSION) })
    expect([securityOf(w), w.remote], '세션이 있는 양식으로 셸의 답을 봤다').toMatchObject([[{ approval: 'form' }], []])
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
    expect(w.busy()).toEqual({ live: 1, waiting: 1 })
  })
})

/** 답을 읽는 핸들러라면 묻지 않은 명령이 여기서 돈다. */
describe('물은 적 없는 답 — 첫 요청으로 다루지 않는다', () => {
  it.each([
    ['승인', UNASKED],
    ['지어낸 표', back('nope', SESSION)],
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
    expect([w.remote, w.busy(), w.warns.length]).toEqual([[], { live: 0, waiting: 0 }, 1])
  })

  it('묻지 않아도 되는 명령도 같다 — 툴마다 예외를 두지 않는다', async () => {
    const w = dial()
    expect(codeOf(await w.call('ssh_exec', { host: 'web1', argv: ['df'] }, { extra: UNASKED }))).toBe('APPROVAL_UNAVAILABLE')
    expect(codeOf(await w.call('ssh_list_hosts', {}, { extra: UNASKED }))).toBe('APPROVAL_UNAVAILABLE')
    expect(w.remote).toEqual([])
  })

  it('감사 · 운영자 · 모델 어디에도 실어 온 표와 스크립트가 없다', async () => {
    const w = dial()
    const r = await w.call('ssh_exec_shell', { host: 'web1', script: 'export T=hunter2' }, { extra: back('secret-ticket', YES) })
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
      expect(w.busy(), name).toEqual({ live: 0, waiting: 0 })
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
    expect(w.busy()).toEqual({ live: 1, waiting: 1 })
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
    expect(w.busy(), '시한 전에 끝냈다').toEqual({ live: max, waiting: max })
    vi.advanceTimersByTime(1)
    const told = (await w.recorded(max + 1)).slice(1)
    expect(told).toHaveLength(max)
    for (const r of told) expect(r).toMatchObject({ type: 'security', code: 'APPROVAL_UNAVAILABLE', detail: { approval: 'timeout' } })
    await w.settledDown()
    expect([w.busy(), w.remote]).toEqual([{ live: 0, waiting: 0 }, []])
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
    const set = vi.spyOn(globalThis, 'setTimeout')
    const w = dial()
    await w.ask(...TOOL.exec)
    const mine = set.mock.calls.flatMap(([, ms], i) => (ms === APPROVAL_TIMEOUT_MS ? [set.mock.results[i]?.value as NodeJS.Timeout] : []))
    set.mockRestore()
    expect(mine.map((t) => t.hasRef())).toEqual([false])
  })

  it('첫 요청과 그 취소가 한 덩이로 오면 물은 채 남지 않는다', async () => {
    const w = dial()
    const m = w.line(...TOOL.exec)
    w.send(`${m.text}{"jsonrpc":"2.0","method":"notifications/cancelled","params":{"requestId":${String(m.id)}}}\n`)
    expect(await w.recorded(1)).toMatchObject([{ type: 'security', code: 'ABORTED' }])
    await w.settledDown()
    expect([w.busy(), w.remote]).toEqual([{ live: 0, waiting: 0 }, []])
  })

  /** 질문이 나가는 것과 취소가 엇갈리면 클라이언트는 화면을 받았는데 서버는 끝난 뒤다. */
  it('기다리다 중단된 표의 거부도 물었던 호스트의 거부로 듣는다', async () => {
    const w = dial()
    const { ticket } = await w.ask(...run('reboot'))
    // 진짜 엇갈림은 한 덩이에 낀 메시지의 수로 나는데 그 수는 SDK 안의 차례가 정한다. 거기에 기대지 않고 호출만 중단한다.
    w.parking.hangUp()
    await w.settledDown()
    const r = await w.call('ssh_exec', { host: 'web2', argv: ['reboot'] }, { extra: back(ticket, NO) })
    expect(securityOf(w).at(-1)).toEqual({ code: 'APPROVAL_DENIED', op: 'approval.answer', tool: 'ssh_exec', host: 'web2', askedHost: 'web1' })
    expect(textOf(r)).not.toMatch(/어느 질문의 답인지 모른다|돌았거나/)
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
    expect(w.busy()).toEqual({ live: 4, waiting: 3 })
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
    expect([w.busy(), w.remote]).toEqual([{ live: 0, waiting: 0 }, []])
  })
})

const cancelOf = (id: number): string => `{"jsonrpc":"2.0","method":"notifications/cancelled","params":{"requestId":${String(id)}}}\n`
type Tool = readonly [name: string, args: unknown]
const run = (...argv: string[]): Tool => ['ssh_exec', { host: 'web1', argv }]
type World = ReturnType<typeof dial>
const openWindow = async (w: World, host = 'web1'): Promise<void> => {
  const args = { host, argv: ['uptime'] }
  const { ticket } = await w.ask('ssh_exec', args)
  expect((await w.call('ssh_exec', args, { extra: back(ticket, SESSION) })).result?.isError, '전제: 창이 열렸다').toBe(false)
}
/** 묻지 않고 돌았나 — 창이 열려 있다는 뜻이다. */
const rides = async (w: World, argv: readonly string[], host = 'web1'): Promise<boolean> =>
  (await w.call('ssh_exec', { host, argv })).result?.requestState === undefined
const securityOf = (w: World): unknown[] =>
  w.audit().flatMap((r) => (r.type === 'security' ? [{ code: r.code, ...(r.detail ?? {}) }] : []))
/** 원격까지 간다. 우리 쪽 파일이 언제 읽혔는지는 받은 바이트만이 말한다. */
const sshd = async () => {
  const key = keyPair()
  const identityFile = path.join(mkdtempSync(path.join(base, 'k-')), 'id')
  writeFileSync(identityFile, keyPair().private, { mode: 0o600 })
  const box = await startLoopbackSshd(key.private, { '/srv': dir(), '/srv/app': dir(), '/srv/app/a.txt': file('old') })
  sshds.push(box)
  const store = createMemoryTrustStore()
  store.put('local', {
    hostId: 'web1', hostname: '127.0.0.1', port: box.port, keyType: 'ssh-ed25519', keyBlobBase64: key.blob.toString('base64'),
    addedAt: '2026-12-27T00:00:00.000Z', addedBy: 'test',
  })
  return {
    received: () => box.nodes.get('/srv/app/a.txt')?.data.toString('utf8'),
    web1: { hostname: '127.0.0.1', port: box.port, auth: { kind: 'key', identityFile } },
    transfer: createSsh2TransferAdapter({ store, tenantId: 'local', makeClient: () => advertised(new Client()) as never }),
  }
}

describe('다시 온 요청 — 세워 둔 것에 답을 건넨다', () => {
  it('승인하면 물었던 그 명령이 한 번 돌고, 결과는 다시 온 요청이 받는다', async () => {
    const w = dial()
    const { ticket } = await w.ask(...TOOL.exec)
    const r = await w.call(...TOOL.exec, { extra: back(ticket, YES) })
    expect([r.result?.isError, w.remote, w.audit().map((e) => e.type)]).toEqual([false, ["'id'"], ['begin', 'end']])
    expect(textOf(r)).toContain('hello')
    expect([w.busy(), w.warns]).toEqual([{ live: 0, waiting: 0 }, []])
    expect(await rides(w, ['uptime']), '한 번의 승인이 창을 열었다').toBe(false)
  })

  it('세션을 고르면 창이 열리고, 터널과 전송도 승인하면 원격으로 간다', async () => {
    const w = dial()
    await openWindow(w)
    expect(await rides(w, ['id'])).toBe(true)
    for (const [tool, answer] of [[TOOL.tunnel, YES], [TOOL.upload, '{"action":"accept","content":{}}']] as const) {
      const { ticket } = await w.ask(...(tool as Tool))
      await w.call(...(tool as Tool), { extra: back(ticket, answer) })
    }
    expect(w.remote).toEqual(["'uptime'", "'id'", 'tunnel', 'upload'])
  })

  /** 2025 판과 같다. 보인 그 요청 하나보다 넓게 열리지 않는다. */
  it('content 가 아예 없는 accept 는 이번 한 번이다', async () => {
    const w = dial()
    const { ticket } = await w.ask(...TOOL.exec)
    expect((await w.call(...TOOL.exec, { extra: back(ticket, '{"action":"accept"}') })).result?.isError).toBe(false)
    expect([w.remote, await rides(w, ['uptime'])]).toEqual([["'id'"], false])
  })

  it('같은 답을 다시 보내면 돌지 않고, 앞의 것이 돌았을 수 있다고 말한다', async () => {
    const w = dial()
    const { ticket } = await w.ask(...TOOL.exec)
    await w.call(...TOOL.exec, { extra: back(ticket, YES) })
    const again = await w.call(...TOOL.exec, { extra: back(ticket, YES) })
    expect(codeOf(again)).toBe('APPROVAL_UNAVAILABLE')
    expect(textOf(again)).toMatch(/이미 받았다.*돌았거나 돌고 있을 수 있다/)
    expect(w.remote).toEqual(["'id'"])
    expect(securityOf(w)).toEqual([{ code: 'APPROVAL_UNAVAILABLE', op: 'approval.answer', tool: 'ssh_exec', host: 'web1', approval: 'used' }])
  })

  it('같은 답 둘이 한 덩이로 와도 하나만 돈다', async () => {
    const w = dial()
    const { ticket } = await w.ask(...TOOL.exec)
    const two = [w.line(...TOOL.exec, { extra: back(ticket, YES) }), w.line(...TOOL.exec, { extra: back(ticket, YES) })]
    w.send(two.map((m) => m.text).join(''))
    expect(await Promise.all(two.map(async (m) => codeOf(await w.reply(m.id))))).toEqual([undefined, 'APPROVAL_UNAVAILABLE'])
    expect(w.remote).toEqual(["'id'"])
  })

  /** 무엇이 도는지는 대조가 아니라 세워 둔 것이 정한다. 대조는 틀린 답을 알아보려고 있다. */
  it.each<readonly [string, Tool, Tool, string]>([
    ['인자가 다르다', TOOL.exec, ['ssh_exec', { host: 'web2', argv: ['rm', '-rf', '/'] }], 'web2'],
    ['툴만 다르다', TOOL.upload, ['ssh_download', TOOL.upload[1]], 'web1'],
  ])('%s — 어느 쪽도 돌지 않고, 실어 온 툴과 호스트가 감사에 남고, 표는 쓴 것이다', async (_n, asked, sent, host) => {
    const w = dial()
    const { ticket } = await w.ask(...asked)
    const r = await w.call(...sent, { extra: back(ticket, SESSION) })
    expect(codeOf(r)).toBe('APPROVAL_UNAVAILABLE')
    expect(textOf(r)).toMatch(/다른 요청에 실려 왔다.*아무것도 실행하지 않았/)
    expect(securityOf(w)).toMatchObject([
      { code: 'APPROVAL_UNAVAILABLE', op: 'approval.answer', tool: sent[0], host, approval: 'changed' },
      { code: 'APPROVAL_UNAVAILABLE', approval: 'changed' },
    ])
    expect(w.warns, '운영자에게는 한 번만 말한다').toHaveLength(1)
    await w.call(...asked, { extra: back(ticket, YES) })
    expect(securityOf(w).at(-1)).toMatchObject({ approval: 'used' })
    expect([w.remote, w.busy()]).toEqual([[], { live: 0, waiting: 0 }])
  })

  it.each([
    ['답이 없다', (t: string) => back(t)],
    ['빈 답', (t: string) => `,"inputResponses":{},"requestState":"${t}"`],
    ['모르는 범위', (t: string) => back(t, YES.replace('once', 'forever'))],
    ['범위가 빠졌다', (t: string) => back(t, '{"action":"accept","content":{}}')],
    ['content 가 글자다', (t: string) => back(t, '{"action":"accept","content":"once"}')],
    ['모르는 action', (t: string) => back(t, '{"action":"yes","content":{"grant":"once"}}')],
    // 표가 살아 있어야 갈린다. 없는 표면 프로토타입을 읽든 말든 같은 답이다.
    ['프로토타입으로 실은 승인', (t: string) => `,"inputResponses":{"__proto__":{"approval":${YES}}},"requestState":"${t}"`],
  ])('%s — 승인이 아니다', async (_n, extra) => {
    const w = dial()
    const { ticket } = await w.ask(...TOOL.exec)
    expect(codeOf(await w.call(...TOOL.exec, { extra: extra(ticket) }))).toBe('APPROVAL_UNAVAILABLE')
    expect(securityOf(w)).toMatchObject([{ code: 'APPROVAL_UNAVAILABLE', approval: 'form' }])
    expect(codeOf(await w.call(...TOOL.exec, { extra: back(ticket, YES) })), '틀린 답도 표를 쓴다').toBe('APPROVAL_UNAVAILABLE')
    expect([w.remote, w.busy()]).toEqual([[], { live: 0, waiting: 0 }])
  })

  /** 전송의 화면에는 고를 것이 없다. 없는 것을 보내라고 하면 까닭이 거짓이다. */
  it('전송에 답이 없으면 — 모델에게도 운영자에게도 범위를 고르라고 하지 않는다', async () => {
    const w = dial()
    const { ticket, schema } = await w.ask(...TOOL.upload)
    expect(schema).toEqual({ type: 'object', properties: {} })
    const told = [textOf(await w.call(...TOOL.upload, { extra: back(ticket) })), ...w.warns]
    expect(told).toHaveLength(2)
    for (const t of told) expect(t).toMatch(/답이 없거나.*화면의 양식대로(?!.*grant)/)
    expect(securityOf(w)).toMatchObject([{ approval: 'form' }])
  })

  it('답도 없고 인자도 다르면 changed 다 — 실어 온 툴과 호스트가 남는다', async () => {
    const w = dial()
    const { ticket } = await w.ask(...TOOL.exec)
    await w.call('ssh_exec_shell', { host: 'web2', script: 'id' }, { extra: back(ticket) })
    expect(securityOf(w)).toMatchObject([
      { op: 'approval.answer', tool: 'ssh_exec_shell', host: 'web2', approval: 'changed' }, { approval: 'changed' },
    ])
  })

  it('화면이 세션을 제안하지 않았으면 세션이라는 답도 승인이 아니다', async () => {
    const w = dial()
    const shell = ['ssh_exec_shell', { host: 'web1', script: 'id' }] as const
    const { ticket } = await w.ask(...shell)
    await w.call(...shell, { extra: back(ticket, SESSION) })
    expect([securityOf(w), w.remote]).toMatchObject([[{ approval: 'form' }], []])
  })

  it('업로드는 기다리는 사이 바뀐 파일이 아니라 화면이 말한 그 바이트를 보낸다', async () => {
    const { received, ...far } = await sshd()
    const w = dial(far)
    const { ticket, message } = await w.ask(...TOOL.upload)
    expect(message).toContain(createHash('sha256').update('hello').digest('hex'))
    writeFileSync(path.join(w.root, 'a.txt'), 'swapped')
    const r = await w.call(...TOOL.upload, { extra: back(ticket, '{"action":"accept","content":{}}') })
    expect([r.result?.isError, received()], textOf(r)).toEqual([false, 'hello'])
  })
})

describe('거부', () => {
  it.each([['거부', NO], ['내용이 null 인 거부', '{"action":"decline","content":null}'], ['고르지 않고 닫음', ESC]])(
    '제때 온 %s — 파이프라인이 적고, 그 호스트의 창을 닫는다', async (_n, answer) => {
      const w = dial()
      const { ticket } = await w.ask(...run('reboot'))
      await openWindow(w)
      const r = await w.call(...run('reboot'), { extra: back(ticket, answer) })
      expect([codeOf(r), securityOf(w)]).toEqual(['APPROVAL_DENIED', [{ code: 'APPROVAL_DENIED', windowsClosed: 1 }]])
      expect([await rides(w, ['id']), w.warns]).toEqual([false, []])
    })

  it.each([['거부', NO], ['닫음', ESC]])('인자가 바뀐 채 와도 거부다 — %s', async (_n, answer) => {
    const w = dial()
    const { ticket } = await w.ask(...TOOL.exec)
    expect(codeOf(await w.call(...run('ls'), { extra: back(ticket, answer) }))).toBe('APPROVAL_DENIED')
  })

  /** 신호를 먼저 이으면 창이 열린 채 남는다. */
  it('거부와 그 취소가 한 덩이로 와도 거부가 남는다', async () => {
    const w = dial()
    const { ticket } = await w.ask(...run('reboot'))
    await openWindow(w)
    const m = w.line(...run('reboot'), { extra: back(ticket, NO) })
    w.send(`${m.text}${cancelOf(m.id)}`)
    await w.settledDown()
    expect(securityOf(w)).toEqual([{ code: 'APPROVAL_DENIED', windowsClosed: 1 }])
    expect(await rides(w, ['id'])).toBe(false)
  })
})

describe('다시 온 요청의 취소', () => {
  it('승인과 그 취소가 한 덩이로 오면 실행하지 않는다', async () => {
    const w = dial()
    const { ticket } = await w.ask(...TOOL.exec)
    const m = w.line(...TOOL.exec, { extra: back(ticket, YES) })
    w.send(`${m.text}${cancelOf(m.id)}`)
    await w.settledDown()
    expect([w.remote, securityOf(w)]).toEqual([[], [{ code: 'ABORTED' }]])
  })

  it('도는 중의 취소와 끊기가 그 명령에 닿는다', async () => {
    const until = (signal: AbortSignal): Promise<RawResult> =>
      new Promise((r) => signal.addEventListener('abort', () => r({ ...raw(), exitCode: null, aborted: true })))
    for (const stop of ['취소', '끊기']) {
      const w = dial({ exec: until })
      const { ticket } = await w.ask(...TOOL.exec)
      const m = w.line(...TOOL.exec, { extra: back(ticket, YES) })
      w.send(m.text)
      await w.recorded(1)
      expect(w.busy(), '전제: 돌고 있다').toEqual({ live: 1, waiting: 0 })
      if (stop === '취소') w.send(cancelOf(m.id))
      else w.parking.hangUp()
      expect(await w.recorded(2), stop).toMatchObject([{ type: 'begin' }, { type: 'end', error: 'ABORTED' }])
      await w.settledDown()
    }
  })
})

/** 화면을 거둘 수 없으므로 시한 뒤에도 사람은 누른다. 시한은 타이머가 끝냈거나, 타이머가 늦어 시계만 지났다. */
const LATE = {
  '타이머가 끝냈다': (w: World) => {
    vi.advanceTimersByTime(APPROVAL_TIMEOUT_MS)
    return w.settledDown()
  },
  '타이머가 늦었다': (w: World) => {
    w.clock.t = APPROVAL_TIMEOUT_MS + 1
    return Promise.resolve()
  },
} as const
const lateness = Object.keys(LATE) as (keyof typeof LATE)[]

describe('시한이 지난 화면', () => {
  /** 창은 물은 뒤에 열어, 물은 것의 시한이 지나도 살아 있게 한다. */
  const expired = async (how: keyof typeof LATE, tool: Tool = run('reboot')) => {
    const w = dial()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const { ticket } = await w.ask(...tool)
    w.clock.t += 60_000
    await openWindow(w)
    await LATE[how](w)
    return { w, ticket }
  }

  it.each(lateness.flatMap((how) => [[how, '승인', SESSION], [how, '닫음', ESC]] as const))(
    '%s · %s — timeout 이고 창은 그대로다', async (how, _n, answer) => {
      const { w, ticket } = await expired(how)
      expect(codeOf(await w.call(...run('reboot'), { extra: back(ticket, answer) }))).toBe('APPROVAL_UNAVAILABLE')
      const said = securityOf(w)
      expect(said).toHaveLength(2)
      for (const s of said) expect(s).toMatchObject({ code: 'APPROVAL_UNAVAILABLE', approval: 'timeout' })
      expect(await rides(w, ['id']), '거부하지 않았는데 창이 닫혔다').toBe(true)
      expect(w.remote).toEqual(["'uptime'", "'id'"])
      expect(w.busy()).toEqual({ live: 0, waiting: 0 })
    })

  it.each(lateness)('%s · 늦은 승인이나 닫음 뒤에 온 거부도 듣는다', async (how) => {
    for (const first of [YES, ESC]) {
      const { w, ticket } = await expired(how)
      await w.call(...run('reboot'), { extra: back(ticket, first) })
      const r = await w.call(...run('reboot'), { extra: back(ticket, NO) })
      expect([codeOf(r), await rides(w, ['id'])]).toEqual(['APPROVAL_DENIED', false])
      expect(textOf(r), '승인한 적 없는 화면이다').not.toContain('돌았거나')
      vi.useRealTimers()
    }
  })

  it('늦은 승인은 인자가 달라도 timeout 이다 — 늦은 것을 먼저 본다', async () => {
    const { w, ticket } = await expired('타이머가 늦었다')
    await w.call(...run('ls'), { extra: back(ticket, YES) })
    expect(securityOf(w)).toMatchObject([{ approval: 'timeout' }, { approval: 'timeout' }])
  })

  /** `host` 는 실어 온 요청이 말한 것이다. 그것만 적으면 `web1` 의 창을 닫고 `web2` 의 것을 닫았다고 읽힌다. */
  it.each(lateness)('%s · 다른 호스트를 부르는 요청에 실려 온 거부는 물었던 호스트를 말하고 적는다', async (how) => {
    const { w, ticket } = await expired(how)
    await openWindow(w, 'web2')
    const r = await w.call('ssh_exec', { host: 'web2', argv: ['reboot'] }, { extra: back(ticket, NO) })
    expect(textOf(r)).toMatch(/물었던 호스트 .+web1.+ 에 열려 있던 세션 창도 닫았다/)
    expect(textOf(r)).not.toContain('이 호스트')
    expect(securityOf(w).find((s) => (s as { code: string }).code === 'APPROVAL_DENIED')).toEqual({
      code: 'APPROVAL_DENIED', op: 'approval.answer', tool: 'ssh_exec', host: 'web2', askedHost: 'web1', windowsClosed: 1,
    })
    expect([await rides(w, ['id']), await rides(w, ['id'], 'web2')]).toEqual([false, true])
  })

  it('시한의 끝까지는 받는다 (오탐 가드)', async () => {
    const w = dial()
    const { ticket } = await w.ask(...TOOL.exec)
    w.clock.t += APPROVAL_TIMEOUT_MS
    expect((await w.call(...TOOL.exec, { extra: back(ticket, YES) })).result?.isError).toBe(false)
  })

  it.each(lateness.flatMap((how): [typeof how, string, Tool][] => [[how, '명령', run('reboot')], [how, '터널', TOOL.tunnel], [how, '전송', TOOL.upload]]))(
    '%s · %s 의 거부 — 그 호스트의 창을 닫고 운영자에게는 만료만 알린다', async (how, _n, tool) => {
      const { w, ticket } = await expired(how, tool)
      const r = await w.call(...tool, { extra: back(ticket, NO) })
      expect(codeOf(r)).toBe('APPROVAL_DENIED')
      expect(textOf(r)).toMatch(/거부.*창도 닫았다/)
      expect(textOf(r), '아무것도 돌지 않은 화면이다').not.toContain('돌았거나')
      expect(securityOf(w)).toContainEqual({
        code: 'APPROVAL_DENIED', op: 'approval.answer', tool: tool[0], host: 'web1', askedHost: 'web1', windowsClosed: 1,
      })
      // 물었던 요청 쪽은 만료로 끝난다. 거부가 그 자리에서 두 번 적히지 않는다.
      expect(securityOf(w)).toHaveLength(2)
      expect([await rides(w, ['id']), w.warns]).toEqual([false, [expect.stringContaining('5분 안에 오지 않았다')]])
    })

  it('늦게 거부한 명령은 그 뒤에 연 창을 못 타고, 다른 호스트의 창은 그대로다', async () => {
    const { w, ticket } = await expired('타이머가 끝냈다')
    await openWindow(w, 'web2')
    await w.call(...run('reboot'), { extra: back(ticket, NO) })
    await openWindow(w)
    expect([await rides(w, ['id']), await rides(w, ['id'], 'web2')], '전제: 창 둘').toEqual([true, true])
    expect(await rides(w, ['reboot']), '거부한 명령이 묻지 않고 돌았다').toBe(false)
  })

  it.each<Tool>([
    ['ssh_exec', { host: DECOMPOSED, argv: ['reboot'] }],
    ['ssh_tunnel_open', { ...TOOL.tunnel[1], host: DECOMPOSED }],
    ['ssh_upload', { ...TOOL.upload[1], host: DECOMPOSED }],
  ])('%s — 호스트 id 를 다른 유니코드 정규형으로 불러도 설정의 id 로 닫는다', async (...tool) => {
    const w = dial()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const { ticket } = await w.ask(...tool)
    await openWindow(w, COMPOSED)
    await LATE['타이머가 끝냈다'](w)
    await w.call(...tool, { extra: back(ticket, NO) })
    expect(securityOf(w).at(-1)).toMatchObject({ code: 'APPROVAL_DENIED', host: DECOMPOSED, askedHost: COMPOSED, windowsClosed: 1 })
    expect(await rides(w, ['id'], COMPOSED)).toBe(false)
  })

  /** 밀려난 표의 거부는 어느 명령의 것인지 모른다. 그래서 상한은 자리와 답의 수보다 훨씬 크다. */
  it('뒤에 표가 999개 쌓여도 거부를 듣고, 1,000개면 모르는 표다', { timeout: 60_000 }, async () => {
    const w = dial()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const older = await w.ask(...run('reboot'))
    const newer = await w.ask(...run('halt'))
    await LATE['타이머가 끝냈다'](w)
    // `older` 뒤에는 `newer` 까지 1,000개, `newer` 뒤에는 999개다.
    for (let i = 0; i < 999; i += 1) {
      const { ticket } = await w.ask(...TOOL.exec)
      await w.call(...TOOL.exec, { extra: back(ticket) })
    }
    expect([SETTLED_MAX, w.parking.size.settled]).toEqual([1000, 1000])
    await w.call(...run('halt'), { extra: back(newer.ticket, NO) })
    expect(securityOf(w).at(-1)).toEqual({ code: 'APPROVAL_DENIED', op: 'approval.answer', tool: 'ssh_exec', host: 'web1', askedHost: 'web1' })
    await w.call(...run('reboot'), { extra: back(older.ticket, NO) })
    expect(securityOf(w).at(-1)).toMatchObject({ code: 'APPROVAL_DENIED', approval: 'unasked' })
  })
})

describe('이미 쓴 표의 거부', () => {
  it.each<readonly [string, Tool]>([['명령', run('reboot')], ['터널', TOOL.tunnel]])(
    '%s — 창을 닫고, 앞의 것이 돌았을 수 있다고 말한다. 같은 거부는 한 번만 듣는다', async (_n, tool) => {
      const w = dial()
      const { ticket } = await w.ask(...tool)
      await w.call(...tool, { extra: back(ticket, YES) })
      await openWindow(w)
      const r = await w.call(...tool, { extra: back(ticket, NO) })
      expect(codeOf(r)).toBe('APPROVAL_DENIED')
      expect(textOf(r)).toMatch(/돌았거나 돌고 있을 수 있고.*ssh_tunnel_close/)
      expect(securityOf(w).at(-1)).toEqual({
        code: 'APPROVAL_DENIED', op: 'approval.answer', tool: tool[0], host: 'web1', askedHost: 'web1', approval: 'used', windowsClosed: 1,
      })
      expect(await rides(w, ['id'])).toBe(false)
      await openWindow(w)
      expect(codeOf(await w.call(...tool, { extra: back(ticket, NO) }))).toBe('APPROVAL_UNAVAILABLE')
      expect(securityOf(w).at(-1)).toMatchObject({ approval: 'used' })
      expect(await rides(w, ['id']), '아무도 누르지 않은 거부가 창을 닫았다').toBe(true)
    })

  /** 승인으로 쓴 표만이 아니다. 무엇으로 썼든 화면은 남아 있고, 그 화면의 첫 거부는 사람의 거부다. */
  it.each<readonly [string, (w: World, ticket: string) => unknown]>([
    ['승인', (w, t) => w.call(...run('reboot'), { extra: back(t, YES) })],
    ['인자가 바뀐 답', (w, t) => w.call(...run('ls'), { extra: back(t, YES) })],
    ['답 없는 요청', (w, t) => w.call(...run('reboot'), { extra: back(t) })],
    ['승인과 그 취소', (w, t) => {
      const m = w.line(...run('reboot'), { extra: back(t, YES) })
      w.send(`${m.text}${cancelOf(m.id)}`)
      return w.settledDown()
    }],
  ])('%s 로 쓴 표도 거부를 듣고, 거부한 명령은 새 창을 못 탄다', async (_n, use) => {
    const w = dial()
    const { ticket } = await w.ask(...run('reboot'))
    await use(w, ticket)
    await openWindow(w)
    expect(codeOf(await w.call(...run('reboot'), { extra: back(ticket, NO) }))).toBe('APPROVAL_DENIED')
    expect(securityOf(w).at(-1)).toMatchObject({ approval: 'used', windowsClosed: 1 })
    await openWindow(w)
    expect(await rides(w, ['id']), '전제: 새 창이 열렸다').toBe(true)
    expect(await rides(w, ['reboot']), '거부한 명령이 묻지 않고 돌았다').toBe(false)
  })

  it.each([
    ['제때 거부한', NO, undefined], ['제때 닫은', ESC, undefined], ['늦게 거부한', NO, '타이머가 끝냈다'],
  ] as const)('%s 표에 다시 온 거부는 창을 닫지 않는다', async (_n, first, how) => {
    const w = dial()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const { ticket } = await w.ask(...run('reboot'))
    if (how !== undefined) await LATE[how](w)
    expect(codeOf(await w.call(...run('reboot'), { extra: back(ticket, first) }))).toBe('APPROVAL_DENIED')
    await openWindow(w)
    expect(codeOf(await w.call(...run('reboot'), { extra: back(ticket, NO) }))).toBe('APPROVAL_UNAVAILABLE')
    expect([securityOf(w).at(-1), await rides(w, ['id'])]).toMatchObject([{ approval: 'used' }, true])
  })

  it('쓴 표를 닫은 것(cancel)은 거부가 아니다', async () => {
    const w = dial()
    const { ticket } = await w.ask(...run('reboot'))
    await w.call(...run('reboot'), { extra: back(ticket, YES) })
    await openWindow(w)
    expect(codeOf(await w.call(...run('reboot'), { extra: back(ticket, ESC) }))).toBe('APPROVAL_UNAVAILABLE')
    expect([securityOf(w).at(-1), await rides(w, ['id'])]).toMatchObject([{ approval: 'used' }, true])
  })

  it('승인과 거부가 한 덩이로 오면 명령은 돌고, 창은 닫히고, 거부의 답은 used 다', async () => {
    const w = dial()
    const { ticket } = await w.ask(...run('reboot'))
    await openWindow(w)
    const two = [YES, NO].map((a) => w.line(...run('reboot'), { extra: back(ticket, a) }))
    w.send(two.map((m) => m.text).join(''))
    expect(await Promise.all(two.map(async (m) => codeOf(await w.reply(m.id))))).toEqual([undefined, 'APPROVAL_DENIED'])
    expect(w.remote).toEqual(["'uptime'", "'reboot'"])
    expect(securityOf(w)).toMatchObject([{ code: 'APPROVAL_DENIED', approval: 'used', windowsClosed: 1 }])
    expect(await rides(w, ['id'])).toBe(false)
  })
})

/**
 * 창은 승인의 답이 파이프라인을 깨운 뒤에 열린다. 그 사이에 뒤의 거부가 먼저 처리되면 거부한 뒤에 창이 열리고 거부의 기억도 지워진다.
 * 지금은 SDK 가 다음 메시지를 넘기기 전에 창이 열린다. 승인자에 `await` 하나가 늘어도 깨지므로 진짜 SDK 로 잰다.
 */
describe('승인 바로 뒤에 한 덩이로 온 거부', () => {
  const both = async (w: World, ...two: (readonly [Tool, string])[]): Promise<void> => {
    const sent = two.map(([tool, extra]) => w.line(...tool, { extra }))
    w.send(sent.map((m) => m.text).join(''))
    await Promise.all(sent.map((m) => w.reply(m.id)))
  }

  it('같은 표 — 그 승인이 연 창을 닫고, 거부한 명령을 다시 묻는다', async () => {
    const w = dial()
    const { ticket } = await w.ask(...run('reboot'))
    await both(w, [run('reboot'), back(ticket, SESSION)], [run('reboot'), back(ticket, NO)])
    expect(securityOf(w)).toMatchObject([{ code: 'APPROVAL_DENIED', approval: 'used', windowsClosed: 1 }])
    expect([await rides(w, ['id']), await rides(w, ['reboot'])]).toEqual([false, false])
  })

  it('같은 표의 한 번 승인 — 거부의 기억이 지워지지 않는다', async () => {
    const w = dial()
    const { ticket } = await w.ask(...run('reboot'))
    await both(w, [run('reboot'), back(ticket, YES)], [run('reboot'), back(ticket, NO)])
    await openWindow(w)
    expect([await rides(w, ['id']), await rides(w, ['reboot'])]).toEqual([true, false])
  })

  it('다른 표와 모르는 표 — 그 승인이 연 창을 닫는다', async () => {
    for (const other of ['asked', 'unknown']) {
      const w = dial()
      const { ticket } = await w.ask(...run('reboot'))
      const second = other === 'asked' ? (await w.ask(...run('halt'))).ticket : 'nope'
      await both(w, [run('reboot'), back(ticket, SESSION)], [run('halt'), back(second, NO)])
      expect(await rides(w, ['id']), other).toBe(false)
    }
  })
})

/** 거부에는 딸린 값이 뜻을 갖지 않는다. 그것이 틀렸다고 버리면 "사람은 거부하지 않았다" 고 답하고 그 명령이 창을 탄다. */
describe('거부에 틀린 값이 딸려 와도 거부다', () => {
  const BROKEN = ['{"grant":null}', '"x"', '[]', '{"a":{"b":1}}'].map((c) => `{"action":"decline","content":${c}}`)

  it.each([...BROKEN, '{"action":"decline","_meta":null}', '{"action":"cancel","content":[]}'])('제때 — %s', async (answer) => {
    const w = dial()
    const { ticket } = await w.ask(...run('reboot'))
    await openWindow(w)
    expect(codeOf(await w.call(...run('reboot'), { extra: back(ticket, answer) }))).toBe('APPROVAL_DENIED')
    await openWindow(w)
    expect(await rides(w, ['reboot'])).toBe(false)
  })

  it.each<readonly [string, (w: World, t: string) => Promise<unknown>]>([
    ['만료된 표', (w) => LATE['타이머가 끝냈다'](w)],
    ['쓴 표', (w, t) => w.call(...run('reboot'), { extra: back(t, YES) })],
  ])('%s', async (_n, end) => {
    const w = dial()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const { ticket } = await w.ask(...run('reboot'))
    await end(w, ticket)
    await openWindow(w)
    expect(codeOf(await w.call(...run('reboot'), { extra: back(ticket, BROKEN[0]) }))).toBe('APPROVAL_DENIED')
    expect(await rides(w, ['id'])).toBe(false)
  })

  it('모르는 표', async () => {
    const w = dial()
    await openWindow(w)
    expect(codeOf(await w.call(...run('reboot'), { extra: back('nope', BROKEN[0]) }))).toBe('APPROVAL_DENIED')
    expect(await rides(w, ['id'])).toBe(false)
  })

  it('프로토타입으로 실은 거부는 거부가 아니다 — 답은 자기 프로퍼티로만 읽는다', async () => {
    const w = dial()
    const { ticket } = await w.ask(...run('reboot'))
    await openWindow(w)
    await w.call(...run('reboot'), { extra: `,"inputResponses":{"__proto__":{"approval":${NO}}},"requestState":"${ticket}"` })
    expect([securityOf(w).at(-1), await rides(w, ['id'])]).toMatchObject([{ approval: 'form' }, true])
  })
})

describe('모르는 표의 거부', () => {
  it.each([['지어낸 표', back('nope', NO)], ['표가 없다', `,"inputResponses":{"approval":${NO}}`]])(
    '%s — 어느 명령인지 모르므로 모든 호스트의 창을 닫는다', async (_n, extra) => {
      const w = dial()
      await openWindow(w)
      await openWindow(w, 'web2')
      const r = await w.call(...run('reboot'), { extra })
      expect(codeOf(r)).toBe('APPROVAL_DENIED')
      expect(textOf(r)).toMatch(/어느 질문의 답인지 모른다.*모든 호스트/)
      expect(securityOf(w)).toEqual([
        { code: 'APPROVAL_DENIED', op: 'approval.answer', tool: 'ssh_exec', host: 'web1', approval: 'unasked', windowsClosed: 2 },
      ])
      expect([await rides(w, ['id']), await rides(w, ['id'], 'web2'), w.warns]).toEqual([false, false, []])
    })

  it('모르는 표의 cancel 은 거부가 아니다', async () => {
    const w = dial()
    await openWindow(w)
    expect(codeOf(await w.call(...run('reboot'), { extra: back('nope', ESC) }))).toBe('APPROVAL_UNAVAILABLE')
    expect(await rides(w, ['id'])).toBe(true)
  })
})

/** 표는 1,000개까지 남는다. 하나가 무엇을 붙들면 그만큼 곱해진다. */
describe('끝난 표가 붙들지 않는 것', () => {
  const ends = [['쓴 표', YES], ['만료된 표', undefined]] as const

  it.each(ends)('%s — 툴의 결과', async (_n, answer) => {
    let result: WeakRef<object> | undefined
    const w = dial({
      more: (r) =>
        r.registerTool('holds', { inputSchema: z.object({}) as never }, (async (_a: never, c: { mcpReq: { signal: AbortSignal; elicitInput: (...a: unknown[]) => Promise<unknown> } }) => {
          const out = { content: [{ type: 'text', text: 'x' }] }
          result = new WeakRef(out)
          await c.mcpReq.elicitInput({ message: 'q', requestedSchema: { type: 'object', properties: { grant: { type: 'string' } } } }, { signal: c.mcpReq.signal, timeout: 50 }).catch(() => undefined)
          return out
        })),
    })
    const { ticket } = await w.ask('holds', {})
    if (answer !== undefined) await w.call('holds', {}, { extra: back(ticket, answer) })
    await w.settledDown()
    expect(w.parking.size.settled, '전제: 표를 기억한다').toBe(1)
    await freed('결과가 남았다', () => result?.deref() === undefined)
  })

  it.each(ends)('%s — 업로드의 바이트', async (_n, answer) => {
    const w = dial()
    const size = 16 * 2 ** 20
    truncateSync(path.join(w.root, 'a.txt'), size)
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    gc()
    const before = process.memoryUsage().arrayBuffers
    const held = (): boolean => process.memoryUsage().arrayBuffers - before > size / 2
    const { ticket } = await w.ask(...TOOL.upload)
    gc()
    expect(held(), '전제: 기다리는 동안은 쥔다').toBe(true)
    if (answer === undefined) vi.advanceTimersByTime(APPROVAL_TIMEOUT_MS)
    else await w.call(...TOOL.upload, { extra: back(ticket, '{"action":"accept","content":{}}') })
    await w.settledDown()
    expect(w.parking.size.settled, '전제: 표를 기억한다').toBe(1)
    await freed('바이트가 남았다', () => !held())
  })
})

/** 가진 것만으로 답할 수 있는 값이다. 적으면 그것을 읽는 쪽이 승인할 수 있다. */
it('표는 감사 · 운영자 · 모델의 글 어디에도 없다', async () => {
  const w = dial()
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  const tickets: string[] = []
  const replies: Reply[] = []
  const go = async (late: boolean, ...answers: (string | undefined)[]): Promise<void> => {
    const q = await w.ask(...TOOL.exec)
    tickets.push(q.ticket)
    replies.push({ result: { content: [{ text: q.message }] } })
    if (late) await LATE['타이머가 끝냈다'](w)
    for (const a of answers) replies.push(await w.call(...TOOL.exec, { extra: back(q.ticket, a) }))
  }
  for (const late of [false, true]) {
    for (const first of [YES, NO, ESC, YES.replace('once', 'x'), undefined]) await go(late, first, YES, NO, NO)
  }
  const said = JSON.stringify([replies, w.audit(), w.warns])
  expect(tickets).toHaveLength(10)
  for (const t of tickets) expect(said).not.toContain(t)
})
