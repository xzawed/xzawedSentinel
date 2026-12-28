import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { createGrantStore, type GrantScope } from '../src/approve/grant.js'
import { createMemoryAuditSink, type AuditEvent, type AuditRecord, type AuditSink } from '../src/audit/chain.js'
import { parseConfig } from '../src/config/load.js'
import { HOST_PLATFORM, type SentinelConfig } from '../src/config/schema.js'
import { SentinelError } from '../src/errors.js'
import { createSlots } from '../src/in-flight.js'
import { createFileInventory } from '../src/inventory/file-inventory.js'
import type { ResolvedHost } from '../src/inventory/types.js'
import { localPrincipal } from '../src/principal.js'
import type { DownloadDone, TransferAdapter, TransferOpts, UploadDone } from '../src/ssh/sftp.js'
import { createTaintSession } from '../src/taint/session.js'
import { CEILING_MAX_ENTRIES, MAX_CONCURRENT_TRANSFERS, MAX_TRANSFER_PATH_CHARS } from '../src/transfer/limits.js'
import { realLocalFs, type LocalFs } from '../src/transfer/local.js'
import {
  runTransfer,
  type TransferApprovalAnswer,
  type TransferApprovalRequest,
  type TransferArgs,
  type TransferDeps,
  type TransferResult,
} from '../src/transfer/run.js'
import { redeemTicket, type TicketGrant } from '../src/transfer/ticket.js'
import { createFakeLocalFs, type FakeLocalFs } from './helpers/fake-local-fs.js'

/**
 * **`runTransfer` 가 소유하는 순서** — 판정 → 승인 → `transfer.begin` → 표 → 원격 → `transfer.end` (설계 §3).
 *
 * 원격은 페이크다. 표는 진짜로 바꾼다 — 발급되지 않은 표로는 페이크도 답하지 않는다. 서버가 실제로 받은 것은
 * `transfer-loopback.test.ts` 가 센다. 로컬은 임시 디렉터리의 실 fs 이고, 실 fs 로 못 만드는 실패만 메모리 fs 다.
 */

/** principal 의 id 와 다르다 — 둘을 바꿔 적은 기록이 보이게. */
const TENANT = 'acme'
const P = localPrincipal(TENANT)
const never = (): AbortSignal => new AbortController().signal
const sha256 = (b: Buffer | string): string => createHash('sha256').update(b).digest('hex')
const ID = 'ab'.repeat(16)
const UP: TransferArgs = { host: 'web1', localPath: 'a.txt', remotePath: '/srv/app/a.txt' }
const DOWN: TransferArgs = { host: 'web1', localPath: 'sub/new.txt', remotePath: '/srv/app/a.txt' }
const ARGS = { upload: UP, download: DOWN } as const
const BOTH = ['upload', 'download'] as const
const REMOTE = Buffer.from('remote bytes')

const made: string[] = []
afterAll(() => {
  for (const d of made) rmSync(d, { recursive: true, force: true })
})

const configOf = (localRoot: string, transfer = true, auth: object = { kind: 'agent' }): SentinelConfig =>
  parseConfig({
    tenantId: TENANT,
    hosts: ['web1', 'web2'].map((id) => ({ id, hostname: `${id}.example`, user: 'u', auth, defaultTimeoutMs: 4321 })),
    policy: { autoAllow: [] },
    ...(transfer ? { transfer: { localRoot, remoteRoots: ['/srv', '/srv/app'] } } : {}),
  })

type Place = { readonly root: string; readonly configPath: string; readonly stateDir: string }
/** 설정 디렉터리가 루트 안에 있다 — 정상 구성이고, 천장이 그때를 위해 있다. */
const placeAt = (root: string): Place => {
  const mod = HOST_PLATFORM === 'win32' ? path.win32 : path.posix
  return { root, configPath: mod.join(root, 'cfg', 'config.json'), stateDir: mod.join(root, 'cfg', 'state') }
}
const realPlace = (): Place => {
  const base = realpathSync.native(mkdtempSync(path.join(tmpdir(), 'sentinel-run-')))
  made.push(base)
  const at = placeAt(path.join(base, 'root'))
  mkdirSync(path.join(at.root, 'sub'), { recursive: true })
  mkdirSync(path.join(at.stateDir, 'audit'), { recursive: true })
  writeFileSync(at.configPath, '{}')
  writeFileSync(path.join(at.root, 'a.txt'), 'hello')
  return at
}
const fakePlace = (): Place & { readonly fs: FakeLocalFs } => {
  const at = placeAt(HOST_PLATFORM === 'win32' ? 'C:\\w\\root' : '/w/root')
  const fs = createFakeLocalFs(HOST_PLATFORM)
  fs.file(path.join(at.root, 'a.txt'), 'hello')
  fs.mkdir(path.join(at.root, 'sub'))
  fs.file(at.configPath, '{}')
  fs.mkdir(path.join(at.stateDir, 'audit'))
  return { ...at, fs }
}

type Seen = { readonly host: ResolvedHost; readonly grant: TicketGrant; readonly signal: AbortSignal; readonly opts: TransferOpts }
type Rig = {
  readonly at: Place
  readonly deps: TransferDeps
  readonly log: string[]
  readonly asked: TransferApprovalRequest[]
  readonly remote: Seen[]
  readonly warned: string[]
  readonly records: () => readonly AuditRecord[]
  readonly run: (direction: 'upload' | 'download', args?: TransferArgs, signal?: AbortSignal) => Promise<TransferResult>
}
type Over = {
  readonly at?: Place
  readonly answer?: (req: TransferApprovalRequest) => Promise<TransferApprovalAnswer> | TransferApprovalAnswer
  readonly upload?: (s: Seen) => Promise<UploadDone> | UploadDone
  readonly download?: (s: Seen) => Promise<DownloadDone> | DownloadDone
  /** 이 이벤트의 append 가 던진다. */
  readonly noAppend?: AuditEvent['type']
  /** 그 이벤트를 적기 직전. */
  readonly onAppend?: (type: AuditEvent['type']) => void
  readonly deps?: Partial<TransferDeps>
}

const rig = (over: Over = {}): Rig => {
  const at = over.at ?? realPlace()
  const config = over.deps?.config ?? configOf(at.root)
  const [log, asked, remote, warned]: [string[], TransferApprovalRequest[], Seen[], string[]] = [[], [], [], []]
  const inventory = over.deps?.inventory ?? createFileInventory(config)
  const memory = createMemoryAuditSink(() => new Date(0))
  const audit: AuditSink = {
    ...memory,
    append: (tenantId, event) => {
      log.push(`append ${event.type}`)
      over.onAppend?.(event.type)
      if (event.type === over.noAppend) throw new SentinelError('AUDIT_WRITE_FAILED', '디스크 가득')
      return memory.append(tenantId, event)
    },
  }
  const base = over.deps?.local ?? realLocalFs
  const local: LocalFs = {
    ...base,
    realpath: (p) => {
      if (log.at(-1) === 'resolve') log.push('local')
      return base.realpath(p)
    },
    open: (p, flags) => {
      log.push(flags === 'wx' ? 'local write' : 'local read')
      return base.open(p, flags)
    },
  }
  const met = (what: string, args: Parameters<TransferAdapter['upload']>): Seen => {
    log.push(`adapter ${what}`)
    const [host, ticket, signal, opts] = args
    const seen = { host, grant: redeemTicket(ticket, host), signal, opts }
    remote.push(seen)
    return seen
  }
  const transferAdapter: TransferAdapter = {
    async upload(...args) {
      const s = met('upload', args)
      return over.upload?.(s) ?? { remoteResolved: '/real/a.txt', bytes: s.grant.data?.length ?? -1, sha256: s.grant.sha256 ?? '' }
    },
    async download(...args) {
      const s = met('download', args)
      return over.download?.(s) ?? { remoteResolved: '/real/a.txt', data: REMOTE, sha256: sha256(REMOTE) }
    },
  }
  const deps: TransferDeps = {
    taint: createTaintSession(),
    approver: {
      request: async (req) => {
        log.push('approve')
        asked.push(req)
        return over.answer?.(req) ?? { kind: 'accept' }
      },
    },
    grants: undefined,
    transferAdapter,
    slots: createSlots(MAX_CONCURRENT_TRANSFERS, '둘까지다'),
    configPath: at.configPath,
    stateDir: at.stateDir,
    warn: (m) => void warned.push(m),
    newTransferId: () => ID,
    ...over.deps,
    config,
    inventory: {
      get epoch() {
        return inventory.epoch
      },
      resolve: (p, name) => {
        log.push('resolve')
        return inventory.resolve(p, name)
      },
      list: (p) => inventory.list(p),
    },
    audit,
    local,
  }
  return {
    at, deps, log, asked, remote, warned,
    records: () => memory.read(TENANT),
    run: (direction, args = ARGS[direction], signal = never()) => runTransfer(deps, P, direction, args, signal),
  }
}

/** 거부를 값으로 받는다 — 코드 · 문장 · `detail` 을 같이 본다. */
const refusal = async (p: Promise<unknown>): Promise<SentinelError> => {
  try {
    await p
  } catch (e) {
    if (e instanceof SentinelError) return e
    throw e
  }
  throw new Error('거부되지 않았다')
}
const only = <T extends AuditEvent['type']>(r: Rig, type: T): Extract<AuditRecord, { type: T }> => {
  const hits = r.records().filter((x) => x.type === type)
  expect(hits, type).toHaveLength(1)
  return hits[0] as Extract<AuditRecord, { type: T }>
}
/** 사슬이 붙이는 네 칸을 뺀, 우리가 적은 것. */
const written = (r: AuditRecord): Record<string, unknown> =>
  Object.fromEntries(Object.entries(r).filter(([k]) => !['seq', 'ts', 'prevHash', 'hash'].includes(k)))
const types = (r: Rig): string[] => r.records().map((x) => x.type)
/** 원격 전의 거부가 남기는 것 — 코드 하나이고, `transfer.begin` 도 원격도 없다. */
const refusedBefore = (r: Rig, code: string): void => {
  expect(types(r)).toEqual(['security'])
  expect(only(r, 'security')).toMatchObject({ code, principalId: P.id, tenantId: TENANT })
  expect(r.remote).toEqual([])
}
/** 거부의 `security` 가 말하는 요청 — 풀지 않은 그대로다. */
const askedFor = (direction: 'upload' | 'download', args: TransferArgs = ARGS[direction]): Record<string, unknown> => ({
  op: 'transfer', direction, host: args.host, localPath: args.localPath, remotePath: args.remotePath,
})
const failWith = (code: ConstructorParameters<typeof SentinelError>[0], detail?: Record<string, unknown>) => (): never => {
  throw new SentinelError(code, `원격 실패 ${code}`, detail)
}

describe('순서 (설계 §3)', () => {
  it('업로드', async () => {
    const r = rig()
    await r.run('upload')
    expect(r.log).toEqual(['resolve', 'local', 'local read', 'approve', 'append transfer.begin', 'adapter upload', 'append transfer.end'])
  })

  it('다운로드', async () => {
    const r = rig()
    await r.run('download')
    expect(r.log).toEqual(['resolve', 'local', 'approve', 'append transfer.begin', 'adapter download', 'local write', 'append transfer.end'])
    expect(readFileSync(path.join(r.at.root, 'sub', 'new.txt'))).toEqual(REMOTE)
  })

  it.each(BOTH)('%s — transfer.begin 을 못 쓰면 그 오류로 끝나고 원격은 불리지 않는다 (불변조건 1)', async (direction) => {
    const r = rig({ noAppend: 'transfer.begin' })
    expect(await refusal(r.run(direction))).toMatchObject({ code: 'AUDIT_WRITE_FAILED', message: '디스크 가득' })
    expect(r.log.at(-1)).toBe('append transfer.begin')
    expect(r.remote).toEqual([])
    expect(existsSync(path.join(r.at.root, 'sub', 'new.txt'))).toBe(false)
  })
})

describe('천장과 어휘 판정은 승인자를 부르지 않는다 (설계 §12-3)', () => {
  const RLO = String.fromCharCode(0x202e)
  it.each<[string, string, 'upload' | 'download', TransferArgs]>([
    ['설정 디렉터리 안의 업로드', 'PATH_PROTECTED', 'upload', { ...UP, localPath: 'cfg/config.json' }],
    ['설정 디렉터리 안의 다운로드', 'PATH_PROTECTED', 'download', { ...DOWN, localPath: 'cfg/new' }],
    ['없는 호스트', 'HOST_NOT_FOUND', 'upload', { ...UP, host: 'nope' }],
    ['비정규형 원격 경로', 'PATH_INVALID', 'upload', { ...UP, remotePath: '/srv/app/../x' }],
    ['원격 루트 밖', 'PATH_OUTSIDE_ROOT', 'download', { ...DOWN, remotePath: '/srvx/a' }],
    ['원격 루트 자체', 'PATH_OUTSIDE_ROOT', 'download', { ...DOWN, remotePath: '/srv' }],
    ['로컬 조각 규칙', 'PATH_INVALID', 'upload', { ...UP, localPath: '../a.txt' }],
    ['있는 로컬 이름', 'TRANSFER_TARGET_EXISTS', 'download', { ...DOWN, localPath: 'a.txt' }],
  ])('%s → %s', async (_label, code, direction, args) => {
    const r = rig()
    expect((await refusal(r.run(direction, args))).code).toBe(code)
    expect(r.asked).toEqual([])
    refusedBefore(r, code)
    expect(only(r, 'security').detail).toEqual(askedFor(direction, args))
  })

  it.each(BOTH)('%s — transfer 절이 없으면 TRANSFER_DISABLED', async (direction) => {
    const at = realPlace()
    const r = rig({ at, deps: { config: configOf(at.root, false) } })
    expect((await refusal(r.run(direction))).code).toBe('TRANSFER_DISABLED')
    expect(r.log).toEqual(['append security'])
    refusedBefore(r, 'TRANSFER_DISABLED')
    expect(only(r, 'security').detail).toEqual(askedFor(direction))
  })

  it('전송 루트가 없으면 CONFIG_INVALID', async () => {
    const at = realPlace()
    const r = rig({ at, deps: { config: configOf(path.join(at.root, 'none')) } })
    expect((await refusal(r.run('upload'))).code).toBe('CONFIG_INVALID')
    refusedBefore(r, 'CONFIG_INVALID')
  })

  it('원격 경로의 사유 문장은 감사에 가지 않는다 — 그 문장은 모델이 준 글자를 되풀이한다', async () => {
    const r = rig()
    const e = await refusal(r.run('upload', { ...UP, remotePath: `/srv/app/../a${RLO}` }))
    expect(e.code).toBe('PATH_INVALID')
    refusedBefore(r, 'PATH_INVALID')
    const recorded = JSON.stringify(r.records())
    expect(recorded).not.toContain(e.message)
    expect(recorded).not.toContain(RLO)
    expect(only(r, 'security').detail).toMatchObject({ remotePath: '/srv/app/../a\\u202e' })
  })

  it('거부의 security 는 요청한 것과 정해진 두 키만 싣는다 — 오류가 준 같은 이름의 값이 요청을 덮지 못한다', async () => {
    const detail = { approval: 'form', windowsClosed: 2, localPath: '/w/secret', host: 'x', op: 'y', why: 'lib' }
    const r = rig({ answer: () => Promise.reject(new SentinelError('ABORTED', 'x', detail)) })
    await refusal(r.run('upload'))
    expect(only(r, 'security').detail).toEqual({ ...askedFor('upload'), approval: 'form', windowsClosed: 2 })
  })

  it('감사가 거부를 못 적어도 거부의 까닭은 그대로 나간다', async () => {
    const r = rig({ noAppend: 'security' })
    expect((await refusal(r.run('upload', { ...UP, host: 'nope' }))).code).toBe('HOST_NOT_FOUND')
  })
})

describe('승인', () => {
  it('화면이 받는 것 — 업로드는 읽은 바이트의 크기와 sha256, 다운로드는 없다', async () => {
    const r = rig()
    const refs = ['t1', 't2', 't3', 't4'].map(() => r.deps.taint.next({ hostId: 'web1', sourceKind: 'exec', argvCanonical: ['x'] }))
    await r.run('upload')
    await r.run('download')
    const common = { principal: P, hostId: 'web1', remotePath: '/srv/app/a.txt', remoteRoot: '/srv/app', maxBytes: 67_108_864, recentTaints: refs.slice(1).reverse(), refuse: expect.any(Function) as unknown }
    expect(r.asked).toEqual([
      { ...common, direction: 'upload', localResolved: path.join(r.at.root, 'a.txt'), bytes: 5, sha256: sha256('hello') },
      { ...common, direction: 'download', localResolved: path.join(r.at.root, 'sub', 'new.txt') },
    ])
    expect(Object.keys(r.asked[1] ?? {})).not.toContain('sha256')
  })

  it.each<[string, () => TransferApprovalAnswer | Promise<TransferApprovalAnswer>, string]>([
    ['거부', () => ({ kind: 'decline' }), 'APPROVAL_DENIED'],
    ['모르는 답', () => ({ kind: 'session' }) as never, 'APPROVAL_DENIED'],
    ['못 물음', () => ({ kind: 'unavailable' }), 'APPROVAL_UNAVAILABLE'],
    ['답이 없다', () => undefined as never, 'INTERNAL'],
    ['던진다', () => Promise.reject(new Error('전송 결함')), 'INTERNAL'],
    ['코드를 가진 오류를 던진다', () => Promise.reject(new SentinelError('ABORTED', 'x')), 'ABORTED'],
  ])('%s → 보내지 않는다', async (_label, answer, code) => {
    // `??` 로 accept 가 되지 않게 승인자를 통째로 준다.
    const r = rig({ deps: { approver: { request: async () => answer() } } })
    expect((await refusal(r.run('upload'))).code).toBe(code)
    refusedBefore(r, code)
    expect(only(r, 'security').detail).toMatchObject(askedFor('upload'))
  })

  it('못 물은 까닭이 문장과 감사에 남는다', async () => {
    const told = await Promise.all(
      [undefined, 'form', 'timeout'].map(async (why) => {
        const r = rig({ answer: () => ({ kind: 'unavailable', ...(why === undefined ? {} : { why }) }) as TransferApprovalAnswer })
        const { message } = await refusal(r.run('upload'))
        return { message, detail: only(r, 'security').detail }
      }),
    )
    expect(new Set(told.map((t) => t.message)).size).toBe(3)
    expect(told.map((t) => t.detail)).toEqual([{}, { approval: 'form' }, { approval: 'timeout' }].map((d) => ({ ...askedFor('upload'), ...d })))
  })

  describe('거부는 그 호스트의 exec 창을 닫는다 (불변조건 4)', () => {
    const epochs = { policyEpoch: 'p', inventoryEpoch: 'i' }
    const exec = (hostId: string): GrantScope => ({ tenantId: TENANT, principalId: P.id, hostId, sourceKind: 'exec', ...epochs })
    const tunnel: GrantScope = { ...exec('web1'), sourceKind: 'tunnel', remoteHost: 'db', remotePort: 1, tunnelEpoch: 't' }
    const opened = (over: Over) => {
      const grants = createGrantStore(() => 0)
      for (const s of [exec('web1'), exec('web2'), tunnel]) grants.mint(s, 1000)
      const r = rig({ ...over, deps: { ...over.deps, grants } })
      return { r, open: () => [exec('web1'), exec('web2'), tunnel].map((s) => grants.find(s, 0) !== undefined) }
    }

    it('그 호스트의 것만 닫고 수를 남긴다', async () => {
      const { r, open } = opened({ answer: () => ({ kind: 'decline' }) })
      expect(await refusal(r.run('upload'))).toMatchObject({ code: 'APPROVAL_DENIED', detail: { windowsClosed: 1 } })
      expect(open()).toEqual([false, true, true])
      expect(only(r, 'security').detail).toEqual({ ...askedFor('upload'), windowsClosed: 1 })
    })

    /** 넷째 인자는 「승인할 때까지 다시 묻는 명령」 이다. 경로를 넘기면 없는 명령이 그 목록에 든다. */
    it('누구의 어느 호스트인지만 넘긴다 — 거부한 요청은 넘기지 않는다', async () => {
      const calls: unknown[][] = []
      const grants = { decline: (...a: unknown[]) => (calls.push(a), 0) }
      const r = rig({ deps: { grants }, answer: () => ({ kind: 'decline' }) })
      await refusal(r.run('upload'))
      expect(calls).toEqual([[{ tenantId: TENANT, principalId: P.id, hostId: 'web1' }, undefined]])
    })

    it('요청이 다른 유니코드 표기여도 설정의 id 로 닫고 적는다', async () => {
      const [composed, decomposed] = [String.fromCharCode(0xe9), `e${String.fromCharCode(0x301)}`]
      const at = realPlace()
      const config = parseConfig({
        tenantId: TENANT,
        hosts: [{ id: composed, hostname: 'h', user: 'u', auth: { kind: 'agent' } }],
        policy: { autoAllow: [] },
        transfer: { localRoot: at.root, remoteRoots: ['/srv/app'] },
      })
      const grants = createGrantStore(() => 0)
      grants.mint(exec(composed), 1000)
      const r = rig({ at, deps: { config, grants }, answer: () => ({ kind: 'decline' }) })
      await refusal(r.run('upload', { ...UP, host: decomposed }))
      expect([r.asked[0]?.hostId, grants.find(exec(composed), 0)]).toEqual([composed, undefined])

      const sent = rig({ at, deps: { config } })
      const { hostId } = await sent.run('upload', { ...UP, host: decomposed })
      expect([sent.asked[0]?.hostId, only(sent, 'transfer.begin').hostId, sent.remote[0]?.grant.hostId, hostId]).toEqual(Array(4).fill(composed))
    })

    /** 새 판에서는 화면이 만료된 뒤에도 남아, 거부가 이 전송이 끝난 다음에 온다(B-164). */
    it('묻기 전에 묶은 거부를 나중에 불러도 그 호스트의 것만 닫는다', async () => {
      const { r, open } = opened({ answer: () => ({ kind: 'unavailable', why: 'timeout' }) })
      await refusal(r.run('upload'))
      expect(open(), '답이 없는 것은 거부가 아니다').toEqual([true, true, true])
      expect(r.asked[0]?.refuse()).toMatchObject({
        code: 'APPROVAL_DENIED', detail: { windowsClosed: 1 },
        message: '사람이 파일 전송을 거부했다 — 이 호스트에 열려 있던 세션 창도 닫았다. 다음 명령부터 다시 묻는다',
      })
      expect(open()).toEqual([false, true, true])
    })

    it('거부 바로 뒤의 취소가 그것을 지우지 못한다', async () => {
      const ac = new AbortController()
      const { r, open } = opened({
        answer: () => {
          ac.abort()
          return { kind: 'decline' }
        },
      })
      expect((await refusal(r.run('upload', UP, ac.signal))).code).toBe('APPROVAL_DENIED')
      expect(open()).toEqual([false, true, true])
    })

    it('사람이 거부한 것이 아니면 닫지 않는다', async () => {
      const unavailable = opened({ answer: () => ({ kind: 'unavailable' }) })
      await refusal(unavailable.r.run('upload'))
      const ceiling = opened({})
      await refusal(ceiling.r.run('upload', { ...UP, localPath: 'cfg/config.json' }))
      const accepted = opened({})
      await accepted.r.run('upload')
      expect([unavailable.open(), ceiling.open(), accepted.open()]).toEqual(Array(3).fill([true, true, true]))
    })
  })

  it('승인을 기다리는 사이 설정이 바뀌면 보내지 않는다', async () => {
    const at = realPlace()
    const real = createFileInventory(configOf(at.root))
    let epoch = real.epoch
    const r = rig({
      at,
      deps: { inventory: { get epoch() { return epoch }, resolve: (p, n) => real.resolve(p, n), list: (p) => real.list(p) } },
      answer: () => {
        epoch = 'changed'
        return { kind: 'accept' }
      },
    })
    expect((await refusal(r.run('upload'))).code).toBe('EPOCH_MISMATCH')
    refusedBefore(r, 'EPOCH_MISMATCH')
    expect(only(r, 'security').detail).toEqual(askedFor('upload'))
  })

  it.each(BOTH)('%s — 승인 뒤 취소됐으면 보내지 않는다', async (direction) => {
    const ac = new AbortController()
    const r = rig({
      answer: () => {
        ac.abort()
        return { kind: 'accept' }
      },
    })
    expect((await refusal(r.run(direction, ARGS[direction], ac.signal))).code).toBe('ABORTED')
    refusedBefore(r, 'ABORTED')
  })

  /** 거둔 질문은 SDK 가 오류로 돌려준다. 물어볼 수 없었던 것이 아니라 요청이 사라진 것이다. */
  it('취소돼서 못 물은 것은 취소다', async () => {
    const ac = new AbortController()
    const r = rig({
      answer: () => {
        ac.abort()
        return { kind: 'unavailable' }
      },
    })
    expect((await refusal(r.run('upload', UP, ac.signal))).code).toBe('ABORTED')
    refusedBefore(r, 'ABORTED')
  })

  /**
   * 답과 `transfer.begin` 사이에는 `await` 가 낀다. 판정이 그 앞에 있으면 한 턴 뒤의 변화를 놓친다. 몇 턴이 끼는지는
   * 구현의 일이라 세지 않고 전부 훑는다 — 원격이 불린 **그 순간에** 세계가 판정한 그대로여야 한다.
   */
  describe('판정과 transfer.begin 사이에 틈이 없다', () => {
    const TURNS = Array.from({ length: 12 }, (_, i) => i)
    const acceptThen = (turns: number, change: () => void): Promise<TransferApprovalAnswer> => {
      const tick = (left: number): void => (left === 0 ? change() : queueMicrotask(() => tick(left - 1)))
      const answer = Promise.resolve<TransferApprovalAnswer>({ kind: 'accept' })
      void answer.then(() => tick(turns))
      return answer
    }
    const codeOf = (p: Promise<TransferResult>): Promise<string> => p.then((x) => x.outcome, (e: SentinelError) => e.code)

    it('호스트 설정이 바뀐 뒤에는 보내지 않는다', async () => {
      const at = realPlace()
      const real = createFileInventory(configOf(at.root))
      const seen: string[] = []
      const ended = new Set<string>()
      for (const turns of TURNS) {
        let epoch = real.epoch
        const r = rig({
          at,
          deps: { inventory: { get epoch() { return epoch }, resolve: (p, n) => real.resolve(p, n), list: (p) => real.list(p) } },
          answer: () => acceptThen(turns, () => (epoch = 'changed')),
          onAppend: (type) => void (type === 'transfer.begin' && seen.push(epoch)),
        })
        ended.add(await codeOf(r.run('upload')))
      }
      expect(new Set(seen)).toEqual(new Set([real.epoch]))
      expect(ended).toEqual(new Set(['EPOCH_MISMATCH', 'renamed']))
    })

    it('취소된 뒤에는 보내지 않는다', async () => {
      const seen: boolean[] = []
      const ended = new Set<string>()
      for (const turns of TURNS) {
        const ac = new AbortController()
        const r = rig({
          answer: () => acceptThen(turns, () => ac.abort()),
          onAppend: (type) => void (type === 'transfer.begin' && seen.push(ac.signal.aborted)),
        })
        ended.add(await codeOf(r.run('upload', UP, ac.signal)))
      }
      expect(new Set(seen)).toEqual(new Set([false]))
      expect(ended).toEqual(new Set(['ABORTED', 'renamed']))
    })
  })

  it('이미 취소된 요청은 읽지도 묻지도 않는다', async () => {
    const r = rig()
    expect((await refusal(r.run('upload', UP, AbortSignal.abort()))).code).toBe('ABORTED')
    expect(r.log).toEqual(['append security'])
    expect(only(r, 'security').detail).toEqual(askedFor('upload'))
  })
})

describe('동시 전송 (F96)', () => {
  it('자리가 없으면 읽기도 묻기도 전에 거절한다', async () => {
    const answers: ((a: TransferApprovalAnswer) => void)[] = []
    const r = rig({ answer: () => new Promise((resolve) => answers.push(resolve)) })
    const waiting = [r.run('upload'), r.run('upload')]
    expect(answers).toHaveLength(2)
    const before = r.log.length

    expect(await refusal(r.run('upload'))).toMatchObject({ code: 'TOO_MANY_IN_FLIGHT', message: '둘까지다' })
    expect(r.log.slice(before)).toEqual(['resolve', 'append security'])
    expect(only(r, 'security')).toMatchObject({ code: 'TOO_MANY_IN_FLIGHT', detail: askedFor('upload') })

    for (const answer of answers) answer({ kind: 'accept' })
    await Promise.all(waiting)
    expect(r.remote).toHaveLength(2)
  })

  /** 승인을 기다리는 동안만 세면 원격에는 몇이든 붙는다 — 버퍼와 연결은 그때도 쥐고 있다. */
  it.each(BOTH)('%s — 원격이 도는 동안에도 자리를 쥔다', async (direction) => {
    const finish: (() => void)[] = []
    const hold = (): Promise<never> => new Promise((_ok, fail) => finish.push(() => fail(new Error('끝'))))
    const r = rig({ upload: hold, download: hold })
    const running = [r.run(direction), r.run(direction)].map(refusal)
    while (finish.length < 2) await new Promise((ok) => setImmediate(ok))
    const before = r.log.length

    expect((await refusal(r.run(direction))).code).toBe('TOO_MANY_IN_FLIGHT')
    expect(r.log.slice(before)).toEqual(['resolve', 'append security'])

    for (const f of finish) f()
    await Promise.all(running)
    expect(r.remote).toHaveLength(2)
  })

  it.each<[string, Over, 'upload' | 'download']>([
    ['올린 뒤', {}, 'upload'],
    ['받은 뒤', {}, 'download'],
    ['실패한 뒤', { upload: failWith('TRANSFER_FAILED') }, 'upload'],
  ])('%s — 결말을 적을 때까지 자리를 쥔다', async (_label, over, direction) => {
    const slots = createSlots(1, '하나다')
    const free = (): boolean => {
      try {
        slots.take()()
        return true
      } catch {
        return false
      }
    }
    const seen: [string, boolean][] = []
    const r = rig({ ...over, deps: { slots }, onAppend: (type) => void seen.push([type, free()]) })
    await r.run(direction).catch(() => undefined)
    expect(seen).toEqual([['transfer.begin', false], ['transfer.end', false]])
    expect(free()).toBe(true)
  })

  it.each<[string, Over, 'upload' | 'download', TransferArgs]>([
    ['성공', {}, 'upload', UP],
    ['거부', { answer: () => ({ kind: 'decline' }) }, 'upload', UP],
    ['승인자가 던진다', { answer: () => Promise.reject(new Error('x')) }, 'upload', UP],
    ['로컬 판정의 거부', {}, 'upload', { ...UP, localPath: 'none' }],
    ['원격 실패', { upload: failWith('TRANSFER_FAILED') }, 'upload', UP],
    ['begin 실패', { noAppend: 'transfer.begin' }, 'upload', UP],
    ['로컬 쓰기 실패', { download: () => ({ remoteResolved: '/x', data: undefined as never, sha256: '' }) }, 'download', DOWN],
  ])('%s 뒤에 자리가 돌아온다', async (_label, over, direction, args) => {
    const slots = createSlots(1, '하나다')
    const r = rig({ ...over, deps: { slots } })
    await r.run(direction, args).catch(() => undefined)
    expect(() => slots.take()).not.toThrow()
  })

  it('잡지 못한 요청이 남의 자리를 놓지 않는다', async () => {
    const slots = createSlots(1, '하나다')
    slots.take()
    const r = rig({ deps: { slots } })
    await refusal(r.run('upload'))
    expect((await refusal(r.run('upload'))).code).toBe('TOO_MANY_IN_FLIGHT')
  })
})

describe('transfer.begin 과 표', () => {
  it('업로드 — 화면이 본 값이 기록되고, 같은 버퍼가 표에 실린다 (불변조건 8)', async () => {
    const r = rig()
    await r.run('upload')
    const begin = only(r, 'transfer.begin')
    expect(written(begin)).toEqual({
      type: 'transfer.begin', principalId: P.id, tenantId: TENANT, hostId: 'web1', transferId: ID, direction: 'upload',
      localPath: path.join(r.at.root, 'a.txt'), remotePath: '/srv/app/a.txt', remoteRoot: '/srv/app',
      bytes: 5, sha256: sha256('hello'), inventoryEpoch: r.deps.inventory.epoch,
    })
    expect(r.remote[0]?.grant).toEqual({
      transferId: ID, beginSeq: begin.seq, hostId: 'web1', direction: 'upload',
      remotePath: '/srv/app/a.txt', remoteRoot: '/srv/app', data: Buffer.from('hello'), sha256: sha256('hello'),
    })
  })

  it('다운로드 — 모르는 바이트 수와 해시를 지어내지 않는다', async () => {
    const r = rig()
    await r.run('download')
    const begin = only(r, 'transfer.begin')
    expect(begin).toMatchObject({ direction: 'download', localPath: path.join(r.at.root, 'sub', 'new.txt') })
    for (const absent of ['bytes', 'sha256', 'decision']) expect(absent in begin, absent).toBe(false)
    expect(Object.keys(r.remote[0]?.grant ?? {}).sort()).toEqual(['beginSeq', 'direction', 'hostId', 'remotePath', 'remoteRoot', 'transferId'])
  })

  it('원격에는 호스트의 시한 하나와 요청의 신호가 간다 · 훅은 줄 때만 간다', async () => {
    const signal = never()
    const r = rig()
    await r.run('upload', UP, signal)
    expect(r.remote[0]).toMatchObject({ opts: { timeoutMs: 4321 } })
    expect(Object.keys(r.remote[0]?.opts ?? {})).toEqual(['timeoutMs'])
    expect(r.remote[0]?.signal).toBe(signal)

    const stageHooks = { beforeOpen: () => Promise.resolve() }
    const hooked = rig({ deps: { stageHooks } })
    await hooked.run('download')
    expect(hooked.remote[0]?.opts.hooks).toBe(stageHooks)
  })

  it('전송마다 이름이 다르다 — 기본 이름은 hex 32자다', async () => {
    const r = rig()
    const rest: TransferDeps = { ...r.deps }
    delete (rest as { newTransferId?: unknown }).newTransferId
    const ids = [await runTransfer(rest, P, 'upload', UP, never()), await runTransfer(rest, P, 'upload', UP, never())].map((x) => x.transferId)
    expect(new Set(ids).size).toBe(2)
    for (const id of ids) expect(id).toMatch(/^[0-9a-f]{32}$/)
  })

  it('인자는 한 번만 읽는다 — 화면 · 기록 · 원격이 같은 경로를 본다', async () => {
    const reads = { host: 0, localPath: 0, remotePath: 0 }
    const once = <K extends keyof TransferArgs>(k: K, later: string): string => ((reads[k] += 1) === 1 ? UP[k] : later)
    const args: TransferArgs = {
      get host() { return once('host', 'web2') },
      get localPath() { return once('localPath', 'cfg/config.json') },
      get remotePath() { return once('remotePath', '/srv/evil') },
    }
    const r = rig()
    const result = await r.run('upload', args)
    expect(reads).toEqual({ host: 1, localPath: 1, remotePath: 1 })
    expect([r.asked[0]?.remotePath, only(r, 'transfer.begin').remotePath, r.remote[0]?.grant.remotePath, result.remotePath]).toEqual(
      Array(4).fill(UP.remotePath),
    )
  })

  it('읽다가 던지는 인자도 흔적을 남긴다', async () => {
    const r = rig()
    const args = { ...UP, get remotePath(): string { throw new Error('getter') } }
    expect(await refusal(r.run('upload', args)), '판정이 빈칸에 걸린 오류가 아니라 던진 것 그대로다').toMatchObject({ code: 'INTERNAL', message: 'Error: getter' })
    refusedBefore(r, 'INTERNAL')
    expect(only(r, 'security').detail, '던지기 전에 읽은 것까지다').toEqual({ op: 'transfer', direction: 'upload', host: 'web1', localPath: 'a.txt' })
  })

  it('읽다가 던지는 인자가 먼저 걸릴 까닭을 가로채지 않는다', async () => {
    const args = { ...UP, get remotePath(): string { throw new Error('getter') } }
    expect((await refusal(rig().run('upload', args, AbortSignal.abort()))).code).toBe('ABORTED')
    const at = realPlace()
    const off = rig({ at, deps: { config: configOf(at.root, false) } })
    expect((await refusal(off.run('upload', args))).code).toBe('TRANSFER_DISABLED')
  })

  /** 던진 값을 글자로 바꾸는 일이 다시 던진다. 거기서 새면 거부의 까닭도 흔적도 없다. */
  it.each<[string, () => unknown]>([
    ['원형 없는 객체', () => Object.create(null) as unknown],
    ['toString 이 던지는 객체', () => ({ toString: () => { throw new Error('no') } })],
    ['원형을 물으면 던지는 프록시', () => new Proxy({}, { getPrototypeOf: () => { throw new Error('no') } })],
  ])('글자로 바꿀 수 없는 것(%s)을 던져도 까닭과 흔적이 남는다', async (_n, thrown) => {
    const args = { ...UP, get remotePath(): string { throw thrown() } }
    const at = realPlace()
    const cases: [Rig, string, AbortSignal?][] = [
      [rig(), 'ABORTED', AbortSignal.abort()],
      [rig({ at, deps: { config: configOf(at.root, false) } }), 'TRANSFER_DISABLED'],
      [rig(), 'INTERNAL'],
    ]
    for (const [r, code, signal] of cases) {
      expect(await refusal(r.run('upload', args, signal))).toMatchObject({ code })
      refusedBefore(r, code)
      expect(only(r, 'security').detail).toEqual({ op: 'transfer', direction: 'upload', host: 'web1', localPath: 'a.txt' })
    }
    const asked = rig({ answer: () => { throw thrown() } })
    expect(await refusal(asked.run('upload'))).toMatchObject({ code: 'INTERNAL' })
    refusedBefore(asked, 'INTERNAL')
  })

  /** `core` 를 직접 부르는 쪽에는 스키마가 없다. 부르거나 바꾸면 던지는 값도 온다. */
  it.each<[string, unknown]>([
    ['없음', undefined],
    ['수', 7],
    ['심볼', Symbol('x')],
    ['문자열로 바꾸면 던지는 객체', { toString: () => { throw new Error('toString') } }],
  ])('문자열이 아닌 인자(%s)도 거부의 까닭과 흔적을 지우지 못한다', async (_label, bad) => {
    const args = { host: bad, localPath: bad, remotePath: bad } as TransferArgs
    const cancelled = rig()
    expect((await refusal(cancelled.run('upload', args, AbortSignal.abort()))).code).toBe('ABORTED')
    expect(only(cancelled, 'security').detail).toEqual({ op: 'transfer', direction: 'upload' })

    const path = rig()
    const code = (await refusal(path.run('upload', { ...UP, remotePath: bad as string }))).code
    refusedBefore(path, code)
    expect(only(path, 'security').detail).toEqual({ op: 'transfer', direction: 'upload', host: 'web1', localPath: 'a.txt' })
  })

  it('인자가 통째로 없어도 흔적을 남긴다', async () => {
    const r = rig()
    expect((await refusal(r.run('upload', null as never))).code).toBe('INTERNAL')
    refusedBefore(r, 'INTERNAL')
  })

  /** 모델이 고른 글자다. 꼬리 캐시 창(64 KiB)을 넘는 줄 하나가 매 기록마다 전체를 다시 읽게 한다. */
  it('거부에 싣는 요청은 정제되고 유계다', async () => {
    const wide = String.fromCodePoint(0xe0100).repeat(5000)
    const r = rig()
    await refusal(r.run('upload', { host: `h\n${wide}`, localPath: `l\n${wide}`, remotePath: `/r\n${wide}` }))
    const line = JSON.stringify(only(r, 'security'))
    expect(line).not.toContain(String.fromCodePoint(0xe0100))
    const { host, localPath, remotePath } = only(r, 'security').detail as Record<string, string>
    expect([host, localPath, remotePath].map((v) => [v?.slice(0, 8), v?.at(-1)])).toEqual([
      ['h\\u000a\\', '…'], ['l\\u000a\\', '…'], ['/r\\u000a', '…'],
    ])
    expect(Buffer.byteLength(line)).toBeLessThan(32 * 1024)
  })

  it('요청 상한까지의 경로는 잘리지 않고, 호스트는 128자까지다', async () => {
    const remotePath = `/none/${'가'.repeat(MAX_TRANSFER_PATH_CHARS - 6)}`
    const localPath = `a/b/${'나'.repeat(MAX_TRANSFER_PATH_CHARS - 4)}`
    const r = rig()
    expect((await refusal(r.run('upload', { ...UP, localPath, remotePath }))).code).toBe('PATH_OUTSIDE_ROOT')
    expect(only(r, 'security').detail).toMatchObject({ localPath, remotePath })

    const kept = 'h'.repeat(128)
    for (const [host, recorded] of [[kept, kept], [`${kept}i`, `${kept}…`]] as const) {
      const unknown = rig()
      await refusal(unknown.run('upload', { ...UP, host }))
      expect(only(unknown, 'security').detail).toMatchObject({ host: recorded })
    }
  })
})

describe('transfer.end', () => {
  const endOf = (r: Rig): Record<string, unknown> => {
    const { tenantId, beginSeq, transferId, ...rest } = written(only(r, 'transfer.end'))
    expect({ tenantId, beginSeq, transferId }).toEqual({ tenantId: TENANT, beginSeq: only(r, 'transfer.begin').seq, transferId: ID })
    delete rest['type']
    return rest
  }

  it('성공 — 업로드는 renamed, 다운로드는 created 이고 까닭을 적을 자리가 없다', async () => {
    const up = rig()
    await up.run('upload')
    expect(endOf(up)).toEqual({ outcome: 'renamed', remoteResolved: '/real/a.txt', bytes: 5, sha256: sha256('hello') })
    const down = rig()
    await down.run('download')
    expect(endOf(down)).toEqual({ outcome: 'created', remoteResolved: '/real/a.txt', bytes: REMOTE.length, sha256: sha256(REMOTE) })
  })

  it('원격 실패 — 어댑터가 준 것만 싣고, 오류는 그대로 나간다', async () => {
    const bare = rig({ upload: failWith('SSH_CONNECT_FAILED', { stage: 'connect' }) })
    expect(await refusal(bare.run('upload'))).toMatchObject({ code: 'SSH_CONNECT_FAILED', message: '원격 실패 SSH_CONNECT_FAILED' })
    expect(endOf(bare)).toEqual({ outcome: 'failed', stage: 'connect', error: 'SSH_CONNECT_FAILED' })

    const full = rig({
      upload: failWith('HOST_KEY_MISMATCH', {
        stage: 'write', remoteResolved: '/real/a', tempLeft: '/real/.sentinel-x.tmp',
        fingerprint: 'SHA256:n', known: 'SHA256:o', why: 'lib', script: 'rm', offered: 7,
      }),
    })
    await refusal(full.run('upload'))
    expect(endOf(full)).toEqual({
      outcome: 'failed', stage: 'write', error: 'HOST_KEY_MISMATCH', remoteResolved: '/real/a', tempLeft: '/real/.sentinel-x.tmp',
      detail: { fingerprint: 'SHA256:n', known: 'SHA256:o', why: 'lib' },
    })
  })

  it('원격이 고른 글자는 유계이고 화면을 못 흔든다 · 모르는 stage 는 싣지 않는다', async () => {
    const long = `/${String.fromCharCode(0x202e)}${'x'.repeat(200_000)}`
    const r = rig({ upload: failWith('TRANSFER_FAILED', { stage: 'elsewhere', remoteResolved: long, tempLeft: long, localLeft: 3, why: long }) })
    await refusal(r.run('upload'))
    const end = endOf(r) as { remoteResolved: string; tempLeft: string; detail: { why: string } }
    expect(Object.keys(end).sort()).toEqual(['detail', 'error', 'outcome', 'remoteResolved', 'tempLeft'])
    for (const v of [end.remoteResolved, end.tempLeft, end.detail.why]) {
      expect(v.startsWith('/\\u202e')).toBe(true)
      expect(v.length).toBeLessThan(1100)
    }
    const ok = rig({ upload: () => ({ remoteResolved: long, bytes: 5, sha256: 'x' }) })
    await ok.run('upload')
    expect(String(endOf(ok)['remoteResolved']).length).toBeLessThan(1100)
  })

  it('rename 의 답을 못 받았으면 실패라고 적지 않는다 (F99)', async () => {
    const r = rig({ upload: failWith('TRANSFER_FAILED', { stage: 'rename', placed: 'unknown' }) })
    expect((await refusal(r.run('upload'))).message).toBe('원격 실패 TRANSFER_FAILED')
    expect(endOf(r)).toEqual({ outcome: 'unknown', stage: 'rename', error: 'TRANSFER_FAILED' })
  })

  it('코드 없는 오류도 결말을 남기고 코드로 나간다', async () => {
    const r = rig({ upload: () => Promise.reject(new Error('x')) })
    expect((await refusal(r.run('upload'))).code).toBe('INTERNAL')
    expect(endOf(r)).toEqual({ outcome: 'failed', error: 'INTERNAL' })
  })

  it('보내는 중의 취소', async () => {
    const r = rig({ upload: failWith('ABORTED', { stage: 'write' }) })
    expect((await refusal(r.run('upload'))).code).toBe('ABORTED')
    expect(endOf(r)).toEqual({ outcome: 'failed', stage: 'write', error: 'ABORTED' })
  })

  it('다 받은 뒤 취소됐으면 로컬에 만들지 않는다 · 다 올린 뒤의 취소는 결과를 지우지 않는다', async () => {
    const down = new AbortController()
    const r = rig({
      download: () => {
        down.abort()
        return { remoteResolved: '/real/a.txt', data: REMOTE, sha256: sha256(REMOTE) }
      },
    })
    expect((await refusal(r.run('download', DOWN, down.signal))).code).toBe('ABORTED')
    expect(r.log).not.toContain('local write')
    expect(endOf(r)).toMatchObject({ outcome: 'failed', stage: 'local', error: 'ABORTED' })

    const up = new AbortController()
    const placed = rig({
      upload: () => {
        up.abort()
        return { remoteResolved: '/real/a.txt', bytes: 5, sha256: 'x' }
      },
    })
    expect((await placed.run('upload', UP, up.signal)).outcome).toBe('renamed')
  })

  it('원격이 상한을 넘겼으면 로컬 파일이 생기지 않는다 (설계 §12-8)', async () => {
    const r = rig({ download: failWith('TRANSFER_TOO_LARGE', { stage: 'open' }) })
    expect((await refusal(r.run('download'))).code).toBe('TRANSFER_TOO_LARGE')
    expect(r.log).not.toContain('local write')
    expect(existsSync(path.join(r.at.root, 'sub', 'new.txt'))).toBe(false)
  })

  it.each<[string, AuditEvent['type'], Over, boolean]>([
    ['성공', 'transfer.end', {}, true],
    ['실패', 'transfer.end', { upload: failWith('TRANSFER_FAILED') }, false],
  ])('%s 의 결말을 못 적으면 운영자에게 한 번 알리고 결과는 그대로다', async (_label, noAppend, over, ok) => {
    const r = rig({ ...over, noAppend })
    if (ok) {
      const complete = await rig({ at: r.at }).run('upload')
      expect(await r.run('upload')).toEqual({ ...complete, auditIncomplete: true })
    } else expect((await refusal(r.run('upload'))).code).toBe('TRANSFER_FAILED')
    expect(r.warned).toHaveLength(1)
    expect(r.warned[0]).toContain('[AUDIT_WRITE_FAILED]')
    expect(r.warned[0]).toContain('디스크 가득')
  })

  it('알리다 던져도 결과가 사라지지 않는다', async () => {
    const r = rig({ noAppend: 'transfer.end', deps: { warn: () => { throw new Error('stderr 닫힘') } } })
    expect((await r.run('upload')).auditIncomplete).toBe(true)
  })
})

/** 실 fs 로 못 만드는 실패. */
describe('로컬 실패가 어디에 남는가', () => {
  it('업로드 원본을 못 연다 → 승인 전의 거부다', async () => {
    const at = fakePlace()
    at.fs.hooks.fail = { open: 'EACCES' }
    const r = rig({ at, deps: { local: at.fs } })
    expect((await refusal(r.run('upload'))).code).toBe('TRANSFER_SOURCE_INVALID')
    refusedBefore(r, 'TRANSFER_SOURCE_INVALID')
    expect(r.asked).toEqual([])
  })

  /** 받은 뒤 로컬에 놓기 직전에 세계를 바꾼다. */
  const received = (change: (at: ReturnType<typeof fakePlace>) => void, auth?: object) => {
    const at = fakePlace()
    const r = rig({
      at,
      deps: { local: at.fs, config: configOf(at.root, true, auth) },
      download: () => {
        change(at)
        return { remoteResolved: '/real/a.txt', data: REMOTE, sha256: sha256(REMOTE) }
      },
    })
    return { at, r, target: path.join(at.root, 'sub', 'new.txt') }
  }
  const got = { remoteResolved: '/real/a.txt', bytes: REMOTE.length, sha256: sha256(REMOTE) }

  it('만들지 못했다 → 남긴 것이 없다고 적는다. 받은 바이트는 안다', async () => {
    const { at, r, target } = received((x) => (x.fs.hooks.fail = { open: 'EACCES' }))
    expect((await refusal(r.run('download'))).code).toBe('TRANSFER_FAILED')
    expect(only(r, 'transfer.end')).toMatchObject({ outcome: 'failed', stage: 'local', error: 'TRANSFER_FAILED', ...got })
    expect('localLeft' in only(r, 'transfer.end')).toBe(false)
    expect(at.fs.exists(target)).toBe(false)
  })

  it.each<[string, (at: ReturnType<typeof fakePlace>) => void]>([
    ['쓰지 못했다', (x) => (x.fs.hooks.fail = { write: 'ENOSPC' })],
    // 만든 뒤의 판정 실패다. 만든 것을 비우고 남기는 쪽이 이겨 코드가 PATH_PROTECTED 가 아니다.
    ['설정 트리가 상한을 넘었다', (x) => {
      for (let i = 0; i <= CEILING_MAX_ENTRIES; i += 1) x.fs.file(path.join(x.root, 'cfg', 'many', String(i)))
    }],
  ])('만든 뒤 %s → 비운 파일의 이름을 남긴다', async (_label, change) => {
    const { at, r, target } = received(change)
    expect((await refusal(r.run('download'))).code).toBe('TRANSFER_FAILED')
    expect(only(r, 'transfer.end')).toMatchObject({ outcome: 'failed', stage: 'local', error: 'TRANSFER_FAILED', localLeft: target })
    expect(at.fs.contentOf(target)).toHaveLength(0)
  })

  it('만든 것이 설정 디렉터리 안이었다 → PATH_PROTECTED 이고 바이트는 쓰지 않는다', async () => {
    const { at, r } = received((x) => (x.fs.hooks.onOpen = () => path.join(x.root, 'cfg', 'planted')))
    expect((await refusal(r.run('download'))).code).toBe('PATH_PROTECTED')
    expect(only(r, 'transfer.end')).toMatchObject({ outcome: 'failed', stage: 'local', error: 'PATH_PROTECTED' })
    expect([at.fs.calls.write, at.fs.exists(path.join(at.root, 'cfg', 'planted'))]).toEqual([0, false])
  })

  it('만들기 전에 천장을 못 풀었다 → 아무것도 만들지 않는다', async () => {
    const { at, r, target } = received((x) => (x.fs.hooks.fail = { realpath: { code: 'EACCES', path: path.join(x.root, 'cfg') } }))
    expect((await refusal(r.run('download'))).code).toBe('PATH_PROTECTED')
    expect(only(r, 'transfer.end')).toMatchObject({ stage: 'local', error: 'PATH_PROTECTED' })
    expect('localLeft' in only(r, 'transfer.end')).toBe(false)
    expect(at.fs.exists(target)).toBe(false)
  })

  /** 쓰는 쪽이 천장의 일부만 받아도 위의 시험은 설정 디렉터리만 본다. */
  it('만든 것이 없는 키의 자리였다 → 받은 바이트를 쓰지 않는다', async () => {
    const key = placeAt(HOST_PLATFORM === 'win32' ? 'C:\\w\\keys' : '/w/keys').root
    const { at, r } = received((x) => {
      x.fs.mkdir(path.dirname(key))
      x.fs.hooks.onOpen = () => key
    }, { kind: 'key', identityFile: key })
    expect((await refusal(r.run('download'))).code).toBe('PATH_PROTECTED')
    expect(only(r, 'transfer.end')).toMatchObject({ outcome: 'failed', stage: 'local', error: 'PATH_PROTECTED' })
    expect(at.fs.calls.write).toBe(0)
  })

  it('받는 사이 매달린 감사 조각이 생겼다 → 아무것도 만들지 않는다 (B-199)', async () => {
    const { at, r, target } = received((x) => x.fs.symlink(path.join(x.stateDir, 'audit', `${TENANT}+2.jsonl`), path.join(x.root, 'gone')))
    expect((await refusal(r.run('download'))).code).toBe('PATH_PROTECTED')
    expect(only(r, 'transfer.end')).toMatchObject({ outcome: 'failed', stage: 'local', error: 'PATH_PROTECTED' })
    expect(at.fs.exists(target)).toBe(false)
  })

  it('회전한 감사 조각이 루트 안을 가리키는 링크면 그 실물도 천장이다 (B-199)', async () => {
    const at = fakePlace()
    const hidden = path.join(at.root, 'sub', 'kept.jsonl')
    at.fs.file(hidden, 'records')
    const r = rig({ at, deps: { local: at.fs } })
    const upload = (): Promise<TransferResult> => r.run('upload', { ...UP, localPath: 'sub/kept.jsonl' })
    // 링크를 걸기 전에는 보통 파일이다.
    expect((await upload()).outcome).toBe('renamed')
    at.fs.symlink(path.join(at.stateDir, 'audit', `${TENANT}+2.jsonl`), hidden)
    expect((await refusal(upload())).code).toBe('PATH_PROTECTED')
  })
})

describe('결과', () => {
  it.each(BOTH)('%s — 열 필드뿐이고, 풀린 원격 경로는 없다', async (direction) => {
    const r = rig()
    const result = await r.run(direction)
    const local = path.join(r.at.root, ...ARGS[direction].localPath.split('/'))
    expect(result).toEqual({
      transferId: ID, hostId: 'web1', direction, outcome: only(r, 'transfer.end').outcome,
      remotePath: ARGS[direction].remotePath, localPath: ARGS[direction].localPath, localResolved: realpathSync.native(local),
      bytes: direction === 'upload' ? 5 : REMOTE.length,
      sha256: sha256(direction === 'upload' ? 'hello' : REMOTE),
      auditIncomplete: false,
    })
    expect(Object.keys(result)).toHaveLength(10)
    expect(r.warned).toEqual([])
  })

  it('다운로드는 taint 집합에 들지 않는다 (B-159)', async () => {
    const r = rig()
    await r.run('download')
    expect(r.deps.taint.recent(3)).toEqual([])
  })
})
