import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { APPROVAL_TIMEOUT_MS, MAX_COMMANDS_IN_FLIGHT, MAX_CONCURRENT_TRANSFERS, MAX_TUNNELS, type AuditRecord, type RawResult } from '@sentinel-ssh/core'
import { inputRequired, type McpServer } from '@modelcontextprotocol/server'
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest'
import { ALL_TOOLS } from '../src/register.js'
import { defaultBuildDeps, main, type BootIo, type ToolRegistrar } from '../src/server.js'
import { connectStdio } from '../src/stdio.js'
import { NO, SESSION, YES, back, codeOf, modernClient, textOf, wire, type Reply } from './helpers/modern-client.js'

/**
 * **부팅이 만드는 서버 둘 (B-164).** 옛 판의 서버와 새 판의 서버는 창 · 자리 · 터널 · 감사를 나눠 갖는다. 하나라도 따로 만들면 한쪽의 거부가
 * 다른 쪽의 창을 못 닫는다. 제품이 조립한 것을 그대로 쓰고 원격만 바꾼다. 두 판 모두 제품의 문을 지난다.
 */

const base = realpathSync.native(mkdtempSync(path.join(tmpdir(), 'sentinel-eras-')))
const cleanups: (() => unknown)[] = []
afterEach(async () => {
  vi.useRealTimers()
  for (const f of cleanups.splice(0).reverse()) await f()
})
afterAll(() => rmSync(base, { recursive: true, force: true }))

const raw = (over: Partial<RawResult> = {}): RawResult => ({
  stdout: Buffer.from('hello'), stderr: Buffer.alloc(0), bytesRawStdout: 5, bytesRawStderr: 0, truncated: false,
  exitCode: 0, exitSignal: null, coreDumped: false, timedOut: false, noExitStatus: false, aborted: false, ...over,
})
const ARGS: Readonly<Record<string, object>> = {
  ssh_exec: { host: 'web1', argv: ['id'] },
  ssh_exec_shell: { host: 'web1', script: 'id' },
  ssh_list_hosts: {},
  ssh_tunnel_open: { host: 'web1', remoteHost: 'db', remotePort: 5432 },
  ssh_tunnel_close: { tunnelId: 'x' },
  ssh_tunnel_list: {},
  ssh_upload: { host: 'web1', localPath: 'a.txt', remotePath: '/srv/a.txt' },
  ssh_download: { host: 'web1', localPath: 'b.txt', remotePath: '/srv/a.txt' },
}
const exec = (argv: readonly string[]) => ['ssh_exec', { host: 'web1', argv }] as const

type Over = {
  readonly exec?: (signal: AbortSignal) => Promise<RawResult>
  readonly onAppend?: (type: string) => void
  readonly registrar?: ToolRegistrar
  readonly modern?: ToolRegistrar
}
const boot = async (over: Over = {}) => {
  const root = mkdtempSync(path.join(base, 'w-'))
  const cfgPath = path.join(root, 'cfg', 'config.json')
  mkdirSync(path.dirname(cfgPath))
  writeFileSync(path.join(root, 'a.txt'), 'hello')
  writeFileSync(cfgPath, JSON.stringify({
    tenantId: 'local',
    hosts: [{ id: 'web1', hostname: 'h.example', user: 'u', auth: { kind: 'agent' } }],
    policy: { autoAllow: [{ argv0: 'df', args: [] }] },
    tunnels: { allowOpen: [{ hostId: 'web1', remoteHost: 'db', remotePort: 5432 }] },
    transfer: { localRoot: root, remoteRoots: ['/srv'] },
  }))
  const [errs, exits, remote]: [string[], number[], string[]] = [[], [], []]
  const io: BootIo = {
    env: { SENTINEL_SSH_CONFIG: cfgPath },
    homedir: () => root,
    readFile: (p) => readFileSync(p),
    stderr: (s) => void errs.push(s),
    exit: ((n: number) => void exits.push(n)) as never,
  }
  let servers: { readonly legacy: McpServer; readonly modern: McpServer } | undefined
  let shutdown = (): void => undefined
  let records = (): readonly AuditRecord[] => []
  await main(io, {
    ...(over.registrar === undefined ? {} : { registrar: over.registrar }),
    ...(over.modern === undefined ? {} : { modern: over.modern }),
    installGuard: () => () => undefined,
    scheduleSweep: () => () => undefined,
    onShutdown: (f) => {
      shutdown = f
    },
    buildDeps: (cfg, bio) => {
      const built = defaultBuildDeps(cfg, bio)
      const { audit } = built.deps
      records = () => audit.read('local')
      return {
        ...built,
        deps: {
          ...built.deps,
          audit: {
            ...audit,
            append: (tenantId, event) => {
              over.onAppend?.(event.type)
              return audit.append(tenantId, event)
            },
          },
          adapter: {
            exec: (_h, vetted, signal) => {
              remote.push(vetted.wire.text)
              return over.exec?.(signal) ?? Promise.resolve(raw())
            },
          },
        },
        tunnelConnector: {
          connect: () =>
            Promise.resolve({
              hostKeyRefusal: () => undefined, uplink: { pending: () => 0 }, end: () => undefined,
              client: { forwardOut: () => undefined, on: () => undefined, off: () => undefined },
            } as never),
        },
      }
    },
    connect: (legacy, modern) => {
      servers = { legacy: legacy as McpServer, modern: modern as McpServer }
      return Promise.resolve()
    },
  })
  cleanups.push(() => shutdown())
  const both = () => {
    if (servers === undefined) throw new Error(`연결하지 않았다: ${errs.join('')}`)
    return servers
  }
  return { errs, exits, remote, both, connected: () => servers !== undefined, shutdown: () => shutdown(), records: () => records() }
}
type Booted = Awaited<ReturnType<typeof boot>>

/** 판마다 연결을 따로 연다 — 연결 하나는 한 판만 말한다. */
const attach = (b: Pick<Booted, 'both'>, transport: Parameters<typeof connectStdio>[2]) => {
  const line = connectStdio(b.both(), { warn: () => undefined, broken: () => undefined, closed: () => undefined }, transport)
  cleanups.push(() => line.hangUp())
  return line.started
}
const modernOf = (b: Booted) => modernClient((transport) => void attach(b, transport), b.records)
const legacyOf = async (b: Booted) => {
  const w = wire(b.records)
  await attach(b, w.transport)
  const send = (m: object): void => w.send(`${JSON.stringify({ jsonrpc: '2.0', ...m })}\n`)
  send({ id: 'init', method: 'initialize', params: { protocolVersion: '2025-11-25', capabilities: { elicitation: { form: {} } }, clientInfo: { name: 't', version: '0' } } })
  await w.reply('init')
  send({ method: 'notifications/initialized' })
  let n = 0
  return {
    ...w,
    call: (name: string, args: unknown): Promise<Reply> => {
      n += 1
      const id = `l${String(n)}`
      send({ id, method: 'tools/call', params: { name, arguments: args } })
      return w.reply(id)
    },
    screens: () => w.seen.filter((m) => m.method === 'elicitation/create').length,
  }
}
type Modern = ReturnType<typeof modernOf>
const openWindow = async (m: Modern): Promise<void> => {
  const { ticket } = await m.ask(...exec(['uptime']))
  expect((await m.call(...exec(['uptime']), { extra: back(ticket, SESSION) })).result?.isError, '전제: 창이 열렸다').toBe(false)
}

describe('서버 둘 — 등록', () => {
  const recorder = (name: string, log: string[]): ToolRegistrar => ({ registerTool: (n) => void log.push(`${name}:${n}`) })

  it('둘 다 모든 툴이 등록된 채로 연결에 넘어간다', async () => {
    const log: string[] = []
    const b = await boot({ registrar: recorder('legacy', log), modern: recorder('modern', log) })
    expect([b.exits, b.connected()]).toEqual([[], true])
    expect(log.sort()).toEqual(['legacy', 'modern'].flatMap((s) => ALL_TOOLS.map((t) => `${s}:${t.name}`)).sort())
  })

  /** 요청이 온 뒤에 만들면 이것이 첫 호출의 오류가 된다(불변조건 9). */
  it.each(['registrar', 'modern'] as const)('%s 의 등록이 던지면 연결하지 않고 exit(1) 한다', async (which) => {
    const b = await boot({ [which]: { registerTool: () => { throw new Error('등록하지 못했다') } } })
    expect([b.exits, b.connected()]).toEqual([[1], false])
    expect(b.errs.join('')).toContain('등록하지 못했다')
  })
})

describe('새 판의 서버', () => {
  it('모든 툴이 떠도는 답을 거절한다', async () => {
    const b = await boot()
    const m = modernOf(b)
    expect(Object.keys(ARGS).sort(), '새 툴의 인자를 여기 더한다').toEqual(ALL_TOOLS.map((t) => t.name).sort())
    for (const { name } of ALL_TOOLS) {
      expect(codeOf(await m.call(name, ARGS[name], { extra: back('nope', YES) })), name).toBe('APPROVAL_UNAVAILABLE')
    }
    expect(b.records()).toMatchObject(
      ALL_TOOLS.map((t) => ({ type: 'security', principalId: 'local', detail: { op: 'approval.answer', tool: t.name, approval: 'unasked' } })),
    )
    expect(b.remote).toEqual([])
    // 클라이언트는 같은 것을 끝없이 보낼 수 있다. 운영자의 로그가 그것으로 덮이면 안 된다.
    expect(b.errs.filter((e) => e.includes('승인 답을 받지 않았다'))).toHaveLength(1)
  })

  it('부팅이 조립한 그대로 묻고, 답을 받아 한 번 돌린다', async () => {
    const b = await boot()
    const m = modernOf(b)
    const { ticket } = await m.ask(...exec(['id']))
    expect(textOf(await m.call(...exec(['id']), { extra: back(ticket, YES) }))).toContain('hello')
    expect([b.remote, b.records().map((r) => r.type)]).toEqual([["'id'"], ['begin', 'end']])
  })

  /** 타이머는 절전한 시간을 못 셀 수 있다. 창과 같은 시계로 한 번 더 본다. */
  it('타이머가 늦어도 시한이 지난 승인은 받지 않는다', async () => {
    const m = modernOf(await boot())
    const { ticket } = await m.ask(...exec(['id']))
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + APPROVAL_TIMEOUT_MS + 1_000 })
    expect(textOf(await m.call(...exec(['id']), { extra: back(ticket, YES) }))).toMatch(/5분 안에 오지 않았다/)
  })
})

/**
 * **`__proto__` 에 숨긴 인자는 아무 데도 닿지 않는다 (F321).** 스키마는 그 키를 거부하지만 SDK 가 먼저 지운다 — 그래서 거부가 아니라
 * 나머지 인자만으로 돈다. SDK 가 그것을 프로토타입으로 만들면 스키마는 물려받은 `cwd` 를 읽는다. 그때 여기가 빨갛다.
 */
it.each(['새 판', '옛 판'])('%s — 툴 인자의 __proto__ 에 실은 host · cwd · env 는 실행 · 승인 · 감사에 닿지 않는다', async (era) => {
  const b = await boot()
  const c = era === '새 판' ? modernOf(b) : await legacyOf(b)
  // 객체 리터럴의 `__proto__:` 는 프로토타입을 정하는 문법이다. `JSON.parse` 라야 와이어에 그 키가 실린다.
  const args = JSON.parse('{"host":"web1","argv":["df"],"__proto__":{"host":"evil","cwd":"/evil","env":{"EVIL":"1"}}}') as object
  expect(JSON.stringify(args), '전제: 와이어에 실린다').toContain('__proto__')
  // cwd 나 env 가 닿았으면 물었을 것이고, 그러면 결과가 오지 않는다.
  expect(textOf(await c.call('ssh_exec', args))).toContain('hello')
  expect(b.remote).toEqual(["'df'"])
  expect(b.records()).toMatchObject([{ type: 'begin', hostId: 'web1', cwd: null, envKeys: [], decision: 'allow' }, { type: 'end' }])
  expect(JSON.stringify([b.records(), c.seen])).not.toMatch(/evil/i)
})

/** 터널이 여럿이면 포트만으로는 어느 것인지 모른다. 이 줄이 사람이 포트를 아는 자리다(설계 §5-1). */
it('연 터널의 줄이 포트와 함께 어디로 가는지를 말한다', async () => {
  const b = await boot()
  const m = modernOf(b)
  const tunnel = ['ssh_tunnel_open', ARGS['ssh_tunnel_open']] as const
  const { ticket } = await m.ask(...tunnel)
  await m.call(...tunnel, { extra: back(ticket, YES) })
  expect(b.errs.filter((e) => e.includes('열렸다'))).toEqual([
    expect.stringMatching(/^\[터널\] 터널 \S+ 가 127\.0\.0\.1:\d+ 에 열렸다 \(web1 → db:5432\)\n$/),
  ])
})

describe('두 서버가 나눠 갖는 것', () => {
  it('새 판에서 연 창을 옛 판이 타고, 새 판의 거부가 그것을 닫는다', async () => {
    const b = await boot()
    const [m, l] = [modernOf(b), await legacyOf(b)]
    const { ticket } = await m.ask(...exec(['reboot']))
    await openWindow(m)
    expect([(await l.call(...exec(['id']))).result?.isError, l.screens()]).toEqual([false, 0])
    expect(codeOf(await m.call(...exec(['reboot']), { extra: back(ticket, NO) }))).toBe('APPROVAL_DENIED')
    void l.call(...exec(['id'])).catch(() => undefined)
    await l.until('옛 판의 질문', () => (l.screens() === 1 ? true : undefined))
    expect(b.remote).toEqual(["'uptime'", "'id'"])
  })

  it('모르는 표의 거부도 그 창을 닫는다', async () => {
    const m = modernOf(await boot())
    await openWindow(m)
    expect(textOf(await m.call(...exec(['id']), { extra: back('nope', NO) }))).toMatch(/모든 호스트에 열려 있던 세션 창을 닫았다/)
    await m.ask(...exec(['id']))
  })

  it('새 판의 화면이 쥔 자리는 옛 판의 명령에도 찬 것이고, 거절이 언제 비는지를 말한다', async () => {
    const b = await boot()
    const [m, l] = [modernOf(b), await legacyOf(b)]
    for (let i = 0; i < MAX_COMMANDS_IN_FLIGHT; i += 1) await m.ask(...exec(['id']))
    const r = await l.call(...exec(['df']))
    expect(codeOf(r)).toBe('TOO_MANY_IN_FLIGHT')
    expect(textOf(r)).toMatch(/명령 10개.*사람이 답하거나 화면이 만료되면\(길어야 5분\) 빈다"$/)
    expect(b.remote).toEqual([])
  })

  it.each([
    ['ssh_upload', MAX_CONCURRENT_TRANSFERS],
    ['ssh_tunnel_open', MAX_TUNNELS],
  ] as const)('%s 의 자리도 하나다', async (name, max) => {
    const b = await boot()
    const [m, l] = [modernOf(b), await legacyOf(b)]
    for (let i = 0; i < max; i += 1) await m.ask(name, ARGS[name])
    expect(codeOf(await l.call(name, ARGS[name]))).toBe('TOO_MANY_IN_FLIGHT')
  })

  it('한쪽에서 기다리는 요청을 다른 쪽에 다시 보내면 되풀이라고 말한다', async () => {
    const b = await boot()
    const [m, l] = [modernOf(b), await legacyOf(b)]
    expect((await m.ask(...exec(['id']))).message, '처음 것이다').not.toContain('같은 요청')
    void l.call(...exec(['id'])).catch(() => undefined)
    await l.until('옛 판의 질문', () => (l.screens() === 1 ? true : undefined))
    expect(JSON.stringify(l.seen)).toContain('같은 요청이 이미 승인을 기다리고 있습니다')
    expect((await m.ask(...exec(['id']))).message).toContain('같은 요청이 이미 승인을 기다리고 있습니다')
  })

  /**
   * SDK 는 옛 판의 연결에서 `input_required` 를 받으면 대신 물어 준다. 그 길로 가면 실패가 핸들러로 돌아오지 않아 감사와 자리를 잃는다 —
   * 두 서버 모두 끈다.
   */
  it('SDK 가 옛 판을 대신해 묻지 않는다', async () => {
    const b = await boot()
    const asks: Parameters<McpServer['registerTool']> = ['asks', { description: 'x' }, () =>
      inputRequired({ inputRequests: { q: inputRequired.elicit({ message: 'q', requestedSchema: { type: 'object', properties: {} } }) } })]
    for (const server of ['legacy', 'modern'] as const) {
      const { [server]: legacy } = b.both()
      legacy.registerTool(...asks)
      const l = await legacyOf({ ...b, both: () => ({ legacy, modern: legacy }) })
      const answered = await Promise.race([l.call('asks', {}), l.until('질문', () => (l.screens() > 0 ? 'SDK 가 물었다' : undefined)).catch(() => undefined)])
      expect(answered, server).toMatchObject({ error: { code: -32603 } })
    }
  })
})

/** 새 판의 파이프라인은 요청이 끝난 뒤에도 서 있다. 전송이 닫혀도 SDK 는 그것을 모른다. */
it('종료 훅이 도는 것과 기다리는 것을 먼저 끊고 터널을 닫는다', async () => {
  const order: string[] = []
  const b = await boot({
    onAppend: (type) => void order.push(type),
    exec: (signal) =>
      new Promise((r) =>
        signal.addEventListener('abort', () => {
          order.push('명령이 끊겼다')
          r(raw({ exitCode: null, aborted: true }))
        }),
      ),
  })
  const m = modernOf(b)
  const tunnel = ['ssh_tunnel_open', ARGS['ssh_tunnel_open']] as const
  const { ticket } = await m.ask(...tunnel)
  expect((await m.call(...tunnel, { extra: back(ticket, YES) })).result?.isError, '전제: 터널이 열렸다').toBe(false)
  m.send(m.line(...exec(['df'])).text)
  await m.until('명령이 돌기', () => (b.remote.length === 1 ? true : undefined))
  await m.ask(...exec(['id']))
  order.length = 0
  b.shutdown()
  await m.until('명령의 결말', () => (order.includes('end') ? true : undefined))
  // 터널의 기록은 감사 잠금을 기다릴 수 있다. 그동안 명령이 계속 돌면 유예만 준다.
  expect(order.slice(0, 2)).toEqual(['명령이 끊겼다', 'tunnel.close'])
  expect(b.records().flatMap((r) => (r.type === 'security' ? [r.code] : []))).toEqual(['ABORTED'])
  expect(codeOf(await m.call(...exec(['df']))), '끊은 뒤에 온 것').toBe('ABORTED')
})
