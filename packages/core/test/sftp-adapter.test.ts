import { createHash } from 'node:crypto'
import { getEventListeners, once } from 'node:events'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type AddressInfo, type Socket } from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import ssh2, { type Attributes, type SFTPWrapper } from 'ssh2'
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest'
import { parseConfig } from '../src/config/load.js'
import type { SentinelError } from '../src/errors.js'
import { createFileInventory } from '../src/inventory/file-inventory.js'
import type { ResolvedHost } from '../src/inventory/types.js'
import { localPrincipal } from '../src/principal.js'
import { createClient } from '../src/ssh/client.js'
import { createSsh2TransferAdapter, type SftpClientLike, type StageHooks } from '../src/ssh/sftp.js'
import { createMemoryTrustStore, type HostKeyStore } from '../src/ssh/trust-store.js'
import { MAX_TRANSFER_BYTES, SFTP_CHUNK_BYTES, TRANSFER_ABORTED_CLEANUP_MS, TRANSFER_CLEANUP_MS, tempNameOf } from '../src/transfer/limits.js'
import { issueTicket, redeemTicket, type TicketGrant, type TransferTicket } from '../src/transfer/ticket.js'
import { advertised, dir, fifo, file, keyPair, link, startLoopbackSshd, type LoopbackSshd, type Node } from './helpers/loopback-sshd.js'

/**
 * **진짜 어댑터를 메모리 파일을 가진 진짜 ssh2 서버에 붙인다.** 단언은 서버가 받은 요청(`ops`)과 서버의 파일(`nodes`)로
 * 한다 — 클라이언트 쪽 메서드 이름은 다른 문으로 비켜 갈 수 있다(라운드101 R2).
 *
 * ⚠ **시간은 시계를 돌려서 잰다.** 짧은 시한을 실제로 기다리면 느린 기계에서 다른 단계가 먼저 끝난다. 시한 시험은
 * 가짜 `setTimeout` 을 걸고 서버가 그 요청을 받은 **뒤에** 시계를 돌린다. 매달리는 결함은 vitest 의 시한이 잡는다.
 */

const { STATUS_CODE } = ssh2.utils.sftp

const HOST_KEY = keyPair()
const OTHER_KEY = keyPair()
const scratch = mkdtempSync(path.join(tmpdir(), 'sentinel-sftp-'))
const identityFile = path.join(scratch, 'id')
writeFileSync(identityFile, keyPair().private, { mode: 0o600 })
afterAll(() => rmSync(scratch, { recursive: true, force: true }))

const cleanups: (() => void)[] = []
afterEach(() => {
  vi.useRealTimers()
  for (const f of cleanups.splice(0).reverse()) f()
})

const ID = '0123456789abcdef0123456789abcdef'
const TEMP = `/srv/app/${tempNameOf(ID)}`
/** 실제로 울리지 않을 만큼 길다. 울려야 하는 시험은 시계를 돌린다. */
const LONG = 60_000
const sha256 = (b: Buffer): string => createHash('sha256').update(b).digest('hex')

const hostAt = (port: number): ResolvedHost =>
  createFileInventory(
    parseConfig({
      tenantId: 'local',
      hosts: [{ id: 'box', hostname: '127.0.0.1', port, user: 'deploy', auth: { kind: 'key', identityFile } }],
      policy: { autoAllow: [] },
    }),
  ).resolve(localPrincipal('local'), 'box')

/** 시험이 도는 동안 신뢰가 바뀔 수 있는 저장소. */
const trusting = (port: number, blob: Buffer): { store: HostKeyStore; trust: (b: Buffer) => void } => {
  const make = (b: Buffer): HostKeyStore => {
    const s = createMemoryTrustStore()
    s.put('local', {
      hostId: 'box', hostname: '127.0.0.1', port, keyType: 'ssh-ed25519', keyBlobBase64: b.toString('base64'),
      addedAt: '2026-12-27T00:00:00.000Z', addedBy: 'test',
    })
    return s
  }
  let current = make(blob)
  return {
    store: { ...current, get: (...a) => current.get(...a) },
    trust: (b) => void (current = make(b)),
  }
}

type Over = { grant?: Partial<TicketGrant>; hooks?: StageHooks; timeoutMs?: number; signal?: AbortSignal }
type Rig = {
  readonly fs: LoopbackSshd
  readonly host: ResolvedHost
  readonly trust: (b: Buffer) => void
  readonly clients: SftpClientLike[]
  readonly upload: (remotePath: string, data: Buffer, over?: Over) => ReturnType<ReturnType<typeof createSsh2TransferAdapter>['upload']>
  readonly download: (remotePath: string, over?: Over) => ReturnType<ReturnType<typeof createSsh2TransferAdapter>['download']>
  readonly redeemUpload: (t: TransferTicket) => Promise<unknown>
  readonly redeemDownload: (t: TransferTicket) => Promise<unknown>
}

const grantOf = (remotePath: string, data: Buffer, over: Partial<TicketGrant> = {}): TicketGrant => ({
  transferId: ID, beginSeq: 1, hostId: 'box', direction: 'upload', remotePath, remoteRoot: '/srv/app', data, sha256: sha256(data), ...over,
})

const rigAt = (fs: LoopbackSshd, extension: string | null = '1'): Rig => {
  const host = hostAt(fs.port)
  const { store, trust } = trusting(fs.port, HOST_KEY.blob)
  const clients: SftpClientLike[] = []
  const adapter = createSsh2TransferAdapter({
    store,
    tenantId: 'local',
    makeClient: () => {
      const raw = createClient()
      const client = (extension === null ? raw : advertised(raw, extension)) as unknown as SftpClientLike
      clients.push(client)
      cleanups.push(() => client.destroy())
      return client
    },
  })
  const opts = (over: Over) => ({ timeoutMs: over.timeoutMs ?? LONG, ...(over.hooks === undefined ? {} : { hooks: over.hooks }) })
  return {
    fs, host, trust, clients,
    upload: (remotePath, data, over = {}) =>
      adapter.upload(host, issueTicket(grantOf(remotePath, data, over.grant)), over.signal ?? new AbortController().signal, opts(over)),
    download: (remotePath, over = {}) =>
      adapter.download(
        host,
        issueTicket({ transferId: ID, beginSeq: 1, hostId: 'box', direction: 'download', remotePath, remoteRoot: '/srv/app', ...over.grant }),
        over.signal ?? new AbortController().signal,
        opts(over),
      ),
    redeemDownload: (t) => adapter.download(host, t, new AbortController().signal, { timeoutMs: LONG }),
    redeemUpload: (t) => adapter.upload(host, t, new AbortController().signal, { timeoutMs: LONG }),
  }
}

const rig = async (tree: Record<string, Node> = {}, extension: string | null = '1', ident?: string): Promise<Rig> => {
  const fs = await startLoopbackSshd(HOST_KEY.private, { '/srv': dir(), '/srv/app': dir(), ...tree }, ident)
  cleanups.push(() => fs.close(), () => void fs.conn?.end())
  return rigAt(fs, extension)
}

/** 거부를 값으로 받는다 — 코드 · 문장 · `detail` 을 같이 본다. */
const refusal = async (p: Promise<unknown>): Promise<SentinelError> => {
  try {
    await p
  } catch (e) {
    return e as SentinelError
  }
  throw new Error('거부되지 않았다')
}

/** 서버가 `op` 으로 시작하는 요청을 받으면 `act` 을 부른다. 돌려주는 약속은 그 순간 풀린다. */
const upon = (fs: LoopbackSshd, op: string, act: (sftp: SFTPWrapper, id: number, op: string) => boolean | void = () => undefined): Promise<void> => {
  const before = fs.before
  return new Promise((resolve) => {
    fs.before = (got, sftp, id) => {
      if (!got.startsWith(op)) return before(got, sftp, id)
      resolve()
      return act(sftp, id, got) === true || before(got, sftp, id) === true
    }
  })
}

type Inner = { outgoing: { id: number }; _protocol: { channelData(id: number, b: Buffer): void; channelEOF(id: number): void; channelClose(id: number): void } }
const innerOf = (sftp: SFTPWrapper): Inner => sftp as unknown as Inner
const REPLY = { HANDLE: 102, DATA: 103, NAME: 104, ATTRS: 105 } as const
/** 종류와 번호는 맞지만 몸이 잘린 답. ssh2 는 그 요청을 **지운 뒤에** 몸을 읽고, 콜백을 부르지 않은 채 채널을 닫는다. */
const cutShort = (sftp: SFTPWrapper, id: number, type: keyof typeof REPLY): true => {
  const b = Buffer.alloc(13)
  b.writeUInt32BE(9, 0)
  b[4] = REPLY[type]
  b.writeUInt32BE(id, 5)
  b.writeUInt32BE(1, 9)
  innerOf(sftp)._protocol.channelData(innerOf(sftp).outgoing.id, b)
  return true
}
const socketOf = (c: unknown): Socket => (c as { _sock: Socket })._sock
const names = (r: Rig): string[] => r.fs.ops.map((o) => o.split(' ')[0] ?? '')
const temps = (r: Rig): string[] => [...r.fs.nodes.keys()].filter((p) => p.includes('.sentinel-'))
const fakeClock = (): void => void vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
const NEW = Buffer.from('new bytes')

describe('업로드 — 표 없이는 연결하지 않는다 (불변조건 1)', () => {
  const good = (over: Partial<TicketGrant> = {}): TransferTicket => issueTicket(grantOf('/srv/app/a.txt', NEW, over))
  const without = (key: 'data' | 'sha256'): TransferTicket => {
    const grant = { ...grantOf('/srv/app/a.txt', NEW) }
    delete grant[key]
    return issueTicket(grant)
  }

  it.each<[string, (r: Rig) => TransferTicket]>([
    ['없다', () => undefined as never],
    ['모양만 같다', () => Object.freeze({ transferId: good().transferId }) as TransferTicket],
    ['이미 썼다', (r) => {
      const t = good()
      redeemTicket(t, r.host)
      return t
    }],
    ['방향이 다르다', () => good({ direction: 'download' })],
    ['바이트가 없다', () => without('data')],
    ['sha256 이 없다', () => without('sha256')],
    ['transferId 가 경로 조각이다', () => good({ transferId: '../x' })],
    ['transferId 가 대문자다', () => good({ transferId: ID.toUpperCase() })],
  ])('%s → INTERNAL 이고 서버는 연결을 받지 않는다', async (_label, make) => {
    const r = await rig()
    expect(await refusal(r.redeemUpload(make(r)))).toMatchObject({ code: 'INTERNAL' })
    await r.fs.barrier()
    expect(r.fs.accepts).toBe(1) // 장벽뿐이다
    expect(r.clients).toHaveLength(0)
  })
})

describe('업로드 — 쓰기 전에 서버를 본다', () => {
  it.each([
    ['광고하지 않는다', null],
    ['다른 판을 광고한다', '2'],
  ])('posix-rename 을 %s → 아무것도 보내지 않는다', async (_label, extension) => {
    const r = await rig({}, extension)
    expect(await refusal(r.upload('/srv/app/a.txt', NEW))).toMatchObject({ code: 'SFTP_UNSUPPORTED', detail: { stage: 'sftp' } })
    expect(r.fs.ops).toEqual([])
  })

  it.each([
    ['서브시스템을', false],
    ['채널을', true],
  ])('%s 거절하는 서버 → SFTP_UNSUPPORTED 이고 까닭은 detail 에 있다', async (_label, refuseChannel) => {
    const server = new ssh2.Server({ hostKeys: [HOST_KEY.private] }, (c) => {
      c.on('error', () => undefined)
      c.on('authentication', (a) => a.accept())
      // `sftp` 를 듣지 않는 세션은 ssh2 가 그 요청을 거절한다.
      c.on('session', (accept, reject) => void (refuseChannel ? reject() : accept()))
    })
    cleanups.push(() => void server.close())
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', () => done()))
    const { port } = server.address() as AddressInfo
    const e = await refusal(rigAt({ port } as LoopbackSshd).upload('/srv/app/a.txt', NEW))
    expect(e).toMatchObject({ code: 'SFTP_UNSUPPORTED', detail: { stage: 'sftp', why: expect.any(String) as string } })
  })

  it('다른 호스트키 → HOST_KEY_MISMATCH 이고 SFTP 는 열리지 않는다 (불변조건 2)', async () => {
    const r = await rig()
    r.trust(OTHER_KEY.blob)
    expect(await refusal(r.upload('/srv/app/a.txt', NEW))).toMatchObject({
      code: 'HOST_KEY_MISMATCH', detail: { stage: 'connect', offered: expect.any(String) as string },
    })
    expect(r.fs.ops).toEqual([])
    expect(r.fs.sessions).toBe(0)
  })

  it('전송 중 키 재협상에서 거절된 키는 끊김으로 접히지 않는다', async () => {
    const r = await rig()
    void upon(r.fs, 'WRITE', () => {
      r.trust(OTHER_KEY.blob)
      ;(r.fs.conn as unknown as { rekey: () => void }).rekey()
      return true
    })
    expect(await refusal(r.upload('/srv/app/a.txt', NEW))).toMatchObject({ code: 'HOST_KEY_MISMATCH', detail: { stage: 'write' } })
  })

  it('rename 중에 거절된 키 — 두 문장이 마침표 하나로 이어진다', async () => {
    const r = await rig()
    void upon(r.fs, 'EXTENDED', () => {
      r.trust(OTHER_KEY.blob)
      ;(r.fs.conn as unknown as { rekey: () => void }).rekey()
      return true
    })
    const e = await refusal(r.upload('/srv/app/a.txt', NEW))
    expect(e).toMatchObject({ code: 'HOST_KEY_MISMATCH', detail: { stage: 'rename', placed: 'unknown' } })
    expect(e.message).toMatch(/[^.]\. 이름이 이미 바뀌었을 수 있다/)
  })
})

describe('업로드 — 어디에 놓는가', () => {
  it('승인한 이름이 링크면 거부한다 — 가리키는 파일도 링크도 그대로다 (F351)', async () => {
    const r = await rig({ '/srv/app/real': file('old'), '/srv/app/ln': link('real') })
    const e = await refusal(r.upload('/srv/app/ln', NEW))
    expect(e).toMatchObject({ code: 'TRANSFER_SOURCE_INVALID', detail: { stage: 'open' } })
    expect(e.message).toContain('링크')
    expect(names(r)).not.toContain('OPEN')
    expect(r.fs.nodes.get('/srv/app/real')?.data.toString()).toBe('old')
    expect(r.fs.nodes.get('/srv/app/ln')?.target).toBe('real')
  })

  it('포함 판정과 종류 판정 사이에 깔린 링크도 거부한다', async () => {
    const r = await rig({ '/etc': dir(), '/etc/secret': file('keep') })
    const afterContain = (): Promise<void> => {
      r.fs.nodes.set('/srv/app/a.txt', link('/etc/secret'))
      return Promise.resolve()
    }
    expect(await refusal(r.upload('/srv/app/a.txt', NEW, { hooks: { afterContain } }))).toMatchObject({ code: 'TRANSFER_SOURCE_INVALID' })
    expect(names(r)).not.toContain('OPEN')
  })

  it('판정 뒤에 깔린 링크는 이름만 바뀌고 밖의 파일은 그대로다', async () => {
    const r = await rig({ '/etc': dir(), '/etc/secret': file('keep') })
    let laid = false
    await r.upload('/srv/app/a.txt', NEW, {
      hooks: {
        beforeRename: () => {
          laid = names(r).includes('CLOSE') && !names(r).includes('EXTENDED')
          r.fs.nodes.set('/srv/app/a.txt', link('/etc/secret'))
          return Promise.resolve()
        },
      },
    })
    expect(laid).toBe(true)
    expect(r.fs.nodes.get('/etc/secret')?.data.toString()).toBe('keep')
    expect(r.fs.nodes.get('/srv/app/a.txt')).toMatchObject({ kind: 'file', data: NEW })
  })

  it('중간 디렉터리 링크가 루트 안이면 따라간다', async () => {
    const r = await rig({ '/srv/app/v42': dir(), '/srv/app/current': link('v42') })
    expect(await r.upload('/srv/app/current/a.txt', NEW)).toEqual({
      remoteResolved: '/srv/app/v42/a.txt', bytes: NEW.length, sha256: sha256(NEW),
    })
    expect(r.fs.nodes.get('/srv/app/v42/a.txt')?.data).toEqual(NEW)
    await vi.waitFor(() => expect(r.fs.closed).toBe(1))
  })

  it('중간 디렉터리 링크가 밖이면 거부하고 문장은 풀린 경로를 말하지 않는다', async () => {
    const r = await rig({ '/outside': dir(), '/srv/app/out': link('/outside') })
    const e = await refusal(r.upload('/srv/app/out/a.txt', NEW))
    expect(e).toMatchObject({ code: 'PATH_OUTSIDE_ROOT', detail: { stage: 'contain', remoteResolved: '/outside/a.txt' } })
    expect(e.message).not.toContain('/outside')
    expect(names(r)).toEqual(['REALPATH', 'REALPATH'])
  })

  it('루트 자체가 링크여도 풀린 쪽끼리 비교한다', async () => {
    const r = await rig({ '/data': dir(), '/data/app': dir(), '/srv/app': link('/data/app') })
    expect((await r.upload('/srv/app/a.txt', NEW)).remoteResolved).toBe('/data/app/a.txt')
  })

  it.each([
    ['디렉터리', dir()],
    ['FIFO', fifo()],
  ])('대상이 %s 면 아무것도 만들기 전에 거부한다', async (_label, node) => {
    const r = await rig({ '/srv/app/x': node })
    expect(await refusal(r.upload('/srv/app/x', NEW))).toMatchObject({ code: 'TRANSFER_SOURCE_INVALID', detail: { stage: 'open' } })
    expect(names(r)).not.toContain('OPEN')
  })

  it('루트가 `/` 여도 임시 이름은 정규형이다 (B-40)', async () => {
    const r = await rig()
    expect((await r.upload('/a.txt', NEW, { grant: { remoteRoot: '/' } })).remoteResolved).toBe('/a.txt')
    expect(r.fs.ops).toContain(`OPEN /${tempNameOf(ID)} wx 600`)
  })
})

describe('업로드 — 모드 (후속 계획 결정 7)', () => {
  it.each([
    ['600', 0o600, 0o600],
    ['755', 0o755, 0o755],
    ['664', 0o664, 0o664],
    ['4755', 0o4755, 0o755],
  ])('덮어쓴 파일은 rwx 비트를 지키고 임시 파일은 늘 600 으로 연다 — %s', async (_label, was, now) => {
    const r = await rig({ '/srv/app/a.txt': file('old', was) })
    await r.upload('/srv/app/a.txt', NEW)
    expect(r.fs.nodes.get('/srv/app/a.txt')).toMatchObject({ mode: now, data: NEW })
    expect(r.fs.ops.filter((o) => o.startsWith('OPEN'))).toEqual([`OPEN ${TEMP} wx 600`])
  })

  it.each([
    ['022 → 644', 0o022, 0o644],
    ['027 → 640', 0o027, 0o640],
    ['077 → 600', 0o077, 0o600],
    ['002 → 664', 0o002, 0o664],
  ])('새 파일은 서버의 기본 모드를 받는다 — umask %s', async (_label, umask, mode) => {
    const r = await rig()
    r.fs.umask = umask
    await r.upload('/srv/app/a.txt', NEW)
    expect(r.fs.nodes.get('/srv/app/a.txt')).toMatchObject({ mode, data: NEW })
    expect(temps(r)).toEqual([])
  })

  it('새 파일의 요청 순서 — 바이트는 600 인 파일에만 들어가고 모드는 이름을 놓기 전에 바뀐다', async () => {
    const r = await rig()
    await r.upload('/srv/app/a.txt', NEW)
    expect(r.fs.ops).toEqual([
      'REALPATH /srv/app', 'REALPATH /srv/app', 'LSTAT /srv/app/a.txt',
      `OPEN ${TEMP} wx -`, 'FSTAT', 'CLOSE', `REMOVE ${TEMP}`,
      `OPEN ${TEMP} wx 600`, `WRITE 0+${String(NEW.length)}`, 'FSETSTAT 644', 'CLOSE',
      'EXTENDED posix-rename@openssh.com',
    ])
  })
})

describe('업로드 — 바이트 (불변조건 8)', () => {
  it('조각은 ssh2 가 나누지 않는 크기다 — 요청이 정확히 셋 (F354)', async () => {
    const data = Buffer.alloc(SFTP_CHUNK_BYTES * 2 + 1, 'abcdefg')
    const r = await rig()
    await r.upload('/srv/app/big', data)
    const n = String(SFTP_CHUNK_BYTES)
    expect(r.fs.ops.filter((o) => o.startsWith('WRITE'))).toEqual([
      `WRITE 0+${n}`, `WRITE ${n}+${n}`, `WRITE ${String(SFTP_CHUNK_BYTES * 2)}+1`,
    ])
    expect(r.fs.nodes.get('/srv/app/big')?.data.equals(data)).toBe(true)
  })

  it('OpenSSH 가 아닌 서버에는 ssh2 가 나눠 보내고 바이트는 같다 (오탐 가드)', async () => {
    const data = Buffer.alloc(SFTP_CHUNK_BYTES + 1, 'abcdefg')
    const r = await rig({}, '1', 'other')
    await r.upload('/srv/app/big', data)
    expect(r.fs.nodes.get('/srv/app/big')?.data.equals(data)).toBe(true)
  })

  it('빈 파일은 쓰지 않고 놓는다', async () => {
    const r = await rig()
    expect(await r.upload('/srv/app/empty', Buffer.alloc(0))).toMatchObject({
      bytes: 0, sha256: 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
    })
    expect(names(r)).not.toContain('WRITE')
    expect(r.fs.nodes.get('/srv/app/empty')?.data).toHaveLength(0)
  })

  it('승인 뒤 바뀐 바이트에는 이름을 주지 않는다', async () => {
    const r = await rig({ '/srv/app/a.txt': file('old') })
    const data = Buffer.from('approved')
    void upon(r.fs, 'OPEN', () => void (data[0] = 0))
    expect(await refusal(r.upload('/srv/app/a.txt', data))).toMatchObject({ code: 'INTERNAL', detail: { stage: 'rename' } })
    expect(r.fs.nodes.get('/srv/app/a.txt')?.data.toString()).toBe('old')
    expect(names(r)).not.toContain('EXTENDED')
    expect(temps(r)).toEqual([])
  })
})

describe('업로드 — 원격의 답을 믿지 않는다', () => {
  it.each(['', 'srv/app', '/srv/app/../x', '/srv/app/'])('realpath 가 %j 로 답하면 멈춘다 (F355)', async (answer) => {
    const r = await rig()
    void upon(r.fs, 'REALPATH', (sftp, id) => {
      sftp.name(id, [{ filename: answer, longname: '', attrs: {} as Attributes }])
      return true
    })
    expect(await refusal(r.upload('/srv/app/a.txt', NEW))).toMatchObject({ code: 'TRANSFER_FAILED', detail: { stage: 'realpath' } })
    expect(names(r)).not.toContain('LSTAT')
  })

  it.each<[string, (sftp: SFTPWrapper, id: number) => void]>([
    ['속성 없는 성공', (sftp, id) => sftp.status(id, STATUS_CODE.OK)],
    ['모드 없는 속성', (sftp, id) => sftp.attrs(id, { size: 3 } as Attributes)],
  ])('링크인 대상에 %s 로 답해도 없는 파일로 읽지 않는다', async (_label, answer) => {
    const r = await rig({ '/srv/app/real': file('old'), '/srv/app/ln': link('real') })
    void upon(r.fs, 'LSTAT', (sftp, id) => {
      answer(sftp, id)
      return true
    })
    expect(await refusal(r.upload('/srv/app/ln', NEW))).toMatchObject({ code: 'TRANSFER_FAILED', detail: { stage: 'open' } })
    expect(names(r)).not.toContain('OPEN')
    expect(r.fs.nodes.get('/srv/app/ln')?.kind).toBe('link')
  })

  it.each(['FSTAT', 'OPEN'])('%s 에 값 없이 성공이라고만 답하면 멈춘다', async (op) => {
    const r = await rig()
    void upon(r.fs, op, (sftp, id) => {
      sftp.status(id, STATUS_CODE.OK)
      return true
    })
    const e = await refusal(r.upload('/srv/app/a.txt', NEW))
    expect(e).toMatchObject({ code: 'TRANSFER_FAILED', detail: { stage: 'open' } })
    expect(e.message).toContain('원격의 답에')
    expect(names(r)).not.toContain('WRITE')
    expect(temps(r)).toEqual([])
  })

  it.each<[string, keyof typeof REPLY, string, object]>([
    ['REALPATH', 'NAME', 'realpath', {}],
    ['LSTAT', 'ATTRS', 'open', {}],
    ['OPEN', 'HANDLE', 'open', { tempLeft: TEMP }],
    ['FSTAT', 'ATTRS', 'open', { tempLeft: TEMP }],
    ['WRITE', 'ATTRS', 'write', { tempLeft: TEMP }],
    ['EXTENDED', 'ATTRS', 'rename', { tempLeft: TEMP, placed: 'unknown' }],
  ])('%s 에 몸이 잘린 %s 로 답하면 시한을 기다리지 않는다', async (op, type, stage, left) => {
    const r = await rig()
    void upon(r.fs, op, (sftp, id) => cutShort(sftp, id, type))
    const e = await refusal(r.upload('/srv/app/a.txt', NEW))
    expect(e.code).toBe('TRANSFER_FAILED')
    expect(e.message).toContain('답이 없거나 틀렸다')
    expect(e.detail).toEqual({
      why: `Malformed ${type} packet`, stage,
      ...(stage === 'realpath' ? {} : { remoteResolved: '/srv/app/a.txt' }),
      ...left,
    })
  })

  it('정리하는 동안의 잘린 답도 정리 상한을 기다리지 않는다', async () => {
    fakeClock() // 상한은 울리지 않는다 — 매달리면 vitest 의 시한이 잡는다
    const r = await rig({ '/srv/app/a.txt': file('old') })
    void upon(r.fs, 'FSETSTAT', (sftp, id) => {
      sftp.status(id, STATUS_CODE.PERMISSION_DENIED)
      return true
    })
    void upon(r.fs, 'REMOVE', (sftp, id) => cutShort(sftp, id, 'ATTRS'))
    const e = await refusal(r.upload('/srv/app/a.txt', NEW))
    expect(e).toMatchObject({ code: 'TRANSFER_FAILED', detail: { stage: 'write', tempLeft: TEMP } })
    expect(e.message).toContain('상태 3')
  })

  it('경로 없는 답을 끊김이라고만 말하지 않는다', async () => {
    const r = await rig()
    void upon(r.fs, 'REALPATH', (sftp, id) => {
      sftp.name(id, [])
      return true
    })
    const e = await refusal(r.upload('/srv/app/a.txt', NEW))
    expect(e).toMatchObject({ code: 'TRANSFER_FAILED', detail: { stage: 'realpath' } })
    expect(e.message).toContain('틀렸다')
  })
})

describe('업로드 — 부모를 풀 수 없다 (검토 초점 4)', () => {
  it.each([
    ['없는 폴더', '/srv/app/none/a.txt'],
    ['두 겹 없는 폴더', '/srv/app/none/none/a.txt'],
    ['폴더 자리의 파일', '/srv/app/f/a.txt'],
    ['끊긴 링크', '/srv/app/dangling/a.txt'],
    ['도는 링크', '/srv/app/loop/a.txt'],
  ])('%s → 같은 문장이고 남긴 것이 없다', async (_label, target) => {
    const r = await rig({ '/srv/app/f': file('x'), '/srv/app/dangling': link('/srv/app/none'), '/srv/app/loop': link('loop') })
    const e = await refusal(r.upload(target, NEW))
    expect(e).toMatchObject({ code: 'TRANSFER_FAILED' })
    expect(e.message).toContain('부모 폴더')
    expect(e.detail).not.toHaveProperty('tempLeft')
    expect(temps(r)).toEqual([])
  })

  it.each<[string, string, (r: Rig, sftp: SFTPWrapper, id: number) => void]>([
    ['끊기면', '연결이 끊겼거나', (r) => void r.fs.conn?.end()],
    ['권한이 없으면', '상태 3', (_r, sftp, id) => sftp.status(id, STATUS_CODE.PERMISSION_DENIED)],
  ])('%s 폴더가 없다고 말하지 않는다', async (_label, says, act) => {
    const r = await rig()
    void upon(r.fs, 'REALPATH', (sftp, id) => {
      act(r, sftp, id)
      return true
    })
    const e = await refusal(r.upload('/srv/app/a.txt', NEW))
    expect(e).toMatchObject({ code: 'TRANSFER_FAILED', detail: { stage: 'realpath' } })
    expect(e.message).toContain(says)
    expect(e.message).not.toContain('부모 폴더')
  })
})

describe('업로드 — 답하지 않는 원격 (F94)', () => {
  /** 서버가 `op` 을 받은 뒤에 시한을 넘긴다. */
  const timedOutAt = async (r: Rig, op: string): Promise<SentinelError> => {
    fakeClock()
    const reached = upon(r.fs, op, () => true)
    const p = refusal(r.upload('/srv/app/a.txt', NEW))
    await reached
    vi.advanceTimersByTime(LONG)
    return p
  }

  it.each(['WRITE', 'FSETSTAT'])('%s 에 답이 없으면 TIMEOUT 이고, 끊기 전에 임시 파일을 지운다', async (op) => {
    const r = await rig({ '/srv/app/a.txt': file('old') })
    const e = await timedOutAt(r, op)
    expect(e).toMatchObject({ code: 'TIMEOUT' })
    expect(socketOf(r.clients[0]).destroyed).toBe(true)
    expect(names(r).slice(-2)).toEqual(['CLOSE', 'REMOVE'])
    expect(e.detail).not.toHaveProperty('tempLeft')
    expect(temps(r)).toEqual([])
    expect(r.fs.nodes.get('/srv/app/a.txt')?.data.toString()).toBe('old')
    vi.useRealTimers()
    await vi.waitFor(() => expect(r.fs.closed).toBe(1))
  })

  it('OPEN 을 처리하고 답만 안 해도 생긴 임시 파일을 지운다', async () => {
    const r = await rig({ '/srv/app/a.txt': file('old') })
    void upon(r.fs, 'OPEN', () => void r.fs.nodes.set(TEMP, file()))
    const e = await timedOutAt(r, 'OPEN')
    expect(e).toMatchObject({ code: 'TIMEOUT', detail: { stage: 'open' } })
    expect(e.detail).not.toHaveProperty('tempLeft')
    expect(names(r)).toContain('REMOVE')
    expect(temps(r)).toEqual([])
  })

  it('같은 임시 이름이 이미 있으면 거부하고 그 파일은 지우지 않는다', async () => {
    const r = await rig({ '/srv/app/a.txt': file('old'), [TEMP]: file('남의 것') })
    const e = await refusal(r.upload('/srv/app/a.txt', NEW))
    expect(e).toMatchObject({ code: 'TRANSFER_FAILED', detail: { stage: 'open' } })
    expect(e.detail).not.toHaveProperty('tempLeft')
    expect(names(r)).not.toContain('REMOVE')
    expect(r.fs.nodes.get(TEMP)?.data.toString()).toBe('남의 것')
  })

  it('정리에도 답이 없으면 정리 상한에서 끝내고 남은 이름을 적는다', async () => {
    const r = await rig({ '/srv/app/a.txt': file('old') })
    const cleaning = upon(r.fs, 'REMOVE', () => true)
    const failed = timedOutAt(r, 'WRITE')
    await cleaning
    vi.advanceTimersByTime(TRANSFER_CLEANUP_MS)
    expect(await failed).toMatchObject({ code: 'TIMEOUT', detail: { stage: 'write', tempLeft: TEMP } })
    vi.useRealTimers()
    await vi.waitFor(() => expect(r.fs.closed).toBe(1))
  })

  /** 서버가 멈출 때의 모양이다. 프로세스가 먼저 끝나면 결말도 남은 이름도 기록되지 않는다. */
  it.each([
    ['WRITE', { stage: 'write', tempLeft: TEMP }],
    ['EXTENDED', { stage: 'rename', tempLeft: TEMP, placed: 'unknown' }],
  ])('%s 중에 취소되고 정리에도 답이 없으면 짧은 상한에서 끝낸다', async (op, detail) => {
    fakeClock()
    const r = await rig({ '/srv/app/a.txt': file('old') })
    const ac = new AbortController()
    void upon(r.fs, op, () => {
      ac.abort()
      return true
    })
    const cleaning = upon(r.fs, 'REMOVE', () => true)
    const failed = refusal(r.upload('/srv/app/a.txt', NEW, { signal: ac.signal }))
    await cleaning
    vi.advanceTimersByTime(TRANSFER_ABORTED_CLEANUP_MS)
    const e = await failed
    expect(e).toMatchObject({ code: 'ABORTED' })
    expect(e.detail).toMatchObject(detail)
  })

  it('다른 까닭으로 정리하던 중에 취소되면 거기서부터 짧은 상한을 잰다', async () => {
    fakeClock()
    const r = await rig({ '/srv/app/a.txt': file('old') })
    const ac = new AbortController()
    void upon(r.fs, 'FSETSTAT', (sftp, id) => {
      sftp.status(id, STATUS_CODE.PERMISSION_DENIED)
      return true
    })
    const cleaning = upon(r.fs, 'REMOVE', () => true)
    const failed = refusal(r.upload('/srv/app/a.txt', NEW, { signal: ac.signal }))
    await cleaning
    vi.advanceTimersByTime(TRANSFER_ABORTED_CLEANUP_MS)
    ac.abort()
    vi.advanceTimersByTime(TRANSFER_ABORTED_CLEANUP_MS)
    expect(await failed).toMatchObject({ code: 'TRANSFER_FAILED', detail: { stage: 'write', tempLeft: TEMP } })
    expect(getEventListeners(ac.signal, 'abort')).toEqual([])
    expect(vi.getTimerCount()).toBe(0)
  })

  it('취소되지 않았으면 짧은 상한에서 포기하지 않는다', async () => {
    fakeClock()
    const r = await rig({ '/srv/app/a.txt': file('old') })
    void upon(r.fs, 'FSETSTAT', (sftp, id) => {
      sftp.status(id, STATUS_CODE.PERMISSION_DENIED)
      return true
    })
    let answer = (): void => undefined
    const cleaning = upon(r.fs, 'REMOVE', (sftp, id) => {
      answer = () => sftp.status(id, STATUS_CODE.OK)
      return true
    })
    const failed = refusal(r.upload('/srv/app/a.txt', NEW))
    await cleaning
    vi.advanceTimersByTime(TRANSFER_CLEANUP_MS - 1)
    answer()
    expect((await failed).detail).not.toHaveProperty('tempLeft')
  })

  it('정리하는 동안 울린 시한이 진짜 원인을 덮지 않는다', async () => {
    fakeClock()
    const r = await rig({ '/srv/app/a.txt': file('old') })
    void upon(r.fs, 'FSETSTAT', (sftp, id) => {
      sftp.status(id, STATUS_CODE.PERMISSION_DENIED)
      return true
    })
    const cleaning = upon(r.fs, 'REMOVE', () => true)
    const failed = refusal(r.upload('/srv/app/a.txt', NEW, { timeoutMs: TRANSFER_CLEANUP_MS - 1 }))
    await cleaning
    vi.advanceTimersByTime(TRANSFER_CLEANUP_MS)
    const e = await failed
    expect(e).toMatchObject({ code: 'TRANSFER_FAILED', detail: { stage: 'write' } })
    expect(e.message).toContain('상태 3')
  })

  it('연결 중의 시한은 취소가 아니라 TIMEOUT 이다', async () => {
    fakeClock()
    let accepted = (): void => undefined
    const reached = new Promise<void>((done) => void (accepted = done))
    const silent = createServer((s) => {
      s.on('error', () => undefined)
      cleanups.push(() => void s.destroy())
      accepted()
    })
    cleanups.push(() => void silent.close())
    await new Promise<void>((done) => silent.listen(0, '127.0.0.1', () => done()))
    const p = refusal(rigAt({ port: (silent.address() as AddressInfo).port } as LoopbackSshd).upload('/srv/app/a.txt', NEW))
    await reached
    vi.advanceTimersByTime(LONG)
    expect(await p).toMatchObject({ code: 'TIMEOUT', detail: { stage: 'connect' } })
  })

  it('쓰는 중에 취소하면 ABORTED 이고 임시 파일도 타이머도 남지 않는다', async () => {
    fakeClock()
    const r = await rig()
    const ac = new AbortController()
    void upon(r.fs, 'WRITE', () => {
      ac.abort()
      return true
    })
    expect(await refusal(r.upload('/srv/app/a.txt', NEW, { signal: ac.signal }))).toMatchObject({ code: 'ABORTED' })
    expect(temps(r)).toEqual([])
    const sock = socketOf(r.clients[0])
    if (!sock.closed) await once(sock, 'close')
    expect(vi.getTimerCount()).toBe(0)
  })

  /** ssh2 의 `destroy()` 는 쓸 수 있는 소켓만 부순다. FIN 을 받은 소켓은 못 보낸 것이 남은 채로 프로세스를 붙든다. */
  it('원격이 FIN 만 보내고 읽지 않아도 우리 쪽 소켓은 끝난다 (B-169)', async () => {
    fakeClock()
    const r = await rig()
    const reached = upon(r.fs, 'WRITE', () => {
      // 원격이 읽지 않아 빠지지 않는 소켓. 커널 버퍼의 크기에 기대지 않고 만든다.
      const sock = socketOf(r.clients[0]) as unknown as { _write: () => void; _writev: () => void; write: (s: string) => void }
      sock._write = sock._writev = () => undefined
      sock.write('x')
      socketOf(r.fs.conn).end()
      return true
    })
    const p = refusal(r.upload('/srv/app/a.txt', NEW))
    await reached
    const sock = socketOf(r.clients[0])
    await once(sock, 'end')
    await vi.advanceTimersByTimeAsync(LONG)
    await vi.advanceTimersByTimeAsync(TRANSFER_CLEANUP_MS)
    expect(await p).toMatchObject({ code: 'TIMEOUT', detail: { tempLeft: TEMP } })
    await vi.advanceTimersByTimeAsync(TRANSFER_CLEANUP_MS)
    expect(sock.destroyed).toBe(true)
  })

  it('이름을 놓기 직전에 취소하면 rename 을 보내지 않는다', async () => {
    const r = await rig({ '/srv/app/a.txt': file('old') })
    const ac = new AbortController()
    const beforeRename = (): Promise<void> => {
      ac.abort()
      return Promise.resolve()
    }
    const e = await refusal(r.upload('/srv/app/a.txt', NEW, { signal: ac.signal, hooks: { beforeRename } }))
    expect(e).toMatchObject({ code: 'ABORTED', detail: { stage: 'rename' } })
    expect(e.detail).not.toHaveProperty('placed')
    expect(names(r)).not.toContain('EXTENDED')
    expect(r.fs.nodes.get('/srv/app/a.txt')?.data.toString()).toBe('old')
    expect(temps(r)).toEqual([])
  })

  /** 남은 타이머는 프로세스를 시한까지 붙들고, 남은 리스너는 요청마다 하나씩 쌓인다. */
  it.each([
    ['성공', false],
    ['실패', true],
  ])('%s 뒤에 타이머도 취소 리스너도 남지 않는다', async (_label, fails) => {
    fakeClock()
    const add = vi.spyOn(EventTarget.prototype, 'addEventListener')
    cleanups.push(() => add.mockRestore())
    const r = await rig({ '/srv/app/a.txt': file('old') })
    if (fails) {
      void upon(r.fs, 'FSETSTAT', (sftp, id) => {
        sftp.status(id, STATUS_CODE.PERMISSION_DENIED)
        return true
      })
    }
    const { signal } = new AbortController()
    const done = r.upload('/srv/app/a.txt', Buffer.alloc(SFTP_CHUNK_BYTES * 2 + 1), { signal })
    await (fails ? refusal(done) : done)
    const signals = new Set(add.mock.contexts.filter((c) => c instanceof AbortSignal))
    expect(signals).toContain(signal)
    expect(signals.size).toBeGreaterThan(1) // 안쪽 신호도 봤다
    expect([...signals].map((s) => getEventListeners(s, 'abort').length)).toEqual([...signals].map(() => 0))
    const sock = socketOf(r.clients[0])
    if (!sock.closed) await once(sock, 'close')
    expect(vi.getTimerCount()).toBe(0)
  })

  it('이미 취소된 요청은 연결하지 않는다', async () => {
    const r = await rig()
    expect(await refusal(r.upload('/srv/app/a.txt', NEW, { signal: AbortSignal.abort() }))).toMatchObject({ code: 'ABORTED' })
    await r.fs.barrier()
    expect(r.fs.accepts).toBe(1)
  })
})

describe('업로드 — 끊긴 채널에서 매달리지 않는다 (F353)', () => {
  const answered = (act: (r: Rig, sftp: SFTPWrapper) => void) => (r: Rig, sftp: SFTPWrapper, id: number): void => {
    sftp.status(id, STATUS_CODE.OK)
    act(r, sftp)
  }
  it.each<[string, (r: Rig, sftp: SFTPWrapper, id: number) => void]>([
    ['연결이 끊긴다', (r) => void r.fs.conn?.end()],
    ['답하면서 EOF 를 보낸다', answered((_r, sftp) => innerOf(sftp)._protocol.channelEOF(innerOf(sftp).outgoing.id))],
    ['답하면서 채널을 닫는다', answered((_r, sftp) => sftp.end())],
    ['답하면서 연결을 끝낸다', answered((r) => void r.fs.conn?.end())],
    ['깨진 SFTP 패킷을 보낸다', (_r, sftp) => innerOf(sftp)._protocol.channelData(innerOf(sftp).outgoing.id, Buffer.alloc(4))],
  ])('쓰는 중에 %s', async (_label, act) => {
    const r = await rig()
    void upon(r.fs, 'WRITE', (sftp, id) => {
      act(r, sftp, id)
      return true
    })
    const e = await refusal(r.upload('/srv/app/a.txt', NEW))
    expect(e).toMatchObject({ code: 'TRANSFER_FAILED', detail: { stage: 'write', tempLeft: TEMP } })
    expect(e.detail).not.toHaveProperty('placed')
  })

  it('SFTP 를 여는 중에 끊기면 서버가 지원하지 않는다고 말하지 않는다', async () => {
    const r = await rig()
    void upon(r.fs, 'SFTP', () => {
      r.fs.conn?.end()
      return true
    })
    expect(await refusal(r.upload('/srv/app/a.txt', NEW))).toMatchObject({ code: 'TRANSFER_FAILED', detail: { stage: 'sftp' } })
  })

  it('CLOSE 뒤에 끝난 채널에는 rename 을 보내지 않는다 — 놓였을 수 있다고 적지 않는다', async () => {
    const r = await rig({ '/srv/app/a.txt': file('old') })
    void upon(r.fs, 'CLOSE', (sftp, id) => {
      sftp.status(id, STATUS_CODE.OK)
      sftp.end()
      return true
    })
    const e = await refusal(r.upload('/srv/app/a.txt', NEW))
    expect(e).toMatchObject({ code: 'TRANSFER_FAILED', detail: { tempLeft: TEMP } })
    expect(e.detail).not.toHaveProperty('placed')
    expect(names(r)).not.toContain('EXTENDED')
  })

  it('LSTAT 뒤에 끝난 채널에는 OPEN 을 보내지 않는다 — 남은 임시 파일이 없다', async () => {
    const r = await rig({ '/srv/app/a.txt': file('old') })
    void upon(r.fs, 'LSTAT', (sftp, id) => {
      sftp.attrs(id, { mode: 0o100644, size: 3 } as Attributes)
      sftp.end()
      return true
    })
    const e = await refusal(r.upload('/srv/app/a.txt', NEW))
    expect(e).toMatchObject({ code: 'TRANSFER_FAILED', detail: { stage: 'open' } })
    expect(e.detail).not.toHaveProperty('tempLeft')
    expect(names(r)).not.toContain('OPEN')
  })
})

describe('업로드 — 답 없는 rename (F99)', () => {
  const placed = (r: Rig): void => {
    r.fs.nodes.set('/srv/app/a.txt', r.fs.nodes.get(TEMP) ?? file('?'))
    r.fs.nodes.delete(TEMP)
  }

  it('처리하고 끊으면 결말을 모른다고 말한다', async () => {
    const r = await rig()
    void upon(r.fs, 'EXTENDED', () => {
      placed(r)
      r.fs.conn?.end()
      return true
    })
    const e = await refusal(r.upload('/srv/app/a.txt', NEW))
    expect(e).toMatchObject({ code: 'TRANSFER_FAILED', detail: { stage: 'rename', placed: 'unknown' } })
    expect(e.message).toContain('이미 바뀌었을 수 있다')
  })

  it.each([
    ['처리했으면 결말을 모른다', true],
    ['처리하지 않았으면 임시 파일을 지웠으므로 놓이지 않았다', false],
  ])('답이 없을 때 — %s', async (_label, did) => {
    fakeClock()
    const r = await rig({ '/srv/app/a.txt': file('old') })
    const reached = upon(r.fs, 'EXTENDED', () => {
      if (did) placed(r)
      return true
    })
    const p = refusal(r.upload('/srv/app/a.txt', NEW))
    await reached
    vi.advanceTimersByTime(LONG)
    const e = await p
    expect(e).toMatchObject({ code: 'TIMEOUT', detail: { stage: 'rename' } })
    expect(e.detail?.['placed']).toBe(did ? 'unknown' : undefined)
    expect(e.message.includes('이미 바뀌었을 수 있다')).toBe(did)
    expect(e.detail).not.toHaveProperty('tempLeft')
    expect(r.fs.nodes.get('/srv/app/a.txt')?.data.toString()).toBe(did ? NEW.toString() : 'old')
  })

  it.each([
    ['임시 파일을 지웠다', false],
    ['임시 파일도 못 지웠다', true],
  ])('안 된다고 답한 rename 은 실패다 — %s', async (_label, stuck) => {
    const r = await rig({ '/srv/app/a.txt': file('old') })
    const refuse = (sftp: SFTPWrapper, id: number): true => {
      sftp.status(id, STATUS_CODE.PERMISSION_DENIED)
      return true
    }
    void upon(r.fs, 'EXTENDED', refuse)
    if (stuck) void upon(r.fs, 'REMOVE', refuse)
    const e = await refusal(r.upload('/srv/app/a.txt', NEW))
    expect(e).toMatchObject({ code: 'TRANSFER_FAILED', detail: { stage: 'rename' } })
    expect(e.detail).not.toHaveProperty('placed')
    expect(e.detail?.['tempLeft']).toBe(stuck ? TEMP : undefined)
    expect(temps(r)).toEqual(stuck ? [TEMP] : [])
  })
})

describe('다운로드', () => {
  it('링크를 풀어 끝까지 읽고 아무것도 쓰지 않는다', async () => {
    const data = Buffer.alloc(SFTP_CHUNK_BYTES + 3, 'abcdefg')
    const r = await rig({ '/srv/app/log.1': { ...file(), data }, '/srv/app/log': link('log.1') })
    const got = await r.download('/srv/app/log')
    expect(got.remoteResolved).toBe('/srv/app/log.1')
    expect(got.data.equals(data)).toBe(true)
    expect(got.sha256).toBe(sha256(data))
    expect(r.fs.ops.filter((o) => o.startsWith('OPEN'))).toEqual(['OPEN /srv/app/log.1 r -'])
    expect(new Set(names(r))).toEqual(new Set(['REALPATH', 'LSTAT', 'OPEN', 'FSTAT', 'READ', 'CLOSE']))
    await vi.waitFor(() => expect(r.fs.closed).toBe(1))
  })

  it('빈 파일도 받는다', async () => {
    const r = await rig({ '/srv/app/empty': file() })
    expect(await r.download('/srv/app/empty')).toMatchObject({ data: Buffer.alloc(0), sha256: sha256(Buffer.alloc(0)) })
  })

  it('posix-rename 이 없는 서버에서도 된다 — 원격에 쓰지 않는다 (오탐 가드)', async () => {
    const r = await rig({ '/srv/app/a.txt': file('hello') }, null)
    expect((await r.download('/srv/app/a.txt')).data.toString()).toBe('hello')
  })

  it.each<[string, (r: Rig) => TransferTicket]>([
    ['없다', () => undefined as never],
    ['업로드의 것이다', () => issueTicket(grantOf('/srv/app/a.txt', NEW))],
  ])('표가 %s → INTERNAL 이고 서버는 연결을 받지 않는다', async (_label, make) => {
    const r = await rig()
    expect(await refusal(r.redeemDownload(make(r)))).toMatchObject({ code: 'INTERNAL' })
    await r.fs.barrier()
    expect(r.fs.accepts).toBe(1)
  })

  it('풀린 자리가 루트 밖이면 열지 않고, 문장은 그 경로를 말하지 않는다', async () => {
    const r = await rig({ '/etc': dir(), '/etc/secret': file('s'), '/srv/app/ln': link('/etc/secret') })
    const e = await refusal(r.download('/srv/app/ln'))
    expect(e).toMatchObject({ code: 'PATH_OUTSIDE_ROOT', detail: { stage: 'contain', remoteResolved: '/etc/secret' } })
    expect(e.message).not.toContain('/etc')
    expect(names(r)).toEqual(['REALPATH', 'REALPATH'])
  })

  it('없는 이름은 TRANSFER_FAILED 다', async () => {
    const r = await rig()
    const e = await refusal(r.download('/srv/app/none'))
    expect(e).toMatchObject({ code: 'TRANSFER_FAILED', detail: { stage: 'open' } })
    expect(e.message).toContain('원격 경로를 풀 수 없다')
  })

  it.each([
    ['FIFO', fifo()],
    ['디렉터리', dir()],
  ])('%s 는 열지 않는다 — 열면 원격 sftp-server 가 멈춘다 (F352)', async (_label, node) => {
    const r = await rig({ '/srv/app/x': node })
    expect(await refusal(r.download('/srv/app/x'))).toMatchObject({ code: 'TRANSFER_SOURCE_INVALID', detail: { stage: 'open' } })
    expect(names(r)).not.toContain('OPEN')
  })

  /** 정해진 자리에서 `/srv/app/a.txt` 를 바꿔치기한다. */
  const swapped = (r: Rig, at: keyof StageHooks, node: Node): StageHooks => ({
    [at]: () => {
      r.fs.nodes.set('/srv/app/a.txt', node)
      return Promise.resolve()
    },
  })

  it('종류를 본 뒤 디렉터리로 바뀐 것은 연 파일로 다시 보고 거부한다', async () => {
    const r = await rig({ '/srv/app/a.txt': file('hello') })
    const e = await refusal(r.download('/srv/app/a.txt', { hooks: swapped(r, 'beforeOpen', dir()) }))
    expect(e).toMatchObject({ code: 'TRANSFER_SOURCE_INVALID' })
    expect(names(r)).toContain('FSTAT')
    expect(names(r)).not.toContain('READ')
  })

  it('포함 판정 뒤에 밖으로 가는 링크로 바뀐 것은 열지 않는다', async () => {
    const r = await rig({ '/etc': dir(), '/etc/secret': file('밖'), '/srv/app/a.txt': file('안') })
    const e = await refusal(r.download('/srv/app/a.txt', { hooks: swapped(r, 'afterContain', link('/etc/secret')) }))
    expect(e).toMatchObject({ code: 'TRANSFER_SOURCE_INVALID' })
    expect(names(r)).not.toContain('OPEN')
  })

  it('종류를 본 뒤에 바뀐 링크는 따라간다 — 선언된 창이다 (GOVERNANCE §2-2)', async () => {
    const r = await rig({ '/etc': dir(), '/etc/secret': file('밖'), '/srv/app/a.txt': file('안') })
    const got = await r.download('/srv/app/a.txt', { hooks: swapped(r, 'beforeOpen', link('/etc/secret')) })
    expect(got.data.toString()).toBe('밖')
  })

  it('요청보다 짧게 답하는 서버에서도 바이트가 이어진다', async () => {
    const data = Buffer.from('0123456789')
    const r = await rig({ '/srv/app/a.txt': { ...file(), data } })
    void upon(r.fs, 'READ', (sftp, id, op) => {
      const at = Number(/ (\d+)\+/.exec(op)?.[1])
      if (at >= data.length) return false
      sftp.data(id, data.subarray(at, at + 3))
      return true
    })
    expect((await r.download('/srv/app/a.txt')).data.toString()).toBe('0123456789')
  })

  /** ssh2 는 끝(EOF)도, 바이트 없이 성공이라고만 한 답도 0 바이트로 준다. */
  it.each<[string, number, (sftp: SFTPWrapper, id: number) => void]>([
    ['첫 읽기에 상태 OK 로', 0, (sftp, id) => sftp.status(id, STATUS_CODE.OK)],
    ['첫 읽기에 속성으로', 0, (sftp, id) => sftp.attrs(id, { mode: 0o100644 } as Attributes)],
    ['둘째 읽기에 상태 OK 로', SFTP_CHUNK_BYTES, (sftp, id) => sftp.status(id, STATUS_CODE.OK)],
  ])('%s 답하면 파일의 끝으로 읽지 않는다', async (_label, from, answer) => {
    const r = await rig({ '/srv/app/a.txt': { ...file(), data: Buffer.alloc(SFTP_CHUNK_BYTES + 3) } })
    void upon(r.fs, 'READ', (sftp, id, op) => {
      if (Number(/ (\d+)\+/.exec(op)?.[1]) < from) return false
      answer(sftp, id)
      return true
    })
    const e = await refusal(r.download('/srv/app/a.txt'))
    expect(e).toMatchObject({ code: 'TRANSFER_FAILED', detail: { stage: 'open' } })
    expect(e.message).toContain('원격의 답에')
  })

  it('끝인지 물었는데 다른 오류로 답하면 다 받았다고 하지 않는다', async () => {
    const r = await rig({ '/srv/app/a.txt': file('hello') })
    void upon(r.fs, 'READ', (sftp, id) => {
      const asked = names(r).filter((n) => n === 'READ').length
      sftp.status(id, asked === 1 ? STATUS_CODE.EOF : STATUS_CODE.FAILURE)
      return true
    })
    const e = await refusal(r.download('/srv/app/a.txt'))
    expect(e).toMatchObject({ code: 'TRANSFER_FAILED' })
    expect(e.message).toContain('상태 4')
  })

  it('READ 에 몸이 잘린 DATA 로 답하면 시한을 기다리지 않는다', async () => {
    const r = await rig({ '/srv/app/a.txt': file('hello') })
    void upon(r.fs, 'READ', (sftp, id) => cutShort(sftp, id, 'DATA'))
    expect(await refusal(r.download('/srv/app/a.txt'))).toMatchObject({ code: 'TRANSFER_FAILED', detail: { why: 'Malformed DATA packet' } })
  })

  it('끝을 확인하는 사이에 자란 파일은 자란 만큼 받는다', async () => {
    const r = await rig({ '/srv/app/a.txt': file('hello') })
    let ends = 0
    void upon(r.fs, 'READ', (sftp, id, op) => {
      if (!op.startsWith('READ 5+') || ++ends > 1) return false
      sftp.status(id, STATUS_CODE.EOF)
      r.fs.nodes.get('/srv/app/a.txt')!.data = Buffer.from('hello world')
      return true
    })
    expect((await r.download('/srv/app/a.txt')).data.toString()).toBe('hello world')
  })

  /** ssh2 는 이런 서버에 읽기를 31,952 로 나누고, 나눈 둘째 조각의 EOF 를 오류로 받으면 첫 조각의 길이를 잃는다. */
  it('나눈 읽기의 경계에서 끝나는 파일도 다 받는다', async () => {
    const data = Buffer.alloc(31_952, 'abcdefg')
    const r = await rig({ '/srv/app/a.txt': { ...file(), data } }, '1', 'other')
    expect((await r.download('/srv/app/a.txt')).data.equals(data)).toBe(true)
    expect(r.fs.ops.filter((o) => o.startsWith('READ')).slice(0, 2)).toEqual(['READ 0+31952', 'READ 31952+31952'])
  })

  it('상한을 넘는 크기는 읽지 않는다', async () => {
    const r = await rig({ '/srv/app/a.txt': file('x') })
    void upon(r.fs, 'FSTAT', (sftp, id) => {
      sftp.attrs(id, { mode: 0o100644, size: MAX_TRANSFER_BYTES + 1 } as Attributes)
      return true
    })
    expect(await refusal(r.download('/srv/app/a.txt'))).toMatchObject({ code: 'TRANSFER_TOO_LARGE' })
    expect(names(r)).not.toContain('READ')
  })

  // 아래 둘은 64 MiB 를 실제로 옮긴다 — 느린 기계의 몫을 넉넉히 둔다.
  it('상한과 같은 크기는 받는다 (경계)', { timeout: 30_000 }, async () => {
    const r = await rig({ '/srv/app/a.txt': { ...file(), data: Buffer.alloc(MAX_TRANSFER_BYTES, 1) } })
    expect((await r.download('/srv/app/a.txt')).data).toHaveLength(MAX_TRANSFER_BYTES)
  })

  it('크기를 속이고 끝없이 보내는 서버에서는 상한 하나 넘어서 멈춘다', { timeout: 30_000 }, async () => {
    const r = await rig({ '/srv/app/a.txt': file('x') })
    const part = Buffer.alloc(SFTP_CHUNK_BYTES)
    void upon(r.fs, 'READ', (sftp, id, op) => {
      sftp.data(id, part.subarray(0, Number(op.split('+')[1])))
      return true
    })
    expect(await refusal(r.download('/srv/app/a.txt'))).toMatchObject({ code: 'TRANSFER_TOO_LARGE' })
    expect(names(r).filter((n) => n === 'READ')).toHaveLength(Math.ceil((MAX_TRANSFER_BYTES + 1) / SFTP_CHUNK_BYTES))
  })

  it('읽는 중에 답이 없으면 TIMEOUT 이고 지우려는 것이 없다', async () => {
    fakeClock()
    const r = await rig({ '/srv/app/a.txt': file('x') })
    const reached = upon(r.fs, 'READ', () => true)
    const p = refusal(r.download('/srv/app/a.txt'))
    await reached
    vi.advanceTimersByTime(LONG)
    const e = await p
    expect(e).toMatchObject({ code: 'TIMEOUT', detail: { stage: 'open' } })
    expect(e.detail).not.toHaveProperty('tempLeft')
    expect(names(r)).not.toContain('REMOVE')
  })
})
