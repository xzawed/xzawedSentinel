import { createPublicKey } from 'node:crypto'
import { EventEmitter } from 'node:events'
import type { Socket } from 'node:net'
import type { Duplex } from 'node:stream'
import ssh2, { Client, type Algorithms, type BaseAgent } from 'ssh2'
import { SentinelError } from '../errors.js'

/**
 * **제시하는 알고리즘. 세 연결(exec · 터널 · 수확)이 같은 것을 쓴다 (B-165).**
 *
 * ssh2 기본값에서 셋을 뺀다. 앞의 둘은 **켤지를 원격이 고르고**, 고르면 이 프로세스가 통째로 멈추거나 죽는다:
 *
 *   압축          켜진 채 연결이 끊기면 ssh2 가 이미 해제한 zlib 핸들에 쓰다가 던진다. 우리 리스너가 닿지
 *                 않는 자리라 프로세스가 죽는다
 *   그룹 교환     원격이 보낸 소수를 Node 가 **메인 스레드에서** 검사한다. 고른 수에 따라 수십 초에서 수 분
 *                 동안 타이머까지 멈춘다. 호스트키를 보기 **전**이라 중간자도 할 수 있다
 *   SHA-1         호스트키의 `ssh-rsa` 서명과 MAC 둘 (B-213). RSA 호스트키는 `rsa-sha2-*` 서명으로 그대로 쓴다.
 *                 로그인 키의 서명은 이 목록이 못 막는다 — 그쪽은 아래 `LOGIN_ALGORITHMS` 가 막는다
 *
 * 대가: 뺀 것만 허용하는 서버에는 붙지 못한다(`SSH_CONNECT_FAILED`). 나가는 목록 전부는 `ssh-client.test.ts` 가 잠근다.
 */
export const ALGORITHMS: Algorithms = {
  kex: {
    remove: ['diffie-hellman-group-exchange-sha256', 'diffie-hellman-group-exchange-sha1'],
    append: [],
    prepend: [],
  },
  serverHostKey: { remove: ['ssh-rsa'], append: [], prepend: [] },
  hmac: { remove: ['hmac-sha1-etm@openssh.com', 'hmac-sha1'], append: [], prepend: [] },
  compress: ['none'],
}

/**
 * **로그인 키의 서명에 쓰는 방식 전부 (B-214).** 여기 없는 것은 나가지 않는다 — `ssh-rsa`(RSA 키인데 서버가 `rsa-sha2-*` 를 안다고 알리지
 * 않을 때 ssh2 가 고른다)와 `ssh-dss` 는 SHA-1 이다.
 */
const LOGIN_ALGORITHMS: ReadonlySet<unknown> = new Set([
  'ssh-ed25519',
  'ecdsa-sha2-nistp256',
  'ecdsa-sha2-nistp384',
  'ecdsa-sha2-nistp521',
  'rsa-sha2-256',
  'rsa-sha2-512',
])

/** ssh2 공개 타입에 없는 안쪽. `ssh-client.test.ts` 가 실물로 잠근다. */
type Stream = {
  on(event: 'error', listener: () => void): unknown
  push(chunk: unknown): boolean
}
type InnerChannel = Stream & {
  readonly stderr: Stream
  readonly incoming: { readonly window: number }
  readonly outgoing: { readonly packetSize: number }
}
type ChannelTable = { update(id: number, channel: InnerChannel): void }
type LoginKey = {
  readonly type: string
  getPublicPEM(): string
  verify(data: Buffer, signature: Buffer, hash: string): boolean | Error
}
type Signer = (data: Buffer, done: (signature: Buffer) => void) => void
type LoginSender = {
  authPK(username: string, key: LoginKey, algorithm?: string, sign?: Signer): void
  readonly _handlers?: { readonly USERAUTH_FAILURE?: (protocol: unknown, methodsLeft: readonly string[], partial: boolean) => void }
}

/** 작별을 보낸 뒤 원격이 TCP 를 닫아 줄 때까지 기다리는 시간. */
const FAREWELL_MS = 2_000

/**
 * **정중히 닫되 원격이 안 닫아 주면 우리가 끊는다 (B-169).**
 *
 * `end()` 는 작별과 FIN 을 보낼 뿐이라, 읽지 않는 원격은 우리 쪽 소켓을 끝없이 붙든다. 그 소켓 하나가
 * 서버 프로세스를 못 끝나게 한다. 그리고 `end()` 뒤의 `client.destroy()` 는 **아무것도 하지 않는다** —
 * ssh2 는 쓸 수 있는 소켓만 부순다. 그래서 소켓을 직접 쥔다.
 */
export function endClient(client: { end(): unknown }): void {
  const sock = (client as { _sock?: Socket })._sock
  try {
    client.end()
  } catch {
    // 이미 끊긴 연결을 닫는 것은 무해하다.
  }
  if (sock === undefined || sock.destroyed) return
  const cut = setTimeout(() => sock.destroy(), FAREWELL_MS)
  sock.once('close', () => clearTimeout(cut))
}

/**
 * **에이전트로 가는 연결을 우리 연결과 함께 닫는다 (B-203).**
 *
 * ssh2 는 물을 때마다 에이전트에 새로 붙고 답이 와야 놓는다. 시한도 취소도 그 연결에 닿지 않아, 답하지 않는
 * 에이전트에 부를 때마다 하나씩 쌓인다. 연결이 닫힌 뒤에 이어진 것도 바로 닫는다.
 *
 * 남는 것 하나: Cygwin · Git Bash 의 에이전트가 **악수 도중** 멈추면 그 소켓은 ssh2 안에만 있어 닿지 않는다(라운드127).
 */
function agentClosedWith(client: Client, socketPath: string): BaseAgent {
  const agent = ssh2.createAgent(socketPath) as BaseAgent & {
    getStream(cb: (err: Error | null | undefined, stream?: Duplex) => void): void
  }
  const open = new Set<Duplex>()
  let closed = false
  client.once('close', () => {
    closed = true
    for (const stream of open) stream.destroy()
  })
  const getStream = agent.getStream.bind(agent)
  agent.getStream = (cb) =>
    getStream((err, stream) => {
      cb(err, stream)
      if (stream === undefined) return
      open.add(stream)
      stream.once('close', () => open.delete(stream))
      if (closed) stream.destroy()
    })
  return agent
}

/** 앞의 0 을 떼고 주는 에이전트가 있다. 서명의 길이는 키의 길이와 같아야 한다(RFC 8017 §8.2) — 모자란 만큼 채운다. */
function padded(key: LoginKey, signature: Buffer): Buffer {
  const size = Math.ceil((createPublicKey(key.getPublicPEM()).asymmetricKeyDetails?.modulusLength ?? 0) / 8)
  return Buffer.concat([Buffer.alloc(Math.max(0, size - signature.length)), signature])
}

/**
 * **SHA-1 로 서명할 로그인 요청을 내보내지 않는다 (B-214).** 파일의 키도 에이전트의 키도 ssh2 의 `authPK` 하나로 나간다.
 *
 * 서버가 그 키를 거절한 것처럼 답해 **다음 키로 넘긴다.** 서명하는 자리에서 거절하면 연결이 통째로 끝나, 에이전트의 앞에 옛 키가
 * 하나 있다는 까닭으로 뒤의 멀쩡한 키를 못 쓴다. 끝내 실패하면 `connectReason` 이 까닭을 말하게 오류에 표를 단다.
 *
 * **이름만 보지 않는다.** `rsa-sha2-*` 를 모르는 옛 에이전트는 부탁을 무시하고 SHA-1 로 서명하는데, ssh2 는 그것을 부탁한 이름으로 보낸다.
 * 그래서 돌아온 RSA 서명은 보내기 전에 공개키로 확인한다.
 */
function refuseSha1Login(client: Client): void {
  const proto = (client as unknown as { _protocol?: LoginSender })._protocol
  const refused = proto?._handlers?.USERAUTH_FAILURE
  if (typeof proto?.authPK !== 'function' || typeof refused !== 'function') {
    client.destroy()
    throw new SentinelError('INTERNAL', 'ssh2 의 로그인 요청을 보내는 자리를 찾지 못했다 — 이 ssh2 판은 쓸 수 없다')
  }
  const send = proto.authPK.bind(proto)
  let skipped = false
  /** 서버에 내민 키의 수. 하나라도 있으면 실패는 서버의 거부이기도 하다. */
  let offered = 0
  const skip = (): void => {
    if (!skipped) client.prependOnceListener('error', (err) => void Object.assign(err, { sha1KeySkipped: offered > 0 ? 'some' : 'all' }))
    skipped = true
    refused(proto, [], false)
  }
  proto.authPK = (username, key, algorithm, sign) => {
    if (!LOGIN_ALGORITHMS.has(algorithm ?? key.type)) {
      skip()
      return
    }
    if (sign === undefined) offered += 1
    const hash = algorithm?.startsWith('rsa-sha2-') === true ? `sha${algorithm.slice('rsa-sha2-'.length)}` : undefined
    if (sign === undefined || hash === undefined) {
      send(username, key, algorithm, sign)
      return
    }
    send(username, key, algorithm, (data, done) =>
      sign(data, (signature) => {
        const full = padded(key, signature)
        if (key.verify(data, full, hash) === true) {
          done(full)
          return
        }
        offered -= 1
        skip()
      }),
    )
  }
}

/**
 * **채널이 생기는 순간부터 지키는 `Client` (B-165 · 라운드110).**
 *
 * 채널은 원격이 여는 것에 답하면 생기지만 우리 콜백은 그보다 늦다 — exec 은 원격이 **요청에까지 답해야**
 * 온다. 그 사이에 원격이 EOF 뒤 stderr 를 보내면 ssh2 가 닫힌 스트림에 밀어 넣어 `'error'` 가 나고, 듣는
 * 이가 없어 프로세스가 죽는다. 콜백에서 리스너를 다는 첫 고침은 그 절반만 막았다. 공개 표면으로는 닿지
 * 않으므로 ssh2 가 채널을 표에 올리는 자리를 감싼다.
 *
 * 오류를 버려도 결말은 잃지 않는다 — 그것은 `close` 와 `timeoutMs` 가 정한다.
 */
export function createClient(): Client {
  const client = new Client()
  const connect = client.connect.bind(client)
  client.connect = (cfg) => {
    connect(typeof cfg.agent === 'string' ? { ...cfg, agent: agentClosedWith(client, cfg.agent) } : cfg)
    const table = (client as unknown as { _chanMgr?: ChannelTable })._chanMgr
    if (typeof table?.update !== 'function') {
      // ssh2 가 바뀌어 지킬 자리를 잃었다. 방어 없이 붙느니 붙지 않는다.
      client.destroy()
      throw new SentinelError('INTERNAL', 'ssh2 의 채널 표를 찾지 못했다 — 이 ssh2 판은 쓸 수 없다')
    }
    refuseSha1Login(client)
    // ssh2 는 SSH 패킷 하나를 세 번에 나눠 쓴다(네이티브 모듈이 없을 때). 그냥 두면 TCP 가 앞 조각의 확인을 기다려 명령마다 왕복이 5번 넘게 더 든다(B-216).
    client.setNoDelay(true)
    const update = table.update.bind(table)
    table.update = (id, channel) => {
      // 0 이면 ssh2 의 쓰기가 한 바이트도 못 나아가며 무한히 돈다. 던지면 ssh2 가 연결 오류로 끝낸다.
      if (!(channel.outgoing.packetSize > 0)) throw new Error('원격이 최대 패킷 0 으로 채널을 열었다')
      // SFTP 채널의 `stderr` 는 ssh2 모듈에 하나뿐인 가짜다. 감싸면 여는 만큼 겹겹이 쌓이고 닫힌 연결까지 붙든다.
      const streams = channel.stderr instanceof EventEmitter ? [channel, channel.stderr] : [channel]
      for (const stream of streams) {
        stream.on('error', () => undefined)
        const push = stream.push.bind(stream)
        stream.push = (chunk) => {
          // ssh2 는 창이 **정확히** 0 일 때만 버린다. 넘겨 보내는 원격은 메모리를 끝없이 채울 수 있다.
          if (channel.incoming.window < 0) {
            client.destroy()
            return false
          }
          return push(chunk)
        }
      }
      update(id, channel)
    }
    return client
  }
  return client
}
