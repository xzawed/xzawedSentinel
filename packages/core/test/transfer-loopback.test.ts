import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterAll, afterEach, describe, expect, it } from 'vitest'
import { createMemoryAuditSink, type AuditRecord, type AuditSink } from '../src/audit/chain.js'
import { parseConfig } from '../src/config/load.js'
import { SentinelError } from '../src/errors.js'
import { createSlots } from '../src/in-flight.js'
import { createFileInventory } from '../src/inventory/file-inventory.js'
import { localPrincipal } from '../src/principal.js'
import { createClient } from '../src/ssh/client.js'
import { createSsh2TransferAdapter, type SftpClientLike } from '../src/ssh/sftp.js'
import { createMemoryTrustStore } from '../src/ssh/trust-store.js'
import { createTaintSession } from '../src/taint/session.js'
import { realLocalFs } from '../src/transfer/local.js'
import { runTransfer, type TransferApprover, type TransferDeps } from '../src/transfer/run.js'
import { advertised, dir, file, keyPair, startLoopbackSshd, type LoopbackSshd } from './helpers/loopback-sshd.js'

/**
 * **착수 게이트 1 · 4 (설계 §12) — `runTransfer` 부터 진짜 ssh2 서버까지 한 줄로 잇는다.**
 *
 * 세는 것은 클라이언트가 부른 이름이 아니라 **서버가 받은 것**이다. 이름은 다른 문(`subsys` · 원시 소켓)으로 비켜 간다.
 */

const P = localPrincipal('local')
const HOST_KEY = keyPair()
const base = realpathSync.native(mkdtempSync(path.join(tmpdir(), 'sentinel-loop-')))
const root = path.join(base, 'root')
const cfgDir = path.join(base, 'cfg')
const identityFile = path.join(base, 'id')
mkdirSync(root)
mkdirSync(cfgDir)
writeFileSync(identityFile, keyPair().private, { mode: 0o600 })
afterAll(() => rmSync(base, { recursive: true, force: true }))

const cleanups: (() => void)[] = []
afterEach(() => {
  for (const f of cleanups.splice(0).reverse()) f()
  for (const f of ['a.txt', 'got.txt']) rmSync(path.join(root, f), { force: true })
})

const ARGS = {
  upload: { host: 'box', localPath: 'a.txt', remotePath: '/srv/app/a.txt' },
  download: { host: 'box', localPath: 'got.txt', remotePath: '/srv/app/a.txt' },
} as const
const BOTH = ['upload', 'download'] as const
const sha256 = (b: Buffer | string): string => createHash('sha256').update(b).digest('hex')

type Wired = { readonly box: LoopbackSshd; readonly deps: TransferDeps; readonly records: () => readonly AuditRecord[] }
const wire = async (over: { extension?: boolean; approver?: TransferApprover; audit?: (real: AuditSink) => AuditSink } = {}): Promise<Wired> => {
  writeFileSync(path.join(root, 'a.txt'), 'approved bytes')
  const box = await startLoopbackSshd(HOST_KEY.private, { '/srv': dir(), '/srv/app': dir(), '/srv/app/a.txt': file('old') })
  cleanups.push(() => box.close(), () => void box.conn?.end())
  const config = parseConfig({
    tenantId: 'local',
    hosts: [{ id: 'box', hostname: '127.0.0.1', port: box.port, user: 'deploy', auth: { kind: 'key', identityFile } }],
    policy: { autoAllow: [] },
    transfer: { localRoot: root, remoteRoots: ['/srv/app'] },
  })
  const store = createMemoryTrustStore()
  store.put('local', {
    hostId: 'box', hostname: '127.0.0.1', port: box.port, keyType: 'ssh-ed25519', keyBlobBase64: HOST_KEY.blob.toString('base64'),
    addedAt: '2026-12-27T00:00:00.000Z', addedBy: 'test',
  })
  const memory = createMemoryAuditSink(() => new Date(0))
  return {
    box,
    records: () => memory.read('local'),
    deps: {
      config,
      inventory: createFileInventory(config),
      audit: over.audit?.(memory) ?? memory,
      taint: createTaintSession(),
      approver: over.approver ?? { request: () => Promise.resolve({ kind: 'accept' }) },
      grants: undefined,
      transferAdapter: createSsh2TransferAdapter({
        store,
        tenantId: 'local',
        makeClient: () => {
          const raw = createClient()
          const client = (over.extension === false ? raw : advertised(raw)) as unknown as SftpClientLike
          cleanups.push(() => client.destroy())
          return client
        },
      }),
      slots: createSlots(1, 'x'),
      local: realLocalFs,
      configPath: path.join(cfgDir, 'config.json'),
      stateDir: path.join(cfgDir, 'state'),
      warn: () => undefined,
    },
  }
}
const go = (w: Wired, direction: 'upload' | 'download') => runTransfer(w.deps, P, direction, ARGS[direction], new AbortController().signal)

describe('불변조건 1 — transfer.begin 앞에는 원격이 없다 (B-153)', () => {
  it.each(BOTH)('%s — append 가 던지면 서버는 아무것도 받지 않는다', async (direction) => {
    const w = await wire({
      audit: (real) => ({
        ...real,
        append: (tenantId, event) => {
          if (event.type === 'transfer.begin') throw new SentinelError('AUDIT_WRITE_FAILED', '디스크 가득')
          return real.append(tenantId, event)
        },
      }),
    })
    await expect(go(w, direction)).rejects.toMatchObject({ code: 'AUDIT_WRITE_FAILED' })
    await w.box.barrier()
    // 수락 하나는 장벽 자신이다.
    expect({ accepts: w.box.accepts, sessions: w.box.sessions, execs: w.box.execs, ops: w.box.ops }).toEqual({ accepts: 1, sessions: 0, execs: 0, ops: [] })
  })

  it.each(BOTH)('%s — 거부된 전송도 서버에 닿지 않는다', async (direction) => {
    const w = await wire({ approver: { request: () => Promise.resolve({ kind: 'decline' }) } })
    await expect(go(w, direction)).rejects.toMatchObject({ code: 'APPROVAL_DENIED' })
    await w.box.barrier()
    expect([w.box.accepts, w.box.sessions]).toEqual([1, 0])
  })

  /** 이것이 없으면 위의 0 은 끊긴 배선에서도 초록이다. */
  it('대조군 — append 가 되면 같은 배선이 서버에 닿고, 연결은 하나이고 명령 채널은 없다', async () => {
    const w = await wire()
    expect((await go(w, 'download')).outcome).toBe('created')
    expect(readFileSync(path.join(root, 'got.txt'), 'utf8')).toBe('old')
    await w.box.barrier()
    expect([w.box.accepts, w.box.sessions, w.box.execs]).toEqual([2, 1, 0])
    expect(w.box.ops).toEqual(expect.arrayContaining(['REALPATH /srv/app', 'OPEN /srv/app/a.txt r -']))
  })

  it('posix-rename 을 광고하지 않는 서버에는 업로드가 요청을 하나도 보내지 않는다', async () => {
    const w = await wire({ extension: false })
    await expect(go(w, 'upload')).rejects.toMatchObject({ code: 'SFTP_UNSUPPORTED' })
    expect([w.box.sessions, w.box.execs, w.box.ops]).toEqual([1, 0, []])
    expect(w.records().at(-1)).toMatchObject({ type: 'transfer.end', outcome: 'failed', stage: 'sftp', error: 'SFTP_UNSUPPORTED' })
  })
})

describe('불변조건 8 — 사람이 본 바이트가 올라간다 (B-156)', () => {
  it('승인을 기다리는 사이 파일이 바뀌어도 화면 · 기록 · 원격이 같다', async () => {
    let shown: string | undefined
    const w = await wire({
      approver: {
        request: (req) => {
          shown = req.sha256
          writeFileSync(path.join(root, 'a.txt'), 'CHANGED-WHILE-WAITING')
          return Promise.resolve({ kind: 'accept' })
        },
      },
    })
    const result = await go(w, 'upload')
    const placed = w.box.nodes.get('/srv/app/a.txt')?.data ?? Buffer.alloc(0)
    expect(placed.toString()).toBe('approved bytes')
    expect(shown).toBe(sha256('approved bytes'))
    expect(w.records().map((r) => ('sha256' in r ? r.sha256 : undefined))).toEqual([shown, shown])
    expect(result).toMatchObject({ outcome: 'renamed', sha256: shown, bytes: placed.length })
  })
})

it('받지 못한 다운로드는 로컬에 아무것도 남기지 않는다', async () => {
  const w = await wire()
  w.box.nodes.delete('/srv/app/a.txt')
  await expect(go(w, 'download')).rejects.toMatchObject({ code: 'TRANSFER_FAILED' })
  expect(existsSync(path.join(root, 'got.txt'))).toBe(false)
})
