import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type AddressInfo, type Socket } from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import ssh2, { type Connection, type ServerChannel } from 'ssh2'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { parseConfig } from '../src/config/load.js'
import { SentinelError } from '../src/errors.js'
import { createFileInventory } from '../src/inventory/file-inventory.js'
import type { ResolvedHost } from '../src/inventory/types.js'
import { vet, type Vetted } from '../src/policy/vet.js'
import { localPrincipal } from '../src/principal.js'
import { createSsh2Adapter } from '../src/ssh/exec.js'
import { createMemoryTrustStore } from '../src/ssh/trust-store.js'
import { createSsh2TunnelConnector } from '../src/ssh/tunnel-connect.js'
import { assemble } from '../src/wire/assemble.js'

/**
 * **실물 어댑터를 진짜 ssh2 서버에 붙인다 (B-166).**
 *
 * `ssh-exec.test.ts` 는 `openChannel` 을 페이크로 시험하고 `createSsh2Adapter` 의 본문은 아무도 안 봤다.
 * 그래서 호스트키 검증을 "무조건 수락" 으로, 와이어를 다른 문자열로, `vetRecordOf` 를 없는 것으로 바꿔도
 * `npm run check` 가 초록이었다 — 불변조건 2 · 8 이 Docker 에만 기댔다. 여기는 Docker 가 필요 없다.
 *
 * ⚠ 서버 쪽 값으로 단언한다. "거부했다" 는 오류 코드만이 아니라 **서버가 명령을 받지 못했다**여야 한다.
 */

/** ssh2 의 키 생성기는 가끔 자기가 못 읽는 ed25519 키를 낸다(라운드110 실측) — 읽힐 때까지 만든다. */
const keyPair = (): { private: string; blob: Buffer } => {
  for (;;) {
    const k = ssh2.utils.generateKeyPairSync('ed25519')
    const parsed = ssh2.utils.parseKey(k.private)
    if (!(parsed instanceof Error)) return { private: k.private, blob: parsed.getPublicSSH() }
  }
}
const HOST_KEY = keyPair()
const OTHER_KEY = keyPair()

let dir: string
let identityFile: string
beforeAll(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'sentinel-adapter-'))
  identityFile = path.join(dir, 'id')
  writeFileSync(identityFile, keyPair().private, { mode: 0o600 })
})
afterAll(() => rmSync(dir, { recursive: true, force: true }))

const cleanups: (() => void)[] = []
afterEach(() => {
  for (const f of cleanups.splice(0).reverse()) f()
})

type Seen = { connections: number; users: string[]; commands: string[]; closed: number }

const sshServer = async (
  onExec: (ch: ServerChannel, c: Connection) => void,
  over: { answer?: boolean; authDelayMs?: number; refuse?: boolean; keyOnly?: boolean } = {},
): Promise<{ port: number; seen: Seen }> => {
  const seen: Seen = { connections: 0, users: [], commands: [], closed: 0 }
  const s = new ssh2.Server({ hostKeys: [HOST_KEY.private] }, (c) => {
    seen.connections += 1
    c.on('error', () => undefined)
    c.on('close', () => void (seen.closed += 1))
    c.on('authentication', (a) => {
      seen.users.push(a.username)
      if (over.keyOnly === true && a.method !== 'publickey') return a.reject(['publickey'])
      setTimeout(() => (over.refuse === true ? a.reject() : a.accept()), over.authDelayMs ?? 0)
    })
    c.on('ready', () => {
      c.on('session', (accept) => {
        accept().on('exec', (ok, _refuse, info) => {
          seen.commands.push(info.command)
          if (over.answer !== false) onExec(ok(), c)
        })
      })
    })
    cleanups.push(() => void c.end())
  })
  await new Promise<void>((r) => s.listen(0, '127.0.0.1', () => r()))
  cleanups.push(() => void s.close())
  return { port: (s.address() as AddressInfo).port, seen }
}

const finish = (ch: ServerChannel, out = 'OK', code = 0): void => {
  ch.write(out)
  ch.exit(code)
  ch.end()
}

const principal = localPrincipal('local')
const hostsAt = (port: number, over: Record<string, unknown> = {}): { host: ResolvedHost; other: ResolvedHost } => {
  const auth = { kind: 'key', identityFile }
  const inventory = createFileInventory(
    parseConfig({
      tenantId: 'local',
      hosts: [
        { id: 'box', hostname: '127.0.0.1', port, user: 'deploy', auth, ...over },
        { id: 'other', hostname: '127.0.0.1', port, user: 'root', auth },
      ],
      policy: { autoAllow: [] },
    }),
  )
  return { host: inventory.resolve(principal, 'box'), other: inventory.resolve(principal, 'other') }
}

const storeWith = (port: number, blob: Buffer | undefined, tenantId = 'local') => {
  const store = createMemoryTrustStore()
  if (blob !== undefined) {
    store.put(tenantId, {
      hostId: 'box', hostname: '127.0.0.1', port, keyType: 'ssh-ed25519',
      keyBlobBase64: blob.toString('base64'), addedAt: 'a', addedBy: 'b',
    })
  }
  return store
}

const ARGV = ['printf', '%s', "it's $HOME"]
const operation = () => assemble({ kind: 'exec', argv: ARGV }, 'posix-sh')
const vettedFor = (host: ResolvedHost): Vetted =>
  vet(operation(), host, { principal, decision: 'allow', policyEpoch: 'test' })

const adapterFor = (port: number, blob: Buffer | undefined = HOST_KEY.blob, tenantId?: string) =>
  createSsh2Adapter({ store: storeWith(port, blob, tenantId), tenantId: 'local' })

const codeOf = async (p: Promise<unknown>): Promise<string> => {
  try {
    await p
  } catch (e) {
    if (e instanceof SentinelError) return e.code
    throw e
  }
  return '거부되지 않았다'
}

const until = async (what: string, f: () => boolean, ms = 3_000): Promise<void> => {
  const end = Date.now() + ms
  while (!f()) {
    if (Date.now() > end) throw new Error(`기다렸지만 오지 않았다: ${what}`)
    await new Promise((r) => setTimeout(r, 5))
  }
}

const live = (): AbortSignal => new AbortController().signal

describe('createSsh2Adapter — 실행되는 것 (불변조건 8)', () => {
  it('서버가 받은 명령은 검증된 와이어와 바이트까지 같고, 결과가 돌아온다', async () => {
    const { port, seen } = await sshServer((ch) => {
      ch.stderr.write('warn')
      finish(ch, 'OK', 3)
    })
    const { host } = hostsAt(port)
    const vetted = vettedFor(host)
    const r = await adapterFor(port).exec(host, vetted, live(), { timeoutMs: 5_000 })
    expect(seen.commands).toEqual([vetted.wire.text])
    expect(seen.commands).toEqual([`'printf' '%s' 'it'\\''s $HOME'`])
    expect(seen.users.at(-1)).toBe('deploy')
    expect(r).toMatchObject({ exitCode: 3, truncated: false, timedOut: false, aborted: false })
    expect(r.failure).toBeUndefined()
    expect([r.stdout.toString(), r.stderr.toString()]).toEqual(['OK', 'warn'])
  })

  it('끝나면 연결을 닫는다 — 호출마다 새로 열므로 안 닫으면 호출 수만큼 샌다', async () => {
    const { port, seen } = await sshServer((ch) => finish(ch))
    const { host } = hostsAt(port)
    await adapterFor(port).exec(host, vettedFor(host), live(), { timeoutMs: 5_000 })
    await until('서버 쪽 연결 닫힘', () => seen.closed === 1)
  })

  it('한 번의 소켓 읽기로 끝나는 명령도 종료 코드와 stderr 를 잃지 않는다', async () => {
    const { port } = await sshServer((ch, c) => {
      const { _sock } = c as unknown as { _sock: { cork(): void; uncork(): void } }
      _sock.cork()
      ch.stderr.write('err') // 결말을 서두르면 아직 안 읽은 이것부터 사라진다(라운드113)
      finish(ch, 'x', 7)
      _sock.uncork()
    })
    const { host } = hostsAt(port)
    const adapter = adapterFor(port)
    for (let i = 0; i < 5; i += 1) {
      const r = await adapter.exec(host, vettedFor(host), live(), { timeoutMs: 5_000 })
      expect(r).toMatchObject({ exitCode: 7, noExitStatus: false })
      expect([r.stdout.toString(), r.stderr.toString()]).toEqual(['x', 'err'])
    }
  })
})

describe('createSsh2Adapter — 호스트키 (불변조건 2)', () => {
  it.each([
    ['등록되지 않았으면', undefined, 'local', 'HOST_KEY_UNKNOWN'],
    ['다른 키가 등록돼 있으면', OTHER_KEY.blob, 'local', 'HOST_KEY_MISMATCH'],
    ['다른 테넌트에만 등록돼 있으면', HOST_KEY.blob, 'elsewhere', 'HOST_KEY_UNKNOWN'],
  ])('%s 인증도 명령도 보내지 않는다', async (_name, blob, tenantId, code) => {
    const { port, seen } = await sshServer((ch) => finish(ch))
    const { host } = hostsAt(port)
    const adapter = createSsh2Adapter({ store: storeWith(port, blob, tenantId), tenantId: 'local' })
    expect(await codeOf(adapter.exec(host, vettedFor(host), live(), { timeoutMs: 5_000 }))).toBe(code)
    await until('서버 쪽 연결 닫힘', () => seen.closed === 1)
    expect([seen.users, seen.commands]).toEqual([[], []])
  })
})

describe('createSsh2Adapter — 도는 동안 바뀐 호스트키 (B-184)', () => {
  it('재키에서 키가 등록된 것과 다르면 결과에 HOST_KEY_MISMATCH 를 단다', async () => {
    const { port } = await sshServer((ch, c) => {
      ch.write('OK')
      c.rekey()
    })
    const { host } = hostsAt(port)
    // 원격은 늘 같은 키를 낸다. 두 번째 조회부터 다른 키를 등록된 것으로 줘서 「바뀐 키」 를 만든다.
    const same = storeWith(port, HOST_KEY.blob)
    const other = storeWith(port, OTHER_KEY.blob)
    let asked = 0
    const store = { ...same, get: (...a: Parameters<typeof same.get>) => ((asked += 1) === 1 ? same : other).get(...a) }
    const adapter = createSsh2Adapter({ store, tenantId: 'local' })
    const r = await adapter.exec(host, vettedFor(host), live(), { timeoutMs: 3_000 })
    expect(r.bytesRawStdout, '이미 받은 것을 버렸다').toBe(2)
    expect(r.failure).toMatchObject({ code: 'HOST_KEY_MISMATCH', message: expect.stringContaining('이미 돌았을 수 있다') as string })
    expect(asked).toBe(2)
  }, 6_000)
})

describe('createSsh2Adapter — 검증되지 않은 것은 연결조차 하지 않는다', () => {
  it.each([
    ['vet 을 거치지 않은 Operation', () => operation() as unknown as Vetted],
    ['다른 호스트로 검증된 것', (other: ResolvedHost) => vettedFor(other)],
  ])('%s', async (_name, make) => {
    const { port, seen } = await sshServer((ch) => finish(ch))
    const { host, other } = hostsAt(port)
    expect(await codeOf(adapterFor(port).exec(host, make(other), live(), { timeoutMs: 5_000 }))).toBe('NOT_VETTED')
    expect(seen.connections).toBe(0)
  })

  it.each([
    ['암호가 걸린 키', () => ssh2.utils.generateKeyPairSync('ed25519', { passphrase: 'p', cipher: 'aes256-cbc' } as object).private],
    ['공개키', () => ssh2.utils.generateKeyPairSync('ed25519').public],
    ['키가 아닌 것', () => 'not a key'],
  ])('identityFile 이 %s 면 연결 전에 코드를 갖고 실패한다 — exec 도 터널도', async (_name, make) => {
    const { port, seen } = await sshServer((ch) => finish(ch))
    const file = path.join(dir, 'unusable')
    writeFileSync(file, make(), { mode: 0o600 })
    const { host } = hostsAt(port, { auth: { kind: 'key', identityFile: file } })
    const tunnel = createSsh2TunnelConnector({ store: storeWith(port, HOST_KEY.blob), tenantId: 'local' })
    const attempts: (() => Promise<unknown>)[] = [
      () => adapterFor(port).exec(host, vettedFor(host), live(), { timeoutMs: 5_000 }),
      () => tunnel.connect(host, { signal: live(), timeoutMs: 5_000 }),
    ]
    for (const attempt of attempts) {
      const e: unknown = await Promise.resolve().then(attempt).catch((x: unknown) => x)
      expect(e).toMatchObject({ code: 'SSH_CONNECT_FAILED', message: expect.stringContaining('개인키') as string })
      expect((e as Error).message).not.toContain('unusable')
    }
    expect(seen.connections).toBe(0)
  })

  it('로그인이 거부되면 exec 도 터널도 그렇게 말하고, 원문은 why 로만 간다 (B-194)', async () => {
    const { port } = await sshServer((ch) => finish(ch), { refuse: true })
    const { host } = hostsAt(port)
    const tunnel = createSsh2TunnelConnector({ store: storeWith(port, HOST_KEY.blob), tenantId: 'local' })
    for (const attempt of [
      () => adapterFor(port).exec(host, vettedFor(host), live(), { timeoutMs: 5_000 }),
      () => tunnel.connect(host, { signal: live(), timeoutMs: 5_000 }),
    ]) {
      const e: unknown = await attempt().catch((x: unknown) => x)
      expect(e).toMatchObject({
        code: 'SSH_CONNECT_FAILED',
        message: expect.stringContaining('로그인이 거부') as string,
        detail: { why: 'All configured authentication methods failed' },
      })
    }
  })

  it('개인키를 못 읽으면 연결 전에 실패한다', async () => {
    const { port, seen } = await sshServer((ch) => finish(ch))
    const { host } = hostsAt(port, { auth: { kind: 'key', identityFile: path.join(dir, 'none') } })
    expect(await codeOf(adapterFor(port).exec(host, vettedFor(host), live(), { timeoutMs: 5_000 }))).toBe('SSH_CONNECT_FAILED')
    expect(seen.connections).toBe(0)
  })
})

describe('createSsh2Adapter — 상한 · 시한 · 취소', () => {
  it('호스트의 maxOutputBytes 에서 자르고 원래 크기는 센다', async () => {
    const { port } = await sshServer((ch) => finish(ch, 'a'.repeat(9_000)))
    const { host } = hostsAt(port, { maxOutputBytes: 1_024 })
    const r = await adapterFor(port).exec(host, vettedFor(host), live(), { timeoutMs: 5_000 })
    expect([r.stdout.length, r.bytesRawStdout, r.truncated]).toEqual([1_024, 9_000, true])
  })

  it('끝나지 않는 명령은 timeoutMs 에 끝내고 연결을 닫는다', async () => {
    const { port, seen } = await sshServer((ch) => void ch.write('부분'))
    const { host } = hostsAt(port)
    const r = await adapterFor(port).exec(host, vettedFor(host), live(), { timeoutMs: 400 })
    expect(r).toMatchObject({ timedOut: true, aborted: false, exitCode: null })
    expect(r.stdout.toString()).toBe('부분')
    await until('서버 쪽 연결 닫힘', () => seen.closed === 1)
  }, 8_000)

  it('실행 중에 취소하면 취소로 끝나고 연결을 닫는다', async () => {
    const ac = new AbortController()
    // 고정 시간으로 기다리지 않는다 — 리눅스에서는 채널이 열리기 전에 걸렸다(CI 실측). 수신 창(2 MiB)보다 큰 쓰기는
    // **클라이언트가 읽기 시작해야** 끝나므로, 그 콜백이 곧 「수집 중」이다.
    const { port, seen } = await sshServer((ch) => void ch.write(Buffer.alloc(5 * 1024 * 1024), () => ac.abort()))
    const { host } = hostsAt(port)
    const r = await adapterFor(port).exec(host, vettedFor(host), ac.signal, { timeoutMs: 4_000 })
    expect(r).toMatchObject({ aborted: true, timedOut: false })
    await until('서버 쪽 연결 닫힘', () => seen.closed === 1)
  }, 8_000)

  it('인증 뒤에 침묵하는 서버도 timeoutMs 에 끝나고, 실행됐을 수 있다고 말한다', async () => {
    const { port, seen } = await sshServer(() => undefined, { answer: false })
    const { host } = hostsAt(port)
    const started = Date.now()
    const e = await adapterFor(port).exec(host, vettedFor(host), live(), { timeoutMs: 400 }).catch((x: unknown) => x)
    expect(e).toMatchObject({ code: 'SSH_CONNECT_FAILED', message: expect.stringContaining('실행됐을 수 있다') as string })
    expect(Date.now() - started).toBeLessThan(2_000)
    await until('서버 쪽 연결 닫힘', () => seen.closed === 1)
  }, 5_000)

  it('연결에 쓴 시간만큼 수집 시한이 준다 — 시한은 호출 하나에 하나다', async () => {
    const { port } = await sshServer(() => undefined, { authDelayMs: 700 })
    const { host } = hostsAt(port)
    const started = Date.now()
    const r = await adapterFor(port).exec(host, vettedFor(host), live(), { timeoutMs: 1_200 })
    expect(r.timedOut).toBe(true)
    expect(Date.now() - started).toBeLessThan(1_650)
  }, 6_000)

  it('도중에 끊기면 noExitStatus 다', async () => {
    const { port } = await sshServer((ch, c) => void ch.write('부분', () => c.end()))
    const { host } = hostsAt(port)
    const r = await adapterFor(port).exec(host, vettedFor(host), live(), { timeoutMs: 5_000 })
    expect(r).toMatchObject({ noExitStatus: true, timedOut: false, exitCode: null })
  })

  /**
   * sshd 는 자식이 끝나는 즉시 종료 코드를 보낸다 — 남은 출력은 그 **뒤에** 간다. 느린 회선에서 실측으로 7초
   * 차이가 났다. 그 사이에 끊기면 잘린 출력이 「정상 종료 0」 이었다(B-191).
   */
  it.each([
    ['종료 코드를 받은 뒤 출력 도중에 끊기면 잘렸다고 한다', false, true],
    ['출력의 끝까지 받은 뒤에 끊기면 온전하다', true, undefined],
  ])('%s', async (_name, eof, cut) => {
    const { port } = await sshServer((ch, c) => {
      const { _sock } = c as unknown as { _sock: Socket }
      ch.write('부분')
      ch.exit(0)
      if (eof) ch.eof()
      _sock.end()
    })
    const { host } = hostsAt(port)
    const r = await adapterFor(port).exec(host, vettedFor(host), live(), { timeoutMs: 5_000 })
    expect(r).toMatchObject({ exitCode: 0, noExitStatus: false, truncated: false })
    expect(r.stdout.toString()).toBe('부분')
    expect(r.outputCut).toBe(cut)
  })

  it.each(['시한', '취소'])('%s 으로 우리가 끝낸 것에는 끊겼다고 하지 않는다', async (kind) => {
    const ac = new AbortController()
    const { port } = await sshServer((ch, c) => {
      ch.write('부분')
      // 원격이 우리의 닫기에 답하지 않다가 연결째 끊는다.
      const { _sock } = c as unknown as { _sock: Socket }
      setTimeout(() => {
        _sock.pause()
        if (kind === '취소') ac.abort()
      }, 200)
      setTimeout(() => _sock.destroy(), 700)
    })
    const { host } = hostsAt(port)
    const r = await adapterFor(port).exec(host, vettedFor(host), ac.signal, { timeoutMs: 400 })
    expect(r.outputCut).toBeUndefined()
  }, 8_000)

  /** 붙기는 하지만 SSH 로 답하지 않는 서버. */
  const silent = async (onConnect: () => void = () => undefined) => {
    let closed = 0
    const s = createServer((c) => {
      c.on('error', () => undefined)
      c.on('close', () => void (closed += 1))
      c.resume()
      cleanups.push(() => void c.destroy())
      onConnect()
    })
    await new Promise<void>((r) => s.listen(0, '127.0.0.1', () => r()))
    cleanups.push(() => void s.close())
    return { port: (s.address() as AddressInfo).port, closed: () => closed }
  }

  it('답하지 않는 서버는 timeoutMs 에 포기한다', async () => {
    const s = await silent()
    const { host } = hostsAt(s.port)
    expect(await codeOf(adapterFor(s.port).exec(host, vettedFor(host), live(), { timeoutMs: 300 }))).toBe('SSH_CONNECT_FAILED')
    await until('소켓 닫힘', () => s.closed() === 1)
  }, 4_000)

  it('연결 중에 취소하면 ABORTED 이고 소켓이 남지 않는다', async () => {
    const ac = new AbortController()
    const s = await silent(() => ac.abort())
    const { host } = hostsAt(s.port)
    // 시한을 길게 둔다 — 짧으면 ssh2 의 readyTimeout 이 대신 닫아, 정리를 지워도 초록이 된다(실측).
    expect(await codeOf(adapterFor(s.port).exec(host, vettedFor(host), ac.signal, { timeoutMs: 60_000 }))).toBe('ABORTED')
    await until('소켓 닫힘', () => s.closed() === 1)
  }, 4_000)
})

describe('createSsh2TunnelConnector — 기본 Client 로도 같은 규칙이다 (불변조건 2)', () => {
  const connect = (port: number, blob: Buffer | undefined) =>
    createSsh2TunnelConnector({ store: storeWith(port, blob), tenantId: 'local' }).connect(hostsAt(port).host, {
      signal: live(),
      timeoutMs: 5_000,
    })

  it.each([
    ['등록되지 않았으면', undefined, 'HOST_KEY_UNKNOWN'],
    ['다른 키가 등록돼 있으면', OTHER_KEY.blob, 'HOST_KEY_MISMATCH'],
  ])('%s 인증 전에 끊는다', async (_name, blob, code) => {
    const { port, seen } = await sshServer((ch) => finish(ch))
    expect(await codeOf(connect(port, blob))).toBe(code)
    await until('서버 쪽 연결 닫힘', () => seen.closed === 1)
    expect(seen.users).toEqual([])
  })

  it('등록된 키면 붙고, end() 가 연결을 닫는다', async () => {
    const { port, seen } = await sshServer((ch) => finish(ch))
    const c = await connect(port, HOST_KEY.blob)
    expect([seen.users.at(-1), seen.closed]).toEqual(['deploy', 0])
    c.end()
    await until('서버 쪽 연결 닫힘', () => seen.closed === 1)
  })
})

/** 호출마다 새 연결이다. 읽지 않는 원격 하나가 호출 수만큼 소켓을 쌓고, 하나만 남아도 서버가 못 끝난다(B-169). */
it('원격이 TCP 를 닫아 주지 않아도 실행이 끝난 연결은 정리된다', async () => {
  let wire: Socket | undefined
  const { port } = await sshServer((ch, c) => {
    finish(ch)
    wire = (c as unknown as { _sock: Socket })._sock
    wire.pause()
  })
  await adapterFor(port).exec(hostsAt(port).host, vettedFor(hostsAt(port).host), new AbortController().signal, { timeoutMs: 3_000 })
  let gone = false
  wire?.on('error', () => (gone = true)).on('close', () => (gone = true))
  const poke = setInterval(() => wire?.write('x'), 100)
  cleanups.push(() => clearInterval(poke))
  await until('연결 정리', () => gone, 6_000)
}, 10_000)

/** 에이전트는 우리 시한을 모른다. 답하지 않으면 ssh2 는 그 연결을 놓지 않아 호출마다 하나씩 쌓인다([B-203]). */
describe('SSH 에이전트의 연결은 우리 연결과 함께 닫힌다 (B-203)', () => {
  const KEY = ssh2.utils.parseKey(keyPair().private)
  if (KEY instanceof Error) throw KEY

  /** `silentAt` 에서 답을 멈추는 에이전트. 없으면 끝까지 답한다. */
  const agentServer = async (silentAt?: 'identities' | 'sign'): Promise<{ opened: number; open: number; asked: string[] }> => {
    const seen = { opened: 0, open: 0, asked: [] as string[] }
    const socks = new Set<Socket>()
    const s = createServer((sock) => {
      seen.opened += 1
      seen.open += 1
      socks.add(sock)
      sock.on('error', () => undefined).on('close', () => void (seen.open -= 1))
      const proto = new ssh2.AgentProtocol(false)
      proto.on('error', () => undefined)
      proto.on('identities', (req) => {
        seen.asked.push('identities')
        if (silentAt !== 'identities') proto.getIdentitiesReply(req, [KEY])
      })
      proto.on('sign', (req, _key, data) => {
        seen.asked.push('sign')
        if (silentAt !== 'sign') proto.signReply(req, KEY.sign(data))
      })
      sock.pipe(proto).pipe(sock)
    })
    const at = process.platform === 'win32' ? `\\\\.\\pipe\\${path.basename(dir)}-${cleanups.length}` : path.join(dir, `agent-${cleanups.length}`)
    await new Promise<void>((r) => s.listen(at, () => r()))
    cleanups.push(() => {
      for (const sock of socks) sock.destroy()
      s.close()
      vi.unstubAllEnvs()
    })
    vi.stubEnv('SSH_AUTH_SOCK', at)
    return seen
  }
  const auth = { kind: 'agent' }

  it('오탐 가드 — 답하는 에이전트로는 로그인하고 명령이 돈다', async () => {
    const agent = await agentServer()
    const { port, seen } = await sshServer((ch) => finish(ch), { keyOnly: true })
    const { host } = hostsAt(port, { auth })
    const r = await adapterFor(port).exec(host, vettedFor(host), live(), { timeoutMs: 5_000 })
    expect([r.stdout.toString(), r.exitCode, seen.commands.length]).toEqual(['OK', 0, 1])
    expect(agent.asked).toEqual(['identities', 'sign'])
    await until('에이전트 연결 닫힘', () => agent.open === 0)
  })

  it.each(['identities', 'sign'] as const)('%s 에 답하지 않아도 시한이 지나면 연결이 남지 않는다 — 실행도 터널도', async (at) => {
    const agent = await agentServer(at)
    const { port, seen } = await sshServer((ch) => finish(ch), { keyOnly: true })
    const { host } = hostsAt(port, { auth })
    const tunnel = createSsh2TunnelConnector({ store: storeWith(port, HOST_KEY.blob), tenantId: 'local' })
    const codes = await Promise.all([
      codeOf(adapterFor(port).exec(host, vettedFor(host), live(), { timeoutMs: 700 })),
      codeOf(tunnel.connect(host, { signal: live(), timeoutMs: 700 })),
    ])
    expect(codes).toEqual(['SSH_CONNECT_FAILED', 'SSH_CONNECT_FAILED'])
    expect(agent.asked.filter((x) => x === at)).toHaveLength(2)
    await until('에이전트 연결 닫힘', () => agent.open === 0)
    expect(seen.commands).toEqual([])
  })

  it('기다리다 취소해도 남지 않는다', async () => {
    const agent = await agentServer('identities')
    const { port } = await sshServer((ch) => finish(ch), { keyOnly: true })
    const { host } = hostsAt(port, { auth })
    const ac = new AbortController()
    const code = codeOf(adapterFor(port).exec(host, vettedFor(host), ac.signal, { timeoutMs: 5_000 }))
    await until('에이전트에 물음', () => agent.asked.length === 1)
    ac.abort()
    expect(await code).toBe('ABORTED')
    await until('에이전트 연결 닫힘', () => agent.open === 0)
  })
})
