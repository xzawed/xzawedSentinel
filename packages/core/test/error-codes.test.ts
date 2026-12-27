import { mkdtempSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createFileTrustStore, createMemoryTrustStore } from '../src/ssh/trust-store.js'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { SentinelError, type SentinelErrorCode } from '../src/errors.js'
import { posixQuote, quoteArgv } from '../src/wire/quote.js'
import { assemble } from '../src/wire/assemble.js'
import { parseConfig } from '../src/config/load.js'
import { createFileInventory } from '../src/inventory/file-inventory.js'
import { localPrincipal } from '../src/principal.js'
import { createPolicyEngine } from '../src/policy/engine.js'
import { vet, vetRecordOf } from '../src/policy/vet.js'
import { openChannel, type ClientLike } from '../src/ssh/exec.js'
import { createFileAuditSink, createMemoryAuditSink } from '../src/audit/chain.js'
import { makeEnvelope } from '../src/output/envelope.js'
import { createTaintSession } from '../src/taint/session.js'
import { runPipeline, type PipelineDeps } from '../src/pipeline.js'
import { createSlots } from '../src/in-flight.js'
import { resolveAllowedResource } from '../src/tunnel/resolve.js'
import type { HostVerifier } from '../src/ssh/host-verifier.js'
import {
  planDownloadTarget,
  readUploadSource,
  resolveLocalRoot,
  writeDownloadTarget,
} from '../src/transfer/local.js'
import { createSsh2TransferAdapter, type SftpClientLike } from '../src/ssh/sftp.js'
import { runTransfer } from '../src/transfer/run.js'
import { issueTicket } from '../src/transfer/ticket.js'
import { createFakeLocalFs, type FakeLocalFs } from './helpers/fake-local-fs.js'

/**
 * **상황 → 오류 코드 매핑을 고정한다.**
 *
 * 3축 전수 검증의 meta-critic 이 실측했다: 테스트의 `toThrow` 48개가 **전부**
 * `toThrow(SentinelError)` 이고 오류 *코드*를 확인하는 단언이 0개다. 그래서
 * `SentinelError('UNQUOTABLE_ARG', 'argv 가 비어 있다')` 를 `'INVALID_ENV_KEY'` 로
 * 바꾸는 mutant 가 288개를 전부 통과했다.
 *
 * 코드는 장식이 아니다 — 스펙 §8 오류 표가 **코드별로** `securityEvent` 기록 여부와
 * 감사 등급을 가른다. 코드가 뒤바뀌면 감사가 다른 등급으로 남고, B단계의 승인 라우팅도
 * 갈린다. 그런데 게이트가 안 운다.
 *
 * 여기서는 개별 테스트를 48개 고치는 대신 **매핑 자체를 표로 고정**한다. 새 거부 경로가
 * 생기면 이 표에 한 줄을 더하는 것이 계약이다.
 */

/**
 * 동기 throw 와 **비동기 거부**를 함께 본다.
 *
 * Task 8 이 오면서 `ABORTED` · `HOST_KEY_MISMATCH` · `SSH_CONNECT_FAILED` 는 전부
 * **Promise 거부**로만 나온다 — 연결 경로가 본질적으로 비동기이기 때문이다. 동기만 보는
 * 초판 헬퍼로는 그 셋을 표에 올릴 수 없었고, 그러면 "전수" 라는 이 게이트의 주장이
 * 조용히 좁아진다. 표가 못 담는 코드가 생기는 것이 이 게이트의 실패 모드다.
 */
const throwsWith = async (fn: () => unknown): Promise<SentinelErrorCode> => {
  try {
    await fn()
  } catch (e) {
    if (!(e instanceof SentinelError)) {
      throw new Error(`SentinelError 가 아니다: ${String(e)}`)
    }
    return e.code
  }
  throw new Error('거부되지 않았다')
}

const minimal = {
  tenantId: 'local',
  hosts: [{ id: 'web1', hostname: 'h', user: 'u', auth: { kind: 'agent' } }],
  policy: { autoAllow: [] },
}

// ── Task 8 연결 경로 픽스처 ──
// ssh2 가 소켓을 조용히 닫는 상황(= `'error'` 없이 `'close'` 만)을 흉내낸다.
const silentClient = (fire: 'close' | 'none'): ClientLike => {
  const listeners = new Map<string, (...a: never[]) => void>()
  const self: ClientLike = {
    on(event, listener) {
      listeners.set(event, listener)
      return self
    },
    connect() {
      if (fire === 'close') queueMicrotask(() => listeners.get('close')?.())
      return self
    },
    exec() {
      /* 여기 도달하지 않는다 */
    },
    destroy() {
      /* 페이크 */
    },
    end() {
      /* 페이크 */
    },
  }
  return self
}
const connectCfg = () => ({ host: 'h', port: 22, username: 'u', hostVerifier: () => true })

// ── Task 11 파이프라인 픽스처 ──
const pipeCfg = parseConfig({
  tenantId: 'local',
  hosts: [{ id: 'web1', hostname: 'h', user: 'u', auth: { kind: 'agent' } }],
  policy: { autoAllow: [{ argv0: 'df', args: [{ arg: '-h' }] }] },
})
const pipeDeps = (over: Partial<PipelineDeps> = {}): PipelineDeps => ({
  inventory: createFileInventory(pipeCfg),
  policy: createPolicyEngine(pipeCfg),
  adapter: { exec: () => Promise.reject(new SentinelError('INTERNAL', '여기 도달하지 않는다')) },
  audit: createMemoryAuditSink(() => new Date(0)),
  taint: createTaintSession(),
  slots: createSlots(1, 'x'),
  ...over,
  // **필수 주입 (B-140)** — `...over` 뒤에 둬 `Partial` 이 undefined 로 덮는 것을 막는다.
  warn: over.warn ?? (() => undefined),
})
const noOutcome: HostVerifier = { verify: () => false, outcome: () => undefined }

// ── Vetted 픽스처 ──
// 인벤토리에 호스트가 둘 이상 있어야 "다른 호스트로 실행" 을 만들 수 있고,
// 세 번째 호스트를 더하면 **정체성은 같은데 inventoryEpoch 만 다른** 상태가 된다.
const TWO_HOSTS = [
  { id: 'web1', hostname: 'h', user: 'u', auth: { kind: 'agent' } },
  { id: 'db1', hostname: 'h2', user: 'u', auth: { kind: 'agent' } },
]
const THIRD_HOST = { id: 'cache1', hostname: 'h3', user: 'u', auth: { kind: 'agent' } }

const vetHost = (id = 'web1', extra?: unknown) =>
  createFileInventory(
    parseConfig({
      ...minimal,
      hosts: extra === undefined ? TWO_HOSTS : [...TWO_HOSTS, extra],
    }),
  ).resolve(localPrincipal('local'), id)

// ── 1-C Task 3 로컬 전송 픽스처 ── 메모리 위의 fs 다(디스크에 닿지 않는다 · `helpers/fake-local-fs.ts`).
// 설정 디렉터리가 루트 안에 있다 — 정상 구성이고(설계 §4-3) 천장이 그때를 위해 있다.
const localWorld = (): FakeLocalFs => {
  const fs = createFakeLocalFs('posix')
  fs.file('/w/root/a.txt', 'hello')
  fs.file('/w/root/cfg/config.json', '{}')
  fs.file('/w/outside/a.txt', 'outside')
  fs.symlink('/w/root/out', '/w/outside')
  fs.hardlink('/w/outside/a.txt', '/w/root/h.txt')
  fs.file('/w/root/big.bin', 'x', { size: 67_108_865n })
  fs.mkdir('/w/root/sub')
  return fs
}
const LOCAL_CEILING = { configDir: '/w/root/cfg', identityFiles: [], stateDirs: [], stateFiles: [], audit: undefined }

// ── 1-C Task 5 원격 전송 픽스처 ── 진짜 서버에 붙는 시험은 `sftp-adapter.test.ts` 다.
/** `answers` 면 바로 준비되고 확장 없는 SFTP 를 연다. 아니면 아무 말도 하지 않는다. */
const uploadTo = (answers: boolean): Promise<unknown> => {
  const listeners = new Map<string, () => void>()
  const client = {
    on: (event: string, listener: () => void) => void listeners.set(event, listener),
    connect: () => void (answers && queueMicrotask(() => listeners.get('ready')?.())),
    sftp: (cb: (err: undefined, sftp: object) => void) => void cb(undefined, { on: () => undefined }),
    destroy: () => undefined,
    end: () => undefined,
  } as unknown as SftpClientLike
  const ticket = issueTicket({
    transferId: '0'.repeat(32), beginSeq: 1, hostId: 'web1', direction: 'upload',
    remotePath: '/srv/app/a', remoteRoot: '/srv/app', data: Buffer.from('x'), sha256: '0'.repeat(64),
  })
  return createSsh2TransferAdapter({ store: createMemoryTrustStore(), tenantId: 'local', makeClient: () => client }).upload(
    vetHost(), ticket, new AbortController().signal, { timeoutMs: 10 },
  )
}

const freshOp = () => assemble({ kind: 'exec', argv: ['df', '-h'] }, 'posix-sh')
const vetInput = () => ({
  principal: localPrincipal('local'),
  decision: 'allow' as const,
  policyEpoch: 'pe',
})

describe('상황 → 오류 코드 (스펙 §8)', () => {
  // 원격 전송의 픽스처가 에이전트 인증이다 — 소켓 이름이 없으면 연결 전에 거부된다.
  beforeAll(() => vi.stubEnv('SSH_AUTH_SOCK', 'agent.sock'))
  afterAll(() => vi.unstubAllEnvs())
  const CASES: ReadonlyArray<readonly [string, SentinelErrorCode, () => unknown]> = [
    // 인용기 — 와이어 정의역
    ['인자에 NUL', 'UNQUOTABLE_ARG', () => posixQuote('a\0b')],
    ['인자에 고립 서로게이트', 'UNQUOTABLE_ARG', () => posixQuote('\uD800')],
    ['argv 원소에 NUL', 'UNQUOTABLE_ARG', () => quoteArgv(['ls', 'a\0b'])],

    // assemble — 조립 정의역
    ['빈 argv', 'UNQUOTABLE_ARG', () => assemble({ kind: 'exec', argv: [] }, 'posix-sh')],
    [
      '빈 cwd',
      'UNQUOTABLE_ARG',
      () => assemble({ kind: 'exec', argv: ['ls'], cwd: '' }, 'posix-sh'),
    ],
    [
      '스크립트에 NUL',
      'UNQUOTABLE_ARG',
      () => assemble({ kind: 'shell', script: 'a\0b' }, 'posix-sh'),
    ],
    [
      '빈 env 객체',
      'INVALID_ENV_KEY',
      () => assemble({ kind: 'exec', argv: ['ls'], env: {} }, 'posix-sh'),
    ],
    [
      '잘못된 env 키',
      'INVALID_ENV_KEY',
      () => assemble({ kind: 'exec', argv: ['ls'], env: { '1A': 'v' } }, 'posix-sh'),
    ],
    [
      '미지원 셸 계열',
      'SHELL_FAMILY_UNSUPPORTED',
      () => assemble({ kind: 'exec', argv: ['ls'] }, 'powershell' as never),
    ],

    // 설정 — 부팅 게이트
    ['알 수 없는 최상위 키', 'CONFIG_INVALID', () => parseConfig({ ...minimal, x: 1 })],
    ['호스트 0개', 'CONFIG_INVALID', () => parseConfig({ ...minimal, hosts: [] })],
    ['경로 탈출 tenantId', 'CONFIG_INVALID', () => parseConfig({ ...minimal, tenantId: '../x' })],
    [
      '비밀번호 인증',
      'CONFIG_INVALID',
      () =>
        parseConfig({
          ...minimal,
          hosts: [{ ...minimal.hosts[0], auth: { kind: 'password', password: 'x' } }],
        }),
    ],

    // 신뢰 저장소 — Task 7
    [
      '형상이 맞지 않는 신뢰 저장소',
      'TRUST_STORE_UNREADABLE',
      () => {
        const d = mkdtempSync(path.join(tmpdir(), 'sentinel-ec-'))
        writeFileSync(path.join(d, 'local.json'), '{}')
        createFileTrustStore(d).list('local')
      },
    ],
    [
      '상태 파일명 규칙 밖 tenantId',
      'CONFIG_INVALID',
      () => createMemoryTrustStore().list('../evil'),
    ],
    /**
     * **B-130 · 라운드79 — 저장소를 못 읽는 것은 미등록이 아니다.**
     * 셋이 한 코드를 공유하던 것을 갈랐다. 자동화와 모델은 **코드를 본다.**
     */
    [
      '읽을 수 없는 신뢰 저장소 (JSON 문법 오류)',
      'TRUST_STORE_UNREADABLE',
      () => {
        const d = mkdtempSync(path.join(tmpdir(), 'sentinel-ec-'))
        writeFileSync(path.join(d, 'local.json'), '{ 깨진')
        createFileTrustStore(d).list('local')
      },
    ],
    [
      '호스트가 해석할 수 없는 키를 제시한다',
      'HOST_KEY_MALFORMED',
      () =>
        openChannel(
          silentClient('close'),
          connectCfg(),
          { verify: () => false, outcome: () => ({ kind: 'malformed' }) },
          "'x'",
          { signal: new AbortController().signal, timeoutMs: 10 },
        ),
    ],

    // SSH 연결 — Task 8. 판정은 verifier 안에서 끝나고 여기서 코드로 옮겨진다.
    [
      '호스트 키 미등록',
      'HOST_KEY_UNKNOWN',
      () =>
        openChannel(
          silentClient('close'),
          connectCfg(),
          { verify: () => false, outcome: () => ({ kind: 'unknown', keyType: 'ssh-ed25519', fingerprint: 'SHA256:x' }) },
          "'x'",
          { signal: new AbortController().signal, timeoutMs: 10 },
        ),
    ],
    [
      '호스트 키 불일치',
      'HOST_KEY_MISMATCH',
      () =>
        openChannel(
          silentClient('close'),
          connectCfg(),
          {
            verify: () => false,
            outcome: () => ({ kind: 'mismatch', keyType: 'ssh-rsa', fingerprint: 'SHA256:n', knownFingerprint: 'SHA256:o' }),
          },
          "'x'",
          { signal: new AbortController().signal, timeoutMs: 10 },
        ),
    ],
    [
      '연결이 준비 전에 닫힘',
      'SSH_CONNECT_FAILED',
      () =>
        openChannel(silentClient('close'), connectCfg(), noOutcome, "'x'", {
          signal: new AbortController().signal,
          timeoutMs: 10,
        }),
    ],
    [
      '연결 중 취소',
      'ABORTED',
      () => {
        const ac = new AbortController()
        ac.abort()
        return openChannel(silentClient('none'), connectCfg(), noOutcome, "'x'", {
          signal: ac.signal,
          timeoutMs: 10,
        })
      },
    ],

    // 감사 체인 — Task 9. 불변조건 1의 자리라 **전부** AUDIT_WRITE_FAILED 다.
    [
      '이벤트 테넌트가 기록 대상 체인과 다름',
      'AUDIT_WRITE_FAILED',
      () =>
        createMemoryAuditSink(() => new Date(0)).append('other', {
          type: 'security',
          principalId: 'p',
          tenantId: 'local',
          code: 'X',
        }),
    ],
    [
      '감사 체인의 tenantId 가 규칙 밖',
      'AUDIT_WRITE_FAILED',
      () =>
        createMemoryAuditSink(() => new Date(0)).append('../evil', {
          type: 'security',
          principalId: 'p',
          tenantId: '../evil',
          code: 'X',
        }),
    ],
    [
      '손상된 감사 파일',
      'AUDIT_WRITE_FAILED',
      () => {
        const d = mkdtempSync(path.join(tmpdir(), 'sentinel-ac-'))
        writeFileSync(path.join(d, 'local.jsonl'), 'garbage\n')
        createFileAuditSink(d, () => new Date(0)).read('local')
      },
    ],

    // 봉투 — Task 10. 우리 쪽 불변식이 깨진 자리라 INTERNAL 이다.
    [
      '봉투 nonce 고갈',
      'INTERNAL',
      () =>
        makeEnvelope({
          hostId: 'h',
          wireHash: 'w',
          taintId: 't',
          truncated: false,
          bytesRaw: 1,
          bytesReturned: 1,
          body: 'aabbccddeeff',
          nonceSource: () => 'aabbccddeeff',
        }),
    ],

    // 파이프라인 — B-24. 요청 timeoutMs 의 정의역은 설정의 defaultTimeoutMs 와 같다.
    [
      '요청 timeoutMs 가 32비트를 넘는다 (setTimeout 이 1ms 로 접는 값)',
      'TIMEOUT_OUT_OF_RANGE',
      () =>
        runPipeline(
          pipeDeps(),
          localPrincipal('local'),
          'web1',
          { kind: 'exec', argv: ['df', '-h'], timeoutMs: 2_147_483_648 },
          new AbortController().signal,
        ),
    ],
    [
      '동시에 다루는 명령이 상한에 닿았다',
      'TOO_MANY_IN_FLIGHT',
      () => {
        const d = pipeDeps()
        d.slots.take()
        return runPipeline(d, localPrincipal('local'), 'web1', { kind: 'exec', argv: ['df', '-h'] }, new AbortController().signal)
      },
    ],
    /**
     * 터널 — B-113. **미등재는 거부이지 에스컬레이션이 아니다**(불변조건 4 둘째 문장).
     * `APPROVAL_UNAVAILABLE` 과 **구별**해야 운영자가 무엇을 고칠지 안다 —
     * 전자는 설정, 후자는 사람이다.
     */
    [
      '터널 자원이 allowOpen 에 등재되지 않았다',
      'TUNNEL_NOT_ALLOWED',
      () => {
        const cfg = parseConfig({
          tenantId: 'local',
          hosts: [{ id: 'db1', hostname: '10.0.0.12', user: 'deploy', auth: { kind: 'agent' } }],
          policy: { autoAllow: [] },
          tunnels: { allowOpen: [{ hostId: 'db1', remoteHost: '127.0.0.1', remotePort: 5432 }] },
        })
        // 포트는 맞는데 호스트가 다르다 — 라운드52가 재현한 피벗 그 자체다.
        return resolveAllowedResource(cfg, 'db1', { remoteHost: '10.0.0.5', remotePort: 5432 })
      },
    ],
    // 파이프라인 — Task 11. 정책·승인의 세 결말.
    [
      '정책이 거부 판정을 냈다',
      'POLICY_DENIED',
      () => {
        // ⚠ A단계 실제 배선에서는 **도달하지 않는다** — `inventory.resolve` 가 다른
        // 테넌트를 먼저 `HOST_NOT_FOUND` 로 막기 때문이다(engine.ts 의 B-5 주석).
        // 그래도 표에 넣는 이유는 **그 코드를 던지는 자리가 src 에 있기 때문**이다.
        const d = pipeDeps()
        return runPipeline(
          {
            ...d,
            policy: { epoch: d.policy.epoch, evaluate: () => ({ kind: 'denied', reason: '테넌트' }) },
          },
          localPrincipal('local'),
          'web1',
          { kind: 'exec', argv: ['df', '-h'] },
          new AbortController().signal,
        )
      },
    ],
    [
      '승인이 필요한데 승인자가 없다 (A단계 절단)',
      'APPROVAL_UNAVAILABLE',
      () =>
        runPipeline(pipeDeps(), localPrincipal('local'), 'web1', { kind: 'exec', argv: ['rm', '-rf', '/'] }, new AbortController().signal),
    ],
    [
      '승인자가 거부',
      'APPROVAL_DENIED',
      () =>
        runPipeline(
          pipeDeps({ approver: { request: () => Promise.resolve({ kind: 'decline' } as const) } }),
          localPrincipal('local'),
          'web1',
          { kind: 'exec', argv: ['rm', '-rf', '/'] },
          new AbortController().signal,
        ),
    ],

    /**
     * 전송 로컬 — 1-C Task 3. 천장은 승인과 무관하다(설계 §4-4) · 한 번 읽은 버퍼(§3-2) · 새 파일만(§3-4).
     * 다섯은 원격에 닿기 전(승인 전)의 거부이고 `TRANSFER_FAILED` 하나만 로컬 파일을 만든 뒤다.
     */
    [
      '로컬 경로가 조각 규칙을 어긴다',
      'PATH_INVALID',
      () => readUploadSource(localWorld(), '/w/root', '../a.txt', LOCAL_CEILING),
    ],
    [
      '다운로드할 로컬 디렉터리가 없다 (만들지 않는다)',
      'PATH_INVALID',
      () => planDownloadTarget(localWorld(), '/w/root', 'nope/new', LOCAL_CEILING),
    ],
    [
      '로컬 링크가 루트 밖을 가리킨다',
      'PATH_OUTSIDE_ROOT',
      () => readUploadSource(localWorld(), '/w/root', 'out/a.txt', LOCAL_CEILING),
    ],
    [
      '업로드 원본이 설정 디렉터리 안 (천장)',
      'PATH_PROTECTED',
      () => readUploadSource(localWorld(), '/w/root', 'cfg/config.json', LOCAL_CEILING),
    ],
    [
      '업로드 원본이 하드 링크 (nlink 2)',
      'TRANSFER_SOURCE_INVALID',
      () => readUploadSource(localWorld(), '/w/root', 'h.txt', LOCAL_CEILING),
    ],
    [
      '업로드 원본이 전송 상한을 넘는다',
      'TRANSFER_TOO_LARGE',
      () => readUploadSource(localWorld(), '/w/root', 'big.bin', LOCAL_CEILING),
    ],
    [
      '다운로드할 로컬 이름이 이미 있다',
      'TRANSFER_TARGET_EXISTS',
      () => planDownloadTarget(localWorld(), '/w/root', 'a.txt', LOCAL_CEILING),
    ],
    [
      '다운로드 파일을 만든 뒤 쓰기가 실패했다',
      'TRANSFER_FAILED',
      () => {
        const fs = localWorld()
        fs.hooks.fail = { write: 'EIO' }
        writeDownloadTarget(fs, '/w/root/sub/new', Buffer.from('x'), LOCAL_CEILING)
      },
    ],
    [
      'localRoot 가 전송 시점에 링크를 거친다',
      'CONFIG_INVALID',
      () => resolveLocalRoot(localWorld(), '/w/root/out'),
    ],

    [
      '설정에 transfer 절이 없다',
      'TRANSFER_DISABLED',
      () =>
        runTransfer(
          {
            ...pipeDeps(), config: pipeCfg, grants: undefined, local: localWorld(), configPath: '/w/root/cfg/config.json', stateDir: '/w/root/cfg/state',
            approver: { request: () => Promise.resolve({ kind: 'accept' }) },
            transferAdapter: createSsh2TransferAdapter({ store: createMemoryTrustStore(), tenantId: 'local' }),
          },
          localPrincipal('local'),
          'upload',
          { host: 'web1', localPath: 'a.txt', remotePath: '/srv/app/a' },
          new AbortController().signal,
        ),
    ],

    // 전송 원격 — 1-C Task 5.
    ['서버가 posix-rename 을 광고하지 않는다', 'SFTP_UNSUPPORTED', () => uploadTo(true)],
    ['전송이 시한 안에 끝나지 않는다', 'TIMEOUT', () => uploadTo(false)],

    // 인벤토리 — 해석
    [
      '미등록 호스트',
      'HOST_NOT_FOUND',
      () => createFileInventory(parseConfig(minimal)).resolve(localPrincipal('local'), 'nope'),
    ],
    [
      '다른 테넌트',
      'HOST_NOT_FOUND',
      () =>
        createFileInventory(parseConfig(minimal)).resolve(
          { tenantId: 'other', id: 'x', source: 'stdio-local' },
          'web1',
        ),
    ],

    // Vetted 이중 경계 — 아래 다섯은 전수 유도 게이트가 **빠져 있음을 잡아서** 추가됐다.
    // 그때까지 vet.ts 의 코드를 다른 코드로 바꾸는 mutant 가 사멸하지 않았다.
    ['검증되지 않은 Operation 실행', 'NOT_VETTED', () => vetRecordOf(freshOp(), vetHost())],
    [
      '동결되지 않은 Operation 을 vet',
      'NOT_VETTED',
      () => vet({ ...freshOp(), wire: { ...freshOp().wire } }, vetHost(), vetInput()),
    ],
    [
      '같은 Operation 재-vet',
      'NOT_VETTED',
      () => {
        const o = freshOp()
        vet(o, vetHost(), vetInput())
        return vet(o, vetHost(), vetInput())
      },
    ],
    [
      '검증 기록과 다른 호스트로 실행',
      'NOT_VETTED',
      () => {
        const o = freshOp()
        vet(o, vetHost('web1'), vetInput())
        return vetRecordOf(o, vetHost('db1'))
      },
    ],
    [
      '검증 이후 인벤토리가 바뀜',
      'EPOCH_MISMATCH',
      () => {
        const o = freshOp()
        vet(o, vetHost('web1', THIRD_HOST), vetInput())
        return vetRecordOf(o, vetHost('web1'))
      },
    ],
  ]

  it.each(CASES.map(([label, code, fn]) => [label, code, fn] as const))(
    '%s → %s',
    async (_label, code, fn) => {
      expect(await throwsWith(fn)).toBe(code)
    },
  )

  it('탐지기가 실제로 문다 — 코드가 다르면 실패한다 (자기 검사)', async () => {
    expect(await throwsWith(() => posixQuote('a\0b'))).toBe('UNQUOTABLE_ARG')
    // 거부하지 않는 것을 통과시키면 표 전체가 공허해진다.
    await expect(throwsWith(() => undefined)).rejects.toThrow('거부되지 않았다')
  })

  it('거부되지 않으면 실패한다 (자기 검사)', async () => {
    // `throwsWith` 가 async 가 됐으므로 동기 `toThrow` 로는 아무것도 잡지 못한다 —
    // 그대로 뒀다면 이 자기 검사가 **공허하게 초록**이 되는 자리였다.
    await expect(throwsWith(() => posixQuote('ok'))).rejects.toThrow('거부되지 않았다')
  })

  /**
   * **관할을 손으로 정하지 않는다 (2026-08-13).**
   *
   * 이 표는 "새 거부 경로가 생기면 한 줄을 더하는 것이 계약" 이라고 위에 적어 두고,
   * **그 계약을 사람이 지키는지 아무도 검사하지 않았다.** 결과(실측): Task 5·6이 만든
   * `NOT_VETTED`(`vet.ts` 5자리)와 `EPOCH_MISMATCH`(`vet.ts:155`)가 표에 없었고,
   * 그 코드를 다른 코드로 바꾸는 mutant 가 사멸하지 않았다. 스펙 §8은 **코드별로**
   * `securityEvent` 기록 여부와 감사 등급을 가르므로 이것은 제품 결함이다.
   *
   * `repo-hygiene.test.ts` 는 같은 기간 부식하지 않았다. 차이는 **기계냐 사람이냐가
   * 아니라 열거가 전수냐 손목록이냐**다 — 그쪽은 `walk(REPO_ROOT)` 로 전수 열거하고
   * 공허성 자기검사를 갖는다. 여기도 같게 만든다.
   *
   * 이 검사는 `src` 를 스캔해 **실제로 던져지는 코드 집합을 유도**한다. 새 거부 경로가
   * 생기면 이 테스트가 즉시 빨간불이 되고, 표에 한 줄을 더해야 초록이 된다.
   * 유니온 18개 중 11개가 아직 미구현이므로 **앞으로가 더 중요하다.**
   */
  const SRC_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../src')

  const walkSrc = (dir: string, out: string[] = []): string[] => {
    for (const name of readdirSync(dir)) {
      const full = path.join(dir, name)
      if (statSync(full).isDirectory()) walkSrc(full, out)
      else if (full.endsWith('.ts')) out.push(full)
    }
    return out
  }

  /** `src` 에서 실제로 던져지는 코드. 손목록이 아니라 유도다. */
  const thrownInSrc = (): ReadonlySet<string> => {
    const found = new Set<string>()
    for (const f of walkSrc(SRC_DIR)) {
      for (const m of readFileSync(f, 'utf8').matchAll(/new SentinelError\(\s*'([A-Z_]+)'/g)) {
        const code = m[1]
        if (code !== undefined) found.add(code)
      }
    }
    return found
  }

  it('열거가 공허하지 않다 — 유도가 조용히 0건이 되는 것을 막는다', () => {
    // 파싱 게이트의 기본 실패 모드는 "뚫림" 이 아니라 **조용한 초록** 이다.
    expect(walkSrc(SRC_DIR).length).toBeGreaterThan(8)
    expect(thrownInSrc().size).toBeGreaterThan(3)
    expect(CASES.length).toBeGreaterThan(10)
  })

  it('유도기가 실제로 문다 — 알려진 코드를 찾는다 (자기 검사)', () => {
    expect(thrownInSrc().has('UNQUOTABLE_ARG')).toBe(true)
  })

  it('표가 src 에서 던져지는 모든 코드를 덮는다', () => {
    const covered = new Set(CASES.map(([, code]) => code as string))
    const uncovered = [...thrownInSrc()].filter((c) => !covered.has(c)).sort()
    expect(uncovered).toEqual([])
  })
})
