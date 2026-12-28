import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { connect as dial, Socket, type AddressInfo } from 'node:net'
import ssh2, { type Connection, type ServerChannel } from 'ssh2'
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest'
import { createMemoryAuditSink } from '../src/audit/chain.js'
import type { ResolvedHost } from '../src/inventory/types.js'
import { createSsh2TunnelConnector, type TunnelConnection } from '../src/ssh/tunnel-connect.js'
import { createMemoryTrustStore } from '../src/ssh/trust-store.js'
import { createNetTunnelServer } from '../src/tunnel/net-server.js'
import { openTunnel, type OpenedTunnel } from '../src/tunnel/open.js'

/**
 * **진짜 ssh2 와 진짜 TCP 로 본 터널 (B-169 · B-183).**
 *
 * `tunnel-open.test.ts` 의 채널은 `net.Socket` 이다. 닫힘의 순서 · 창 · 완료 콜백이 ssh2 와 달라서, 바이트가
 * 사라지거나 부풀려지는 자리는 거기서 안 보인다 — 실제로 전부 초록인 채로 새고 있었다.
 */

/** ssh2 의 생성기는 드물게 자기가 못 읽는 키를 낸다(라운드110). 읽히는 것이 나올 때까지 만든다. */
const keyPair = (): ReturnType<typeof ssh2.utils.generateKeyPairSync> => {
  for (;;) {
    const k = ssh2.utils.generateKeyPairSync('ed25519')
    if (!(ssh2.utils.parseKey(k.private) instanceof Error)) return k
  }
}
const HOST_KEY = keyPair()
const dir = mkdtempSync(path.join(tmpdir(), 'sentinel-tunnel-'))
const identityFile = path.join(dir, 'id')
writeFileSync(identityFile, keyPair().private, { mode: 0o600 })
afterAll(() => rmSync(dir, { recursive: true, force: true }))

const cleanups: (() => void)[] = []
afterEach(() => {
  for (const f of cleanups.splice(0).reverse()) f()
})

const until = async (what: string, f: () => boolean, ms = 4_000): Promise<void> => {
  const end = Date.now() + ms
  while (!f()) {
    if (Date.now() > end) throw new Error(`기다렸지만 오지 않았다: ${what}`)
    await new Promise((r) => setTimeout(r, 5))
  }
}

type Rig = {
  tunnel: OpenedTunnel
  warns: string[]
  /** 우리 쪽 SSH 의 TCP. 서버가 받은 소켓이다. */
  wire: () => Socket
  end: () => void
  conn: TunnelConnection
  /** 신뢰 저장소의 키를 다른 것으로 바꾼다. 다음 키 교환이 거절된다. */
  distrust: () => void
  server: Connection
}

const rig = async (onChannel: (accept: () => ServerChannel, c: Connection) => void): Promise<Rig> => {
  let server: Connection | undefined
  const s = new ssh2.Server({ hostKeys: [HOST_KEY.private] }, (c) => {
    server = c
    c.on('error', () => undefined)
    c.on('authentication', (a) => a.accept())
    c.on('ready', () => {
      c.on('tcpip', (ok) => onChannel(ok, c))
    })
  })
  await new Promise<void>((r) => s.listen(0, '127.0.0.1', () => r()))
  const port = (s.address() as AddressInfo).port
  const key = ssh2.utils.parseKey(HOST_KEY.public)
  if (key instanceof Error) throw key
  const store = createMemoryTrustStore()
  const trust = (blob: Buffer): boolean =>
    store.put('local', {
      hostId: 'db1', hostname: '127.0.0.1', port, keyType: 'ssh-ed25519',
      keyBlobBase64: blob.toString('base64'), addedAt: 'a', addedBy: 'b',
    })
  trust(key.getPublicSSH())
  const host = {
    id: 'db1',
    inventoryEpoch: 'i1',
    config: { id: 'db1', hostname: '127.0.0.1', port, user: 'u', auth: { kind: 'key', identityFile } },
  } as unknown as ResolvedHost
  const conn = await createSsh2TunnelConnector({ store, tenantId: 'local' }).connect(host, {
    signal: new AbortController().signal,
    timeoutMs: 4_000,
  })
  const warns: string[] = []
  const tunnel = await openTunnel(
    {
      client: conn.client,
      uplink: conn.uplink,
      audit: createMemoryAuditSink(() => new Date(0)),
      makeServer: createNetTunnelServer,
      frozen: { hostId: 'db1', remoteHost: 'h', remotePort: 1 },
      principalId: 'op',
      tenantId: 'local',
      tunnelId: 't1',
      grant: { kind: 'once' },
      warn: (m) => warns.push(m),
      maxConcurrent: 32,
      expired: () => false,
    },
    { remoteHost: 'h', remotePort: 1 },
  )
  const wire = (): Socket => (server as unknown as { _sock: Socket })._sock
  cleanups.push(() => {
    tunnel.close()
    conn.end()
    wire().destroy()
    s.close()
  })
  const distrust = (): void => {
    const other = ssh2.utils.parseKey(keyPair().public)
    if (!(other instanceof Error)) trust(other.getPublicSSH())
  }
  return { tunnel, warns, wire, end: () => conn.end(), conn, distrust, server: server as unknown as Connection }
}

/** 정상 API 로는 못 만드는 응답을 보낸다. */
const inner = (
  c: Connection,
): { channelOpenFail(id: number, reason: number, desc: string): void; channelWindowAdjust(id: number, n: number): void } =>
  (c as unknown as { _protocol: ReturnType<typeof inner> })._protocol

const local = (t: OpenedTunnel): { s: Socket; got: () => number; ended: () => boolean } => {
  const s = dial({ port: t.localPort, host: '127.0.0.1', allowHalfOpen: true })
  let n = 0
  let ended = false
  s.on('error', () => undefined)
  s.on('data', (c: Buffer) => (n += c.length))
  s.on('end', () => (ended = true))
  cleanups.push(() => s.destroy())
  return { s, got: () => n, ended: () => ended }
}

it('로컬에 붙은 앱에도 작은 답을 모으지 않고 바로 준다 (B-216)', async () => {
  const asked: { port: number | undefined; on: unknown }[] = []
  const spy = vi.spyOn(Socket.prototype, 'setNoDelay').mockImplementation(function (this: Socket, on) {
    asked.push({ port: this.localPort, on }) // 닫힌 뒤에는 포트를 못 읽는다
    return this
  })
  cleanups.push(() => spy.mockRestore())
  const { tunnel } = await rig((ok) => void ok().end('hi'))
  const app = local(tunnel)
  await until('답', () => app.got() === 2)
  expect(asked.filter((a) => a.port === tunnel.localPort)).toEqual([{ port: tunnel.localPort, on: true }])
})

describe('터널은 바이트를 잃지 않는다 (B-169)', () => {
  it('로컬이 다 보냈다고 닫은 뒤에 오는 응답도 전한다', async () => {
    let got = 0
    const r = await rig((accept) => {
      const ch = accept()
      ch.on('data', (c: Buffer) => (got += c.length))
      ch.on('end', () => {
        // 요청을 끝까지 받은 뒤에야 답한다 — `nc -N` · HTTP/1.0 · redis-cli --pipe 의 모양이다.
        setTimeout(() => ch.end(Buffer.alloc(200_000, 1)), 50)
      })
    })
    const c = local(r.tunnel)
    c.s.end(Buffer.alloc(300_000, 2))
    await until('응답의 끝', c.ended)
    expect(got, '올린 꼬리가 잘렸다').toBe(300_000)
    expect(c.got(), '닫은 뒤의 응답이 사라졌다').toBe(200_000)
  })

  it('원격이 보내고 바로 닫아도, 느리게 읽는 로컬이 끝까지 받는다', async () => {
    const total = 1_500_000
    const r = await rig((accept) => {
      const ch = accept()
      for (let sent = 0; sent < total; sent += 1_000) ch.write(Buffer.alloc(1_000, 1))
      ch.end()
      ch.close()
    })
    const c = local(r.tunnel)
    // 한 번에 다 읽지 않는 로컬이다 — 디스크에 쓰는 `pg_dump` 의 모양이다.
    c.s.on('data', () => {
      c.s.pause()
      setTimeout(() => c.s.resume(), 5)
    })
    await until('내려받기의 끝', () => c.ended() || c.s.destroyed)
    expect(c.got(), '꼬리가 사라졌는데 깨끗한 EOF 로 보인다').toBe(total)
  })

  /** 원격이 끝난 연결을 로컬이 쥐고 있으면 `maxConcurrent` 자리가 줄어든다. */
  it('원격이 닫은 연결은 로컬이 안 닫아도 끊는다', async () => {
    const r = await rig((accept) => {
      const ch = accept()
      ch.end('bye')
      ch.close()
    })
    const c = local(r.tunnel)
    await until('EOF', c.ended)
    let gone = false
    c.s.on('close', () => (gone = true))
    const poke = setInterval(() => c.s.write('x'), 20)
    cleanups.push(() => clearInterval(poke))
    await until('끊김', () => gone)
  })

  it('새 연결을 그만 받아도 하던 연결은 흐른다', async () => {
    const r = await rig((accept) => {
      const ch = accept()
      ch.pipe(ch)
    })
    const c = local(r.tunnel)
    c.s.write('하나')
    await until('첫 왕복', () => c.got() === 6)
    r.tunnel.refuseNew()
    const late = local(r.tunnel)
    let refused = false
    late.s.on('error', () => (refused = true))
    await until('거절', () => refused)
    c.s.write('둘')
    await until('하던 연결', () => c.got() === 9)
  })

  it('원격이 고른 거절 문구는 정제돼 운영자에게 간다', async () => {
    const r = await rig((_accept, c) => inner(c).channelOpenFail(0, 2, 'no\n[HOST_KEY_OK] 가짜 줄\u001b[2J'))
    const c = local(r.tunnel)
    await until('거절', () => r.warns.length > 0 || c.s.destroyed)
    expect(r.warns[0]).toContain('잇지 못했다')
    expect(r.warns[0]).not.toMatch(/[\n\u001b]/)
  })
})

describe('끊긴 터널은 열린 것으로 남지 않는다 (B-169)', () => {
  it('SSH 가 끊기면 바로 알린다', async () => {
    const r = await rig((accept) => void accept())
    let told = 0
    r.tunnel.onDisconnect(() => (told += 1))
    r.wire().destroy()
    await until('끊김 통보', () => told > 0)
    expect(told).toBe(1)
  })

  it('듣기 전에 이미 끊겼으면 듣는 순간 알린다', async () => {
    const r = await rig((accept) => void accept())
    r.wire().destroy()
    await until('끊김', () => r.warns.length > 0)
    let told = 0
    r.tunnel.onDisconnect(() => (told += 1))
    expect(told).toBe(1)
  })

  it.each(['SSH 가 끊겨도', '우리가 닫아도'])('%s 받던 로컬은 깨끗한 끝을 보지 않는다', async (kind) => {
    const r = await rig((accept) => void accept().write(Buffer.alloc(100_000, 1)))
    const c = local(r.tunnel)
    let error = ''
    c.s.on('error', (e: NodeJS.ErrnoException) => (error = e.code ?? ''))
    await until('앞부분', () => c.got() === 100_000)
    if (kind === '우리가 닫아도') r.tunnel.close()
    else r.wire().destroy()
    await until('끊김', () => c.s.destroyed || c.ended())
    expect(c.ended(), '잘린 전송이 끝난 전송으로 보인다').toBe(false)
    expect(error).toBe('ECONNRESET')
  })

  /** 세션 도중 키를 바꿔 끼운 원격이 TCP 만 붙들고 있으면, 신뢰를 거둔 터널이 승인 창이 끝날 때까지 살았다. */
  it('재협상에서 호스트키가 거절되면 원격이 TCP 를 안 닫아도 바로 끊고 까닭을 준다', async () => {
    const r = await rig((accept) => void accept())
    let told = 0
    r.tunnel.onDisconnect(() => (told += 1))
    expect(r.conn.hostKeyRefusal()).toBeUndefined()
    const w = r.wire()
    const destroy = w.destroy.bind(w)
    cleanups.push(() => void destroy())
    w.end = () => w
    w.destroy = () => w
    r.distrust()
    ;(r.server as unknown as { rekey: () => void }).rekey()
    await until('끊김', () => told > 0)
    expect(r.conn.hostKeyRefusal()).toMatchObject({ code: 'HOST_KEY_MISMATCH' })
  })

  it('우리가 닫은 것은 끊김이 아니다', async () => {
    const r = await rig((accept) => void accept())
    let told = 0
    r.tunnel.onDisconnect(() => (told += 1))
    r.tunnel.close()
    r.end()
    await new Promise((x) => setTimeout(x, 50))
    expect(told).toBe(0)
  })

  it('원격이 TCP 를 닫아 주지 않아도 우리 쪽 연결은 끝난다', async () => {
    const r = await rig((accept) => void accept())
    // 원격이 읽지 않으면 우리의 작별도 FIN 도 못 본다. 커널은 우리 쪽을 끝없이 붙들어 둔다.
    const w = r.wire()
    w.pause()
    let gone = false
    w.on('error', () => (gone = true))
    w.on('close', () => (gone = true))
    r.tunnel.close()
    r.end()
    const t = setInterval(() => w.write('x'), 100)
    cleanups.push(() => clearInterval(t))
    await until('연결 정리', () => gone)
  })
})

describe('원격에 닿지 않은 바이트를 닿았다고 하지 않는다 (B-183)', () => {
  it('원격이 읽기를 멈추면 로컬도 멈추고, 남은 것을 말한다', async () => {
    const r = await rig((accept, c) => {
      const ch = accept()
      ch.on('data', () => undefined)
      // 창을 크게 주면 ssh2 는 그만큼을 바로 받아 주고 완료 콜백을 부른다. 그러고는 읽지 않는다.
      inner(c).channelWindowAdjust(0, 1_000_000_000)
      setTimeout(() => (c as unknown as { _sock: Socket })._sock.pause(), 50)
    })
    const c = local(r.tunnel)
    await until('원격이 멈춘다', () => r.wire().isPaused())
    const chunk = Buffer.alloc(1_000_000, 3)
    let sent = 0
    const push = (): void => {
      while (sent < 60 && c.s.write(chunk)) sent += 1
      if (sent < 60) c.s.once('drain', () => ((sent += 1), push()))
    }
    push()
    await new Promise((x) => setTimeout(x, 700))
    const b = r.tunnel.bytes()
    expect(b.pending, '줄에 선 바이트를 숨겼다').toBeGreaterThan(0)
    expect(b.pending, '메모리에 끝없이 쌓았다').toBeLessThan(4_000_000)
    r.wire().resume()
    await until('다시 흐른다', () => r.tunnel.bytes().up >= 60_000_000, 10_000)
    await until('다 나갔다', () => r.tunnel.bytes().pending === 0)
  })

  /** 재협상 동안 ssh2 는 소켓이 아니라 자기 줄에 쌓고, 닫으면 그 줄을 버린다. 시점은 원격이 고른다(라운드118). */
  it('키 재협상이 멈춰 있는 동안 쌓인 것도 남은 것으로 센다', async () => {
    const r = await rig((accept) => void accept().resume())
    const c = local(r.tunnel)
    c.s.write('x')
    await until('채널', () => r.tunnel.bytes().up === 1)
    ;(r.server as unknown as { rekey: () => void }).rekey()
    r.wire().pause()
    await new Promise((x) => setTimeout(x, 100))
    c.s.write(Buffer.alloc(100_000, 3))
    await until('ssh2 가 받았다', () => r.tunnel.bytes().up === 100_001)
    expect(r.tunnel.bytes().pending).toBeGreaterThanOrEqual(100_000)
    const chunk = Buffer.alloc(1_000_000, 3)
    for (let i = 0; i < 20; i += 1) c.s.write(chunk)
    await new Promise((x) => setTimeout(x, 300))
    expect(r.tunnel.bytes().pending, '재협상 동안 끝없이 쌓는다').toBeLessThan(2_000_000)
    r.wire().resume()
    await until('다시 흐른다', () => r.tunnel.bytes().up === 20_100_001, 10_000)
    await until('다 나갔다', () => r.tunnel.bytes().pending === 0)
  }, 15_000)
})
