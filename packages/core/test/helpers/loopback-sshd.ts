import { once } from 'node:events'
import { connect, createServer, type AddressInfo } from 'node:net'
import { posix } from 'node:path'
import ssh2, { type Attributes, type Connection, type SFTPWrapper } from 'ssh2'

/**
 * **메모리 파일시스템을 가진 진짜 ssh2 서버.** 프로토콜 왕복은 진짜고 파일만 가짜다.
 *
 * OpenSSH `sftp-server` 에서 옮긴 성질 — `realpath` 는 마지막 이름이 없어도 답한다 · 모드 없는 `open` 은
 * `0666 & ~umask` · 모드 있는 `open` 은 `mode & ~umask` · `fsetstat` 은 umask 를 안 탄다. 진짜와 같은지는
 * 실 sshd 통합 시험이 본다.
 *
 * ⚠ ssh2 서버는 확장을 광고하지 못한다. `posix-rename` 광고는 클라이언트 쪽에서 넣는다(`advertised`).
 * ⚠ 연결은 ssh2 의 `'connection'` 으로 세지 않는다 — 상대 배너를 받은 뒤에야 난다. 원시 수락을 세고, 0 을 단언하기
 * 전에 `barrier()` 를 기다린다. 같은 리스너의 수락은 차례대로라 먼저 시작된 연결은 먼저 보인다.
 */
const { STATUS_CODE, OPEN_MODE } = ssh2.utils.sftp
const TYPE = { file: 0o100000, dir: 0o040000, link: 0o120000, fifo: 0o010000 } as const

export type Node = { kind: keyof typeof TYPE; mode: number; data: Buffer; target?: string }
export type LoopbackSshd = {
  port: number
  readonly nodes: Map<string, Node>
  /** 서버가 받은 요청. `OPEN /srv/a wx 600` 처럼 적는다. */
  readonly ops: string[]
  /** 이 요청에는 답하지 않는다. */
  readonly mute: Set<string>
  /** 요청이 처리되기 직전에 부른다. `true` 를 돌려주면 처리하지 않는다. */
  before: (op: string, sftp: SFTPWrapper, id: number) => boolean | undefined
  umask: number
  /** 원시 TCP 수락. 장벽도 하나로 센다. */
  accepts: number
  sessions: number
  execs: number
  closed: number
  conn: Connection | undefined
  /** 자기 연결이 수락될 때까지 기다린다. */
  barrier(): Promise<void>
  close(): void
}

class Status extends Error {
  constructor(readonly status: number) {
    super(`status ${String(status)}`)
  }
}

/** ssh2 의 키 생성기는 가끔 자기가 못 읽는 ed25519 키를 낸다(라운드110 실측) — 읽힐 때까지 만든다. */
export const keyPair = (): { private: string; blob: Buffer } => {
  for (;;) {
    const k = ssh2.utils.generateKeyPairSync('ed25519')
    const parsed = ssh2.utils.parseKey(k.private)
    if (!(parsed instanceof Error)) return { private: k.private, blob: parsed.getPublicSSH() }
  }
}

export const file = (text = '', mode = 0o644): Node => ({ kind: 'file', mode, data: Buffer.from(text) })
export const dir = (): Node => ({ kind: 'dir', mode: 0o755, data: Buffer.alloc(0) })
export const link = (target: string): Node => ({ kind: 'link', mode: 0o777, data: Buffer.alloc(0), target })
export const fifo = (): Node => ({ kind: 'fifo', mode: 0o644, data: Buffer.alloc(0) })

export async function startLoopbackSshd(hostKey: string, tree: Record<string, Node>, ident = 'OpenSSH_9.6'): Promise<LoopbackSshd> {
  const nodes = new Map<string, Node>([['/', dir()], ...Object.entries(tree)])
  const real = (p: string, lastMayMiss: boolean, hops = 0): string => {
    if (hops > 20) throw new Status(STATUS_CODE.NO_SUCH_FILE)
    let at = '/'
    const parts = p.split('/').filter((x) => x !== '')
    for (const [i, part] of parts.entries()) {
      if (nodes.get(at)?.kind !== 'dir') throw new Status(STATUS_CODE.NO_SUCH_FILE)
      const next = posix.join(at, part)
      const node = nodes.get(next)
      if (node?.kind === 'link') return real(posix.join(posix.resolve(at, node.target ?? ''), ...parts.slice(i + 1)), lastMayMiss, hops + 1)
      if (node === undefined && !(lastMayMiss && i === parts.length - 1)) throw new Status(STATUS_CODE.NO_SUCH_FILE)
      at = next
    }
    return at
  }
  /** 마지막 이름만 안 푼 경로 — `lstat` · `rename` · `unlink` 가 쓰는 자리다. */
  const named = (p: string): string => {
    const parent = real(posix.dirname(p), false)
    if (nodes.get(parent)?.kind !== 'dir') throw new Status(STATUS_CODE.NO_SUCH_FILE)
    return posix.join(parent, posix.basename(p))
  }
  const get = (p: string): Node => {
    const node = nodes.get(p)
    if (node === undefined) throw new Status(STATUS_CODE.NO_SUCH_FILE)
    return node
  }
  const attrsOf = (n: Node): Attributes => ({ mode: TYPE[n.kind] | n.mode, size: n.data.length, uid: 0, gid: 0, atime: 0, mtime: 0 })

  const fs: LoopbackSshd = {
    port: 0, nodes, ops: [], mute: new Set(), before: () => undefined, umask: 0o022,
    accepts: 0, sessions: 0, execs: 0, closed: 0, conn: undefined,
    barrier: async () => {
      const sock = connect(fs.port, '127.0.0.1')
      await once(sock, 'connect')
      while (!accepted.has(sock.localPort)) await new Promise((r) => setImmediate(r))
      sock.destroy()
    },
    close: () => void tcp.close(),
  }
  const serve = (sftp: SFTPWrapper): void => {
    const handles = new Map<number, Node>()
    let nextHandle = 0
    const held = (h: Buffer): Node => {
      const node = handles.get(h.readUInt32BE(0))
      if (node === undefined) throw new Status(STATUS_CODE.FAILURE)
      return node
    }
    const on = (name: string, label: (...a: never[]) => string, run: (id: number, ...a: never[]) => void): void => {
      sftp.on(name as 'OPEN', ((id: number, ...args: never[]) => {
        const op = `${name} ${label(...args)}`.trimEnd()
        fs.ops.push(op)
        if (fs.before(op, sftp, id) === true || fs.mute.has(name)) return
        try {
          run(id, ...args)
        } catch (e) {
          if (!(e instanceof Status)) throw e
          sftp.status(id, e.status)
        }
      }) as never)
    }
    const ok = (id: number): void => sftp.status(id, STATUS_CODE.OK)
    const same = (p: string): string => p

    on('REALPATH', same, (id, p: string) => sftp.name(id, [{ filename: real(p, true), longname: '', attrs: {} as Attributes }]))
    on('LSTAT', same, (id, p: string) => sftp.attrs(id, attrsOf(get(named(p)))))
    on('OPEN', (p: string, flags: number, attrs: Partial<Attributes>) =>
      `${p} ${(flags & OPEN_MODE.EXCL) === 0 ? 'r' : 'wx'} ${attrs.mode === undefined ? '-' : (attrs.mode & 0o7777).toString(8)}`,
    (id, p: string, flags: number, attrs: Partial<Attributes>) => {
      let node: Node
      if ((flags & OPEN_MODE.EXCL) === 0) node = get(real(p, false))
      else {
        const at = named(p)
        if (nodes.has(at)) throw new Status(STATUS_CODE.FAILURE)
        node = file('', (attrs.mode ?? 0o666) & 0o777 & ~fs.umask)
        nodes.set(at, node)
      }
      const h = Buffer.alloc(4)
      h.writeUInt32BE((nextHandle += 1), 0)
      handles.set(nextHandle, node)
      sftp.handle(id, h)
    })
    on('FSTAT', () => '', (id, h: Buffer) => sftp.attrs(id, attrsOf(held(h))))
    on('FSETSTAT', (_h: Buffer, a: Attributes) => (a.mode & 0o7777).toString(8), (id, h: Buffer, a: Attributes) => {
      held(h).mode = a.mode & 0o7777
      ok(id)
    })
    on('WRITE', (_h: Buffer, at: number, d: Buffer) => `${String(at)}+${String(d.length)}`, (id, h: Buffer, at: number, d: Buffer) => {
      const node = held(h)
      node.data = Buffer.concat([node.data.subarray(0, at), d])
      ok(id)
    })
    on('READ', (_h: Buffer, at: number, len: number) => `${String(at)}+${String(len)}`, (id, h: Buffer, at: number, len: number) => {
      const part = held(h).data.subarray(at, at + len)
      if (part.length === 0) throw new Status(STATUS_CODE.EOF)
      sftp.data(id, part)
    })
    on('CLOSE', () => '', (id, h: Buffer) => {
      held(h)
      handles.delete(h.readUInt32BE(0))
      ok(id)
    })
    on('REMOVE', same, (id, p: string) => {
      get(named(p))
      nodes.delete(named(p))
      ok(id)
    })
    on('EXTENDED', same, (id, _name: string, raw: Buffer) => {
      const len = raw.readUInt32BE(0)
      const [from, to] = [raw.toString('utf8', 4, 4 + len), raw.toString('utf8', 8 + len)].map(named) as [string, string]
      nodes.set(to, get(from))
      nodes.delete(from)
      ok(id)
    })
  }
  const server = new ssh2.Server({ hostKeys: [hostKey], ident }, (c) => {
    fs.conn = c
    c.on('error', () => undefined)
    c.on('close', () => void (fs.closed += 1))
    // 비밀번호는 시험 서버에서도 받지 않는다(불변조건 6).
    c.on('authentication', (a) => (a.method === 'publickey' ? a.accept() : a.reject(['publickey'])))
    c.on('session', (accept) => {
      fs.sessions += 1
      const session = accept()
      session.on('exec', () => void (fs.execs += 1))
      session.on('sftp', (ok) => {
        const sftp = ok()
        if (fs.before('SFTP', sftp, 0) !== true) serve(sftp)
      })
    })
  })
  const accepted = new Set<number | undefined>()
  const tcp = createServer((sock) => {
    fs.accepts += 1
    accepted.add(sock.remotePort)
    sock.on('error', () => undefined)
    server.injectSocket(sock)
  })
  await new Promise<void>((r) => tcp.listen(0, '127.0.0.1', () => r()))
  return Object.assign(fs, { port: (tcp.address() as AddressInfo).port })
}

/** 서버가 확장을 광고한 것처럼 만든다. 실제 rename 요청은 그대로 서버에 간다. */
export function advertised<C extends { sftp: unknown }>(client: C, value = '1'): C {
  const open = (client.sftp as (cb: (e: Error | undefined, s: { _extensions: object }) => void) => unknown).bind(client)
  client.sftp = (cb: (e: Error | undefined, s: { _extensions: object }) => void) =>
    open((e, s) => {
      if (e === undefined) s._extensions = { 'posix-rename@openssh.com': value }
      cb(e, s)
    })
  return client
}
