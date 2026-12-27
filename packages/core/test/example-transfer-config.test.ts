import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, describe, expect, it } from 'vitest'
import { createMemoryAuditSink } from '../src/audit/chain.js'
import { parseConfig } from '../src/config/load.js'
import { SentinelError } from '../src/errors.js'
import { createSlots } from '../src/in-flight.js'
import { createFileInventory } from '../src/inventory/file-inventory.js'
import { localPrincipal } from '../src/principal.js'
import { createTaintSession } from '../src/taint/session.js'
import { MAX_CONCURRENT_TRANSFERS } from '../src/transfer/limits.js'
import { realLocalFs } from '../src/transfer/local.js'
import { localRootBootIssue } from '../src/transfer/paths.js'
import { runTransfer } from '../src/transfer/run.js'

/**
 * **`examples/` 는 운영자가 그대로 베끼는 것이다** — `example-tunnel-config.test.ts` 와 같은 규율이다.
 *
 * 루트 하나가 넓어지면 그 아래 전부가 전송의 범위가 된다. 그래서 "이건 막힌다" 가 아니라 **루트 집합 전부**를 잠근다.
 */

const HERE = path.dirname(fileURLToPath(import.meta.url))
const EXAMPLE = path.resolve(HERE, '../../../examples/transfer.config.json')
const raw = (): Record<string, unknown> => JSON.parse(readFileSync(EXAMPLE, 'utf8')) as Record<string, unknown>

const made: string[] = []
afterAll(() => {
  for (const d of made) rmSync(d, { recursive: true, force: true })
})

describe('examples/transfer.config.json — 운영자가 베끼는 것', () => {
  it('설정 검증을 통과한다 — 호스트 하나, 자동 허용 0', () => {
    const cfg = parseConfig(raw(), 'posix')
    expect(cfg.hosts.map((h) => h.id)).toEqual(['app1'])
    expect(cfg.policy.autoAllow).toEqual([])
  })

  /** 예시는 POSIX 경로다. Windows 에서 무엇을 바꿔야 뜨는지를 가이드가 말하므로 그 둘뿐인지 잰다. */
  it('Windows 에서는 identityFile 과 localRoot 를 둘 다 드라이브 경로로 바꿔야 통과한다', () => {
    const base = raw() as { hosts: { auth: { identityFile: string } }[]; transfer: { localRoot: string } }
    const parsed = (key: string | undefined, root: string | undefined) => () => {
      const c = structuredClone(base)
      if (key !== undefined) for (const h of c.hosts) h.auth.identityFile = key
      if (root !== undefined) c.transfer.localRoot = root
      return parseConfig(c, 'win32')
    }
    const issuesOf = (f: () => unknown): string => {
      try {
        f()
        return ''
      } catch (e) {
        return JSON.stringify((e as SentinelError).detail)
      }
    }
    expect(issuesOf(parsed(undefined, 'C:/work/transfer'))).toContain('identityFile: 절대 경로여야 한다')
    expect(issuesOf(parsed('C:/keys/id_ed25519', undefined))).toContain('transfer.localRoot: ')
    expect(issuesOf(parsed('C:/keys/id_ed25519', 'C:/work/transfer'))).toBe('')
    expect(readFileSync(path.resolve(HERE, '../../../docs/operator-guide.md'), 'utf8')).toContain(
      'Windows 에서는 `identityFile` 과 `localRoot` 를 드라이브 경로로',
    )
  })

  /** 이 파일의 핵심이다. 루트를 하나라도 더하거나 넓히면 빨개진다. */
  it('transfer 절이 정확히 이것뿐이다', () => {
    expect(parseConfig(raw(), 'posix').transfer).toEqual({
      localRoot: '/srv/sentinel-transfer',
      remoteRoots: ['/srv/app/incoming', '/srv/app/releases'],
    })
  })

  it('localRoot 가 설정 디렉터리와 겹치지 않는다 — 베낀 사람의 서버가 뜬다', () => {
    const root = parseConfig(raw(), 'posix').transfer?.localRoot ?? ''
    expect(localRootBootIssue(root, '/home/operator/.sentinel-ssh', 'posix')).toBeUndefined()
    // 판정이 무는지 — 설정 디렉터리를 그 안에 두면 사유가 나온다.
    expect(localRootBootIssue(`${root}/x`, root, 'posix')).toBeDefined()
  })

  /** 끄는 방법은 절을 지우는 것 하나다. 툴은 남아 있으므로 부르면 거절돼야 한다. */
  it('transfer 절을 지우면 TRANSFER_DISABLED 다 — 묻지도 원격에 닿지도 않는다', async () => {
    const off = raw()
    delete off['transfer']
    const config = parseConfig(off, 'posix')
    const dir = mkdtempSync(path.join(tmpdir(), 'sentinel-example-'))
    made.push(dir)
    const touched: string[] = []
    const touch = (what: string) => (): Promise<never> => {
      touched.push(what)
      return Promise.reject(new Error(what))
    }
    const deps = {
      config,
      inventory: createFileInventory(config),
      taint: createTaintSession(),
      audit: createMemoryAuditSink(() => new Date(0)),
      approver: { request: touch('approve') },
      grants: undefined,
      transferAdapter: { upload: touch('upload'), download: touch('download') },
      slots: createSlots(MAX_CONCURRENT_TRANSFERS, '둘까지다'),
      local: realLocalFs,
      configPath: path.join(dir, 'config.json'),
      stateDir: path.join(dir, 'state'),
      warn: () => undefined,
    }
    const args = { host: 'app1', localPath: 'a.txt', remotePath: '/srv/app/incoming/a.txt' }
    for (const direction of ['upload', 'download'] as const) {
      const e: unknown = await runTransfer(deps, localPrincipal('local'), direction, args, new AbortController().signal).catch((x: unknown) => x)
      expect(e, direction).toBeInstanceOf(SentinelError)
      expect((e as SentinelError).code, direction).toBe('TRANSFER_DISABLED')
    }
    expect(touched).toEqual([])
  })
})
