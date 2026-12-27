import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import {
  HOST_PLATFORM,
  MAX_CONCURRENT_TRANSFERS,
  SentinelError,
  createFileAuditSink,
  createFileInventory,
  createGrantStore,
  createMemoryAuditSink,
  createMemoryTrustStore,
  createSlots,
  createSsh2TransferAdapter,
  createTaintSession,
  parseConfig,
  realLocalFs,
  runTransfer,
  type AuditSink,
  type GrantStore,
  type LocalFs,
  type PipelineDeps,
  type TransferAdapter,
} from '@sentinel-ssh/core'
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest'
import { createFakeLocalFs, type FakeLocalFs } from '../../core/test/helpers/fake-local-fs.js'
import { dir, file, keyPair, startLoopbackSshd, type LoopbackSshd } from '../../core/test/helpers/loopback-sshd.js'
import { CEILING_MAX_ENTRIES } from '../../core/src/transfer/limits.js'
import { ERROR_CODE_META } from '../src/register.js'
import { main, registerAll, type HandlerCtx, type RegisterContext } from '../src/server.js'

/**
 * **전송의 이음매.** 순서와 천장은 `transfer-run.test.ts` 가, 서버가 받은 것은 `transfer-loopback.test.ts` 가 본다.
 * 여기서는 등록된 핸들러를 불러 — 전용 승인 화면을 띄우는지, exec 의 문을 건드리지 않는지, 앞서 연결하지 않는지,
 * 운영자의 일이 운영자에게 가는지 — 부품 시험이 못 보는 것만 본다.
 */

const REMOTE = Buffer.from('remote bytes')
const UP = { host: 'web1', localPath: 'a.txt', remotePath: '/srv/app/a.txt' }
const DOWN = { host: 'web1', localPath: 'new.txt', remotePath: '/srv/app/a.txt' }
const TOOLS = [['ssh_upload', UP], ['ssh_download', DOWN]] as const

const base = realpathSync.native(mkdtempSync(path.join(tmpdir(), 'sentinel-xfer-')))
afterAll(() => rmSync(base, { recursive: true, force: true }))
const cleanups: (() => void)[] = []
afterEach(() => {
  for (const f of cleanups.splice(0).reverse()) f()
})

type Place = { readonly root: string; readonly cfg: string }
let nth = 0
/** 설정 디렉터리가 루트 안에 있다 — 정상 구성이고, 그래서 천장이 있다. */
const realPlace = (): Place => {
  const root = path.join(base, String((nth += 1)))
  const cfg = path.join(root, 'cfg')
  mkdirSync(cfg, { recursive: true })
  writeFileSync(path.join(root, 'a.txt'), 'hello')
  return { root, cfg }
}
const mod = HOST_PLATFORM === 'win32' ? path.win32 : path.posix
const FAKE_ROOT = HOST_PLATFORM === 'win32' ? 'C:\\w\\root' : '/w/root'
const FAKE_AT: Place = { root: FAKE_ROOT, cfg: mod.join(FAKE_ROOT, 'cfg') }
const KEY = mod.join(FAKE_ROOT, '..', 'keys', 'id')
const fakeWorld = (): FakeLocalFs => {
  const fs = createFakeLocalFs(HOST_PLATFORM)
  fs.file(mod.join(FAKE_AT.root, 'a.txt'), 'hello')
  fs.file(mod.join(FAKE_AT.cfg, 'config.json'), '{}')
  fs.file(KEY, 'PRIVATE')
  return fs
}

const configOf = (root: string, transfer = true, host: object = {}) => ({
  tenantId: 'local',
  hosts: [
    { id: 'web1', hostname: 'web1.example', user: 'u', auth: { kind: 'key', identityFile: KEY }, ...host },
    { id: 'web2', hostname: 'web2.example', user: 'u', auth: { kind: 'agent' } },
  ],
  policy: { autoAllow: [] },
  ...(transfer ? { transfer: { localRoot: root, remoteRoots: ['/srv/app'] } } : {}),
})

type Result = { _meta?: Record<string, string>; structuredContent?: Record<string, unknown>; content: { text: string }[]; isError: boolean }
const codeOf = (r: Result): unknown => r._meta?.[ERROR_CODE_META]

/** 답할 때마다 화면의 문장을 적는다. `leaves` 는 답하기 직전에 클라이언트가 요청을 거둔다. */
const asker = (action: 'accept' | 'decline' | Error = 'accept', leaves = false) => {
  const screens: string[] = []
  const gone = new AbortController()
  const c: HandlerCtx = {
    mcpReq: {
      signal: gone.signal,
      elicitInput: (p) => {
        screens.push(p.message)
        if (leaves) gone.abort()
        if (action instanceof Error) return Promise.reject(action)
        return Promise.resolve(action === 'accept' ? { action, content: {} } : { action })
      },
    },
  }
  return { c, screens }
}

const fakeRegistrar = () => {
  const tools = new Map<string, (a: unknown, c: HandlerCtx) => Promise<Result>>()
  return {
    registrar: { registerTool: (n: string, _c: object, cb: unknown) => void tools.set(n, cb as never) },
    call: (n: string, args: unknown, c: HandlerCtx): Promise<Result> => {
      const cb = tools.get(n)
      if (cb === undefined) throw new Error(`${n} 이 등록되지 않았다`)
      return cb(args, c)
    },
  }
}

const setup = (
  over: { at?: Place; config?: object; local?: LocalFs; adapter?: TransferAdapter; audit?: (real: AuditSink) => AuditSink } = {},
) => {
  const at = over.at ?? realPlace()
  const config = parseConfig(over.config ?? configOf(at.root))
  const memory = createMemoryAuditSink(() => new Date(0))
  const audit = over.audit?.(memory) ?? memory
  const [warns, grantCalls]: [string[], string[]] = [[], []]
  // 삼킨 호출도 보이게 **센다**. 던지는 페이크는 `catch {}` 하나에 가려진다.
  const grants = new Proxy(createGrantStore(() => 0), {
    get: (t, k) => (...a: unknown[]) => {
      grantCalls.push(String(k))
      return (t[k as keyof GrantStore] as (...x: unknown[]) => unknown).apply(t, a)
    },
  })
  const inventory = createFileInventory(config)
  const taint = createTaintSession()
  const runPipeline = vi.fn<RegisterContext['runPipeline']>(() => Promise.reject(new Error('전송은 파이프라인을 타지 않는다')))
  const { registrar, call } = fakeRegistrar()
  registerAll(registrar, {
    config,
    principal: { tenantId: 'local', id: 'local', source: 'stdio-local' },
    runPipeline,
    runTransfer,
    listHosts: () => [],
    warn: (m) => void warns.push(m),
    deps: { inventory, audit, grants, taint } as unknown as PipelineDeps,
    tunnels: {} as never,
    transfer: {
      config, inventory, audit, taint, grants,
      transferAdapter: over.adapter ?? {
        upload: () => Promise.resolve({ remoteResolved: '/real/a.txt', bytes: 5, sha256: 'x' }),
        download: () => Promise.resolve({ remoteResolved: '/real/a.txt', data: REMOTE, sha256: 'x' }),
      },
      slots: createSlots(MAX_CONCURRENT_TRANSFERS, '둘까지다'),
      local: over.local ?? realLocalFs,
      configPath: mod.join(at.cfg, 'config.json'),
      stateDir: mod.join(at.cfg, 'state'),
      warn: () => undefined,
    },
  })
  return { at, call, warns, grantCalls, runPipeline, records: () => memory.read('local') }
}

describe('전송 핸들러 — 승인 하나에 전송 하나', () => {
  it.each([
    ['ssh_upload', UP, 'renamed', '업로드:'],
    ['ssh_download', DOWN, 'created', '다운로드:'],
  ] as const)('%s — 전용 화면으로 한 번 묻고, 감사에 시작과 결말을 남긴다', async (tool, args, outcome, head) => {
    const s = setup()
    const { c, screens } = asker()
    const r = await s.call(tool, args, c)
    expect([r.isError, r.structuredContent?.['outcome']]).toEqual([false, outcome])
    expect(s.records().map((x) => x.type)).toEqual(['transfer.begin', 'transfer.end'])
    expect(screens).toHaveLength(1)
    expect(screens[0]).toContain(head)
    // exec 화면은 세션을 고르게 한다. 섞이면 사람은 주지 않은 창을 준 줄 안다.
    expect(screens[0]).not.toMatch(/session|세션|다시 묻지/)
  })

  it.each(TOOLS)('%s — exec 의 문을 건드리지 않는다: 파이프라인도 창도 0 번이다 (설계 §12-13)', async (tool, args) => {
    const s = setup()
    expect((await s.call(tool, args, asker().c)).isError).toBe(false)
    expect(s.runPipeline).toHaveBeenCalledTimes(0)
    expect(s.grantCalls).toEqual([])
  })

  it.each(TOOLS)('%s — 거부하면 그 호스트의 exec 창을 닫는 것 하나만 부른다', async (tool, args) => {
    const s = setup()
    const r = await s.call(tool, args, asker('decline').c)
    expect(codeOf(r)).toBe('APPROVAL_DENIED')
    expect(s.runPipeline).toHaveBeenCalledTimes(0)
    expect(s.grantCalls).toEqual(['decline'])
    expect(s.records().map((x) => x.type)).toEqual(['security'])
  })

  it.each(TOOLS)('%s — 거둔 요청은 승인이 와도 보내지 않는다', async (tool, args) => {
    const s = setup()
    expect(codeOf(await s.call(tool, args, asker('accept', true).c))).toBe('ABORTED')
    expect(s.records().map((x) => x.type)).toEqual(['security'])
  })

  /** 운영자의 클라이언트가 양식을 못 띄우는 것이다. 모델만 알면 아무도 고치지 않는다. */
  it.each(TOOLS)('%s — 승인을 묻지 못하면 운영자에게 한 번만 알린다', async (tool, args) => {
    const s = setup()
    for (let i = 0; i < 2; i += 1) expect(codeOf(await s.call(tool, args, asker(new Error('양식을 못 띄운다')).c))).toBe('APPROVAL_UNAVAILABLE')
    expect(s.warns).toEqual([expect.stringContaining('양식을 못 띄운다')])
  })

  it.each(TOOLS)('%s — transfer 절이 없으면 묻지 않고 TRANSFER_DISABLED', async (tool, args) => {
    const at = realPlace()
    const s = setup({ at, config: configOf(at.root, false) })
    const { c, screens } = asker()
    expect(codeOf(await s.call(tool, args, c))).toBe('TRANSFER_DISABLED')
    expect(screens).toEqual([])
  })

  it('천장에 닿으면 묻지 않고 PATH_PROTECTED — 제품이 제 일을 한 것이라 운영자에게 알리지 않는다', async () => {
    const s = setup()
    writeFileSync(path.join(s.at.cfg, 'config.json'), '{}')
    const { c, screens } = asker()
    expect(codeOf(await s.call('ssh_upload', { ...UP, localPath: 'cfg/config.json' }, c))).toBe('PATH_PROTECTED')
    expect([screens, s.warns]).toEqual([[], []])
  })

  /** 풀린 원격 경로는 원격이 고른 글자다. 모델에게는 요청한 것만 돌아간다(설계 §3-1). */
  it('원격이 푼 경로는 성공에도 실패에도 모델에게 가지 않는다', async () => {
    const fail = () => Promise.reject(new SentinelError('PATH_OUTSIDE_ROOT', '루트 밖이다', { remoteResolved: '/real/secret', stage: 'contain' }))
    for (const adapter of [undefined, { upload: fail, download: fail }]) {
      const s = setup(adapter === undefined ? {} : { adapter })
      for (const [tool, args] of TOOLS) expect(JSON.stringify(await s.call(tool, args, asker().c)), tool).not.toContain('/real/')
    }
  })
})

describe('운영자만 고칠 수 있는 거부는 운영자에게도 간다 (F100)', () => {
  const sub = (p: string): string => mod.join(FAKE_AT.cfg, p)
  const creatingAt = (p: string, more: FakeLocalFs['hooks']['fail'] = {}) => (fs: FakeLocalFs): LocalFs => {
    fs.hooks.onOpen = (_p, flags) => {
      if (flags !== 'wx') return undefined
      fs.hooks.fail = more
      return p
    }
    return fs
  }
  const failing = (fail: FakeLocalFs['hooks']['fail']) => (fs: FakeLocalFs): LocalFs => {
    fs.hooks.fail = fail
    return fs
  }
  const CASES: readonly (readonly [string, string, (fs: FakeLocalFs) => LocalFs, string | undefined])[] = [
    ['tree-limit', 'PATH_PROTECTED', (fs) => {
      for (let i = 0; i <= CEILING_MAX_ENTRIES; i += 1) fs.file(sub(`many/f${String(i)}`))
      return fs
    }, undefined],
    ['unreadable', 'PATH_PROTECTED', failing({ realpath: { code: 'EACCES', path: FAKE_AT.cfg } }), undefined],
    ['dangling-key', 'PATH_PROTECTED', (fs) => {
      fs.unlink(KEY)
      fs.symlink(KEY, mod.join(FAKE_ROOT, '..', 'gone'))
      return fs
    }, undefined],
    ['identity-broken', 'PATH_PROTECTED', (fs) => ({ ...fs, lstat: (p) => ({ ...fs.lstat(p), dev: 0n }) }), undefined],
    ['created-unjudged', 'PATH_PROTECTED', (fs) => {
      const { dev, ino } = fs.lstat(sub('config.json'))
      let made: number | undefined
      return {
        ...fs,
        open: (p, flags) => {
          const fd = fs.open(p, flags)
          if (flags === 'wx') made = fd
          return fd
        },
        fstat: (fd) => (fd === made ? { ...fs.fstat(fd), dev, ino } : fs.fstat(fd)),
      }
    }, mod.join(FAKE_AT.root, 'new.txt')],
    ['created-at-key', 'PATH_PROTECTED', (fs) => {
      fs.unlink(KEY)
      return creatingAt(KEY)(fs)
    }, KEY],
    ['created-left', 'PATH_PROTECTED', creatingAt(sub('new.txt'), { unlink: 'EPERM' }), sub('new.txt')],
    ['unreadable', 'TRANSFER_FAILED', creatingAt(mod.join(FAKE_AT.root, 'new.txt'), { readdir: 'EACCES' }), mod.join(FAKE_AT.root, 'new.txt')],
  ]

  it.each(CASES)('%s (%s) — 한 줄이고, 무엇을 하라는지와 남은 이름이 잘리지 않는다', async (operator, code, world, left) => {
    const s = setup({ at: FAKE_AT, local: world(fakeWorld()) })
    const r = await s.call('ssh_download', DOWN, asker().c)
    expect(codeOf(r)).toBe(code)
    expect(s.warns).toHaveLength(1)
    const [line = ''] = s.warns
    expect(line).toContain(`[${code}] web1`)
    expect(line).toContain(`operator="${operator}"`)
    const sentence = r.content[0]?.text.replace(/^\S+ /, '') ?? ''
    expect(sentence).toMatch(/^".*운영자.*"$/)
    expect(sentence).not.toContain('…')
    expect(line).toContain(sentence)
    if (left === undefined) expect(line).not.toContain('localLeft=')
    else expect(line).toContain(`localLeft=${left}`)
    // 이름과 자리는 운영자의 것이다.
    expect(JSON.stringify(r)).not.toContain(operator)
    if (left !== undefined) expect(JSON.stringify(r)).not.toContain(JSON.stringify(left).slice(1, -1))
  })

  it('같은 까닭은 한 줄이고, 다른 까닭이나 다른 호스트는 가려지지 않는다', async () => {
    const fs = fakeWorld()
    const s = setup({ at: FAKE_AT, local: fs })
    const go = (host = 'web1') => s.call('ssh_upload', { ...UP, host }, asker().c)
    fs.hooks.fail = { realpath: { code: 'EACCES', path: FAKE_AT.cfg } }
    await go()
    await go()
    expect(s.warns).toHaveLength(1)
    await go('web2')
    expect(s.warns).toHaveLength(2)
    fs.hooks.fail = undefined
    for (let i = 0; i <= CEILING_MAX_ENTRIES; i += 1) fs.file(sub(`many/f${String(i)}`))
    await go()
    expect(s.warns).toHaveLength(3)
    expect(s.warns[2]).toContain('tree-limit')
  })
})

describe('등록된 핸들러에서 진짜 ssh2 서버까지', () => {
  const HOST_KEY = keyPair()
  const identityFile = path.join(base, 'id')
  writeFileSync(identityFile, keyPair().private, { mode: 0o600 })
  const sshd = async (): Promise<{ box: LoopbackSshd; at: Place; config: ReturnType<typeof configOf>; entry: Record<string, unknown> }> => {
    const box = await startLoopbackSshd(HOST_KEY.private, { '/srv': dir(), '/srv/app': dir(), '/srv/app/a.txt': file('from server') })
    cleanups.push(() => box.close(), () => void box.conn?.end())
    const at = realPlace()
    return {
      box,
      at,
      config: configOf(at.root, true, { hostname: '127.0.0.1', port: box.port, auth: { kind: 'key', identityFile } }),
      entry: {
        hostId: 'web1', hostname: '127.0.0.1', port: box.port, keyType: 'ssh-ed25519', keyBlobBase64: HOST_KEY.blob.toString('base64'),
        addedAt: '2026-12-27T00:00:00.000Z', addedBy: 'test',
      },
    }
  }

  /** `runTransfer` 만 부르는 시험은 핸들러가 그 앞에서 연 연결을 못 본다. */
  it.each(TOOLS)('%s — transfer.begin 을 못 쓰면 핸들러도 서버에 닿지 않는다 (불변조건 1)', async (tool, args) => {
    const { box, at, config, entry } = await sshd()
    const store = createMemoryTrustStore()
    store.put('local', entry as never)
    const s = setup({
      at,
      config,
      adapter: createSsh2TransferAdapter({ store, tenantId: 'local' }),
      audit: (real) => ({
        ...real,
        append: (t, ev) => {
          if (ev.type === 'transfer.begin') throw new SentinelError('AUDIT_WRITE_FAILED', '디스크 가득')
          return real.append(t, ev)
        },
      }),
    })
    const { c, screens } = asker()
    expect(codeOf(await s.call(tool, args, c))).toBe('AUDIT_WRITE_FAILED')
    expect(screens).toHaveLength(1)
    await box.barrier()
    // 수락 하나는 장벽 자신이다.
    expect({ accepts: box.accepts, sessions: box.sessions, ops: box.ops }).toEqual({ accepts: 1, sessions: 0, ops: [] })
  })

  it('부팅이 조립한 그대로 — 내려받은 바이트가 놓이고 부팅이 검증한 그 체인에 남는다', async () => {
    const { at, config, entry } = await sshd()
    const cfgPath = path.join(at.cfg, 'config.json')
    const stateDir = path.join(at.cfg, 'state')
    mkdirSync(stateDir)
    writeFileSync(cfgPath, JSON.stringify(config))
    writeFileSync(path.join(stateDir, 'local.json'), JSON.stringify([entry]))
    const { registrar, call } = fakeRegistrar()
    const exits: number[] = []
    await main(
      {
        env: { SENTINEL_SSH_CONFIG: cfgPath },
        homedir: () => at.root,
        readFile: (p) => readFileSync(p, 'utf8'),
        stderr: () => undefined,
        exit: ((n: number) => void exits.push(n)) as never,
      },
      { registrar, installGuard: () => () => undefined, scheduleSweep: () => () => undefined, connect: () => Promise.resolve() },
    )
    expect(exits).toEqual([])
    // 상태 디렉터리는 천장이다 — 부팅이 다른 자리를 넘기면 감사가 새 나간다.
    expect(codeOf(await call('ssh_upload', { ...UP, localPath: 'cfg/state/local.json' }, asker().c))).toBe('PATH_PROTECTED')
    const r = await call('ssh_download', DOWN, asker().c)
    expect(r.structuredContent, r.content[0]?.text).toMatchObject({ outcome: 'created', bytes: 11 })
    expect(readFileSync(path.join(at.root, 'new.txt'), 'utf8')).toBe('from server')
    const audit = createFileAuditSink(path.join(stateDir, 'audit'), () => new Date())
    expect(audit.read('local').map((x) => x.type)).toEqual(['security', 'transfer.begin', 'transfer.end'])
    expect(audit.verify('local').ok).toBe(true)
    expect(existsSync(path.join(at.cfg, 'new.txt'))).toBe(false)
  })
})
