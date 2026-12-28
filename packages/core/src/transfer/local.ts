import { createHash } from 'node:crypto'
import nodeFs, { type BigIntStats } from 'node:fs'
import path from 'node:path'
import { auditDirOf, auditFilesOf, auditSegmentsIn } from '../audit/files.js'
import { HOST_PLATFORM, type PathPlatform, type SentinelConfig } from '../config/schema.js'
import { SentinelError } from '../errors.js'
import { hasDotDotSegment } from '../policy/rules.js'
import { trustFileOf } from '../ssh/trust-store.js'
import { CEILING_MAX_ENTRIES, MAX_TRANSFER_BYTES } from './limits.js'
import { isSameOrUnder, localPathIssue } from './paths.js'

/**
 * **전송의 로컬 쪽 — 천장 · 열린 파일의 정체 · 한 번 읽기 · 새 파일만** (설계 §3-2 · §3-4 · §4-3 · §4-4 · [B-155] · [B-156]).
 *
 * **천장** = 설정 디렉터리 **트리 전체**(상태 · 감사 · 신뢰 저장소 포함 — 링크로 옮겼으면 그 진짜 자리까지) + 설정된 **모든 `identityFile`**. 승인과 무관하다 —
 * 여기서 나는 `PATH_PROTECTED` 는 승인 화면을 띄우지 않는다. 전송마다 새로 계산한다. 두 규칙으로 본다(설계 §4-4):
 *
 *     경로          풀린(realpath) 경로가 설정 디렉터리와 같거나 그 아래 · 어느 identityFile 자리와 같음   미리 깔린 링크
 *                   (키 자리는 모든 플랫폼에서 대소문자를 접는다 — macOS 기본 볼륨은 대소문자를 가리지 않는다)
 *     정체(업로드)  연 fd 의 bigint (dev, ino) 가 천장 트리의 항목 · 있는 identityFile 중 하나         하드 링크 · 판정 뒤 경주
 *     정체(다운로드) 만든 fd 의 bigint (dev, ino) 가 없는 identityFile 자리 · 천장 트리 어디엔가 보임     판정 뒤 경주
 *
 * 경로는 판정한 순간의 이름이고 fd 는 실제로 연 파일이다 — 어떤 링크 놀음이든 fd 가 가리키는 inode 는 속일 수 없다.
 * 두 규칙 어느 쪽으로도 판정할 수 없는 자리가 하나 있다 — **매달린 키 링크**(설정한 identityFile 이 대상 없는 링크)의 대상
 * 자리다. 그래서 다운로드를 거부한다(계획 · 쓰기 둘 다 · `isDanglingKeyLink`). 업로드는 아무것도 만들지 않으므로 그대로다.
 *
 * **판정 순서가 계약이다** — 아래 함수들이 이 순서를 지킨다:
 *
 *     업로드    localPathIssue → realpath(root/rel) → 루트 포함(exact · 루트 자체는 아님) → 천장 경로(fold)
 *               → walkCeiling(상한) + identityFile 정체 → lstat: 특수 파일(FIFO 등)이면 열지 않고 거부
 *               → open(r, POSIX 는 O_NONBLOCK) → fstat: 일반 파일 · nlink 1 · 정체 밖 · size ≤ 상한
 *               → 같은 fd 로 EOF 까지(상한 + 1 에서 멈춤) → 제 크기의 버퍼 → sha256 → close
 *     다운로드  계획: localPathIssue → realpath(부모) · 디렉터리 → 루트 포함 → 매달린 키 링크 없음 → 천장 경로(fold)
 *                     → walkCeiling(상한) → lstat(대상) 이 있으면 TRANSFER_TARGET_EXISTS
 *               쓰기: 천장을 푼다(만들기 전 — 없는 키 자리도 그때의 것) → 매달린 키 링크 없음 → open(wx) → fstat
 *                     → 없는 키 자리 lstat: 만든 정체면 PATH_PROTECTED(쓰지도 지우지도 않는다)
 *                     → 정체 스캔: 트리에서 보이면 찾은 이름이 하나 · 정체 · 종류 · 빈 것을 확인한 뒤에만 unlink · rmdir,
 *                       아니면 아무것도 지우지 않는다 — 어느 쪽이든 PATH_PROTECTED
 *                     → 일반 파일인가 → write 전부 → close
 *
 * ⚠ **로컬 파일시스템 호출은 전부 주입된 `LocalFs` 를 지난다** — 이 모듈은 경로로 통째로 읽고 쓰는 편의 함수를 쓰지
 * 않는다(설계 §11 이 `transfer/` 에 그것을 0 으로 요구한다). 업로드의 바이트는 판정한 그 fd 에서 한 번 읽은 버퍼뿐이고,
 * 경로로 다시 읽는 길은 처음부터 없다.
 *
 * ⚠ **오류 문장에 경로를 싣지 않는다** — 풀린 로컬 경로는 링크가 어디를 가리키는지 드러낸다. 오류에서 경로는
 * `detail.localLeft` 로만 나가고 감사가 받는다.
 *
 * ⚠ **막지 못하는 것** — 천장 **밖**의 일반 범위 경주(경로 판정과 open · wx 생성 사이에 루트 아래 디렉터리 조각을 링크로
 * 바꾸기: 업로드는 루트 밖 파일을 읽고 다운로드는 루트 밖에 새 파일을 만든다). Node 에 이식 가능한 `openat` ·
 * `O_NOFOLLOW` · fd → 경로가 없다. 소유자 결정(2026-10-29)으로 **선언했다** — GOVERNANCE §2-2 · 설계 §4-5.
 */

/** `fs.*Sync(…, { bigint: true })` 가 준 것 중 판정이 쓰는 것만. `dev` · `ino` · `nlink` · `size` 는 **bigint** 다. */
export type LocalStat = {
  readonly isFile: boolean
  readonly isDirectory: boolean
  readonly isSymbolicLink: boolean
  readonly nlink: bigint
  readonly size: bigint
  readonly dev: bigint
  readonly ino: bigint
}

/**
 * 로컬 파일시스템 — **주입**이다. 시험이 경로 판정과 `open` 사이를 벌려 경주를 만들 수 있게 한다
 * (`test/helpers/fake-local-fs.ts`). 제품은 `realLocalFs` 를 넘긴다.
 */
export type LocalFs = {
  readonly platform: PathPlatform
  /** `fs.realpathSync.native` — JS 구현은 8.3 짧은 이름을 펼치지 않는다(라운드95 B152-1). */
  realpath(p: string): string
  /** `fs.lstatSync(p, { bigint: true })` — 마지막 조각을 따르지 않는다. */
  lstat(p: string): LocalStat
  readdir(p: string): readonly string[]
  /** 디렉터리를 **열어서** 본 정체. `lstat` 과 같아야 정체 판정이 선다(`assertIdentityHolds`). */
  statOpenDir(p: string): LocalStat
  /** `'r'` 은 POSIX 에서 O_NONBLOCK 으로 연다(`openFlagsFor`) — FIFO 가 열기를 막지 못한다. `'wx'` 는 `0600` 으로 만든다. */
  open(p: string, flags: 'r' | 'wx'): number
  /** `fs.fstatSync(fd, { bigint: true })`. */
  fstat(fd: number): LocalStat
  /** position `null` — 같은 fd 로 이어 읽는다. */
  read(fd: number, buf: Buffer, offset: number, length: number): number
  write(fd: number, buf: Buffer, offset: number, length: number): number
  ftruncate(fd: number, len: number): void
  close(fd: number): void
  /**
   * 천장 안에서 **읽어 찾고 이름으로 다시 확인한** 이름에만 쓴다(`writeDownloadTarget`). 모델이 고른 이름을 이것으로 지우지
   * 않는다(설계 §3-4).
   */
  unlink(p: string): void
  /** `unlink` 와 같은 자리 · 같은 규칙 — 만든 것이 디렉터리일 때만 쓴다(빈 디렉터리만 지워진다). */
  rmdir(p: string): void
}

/**
 * **`open` 의 실제 플래그 — POSIX 의 읽기 열기는 O_NONBLOCK 이다** (Task 3 검토 IMPORTANT 1 · 컨트롤러 판정).
 *
 * POSIX 에서 FIFO 를 막히는 `open(O_RDONLY)` 으로 열면 쓰는 쪽이 올 때까지 기다린다. 이 호출은 **동기**라 stdio MCP 서버
 * 전체가 멈추고 시간 상한 타이머도 돌지 못한다. `readUploadSource` 가 열기 전에 lstat 으로 특수 파일을 거부하지만, 그 lstat 과
 * `open` 사이에 일반 파일을 FIFO 로 바꾸는 경주(설계 §4-5 의 선언된 로컬 경주)가 남는다 — O_NONBLOCK 이면 바로 열리고 `fstat`
 * 의 isFile 이 거부한다. 일반 파일 읽기에는 영향이 없다(실측 · `transfer-local.test.ts` 의 실 fs 읽기 시험).
 *
 * win32 에는 O_NONBLOCK 이 없다(`fs.constants` 에 정의되지 않는다) — `'r'` 그대로다. `'wx'` 는 어디서나 그대로다(이름이 있으면
 * EEXIST 라 기다리지 않는다). 상수는 시험이 주입할 수 있게 인자로 받는다 — win32 호스트에서 posix 분기를 재려면 필요하다.
 */
export function openFlagsFor(
  flags: 'r' | 'wx',
  platform: PathPlatform,
  constants: { readonly O_RDONLY?: number; readonly O_NONBLOCK?: number } = nodeFs.constants,
): string | number {
  if (flags !== 'r' || platform === 'win32') return flags
  const { O_RDONLY, O_NONBLOCK } = constants
  if (O_RDONLY === undefined || O_NONBLOCK === undefined) return flags
  return O_RDONLY | O_NONBLOCK
}

const statOf = (s: BigIntStats): LocalStat => ({
  isFile: s.isFile(),
  isDirectory: s.isDirectory(),
  isSymbolicLink: s.isSymbolicLink(),
  nlink: s.nlink,
  size: s.size,
  dev: s.dev,
  ino: s.ino,
})

export const realLocalFs: LocalFs = Object.freeze({
  platform: HOST_PLATFORM,
  realpath: (p: string): string => nodeFs.realpathSync.native(p),
  lstat: (p: string): LocalStat => statOf(nodeFs.lstatSync(p, { bigint: true })),
  readdir: (p: string): readonly string[] => nodeFs.readdirSync(p),
  statOpenDir: (p: string): LocalStat => {
    const fd = nodeFs.openSync(p, 'r')
    try {
      return statOf(nodeFs.fstatSync(fd, { bigint: true }))
    } finally {
      nodeFs.closeSync(fd)
    }
  },
  open: (p: string, flags: 'r' | 'wx'): number => nodeFs.openSync(p, openFlagsFor(flags, HOST_PLATFORM), 0o600),
  fstat: (fd: number): LocalStat => statOf(nodeFs.fstatSync(fd, { bigint: true })),
  read: (fd: number, buf: Buffer, offset: number, length: number): number =>
    nodeFs.readSync(fd, buf, offset, length, null),
  write: (fd: number, buf: Buffer, offset: number, length: number): number =>
    nodeFs.writeSync(fd, buf, offset, length),
  ftruncate: (fd: number, len: number): void => {
    nodeFs.ftruncateSync(fd, len)
  },
  close: (fd: number): void => {
    nodeFs.closeSync(fd)
  },
  unlink: (p: string): void => {
    nodeFs.unlinkSync(p)
  },
  rmdir: (p: string): void => {
    nodeFs.rmdirSync(p)
  },
})

/** 천장. 경로는 쓴 그대로다 — 푸는 것은 전송마다 판정이 한다(링크가 바뀌면 다음 전송이 새로 본다). */
export type Ceiling = {
  readonly configDir: string
  readonly identityFiles: readonly string[]
  /** 상태 · 감사 디렉터리. 링크로 다른 곳에 놓였으면 그 진짜 자리의 트리도 지킨다([B-176]). */
  readonly stateDirs: readonly string[]
  /** 설정 · 신뢰 · 감사 파일. 파일 하나만 링크일 수 있다([B-199]) — `identityFile` 과 같은 규칙으로 지킨다. */
  readonly stateFiles: readonly string[]
  /** 회전한 감사 조각의 이름은 설정에서 나오지 않는다 — 판정할 때 이 디렉터리에서 읽어 `stateFiles` 처럼 지킨다. */
  readonly audit: { readonly dir: string; readonly tenantId: string } | undefined
}

/**
 * 설정에서 천장을 꺼낸다 — 설정 파일과 상태 디렉터리의 자리는 스키마가 모르는 값이라 부팅이 넘긴다. 그 아래의 이름은 쓰는
 * 쪽과 같은 함수에서 얻는다. `identityFile` 은 `auth.kind === 'key'` 인 호스트에만 있다.
 */
export function ceilingOf(config: SentinelConfig, at: { readonly configPath: string; readonly stateDir: string }): Ceiling {
  const identityFiles: string[] = []
  for (const host of config.hosts) {
    if (host.auth.kind === 'key') identityFiles.push(host.auth.identityFile)
  }
  const auditDir = auditDirOf(at.stateDir)
  return Object.freeze({
    configDir: path.dirname(at.configPath),
    identityFiles: Object.freeze(identityFiles),
    stateDirs: Object.freeze([at.stateDir, auditDir]),
    stateFiles: Object.freeze([
      at.configPath,
      trustFileOf(at.stateDir, config.tenantId),
      ...Object.values(auditFilesOf(auditDir, config.tenantId)),
    ]),
    audit: Object.freeze({ dir: auditDir, tenantId: config.tenantId }),
  })
}

/** 업로드 원본을 읽는 조각. 상한 + 1 에서 멈추려고 나눠 읽는다 — 자라는 파일을 끝까지 따라가지 않는다. */
const READ_CHUNK_BYTES = 65_536

const OUTSIDE_ROOT_MSG =
  '로컬 경로를 풀면 transfer.localRoot 아래가 아니다 — 링크(심볼릭 · 정션)가 루트 밖이나 루트 자체를 가리킨다. 루트 안의 실제 경로를 쓰라'
const CEILING_PATH_MSG =
  '로컬 경로가 천장(설정 디렉터리 전체 · 설정된 모든 identityFile)에 닿는다 — 승인으로도 열 수 없다. 천장 밖의 다른 파일이나 이름을 고르라'
const CEILING_IDENTITY_MSG =
  '연 파일이 천장(설정 디렉터리 트리 · identityFile)의 파일이다 — 경로로는 천장 밖이었지만 fd 가 가리키는 파일은 천장 안에 있다(판정 뒤 링크가 바뀌었거나 같은 파일의 다른 경로다). 승인으로도 열 수 없다'
const CEILING_TOO_WIDE_MSG = `설정 디렉터리 트리의 항목이 ${String(CEILING_MAX_ENTRIES)}개를 넘어 천장을 판정할 수 없다 — 설정 파일을 전용 디렉터리에 두라(운영자 조치). 넓은 디렉터리를 전송마다 걷지 않는다`
const CEILING_CREATED_MSG =
  '만든 것이 천장(설정 디렉터리 트리) 안에 있다 — 판정 뒤 디렉터리가 바뀌었거나 같은 디렉터리의 다른 경로다. 바이트를 쓰기 전에 찾은 이름이 만든 그것인지 확인하고 지웠다. 다른 이름을 고르라'
const CEILING_CREATED_LEFT_MSG =
  '만든 것이 천장(설정 디렉터리 트리) 안에 있다 — 판정 뒤 디렉터리가 바뀌었거나 같은 디렉터리의 다른 경로다. 바이트는 쓰지 않았다. 찾은 이름(localLeft)이 만든 것과 정체 · 종류가 같고 비어 있음을 확인했지만 지우지 못했다 — 운영자가 지워야 한다'
const CEILING_CREATED_UNJUDGED_MSG =
  '만든 것의 정체(dev · ino)가 천장(설정 디렉터리 트리)에서 보였지만 그 항목이 만든 것인지 확인할 수 없어 천장을 판정할 수 없다 — 이 파일시스템은 정체가 유일하지 않을 수 있다. 아무것도 지우지 않았고 바이트는 쓰지 않았다. localLeft 는 만든 대상 이름이다(판정 뒤 경로가 바뀌었으면 실제로 만든 자리는 다를 수 있다) — 운영자가 확인해야 한다'
const CEILING_CREATED_AT_KEY_MSG =
  '만든 것이 없는 identityFile(또는 상태 파일) 자리에 있다 — 판정 뒤 경로의 디렉터리가 바뀌었다. 바이트는 쓰지 않았고 아무것도 지우지 않았다(그 자리의 디렉터리는 경주한 쪽이 쥐고 있을 수 있어 이름으로 지우지 않는다). 그 자리(localLeft)의 것은 만든 채로 비어 있고 빈 키로는 인증이 닫힌 쪽으로 실패한다 — 운영자가 확인하고 지워야 한다'
const DANGLING_KEY_LINK_MSG =
  '설정된 identityFile 이나 설정 · 상태의 자리 하나가 대상이 없는 링크(정션 포함)이거나 그 이름을 확인할 수 없어, 가리키는 자리를 판정할 수 없다 — 천장을 판정할 수 없다. 다운로드는 하지 않는다(업로드는 된다). 운영자가 그 링크를 고치거나 지워야 한다'
const IDENTITY_BROKEN_MSG =
  '이 Node 판은 같은 디렉터리의 정체(dev · ino)를 물을 때마다 다르게 답해 천장을 판정할 수 없다 — 전송하지 않는다. 운영자가 Node 를 최신 패치로 올려야 한다(Windows 의 22.12~22.16 이 그렇다)'
const NOT_A_FILE_MSG =
  '업로드할 로컬 원본이 일반 파일이 아니다 — 디렉터리 · 장치 · 그 밖의 특수 파일은 올리지 않는다. 일반 파일 하나를 가리키라'
const TOO_LARGE_MSG = `업로드할 로컬 파일이 전송 상한(${String(MAX_TRANSFER_BYTES)} 바이트 · 64 MiB)을 넘는다 — 상한은 설정이 아니다. 파일을 나누라`
const GREW_MSG = `업로드할 로컬 파일이 읽는 동안 자라 전송 상한(${String(MAX_TRANSFER_BYTES)} 바이트 · 64 MiB)을 넘었다 — 크기는 읽은 바이트로 정하므로 올리지 않는다`
const TARGET_EXISTS_MSG =
  '다운로드할 로컬 이름이 이미 있다 — 다운로드는 새 파일만 만든다(있는 파일 · 링크 · 하드 링크를 덮지도 지우지도 않는다). 새 이름을 고르라'
const NO_PARENT_DIR_MSG = '디렉터리는 만들지 않는다. 있는 디렉터리 아래의 새 이름을 고르라'
const NOT_CREATED_FILE_MSG =
  '만든 것이 일반 파일이 아니다(예: 판정 뒤 대상 이름이 매달린 정션으로 바뀌었다) — 바이트를 쓰지 않았다(localLeft). 이름으로 지우지 않는다'

const pathOf = (platform: PathPlatform): path.PlatformPath => (platform === 'win32' ? path.win32 : path.posix)

/** errno 분류(`ENOENT` 등)만 꺼낸다 — 라이브러리 문장은 경로를 담는다(`ssh/exec.ts` 의 `resolveAuth` 와 같은 이유). */
function errnoOf(e: unknown): string {
  if (typeof e === 'object' && e !== null && 'code' in e && typeof e.code === 'string') return e.code
  return 'UNKNOWN'
}

/** `run` 이 던지면 `fail` 이 만든 오류로 바꿔 던진다. */
function attempt<T>(run: () => T, fail: (e: unknown) => SentinelError): T {
  try {
    return run()
  } catch (e) {
    throw fail(e)
  }
}

/**
 * 정체 키. bigint 를 **문자열로** 잇는다 — number 로 바꾸면 2^53 을 넘는 `ino` 의 서로 다른 두 파일이 같은 키가 된다
 * (설계 §4-4 실측: Windows `ino` 는 number 로 정밀도를 잃는다). 정체는 `(dev, ino)` **쌍**이다.
 */
const identityKey = (st: LocalStat): string => `${String(st.dev)}:${String(st.ino)}`

/**
 * 같은 자리인가 — `isSameOrUnder` 의 `'fold'` 다(win32 만 대소문자 · 구분자를 접고 posix 는 문자열 그대로). 루트
 * 동일성(설계 §4-3)과 win32 의 키 자리 판정(`sameKeyPosition`)이 쓴다. ⚠ 두 값 모두 `isSameOrUnder` 의 `parent` 로 들어가므로
 * **정규화된** 경로만 넘긴다(끝 구분자가 붙은 값은 거짓이 된다 — 거부 판정에는 열린 방향이다).
 */
const samePath = (a: string, b: string, platform: PathPlatform): boolean =>
  isSameOrUnder(a, b, platform, 'fold') && isSameOrUnder(b, a, platform, 'fold')

/**
 * 루트 **아래**인가 — 루트 자체는 아니다. 통과시키는 판정이라 대소문자를 접지 않는다(`'exact'` — `isSameOrUnder` 주석).
 * 두 값 다 `realpath` 의 결과라 같은 자리의 철자가 같다.
 */
const strictlyUnder = (p: string, rootReal: string, platform: PathPlatform): boolean =>
  isSameOrUnder(p, rootReal, platform, 'exact') && !isSameOrUnder(rootReal, p, platform, 'exact')

/**
 * 판정이 끝난 자리에서만 부른다: 읽기 전용 fd 에서 이미 읽은 버퍼는 닫기와 무관하고, 나머지는 이미 거부하는 길이다.
 * 그래서 닫기 실패가 결과를 바꾸지 않는다.
 */
function closeQuietly(fs: LocalFs, fd: number): void {
  try {
    fs.close(fd)
  } catch {
    // 결과는 이미 정해졌다(위).
  }
}

/**
 * **`localRoot` 를 전송 시점에 푼다** (설계 §4-3 · 계획이 정한 것 2). 풀린 값이 설정에 적은 값과 **같아야** 한다 —
 * win32 는 대소문자 · 구분자를 무시한다(`C:/w` 설정에 `C:\W` 가 풀려도 같은 자리다). 다르면 루트가 링크나 짧은 이름을
 * 거친다: 루트의 부모를 쓸 수 있는 자가 루트를 정션으로 갈아끼우는 것을 전송마다 막는다.
 *
 * 없거나 다르면 `CONFIG_INVALID` — 모델이 고칠 수 없는 운영자 설정이다(운영자 stderr 통보 집합에 이미 있다). 돌려주는 값은
 * **풀린** 경로이고 이후 판정(`readUploadSource` · `planDownloadTarget` 의 `rootReal`)이 그것을 쓴다.
 */
export function resolveLocalRoot(fs: LocalFs, localRoot: string): string {
  const real = attempt(
    () => fs.realpath(localRoot),
    (e) =>
      new SentinelError(
        'CONFIG_INVALID',
        `transfer.localRoot 를 풀 수 없다 (${errnoOf(e)}) — 디렉터리가 없거나 열 수 없다. 운영자가 그 디렉터리를 만들거나 설정을 고쳐야 한다`,
      ),
  )
  if (!samePath(real, localRoot, fs.platform)) {
    throw new SentinelError(
      'CONFIG_INVALID',
      'transfer.localRoot 를 풀면 설정에 적은 경로와 다르다 — 링크(심볼릭 · 정션)나 짧은 이름(8.3)을 거친다. 설정에 실제 경로를 적으라',
    )
  }
  return real
}

/**
 * **운영자만 고칠 수 있는 거부의 이름.** 통보기가 이것으로 운영자에게 말할지 가른다 — 모델이 다른 이름을 고르면 되는 거부에는
 * 싣지 않는다.
 */
type OperatorCause =
  | 'tree-limit'
  | 'unreadable'
  | 'dangling-key'
  | 'identity-broken'
  | 'created-unjudged'
  | 'created-at-key'
  | 'created-left'

const operatorOnly = (operator: OperatorCause, message: string, detail?: Record<string, unknown>): SentinelError =>
  new SentinelError('PATH_PROTECTED', message, { ...detail, operator })

function unjudgeable(e: unknown, detail?: Record<string, unknown>): SentinelError {
  return operatorOnly(
    'unreadable',
    `설정 디렉터리 트리를 읽지 못해 천장을 판정할 수 없다 (${errnoOf(e)}) — 판정할 수 없는 전송은 하지 않는다. 운영자가 그 디렉터리의 권한을 고쳐야 한다`,
    detail,
  )
}

/**
 * **천장 정체 집합 — 설정 디렉터리 트리 전체를 걷는다** (설계 §4-4 · 라운드102 LC-1 · LC-2). `${dev}:${ino}` → 그 정체를 가진
 * 트리의 **모든** 이름.
 *
 * - **이름이 둘 이상인 정체는 그대로 둘 이상이다** (최종 검토 C1). 트리 안의 하드 링크가 그렇고, `(dev, ino)` 가 유일하지
 *   않은 파일시스템(ino 0 을 보고하는 마운트 · 유일하지 않은 id 의 ReFS · Dev Drive)에서는 서로 다른 항목이 그렇다. 생성 뒤
 *   스캔은 이름이 하나뿐인 정체만 지울 후보로 본다 — 마지막 이름만 남기던 판은 아무 천장 항목을 "찾아" 지웠다.
 * - 반복 스택 · **`lstat` 만** — 디렉터리이고 링크가 아닐 때만 내려간다. 링크 너머는 천장이 아니다(따라가면 루프와 무한한
 *   넓이가 생긴다). 실측: Windows 정션도 `lstat` 이 `isSymbolicLink = true` · `isDirectory = false` 로 본다
 *   (`transfer-local.test.ts` 의 walkCeiling 실 fs 시험).
 * - **디렉터리도 집합에 든다** — Windows 에서 매달린(dangling) 정션 이름에 `wx` 를 하면 정션이 가리키는 자리에 빈
 *   **디렉터리**가 생긴다(저자 실측 · 같은 시험 파일의 실 fs 경주). 파일만 담으면 천장 안에 생긴 그것을 못 찾는다.
 * - 항목(트리의 모든 이름 — 꼭대기 디렉터리 자신은 빼고)이 `CEILING_MAX_ENTRIES` 를 **넘는 순간** `PATH_PROTECTED` —
 *   넓은 설정 디렉터리가 조용히 느려지지 않고 크게 실패한다. 그 전송의 거부이지 부팅 실패가 아니다.
 * - 읽지 못한 디렉터리 · 항목을 건너뛰지 않는다 — 판정할 수 없으면 `PATH_PROTECTED` 다.
 * - 걷는 동안 사라진 항목은 **처음부터 다시** 걷는다(다른 서버가 앵커를 바꾸는 순간이다). 건너뛰면 그 순간 진짜 이름이 된
 *   것을 놓친다. 계속 흔들리면 거부한다.
 *
 * 걷는 일 자체는 경주의 대상이 아니다 — 설정 디렉터리를 쓸 수 있는 OS 사용자는 위협 모델 밖이다([B-131]).
 */
export function walkCeiling(fs: LocalFs, ...roots: readonly string[]): ReadonlyMap<string, readonly string[]> {
  for (let left = 5; ; left -= 1) {
    try {
      return walkOnce(fs, roots)
    } catch (e) {
      if (e instanceof SentinelError) throw e
      if (left === 0 || errnoOf(e) !== 'ENOENT') throw unjudgeable(e)
    }
  }
}

function walkOnce(fs: LocalFs, roots: readonly string[]): ReadonlyMap<string, readonly string[]> {
  const mod = pathOf(fs.platform)
  const found = new Map<string, string[]>()
  const pending = [...roots]
  let entries = 0
  for (;;) {
    const dir = pending.pop()
    if (dir === undefined) break
    const names = fs.readdir(dir)
    for (const name of names) {
      entries += 1
      if (entries > CEILING_MAX_ENTRIES) throw operatorOnly('tree-limit', CEILING_TOO_WIDE_MSG)
      const entry = mod.join(dir, name)
      const st = fs.lstat(entry)
      const key = identityKey(st)
      const seen = found.get(key)
      if (seen === undefined) found.set(key, [entry])
      else seen.push(entry)
      if (st.isDirectory && !st.isSymbolicLink) pending.push(entry)
    }
  }
  return found
}

/** 판정에 쓰는 천장의 풀린 모습. */
type CeilingPaths = {
  /** 지킬 트리들의 진짜 자리 — 서로 품지 않는다. 겹치면 한 항목이 이름 둘로 보여, 만든 것을 지우지 못한다. */
  readonly roots: readonly string[]
  /** 경로 규칙이 "같음" 으로 막는 identityFile 자리들. */
  readonly keyPaths: readonly string[]
  /** 있는(풀린) identityFile — 정체 집합에 `(dev, ino)` 를 넣는다. */
  readonly keyReals: readonly string[]
  /**
   * 없는 identityFile 의 자리들(쓴 그대로 · 가장 가까운 조상을 푼 자리) — `keyPaths` 의 부분집합이다. 다운로드는 만든 **뒤**
   * 여기를 lstat 해 만든 정체가 보이는지 본다(`writeDownloadTarget`).
   */
  readonly missingKeyPaths: readonly string[]
  /**
   * 없는 identityFile 중 **그 이름 자체가 링크**인 것이 있다(매달린 키 링크 — `isDanglingKeyLink`) — 또는 그 이름을 **볼 수
   * 없는** 것이 있다(ENOENT · ENOTDIR 가 아닌 `lstat` 실패 — 링크가 아니라고 말할 수 없다). 어느 쪽이든 그 키가 가리키는 자리는
   * 판정할 수 없으므로 다운로드는 거부한다(계획 · 쓰기 둘 다). 업로드는 이것을 보지 않는다 — 아무것도 만들지 않는다.
   */
  readonly danglingKeyLink: boolean
}

/**
 * "없다" 고 말할 수 있는 실패 — 그 밖의 errno(EACCES · ELOOP · EIO …)는 "없다" 가 아니라 "모른다" 다 (최종 검토 m2). 없다고
 * 치면 있는 키의 정체가 집합에서 조용히 빠진다.
 */
const MISSING_ERRNOS: ReadonlySet<string> = new Set(['ENOENT', 'ENOTDIR'])

/** `detail` 은 그 실패가 실릴 자리다 — 다운로드 쓰기는 `{ stage: 'local' }` 을 넘긴다(그 함수의 다른 실패와 같은 모양). */
function configDirRealOf(fs: LocalFs, ceiling: Ceiling, detail?: Record<string, unknown>): string {
  return attempt(
    () => fs.realpath(ceiling.configDir),
    (e) =>
      operatorOnly(
        'unreadable',
        `설정 디렉터리를 풀 수 없어 천장을 판정할 수 없다 (${errnoOf(e)}) — 판정할 수 없는 전송은 하지 않는다. 운영자가 그 경로와 권한을 고쳐야 한다`,
        detail,
      ),
  )
}

/**
 * 없는 경로의 **가장 가까운 실재 조상**을 풀고 나머지 이름을 붙인다(`state-permissions.ts` 의 `resolveExisting` 과 같은
 * 꼴). 아무 조상도 풀리지 않으면 `undefined`.
 */
function resolveNearest(fs: LocalFs, lexical: string): string | undefined {
  const mod = pathOf(fs.platform)
  const tail: string[] = []
  let cur = lexical
  for (;;) {
    const parent = mod.dirname(cur)
    if (parent === cur) return undefined
    tail.unshift(mod.basename(cur))
    cur = parent
    try {
      return mod.join(fs.realpath(cur), ...tail)
    } catch {
      // 이 조상도 풀리지 않는다 — 한 칸 더 오른다.
    }
  }
}

/**
 * 천장을 전송 시점에 푼다. 설정 디렉터리가 풀리지 않으면 판정할 수 없으므로 `PATH_PROTECTED` 다(닫힌 쪽).
 *
 * `identityFile` 은 `path[platform].resolve` 한 뒤 푼다(`resolveAuth` 가 읽는 것과 같은 기준 — 상대 경로는 현재 디렉터리).
 * 풀리면 그 **실제 경로**가 경로 규칙에, (업로드면) `(dev, ino)` 가 정체 집합에 간다. 풀리지 않으면(없는 키) 정체가 없으므로 경로
 * 규칙만 남는다 — **쓴 그대로**(계획이 정한 것 9)와 **가장 가까운 조상을 푼 자리** 둘 다. 다운로드의 목적지는 부모를
 * 푼 경로라서, 쓴 그대로만 두면 키의 위 디렉터리가 링크일 때(`~/.ssh` → dotfiles 디렉터리) 둘이 갈리고 없는 키 자리에
 * 새 파일이 생긴다.
 *
 * "없는 키" 는 `realpath` 가 ENOENT · ENOTDIR 로 실패한 키뿐이다(`MISSING_ERRNOS`) — 그 밖의 실패는 판정할 수 없으므로
 * `PATH_PROTECTED` 다. 운영자만 고칠 수 있다(키의 경로 · 권한). `detail` 은 `configDirRealOf` 와 같다.
 *
 * 없는 키의 이름 자체가 링크면 — 또는 그 이름을 볼 수 없으면(ENOENT · ENOTDIR 가 아닌 `lstat` 실패) — `danglingKeyLink` 를
 * 세운다(`isDanglingKeyLink`). 경로 규칙의 두 자리는 링크 자리일 뿐 그 대상 자리가 아니다. 판정은 다운로드가 한다(이 함수는
 * 업로드도 부른다).
 */
function ceilingPathsOf(fs: LocalFs, ceiling: Ceiling, detail?: Record<string, unknown>): CeilingPaths {
  const configDirReal = configDirRealOf(fs, ceiling, detail)
  assertIdentityHolds(fs, configDirReal, detail)
  const keyPaths: string[] = []
  const keyReals: string[] = []
  const missingKeyPaths: string[] = []
  let danglingKeyLink = false
  const trees = [configDirReal]
  for (const dir of ceiling.stateDirs) {
    const real = realOrMissing(fs, dir, '상태 디렉터리를', detail)
    if (real !== undefined) trees.push(real)
    else if (isDanglingKeyLink(fs, dir)) danglingKeyLink = true
  }
  for (const file of [...ceiling.identityFiles, ...ceiling.stateFiles, ...auditSegmentPathsOf(fs, ceiling, detail)]) {
    const lexical = openedAt(fs, file, detail)
    const real = realOrMissing(fs, lexical, 'identityFile 이나 설정 · 상태 파일을', detail)
    if (real !== undefined) {
      keyPaths.push(real)
      keyReals.push(real)
      continue
    }
    if (isDanglingKeyLink(fs, lexical)) danglingKeyLink = true
    const positions = [lexical]
    const nearest = resolveNearest(fs, lexical)
    if (nearest !== undefined) positions.push(nearest)
    keyPaths.push(...positions)
    missingKeyPaths.push(...positions)
  }
  return { roots: outermost(trees, fs.platform), keyPaths, keyReals, missingKeyPaths, danglingKeyLink }
}

/**
 * 그 파일을 여는 쪽이 닿는 이름. `..` 가 있으면 글자로 접지 않고 디렉터리를 푼다 — POSIX 의 커널은 링크를 따른 **뒤에** `..` 를 풀어,
 * 접은 자리는 부팅이 연 파일이 아닐 수 있다([B-207]). `..` 는 설정 파일의 경로와, 그것이 상대 경로일 때 상태 파일에 온다(`identityFile` 은 부팅이
 * 거부한다). 디렉터리가 없으면 연 파일도 없다 — 접은 자리를 지킨다.
 */
function openedAt(fs: LocalFs, file: string, detail?: Record<string, unknown>): string {
  const mod = pathOf(fs.platform)
  if (!hasDotDotSegment(file)) return mod.resolve(file)
  const dir = realOrMissing(fs, mod.dirname(file), '설정 · 상태 파일의 디렉터리를', detail)
  return dir === undefined ? mod.resolve(file) : mod.join(dir, mod.basename(file))
}

/** 지금 있는 감사 조각들. 디렉터리가 없으면 조각도 없다 — 그 밖의 실패는 「모른다」 이므로 `PATH_PROTECTED` 다. */
function auditSegmentPathsOf(fs: LocalFs, { audit }: Ceiling, detail?: Record<string, unknown>): readonly string[] {
  if (audit === undefined) return []
  const mod = pathOf(fs.platform)
  try {
    return fs
      .readdir(audit.dir)
      .filter((name) => auditSegmentsIn([name], audit.tenantId).length > 0)
      .map((name) => mod.join(audit.dir, name))
  } catch (e) {
    if (MISSING_ERRNOS.has(errnoOf(e))) return []
    throw unjudgeable(e, detail)
  }
}

/** 풀린 자리. 없으면 `undefined` — 그 밖의 실패는 「없다」 가 아니라 「모른다」 이므로 `PATH_PROTECTED` 다. */
function realOrMissing(fs: LocalFs, p: string, what: string, detail?: Record<string, unknown>): string | undefined {
  try {
    return fs.realpath(p)
  } catch (e) {
    if (MISSING_ERRNOS.has(errnoOf(e))) return undefined
    throw operatorOnly(
      'unreadable',
      `${what} 풀지 못해 천장을 판정할 수 없다 (${errnoOf(e)}) — 없는 것으로 치는 것은 ENOENT · ENOTDIR 뿐이다. 판정할 수 없는 전송은 하지 않는다 — 운영자가 그 경로와 권한을 고쳐야 한다`,
      detail,
    )
  }
}

/** 다른 것 안에 든 자리를 뺀다. 같은 자리는 하나만 남긴다. */
const outermost = (trees: readonly string[], platform: PathPlatform): readonly string[] =>
  trees.filter((t, i) =>
    trees.every(
      (o, j) => i === j || !isSameOrUnder(t, o, platform, 'exact') || (isSameOrUnder(o, t, platform, 'exact') && i < j),
    ),
  )

/**
 * **`lstat` 과 `fstat` 이 같은 디렉터리를 같은 정체로 답하는가 ([B-176]).** 천장은 `lstat` 으로 모으고 연 파일은 `fstat`
 * 으로 본다. 지원 범위 안의 Node 몇은 Windows 에서 `lstat` 의 `dev` 를 0 으로 준다 — 그러면 정체가 늘 어긋나 전부
 * 「천장 밖」 으로 지난다. 아무것도 읽거나 만들기 전에 본다.
 */
function assertIdentityHolds(fs: LocalFs, dirReal: string, detail?: Record<string, unknown>): void {
  const [named, opened] = attempt(
    () => [fs.lstat(dirReal), fs.statOpenDir(dirReal)] as const,
    (e) => unjudgeable(e, detail),
  )
  if (identityKey(named) !== identityKey(opened)) throw operatorOnly('identity-broken', IDENTITY_BROKEN_MSG, detail)
}

/**
 * **매달린 키 링크인가** — `realpath` 가 ENOENT · ENOTDIR 로 실패한 키의 **그 이름 자체**를 `lstat` 한다(Grok 라운드104 ·
 * 수정 재검토 Minor 2 · 컨트롤러 판정). 링크라고 하면(Windows 정션도 `lstat` 이 링크로 본다) 그 키는 대상 없는 링크다 — 경로
 * 규칙은 링크 자리만 막으므로 다운로드는 그 **대상 자리**에 만든다. 경주가 필요 없다. 그 이름을 볼 수 없으면(ENOENT · ENOTDIR 가
 * 아닌 실패) 링크가 아니라고 말할 수 없으므로 참이다.
 *
 * 그 뒤 `resolveAuth`(`readFileSync`)가 링크를 따라 그 바이트를 읽는 것은 **리눅스에서 쟀다**(심볼릭 링크 · 수정 구현자 프로브
 * `f1-plant-probe.mjs`: 키 경로로 읽으면 받은 바이트). win32 에서는 파일을 가리키는 **정션**을 따라 읽지 못한다(ENOENT · 같은
 * 프로브) — 그래서 정션에 대한 win32 의 이 거부는 보수적이다. win32 의 파일 심볼릭 링크는 권한이 있어야 만들어지고(이 호스트에서
 * EPERM) 재지 않았다.
 */
function isDanglingKeyLink(fs: LocalFs, lexical: string): boolean {
  try {
    return fs.lstat(lexical).isSymbolicLink
  } catch (e) {
    return !MISSING_ERRNOS.has(errnoOf(e))
  }
}

/**
 * identityFile 자리와 같은가 — **모든 플랫폼에서** 대소문자를 접는다 (Task 3 검토 IMPORTANT 2 · 컨트롤러 판정). macOS 기본
 * 볼륨은 대소문자를 가리지 않는데 `HOST_PLATFORM` 은 darwin 을 posix 로 본다 — 접지 않으면 `keys/ID_ED25519` 가 없는
 * `id_ed25519` 자리를 지나고 `wx` 가 `resolveAuth` 가 읽을 바로 그 파일을 만든다. 그런 볼륨이면 만든 뒤의 키 자리 lstat
 * (`writeDownloadTarget`)도 그것을 보지만 그때는 이미 빈 파일이 그 자리에 생겼다 — 계획에서 막는 쪽이 아무것도 만들지 않는다.
 * 거부 규칙이라 잃는 것은 대소문자를 가르는 리눅스에서 키 이름의 대소문자 변형을 거부하는 것뿐이다.
 *
 * win32 는 구분자까지 맞추는 `samePath` 그대로다. `isSameOrUnder` 의 계약(posix 는 접지 않는다)은 바꾸지 않는다 — 그 함수는
 * 통과 판정에도 쓰인다. 두 값 다 정규화된 절대 경로라(realpath · resolve · join 의 결과) 소문자로 바꾼 뒤의 같음이 같은 자리다.
 */
const sameKeyPosition = (p: string, key: string, platform: PathPlatform): boolean =>
  platform === 'win32' ? samePath(p, key, platform) : p.toLowerCase() === key.toLowerCase()

/**
 * 천장의 경로 규칙 — 설정 디렉터리와 같거나 그 아래(win32 만 접는다 — 양쪽 다 풀린 철자다) · 어느 identityFile 자리와
 * 같음(모든 플랫폼에서 접는다 — `sameKeyPosition`).
 */
function touchesCeiling(platform: PathPlatform, p: string, paths: CeilingPaths): boolean {
  if (paths.roots.some((r) => isSameOrUnder(p, r, platform, 'fold'))) return true
  return paths.keyPaths.some((k) => sameKeyPosition(p, k, platform))
}

/**
 * 같은 fd 로 EOF 까지 읽되 **상한 + 1 에서 멈춘다.** 크기는 `fstat` 이 아니라 **읽은 바이트**로 정한다 — `fstat` 과 읽기
 * 사이에 파일이 자랄 수 있다(설계 §3-2).
 */
function readCapped(fs: LocalFs, fd: number): Buffer {
  const chunks: Buffer[] = []
  let total = 0
  for (;;) {
    const want = Math.min(READ_CHUNK_BYTES, MAX_TRANSFER_BYTES + 1 - total)
    if (want === 0) break
    const chunk = Buffer.alloc(want)
    const n = attempt(
      () => fs.read(fd, chunk, 0, want),
      (e) => new SentinelError('TRANSFER_SOURCE_INVALID', `업로드할 로컬 파일을 읽을 수 없다 (${errnoOf(e)})`),
    )
    if (n <= 0) break
    const piece = chunk.subarray(0, n)
    chunks.push(piece)
    total += piece.length
  }
  if (total > MAX_TRANSFER_BYTES) throw new SentinelError('TRANSFER_TOO_LARGE', GREW_MSG)
  // **제 크기로 새로 잡는다** (최종 검토 m1). `Buffer.concat` 은 작은 결과를 Node 의 공유 풀(8 KiB)에서 잘라 준다 — 그러면
  // `data.buffer` 가 남의 바이트를 담은 큰 ArrayBuffer 이고, 표는 그 버퍼를 그대로 어댑터에 넘긴다. `Buffer.alloc` 은 풀을 쓰지 않는다.
  const data = Buffer.alloc(total)
  let at = 0
  for (const piece of chunks) {
    piece.copy(data, at)
    at += piece.length
  }
  return data
}

/**
 * **업로드 원본을 판정하고 한 번 읽는다** (설계 §3-2 · §4-4 · [B-156]). 순서는 모듈 머리의 표 그대로다.
 *
 * 돌려주는 `data` 가 화면의 크기 · sha256, `transfer.begin`, `sftp.write` 의 유일한 출처다 — 경로로 다시 열지 않는다.
 * `localResolved` 는 판정하고 연 **풀린** 경로다 — 감사와 전송 결과(설계 §12-14)가 받고, 오류 문장에는 싣지 않는다.
 *
 * ⚠ **디렉터리 거부는 `open` 오류가 아니라 `fstat` 의 `isFile` 이 한다** — 디렉터리를 `open(r)` 하면 Windows 에서도
 * 열린다(저자 실측). `EISDIR` 를 기다리는 구현은 디렉터리 핸들로 읽기를 시작한다.
 */
export function readUploadSource(
  fs: LocalFs,
  rootReal: string,
  rel: string,
  ceiling: Ceiling,
): { readonly localResolved: string; readonly data: Buffer; readonly sha256: string } {
  const issue = localPathIssue(rel)
  if (issue !== undefined) throw new SentinelError('PATH_INVALID', issue)
  const mod = pathOf(fs.platform)
  const localResolved = attempt(
    () => fs.realpath(mod.join(rootReal, ...rel.split('/'))),
    (e) =>
      new SentinelError(
        'TRANSFER_SOURCE_INVALID',
        `업로드할 로컬 파일을 풀 수 없다 (${errnoOf(e)}) — transfer.localRoot 아래에 있는 일반 파일을 가리키라`,
      ),
  )
  if (!strictlyUnder(localResolved, rootReal, fs.platform)) throw new SentinelError('PATH_OUTSIDE_ROOT', OUTSIDE_ROOT_MSG)
  const paths = ceilingPathsOf(fs, ceiling)
  if (touchesCeiling(fs.platform, localResolved, paths)) throw new SentinelError('PATH_PROTECTED', CEILING_PATH_MSG)
  const identity = new Set(walkCeiling(fs, ...paths.roots).keys())
  for (const key of paths.keyReals) {
    const st = attempt(
      () => fs.lstat(key),
      (e) =>
        operatorOnly(
          'unreadable',
          `identityFile 의 정체나 상태 파일의 정체를 읽지 못해 천장을 판정할 수 없다 (${errnoOf(e)}) — 판정할 수 없는 전송은 하지 않는다. 운영자가 그 파일의 권한을 고쳐야 한다`,
        ),
    )
    identity.add(identityKey(st))
  }

  // **열기 전에 특수 파일을 거부한다** (Task 3 검토 IMPORTANT 1). POSIX 에서 FIFO 를 막히는 open 으로 열면 쓰는 쪽을 기다리며
  // 동기 호출이 서버 전체를 멈춘다. `localResolved` 는 realpath 의 결과라 마지막 조각이 링크가 아니다. 디렉터리는 여기서 거르지
  // 않는다 — 열어도 막히지 않고(실측) 아래 `fstat` 의 isFile 이 거부한다. 경주에 대한 판정은 그 isFile 이고, 이 lstat 은 열기를
  // 지킬 뿐이다(그 사이의 바꿔치기는 O_NONBLOCK 이 받는다 — `openFlagsFor`).
  const before = attempt(
    () => fs.lstat(localResolved),
    (e) => new SentinelError('TRANSFER_SOURCE_INVALID', `업로드할 로컬 파일을 확인할 수 없다 (${errnoOf(e)})`),
  )
  if (!before.isFile && !before.isDirectory) throw new SentinelError('TRANSFER_SOURCE_INVALID', NOT_A_FILE_MSG)

  const fd = attempt(
    () => fs.open(localResolved, 'r'),
    (e) => new SentinelError('TRANSFER_SOURCE_INVALID', `업로드할 로컬 파일을 열 수 없다 (${errnoOf(e)})`),
  )
  try {
    const st = attempt(
      () => fs.fstat(fd),
      (e) => new SentinelError('TRANSFER_SOURCE_INVALID', `업로드할 로컬 파일을 읽을 수 없다 (${errnoOf(e)})`),
    )
    if (!st.isFile) throw new SentinelError('TRANSFER_SOURCE_INVALID', NOT_A_FILE_MSG)
    if (st.nlink !== 1n) {
      throw new SentinelError(
        'TRANSFER_SOURCE_INVALID',
        `업로드할 로컬 파일의 nlink 가 ${String(st.nlink)} 이다 — 이름이 둘 이상인 파일(하드 링크)은 올리지 않는다. 다른 이름이 루트 밖이나 천장의 파일일 수 있다`,
      )
    }
    if (identity.has(identityKey(st))) throw new SentinelError('PATH_PROTECTED', CEILING_IDENTITY_MSG)
    if (st.size > BigInt(MAX_TRANSFER_BYTES)) throw new SentinelError('TRANSFER_TOO_LARGE', TOO_LARGE_MSG)
    const data = readCapped(fs, fd)
    return Object.freeze({ localResolved, data, sha256: createHash('sha256').update(data).digest('hex') })
  } finally {
    closeQuietly(fs, fd)
  }
}

/**
 * **다운로드 대상을 계획한다 — 승인 전, 원격 접촉 전** (설계 §3-4). 부모 디렉터리를 풀어 루트 안 · 천장 밖 · 대상 이름이
 * 없음을 본다. 디렉터리는 만들지 않는다(없으면 `PATH_INVALID`). 천장 트리 상한도 **여기서** 본다 — 넓은 설정 디렉터리는
 * 사람이 승인하기 전에 실패한다.
 *
 * 돌려주는 `localResolved` 는 풀린 부모 + 이름이고 `writeDownloadTarget` 이 그 이름에 `wx` 로 만든다. 그 사이에 이름이
 * 생기거나 디렉터리가 바뀌는 경주는 그쪽이 다룬다.
 */
export function planDownloadTarget(
  fs: LocalFs,
  rootReal: string,
  rel: string,
  ceiling: Ceiling,
): { readonly localResolved: string } {
  const issue = localPathIssue(rel)
  if (issue !== undefined) throw new SentinelError('PATH_INVALID', issue)
  const mod = pathOf(fs.platform)
  const cut = rel.lastIndexOf('/')
  const name = rel.slice(cut + 1)
  const parentCandidate = cut < 0 ? rootReal : mod.join(rootReal, ...rel.slice(0, cut).split('/'))
  const noParent = (e: unknown): SentinelError =>
    new SentinelError('PATH_INVALID', `다운로드할 로컬 디렉터리가 없다 (${errnoOf(e)}) — ${NO_PARENT_DIR_MSG}`)
  const parentReal = attempt(() => fs.realpath(parentCandidate), noParent)
  if (!attempt(() => fs.lstat(parentReal), noParent).isDirectory) {
    throw new SentinelError('PATH_INVALID', `다운로드할 로컬 경로의 부모가 디렉터리가 아니다 — ${NO_PARENT_DIR_MSG}`)
  }
  if (!isSameOrUnder(parentReal, rootReal, fs.platform, 'exact')) throw new SentinelError('PATH_OUTSIDE_ROOT', OUTSIDE_ROOT_MSG)
  const target = mod.join(parentReal, name)
  const paths = ceilingPathsOf(fs, ceiling)
  if (paths.danglingKeyLink) throw operatorOnly('dangling-key', DANGLING_KEY_LINK_MSG)
  if (touchesCeiling(fs.platform, target, paths)) throw new SentinelError('PATH_PROTECTED', CEILING_PATH_MSG)
  walkCeiling(fs, ...paths.roots) // 상한 — 승인 전에 크게 실패한다
  if (existsNoFollow(fs, target)) throw new SentinelError('TRANSFER_TARGET_EXISTS', TARGET_EXISTS_MSG)
  return Object.freeze({ localResolved: target })
}

/**
 * 이름이 있는가 — 마지막 조각을 따르지 않는다(`lstat`). 매달린 링크도 "있다" 다: Windows 에서 매달린 정션 이름에 `wx` 를
 * 하면 EEXIST 가 아니라 그 대상 자리에 디렉터리가 생기므로(저자 실측) 계획이 먼저 거부해야 한다. `ENOENT` 가 아닌 실패는
 * 없다고 말할 수 없으므로 거부한다.
 */
function existsNoFollow(fs: LocalFs, p: string): boolean {
  try {
    fs.lstat(p)
    return true
  } catch (e) {
    if (errnoOf(e) === 'ENOENT') return false
    throw new SentinelError('PATH_INVALID', `다운로드할 로컬 이름을 확인할 수 없다 (${errnoOf(e)}) — 다른 이름을 고르라`)
  }
}

/**
 * 만든 뒤의 실패 — **이름으로 지우지 않는다**(설계 §3-4). 대상 이름은 모델이 고른 것이라 이름으로 지우면 경로를 다시 찾고,
 * 그 사이 정션이 끼면 루트 밖의 **남의 파일**을 지운다. fd 로 0 바이트로 자르고 닫는다 — 이름에는 빈 파일이 남고
 * `localLeft` 가 그 이름을 적는다. 자르지 못했으면 그렇게 말한다(빈 파일이라고 주장하지 않는다).
 *
 * 까닭이 운영자의 것이면(만든 뒤에 천장을 판정하지 못했다) 그 문장과 이름을 이어받는다 — 새 이름을 골라도 같은 답이다.
 */
function abandonCreated(fs: LocalFs, fd: number, localResolved: string, cause: unknown): SentinelError {
  let emptied = true
  try {
    fs.ftruncate(fd, 0)
  } catch {
    emptied = false
  }
  closeQuietly(fs, fd)
  const left = emptied
    ? '만든 파일을 fd 로 0 바이트로 비워 남겼다(localLeft). 이름으로 지우지 않는다'
    : '만든 파일을 비우지 못한 채 남겼다(localLeft) — 쓰다 만 바이트가 남았을 수 있다. 이름으로 지우지 않는다'
  const operator = cause instanceof SentinelError ? cause.detail?.['operator'] : undefined
  const next = cause instanceof SentinelError ? ` — ${cause.message}` : emptied ? ' — 다시 받으려면 새 이름을 고르라' : ''
  return new SentinelError(
    'TRANSFER_FAILED',
    `다운로드한 바이트를 로컬 파일에 놓지 못했다 (${errnoOf(cause)}) — ${left}${next}`,
    { stage: 'local', localLeft: localResolved, ...(operator === undefined ? {} : { operator }) },
  )
}

function writeAll(fs: LocalFs, fd: number, data: Buffer): void {
  let offset = 0
  while (offset < data.length) {
    const n = fs.write(fd, data, offset, data.length - offset)
    // 진행하지 않는 쓰기에서 그 자리를 돌지 않는다.
    if (n <= 0) throw Object.assign(new Error('write 가 진행하지 않았다'), { code: 'WRITE_STALLED' })
    offset += n
  }
}

/**
 * 그 자리(마지막 조각은 따르지 않는다)에 **만든 정체**가 있는가. 없으면(ENOENT · ENOTDIR) 거짓 — 그 밖의 실패는 판정할 수
 * 없으므로 던진다(만든 뒤라 `abandonCreated` 가 받는다).
 */
function holdsCreated(fs: LocalFs, p: string, created: LocalStat): boolean {
  let st: LocalStat
  try {
    st = fs.lstat(p)
  } catch (e) {
    if (MISSING_ERRNOS.has(errnoOf(e))) return false
    throw e
  }
  return st.dev === created.dev && st.ino === created.ino
}

/**
 * 찾은 이름이 **만든 그것**인가 — 지우기 직전에 이름으로 다시 본다 (최종 검토 C1 · 컨트롤러 판정). 셋이 다 맞을 때만 참이다:
 *
 *     정체   lstat(찾은 이름) 의 (dev, ino) 가 만든 fd 의 것과 같다 — 걷기와 지우기 사이에 바뀐 이름을 지우지 않는다
 *     종류   만든 것과 같은 종류다(파일 ↔ 파일 · 디렉터리 ↔ 디렉터리 · 링크는 아니다)
 *     크기   파일이면 0 바이트다 — 만든 파일에는 아직 아무것도 쓰지 않았다. 디렉터리는 rmdir 이 빈 것만 지운다
 *
 * 정체가 트리에서 두 번 이상 보이면 여기까지 오지 않는다(`settleFoundInCeiling` — 어느 이름인지 가를 수 없다). 이름을 못
 * 읽으면 거짓이다 — 확인하지 못한 것은 지우지 않는다.
 */
function isCreatedEntry(fs: LocalFs, found: string, created: LocalStat): boolean {
  let st: LocalStat
  try {
    st = fs.lstat(found)
  } catch {
    return false
  }
  if (st.dev !== created.dev || st.ino !== created.ino) return false
  if (st.isSymbolicLink || st.isFile !== created.isFile || st.isDirectory !== created.isDirectory) return false
  if (created.isFile && st.size !== 0n) return false
  return created.isFile || created.isDirectory
}

/**
 * **만든 정체가 천장 트리에서 보였다 — 찾은 이름을 확인한 뒤에만 지운다** (설계 §3-4 · 최종 검토 C1 · 컨트롤러 판정).
 *
 * 정체 집합은 `(dev, ino)` 가 유일하다는 전제에 선다. 그 전제가 깨지는 파일시스템(ino 0 을 보고하는 마운트 · 유일하지 않은
 * id 의 ReFS · Dev Drive)에서 "찾은 이름" 은 **아무 천장 항목**이다 — 고치기 전에는 보통 다운로드 한 번이 감사 체인을 지웠고
 * "다른 이름을 고르라" 에 따라 다시 부르면 설정 트리가 통째로 사라졌다(검토자 프로브 — 같은 장면을 `transfer-local.test.ts`
 * 의 실 fs 시험 「모든 ino 가 0 인 파일시스템에서 …」 이 다시 만든다). 그래서:
 *
 * - 찾은 이름이 **하나뿐**이고 `isCreatedEntry` 가 참이면 그 이름을 지운다 — 디렉터리면 `rmdir`, 아니면 `unlink`. 실제 천장
 *   디렉터리를 읽어 찾은 이름이라 경로 재해석이 끼지 않는다. 못 지우면 그 (확인한) 이름이 `localLeft` 다.
 * - 아니면 **아무것도 지우지 않고** "판정할 수 없다" 로 끝낸다. `localLeft` 는 만든 **대상** 이름이다 — 확인하지 않은 찾은
 *   이름을 운영자에게 지우라고 주지 않는다.
 *
 * 모델이 고른 대상 이름은 어느 쪽이든 건드리지 않는다. 어느 쪽이든 바이트는 쓰지 않았다.
 */
function settleFoundInCeiling(
  fs: LocalFs,
  fd: number,
  localResolved: string,
  names: readonly string[],
  created: LocalStat,
): SentinelError {
  const found = names.length === 1 ? names[0] : undefined
  if (found === undefined || !isCreatedEntry(fs, found, created)) {
    closeQuietly(fs, fd)
    return operatorOnly('created-unjudged', CEILING_CREATED_UNJUDGED_MSG, { stage: 'local', localLeft: localResolved })
  }
  let removed = true
  try {
    if (created.isDirectory) fs.rmdir(found)
    else fs.unlink(found)
  } catch {
    removed = false
  }
  closeQuietly(fs, fd)
  return removed
    ? new SentinelError('PATH_PROTECTED', CEILING_CREATED_MSG, { stage: 'local' })
    : operatorOnly('created-left', CEILING_CREATED_LEFT_MSG, { stage: 'local', localLeft: found })
}

/**
 * **다운로드한 바이트를 새 파일에 놓는다 — `wx` 로 만들고, 만든 inode 가 천장 안에 없는지 본 뒤에 쓴다** (설계 §3-4 ·
 * §4-4 · 라운드102 LC-2).
 *
 * `wx` 로 대상에 바로 만든다 — 임시 이름 + rename 처럼 **정체를 본 뒤에** 경로를 한 번 더 해석하는 단계가 없다. 파일은
 * 만들어진 자리에 머물고, 그 자리가 천장 안인지는 바이트를 쓰기 **전에** inode 로 본다. 두 곳을 본다:
 *
 * 1. **없는 `identityFile` 자리** (최종 검토 I1 · 컨트롤러 판정). 계획의 경로 규칙은 판정한 순간의 이름이다 — 그 뒤 중간
 *    디렉터리를 키 디렉터리로 가는 링크로 바꾸면 `wx` 가 없는 키 자리에 만든다(검토자 프로브 — 받은 바이트가 키 자리에
 *    쓰였다. 같은 장면을 `transfer-local.test.ts` 의 실 fs 시험 「없는 identityFile — 계획 뒤 중간 디렉터리를 …」 이 다시 만든다).
 *    그 자리들(쓴 그대로 · 가장 가까운 조상을 푼 자리)을 lstat 해 만든 정체가 보이면 `PATH_PROTECTED` — 쓰지 않고 **지우지도
 *    않는다**(그 자리의 디렉터리는 경주한 쪽이 쥐고 있을 수 있다). `localLeft` 는 그 자리다 — 빈 키로는 인증이 닫힌 쪽으로
 *    실패한다(`resolveAuth`). 그 자리들은 **만들기 전에** 푼다 — 만든 뒤에 풀면 거기 만들어진 것 때문에 "있는 키" 로 보인다.
 *    이 검사를 비켜 가려면 경주자가 키 자리의 조상 디렉터리를 바꿔 lstat 순간에 숨겨야 하는데, 그럴 수 있는 자는 우리 없이도
 *    그 자리에 키를 둔다 — 이 검사가 닫는 것은 경주자가 스스로 못 쓰는 키 자리에 우리 프로세스가 대신 만드는 길이다.
 * 2. **설정 디렉터리 트리** — 그 `(dev, ino)` 가 보이면 `settleFoundInCeiling` 이 찾은 이름을 확인한 뒤에만 지운다.
 *
 * 천장을 풀지 못하면(설정 디렉터리 · identityFile) · 매달린 키 링크가 있으면 아무것도 만들지 않고 `PATH_PROTECTED` 다. 만든 것이 일반 파일이 아니면
 * 쓰지 않는다 — Windows 는 매달린 정션 이름의 `wx` 에서 디렉터리를 만든다(저자 실측).
 */
export function writeDownloadTarget(fs: LocalFs, localResolved: string, data: Buffer, ceiling: Ceiling): void {
  const paths = ceilingPathsOf(fs, ceiling, { stage: 'local' })
  if (paths.danglingKeyLink) throw operatorOnly('dangling-key', DANGLING_KEY_LINK_MSG, { stage: 'local' })
  const fd = attempt(
    () => fs.open(localResolved, 'wx'),
    (e) =>
      errnoOf(e) === 'EEXIST'
        ? new SentinelError('TRANSFER_TARGET_EXISTS', TARGET_EXISTS_MSG, { stage: 'local' })
        : new SentinelError(
            'TRANSFER_FAILED',
            `다운로드할 로컬 파일을 만들 수 없다 (${errnoOf(e)}) — 아무것도 만들지 않았다`,
            { stage: 'local' },
          ),
  )
  // ── 여기부터 이름이 하나 생겼다. 실패는 이름으로 지우지 않는다.
  let created: LocalStat
  let atKey: string | undefined
  let names: readonly string[] | undefined
  try {
    created = fs.fstat(fd)
    atKey = paths.missingKeyPaths.find((k) => holdsCreated(fs, k, created))
    names = atKey === undefined ? walkCeiling(fs, ...paths.roots).get(identityKey(created)) : undefined
  } catch (e) {
    throw abandonCreated(fs, fd, localResolved, e)
  }
  if (atKey !== undefined) {
    closeQuietly(fs, fd)
    throw operatorOnly('created-at-key', CEILING_CREATED_AT_KEY_MSG, { stage: 'local', localLeft: atKey })
  }
  if (names !== undefined) throw settleFoundInCeiling(fs, fd, localResolved, names, created)
  if (!created.isFile) {
    closeQuietly(fs, fd)
    throw new SentinelError('TRANSFER_FAILED', NOT_CREATED_FILE_MSG, { stage: 'local', localLeft: localResolved })
  }
  try {
    writeAll(fs, fd, data)
  } catch (e) {
    throw abandonCreated(fs, fd, localResolved, e)
  }
  try {
    fs.close(fd)
  } catch (e) {
    throw new SentinelError(
      'TRANSFER_FAILED',
      `다운로드한 로컬 파일을 닫지 못했다 (${errnoOf(e)}) — 바이트가 다 남았는지 알 수 없다(localLeft). 이름으로 지우지 않는다 — 다시 받으려면 새 이름을 고르라`,
      { stage: 'local', localLeft: localResolved },
    )
  }
}
