import { EventEmitter } from 'node:events'
import { readdirSync, readFileSync } from 'node:fs'
import { createServer, Socket, type AddressInfo } from 'node:net'
import path from 'node:path'
import { PassThrough } from 'node:stream'
import { fileURLToPath } from 'node:url'
import ssh2, { type Algorithms, type ConnectConfig, type NegotiatedAlgorithms } from 'ssh2'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ALGORITHMS, createClient } from '../src/ssh/client.js'
import { connectReason } from '../src/ssh/connect-reason.js'

/**
 * **ssh2 의 안쪽에 기대는 방어를 실물 `Client` 로 잠근다 (B-165 · 라운드110).**
 *
 * 채널은 원격이 여는 순간 생기는데 우리 콜백은 그 뒤에 온다(exec 은 원격이 **응답해야** 온다). 그 사이의
 * 오류는 공개 표면으로는 받을 수 없어 채널 표를 감싼다. ssh2 를 올릴 때 그 표가 바뀌면 여기가 빨강이 된다.
 */

type Table = { _channels: Record<number, unknown>; add(v: unknown): number; update(id: number, ch: unknown): void; get(id: number): unknown }
/** ssh2 의 키 생성기는 가끔 자기가 못 읽는 ed25519 키를 낸다(라운드110) — 읽힐 때까지 만든다. */
const readableKey = (): string => {
  for (;;) {
    const k = ssh2.utils.generateKeyPairSync('ed25519')
    if (!(ssh2.utils.parseKey(k.private) instanceof Error)) return k.private
  }
}
const cleanups: (() => void)[] = []
afterEach(() => {
  for (const f of cleanups.splice(0)) f()
})

const connected = () => {
  const client = createClient()
  client.on('error', () => undefined)
  const destroy = vi.spyOn(client, 'destroy')
  client.connect({ sock: new PassThrough(), username: 'u', algorithms: ALGORITHMS })
  const table = (client as unknown as { _chanMgr: Table })._chanMgr
  cleanups.push(() => {
    table._channels = {} // 가짜 채널을 ssh2 의 정리에 넘기지 않는다
    client.destroy()
  })
  return { client, destroy, table }
}

const channel = (over: { packetSize?: number } = {}) => {
  const pushed: unknown[] = []
  const stream = () =>
    Object.assign(new EventEmitter(), {
      push: (d: unknown) => {
        pushed.push(d)
        return true
      },
    })
  const ch = Object.assign(stream(), {
    stderr: stream(),
    incoming: { window: 100 },
    outgoing: { packetSize: over.packetSize ?? 32768 },
  })
  return { ch, pushed }
}

describe('createClient — 채널이 생기는 순간부터 지킨다 (B-165)', () => {
  it('채널과 stderr 의 오류를 받아 내고, 채널은 표에 그대로 오른다', () => {
    const { table } = connected()
    const { ch } = channel()
    const id = table.add(() => undefined)
    table.update(id, ch)
    expect(table.get(id)).toBe(ch)
    expect(() => ch.emit('error', new Error('x'))).not.toThrow()
    expect(() => ch.stderr.emit('error', new Error('x'))).not.toThrow()
  })

  it.each([0, -1, Number.NaN])('최대 패킷이 %s 인 채널은 올리지 않는다 — ssh2 의 쓰기가 무한히 돈다', (packetSize) => {
    const { table } = connected()
    const { ch } = channel({ packetSize })
    const opening = (): undefined => undefined
    const id = table.add(opening)
    expect(() => table.update(id, ch)).toThrow()
    expect(table.get(id)).toBe(opening)
  })

  it('창을 넘겨 보내면 담지 않고 연결을 끊는다 — 안 그러면 메모리가 끝없이 는다', () => {
    const { table, destroy } = connected()
    const { ch, pushed } = channel()
    table.update(table.add(() => undefined), ch)
    ch.push('a')
    ch.stderr.push('b')
    ch.incoming.window = 0 // 딱 맞게 채운 것은 정상이다
    ch.push('c')
    expect(pushed).toEqual(['a', 'b', 'c'])
    expect(destroy).not.toHaveBeenCalled()
    ch.incoming.window = -1
    ch.push('d')
    ch.stderr.push('e')
    expect(pushed).toEqual(['a', 'b', 'c'])
    expect(destroy).toHaveBeenCalled()
    table._channels = {}
  })

  it('채널 표가 없으면 연결을 거부한다 — 방어가 조용히 사라지지 않는다', () => {
    const client = createClient()
    client.on('error', () => undefined)
    Object.defineProperty(client, '_chanMgr', { get: () => ({ cleanup: () => undefined }), set: () => undefined })
    expect(() => client.connect({ sock: new PassThrough(), username: 'u' })).toThrow(/채널 표/)
  })
})

describe('ALGORITHMS — 실제로 나가는 제안 (B-165 · B-213)', () => {
  /** 우리가 보낸 KEXINIT 의 목록 열 개를 그대로 읽는다(RFC 4253 §7.1). 첫 협상은 평문이다. */
  const offered = (): Promise<string[][]> =>
    new Promise((resolve) => {
      const s = createServer((c) => {
        let buf = Buffer.alloc(0)
        c.on('error', () => undefined)
        c.on('data', (d: Buffer) => {
          buf = Buffer.concat([buf, d])
          const at = buf.indexOf('\r\n') + 2
          if (at < 2 || buf.length < at + 4 || buf.length < at + 4 + buf.readUInt32BE(at)) return
          let p = at + 4 + 1 + 1 + 16 // 길이 · 덧댐의 길이 · 메시지 번호 · 쿠키
          resolve(
            Array.from({ length: 10 }, () => {
              const end = p + 4 + buf.readUInt32BE(p)
              const names = buf.toString('latin1', p + 4, end)
              p = end
              return names === '' ? [] : names.split(',')
            }),
          )
        })
        c.write('SSH-2.0-probe\r\n')
      })
      cleanups.push(() => void s.close())
      s.listen(0, '127.0.0.1', () => void dial((s.address() as AddressInfo).port))
    })

  const dial = (port: number, over: Partial<ConnectConfig> = {}) => {
    const client = createClient()
    client.on('error', () => undefined)
    cleanups.push(() => void client.destroy())
    client.connect({ host: '127.0.0.1', port, username: 'u', algorithms: ALGORITHMS, ...over })
    return client
  }

  /**
   * **빠진 것만 보지 않고 전부를 적는다.** ssh2 를 올리면 기본 목록이 조용히 바뀐다 — 약한 것이 더해져도, 있던 것이 빠져 옛 서버에
   * 못 붙게 되어도 여기가 빨강이 된다. 암호의 순서는 CPU 와 네이티브 가속에 따라 달라 모음으로만 본다.
   */
  it('나가는 목록이 이것 전부다 — 그룹 교환 · 압축 · SHA-1 이 없다', async () => {
    const [kex, hostKey, cipherOut, cipherIn, macOut, macIn, zipOut, zipIn, ...languages] = await offered()
    const ciphers = [
      'aes128-ctr', 'aes128-gcm@openssh.com', 'aes192-ctr', 'aes256-ctr', 'aes256-gcm@openssh.com', 'chacha20-poly1305@openssh.com',
    ]
    const macs = ['hmac-sha2-256-etm@openssh.com', 'hmac-sha2-512-etm@openssh.com', 'hmac-sha2-256', 'hmac-sha2-512']
    expect({ kex, hostKey, cipherOut: cipherOut?.sort(), cipherIn: cipherIn?.sort(), macOut, macIn, zipOut, zipIn, languages }).toEqual({
      kex: [
        'curve25519-sha256@libssh.org', 'curve25519-sha256', 'ecdh-sha2-nistp256', 'ecdh-sha2-nistp384', 'ecdh-sha2-nistp521',
        'diffie-hellman-group14-sha256', 'diffie-hellman-group15-sha512', 'diffie-hellman-group16-sha512',
        'diffie-hellman-group17-sha512', 'diffie-hellman-group18-sha512',
        'ext-info-c', 'kex-strict-c-v00@openssh.com', // 방식이 아니라 확장의 표시다
      ],
      hostKey: ['ssh-ed25519', 'ecdsa-sha2-nistp256', 'ecdsa-sha2-nistp384', 'ecdsa-sha2-nistp521', 'rsa-sha2-512', 'rsa-sha2-256'],
      cipherOut: ciphers,
      cipherIn: ciphers,
      macOut: macs,
      macIn: macs,
      zipOut: ['none'],
      zipIn: ['none'],
      languages: [[], []],
    })
  })

  const server = async (algorithms: Algorithms, hostKey = readableKey()): Promise<number> => {
    const s = new ssh2.Server({ hostKeys: [hostKey], algorithms }, (c) => {
      c.on('error', () => undefined)
      c.on('authentication', (a) => a.accept())
    })
    cleanups.push(() => void s.close())
    await new Promise<void>((r) => s.listen(0, '127.0.0.1', () => r()))
    return (s.address() as AddressInfo).port
  }
  const agreed = async (port: number, over: Partial<ConnectConfig> = {}): Promise<NegotiatedAlgorithms> =>
    new Promise((resolve, reject) => void dial(port, over).on('handshake', resolve).on('error', reject))

  /** ssh2 의 목록에서 `hmac-sha1-etm` 은 `hmac-sha2-256` 의 **앞**이다 — 두면 SHA-2 를 아는 서버와도 SHA-1 로 맺는다. */
  it('SHA-2 를 아는 서버와는 SHA-2 로 맺는다', async () => {
    const port = await server({ cipher: ['aes128-ctr'], hmac: ['hmac-sha2-256', 'hmac-sha1-etm@openssh.com', 'hmac-sha1'] })
    const got = await agreed(port)
    expect([got.cs.mac, got.sc.mac]).toEqual(['hmac-sha2-256', 'hmac-sha2-256'])
  })

  const rsa = ssh2.utils.generateKeyPairSync('rsa', { bits: 2048 }).private

  it('RSA 호스트키는 그대로 쓴다 — 서명만 SHA-2 이고, 등록해 둔 키의 바이트는 같다', async () => {
    let shown: Buffer | undefined
    const got = await agreed(await server({}, rsa), { hostVerifier: (k: Buffer) => ((shown = k), true) })
    expect(got.serverHostKey).toBe('rsa-sha2-512')
    const parsed = ssh2.utils.parseKey(rsa)
    if (parsed instanceof Error) throw parsed
    expect(shown?.equals(parsed.getPublicSSH())).toBe(true)
  })

  it.each<[string, Algorithms, string | undefined]>([
    ['ssh-rsa 서명', { serverHostKey: ['ssh-rsa'] }, rsa],
    ['hmac-sha1', { cipher: ['aes128-ctr'], hmac: ['hmac-sha1'] }, undefined],
    ['hmac-sha1-etm', { cipher: ['aes128-ctr'], hmac: ['hmac-sha1-etm@openssh.com'] }, undefined],
  ])('%s 만 아는 서버에는 붙지 않는다', async (_n, algorithms, key) => {
    await expect(agreed(await server(algorithms, key))).rejects.toMatchObject({ level: 'handshake' })
  })
})

/**
 * **로그인 키도 SHA-1 로 서명하지 않는다 (B-214).** 거절은 연결이 아니라 **그 키**에만 건다 — 에이전트의 다음 키로 붙을 수 있어야 한다.
 */
describe('로그인 서명 (B-214)', () => {
  type Key = ssh2.ParsedKey
  const make = (type: 'rsa' | 'ed25519' | 'ecdsa', bits?: number): string =>
    type === 'ed25519'
      ? readableKey()
      : type === 'rsa'
        ? ssh2.utils.generateKeyPairSync('rsa', { bits: 2048 }).private
        : ssh2.utils.generateKeyPairSync('ecdsa', { bits: bits as 256 }).private
  const parsed = (k: string | Buffer): Key => {
    const got = ssh2.utils.parseKey(k)
    if (got instanceof Error) throw got
    return got
  }
  const field = (b: Buffer | string): Buffer => {
    const body = Buffer.from(b)
    const size = Buffer.alloc(4)
    size.writeUInt32BE(body.length)
    return Buffer.concat([size, body])
  }
  /** DSA 는 서명이 늘 SHA-1 이다. 숫자는 아무것이나 된다 — 서명까지 가면 이미 진 것이다. */
  const dsa = parsed(Buffer.concat(['ssh-dss', '\x7f', '\x7f', '\x7f', '\x7f'].map(field)))
  const rsa = make('rsa')
  const ed = readableKey()

  class Agent extends ssh2.BaseAgent {
    readonly signed: string[] = []
    /** `old` 는 부탁한 방식을 모르는 옛 에이전트다 — RSA 를 늘 SHA-1 로 서명한다. */
    constructor(private readonly keys: readonly Key[], private readonly old = false) {
      super()
    }
    override getIdentities(cb: (err: Error | undefined, keys?: Key[]) => void): void {
      cb(undefined, [...this.keys])
    }
    override sign(key: Key, data: Buffer, options: unknown, cb?: unknown): void {
      const { hash } = options as { hash?: string }
      this.signed.push(`${key.type} ${String(hash)}`)
      ;(cb as (err: Error | undefined, sig?: Buffer) => void)(undefined, key.sign(data, this.old ? undefined : hash))
    }
  }

  /** 서버가 받은 로그인 요청. `물음` 은 이 키를 쓰겠다는 말이고 `서명` 은 서명이 온 것이다. */
  const login = async (cfg: Partial<ConnectConfig>, announced?: readonly string[] | 'as-is', ident?: string, accepts = true) => {
    const asked: string[] = []
    const s = new ssh2.Server({ hostKeys: [ed], ...(ident === undefined ? {} : { ident }) }, (c) => {
      c.on('error', () => undefined)
      c.on('authentication', (a) => {
        if (a.method !== 'publickey') return a.reject(['publickey'])
        const hash = (a as { hashAlgo?: string }).hashAlgo
        asked.push(`${a.signature === undefined ? '물음' : '서명'} ${a.key.algo}${hash === undefined ? '' : ` ${hash}`}`)
        if (accepts) a.accept()
        else a.reject(['publickey'])
      })
    })
    cleanups.push(() => void s.close())
    await new Promise<void>((r) => s.listen(0, '127.0.0.1', () => r()))
    const client = createClient()
    cleanups.push(() => void client.destroy())
    // 까닭은 제품처럼 **듣는 그 자리에서** 묻는다 — 표가 뒤늦게 달리면 여기서 드러난다.
    let said = ''
    const end = new Promise<Error | 'ready'>((resolve) => {
      client.on('ready', () => resolve('ready'))
      client.on('error', (e) => {
        said = connectReason(e)
        resolve(e)
      })
    })
    client.connect({ host: '127.0.0.1', port: (s.address() as AddressInfo).port, username: 'u', algorithms: ALGORITHMS, ...cfg })
    if (announced !== 'as-is') {
      // ssh2 의 서버는 늘 다 안다고 알린다. 알림을 받는 자리에서 바꿔, 안 알리는 서버와 적게 알리는 서버를 만든다.
      const on = (client as unknown as { _protocol: { _handlers: Record<string, (p: unknown, e: unknown) => void> } })._protocol._handlers
      const heard = on['EXT_INFO']
      on['EXT_INFO'] = (p) => void (announced && heard?.(p, [{ name: 'server-sig-algs', algs: announced }]))
    }
    return { end: await end, asked, said, listeners: client.listenerCount('error') }
  }

  it.each<[string, readonly string[] | undefined]>([
    ['아무것도 안 알리는 서버', undefined],
    ['ssh-rsa 만 안다는 서버', ['ssh-ed25519', 'ssh-rsa']],
    ['rsa 를 모른다는 서버', ['ssh-ed25519']],
  ])('%s 에는 RSA 키를 쓰지 않는다 — 물음도 나가지 않는다', async (_n, announced) => {
    const file = await login({ privateKey: rsa }, announced)
    expect(file).toMatchObject({ end: { level: 'client-authentication' }, asked: [] })
    const agent = new Agent([parsed(rsa)])
    expect(await login({ agent }, announced)).toMatchObject({ end: { level: 'client-authentication' }, asked: [] })
    expect(agent.signed).toEqual([])
  })

  it('DSA 키는 어느 서버에도 쓰지 않는다', async () => {
    const agent = new Agent([dsa])
    expect(await login({ agent }, 'as-is')).toMatchObject({ end: { level: 'client-authentication' }, asked: [] })
    expect(agent.signed).toEqual([])
  })

  it('못 쓰는 키를 건너뛰고 에이전트의 다음 키로 붙는다', async () => {
    const agent = new Agent([parsed(rsa), dsa, parsed(ed)])
    // 듣는 것은 시험의 하나와 까닭을 다는 하나다 — 키마다 달면 키가 많은 에이전트에서 쌓인다.
    expect(await login({ agent })).toEqual({ end: 'ready', asked: ['물음 ssh-ed25519', '서명 ssh-ed25519'], said: '', listeners: 2 })
    expect(agent.signed).toEqual(['ssh-ed25519 undefined'])
  })

  it.each([
    ['ssh-ed25519', ed, ''],
    ['ecdsa-sha2-nistp256', make('ecdsa', 256), ''],
    ['ecdsa-sha2-nistp384', make('ecdsa', 384), ''],
    ['ecdsa-sha2-nistp521', make('ecdsa', 521), ''],
    ['ssh-rsa', rsa, ' sha256'],
  ])('%s 키는 그대로 붙는다 — 파일도 에이전트도', async (type, key, hash) => {
    const want = { end: 'ready', said: '', listeners: 1, asked: [`물음 ${type}${hash}`, `서명 ${type}${hash}`] }
    expect(await login({ privateKey: key }, 'as-is')).toEqual(want)
    expect(await login({ agent: new Agent([parsed(key)]) }, 'as-is')).toEqual(want)
  })

  it('rsa-sha2-512 만 안다는 서버에는 그것으로 붙는다', async () => {
    expect(await login({ privateKey: rsa }, ['rsa-sha2-512'])).toMatchObject({ end: 'ready', asked: ['물음 ssh-rsa sha512', '서명 ssh-rsa sha512'] })
  })

  /** 알면서 알리지 않는 판이다 — ssh2 가 이름을 보고 SHA-2 로 서명한다. 막으면 멀쩡한 서버를 잃는다. */
  it('OpenSSH 7.4 는 안 알려도 SHA-2 로 붙는다', async () => {
    expect(await login({ privateKey: rsa }, undefined, 'OpenSSH_7.4')).toMatchObject({ end: 'ready', asked: ['물음 ssh-rsa sha256', '서명 ssh-rsa sha256'] })
  })

  it('부탁한 방식으로 서명하지 않은 에이전트의 서명은 보내지 않고 다음 키로 간다', async () => {
    const agent = new Agent([parsed(rsa), parsed(ed)], true)
    expect(await login({ agent }, 'as-is')).toMatchObject({ end: 'ready', asked: ['물음 ssh-rsa sha256', '물음 ssh-ed25519', '서명 ssh-ed25519'] })
    expect(agent.signed).toEqual(['ssh-rsa sha256', 'ssh-ed25519 undefined'])
    const alone = await login({ agent: new Agent([parsed(rsa)], true) }, ['rsa-sha2-512'])
    expect(alone).toMatchObject({ end: { level: 'client-authentication' }, asked: ['물음 ssh-rsa sha512'], said: expect.stringMatching(/로그인할 키가 없다/) as string })
  })

  /** 서명은 256번에 한 번쯤 0 으로 시작한다. 그 0 을 떼고 주는 에이전트가 있고 OpenSSH 는 채워서 읽는다 — 우리가 버리면 가끔만 실패한다. */
  it('앞의 0 을 떼고 온 서명은 제 길이로 채워 보낸다', () => {
    const client = createClient()
    client.on('error', () => undefined)
    type Done = (signature: Buffer) => void
    type Send = (u: string, k: Key, algorithm: string, sign: (data: Buffer, done: Done) => void) => void
    const key = parsed(rsa)
    let data: Buffer = Buffer.alloc(4)
    const signature = (): Buffer => key.sign(data, 'sha256')
    for (let i = 0; signature()[0] !== 0; i += 1) data.writeUInt32BE(i)
    const sent: Buffer[] = []
    let proto: { authPK: Send } | undefined
    Object.defineProperty(client, '_protocol', {
      get: () => proto,
      set: (p: { authPK: Send }) => {
        proto = p
        p.authPK = (_u, _k, _a, sign) => void sign(data, (s) => void sent.push(s))
      },
    })
    client.connect({ sock: new PassThrough(), username: 'u', algorithms: ALGORITHMS })
    cleanups.push(() => void client.destroy())
    proto?.authPK('u', key, 'rsa-sha2-256', (d, done) => {
      data = d
      done(signature().subarray(1))
    })
    expect(sent).toEqual([signature()])
  })

  it('확인하지 못한 서명도 보내지 않는다 — ssh2 는 던지지 않고 오류를 돌려준다', async () => {
    const odd = Object.assign(parsed(rsa), { verify: () => new Error('확인 못 함') }) as unknown as Key
    expect(await login({ agent: new Agent([odd, parsed(ed)]) }, 'as-is')).toMatchObject({ end: 'ready', asked: ['물음 ssh-rsa sha256', '물음 ssh-ed25519', '서명 ssh-ed25519'] })
  })

  it('까닭을 말한다 — 쓸 키가 없었던 것과 서버가 거부한 것은 할 일이 다르다', async () => {
    const none = await login({ privateKey: rsa })
    expect(none.said).toMatch(/로그인할 키가 없다.*SHA-1.*ed25519/)
    // 옛 키를 건너뛰었어도 다른 키를 서버가 거부했으면 볼 것은 user 와 키다.
    const both = await login({ agent: new Agent([dsa, parsed(ed)]) }, 'as-is', undefined, false)
    expect(both.asked).toEqual(['물음 ssh-ed25519'])
    expect(both.said).toMatch(/로그인이 거부됐다.*user.*SHA-1.*건너뛰/)
    // 서버가 RSA 를 아예 안 받는다고 알리면 ssh2 가 스스로 뺀다. SHA-1 탓이 아니다.
    for (const r of [await login({ privateKey: ed }, 'as-is', undefined, false), await login({ privateKey: rsa }, ['ssh-ed25519'])]) {
      expect(r.said).toMatch(/로그인이 거부됐다/)
      expect(r.said).not.toMatch(/SHA-1/)
    }
  })

  it.each(['authPK', '_handlers'])('ssh2 에서 %s 를 잃으면 연결을 거부한다', (name) => {
    const client = createClient()
    client.on('error', () => undefined)
    const destroy = vi.spyOn(client, 'destroy')
    let proto: object | undefined
    Object.defineProperty(client, '_protocol', {
      get: () => proto,
      set: (p: object) => {
        proto = p
        Object.defineProperty(p, name, { value: undefined })
      },
    })
    expect(() => client.connect({ sock: new PassThrough(), username: 'u' })).toThrow(/로그인 요청/)
    expect(destroy).toHaveBeenCalled()
  })
})

describe('작은 패킷을 모으느라 기다리지 않는다 (B-216)', () => {
  it('붙을 때마다 그 소켓에 noDelay 를 켠다', async () => {
    // 시간을 재지 않는다 — 이 PC 의 형편에 흔들린다. 커널에 닿는 자리(net.Socket)에서 본다.
    const asked = vi.spyOn(Socket.prototype, 'setNoDelay')
    cleanups.push(() => asked.mockRestore())
    const server = createServer((s) => s.on('error', () => undefined))
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
    cleanups.push(() => server.close())
    const { port } = server.address() as AddressInfo
    const client = createClient()
    client.on('error', () => undefined)
    cleanups.push(() => client.destroy())
    for (let i = 0; i < 2; i += 1) {
      const arrived = new Promise((r) => server.once('connection', r))
      client.connect({ host: '127.0.0.1', port, username: 'u', algorithms: ALGORITHMS })
      await arrived
      const sock = (client as unknown as { _sock: Socket })._sock
      const calls = asked.mock.calls.filter((_, at) => asked.mock.contexts[at] === sock)
      expect(calls.at(-1)).toEqual([true])
      const gone = new Promise<void>((r) => client.once('close', () => r()))
      client.destroy()
      await gone
    }
  })
})

describe('배선 — 지키지 않는 Client 를 만들지 않는다 (B-165)', () => {
  it('core 에서 ssh2 Client 를 직접 만드는 곳은 client.ts 하나다', () => {
    const src = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../src')
    const makers = readdirSync(src, { recursive: true, encoding: 'utf8' })
      .filter((f) => f.endsWith('.ts'))
      .filter((f) => /\bnew Client\(/.test(readFileSync(path.join(src, f), 'utf8')))
    expect(makers.map((f) => f.replaceAll(path.sep, '/'))).toEqual(['ssh/client.ts'])
  })
})

it('연결이 닫힌 뒤에 이어진 에이전트 연결도 닫는다 (B-203)', async () => {
  type Give = (err: Error | null, stream?: PassThrough) => void
  let give: Give | undefined
  class Late extends ssh2.BaseAgent {
    override getIdentities(): void {}
    override sign(): void {}
    override getStream(cb: Give): void {
      give = cb
    }
  }
  const create = vi.spyOn(ssh2, 'createAgent').mockReturnValue(new Late())
  cleanups.push(() => create.mockRestore())
  const client = createClient()
  client.on('error', () => undefined)
  client.connect({ sock: new PassThrough(), username: 'u', agent: 'agent.sock', algorithms: ALGORITHMS })
  const got = vi.fn()
  ;(client as unknown as { config: { agent: Late } }).config.agent.getStream(got)
  const closed = new Promise<void>((r) => client.once('close', () => r()))
  client.destroy()
  await closed
  const stream = new PassThrough()
  give?.(null, stream)
  expect(got).toHaveBeenCalledWith(null, stream)
  expect(stream.destroyed).toBe(true)
})

describe('SFTP 채널 — ssh2 의 전역 객체를 감싸지 않는다 (B-199)', () => {
  it('같은 프로세스에서 세 번 열어도 stderr.push 는 ssh2 의 것 그대로다', async () => {
    const server = new ssh2.Server({ hostKeys: [readableKey()] }, (c) => {
      c.on('error', () => undefined)
      c.on('authentication', (a) => a.accept())
      c.on('session', (accept) => accept().on('sftp', (ok) => void ok()))
    })
    cleanups.push(() => void server.close())
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()))
    const { port } = server.address() as AddressInfo

    const pushes = new Set<unknown>()
    for (let i = 0; i < 3; i += 1) {
      const client = createClient()
      cleanups.push(() => void client.destroy())
      pushes.add(
        await new Promise((resolve, reject) => {
          client.on('error', reject)
          client.on('ready', () =>
            client.sftp((err, sftp) => {
              if (err === undefined) resolve((sftp as unknown as { stderr: { push: unknown } }).stderr.push)
              else reject(err)
            }),
          )
          client.connect({ host: '127.0.0.1', port, username: 'u', algorithms: ALGORITHMS })
        }),
      )
    }
    expect(pushes.size).toBe(1)
  })
})
