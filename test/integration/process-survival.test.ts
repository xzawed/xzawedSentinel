import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import type { AddressInfo, Socket } from 'node:net'
import { connect } from 'node:net'
import { fileURLToPath, pathToFileURL } from 'node:url'
import ssh2, { type Connection, type ServerChannel, type ServerConfig } from 'ssh2'
import { afterEach, describe, expect, it } from 'vitest'
import { dir, file, startLoopbackSshd } from '../../packages/core/test/helpers/loopback-sshd.js'
import { YES, back, callLine, codeOf, envelope, textOf, type Reply } from '../../packages/mcp-server/test/helpers/modern-client.js'

/**
 * **상대 하나의 잘못이 서버를 죽이지 않는다 (B-165).**
 *
 * 이 서버는 여러 호스트의 작업을 한 프로세스에 쥔다. 처리되지 않은 오류 하나면 전부 끊기고, 진행 중이던
 * 명령은 감사에 `begin` 만 남는다. 부품 시험으로는 안 보인다 — **실물 `cli.js` 를 띄우고 진짜 ssh2 서버에
 * 붙여** 죽는지를 본다. Docker 는 필요 없다. `cli-smoke` 와 같은 이유로 `dist` 를 import 하지 않는다.
 */

const CLI = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../packages/mcp-server/dist/cli.js')
/**
 * ⚠ **ssh2 의 키 생성기는 약 300번에 한 번 자기가 못 읽는 ed25519 키를 낸다**(실측 68/20000 · 라운드110).
 * 읽히는 것이 나올 때까지 다시 만든다 — 안 그러면 이 파일이 가끔 통째로 빨강이 된다.
 */
const keyPair = (): ReturnType<typeof ssh2.utils.generateKeyPairSync> => {
  for (;;) {
    const k = ssh2.utils.generateKeyPairSync('ed25519')
    if (!(ssh2.utils.parseKey(k.private) instanceof Error)) return k
  }
}
const HOST_KEY = keyPair()
const USER_KEY = keyPair()

type Msg = Reply & { readonly result?: { readonly structuredContent?: Record<string, unknown> } }
type Audit = { type: string; reason?: string; [k: string]: unknown }
/** ssh2 공개 타입에 없는 안쪽. 정상 API 로는 만들 수 없는 순서를 보내려면 필요하다. */
type Inner = {
  _sock: Socket
  _protocol: {
    channelEOF(id: number): void
    channelExtData(id: number, d: Buffer, type: number): void
    channelOpenConfirm(remote: number, local: number, window: number, packetSize: number): void
  }
}
const innerOf = (c: Connection): Inner => c as unknown as Inner
const idOf = (ch: ServerChannel): number => (ch as unknown as { outgoing: { id: number } }).outgoing.id
/** EOF 뒤의 stderr. **한 번의 소켓 읽기로 묶는다** — 갈라지면 늦게 붙은 리스너가 결함을 숨긴다. */
const eofThenStderr = (c: Connection, id: number, before?: () => void): void => {
  const { _sock, _protocol } = innerOf(c)
  _sock.cork()
  before?.()
  _protocol.channelEOF(id)
  _protocol.channelExtData(id, Buffer.from('x'), 1)
  _sock.uncork()
}

const cleanups: (() => unknown)[] = []
afterEach(async () => {
  for (const f of cleanups.splice(0).reverse()) await f()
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
  over: {
    exec?: (ch: ServerChannel, c: Connection, command: string) => unknown
    /** exec 요청을 **받아들이기 전에** 부른다. `true` 를 주면 답하지 않은 것으로 끝낸다. */
    unanswered?: (c: Connection, id: number, refuse: () => void) => boolean
    tcpip?: (accept: () => ServerChannel, c: Connection) => void
    config?: Partial<ServerConfig>
  } = {},
): Promise<{ port: number; clients: Connection[] }> => {
  const clients: Connection[] = []
  const s = new ssh2.Server({ hostKeys: [HOST_KEY.private], ...over.config }, (c) => {
    clients.push(c)
    c.on('error', () => undefined)
    c.on('authentication', (a) => a.accept())
    c.on('ready', () => {
      c.on('session', (accept) => {
        const session = accept()
        session.on('exec', (ok, refuse, info) => {
          const id = (session as unknown as { outgoing?: { id: number }; _chanInfo?: { outgoing: { id: number } } })._chanInfo?.outgoing.id ?? 0
          if (over.unanswered?.(c, id, () => void refuse()) === true) return
          const ch = ok()
          if (over.exec !== undefined) {
            over.exec(ch, c, info.command)
            return
          }
          ch.write('OK\n')
          ch.exit(0)
          ch.end()
        })
      })
      c.on('tcpip', (ok) => {
        if (over.tcpip === undefined) ok()
        else over.tcpip(ok, c)
      })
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
  /**
   * 앞 판의 상태 디렉터리로 다시 띄우거나, 제품보다 먼저 도는 모듈을 끼운다. `hold` 는 질문에 답하지 않고, `modern` 은 `initialize` 하지
   * 않는다 — 새 판의 요청은 부르는 쪽이 싣는다.
   */
  over: { dir?: string; preload?: string; config?: object; hold?: true; modern?: true } = {},
): Promise<{
  dir: string
  p: ChildProcess
  exit: () => number | string | null | undefined
  err: () => string
  audit: () => Audit[]
  auditFile: string
  send: (m: Record<string, unknown>) => void
  /** 글자 그대로 보낸다. */
  raw: (text: string) => void
  /** 받은 응답 그대로. */
  answer: (id: unknown) => Promise<Msg>
  asked: () => number
  start: (id: number, name: string, args: Record<string, unknown>) => void
  reply: (id: number) => Promise<Record<string, unknown>>
}> => {
  const dir = over.dir ?? realpathSync.native(mkdtempSync(path.join(tmpdir(), 'sentinel-survival-')))
  cleanups.push(() => rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }))
  mkdirSync(path.join(dir, 'state'), { recursive: true })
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
      ...over.config,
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

  const preload = path.join(dir, 'preload.mjs')
  if (over.preload !== undefined) writeFileSync(preload, over.preload)
  const p = spawn(process.execPath, [...(over.preload === undefined ? [] : ['--import', pathToFileURL(preload).href]), CLI], {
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
      if (m.method === 'elicitation/create' && over.hold !== true) {
        send({ id: m.id, result: { action: 'accept', content: { grant: 'once' } } })
      }
    }
  })
  // 끝난 것을 보고 폴더를 지운다. 신호로 멈추면 서버가 마지막 기록을 적는 중이라 지우는 것과 겹친다.
  cleanups.push(() => {
    if (exit !== undefined) return
    const gone = new Promise((ok) => p.once('exit', ok))
    p.kill('SIGKILL')
    return gone
  })

  const auditFile = path.join(dir, 'state', 'audit', 'local.jsonl')
  const find = (id: unknown): Promise<Msg> =>
    until(`${String(id)} 의 응답 (exit=${String(exit)}) ${err}`, () => {
      if (exit !== undefined) throw new Error(`서버가 죽었다: exit=${String(exit)}\n${err}`)
      return seen.find((m) => m.id === id && m.method === undefined)
    })
  if (over.modern !== true) {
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
  }
  return {
    dir,
    p,
    exit: () => exit,
    err: () => err,
    auditFile,
    audit: () =>
      readFileSync(auditFile, 'utf8')
        .trim()
        .split('\n')
        .filter((l) => l !== '')
        .map((l) => JSON.parse(l) as Audit),
    send,
    raw: (text) => void p.stdin.write(text),
    answer: find,
    asked: () => seen.filter((m) => m.method === 'elicitation/create').length,
    start: (id, name, args) => send({ id, method: 'tools/call', params: { name, arguments: args } }),
    // 성공은 `structuredContent`, 오류는 `_meta` 다(B-187). 겹치는 이름이 없다.
    reply: async (id) => {
      const r = (await find(id)).result
      return { ...r?.structuredContent, ...r?._meta }
    },
  }
}

/**
 * 파일이 생기면 자식 안에서 한 번 돌린다. Windows 에는 처리할 수 있는 종료 신호가 없고, 승인의 시한을 앞당기는 길은 제품에 없다. 받는 쪽에
 * `import` 가 있어도 된다.
 */
const whenFile = (name: string, run: string): string => `
  import { existsSync } from 'node:fs'
  const asked = new URL('./${name}', import.meta.url)
  const t = setInterval(() => {
    if (!existsSync(asked)) return
    clearInterval(t)
    ${run}
  }, 10)
  t.unref()
`
const DF = { host: 'box', argv: ['df', '-h'] }
const TUNNEL = { host: 'box', remoteHost: '127.0.0.1', remotePort: 5432 }

const openLocal = async (s: Awaited<ReturnType<typeof boot>>): Promise<Socket> => {
  s.start(90, 'ssh_tunnel_open', TUNNEL)
  await s.reply(90)
  const port = await until('포트 통보', () => /127\.0\.0\.1:(\d+)/.exec(s.err())?.[1])
  const k = connect(Number(port), '127.0.0.1')
  k.on('error', () => undefined)
  cleanups.push(() => void k.destroy())
  await new Promise((ok) => k.once('connect', ok))
  return k
}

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
        eofThenStderr(c, idOf(ch))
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

  /**
   * **우리 콜백보다 먼저 온다 (라운드110).** ssh2 는 원격이 exec 에 **답한 뒤에야** 콜백을 부른다. 답하기 전에
   * 같은 것을 보내면 콜백에서 거는 리스너는 영영 늦다 — 첫 고침이 이 절반을 놓쳤다.
   */
  it.each(['답하지 않고', '거절하면서'])('원격이 exec 을 %s EOF 뒤 stderr 를 보내도 산다', async (how) => {
    let bad = true
    const r = await remote({
      unanswered: (c, id, refuse) => {
        if (!bad) return false
        bad = false
        eofThenStderr(c, id, how === '거절하면서' ? refuse : undefined)
        setTimeout(() => c.end(), 200)
        return true
      },
    })
    const s = await boot(r.port)
    s.start(1, 'ssh_exec', DF)
    await s.reply(1)
    s.start(2, 'ssh_exec', DF)
    expect((await s.reply(2))['exitCode']).toBe(0)
    expect(s.audit().map((a) => a.type)).toEqual(['begin', 'end', 'begin', 'end'])
  })

  it('로컬이 먼저 떠난 터널 채널에 EOF 뒤 stderr 가 와도 산다', async () => {
    let confirm: (() => void) | undefined
    const r = await remote({
      tcpip: (accept, c) => {
        confirm = () => {
          const { _sock } = innerOf(c)
          _sock.cork()
          eofThenStderr(c, idOf(accept()))
          _sock.uncork()
        }
      },
    })
    const s = await boot(r.port)
    const k = await openLocal(s)
    const answer = await until('채널 요청', () => confirm)
    k.resetAndDestroy()
    await new Promise((ok) => setTimeout(ok, 200))
    answer()
    await new Promise((ok) => setTimeout(ok, 200))
    s.start(2, 'ssh_exec', DF)
    expect((await s.reply(2))['exitCode']).toBe(0)
  })

  it('최대 패킷 0 으로 채널을 열어도 멈추지 않는다', async () => {
    const r = await remote({
      tcpip: (accept, c) => {
        const { _protocol } = innerOf(c)
        const real = _protocol.channelOpenConfirm.bind(_protocol)
        _protocol.channelOpenConfirm = (remoteId, local, window) => real(remoteId, local, window, 0)
        accept()
      },
    })
    const s = await boot(r.port)
    const k = await openLocal(s)
    k.write('hello')
    await until('로컬 연결 끊김', () => k.closed)
    s.start(2, 'ssh_exec', DF)
    expect((await s.reply(2))['exitCode']).toBe(0)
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
    expect((await s.reply(1))['sentinel-ssh/code']).toBe('SSH_CONNECT_FAILED')
    s.start(2, 'ssh_tunnel_open', TUNNEL)
    expect((await s.reply(2))['sentinel-ssh/code']).toBe('SSH_CONNECT_FAILED')
    expect(s.exit()).toBeUndefined()
  })

  /** 압축이 없던 때에도 통과하던 일반 가드다 — 압축이 다시 켜지는 것은 위 시험과 `ssh-client.test.ts` 가 잡는다. */
  it('쓰던 터널의 연결이 갑자기 끊겨도 산다', async () => {
    const r = await remote()
    const s = await boot(r.port)
    const k = await openLocal(s)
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
    expect(await s.reply(2)).toEqual({ tunnelId: id, closed: true, auditIncomplete: true })
    await until('운영자 통보', () => new RegExp(`${String(id)}.*닫혔지만 감사에 남기지 못했다`).test(s.err()))
    expect(s.exit()).toBeUndefined()
  })

  it('상한을 넘는 요청 한 줄은 이유를 말하고, 진행 중이던 명령의 end 를 남긴 뒤 비정상 종료한다', async () => {
    let running = false
    const r = await remote({ exec: () => (running = true) })
    const s = await boot(r.port)
    s.start(1, 'ssh_exec', DF)
    await until('원격 실행', () => running)
    s.p.stdin?.write('x'.repeat(11 * 1024 * 1024))
    expect(await until('종료', () => s.exit())).toBe(1)
    expect(s.err()).toContain('[전송]')
    expect(s.audit().map((a) => a.type)).toEqual(['begin', 'end'])
  })
})

/**
 * **멈추라는 신호가 감사 쓰기를 반으로 자르지 않는다 (B-190).**
 *
 * 기본 처리는 프로세스를 그 자리에서 죽인다. 체인에 줄을 붙이고 앵커를 옮기기 전이면 앵커가 한 줄 뒤처지고,
 * 다음 부팅부터 변조로 읽혀 영영 거부된다. SDK 클라이언트는 닫을 때 서버가 안 끝나면 SIGTERM 을 보내므로
 * 드문 사고가 아니라 평범한 종료다. 신호를 **그 사이에 정확히** 넣는다 — 시간으로 맞추면 대개 빗나간다.
 *
 * Windows 에서는 SIGTERM 이 곧 강제 종료라 처리할 수 없다. 그 복구는 [B-173] 이 갖는다.
 */
describe.skipIf(process.platform === 'win32')('멈추라는 신호가 감사를 반으로 자르지 않는다 (B-190)', () => {
  it.each([
    ['SIGTERM', 143],
    ['SIGINT', 130],
    ['SIGHUP', 129],
  ])('%s 이 줄과 앵커 사이에 와도 다음 부팅이 된다', async (signal, code) => {
    const r = await remote()
    const s = await boot(r.port, {
      preload: `
        import fs from 'node:fs'
        import { syncBuiltinESMExports } from 'node:module'
        const real = fs.writeSync
        fs.writeSync = (fd, data, ...rest) => {
          const n = real(fd, data, ...rest)
          if (String(data).includes('"type":"begin"')) process.kill(process.pid, '${signal}')
          return n
        }
        syncBuiltinESMExports()
      `,
    })
    s.start(1, 'ssh_exec', DF)
    expect(await until('종료', () => s.exit() ?? undefined)).toBe(code)
    // 신호가 실제로 그 자리에 왔다는 증거다. 줄이 없으면 이 시험은 아무것도 재지 않았다.
    // 신호 뒤에도 하던 명령의 결말은 남는다(B-174).
    expect(s.audit().map((a) => a.type)).toEqual(['begin', 'end'])

    const again = await boot(r.port, { dir: s.dir })
    again.start(1, 'ssh_exec', DF)
    expect((await again.reply(1))['exitCode']).toBe(0)
  })
})

/** SDK 의 진입점은 이 실패를 삼킨다. 진입점이 기다리지 않으면 아무도 못 듣는 서버가 뜬 것으로 남는다(불변조건 9 · B-164). */
/**
 * **결정이다 (B-165 · 소유자 2026-12-28).** 모르는 자리에서 난 예외로 죽을 때 결말을 대신 적지 않는다 — 명령이 어떻게 끝났는지
 * 모르므로 적으면 지어낸 기록이다. 시작만 남은 것이 "모른다" 는 뜻이다.
 */
describe('모르는 오류로 죽으면 결말을 지어내지 않는다 (B-165)', () => {
  it.each([
    ['던진 예외', "throw new Error('lab-crash')"],
    ['받지 않은 거부', "void Promise.reject(new Error('lab-crash'))"],
  ])('%s — 1 로 끝나고 begin 과 tunnel.open 만 남으며, 다음 서버가 뜬다', async (_, crash) => {
    const r = await remote({ exec: () => undefined })
    const s = await boot(r.port, { preload: whenFile('crash', crash) })
    await openLocal(s)
    s.start(1, 'ssh_exec', DF)
    await until('begin', () => s.audit().some((a) => a.type === 'begin'))
    writeFileSync(path.join(s.dir, 'crash'), '')
    expect(await until('종료', () => s.exit())).toBe(1)
    expect(s.err()).toContain('lab-crash')
    const types = s.audit().map((a) => a.type)
    expect(types).toEqual(expect.arrayContaining(['begin', 'tunnel.open']))
    expect(types.filter((t) => t === 'end' || t === 'tunnel.close')).toEqual([])

    rmSync(path.join(s.dir, 'crash'))
    const next = await boot(r.port, { dir: s.dir })
    expect(next.exit()).toBeUndefined()
    expect(next.audit().map((a) => a.type).filter((t) => t === 'end' || t === 'tunnel.close')).toEqual([])
  })
})

describe('전송이 시작하지 못하면 부팅 실패다', () => {
  it('까닭을 말하고 1 로 끝난다', async () => {
    const preload = `
      const on = process.stdin.on
      process.stdin.on = function (name, f) {
        if (name === 'data') throw new Error('stdin 을 못 잡았다')
        return on.call(this, name, f)
      }
    `
    await expect(boot(1, { preload })).rejects.toThrow(/exit=1\n[\s\S]*부팅 실패[\s\S]*stdin 을 못 잡았다/)
  })
})

/** 클라이언트가 떠나거나 멈추라고 하면 하던 일의 결말을 남기고 끝난다 (B-174). */
describe('끝날 때 닫고 기록한다 (B-174)', () => {
  it('stdin 이 닫히면 열린 터널을 닫고 기록한 뒤 0 으로 끝난다', async () => {
    const r = await remote()
    const s = await boot(r.port)
    await openLocal(s)
    s.p.stdin?.end()
    expect(await until('종료', () => s.exit() ?? undefined)).toBe(0)
    expect(s.audit().at(-1)).toMatchObject({ type: 'tunnel.close', reason: 'shutdown' })
  })

  /** 앞 명령의 취소 손잡이를 잃으면 클라이언트가 떠나도 명령의 시한(60초)까지 프로세스가 남는다(B-185). */
  it('도는 명령의 id 를 다시 써도 거절되고, 떠나면 앞의 명령이 바로 끝난다', async () => {
    let runs = 0
    const r = await remote({ exec: () => (runs += 1) })
    const s = await boot(r.port)
    s.start(1, 'ssh_exec', DF)
    await until('원격 실행', () => runs === 1)
    s.start(1, 'ssh_exec', DF)
    await s.reply(1)
    s.p.stdin?.end()
    expect(await until('종료', () => s.exit() ?? undefined)).toBe(0)
    expect(runs).toBe(1)
    expect(s.audit()).toMatchObject([{ type: 'begin' }, { type: 'end', error: 'ABORTED' }])
  })

  /** 진입점은 한 덩이를 메시지마다 쉬어 가며 넘긴다. 취소가 `begin` 뒤에 올 수는 있어도 원격보다 늦으면 안 된다(B-164). */
  it('한 덩이로 온 명령과 취소 사이에 다른 요청이 많이 끼어도 원격에는 닿지 않고 ABORTED 가 남는다', async () => {
    let runs = 0
    const r = await remote({ exec: () => (runs += 1) })
    const s = await boot(r.port)
    const lines = [
      { id: 1, method: 'tools/call', params: { name: 'ssh_exec', arguments: DF } },
      ...Array.from({ length: 40 }, (_, n) => ({ id: 100 + n, method: 'ping' })),
      { method: 'notifications/cancelled', params: { requestId: 1 } },
    ]
    s.p.stdin?.write(lines.map((m) => `${JSON.stringify({ jsonrpc: '2.0', ...m })}\n`).join(''))
    // 연결을 닫기 전에 본다 — 닫아도 중단되므로 취소가 한 일인지 가릴 수 없다.
    await until('취소의 기록', () => existsSync(s.auditFile) && readFileSync(s.auditFile, 'utf8').includes('ABORTED'))
    s.p.stdin?.end()
    expect(await until('종료', () => s.exit() ?? undefined)).toBe(0)
    expect(runs).toBe(0)
  })

  it.each(['destroy', 'end', 'resetAndDestroy'] as const)('떠난 순간 원격이 바로 끊어도(%s) 하던 명령의 end 가 남는다', async (how) => {
    let conn: Connection | undefined
    const r = await remote({ exec: (_ch, c) => (conn = c) })
    const s = await boot(r.port)
    s.start(1, 'ssh_exec', DF)
    const c = await until('원격 실행', () => conn)
    // 원격의 수락이 닿아 채널이 선 뒤여야 한다 — 그 전이면 연결째 끊겨 다른 길을 탄다.
    await new Promise((ok) => setTimeout(ok, 200))
    s.p.stdin?.end()
    // 우리 쪽의 채널 닫기가 닿은 뒤에 끊는다.
    await new Promise((ok) => innerOf(c)._sock.once('data', ok))
    innerOf(c)._sock[how]()
    expect(await until('종료', () => s.exit() ?? undefined)).toBe(0)
    expect(s.audit().map((a) => a.type)).toEqual(['begin', 'end'])
  })

  it.skipIf(process.platform === 'win32').each([
    ['SIGTERM', 143],
    ['SIGINT', 130],
  ] as const)('%s 이 와도 하던 명령의 end 와 터널의 닫힘이 남는다', async (signal, code) => {
    let running = false
    const r = await remote({ exec: () => (running = true) })
    const s = await boot(r.port)
    await openLocal(s)
    s.start(2, 'ssh_exec', DF)
    await until('원격 실행', () => running)
    s.p.kill(signal)
    expect(await until('종료', () => s.exit() ?? undefined)).toBe(code)
    const types = s.audit().map((a) => a.type)
    expect(types).toEqual(expect.arrayContaining(['tunnel.close', 'begin', 'end']))
  })

  /** 터널의 기록이 감사 잠금을 기다려도, 그 시간이 하던 명령의 몫을 먹지 않는다(라운드135). */
  it.skipIf(process.platform === 'win32')('터널 기록이 느려도 하던 명령의 end 가 남는다', async () => {
    let conn: Connection | undefined
    const r = await remote({ exec: (_ch, c) => (conn = c) })
    const s = await boot(r.port, {
      preload: `
        import fs from 'node:fs'
        import { syncBuiltinESMExports } from 'node:module'
        const real = fs.writeSync
        fs.writeSync = (fd, data, ...rest) => {
          if (String(data).includes('"type":"tunnel.close"')) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 800)
          return real(fd, data, ...rest)
        }
        syncBuiltinESMExports()
      `,
    })
    await openLocal(s)
    s.start(2, 'ssh_exec', DF)
    innerOf(await until('원격 실행', () => conn))._sock.pause()
    await new Promise((ok) => setTimeout(ok, 200))
    s.p.kill('SIGTERM')
    expect(await until('종료', () => s.exit() ?? undefined)).toBe(143)
    expect(s.audit().map((a) => a.type)).toEqual(expect.arrayContaining(['tunnel.close', 'end']))
  })

  /**
   * 정리의 상한이 `SHUTDOWN_MS` 보다 길면 프로세스가 먼저 끝나 `transfer.begin` 만 남는다. ssh2 서버는 `posix-rename` 을 광고하지
   * 못하므로 자식 안에서 넣고, Windows 에서도 돌게 처리기를 그 안에서 부른다 — 진짜 신호는 위의 시험들이 본다.
   */
  it.each([
    ['쓰는', 'WRITE', { outcome: 'failed', stage: 'write' }],
    ['이름을 바꾸는', 'EXTENDED', { outcome: 'unknown', stage: 'rename' }],
  ] as const)('답 없는 원격에 파일을 올려 %s 중에 멈춰도 결말과 남은 이름이 감사에 남는다', async (_n, op, ending) => {
    const box = await startLoopbackSshd(HOST_KEY.private, { '/srv': dir(), '/srv/app': dir(), '/srv/app/a.txt': file('old') })
    cleanups.push(() => box.close(), () => void box.conn?.end())
    for (const muted of [op, 'REMOVE']) box.mute.add(muted)
    const work = realpathSync.native(mkdtempSync(path.join(tmpdir(), 'sentinel-survival-up-')))
    cleanups.push(() => rmSync(work, { recursive: true, force: true }))
    writeFileSync(path.join(work, 'a.txt'), 'new')
    const s = await boot(box.port, {
      config: { transfer: { localRoot: work, remoteRoots: ['/srv/app'] } },
      preload: `
        import { createRequire } from 'node:module'
        const { Client } = createRequire(${JSON.stringify(CLI)})('ssh2')
        const open = Client.prototype.sftp
        Client.prototype.sftp = function (cb) {
          return open.call(this, (e, s) => {
            if (!e) s._extensions = { 'posix-rename@openssh.com': '1' }
            cb(e, s)
          })
        }
        ${whenFile('stop', "process.emit('SIGTERM')")}
      `,
    })
    s.start(1, 'ssh_upload', { host: 'box', localPath: 'a.txt', remotePath: '/srv/app/a.txt' })
    await until('원격의 요청', () => box.ops.some((o) => o.startsWith(op)))
    writeFileSync(path.join(s.dir, 'stop'), '')
    expect(await until('종료', () => s.exit() ?? undefined)).toBe(143)
    expect(s.audit()).toEqual([
      expect.objectContaining({ type: 'transfer.begin' }),
      expect.objectContaining({ type: 'transfer.end', error: 'ABORTED', tempLeft: expect.stringMatching(/^\/srv\/app\/\.sentinel-[0-9a-f]{32}\.tmp$/) as string, ...ending }),
    ])
  })

  /** 닫기에 답하지 않는 원격 — 연결이 스스로 풀리는 데 오래 걸린다. */
  it.skipIf(process.platform === 'win32').each([
    ['신호 하나면 기록을 남기고 시한 안에 끝난다', 1, 900, 3_000, ['begin', 'end']],
    ['두 번째 신호는 기다리지 않는다', 2, 0, 800, ['begin']],
  ] as const)('답 없는 원격 — %s', async (_n, signals, min, max, types) => {
    let conn: Connection | undefined
    const r = await remote({ exec: (_ch, c) => (conn = c) })
    const s = await boot(r.port)
    s.start(1, 'ssh_exec', DF)
    innerOf(await until('원격 실행', () => conn))._sock.pause()
    await new Promise((ok) => setTimeout(ok, 200))
    const at = Date.now()
    for (let i = 0; i < signals; i += 1) {
      s.p.kill('SIGTERM')
      await new Promise((ok) => setTimeout(ok, 50))
    }
    expect(await until('종료', () => s.exit() ?? undefined)).toBe(143)
    const took = Date.now() - at
    expect(took).toBeGreaterThan(min)
    expect(took).toBeLessThan(max)
    expect(s.audit().map((a) => a.type)).toEqual(types)
  })
})

/**
 * **두 판의 승인 (B-164).** 유닛은 부팅이 조립한 서버를 프로세스 안에서 몬다. 여기서는 실물 CLI 가 표준 입력으로 받은 줄과 원격이 받은 명령,
 * 디스크의 감사를 본다. 탐침 뒤에 옛 판을 고르는 순서는 `cli-smoke.test.ts` 가 잰다.
 */
describe('실물 CLI 에서 두 판의 승인 (B-164)', () => {
  type Server = Awaited<ReturnType<typeof boot>>
  const ID = { host: 'box', argv: ['id'] }
  /** 물었어야 한다. 답을 실어 보낼 때 쓸 표를 준다. */
  const ticketOf = async (s: Server, id: number): Promise<string> => {
    const ticket = (await s.answer(id)).result?.requestState
    if (ticket === undefined) throw new Error(`묻지 않았다: ${JSON.stringify(await s.answer(id))}`)
    return ticket
  }
  /** 판마다 툴을 부르는 법과 물은 것을 아는 법. */
  const ERAS = [
    ['2025 판', { hold: true }, (s: Server, id: number, args: object) => s.start(id, 'ssh_exec', { ...args }), (s: Server) => until('질문', () => s.asked() === 1)],
    ['새 판', { modern: true }, (s: Server, id: number, args: object) => s.raw(callLine(id, 'ssh_exec', args)), (s: Server) => ticketOf(s, 1)],
  ] as const

  it.each([
    ['탐침 없이 바로', false],
    ['discover 를 먼저 보내고', true],
  ])('새 판 — %s 부른 명령을 묻고, 답을 받아 한 번만 돌린다', async (_n, probe) => {
    const ran: string[] = []
    const r = await remote({
      exec: (ch, _c, command) => {
        ran.push(command)
        ch.exit(0)
        ch.end()
      },
    })
    const s = await boot(r.port, { modern: true })
    if (probe) {
      s.send({ id: 'probe', method: 'server/discover', params: { _meta: envelope() } })
      expect((await s.answer('probe')).result).toMatchObject({ supportedVersions: ['2026-07-28'] })
    }
    s.raw(callLine(1, 'ssh_exec', ID))
    const ticket = await ticketOf(s, 1)
    expect((await s.answer(1)).result?.inputRequests?.approval?.params.message).toMatch(/까지 유효하다/)
    expect([ran, s.audit()]).toEqual([[], []])

    s.raw(callLine(2, 'ssh_exec', ID, { extra: back(ticket, YES) }))
    expect((await s.reply(2))['exitCode']).toBe(0)
    s.raw(callLine(3, 'ssh_exec', ID, { extra: back(ticket, YES) }))
    expect((await s.reply(3))['sentinel-ssh/code']).toBe('APPROVAL_UNAVAILABLE')
    expect(ran).toEqual(["'id'"])
    expect(s.audit()).toMatchObject([{ type: 'begin' }, { type: 'end' }, { type: 'security', detail: { op: 'approval.answer', approval: 'used' } }])
    expect(readFileSync(s.auditFile, 'utf8') + s.err(), '표는 어디에도 적지 않는다').not.toContain(ticket)
    s.p.stdin?.end()
    expect(await until('종료', () => s.exit() ?? undefined)).toBe(0)
  })

  /** 새 판에서 기다리는 것은 요청이 아니라 전송을 닫는 것으로는 안 끊긴다. 옛 판에도 이 시험이 없었다. */
  describe.each(ERAS)('%s — 하나는 승인을 기다리고 하나는 도는 중에 끝나도', (_n, over, call, asked) => {
    it.each([
      ['stdin 이 닫히면', (s: Server): void => void s.p.stdin?.end(), 0],
      ['SIGTERM 이 오면', (s: Server): void => writeFileSync(path.join(s.dir, 'stop'), ''), 143],
    ] as const)('%s 둘 다 ABORTED 로 남고 정해진 코드로 끝난다', async (_how, leave, code) => {
      const ran: string[] = []
      const r = await remote({ exec: (_ch, _c, command) => ran.push(command) })
      const s = await boot(r.port, { ...over, preload: whenFile('stop', "process.emit('SIGTERM')") })
      call(s, 1, ID)
      await asked(s)
      call(s, 2, DF)
      await until('원격 실행', () => ran.length === 1)
      leave(s)
      expect(await until('종료', () => s.exit() ?? undefined)).toBe(code)
      expect(ran).toEqual(["'df' '-h'"])
      const audit = s.audit()
      expect(audit.map((a) => a.type).sort()).toEqual(['begin', 'end', 'security'])
      expect(audit).toEqual(expect.arrayContaining([
        expect.objectContaining({ type: 'end', error: 'ABORTED' }),
        expect.objectContaining({ type: 'security', code: 'ABORTED' }),
      ]))
    })
  })

  /** SDK 의 클라이언트는 판을 알아보는 탐침을 딴 프로세스로 띄운다. */
  it('같은 상태 디렉터리로 두 프로세스가 두 판으로 동시에 돌아도 감사가 이어진다', async () => {
    let ran = 0
    const r = await remote({
      exec: (ch) => {
        ran += 1
        ch.exit(0)
        ch.end()
      },
    })
    const a = await boot(r.port, { modern: true })
    const b = await boot(r.port, { dir: a.dir })
    const each = [0, 1, 2, 3]
    await Promise.all(each.flatMap((n) => [
      (async () => {
        a.raw(callLine(10 + n, 'ssh_exec', ID))
        a.raw(callLine(20 + n, 'ssh_exec', ID, { extra: back(await ticketOf(a, 10 + n), YES) }))
        expect((await a.reply(20 + n))['exitCode']).toBe(0)
      })(),
      (async () => {
        b.start(10 + n, 'ssh_exec', ID)
        expect((await b.reply(10 + n))['exitCode']).toBe(0)
      })(),
    ]))
    for (const s of [a, b]) {
      s.p.stdin?.end()
      expect(await until('종료', () => s.exit() ?? undefined)).toBe(0)
    }
    expect(ran).toBe(8)
    expect(a.audit().map((x) => x.type).sort()).toEqual([...Array<string>(8).fill('begin'), ...Array<string>(8).fill('end')])
    const verify = spawnSync(process.execPath, [CLI, 'audit', 'verify'], {
      env: { ...process.env, SENTINEL_SSH_CONFIG: path.join(a.dir, 'config.json'), HOME: a.dir, USERPROFILE: a.dir }, encoding: 'utf8',
    })
    expect([verify.status, verify.stderr]).toEqual([0, expect.stringContaining('처음부터 앵커까지 이어진다')])
  })

  /** 이 판에는 화면을 버렸다고 알릴 의무가 없다. 자리를 비우는 것은 시한뿐이다. */
  it('새 판 — 버려진 업로드 화면 둘이 전송을 막고, 시한이 지나면 다시 묻는다', async () => {
    const r = await remote()
    const work = realpathSync.native(mkdtempSync(path.join(tmpdir(), 'sentinel-abandoned-')))
    cleanups.push(() => rmSync(work, { recursive: true, force: true }))
    writeFileSync(path.join(work, 'a.txt'), 'new')
    const s = await boot(r.port, {
      modern: true,
      config: { transfer: { localRoot: work, remoteRoots: ['/srv'] } },
      preload: `
        const kept = new Map()
        const [set, clear] = [globalThis.setTimeout, globalThis.clearTimeout]
        globalThis.setTimeout = (f, ms, ...rest) => {
          const t = set(f, ms, ...rest)
          if (ms === 5 * 60_000) kept.set(t, f)
          return t
        }
        globalThis.clearTimeout = (t) => {
          kept.delete(t)
          clear(t)
        }
        ${whenFile('late', 'for (const [t, f] of [...kept]) { clearTimeout(t); f() }')}
      `,
    })
    const upload = (id: number, o?: Parameters<typeof callLine>[3]): void =>
      s.raw(callLine(id, 'ssh_upload', { host: 'box', localPath: 'a.txt', remotePath: '/srv/a.txt' }, o))
    upload(1)
    upload(2)
    const ticket = await ticketOf(s, 1)
    await ticketOf(s, 2)
    upload(3)
    expect(codeOf(await s.answer(3))).toBe('TOO_MANY_IN_FLIGHT')

    writeFileSync(path.join(s.dir, 'late'), '')
    const ends = (): Audit[] => s.audit().filter((a) => a['code'] === 'APPROVAL_UNAVAILABLE')
    await until('만료의 기록', () => ends().length === 2)
    upload(4)
    await ticketOf(s, 4)
    upload(5, { extra: back(ticket, YES) })
    expect(textOf(await s.answer(5))).toMatch(/5분 안에 오지 않았다/)
    expect(ends()).toMatchObject(Array(3).fill({ detail: { approval: 'timeout' } }))
    expect(r.clients, '원격에는 아무것도 가지 않았다').toEqual([])
  })
})
