import { EventEmitter } from 'node:events'
import { readdirSync, readFileSync } from 'node:fs'
import { createServer, type AddressInfo } from 'node:net'
import path from 'node:path'
import { PassThrough } from 'node:stream'
import { fileURLToPath } from 'node:url'
import ssh2 from 'ssh2'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ALGORITHMS, createClient } from '../src/ssh/client.js'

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

describe('ALGORITHMS — 실제로 나가는 제안 (B-165)', () => {
  it('그룹 교환과 압축은 없고 나머지는 남는다', async () => {
    const seen = await new Promise<string>((resolve) => {
      const s = createServer((c) => {
        let buf = ''
        c.on('error', () => undefined)
        c.on('data', (d) => {
          buf += d.toString('latin1')
          // KEXINIT 은 평문이고 압축 목록이 끝에 있다.
          if (buf.includes('hmac-sha2-256') && /none/.test(buf)) resolve(buf)
        })
        c.write('SSH-2.0-probe\r\n')
      })
      cleanups.push(() => void s.close())
      s.listen(0, '127.0.0.1', () => {
        const client = createClient()
        client.on('error', () => undefined)
        cleanups.push(() => void client.destroy())
        client.connect({
          host: '127.0.0.1', port: (s.address() as AddressInfo).port, username: 'u', algorithms: ALGORITHMS,
        })
      })
    })
    expect(seen).not.toContain('group-exchange')
    expect(seen).not.toContain('zlib')
    for (const kept of ['curve25519-sha256', 'ecdh-sha2-nistp256', 'diffie-hellman-group14-sha256', 'group18-sha512']) {
      expect(seen).toContain(kept)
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
