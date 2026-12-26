import { spawn, type ChildProcess } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import type { AddressInfo, Socket } from 'node:net'
import { connect } from 'node:net'
import { fileURLToPath } from 'node:url'
import ssh2, { type Connection, type ServerChannel, type ServerConfig } from 'ssh2'
import { afterEach, describe, expect, it } from 'vitest'

/**
 * **상대 하나의 잘못이 서버를 죽이지 않는다 (B-165).**
 *
 * 이 서버는 여러 호스트의 작업을 한 프로세스에 쥔다. 처리되지 않은 오류 하나면 전부 끊기고, 진행 중이던
 * 명령은 감사에 `begin` 만 남는다. 부품 시험으로는 안 보인다 — **실물 `cli.js` 를 띄우고 진짜 ssh2 서버에
 * 붙여** 죽는지를 본다. Docker 는 필요 없다. `cli-smoke` 와 같은 이유로 `dist` 를 import 하지 않는다.
 */

const CLI = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../packages/mcp-server/dist/cli.js')
const HOST_KEY = ssh2.utils.generateKeyPairSync('ed25519')
const USER_KEY = ssh2.utils.generateKeyPairSync('ed25519')

type Msg = { id?: unknown; method?: string; result?: { structuredContent?: Record<string, unknown> }; error?: unknown }
type Audit = { type: string; reason?: string }
/** ssh2 공개 타입에 없는 안쪽. 정상 API 로는 만들 수 없는 순서를 보내려면 필요하다. */
type Inner = {
  _sock: Socket
  _protocol: { channelEOF(id: number): void; channelExtData(id: number, d: Buffer, type: number): void }
}

const cleanups: (() => void)[] = []
afterEach(() => {
  for (const f of cleanups.splice(0).reverse()) f()
})

const until = async <T,>(what: string, f: () => T | undefined | false, ms = 10_000): Promise<T> => {
  const end = Date.now() + ms
  while (Date.now() < end) {
    const v = f()
    if (v !== undefined && v !== false) return v
    await new Promise((r) => setTimeout(r, 10))
  }
  throw new Error(`기다렸지만 오지 않았다: ${what}`)
}

const remote = async (
  over: { exec?: (ch: ServerChannel, c: Connection) => void; config?: Partial<ServerConfig> } = {},
): Promise<{ port: number; clients: Connection[] }> => {
  const clients: Connection[] = []
  const s = new ssh2.Server({ hostKeys: [HOST_KEY.private], ...over.config }, (c) => {
    clients.push(c)
    c.on('error', () => undefined)
    c.on('authentication', (a) => a.accept())
    c.on('ready', () => {
      c.on('session', (accept) => {
        accept().on('exec', (ok) => {
          const ch = ok()
          if (over.exec !== undefined) {
            over.exec(ch, c)
            return
          }
          ch.write('OK\n')
          ch.exit(0)
          ch.end()
        })
      })
      c.on('tcpip', (ok) => void ok())
    })
  })
  await new Promise<void>((r) => s.listen(0, '127.0.0.1', () => r()))
  cleanups.push(() => {
    for (const c of clients) c.end()
    s.close()
  })
  return { port: (s.address() as AddressInfo).port, clients }
}

const boot = async (
  port: number,
): Promise<{
  p: ChildProcess
  exit: () => number | string | null | undefined
  err: () => string
  audit: () => Audit[]
  auditFile: string
  send: (m: Record<string, unknown>) => void
  start: (id: number, name: string, args: Record<string, unknown>) => void
  reply: (id: number) => Promise<Record<string, unknown>>
}> => {
  const dir = realpathSync.native(mkdtempSync(path.join(tmpdir(), 'sentinel-survival-')))
  cleanups.push(() => rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }))
  mkdirSync(path.join(dir, 'state'))
  const identityFile = path.join(dir, 'id')
  writeFileSync(identityFile, USER_KEY.private, { mode: 0o600 })
  const key = ssh2.utils.parseKey(HOST_KEY.public)
  if (key instanceof Error) throw key
  writeFileSync(
    path.join(dir, 'config.json'),
    JSON.stringify({
      tenantId: 'local',
      hosts: [{ id: 'box', hostname: '127.0.0.1', port, user: 'u', auth: { kind: 'key', identityFile } }],
      policy: { autoAllow: [{ argv0: 'df', args: [{ arg: '-h' }] }] },
      tunnels: { allowOpen: [{ hostId: 'box', remoteHost: '127.0.0.1', remotePort: 5432 }] },
    }),
  )
  writeFileSync(
    path.join(dir, 'state', 'local.json'),
    JSON.stringify([
      {
        hostId: 'box', hostname: '127.0.0.1', port, keyType: 'ssh-ed25519',
        keyBlobBase64: key.getPublicSSH().toString('base64'), addedAt: 'a', addedBy: 'b',
      },
    ]),
    { mode: 0o600 },
  )

  const p = spawn(process.execPath, [CLI], {
    env: { ...process.env, SENTINEL_SSH_CONFIG: path.join(dir, 'config.json'), HOME: dir, USERPROFILE: dir },
    stdio: ['pipe', 'pipe', 'pipe'],
  })
  let exit: number | string | null | undefined
  let err = ''
  let buf = ''
  const seen: Msg[] = []
  p.on('exit', (code, signal) => (exit = signal ?? code))
  p.stdin.on('error', () => undefined)
  p.stderr.on('data', (d: Buffer) => (err += d.toString('utf8')))
  const send = (m: Record<string, unknown>): void => void p.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...m })}\n`)
  p.stdout.on('data', (d: Buffer) => {
    buf += d.toString('utf8')
    for (let i = buf.indexOf('\n'); i >= 0; i = buf.indexOf('\n')) {
      const m = JSON.parse(buf.slice(0, i)) as Msg
      buf = buf.slice(i + 1)
      seen.push(m)
      if (m.method === 'elicitation/create') {
        send({ id: m.id, result: { action: 'accept', content: { grant: 'once' } } })
      }
    }
  })
  cleanups.push(() => void p.kill())

  const auditFile = path.join(dir, 'state', 'audit', 'local.jsonl')
  const find = (id: unknown): Promise<Msg> =>
    until(`${String(id)} 의 응답 (exit=${String(exit)}) ${err}`, () => {
      if (exit !== undefined) throw new Error(`서버가 죽었다: exit=${String(exit)}\n${err}`)
      return seen.find((m) => m.id === id && m.method === undefined)
    })
  send({
    id: 'init',
    method: 'initialize',
    params: {
      protocolVersion: '2025-11-25',
      capabilities: { elicitation: { form: {} } },
      clientInfo: { name: 'survival', version: '0' },
    },
  })
  await find('init')
  send({ method: 'notifications/initialized' })
  return {
    p,
    exit: () => exit,
    err: () => err,
    auditFile,
    audit: () =>
      readFileSync(auditFile, 'utf8')
        .trim()
        .split('\n')
        .map((l) => JSON.parse(l) as Audit),
    send,
    start: (id, name, args) => send({ id, method: 'tools/call', params: { name, arguments: args } }),
    reply: async (id) => (await find(id)).result?.structuredContent ?? {},
  }
}

const DF = { host: 'box', argv: ['df', '-h'] }
const TUNNEL = { host: 'box', remoteHost: '127.0.0.1', remotePort: 5432 }

describe('상대 하나의 잘못이 서버를 죽이지 않는다 (B-165)', () => {
  it('원격이 EOF 뒤에 stderr 를 보내도 산다', async () => {
    let first = true
    const r = await remote({
      exec: (ch, c) => {
        if (!first) {
          ch.exit(0)
          ch.end()
          return
        }
        first = false
        const { _sock, _protocol } = c as unknown as Inner
        const id = (ch as unknown as { outgoing: { id: number } }).outgoing.id
        // **한 번의 소켓 읽기로 묶는다.** 갈라지면 `collectChannel` 의 리스너가 먼저 붙어 결함이 숨는다.
        _sock.cork()
        _protocol.channelEOF(id)
        _protocol.channelExtData(id, Buffer.from('x'), 1)
        _sock.uncork()
        setTimeout(() => ch.close(), 100)
      },
    })
    const s = await boot(r.port)
    s.start(1, 'ssh_exec', DF)
    await s.reply(1)
    s.start(2, 'ssh_exec', DF)
    expect((await s.reply(2))['exitCode']).toBe(0)
    expect(s.exit()).toBeUndefined()
  })

  it('명령 도중 stderr 가 닫혀도 살고, 그 명령의 end 가 남는다', async () => {
    let finish: (() => void) | undefined
    const r = await remote({
      exec: (ch) => {
        finish = () => {
          ch.exit(0)
          ch.end()
        }
      },
    })
    const s = await boot(r.port)
    s.start(1, 'ssh_exec', DF)
    const done = await until('원격 실행', () => finish)
    s.p.stderr?.destroy()
    // 통보를 여러 번 일으킨다. Node 는 닫힌 파이프의 첫 오류를 늦게 내기도 한다.
    for (let i = 10; i < 14; i++) {
      s.start(i, 'ssh_exec', { host: `없는호스트${String(i)}`, argv: ['x'] })
      await s.reply(i)
      await new Promise((ok) => setTimeout(ok, 50))
    }
    // 터널 open 은 포트를 반드시 stderr 로 알린다 — 닫힌 자리에 확실히 쓰는 통보다.
    s.start(20, 'ssh_tunnel_open', TUNNEL)
    const id = (await s.reply(20))['tunnelId']
    s.start(21, 'ssh_tunnel_close', { tunnelId: id })
    expect((await s.reply(21))['closed']).toBe(true)
    done()
    expect((await s.reply(1))['exitCode']).toBe(0)
    expect(s.exit()).toBeUndefined()
    expect(s.audit().map((a) => a.type)).toEqual(expect.arrayContaining(['begin', 'end', 'tunnel.open', 'tunnel.close']))
  })

  it('압축만 제시하는 원격은 연결 단계에서 거부된다', async () => {
    const r = await remote({ config: { algorithms: { compress: ['zlib@openssh.com'] } } })
    const s = await boot(r.port)
    s.start(1, 'ssh_exec', DF)
    expect((await s.reply(1))['code']).toBe('SSH_CONNECT_FAILED')
    s.start(2, 'ssh_tunnel_open', TUNNEL)
    expect((await s.reply(2))['code']).toBe('SSH_CONNECT_FAILED')
    expect(s.exit()).toBeUndefined()
  })

  it('쓰던 터널의 연결이 갑자기 끊겨도 산다', async () => {
    const r = await remote()
    const s = await boot(r.port)
    s.start(1, 'ssh_tunnel_open', TUNNEL)
    await s.reply(1)
    const port = await until('포트 통보', () => /127\.0\.0\.1:(\d+)/.exec(s.err())?.[1])
    const k = connect(Number(port), '127.0.0.1')
    k.on('error', () => undefined)
    cleanups.push(() => void k.destroy())
    await new Promise((ok) => k.once('connect', ok))
    k.write('hi')
    await new Promise((ok) => setTimeout(ok, 200))
    ;(r.clients[0] as unknown as Inner)._sock.destroy()
    await new Promise((ok) => k.once('close', ok))
    s.start(2, 'ssh_exec', DF)
    expect((await s.reply(2))['exitCode']).toBe(0)
  })

  it('터널을 닫은 뒤 기록이 실패하면 살아서 닫혔다고 답하고 운영자에게 말한다', async () => {
    const r = await remote()
    const s = await boot(r.port)
    s.start(1, 'ssh_tunnel_open', TUNNEL)
    const id = (await s.reply(1))['tunnelId']
    // 파일 자리에 디렉터리를 놓아 append 를 실패시킨다 — 두 OS 에서 같다.
    renameSync(s.auditFile, `${s.auditFile}.moved`)
    mkdirSync(s.auditFile)
    s.start(2, 'ssh_tunnel_close', { tunnelId: id })
    expect(await s.reply(2)).toMatchObject({ tunnelId: id, closed: true })
    await until('운영자 통보', () => new RegExp(`${String(id)}.*닫혔지만 감사에 남기지 못했다`).test(s.err()))
    expect(s.exit()).toBeUndefined()
  })

  it('상한을 넘는 요청 한 줄은 이유를 말하고 비정상 종료로 끝난다', async () => {
    const r = await remote()
    const s = await boot(r.port)
    s.p.stdin?.write('x'.repeat(11 * 1024 * 1024))
    expect(await until('종료', () => s.exit())).toBe(1)
    expect(s.err()).toContain('[전송]')
  })
})
