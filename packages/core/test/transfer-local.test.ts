import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  constants as fsConstants,
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import nodeFs from 'node:fs'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { parseConfig } from '../src/config/load.js'
import { SentinelError, type SentinelErrorCode } from '../src/errors.js'
import { CEILING_MAX_ENTRIES, MAX_TRANSFER_BYTES } from '../src/transfer/limits.js'
import {
  ceilingOf,
  openFlagsFor,
  planDownloadTarget,
  readUploadSource,
  realLocalFs,
  resolveLocalRoot,
  walkCeiling,
  writeDownloadTarget,
  type Ceiling,
  type LocalFs,
  type LocalStat,
} from '../src/transfer/local.js'
import { createFakeLocalFs, type FakeLocalFs } from './helpers/fake-local-fs.js'

/**
 * **로컬 전송 — 천장 · 정체 · 한 번 읽기 · 새 파일만 (설계 §3-2 · §3-4 · §4-3 · §4-4 · §12-3 · §12-8 · §12-9).**
 *
 * 두 갈래로 잰다.
 *
 * 1. **실 파일시스템** — 링크 종류는 플랫폼이 고른다(Windows 정션 · POSIX 심볼릭 링크 · 둘 다 하드 링크). 미리 깔린 링크는
 *    실물로만 증명된다. 루트는 `realpathSync.native` 로 푼 임시 디렉터리다(전역 제약 — 8.3 이름이면 루트 판정이 막는다).
 * 2. **페이크**(`helpers/fake-local-fs.ts`) — 경로 판정 **뒤에** `open` 이 다른 inode 를 여는 경주, number 로는 같은 bigint
 *    `ino`, 상한을 넘는 크기, 쓰기 도중의 실패. 페이크는 자기 `platform` 으로 경로 문법을 골라 리눅스 CI 와 이 호스트에서
 *    같은 답을 낸다.
 *
 * 거부는 **코드까지** 본다(`tdd-evidence.md`). 같은 코드를 내는 규칙이 둘 이상인 자리(천장의 경로 규칙과 정체 규칙)는
 * 문장의 말로 어느 규칙이 물었는지까지 본다.
 */

const rejection = (fn: () => unknown): SentinelError => {
  try {
    fn()
  } catch (e) {
    if (e instanceof SentinelError) return e
    throw e
  }
  throw new Error('거부되지 않았다')
}
const codeOf = (fn: () => unknown): SentinelErrorCode => rejection(fn).code

const sha256 = (b: Buffer | string): string => createHash('sha256').update(b).digest('hex')
const EMPTY_SHA256 = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'

/** 디렉터리를 가리키는 링크 — Windows 는 정션(관리자 권한 없이 생긴다 · 설계 §4-4 실측), POSIX 는 심볼릭 링크. */
const linkTo = (target: string, at: string): void => {
  symlinkSync(target, at, process.platform === 'win32' ? 'junction' : undefined)
}

/** 실 fs 를 감싸 연 · 읽은 · 쓴 · 닫은 횟수를 센다. 나머지는 그대로 지난다. */
const counting = (
  base: LocalFs,
): { fs: LocalFs; c: { opened: number; read: number; written: number; closed: number } } => {
  const c = { opened: 0, read: 0, written: 0, closed: 0 }
  const fs: LocalFs = {
    ...base,
    open: (p, flags) => {
      const fd = base.open(p, flags)
      c.opened += 1
      return fd
    },
    read: (fd, buf, offset, length) => {
      c.read += 1
      return base.read(fd, buf, offset, length)
    },
    write: (fd, buf, offset, length) => {
      c.written += 1
      return base.write(fd, buf, offset, length)
    },
    close: (fd) => {
      c.closed += 1
      base.close(fd)
    },
  }
  return { fs, c }
}

/** 임시 디렉터리 하나를 만들어 `run` 에 주고 끝나면 지운다 — 실 fs 경주 시험이 기존 트리를 흔들지 않게. */
const withTempTree = (prefix: string, run: (base: string) => void): void => {
  const b = realpathSync.native(mkdtempSync(path.join(tmpdir(), prefix)))
  try {
    run(b)
  } finally {
    rmSync(b, { recursive: true, force: true })
  }
}

describe('실 파일시스템 — 링크 · 하드 링크 · 천장 경로 · 새 파일만', () => {
  let base = ''
  let root = ''
  let outside = ''
  let cfg = ''
  let cfg2 = ''
  let home = ''
  let ceiling: Ceiling = { configDir: '', identityFiles: [], stateDirs: [], stateFiles: [], audit: undefined }

  beforeAll(() => {
    base = realpathSync.native(mkdtempSync(path.join(tmpdir(), 'sentinel-local-')))
    root = path.join(base, 'root')
    outside = path.join(base, 'outside')
    cfg = path.join(root, 'cfg') // 정상 구성 — 설정 디렉터리가 루트 안에 있다(설계 §4-3). 그때를 위해 천장이 있다
    cfg2 = path.join(base, 'cfg2')
    home = path.join(base, 'home')
    const key = path.join(root, 'keys', 'id_ed25519')
    for (const d of [
      path.join(cfg, 'state'),
      path.join(root, 'keys'),
      path.join(root, 'pub', 'dir'),
      outside,
      path.join(cfg2, 'nested', 'deep'),
      path.join(home, 'dotfiles', 'ssh'),
    ]) {
      mkdirSync(d, { recursive: true })
    }
    writeFileSync(path.join(cfg, 'config.json'), '{}')
    writeFileSync(key, 'PRIVATE KEY')
    writeFileSync(path.join(root, 'pub', 'a.txt'), 'hello')
    writeFileSync(path.join(root, 'pub', 'empty.txt'), '')
    writeFileSync(path.join(outside, 'a.txt'), 'outside')
    writeFileSync(path.join(outside, 'h.txt'), 'outside-hard')
    writeFileSync(path.join(cfg2, 'nested', 'deep', 'x.json'), '{}')
    linkTo(outside, path.join(root, 'link'))
    linkTo(path.join(base, 'never-made'), path.join(root, 'pub', 'dangling'))
    linkTo(path.join(root, 'pub'), path.join(cfg2, 'pub-link'))
    linkTo(root, path.join(base, 'root-link'))
    linkTo(root, path.join(root, 'self'))
    linkTo(path.join(home, 'dotfiles', 'ssh'), path.join(home, '.ssh'))
    linkSync(path.join(outside, 'h.txt'), path.join(root, 'pub', 'h.txt'))
    ceiling = { configDir: cfg, identityFiles: [key], stateDirs: [], stateFiles: [], audit: undefined }
  })
  afterAll(() => {
    rmSync(base, { recursive: true, force: true })
  })

  it('정션 · 심볼릭 — 루트 밖을 가리키는 링크를 거친 업로드 · 다운로드는 PATH_OUTSIDE_ROOT', () => {
    expect(codeOf(() => readUploadSource(realLocalFs, root, 'link/a.txt', ceiling))).toBe('PATH_OUTSIDE_ROOT')
    expect(codeOf(() => planDownloadTarget(realLocalFs, root, 'link/new.txt', ceiling))).toBe('PATH_OUTSIDE_ROOT')
    expect(existsSync(path.join(outside, 'new.txt'))).toBe(false)
  })

  it('루트 자체를 가리키는 링크 — 업로드 원본은 루트 **아래**여야 한다 (PATH_OUTSIDE_ROOT)', () => {
    expect(realpathSync.native(path.join(root, 'self'))).toBe(root) // 전제: 풀면 루트 자신이다
    expect(codeOf(() => readUploadSource(realLocalFs, root, 'self', ceiling))).toBe('PATH_OUTSIDE_ROOT')
  })

  it('하드 링크 — realpath 는 루트 안이라고 답하지만 nlink 가 2 라서 TRANSFER_SOURCE_INVALID', () => {
    const h = path.join(root, 'pub', 'h.txt')
    expect(realpathSync.native(h)).toBe(h) // 전제: 경로 규칙으로는 잡을 수 없다
    const e = rejection(() => readUploadSource(realLocalFs, root, 'pub/h.txt', ceiling))
    expect(e.code).toBe('TRANSFER_SOURCE_INVALID')
    expect(e.message).toContain('nlink')
  })

  it('천장 경로 — 루트 안의 설정 파일 · identityFile · 없는 상태 파일이 전부 PATH_PROTECTED (승인과 무관하다)', () => {
    for (const fn of [
      () => readUploadSource(realLocalFs, root, 'cfg/config.json', ceiling),
      () => readUploadSource(realLocalFs, root, 'keys/id_ed25519', ceiling),
      () => planDownloadTarget(realLocalFs, root, 'cfg/state/local.json', ceiling),
    ]) {
      const e = rejection(fn)
      expect(e.code).toBe('PATH_PROTECTED')
      expect(e.message).toContain('닿는다') // 경로 규칙이 물었다 — 판정 불능 · 정체 규칙의 문장이 아니다
    }
    // 오탐 가드 — 같은 천장 아래에서 루트의 보통 파일은 오르내린다.
    expect(readUploadSource(realLocalFs, root, 'pub/a.txt', ceiling).data.toString('utf8')).toBe('hello')
    expect(planDownloadTarget(realLocalFs, root, 'pub/fresh.txt', ceiling).localResolved).toBe(
      path.join(root, 'pub', 'fresh.txt'),
    )
  })

  it('업로드 — 한 번 읽은 버퍼 · 그 sha256 · 풀린 경로를 돌려준다', () => {
    expect(readUploadSource(realLocalFs, root, 'pub/a.txt', ceiling)).toEqual({
      localResolved: path.join(root, 'pub', 'a.txt'),
      data: Buffer.from('hello'),
      sha256: sha256('hello'),
    })
  })

  /**
   * **버퍼는 제 바이트만 담는다** (최종 검토 m1). `Buffer.concat` 은 작은 결과를 Node 의 공유 풀(8 KiB)에서 잘라 주므로
   * `data.buffer` 가 남의 바이트를 담은 큰 ArrayBuffer 다(검토자 실측: byteOffset 8 · buffer.byteLength 8192). 표가 그
   * 버퍼를 그대로 어댑터에 넘기므로(불변조건 8 의 1-C 문장) 그 바깥이 섞일 자리를 처음부터 두지 않는다.
   */
  it('업로드 버퍼는 제 크기의 ArrayBuffer 를 혼자 쓴다 — 공유 풀의 조각이 아니다 (최종 검토 m1)', () => {
    for (const rel of ['pub/a.txt', 'pub/empty.txt']) {
      const { data } = readUploadSource(realLocalFs, root, rel, ceiling)
      expect(data.byteOffset, rel).toBe(0)
      expect(data.buffer.byteLength, rel).toBe(data.length)
    }
  })

  /**
   * **업로드 정체 규칙의 실 fs 증거** (최종 검토 m5). 페이크의 경주 시험과 같은 순간을 실 파일로 만든다 — 경로 판정은
   * `pub/a.txt` 로 끝났는데 `open` 이 천장의 파일을 연다. 실제 `fstat` 의 (dev, ino) 가 천장 집합에서 물려야 한다.
   */
  it.each([
    ['설정 디렉터리의 파일', (): string => path.join(cfg, 'config.json')],
    ['identityFile', (): string => path.join(root, 'keys', 'id_ed25519')],
  ])('실 fs — 경로 판정 뒤 open 이 %s 을 연다 → PATH_PROTECTED(연 파일) · read 0회 (최종 검토 m5)', (_label, swapped) => {
    const { fs: counted, c } = counting(realLocalFs)
    const source = path.join(root, 'pub', 'a.txt')
    const swapping: LocalFs = {
      ...counted,
      open: (p, flags) => counted.open(flags === 'r' && p === source ? swapped() : p, flags),
    }
    const e = rejection(() => readUploadSource(swapping, root, 'pub/a.txt', ceiling))
    expect(e.code).toBe('PATH_PROTECTED')
    expect(e.message).toContain('연 파일')
    expect(c.opened).toBe(1)
    expect(c.read).toBe(0)
    expect(c.closed).toBe(1)
  })

  it('빈 파일 업로드 — 0 바이트 버퍼와 빈 입력의 sha256 (검토 초점 1)', () => {
    const got = readUploadSource(realLocalFs, root, 'pub/empty.txt', ceiling)
    expect(got.data.length).toBe(0)
    expect(got.sha256).toBe(EMPTY_SHA256)
  })

  it('디렉터리 업로드 — open(r) 은 성공한다 · 거부는 fstat 의 isFile 이 한다 · read 0회', () => {
    const { fs, c } = counting(realLocalFs)
    expect(codeOf(() => readUploadSource(fs, root, 'pub/dir', ceiling))).toBe('TRANSFER_SOURCE_INVALID')
    // 디렉터리도 열린다(저자 실측 — Windows 도). EISDIR 을 기다리는 구현은 여기서 디렉터리 핸들로 읽기를 시작한다.
    expect(c.opened).toBe(1)
    expect(c.read).toBe(0)
    expect(c.closed).toBe(1)
  })

  /**
   * **FIFO 는 열기 전에 거부한다** (Task 3 검토 IMPORTANT 1). 막히는 `open(O_RDONLY)` 은 쓰는 쪽을 기다리고, 호출이 동기라
   * stdio MCP 서버 전체가 멈춘다 — 시간 상한 타이머도 돌지 못한다. `mkfifo` 는 권한이 필요 없다.
   *
   * ⚠ **이 시험은 mutant 의 사멸 근거가 아니다** — 막히면 vitest 의 시간 상한도 돌지 못한다. 사멸은 페이크(`open` 0회)와
   * `openFlagsFor` 단위 시험이 맡는다. 이 시험은 두 방어 중 하나만 남아 있어도 막히지 않는다: lstat 이 먼저 거부하거나,
   * O_NONBLOCK 이라 열기가 기다리지 않는다.
   */
  it.skipIf(process.platform === 'win32')('POSIX FIFO — 열지 않고 TRANSFER_SOURCE_INVALID', () => {
    execFileSync('mkfifo', [path.join(root, 'pub', 'pipe')])
    const { fs, c } = counting(realLocalFs)
    expect(codeOf(() => readUploadSource(fs, root, 'pub/pipe', ceiling))).toBe('TRANSFER_SOURCE_INVALID')
    expect(c.opened).toBe(0)
  })

  /**
   * `openFlagsFor` 가 제품 배선에 실제로 쓰이는지 — 막히지 않고 잰다. 리눅스 `/proc/self/fdinfo/<fd>` 의 `flags`(8진수)에 연
   * fd 의 상태 플래그가 나온다. 실측(node:22 컨테이너 · node v22.23.3): O_NONBLOCK 으로 열면 `02104000`, `'r'` 이면 `02100000`.
   */
  it.runIf(process.platform === 'linux')('realLocalFs.open(r) 은 O_NONBLOCK 으로 연다 — /proc/self/fdinfo 의 flags', () => {
    const fd = realLocalFs.open(path.join(root, 'pub', 'a.txt'), 'r')
    try {
      const line = readFileSync(`/proc/self/fdinfo/${String(fd)}`, 'utf8')
        .split('\n')
        .find((l) => l.startsWith('flags:'))
      expect(line).toBeDefined()
      const flags = Number.parseInt((line ?? '').slice('flags:'.length).trim(), 8)
      expect(flags & fsConstants.O_NONBLOCK).toBe(fsConstants.O_NONBLOCK)
    } finally {
      realLocalFs.close(fd)
    }
  })

  /** 원격에서 `0600` 이던 것이 로컬 umask 로 남에게 읽히면 안 된다(설계 §3-4). Windows 는 모드를 흉내만 내므로 넘긴 값도 본다. */
  it('내려받는 파일은 0600 으로 만든다 (B-199)', () => {
    const at = path.join(root, 'pub', 'private.bin')
    const opened = vi.spyOn(nodeFs, 'openSync')
    try {
      realLocalFs.close(realLocalFs.open(at, 'wx'))
      expect(opened).toHaveBeenCalledWith(at, 'wx', 0o600)
      if (process.platform !== 'win32') expect(statSync(at).mode & 0o777).toBe(0o600)
    } finally {
      opened.mockRestore()
      rmSync(at, { force: true })
    }
  })

  it('realLocalFs.fstat — dev · ino 는 bigint 다 (number 는 Windows 에서 정밀도를 잃는다 · 설계 §4-4)', () => {
    const fd = realLocalFs.open(path.join(root, 'pub', 'a.txt'), 'r')
    try {
      const st = realLocalFs.fstat(fd)
      expect(typeof st.ino).toBe('bigint')
      expect(typeof st.dev).toBe('bigint')
      expect(st.isFile).toBe(true)
    } finally {
      realLocalFs.close(fd)
    }
  })

  it('다운로드 — 있는 이름(파일 · 정션 · 하드 링크 · 매달린 링크)은 TRANSFER_TARGET_EXISTS', () => {
    for (const rel of ['pub/a.txt', 'link', 'pub/h.txt', 'pub/dangling']) {
      expect(codeOf(() => planDownloadTarget(realLocalFs, root, rel, ceiling))).toBe('TRANSFER_TARGET_EXISTS')
    }
  })

  it('다운로드 — 부모 디렉터리가 없으면 PATH_INVALID 이고 디렉터리를 만들지 않는다 (검토 초점 3)', () => {
    const e = rejection(() => planDownloadTarget(realLocalFs, root, 'pub/nope/new.txt', ceiling))
    expect(e.code).toBe('PATH_INVALID')
    expect(e.message).toContain('디렉터리는 만들지 않는다')
    expect(existsSync(path.join(root, 'pub', 'nope'))).toBe(false)
    // 부모가 있지만 파일이다 — 같은 코드 · 같은 말(이름 확인 실패의 문장이 아니다).
    const f = rejection(() => planDownloadTarget(realLocalFs, root, 'pub/a.txt/new.txt', ceiling))
    expect(f.code).toBe('PATH_INVALID')
    expect(f.message).toContain('디렉터리는 만들지 않는다')
  })

  it('다운로드 — 계획 · 쓰기가 새 파일 하나를 만들고 받은 바이트를 그대로 둔다', () => {
    const { localResolved } = planDownloadTarget(realLocalFs, root, 'pub/got.bin', ceiling)
    writeDownloadTarget(realLocalFs, localResolved, Buffer.from('remote bytes'), ceiling)
    expect(readFileSync(localResolved, 'utf8')).toBe('remote bytes')
  })

  it('다운로드 경주 — 계획 뒤에 생긴 이름은 wx 가 덮지 않는다 (TRANSFER_TARGET_EXISTS · 원래 내용 그대로)', () => {
    const { localResolved } = planDownloadTarget(realLocalFs, root, 'pub/late.txt', ceiling)
    writeFileSync(localResolved, 'theirs')
    expect(codeOf(() => writeDownloadTarget(realLocalFs, localResolved, Buffer.from('ours'), ceiling))).toBe(
      'TRANSFER_TARGET_EXISTS',
    )
    expect(readFileSync(localResolved, 'utf8')).toBe('theirs')
  })

  it('다운로드 경주 — 계획 뒤 대상 이름에 천장 안을 가리키는 매달린 링크를 끼워도 천장 안에 바이트가 쓰이지 않는다', () => {
    const { localResolved } = planDownloadTarget(realLocalFs, root, 'pub/swap.json', ceiling)
    const inCeiling = path.join(cfg, 'state', 'swap.json') // 아직 없는 상태 파일 자리
    linkTo(inCeiling, localResolved)
    const e = rejection(() => writeDownloadTarget(realLocalFs, localResolved, Buffer.from('BYTES'), ceiling))
    if (process.platform === 'win32') {
      // 저자 실측(Windows 11 · node v22.18.0): 매달린 정션 이름에 wx 를 하면 EEXIST 가 아니다 — 정션이 가리키는 자리에
      // **빈 디렉터리**가 생기고 fd 가 그것을 연다. 생성 뒤 정체 스캔이 그 inode 를 천장 트리에서 찾고, 찾은 이름이
      // 디렉터리라 rmdir 로 지운다(unlink 는 EPERM). 천장 안에 아무것도 남지 않는다 — 정션(모델이 고른 이름)은 그대로다.
      expect(e.code).toBe('PATH_PROTECTED')
      expect(e.detail).toEqual({ stage: 'local' })
      expect(existsSync(inCeiling)).toBe(false)
      expect(realLocalFs.lstat(localResolved).isSymbolicLink).toBe(true)
    } else {
      // POSIX: O_CREAT|O_EXCL 은 마지막 조각의 심볼릭 링크를 따르지 않는다 — EEXIST, 아무것도 생기지 않는다.
      expect(e.code).toBe('TRANSFER_TARGET_EXISTS')
      expect(existsSync(inCeiling)).toBe(false)
    }
  })

  it('walkCeiling — 진짜 디렉터리로는 내려가고 링크(정션 · 심볼릭)로는 내려가지 않는다 (lstat)', () => {
    // 실측 전제: 이 호스트의 lstat 이 그 링크를 링크로 본다 — Windows 정션도 isSymbolicLink = true · isDirectory = false.
    expect(realLocalFs.lstat(path.join(cfg2, 'pub-link'))).toMatchObject({ isSymbolicLink: true, isDirectory: false })
    const seen = [...walkCeiling(realLocalFs, cfg2).values()].flat()
    expect(seen).toContain(path.join(cfg2, 'nested', 'deep', 'x.json'))
    expect(seen).toContain(path.join(cfg2, 'pub-link'))
    expect(seen.filter((p) => p.startsWith(path.join(cfg2, 'pub-link') + path.sep))).toEqual([])
    // 그래서 그 링크 너머(루트의 보통 파일)는 천장이 아니다.
    const got = readUploadSource(realLocalFs, root, 'pub/a.txt', { configDir: cfg2, identityFiles: [], stateDirs: [], stateFiles: [], audit: undefined })
    expect(got.data.toString('utf8')).toBe('hello')
  })

  it('resolveLocalRoot — 실제 경로는 그대로 돌려준다 · 링크를 거치거나 없으면 CONFIG_INVALID', () => {
    expect(resolveLocalRoot(realLocalFs, root)).toBe(root)
    expect(codeOf(() => resolveLocalRoot(realLocalFs, path.join(base, 'root-link')))).toBe('CONFIG_INVALID')
    expect(codeOf(() => resolveLocalRoot(realLocalFs, path.join(base, 'no-root')))).toBe('CONFIG_INVALID')
  })

  it('없는 identityFile — 그 위 디렉터리가 링크여도(~/.ssh → dotfiles) 키 자리에 새 파일을 만들지 못한다', () => {
    // 다운로드의 목적지는 부모를 **푼** 경로다. 경로 규칙이 쓴 그대로(home/.ssh/…)만 보면 그것과 갈려 키 자리가 열린다.
    const c: Ceiling = { configDir: cfg, identityFiles: [path.join(home, '.ssh', 'id_ed25519')], stateDirs: [], stateFiles: [], audit: undefined } // 없다
    for (const rel of ['.ssh/id_ed25519', 'dotfiles/ssh/id_ed25519']) {
      const e = rejection(() => planDownloadTarget(realLocalFs, home, rel, c))
      expect(e.code).toBe('PATH_PROTECTED')
      expect(e.message).toContain('닿는다')
    }
    // 오탐 가드 — 같은 디렉터리의 다른 이름은 통과한다.
    expect(planDownloadTarget(realLocalFs, home, 'dotfiles/ssh/known_hosts', c).localResolved).toBe(
      path.join(home, 'dotfiles', 'ssh', 'known_hosts'),
    )
  })

  /**
   * **없는 identityFile 자리도 경주에 닫힌다** (최종 검토 I1 · 검토자 프로브 `probe-missing-key-race.mjs` 그대로). 계획은
   * `x/id_ed25519` 를 키 자리가 아니라고 본다(맞다). 그 뒤 `x` 를 `keys` 로 가는 링크로 바꾸면 `wx` 가 중간 조각을 따라가
   * 없는 키 자리에 파일을 만든다 — 고치기 전에는 거기에 받은 바이트가 그대로 쓰였다. 만든 뒤 그 자리들을 lstat 해 만든
   * 정체를 보면 쓰지 않는다. 지우지도 않는다 — 그 자리의 디렉터리는 경주한 쪽이 쥐고 있을 수 있다. 빈 키로는 인증이
   * 닫힌 쪽으로 실패한다(`resolveAuth`). 링크 종류는 플랫폼이 고른다(Windows 정션 · POSIX 심볼릭 링크).
   */
  it('없는 identityFile — 계획 뒤 중간 디렉터리를 키 디렉터리로 가는 링크로 바꿔도 키 자리에 바이트가 쓰이지 않는다 (최종 검토 I1)', () => {
    withTempTree('sentinel-keyrace-', (b) => {
      const r = path.join(b, 'root')
      const cfgDir = path.join(b, 'cfg')
      mkdirSync(path.join(r, 'keys'), { recursive: true })
      mkdirSync(path.join(r, 'x'))
      mkdirSync(cfgDir)
      const key = path.join(r, 'keys', 'id_ed25519') // 설정됐지만 없다
      const c: Ceiling = { configDir: cfgDir, identityFiles: [key], stateDirs: [], stateFiles: [], audit: undefined }
      const { localResolved } = planDownloadTarget(realLocalFs, r, 'x/id_ed25519', c)
      expect(localResolved).toBe(path.join(r, 'x', 'id_ed25519')) // 전제: 계획은 키 자리가 아니라고 본다
      renameSync(path.join(r, 'x'), path.join(r, 'x.old'))
      linkTo(path.join(r, 'keys'), path.join(r, 'x'))
      const { fs, c: n } = counting(realLocalFs)
      const e = rejection(() => writeDownloadTarget(fs, localResolved, Buffer.from('ATTACKER KEY'), c))
      expect(e.code).toBe('PATH_PROTECTED')
      expect(e.detail).toEqual({ stage: 'local', localLeft: key, operator: 'created-at-key' })
      expect(n.written).toBe(0)
      expect(n.opened).toBe(n.closed)
      expect(readFileSync(key).length).toBe(0) // 그 자리에 남은 것은 만든 채로 비어 있다
    })
  })

  /**
   * **매달린 키 링크** (Grok 라운드104 · 수정 재검토 Minor 2). 설정한 `identityFile` 이 대상 없는 링크면(Windows 정션 · POSIX
   * 심볼릭 링크 — 플랫폼이 고른다) 경로 규칙은 링크 자리만 막고 그 **대상 자리**는 막지 않았다. 계획이 통과하고 `wx` 가 그
   * 대상 자리에 받은 바이트를 썼다 — 경주 없이(두 플랫폼 다 · 수정 구현자 프로브 `f1-plant-probe.mjs`). 그 뒤 `resolveAuth`
   * (`readFileSync`)가 링크를 따라 그 바이트를 읽는 것은 리눅스에서 쟀고, win32 에서는 파일을 가리키는 정션을 따라 읽지 못한다
   * (ENOENT) — 정션에 대한 win32 의 거부는 보수적이다. 대상 자리를 판정할 수 없으므로 다운로드를 계획에서도 쓰기 직전에도
   * 거부한다. 업로드는 아무것도 만들지 않으므로 그대로다.
   */
  it('매달린 키 링크 — 그 대상 자리로의 다운로드는 계획도 쓰기도 PATH_PROTECTED · open 0회 · 업로드는 그대로 (라운드104)', () => {
    withTempTree('sentinel-dangkey-', (b) => {
      const r = path.join(b, 'root')
      const cfgDir = path.join(b, 'cfg')
      mkdirSync(path.join(r, 'keys'), { recursive: true })
      mkdirSync(path.join(r, 'plant'))
      mkdirSync(cfgDir)
      const key = path.join(r, 'keys', 'id_ed25519')
      const target = path.join(r, 'plant', 'id_ed25519') // 아직 없다 — 링크는 여기를 가리킨다
      linkTo(target, key)
      expect(realLocalFs.lstat(key).isSymbolicLink).toBe(true) // 전제: 키 자리는 링크다
      expect(() => realLocalFs.realpath(key)).toThrow() // 전제: 풀리지 않는다(대상이 없다)
      const c: Ceiling = { configDir: cfgDir, identityFiles: [key], stateDirs: [], stateFiles: [], audit: undefined }
      const { fs, c: n } = counting(realLocalFs)
      const plan = rejection(() => planDownloadTarget(fs, r, 'plant/id_ed25519', c))
      expect(plan.code).toBe('PATH_PROTECTED')
      expect(plan.message).toContain('천장을 판정할 수 없다')
      expect(plan.message).not.toContain(b)
      const write = rejection(() => writeDownloadTarget(fs, target, Buffer.from('ATTACKER KEY'), c))
      expect(write.code).toBe('PATH_PROTECTED')
      expect(write.detail).toEqual({ stage: 'local', operator: 'dangling-key' })
      expect(n.opened).toBe(0)
      expect(existsSync(target)).toBe(false)
      writeFileSync(path.join(r, 'a.txt'), 'hello')
      expect(readUploadSource(realLocalFs, r, 'a.txt', c).data.toString('utf8')).toBe('hello')
    })
  })

  /**
   * **(dev, ino) 가 유일하지 않은 파일시스템** (최종 검토 C1 · 검토자 프로브 `probe-m6.mjs` · `probe-m6-cascade.mjs` 그대로).
   * ino 0 을 보고하는 마운트(일부 네트워크 · FUSE)의 대역으로 모든 stat 의 ino 를 0 으로 바꾼다. 고치기 전에는 **보통
   * 다운로드 한 번**이 생성 뒤 스캔에서 아무 천장 항목을 "찾아" 지웠고(감사 체인이 사라졌다), "다른 이름을 고르라" 에 따라
   * 여섯 번 다시 부르면 설정 트리가 통째로 사라졌다. 이제 정체가 트리에서 두 번 보이면 어느 것도 지우지 않는다.
   */
  it('실 fs — 모든 ino 가 0 인 파일시스템에서 보통 다운로드를 여섯 번 해도 설정 트리가 그대로다 (최종 검토 C1)', () => {
    withTempTree('sentinel-ino0-', (b) => {
      const r = path.join(b, 'root')
      const cfgDir = path.join(b, 'cfg')
      mkdirSync(path.join(r, 'sub'), { recursive: true })
      mkdirSync(path.join(cfgDir, 'state', 'audit'), { recursive: true })
      const files: [string, string][] = [
        [path.join(cfgDir, 'config.json'), '{"real":"config"}'],
        [path.join(cfgDir, 'state', 'local.json'), '[{"trusted":"key"}]'],
        [path.join(cfgDir, 'state', 'audit', 'local.jsonl'), '{"seq":1}\n'],
        [path.join(cfgDir, 'state', 'audit', 'local.anchor.json'), ''], // 빈 파일 — 크기로는 가를 수 없다
      ]
      for (const [f, text] of files) writeFileSync(f, text)
      const zero = (st: LocalStat): LocalStat => ({ ...st, ino: 0n })
      const ino0: LocalFs = {
        ...realLocalFs,
        lstat: (p) => zero(realLocalFs.lstat(p)),
        statOpenDir: (p) => zero(realLocalFs.statOpenDir(p)),
        fstat: (fd) => zero(realLocalFs.fstat(fd)),
      }
      const c: Ceiling = { configDir: cfgDir, identityFiles: [], stateDirs: [], stateFiles: [], audit: undefined }
      for (let i = 1; i <= 6; i += 1) {
        const { localResolved } = planDownloadTarget(ino0, r, `sub/try${String(i)}.txt`, c)
        const e = rejection(() => writeDownloadTarget(ino0, localResolved, Buffer.from('x'), c))
        expect(e.code).toBe('PATH_PROTECTED')
        expect(e.detail).toEqual({ stage: 'local', localLeft: localResolved, operator: 'created-unjudged' })
        expect(e.message).not.toContain('다른 이름을 고르라')
        expect(readFileSync(localResolved).length).toBe(0)
      }
      for (const [f, text] of files) expect(readFileSync(f, 'utf8'), f).toBe(text)
      expect(existsSync(path.join(cfgDir, 'state', 'audit'))).toBe(true)
    })
  })

  it('거부 문장에 파일시스템 경로를 싣지 않는다 — 풀린 경로는 링크가 어디를 가리키는지 드러낸다', () => {
    const messages = [
      () => readUploadSource(realLocalFs, root, 'link/a.txt', ceiling),
      () => planDownloadTarget(realLocalFs, root, 'link/new.txt', ceiling),
      () => readUploadSource(realLocalFs, root, 'pub/h.txt', ceiling),
      () => readUploadSource(realLocalFs, root, 'pub/dir', ceiling),
      () => readUploadSource(realLocalFs, root, 'pub/missing.txt', ceiling),
      () => readUploadSource(realLocalFs, root, 'cfg/config.json', ceiling),
      () => planDownloadTarget(realLocalFs, root, 'pub/a.txt', ceiling),
      () => planDownloadTarget(realLocalFs, root, 'pub/nope/new.txt', ceiling),
      () => resolveLocalRoot(realLocalFs, path.join(base, 'root-link')),
      () => resolveLocalRoot(realLocalFs, path.join(base, 'no-root')),
      () => readUploadSource(realLocalFs, root, 'pub/a.txt', { configDir: path.join(base, 'no-cfg'), identityFiles: [], stateDirs: [], stateFiles: [], audit: undefined }),
    ].map((fn) => rejection(fn).message)
    expect(messages).toHaveLength(11)
    for (const m of messages) expect(m).not.toContain(base)
  })
})

/** 페이크 세계 — posix 문법. 경로는 메모리 안에만 있다(디스크에 닿지 않는다). 설정 디렉터리와 키는 루트 밖이다. */
const ROOT = '/w/root'
const CFG = '/w/cfg'
const KEY = '/w/keys/id_ed25519'
const CEILING: Ceiling = { configDir: CFG, identityFiles: [KEY], stateDirs: [], stateFiles: [], audit: undefined }
const NO_KEYS: Ceiling = { configDir: CFG, identityFiles: [], stateDirs: [], stateFiles: [], audit: undefined }

const fakeWorld = (): FakeLocalFs => {
  const fs = createFakeLocalFs('posix')
  fs.file(`${CFG}/config.json`, '{}')
  fs.file(`${CFG}/state/local.json`, '[]')
  fs.file(`${CFG}/state/audit/local.jsonl`, '')
  fs.file(`${CFG}/nested/x`, 'nested')
  fs.file(`${CFG}/state/audit/archive/y`, 'archived')
  fs.file(KEY, 'PRIVATE')
  fs.file(`${ROOT}/a.txt`, 'hello')
  fs.mkdir(`${ROOT}/sub`)
  return fs
}

describe('페이크 — 경로 판정 뒤의 경주: 연 fd 의 정체가 천장을 지킨다 (설계 §4-4 · 라운드102 LC-1)', () => {
  it('통제군 — 바꿔치기가 없으면 루트의 보통 파일은 올라간다', () => {
    const fs = fakeWorld()
    expect(readUploadSource(fs, ROOT, 'a.txt', CEILING).data.toString('utf8')).toBe('hello')
    expect(fs.openFds()).toBe(0)
  })

  it.each([
    ['identityFile', KEY],
    ['설정 디렉터리 중첩 nested/x', `${CFG}/nested/x`],
    ['감사 아카이브 state/audit/archive/y', `${CFG}/state/audit/archive/y`],
  ])('경로는 root/a.txt 인데 open 이 %s 의 inode 를 연다 → PATH_PROTECTED · read 0회', (_label, swapped) => {
    const fs = fakeWorld()
    fs.hooks.onOpen = (p, flags) => (flags === 'r' && p === `${ROOT}/a.txt` ? swapped : undefined)
    const e = rejection(() => readUploadSource(fs, ROOT, 'a.txt', CEILING))
    expect(e.code).toBe('PATH_PROTECTED')
    expect(e.message).toContain('연 파일')
    expect(fs.calls.read).toBe(0)
    expect(fs.openFds()).toBe(0)
  })

  it('하드 링크 — 루트 안 이름이 루트 밖 파일과 inode 를 나누면 nlink 2 로 거부한다', () => {
    const fs = fakeWorld()
    fs.file('/w/outside/secret', 'outside')
    fs.hardlink('/w/outside/secret', `${ROOT}/innocent.txt`)
    const e = rejection(() => readUploadSource(fs, ROOT, 'innocent.txt', CEILING))
    expect(e.code).toBe('TRANSFER_SOURCE_INVALID')
    expect(e.message).toContain('nlink')
    expect(fs.calls.read).toBe(0)
  })

  /**
   * 실 fs 의 디렉터리 업로드 시험은 **리눅스에서 이 판정을 지키지 못한다** — 리눅스 디렉터리는 nlink ≥ 2 라 nlink 판정이
   * 대신 막는다. 실측(node:22 컨테이너 · node v22.23.3): isFile 판정을 지운 mutant 가 그 시험을 통과했다(Windows 에서는
   * 디렉터리 nlink 가 1 이라 죽었다). CI 는 리눅스이므로 nlink 1 인 디렉터리로 플랫폼과 무관하게 잰다.
   */
  it('디렉터리를 연 fd — nlink 가 1 이어도(Windows 의 디렉터리처럼) isFile 이 거부한다 · read 0회', () => {
    const fs = fakeWorld()
    expect(fs.lstat(`${ROOT}/sub`).nlink).toBe(1n) // 전제: nlink 판정이 대신 막아 주지 않는다
    expect(codeOf(() => readUploadSource(fs, ROOT, 'sub', CEILING))).toBe('TRANSFER_SOURCE_INVALID')
    expect(fs.calls.read).toBe(0)
    expect(fs.openFds()).toBe(0)
  })

  /**
   * **특수 파일은 열기 전에 거부한다** (Task 3 검토 IMPORTANT 1). POSIX 에서 FIFO 를 막히는 `open` 으로 열면 쓰는 쪽을 기다리며
   * 동기 호출이 서버 전체를 멈춘다. 그래서 판정은 `open` 이 **불리지 않았다**로 본다 — 거부 코드만 보면 `fstat` 의 isFile 이
   * 같은 코드를 내서 이 판정을 지운 mutant 가 산다.
   */
  it('FIFO(특수 파일) — open 을 부르기 전에 TRANSFER_SOURCE_INVALID · open 0회 · read 0회', () => {
    const fs = fakeWorld()
    fs.fifo(`${ROOT}/pipe`)
    expect(codeOf(() => readUploadSource(fs, ROOT, 'pipe', CEILING))).toBe('TRANSFER_SOURCE_INVALID')
    expect(fs.calls.open).toEqual([])
    expect(fs.calls.read).toBe(0)
  })

  it('열기 전 lstat 이 실패하면(판정 뒤 사라짐) TRANSFER_SOURCE_INVALID · open 0회', () => {
    const fs = fakeWorld()
    fs.hooks.fail = { lstat: { code: 'ENOENT', path: `${ROOT}/a.txt` } }
    expect(codeOf(() => readUploadSource(fs, ROOT, 'a.txt', CEILING))).toBe('TRANSFER_SOURCE_INVALID')
    expect(fs.calls.open).toEqual([])
  })

  it('fstat · read 가 실패하면 TRANSFER_SOURCE_INVALID · fd 는 닫힌다', () => {
    for (const fail of [{ fstat: 'EIO' }, { read: 'EIO' }]) {
      const fs = fakeWorld()
      fs.hooks.fail = fail
      expect(codeOf(() => readUploadSource(fs, ROOT, 'a.txt', CEILING))).toBe('TRANSFER_SOURCE_INVALID')
      expect(fs.openFds()).toBe(0)
    }
  })

  it('읽기 전용 fd 의 close 실패는 읽은 버퍼를 바꾸지 않는다 — 그 버퍼를 돌려준다', () => {
    const fs = fakeWorld()
    fs.hooks.fail = { close: 'EIO' }
    expect(readUploadSource(fs, ROOT, 'a.txt', CEILING).data.toString('utf8')).toBe('hello')
    expect(fs.openFds()).toBe(0)
  })
})

describe('페이크 — 다운로드 생성 뒤의 정체 스캔 (설계 §3-4 · 라운드102 LC-2)', () => {
  const NEW_IN_CEILING = `${CFG}/state/audit/archive/new`

  it('wx 로 만든 inode 가 천장 트리 깊은 곳에서 보이면 찾은 경로를 정확히 한 번 지우고 PATH_PROTECTED · write 0회', () => {
    const fs = fakeWorld()
    const { localResolved } = planDownloadTarget(fs, ROOT, 'sub/new', CEILING)
    expect(localResolved).toBe(`${ROOT}/sub/new`)
    fs.hooks.onOpen = (_p, flags) => (flags === 'wx' ? NEW_IN_CEILING : undefined)
    const e = rejection(() => writeDownloadTarget(fs, localResolved, Buffer.from('DATA'), CEILING))
    expect(e.code).toBe('PATH_PROTECTED')
    expect(e.detail).toEqual({ stage: 'local' })
    expect(fs.calls.unlink).toEqual([NEW_IN_CEILING]) // 찾은 경로로 정확히 한 번 · 대상 경로로는 0번
    expect(fs.calls.rmdir).toEqual([]) // 찾은 것이 파일이면 unlink 다
    expect(fs.calls.write).toBe(0)
    expect(fs.exists(NEW_IN_CEILING)).toBe(false)
    expect(fs.openFds()).toBe(0)
    expect(e.message).not.toContain('/w/')
  })

  it('찾은 이름을 지우지 못하면 그 이름을 localLeft 로 남긴다 — 빈 파일이고 운영자가 지운다', () => {
    const fs = fakeWorld()
    const { localResolved } = planDownloadTarget(fs, ROOT, 'sub/new', CEILING)
    fs.hooks.onOpen = (_p, flags) => (flags === 'wx' ? NEW_IN_CEILING : undefined)
    fs.hooks.fail = { unlink: 'EPERM' }
    const e = rejection(() => writeDownloadTarget(fs, localResolved, Buffer.from('DATA'), CEILING))
    expect(e.code).toBe('PATH_PROTECTED')
    expect(e.detail).toEqual({ stage: 'local', localLeft: NEW_IN_CEILING, operator: 'created-left' })
    expect(e.message).toContain('운영자')
    expect(fs.calls.write).toBe(0)
    expect(fs.contentOf(NEW_IN_CEILING).length).toBe(0)
    expect(fs.openFds()).toBe(0)
  })

  it('매달린 정션의 대역 — wx 가 천장 안에 빈 디렉터리를 만들면 찾은 경로를 rmdir 로 정확히 한 번 지우고 PATH_PROTECTED · write 0회', () => {
    const fs = fakeWorld()
    const { localResolved } = planDownloadTarget(fs, ROOT, 'sub/new', CEILING)
    const dirInCeiling = `${CFG}/state/trust.json`
    fs.hooks.onOpen = (_p, flags) => (flags === 'wx' ? { path: dirInCeiling, as: 'dir' } : undefined)
    const e = rejection(() => writeDownloadTarget(fs, localResolved, Buffer.from('DATA'), CEILING))
    expect(e.code).toBe('PATH_PROTECTED')
    expect(e.detail).toEqual({ stage: 'local' }) // 지웠다 — localLeft 없음
    expect(fs.calls.rmdir).toEqual([dirInCeiling]) // 찾은 경로로 정확히 한 번 · 대상 이름으로는 0번
    expect(fs.calls.unlink).toEqual([]) // 디렉터리는 unlink 로 지워지지 않는다
    expect(fs.calls.write).toBe(0)
    expect(fs.exists(dirInCeiling)).toBe(false)
    expect(fs.openFds()).toBe(0)
  })

  it('찾은 디렉터리를 지우지 못하면 그 이름을 localLeft 로 남긴다 — 운영자가 지운다', () => {
    const fs = fakeWorld()
    const { localResolved } = planDownloadTarget(fs, ROOT, 'sub/new', CEILING)
    const dirInCeiling = `${CFG}/state/trust.json`
    fs.hooks.onOpen = (_p, flags) => (flags === 'wx' ? { path: dirInCeiling, as: 'dir' } : undefined)
    fs.hooks.fail = { rmdir: 'EBUSY' }
    const e = rejection(() => writeDownloadTarget(fs, localResolved, Buffer.from('DATA'), CEILING))
    expect(e.code).toBe('PATH_PROTECTED')
    expect(e.detail).toEqual({ stage: 'local', localLeft: dirInCeiling, operator: 'created-left' })
    expect(e.message).toContain('운영자')
    expect(fs.calls.rmdir).toEqual([dirInCeiling])
    expect(fs.calls.unlink).toEqual([])
    expect(fs.calls.write).toBe(0)
    expect(fs.openFds()).toBe(0)
  })

  it('천장 밖에 일반 파일이 아닌 것이 만들어지면 쓰지 않는다 — TRANSFER_FAILED · localLeft 는 대상 이름', () => {
    const fs = fakeWorld()
    const { localResolved } = planDownloadTarget(fs, ROOT, 'sub/new', CEILING)
    fs.hooks.onOpen = (_p, flags) => (flags === 'wx' ? { path: '/w/elsewhere', as: 'dir' } : undefined)
    const e = rejection(() => writeDownloadTarget(fs, localResolved, Buffer.from('DATA'), CEILING))
    expect(e.code).toBe('TRANSFER_FAILED')
    expect(e.detail).toEqual({ stage: 'local', localLeft: localResolved })
    expect(fs.calls.write).toBe(0)
    expect(fs.calls.unlink).toEqual([])
    expect(fs.openFds()).toBe(0)
  })
})

/**
 * 만든 fd 의 `fstat` 이 `victim` 의 정체를 보고하게 한다 — (dev, ino) 가 유일하지 않은 파일시스템의 대역이다(ino 0 을
 * 보고하는 마운트 · 유일하지 않은 id 를 주는 ReFS · Dev Drive). 그 밖의 호출은 그대로 지난다.
 */
const createdReportsAs = (base: FakeLocalFs, victim: string): LocalFs => {
  const { dev, ino } = base.lstat(victim)
  let createdFd: number | undefined
  return {
    ...base,
    open: (p, flags) => {
      const fd = base.open(p, flags)
      if (flags === 'wx') createdFd = fd
      return fd
    },
    fstat: (fd) => (fd === createdFd ? { ...base.fstat(fd), dev, ino } : base.fstat(fd)),
  }
}

/**
 * **찾은 이름은 확인한 뒤에만 지운다** (최종 검토 C1 · 컨트롤러 판정). 정체 집합은 `(dev, ino)` 가 유일하다는 전제에 선다 —
 * 그 전제가 깨진 파일시스템에서 "찾은 이름" 은 **아무 천장 항목**이다. 그래서 지우기 전에 넷을 본다: 찾은 이름이 하나뿐이다 ·
 * 그 이름의 lstat 이 만든 정체를 지닌다 · 만든 것과 종류가 같다 · 파일이면 비어 있다. 하나라도 어긋나면 아무것도 지우지
 * 않고 "판정할 수 없다" 로 끝낸다 — `localLeft` 는 만든 **대상** 이름이다(확인하지 않은 찾은 이름이 아니다).
 *
 * 각 시험은 **한 조건만** 피해자를 구하도록 짰다 — 조건 하나를 지운 mutant 가 그 시험에서 죽는다.
 */
describe('페이크 — 생성 뒤 스캔은 찾은 이름을 확인한 뒤에만 지운다 (최종 검토 C1)', () => {
  const plan = (fs: LocalFs): string => planDownloadTarget(fs, ROOT, 'sub/new', CEILING).localResolved

  const expectNothingRemoved = (fs: FakeLocalFs, e: SentinelError, target: string): void => {
    expect(e.code).toBe('PATH_PROTECTED')
    expect(e.detail).toEqual({ stage: 'local', localLeft: target, operator: 'created-unjudged' })
    expect(e.message).toContain('판정할 수 없다')
    expect(e.message).not.toContain('다른 이름을 고르라')
    expect(fs.calls.unlink).toEqual([])
    expect(fs.calls.rmdir).toEqual([])
    expect(fs.calls.write).toBe(0)
    expect(fs.openFds()).toBe(0)
  }

  it('크기 — 만든 fd 가 비어 있지 않은 천장 파일의 정체를 보고하면 그 파일을 지우지 않는다 · 바이트 그대로', () => {
    const fs = fakeWorld()
    const target = plan(fs)
    const victim = `${CFG}/state/local.json` // 신뢰 저장소의 대역 — '[]'
    const e = rejection(() => writeDownloadTarget(createdReportsAs(fs, victim), target, Buffer.from('DATA'), CEILING))
    expectNothingRemoved(fs, e, target)
    expect(fs.contentOf(victim).toString('utf8')).toBe('[]')
    expect(fs.contentOf(target).length).toBe(0) // 만든 이름은 비어 있다
  })

  it('종류 — 만든 파일이 천장의 빈 디렉터리 정체를 보고하면 그 디렉터리를 지우지 않는다', () => {
    const fs = fakeWorld()
    fs.mkdir(`${CFG}/state/spool`) // 빈 디렉터리 — 크기(0)로는 가를 수 없다
    const target = plan(fs)
    const e = rejection(() =>
      writeDownloadTarget(createdReportsAs(fs, `${CFG}/state/spool`), target, Buffer.from('DATA'), CEILING),
    )
    expectNothingRemoved(fs, e, target)
    expect(fs.exists(`${CFG}/state/spool`)).toBe(true)
  })

  it('정체 — 걸은 뒤 지우기 전에 찾은 이름의 정체가 바뀌면 지우지 않는다 (걷기의 기억이 아니라 지금의 이름을 본다)', () => {
    const fs = fakeWorld()
    const target = plan(fs)
    const victim = `${CFG}/state/audit/local.jsonl` // 빈 파일 — 크기 · 종류로는 가를 수 없다
    const base = createdReportsAs(fs, victim)
    let seen = 0
    const unstable: LocalFs = {
      ...base,
      lstat: (p) => {
        const st = base.lstat(p)
        if (p !== victim) return st
        seen += 1
        return seen === 1 ? st : { ...st, ino: st.ino + 1_000n } // 걷기가 본 것만 같은 정체다
      },
    }
    const e = rejection(() => writeDownloadTarget(unstable, target, Buffer.from('DATA'), CEILING))
    expectNothingRemoved(fs, e, target)
    expect(seen).toBe(2) // 전제: 걷기 한 번 · 지우기 전 확인 한 번
    expect(fs.exists(victim)).toBe(true)
  })

  it('확인 — 지우기 전에 찾은 이름을 읽지 못하면 지우지 않는다 (확인하지 못한 것은 확인된 것이 아니다)', () => {
    const fs = fakeWorld()
    const target = plan(fs)
    const victim = `${CFG}/state/audit/local.jsonl`
    const base = createdReportsAs(fs, victim)
    let seen = 0
    const flaky: LocalFs = {
      ...base,
      lstat: (p) => {
        if (p === victim && ++seen > 1) throw Object.assign(new Error('EIO'), { code: 'EIO' })
        return base.lstat(p)
      },
    }
    const e = rejection(() => writeDownloadTarget(flaky, target, Buffer.from('DATA'), CEILING))
    expectNothingRemoved(fs, e, target)
    expect(seen).toBe(2)
    expect(fs.exists(victim)).toBe(true)
  })

  it('하나뿐 — 정체가 트리에서 두 번 보이면(ino 0 을 보고하는 마운트) 어느 것도 지우지 않고, 다시 불러도 번지지 않는다', () => {
    // 천장 트리에는 빈 파일 둘만 있다 — 어느 쪽을 골라도 정체 · 종류 · 크기가 맞으므로 "하나뿐" 만이 둘을 구한다.
    const fs = createFakeLocalFs('posix')
    fs.file(`${CFG}/a.lock`, '')
    fs.file(`${CFG}/b.lock`, '')
    fs.mkdir(`${ROOT}/sub`)
    const ino0: LocalFs = {
      ...fs,
      lstat: (p) => ({ ...fs.lstat(p), ino: 0n }),
      fstat: (fd) => ({ ...fs.fstat(fd), ino: 0n }),
      statOpenDir: (p) => ({ ...fs.statOpenDir(p), ino: 0n }),
    }
    for (const name of ['one', 'two']) {
      const target = planDownloadTarget(ino0, ROOT, `sub/${name}`, NO_KEYS).localResolved
      const e = rejection(() => writeDownloadTarget(ino0, target, Buffer.from('DATA'), NO_KEYS))
      expectNothingRemoved(fs, e, target)
    }
    expect(fs.exists(`${CFG}/a.lock`)).toBe(true)
    expect(fs.exists(`${CFG}/b.lock`)).toBe(true)
  })

  it('walkCeiling 은 한 정체의 이름을 전부 돌려준다 — 트리 안의 하드 링크는 이름이 둘이다', () => {
    const fs = fakeWorld()
    fs.hardlink(`${CFG}/config.json`, `${CFG}/nested/config-copy.json`)
    const { dev, ino } = fs.lstat(`${CFG}/config.json`)
    const names = walkCeiling(fs, CFG).get(`${String(dev)}:${String(ino)}`)
    expect([...(names ?? [])].sort()).toEqual([`${CFG}/config.json`, `${CFG}/nested/config-copy.json`])
  })
})

describe('페이크 — 걷는 동안 항목이 사라진다 (B-172)', () => {
  /** `readdir` 와 `lstat` 사이에 다른 서버가 임시 앵커를 진짜 이름으로 바꾼 모양. */
  const vanishing = (times: number): FakeLocalFs => {
    const fs = fakeWorld()
    const readdir = fs.readdir.bind(fs)
    let left = times
    return Object.assign(Object.create(fs) as FakeLocalFs, {
      readdir: (d: string) => (d === CFG && left-- > 0 ? [...readdir(d), 'gone.tmp'] : readdir(d)),
    })
  }

  it('처음부터 다시 걸어 전부 담는다 — 사라진 것을 건너뛰면 그 순간 바뀐 이름을 놓친다', () => {
    expect([...walkCeiling(vanishing(2), CFG).values()]).toEqual([...walkCeiling(fakeWorld(), CFG).values()])
  })

  it('계속 흔들리면 거부한다', () => {
    expect(rejection(() => walkCeiling(vanishing(1000), CFG)).code).toBe('PATH_PROTECTED')
  })

  it('사라진 것이 아닌 실패는 다시 걷지 않고 거부한다', () => {
    const fs = fakeWorld()
    let walks = 0
    const bad = Object.assign(Object.create(fs) as FakeLocalFs, {
      lstat: () => {
        walks += 1
        throw Object.assign(new Error('no'), { code: 'EACCES' })
      },
    })
    expect(rejection(() => walkCeiling(bad, CFG)).code).toBe('PATH_PROTECTED')
    expect(walks).toBe(1)
  })
})

describe('페이크 — 천장 트리 항목 상한 (설계 §10 · CEILING_MAX_ENTRIES)', () => {
  /**
   * 설정 디렉터리 트리에 항목을 정확히 `n` 개 둔다 — 디렉터리 둘(`state` · `state/audit`)도 항목이다. 파일이 전부 중첩
   * 디렉터리에 있어서 직속 항목만 세는 구현은 1 을 센다.
   */
  const withEntries = (n: number): FakeLocalFs => {
    const fs = createFakeLocalFs('posix')
    fs.mkdir(`${CFG}/state/audit`)
    for (let i = 0; i < n - 2; i += 1) fs.file(`${CFG}/state/audit/f${String(i)}`)
    fs.file(`${ROOT}/a.txt`, 'hello')
    fs.mkdir(`${ROOT}/sub`)
    return fs
  }

  it(`${String(CEILING_MAX_ENTRIES)} 항목은 통과한다 (경계)`, () => {
    const fs = withEntries(CEILING_MAX_ENTRIES)
    expect(walkCeiling(fs, CFG).size).toBe(CEILING_MAX_ENTRIES) // 디렉터리도 정체 집합에 든다
    expect(() => readUploadSource(fs, ROOT, 'a.txt', NO_KEYS)).not.toThrow()
    expect(() => planDownloadTarget(fs, ROOT, 'sub/new', NO_KEYS)).not.toThrow()
  })

  it(`${String(CEILING_MAX_ENTRIES + 1)} 항목이면 업로드와 다운로드 계획 모두 PATH_PROTECTED — 운영자에게 전용 디렉터리를 말한다`, () => {
    const fs = withEntries(CEILING_MAX_ENTRIES + 1)
    for (const fn of [() => readUploadSource(fs, ROOT, 'a.txt', NO_KEYS), () => planDownloadTarget(fs, ROOT, 'sub/new', NO_KEYS)]) {
      const e = rejection(fn)
      expect(e.code).toBe('PATH_PROTECTED')
      expect(e.message).toContain('전용 디렉터리')
    }
    expect(fs.calls.open).toEqual([]) // 크게 실패한다 — 열기 전에, 승인 전에
  })
})

describe('페이크 — (dev, ino) 는 bigint 로만 비교한다 (설계 §4-4 실측)', () => {
  it('number 로는 같고 bigint 로는 다른 ino — 천장 파일 a 와 올릴 파일 b 는 다른 파일이다', () => {
    const a = 9_007_199_254_740_992n
    const b = 9_007_199_254_740_993n
    expect(Number(a)).toBe(Number(b)) // 전제: number 로는 같다
    const fs = createFakeLocalFs('posix')
    fs.file(`${CFG}/big`, 'ceiling', { ino: a })
    fs.file(`${ROOT}/ok.txt`, 'payload', { ino: b }) // 같은 dev
    expect(() => readUploadSource(fs, ROOT, 'ok.txt', NO_KEYS)).not.toThrow()
  })

  it('identityFile 의 정체도 bigint 다 — 키 ino = a, 올릴 파일 ino = a + 1 은 통과', () => {
    const a = 9_007_199_254_740_992n
    const fs = createFakeLocalFs('posix')
    fs.mkdir(CFG)
    fs.file(KEY, 'PRIVATE', { ino: a })
    fs.file(`${ROOT}/ok.txt`, 'payload', { ino: a + 1n })
    expect(() => readUploadSource(fs, ROOT, 'ok.txt', CEILING)).not.toThrow()
  })

  it('ino 가 같아도 dev 가 다르면 다른 파일이다 — 정체는 (dev, ino) 쌍이다', () => {
    const fs = createFakeLocalFs('posix')
    fs.file(`${CFG}/same`, 'ceiling', { ino: 77n, dev: 1n })
    fs.file(`${ROOT}/other-volume.txt`, 'payload', { ino: 77n, dev: 2n })
    expect(() => readUploadSource(fs, ROOT, 'other-volume.txt', NO_KEYS)).not.toThrow()
  })
})

describe('페이크 — 크기 상한 MAX_TRANSFER_BYTES (설계 §3-2 · §12-8)', () => {
  const sized = (name: string, content: string | number, size?: bigint): FakeLocalFs => {
    const fs = createFakeLocalFs('posix')
    fs.mkdir(CFG)
    fs.file(`${ROOT}/${name}`, content, size === undefined ? {} : { size })
    return fs
  }

  it('fstat.size = 67_108_865n → 읽기 전에 TRANSFER_TOO_LARGE · read 0회', () => {
    expect(67_108_865n).toBe(BigInt(MAX_TRANSFER_BYTES) + 1n)
    const fs = sized('big.bin', 'x', 67_108_865n)
    expect(codeOf(() => readUploadSource(fs, ROOT, 'big.bin', NO_KEYS))).toBe('TRANSFER_TOO_LARGE')
    expect(fs.calls.read).toBe(0)
  })

  it('fstat 은 10 바이트라는데 읽는 동안 자란다 — 상한 + 1 에서 멈추고 TRANSFER_TOO_LARGE', () => {
    const fs = sized('grow.bin', MAX_TRANSFER_BYTES + 4_096, 10n)
    expect(codeOf(() => readUploadSource(fs, ROOT, 'grow.bin', NO_KEYS))).toBe('TRANSFER_TOO_LARGE')
    expect(fs.served()).toBe(MAX_TRANSFER_BYTES + 1) // 끝까지 따라가지 않는다
    expect(fs.openFds()).toBe(0)
  })

  it('정확히 상한이면 올라간다 (경계)', () => {
    const fs = sized('cap.bin', MAX_TRANSFER_BYTES)
    expect(readUploadSource(fs, ROOT, 'cap.bin', NO_KEYS).data.length).toBe(MAX_TRANSFER_BYTES)
  })
})

describe('페이크 — resolveLocalRoot: 루트는 전송 시점에 링크를 거치지 않는다 (설계 §4-3 · 계획이 정한 것 2)', () => {
  it('posix — 링크면 CONFIG_INVALID · 없으면 CONFIG_INVALID · 실제 경로면 그 값', () => {
    const fs = createFakeLocalFs('posix')
    fs.mkdir('/data/w')
    fs.symlink('/w', '/data/w')
    fs.mkdir('/plain')
    const e = rejection(() => resolveLocalRoot(fs, '/w'))
    expect(e.code).toBe('CONFIG_INVALID')
    expect(e.message).toContain('실제 경로를 적으라')
    expect(codeOf(() => resolveLocalRoot(fs, '/nope'))).toBe('CONFIG_INVALID')
    expect(resolveLocalRoot(fs, '/plain')).toBe('/plain')
  })

  it('win32 — 설정 C:/w 를 realpath 가 구분자만 · 대소문자만 다르게 풀면 통과한다 · 다른 드라이브면 CONFIG_INVALID', () => {
    const lower = createFakeLocalFs('win32')
    lower.mkdir('C:/w')
    expect(resolveLocalRoot(lower, 'C:/w')).toBe(path.win32.normalize('C:/w'))
    const upper = createFakeLocalFs('win32')
    upper.mkdir('C:/W')
    expect(resolveLocalRoot(upper, 'C:/w')).toBe(path.win32.normalize('C:/W'))
    const junction = createFakeLocalFs('win32')
    junction.mkdir('D:/w')
    junction.symlink('C:/w', 'D:/w')
    expect(codeOf(() => resolveLocalRoot(junction, 'C:/w'))).toBe('CONFIG_INVALID')
  })
})

describe('페이크 — 다운로드를 만든 뒤의 실패는 이름으로 지우지 않는다 (설계 §3-4 · §12-9)', () => {
  const plan = (fs: FakeLocalFs): string => planDownloadTarget(fs, ROOT, 'sub/new', CEILING).localResolved

  it('쓰기 도중 실패 → ftruncate(fd, 0) · close · localLeft = 대상 · unlink 0회 · 남은 파일은 비었다', () => {
    const fs = fakeWorld()
    const target = plan(fs)
    fs.hooks.writeBudget = 4 // 넷을 받고 ENOSPC — 쓰다 만 파일
    const e = rejection(() => writeDownloadTarget(fs, target, Buffer.from('0123456789'), CEILING))
    expect(e.code).toBe('TRANSFER_FAILED')
    expect(e.detail).toEqual({ stage: 'local', localLeft: target })
    expect(fs.calls.ftruncate.map((c) => c.len)).toEqual([0])
    expect(fs.calls.unlink).toEqual([])
    expect(fs.contentOf(target).length).toBe(0)
    expect(fs.openFds()).toBe(0)
    expect(e.message).not.toContain('/w/')
  })

  it('비우지도 못하면 그렇게 말한다 — 빈 파일이라고 주장하지 않는다', () => {
    const fs = fakeWorld()
    const target = plan(fs)
    fs.hooks.writeBudget = 4
    fs.hooks.fail = { ftruncate: 'EIO' }
    const e = rejection(() => writeDownloadTarget(fs, target, Buffer.from('0123456789'), CEILING))
    expect(e.code).toBe('TRANSFER_FAILED')
    expect(e.detail).toEqual({ stage: 'local', localLeft: target })
    expect(e.message).toContain('비우지 못')
    expect(fs.contentOf(target).toString('utf8')).toBe('0123')
    expect(fs.calls.unlink).toEqual([])
    expect(fs.openFds()).toBe(0)
  })

  it('다 쓴 뒤 close 가 실패하면 TRANSFER_FAILED · localLeft — 다시 닫거나 자르지 않는다', () => {
    const fs = fakeWorld()
    const target = plan(fs)
    fs.hooks.fail = { close: 'EIO' }
    const e = rejection(() => writeDownloadTarget(fs, target, Buffer.from('abc'), CEILING))
    expect(e.code).toBe('TRANSFER_FAILED')
    expect(e.detail).toEqual({ stage: 'local', localLeft: target })
    expect(fs.calls.close).toBe(1)
    expect(fs.calls.ftruncate).toEqual([])
    expect(fs.calls.unlink).toEqual([])
  })

  it('부분 쓰기 — 다 쓸 때까지 같은 fd 로 이어 쓴다', () => {
    const fs = fakeWorld()
    const target = plan(fs)
    fs.hooks.writeChunk = 3
    writeDownloadTarget(fs, target, Buffer.from('0123456789'), CEILING)
    expect(fs.contentOf(target).toString('utf8')).toBe('0123456789')
    expect(fs.calls.write).toBe(4)
    expect(fs.openFds()).toBe(0)
  })

  it('쓰기가 진행하지 않으면 그 자리에서 돌지 않는다 — TRANSFER_FAILED', () => {
    const fs = fakeWorld()
    const target = plan(fs)
    fs.hooks.writeChunk = 0
    expect(codeOf(() => writeDownloadTarget(fs, target, Buffer.from('abc'), CEILING))).toBe('TRANSFER_FAILED')
    expect(fs.calls.write).toBe(1)
    expect(fs.openFds()).toBe(0)
  })
})

describe('페이크 — 없는 키 자리는 경로 규칙이 막는다 (계획이 정한 것 9 · 라운드103 F2)', () => {
  const winRoot = path.win32.normalize('C:/work')
  const winCeiling: Ceiling = { configDir: 'C:/sentinel', identityFiles: ['C:/work/keys/id_ed25519'], stateDirs: [], stateFiles: [], audit: undefined } // 키는 없다
  const winWorld = (): FakeLocalFs => {
    const fs = createFakeLocalFs('win32')
    fs.mkdir('C:/work/keys')
    fs.mkdir('C:/sentinel')
    return fs
  }

  it.each(['keys/ID_ED25519', 'keys/id_ed25519'])(
    'win32 — %s 다운로드는 계획 단계에서 PATH_PROTECTED · open(wx) 0회 · write 0회',
    (rel) => {
      const fs = winWorld()
      const e = rejection(() => planDownloadTarget(fs, winRoot, rel, winCeiling))
      expect(e.code).toBe('PATH_PROTECTED')
      expect(e.message).toContain('닿는다')
      expect(fs.calls.open).toEqual([])
      expect(fs.calls.write).toBe(0)
    },
  )

  it('오탐 가드 — 옆 이름 keys/other.txt 는 통과한다 (키 디렉터리를 통째로 막지 않는다)', () => {
    expect(planDownloadTarget(winWorld(), winRoot, 'keys/other.txt', winCeiling).localResolved).toBe(
      path.win32.normalize('C:/work/keys/other.txt'),
    )
  })

  /**
   * **posix 에서도 키 자리는 대소문자를 접는다** (Task 3 검토 IMPORTANT 2). macOS 기본 볼륨은 대소문자를 가리지 않는데
   * `HOST_PLATFORM` 은 darwin 을 posix 로 본다 — 접지 않으면 `keys/ID_ED25519` 가 경로 규칙과 존재 판정(ENOENT)을 지나고 `wx`
   * 가 `resolveAuth` 가 읽을 바로 그 파일을 만든다. 만든 뒤의 없는 키 자리 `lstat`(계획이 정한 것 9 · 최종 검토 I1)도 그런
   * 볼륨에서는 그것을 보고 거부하지만, 그때는 이미 빈 파일이 그 자리에 생겼다 — 계획에서 접어 막는 쪽은 아무것도 만들지 않는다.
   * 거부 규칙이라 잃는 것은 대소문자를 가르는 리눅스에서 그 이름의 대소문자 변형을 거부하는 것뿐이다.
   */
  it.each(['keys/ID_ED25519', 'keys/id_ed25519', 'keys/Id_Ed25519'])(
    'posix — %s 다운로드도 계획 단계에서 PATH_PROTECTED (macOS 는 대소문자를 가리지 않는다)',
    (rel) => {
      const fs = createFakeLocalFs('posix')
      fs.mkdir('/w/work/keys')
      fs.mkdir(CFG)
      const c: Ceiling = { configDir: CFG, identityFiles: ['/w/work/keys/id_ed25519'], stateDirs: [], stateFiles: [], audit: undefined } // 없다
      const e = rejection(() => planDownloadTarget(fs, '/w/work', rel, c))
      expect(e.code).toBe('PATH_PROTECTED')
      expect(e.message).toContain('닿는다')
      expect(fs.calls.open).toEqual([])
    },
  )

  it('오탐 가드 — posix 에서도 옆 이름 keys/other.txt 는 통과한다', () => {
    const fs = createFakeLocalFs('posix')
    fs.mkdir('/w/work/keys')
    fs.mkdir(CFG)
    const c: Ceiling = { configDir: CFG, identityFiles: ['/w/work/keys/id_ed25519'], stateDirs: [], stateFiles: [], audit: undefined }
    expect(planDownloadTarget(fs, '/w/work', 'keys/other.txt', c).localResolved).toBe('/w/work/keys/other.txt')
  })

  it('posix — 없는 키의 위 디렉터리가 링크면 풀린 자리도 막는다', () => {
    const fs = createFakeLocalFs('posix')
    fs.mkdir(CFG)
    fs.mkdir('/w/home/dotfiles/ssh')
    fs.symlink('/w/home/.ssh', '/w/home/dotfiles/ssh')
    const c: Ceiling = { configDir: CFG, identityFiles: ['/w/home/.ssh/id_ed25519'], stateDirs: [], stateFiles: [], audit: undefined }
    // 마지막 하나는 풀린 조상 자리의 대소문자 변형이다 — 그 자리도 모든 플랫폼에서 접는다(아래 시험).
    for (const rel of ['.ssh/id_ed25519', 'dotfiles/ssh/id_ed25519', 'dotfiles/ssh/ID_ED25519']) {
      expect(codeOf(() => planDownloadTarget(fs, '/w/home', rel, c))).toBe('PATH_PROTECTED')
    }
    expect(planDownloadTarget(fs, '/w/home', 'dotfiles/ssh/known_hosts', c).localResolved).toBe(
      '/w/home/dotfiles/ssh/known_hosts',
    )
  })

  /**
   * **설정한 키가 대문자여도 접는다** (Task 3 검토 M9). 위 시험들은 설정한 키가 전부 소문자라 한쪽만 접는 mutant
   * (`p.toLowerCase() === key`)가 산다 — 설정 쪽 철자도 접어야 같은 자리다.
   */
  it.each([
    ['posix', '/w/work', '/w/work/keys/ID_ED25519'],
    ['win32', path.win32.normalize('C:/work'), 'C:/work/keys/ID_ED25519'],
  ] as const)('%s — 설정한 키가 keys/ID_ED25519 여도 소문자 이름 keys/id_ed25519 는 계획 단계에서 PATH_PROTECTED', (platform, root, key) => {
    const fs = createFakeLocalFs(platform)
    fs.mkdir(platform === 'win32' ? 'C:/work/keys' : '/w/work/keys')
    const configDir = platform === 'win32' ? 'C:/sentinel' : CFG
    fs.mkdir(configDir)
    const c: Ceiling = { configDir, identityFiles: [key], stateDirs: [], stateFiles: [], audit: undefined } // 없다
    const e = rejection(() => planDownloadTarget(fs, root, 'keys/id_ed25519', c))
    expect(e.code).toBe('PATH_PROTECTED')
    expect(e.message).toContain('닿는다')
    expect(fs.calls.open).toEqual([])
  })

  /**
   * **없는 키 자리는 만든 뒤에도 본다** (최종 검토 I1 · 컨트롤러 판정). 계획의 경로 규칙은 판정한 순간의 이름이다 — 그 뒤
   * 중간 디렉터리가 키 디렉터리로 가는 링크로 바뀌면 `wx` 가 없는 키 자리에 만든다(실 fs 재현은 위 「실 파일시스템」 묶음).
   * `onOpen` 이 그 경주의 대역이다. 만든 정체가 그 자리에 보이면 쓰지 않고, 지우지도 않는다.
   */
  it('계획 뒤 wx 가 없는 identityFile 자리에 만들어지면 PATH_PROTECTED — 쓰지도 지우지도 않는다 · localLeft 는 그 자리', () => {
    const fs = createFakeLocalFs('posix')
    fs.mkdir(CFG)
    fs.mkdir('/w/work/keys')
    fs.mkdir('/w/work/x')
    const key = '/w/work/keys/id_ed25519' // 설정됐지만 없다
    const c: Ceiling = { configDir: CFG, identityFiles: [key], stateDirs: [], stateFiles: [], audit: undefined }
    const target = planDownloadTarget(fs, '/w/work', 'x/id_ed25519', c).localResolved
    expect(target).toBe('/w/work/x/id_ed25519') // 전제: 계획은 키 자리가 아니라고 본다
    fs.hooks.onOpen = (_p, flags) => (flags === 'wx' ? key : undefined) // x 가 keys 로 바뀐 경주의 대역
    const e = rejection(() => writeDownloadTarget(fs, target, Buffer.from('ATTACKER KEY'), c))
    expect(e.code).toBe('PATH_PROTECTED')
    expect(e.detail).toEqual({ stage: 'local', localLeft: key, operator: 'created-at-key' })
    expect(e.message).not.toContain('/w/')
    expect(fs.calls.write).toBe(0)
    expect(fs.calls.unlink).toEqual([])
    expect(fs.calls.rmdir).toEqual([])
    expect(fs.contentOf(key).length).toBe(0)
    expect(fs.openFds()).toBe(0)
  })

  /**
   * 만든 뒤 키 자리를 **볼 수 없으면** 쓰지 않는다 — ENOENT · ENOTDIR 만 "그 자리에 없다" 다. 그 밖의 lstat 실패(EACCES 등)는
   * 만든 것이 거기 있는지 모르는 것이라 만든 뒤의 다른 판정 실패와 같은 길(`TRANSFER_FAILED` · fd 로 비움 · localLeft 는 대상)로
   * 간다. 모든 실패를 "없다" 로 치는 mutant 는 받은 바이트를 쓴다.
   *
   * 그 이름이 **처음부터** 안 보이면 만들기 전의 매달린 키 링크 판정이 먼저 거부한다(라운드104 — 아래 「매달린 키 링크」 묶음).
   * 그래서 이 시험은 `wx` 뒤에만 안 보이게 된 경우를 만든다 — 그 갈래는 그 경우에만 닿는다.
   */
  it('만든 뒤 없는 키 자리를 lstat 하지 못하면(EACCES) 쓰지 않는다 — TRANSFER_FAILED · write 0회', () => {
    const fs = createFakeLocalFs('posix')
    fs.mkdir(CFG)
    fs.mkdir('/w/work/keys')
    fs.mkdir('/w/work/x')
    const key = '/w/work/keys/id_ed25519' // 설정됐지만 없다
    const c: Ceiling = { configDir: CFG, identityFiles: [key], stateDirs: [], stateFiles: [], audit: undefined }
    const target = planDownloadTarget(fs, '/w/work', 'x/id_ed25519', c).localResolved
    let created = false
    const blindAfterCreate: LocalFs = {
      ...fs,
      open: (p, flags) => {
        const fd = fs.open(p, flags)
        if (flags === 'wx') created = true
        return fd
      },
      lstat: (p) => {
        if (created && p === key) throw Object.assign(new Error('EACCES'), { code: 'EACCES' })
        return fs.lstat(p)
      },
    }
    const e = rejection(() => writeDownloadTarget(blindAfterCreate, target, Buffer.from('ATTACKER KEY'), c))
    expect(created).toBe(true) // 전제: 만들기 전의 판정은 그 이름을 봤다
    expect(e.code).toBe('TRANSFER_FAILED')
    expect(e.detail).toEqual({ stage: 'local', localLeft: target })
    expect(e.message).toContain('EACCES')
    expect(fs.calls.write).toBe(0)
    expect(fs.calls.unlink).toEqual([])
    expect(fs.contentOf(target).length).toBe(0)
    expect(fs.openFds()).toBe(0)
  })

  it('오탐 가드 — 없는 키가 있어도 그 자리가 아닌 곳에 만든 다운로드는 그대로 쓴다', () => {
    const fs = createFakeLocalFs('posix')
    fs.mkdir(CFG)
    fs.mkdir('/w/work/keys')
    fs.mkdir('/w/work/x')
    const c: Ceiling = { configDir: CFG, identityFiles: ['/w/work/keys/id_ed25519'], stateDirs: [], stateFiles: [], audit: undefined }
    const target = planDownloadTarget(fs, '/w/work', 'x/id_ed25519', c).localResolved
    writeDownloadTarget(fs, target, Buffer.from('BYTES'), c)
    expect(fs.contentOf(target).toString('utf8')).toBe('BYTES')
    expect(fs.exists('/w/work/keys/id_ed25519')).toBe(false)
  })
})

/**
 * **매달린 키 링크는 다운로드를 거부한다** (Grok 라운드104 · 수정 재검토 Minor 2 · 컨트롤러 판정). 설정한 `identityFile` 의 이름
 * 자체가 링크인데(`lstat` 이 링크라고 한다) `realpath` 가 ENOENT · ENOTDIR 이면 그 링크가 가리키는 자리를 판정할 수 없다 —
 * 경로 규칙은 링크 자리만 막으므로 `wx` 가 그 대상 자리에 만들면 키 경로가 그것을 가리킨다. 다운로드는 계획에서 한 번 · 쓰기
 * 직전에 한 번 거부하고, 업로드는 아무것도 만들지 않으므로 그대로다. 페이크는 자기 `platform` 으로 문법을 골라 리눅스 CI 와
 * 이 호스트에서 같은 답을 낸다.
 */
describe('페이크 — 매달린 키 링크는 다운로드를 거부한다 (라운드104)', () => {
  const KEYLINK = '/w/work/keys/id_ed25519'
  const PLANT = '/w/work/plant/id_ed25519'
  const keyWorld = (): { fs: FakeLocalFs; c: Ceiling } => {
    const fs = createFakeLocalFs('posix')
    fs.mkdir(CFG)
    fs.mkdir('/w/work/keys')
    fs.mkdir('/w/work/plant')
    fs.file('/w/work/a.txt', 'hello')
    return { fs, c: { configDir: CFG, identityFiles: [KEYLINK], stateDirs: [], stateFiles: [], audit: undefined } }
  }

  it('대상 자리로의 다운로드 — 계획도 쓰기도 PATH_PROTECTED · open(wx) 0회 · 아무것도 만들지 않는다', () => {
    const { fs, c } = keyWorld()
    fs.symlink(KEYLINK, PLANT) // 대상은 아직 없다
    const plan = rejection(() => planDownloadTarget(fs, '/w/work', 'plant/id_ed25519', c))
    expect(plan.code).toBe('PATH_PROTECTED')
    expect(plan.message).toContain('천장을 판정할 수 없다')
    expect(plan.message).not.toContain('/w/')
    const write = rejection(() => writeDownloadTarget(fs, PLANT, Buffer.from('ATTACKER KEY'), c))
    expect(write.code).toBe('PATH_PROTECTED')
    expect(write.detail).toEqual({ stage: 'local', operator: 'dangling-key' })
    expect(fs.calls.open).toEqual([])
    expect(fs.exists(PLANT)).toBe(false)
  })

  it('키 이름을 lstat 하지 못하면(EACCES) 링크가 아니라고 말할 수 없다 — 다운로드는 PATH_PROTECTED · 업로드는 된다', () => {
    const { fs, c } = keyWorld()
    fs.hooks.fail = { lstat: { code: 'EACCES', path: KEYLINK } }
    expect(codeOf(() => planDownloadTarget(fs, '/w/work', 'plant/x', c))).toBe('PATH_PROTECTED')
    expect(codeOf(() => writeDownloadTarget(fs, '/w/work/plant/x', Buffer.from('DATA'), c))).toBe('PATH_PROTECTED')
    expect(fs.calls.open).toEqual([])
    expect(readUploadSource(fs, '/w/work', 'a.txt', c).data.toString('utf8')).toBe('hello')
  })

  it('오탐 가드 — 매달린 키 링크가 있어도 업로드는 된다 (만드는 것이 없다)', () => {
    const { fs, c } = keyWorld()
    fs.symlink(KEYLINK, PLANT)
    expect(readUploadSource(fs, '/w/work', 'a.txt', c).data.toString('utf8')).toBe('hello')
  })

  it('오탐 가드 — 그냥 없는 키(링크가 아니다)는 지금처럼: 키 자리가 아닌 이름의 다운로드는 된다', () => {
    const { fs, c } = keyWorld()
    expect(planDownloadTarget(fs, '/w/work', 'plant/id_ed25519', c).localResolved).toBe(PLANT)
    writeDownloadTarget(fs, PLANT, Buffer.from('BYTES'), c)
    expect(fs.contentOf(PLANT).toString('utf8')).toBe('BYTES')
  })

  it('오탐 가드 — 살아 있는 키 링크는 지금처럼: 실제 키 자리는 천장이고 다른 이름의 다운로드는 된다', () => {
    const { fs, c } = keyWorld()
    fs.file('/w/work/real/id_ed25519', 'PRIVATE')
    fs.symlink(KEYLINK, '/w/work/real/id_ed25519')
    const e = rejection(() => planDownloadTarget(fs, '/w/work', 'real/id_ed25519', c))
    expect(e.code).toBe('PATH_PROTECTED')
    expect(e.message).toContain('닿는다') // 경로 규칙이 물었다 — 판정 불능 문장이 아니다
    expect(codeOf(() => readUploadSource(fs, '/w/work', 'real/id_ed25519', c))).toBe('PATH_PROTECTED')
    expect(planDownloadTarget(fs, '/w/work', 'plant/x', c).localResolved).toBe('/w/work/plant/x')
  })
})

describe('페이크 — 천장을 판정할 수 없으면 전송하지 않는다', () => {
  it('설정 디렉터리가 풀리지 않으면 PATH_PROTECTED — 업로드도 다운로드 계획도', () => {
    const fs = fakeWorld()
    const c: Ceiling = { configDir: '/w/no-cfg', identityFiles: [], stateDirs: [], stateFiles: [], audit: undefined }
    expect(codeOf(() => readUploadSource(fs, ROOT, 'a.txt', c))).toBe('PATH_PROTECTED')
    expect(codeOf(() => planDownloadTarget(fs, ROOT, 'sub/new', c))).toBe('PATH_PROTECTED')
  })

  /**
   * 다운로드 쓰기는 천장을 **만들기 전에** 푼다 — 풀지 못하면 아무것도 만들지 않는다. 그 실패도 그 함수의 다른 실패처럼
   * `stage: 'local'` 을 싣는다(`transfer.end` 의 stage 가 그것을 받는다 — 계획 Task 7).
   */
  it('다운로드 쓰기도 천장을 못 풀면 아무것도 만들지 않는다 — PATH_PROTECTED · stage local · open 0회', () => {
    const fs = fakeWorld()
    for (const c of [
      { configDir: '/w/no-cfg', identityFiles: [], stateDirs: [], stateFiles: [], audit: undefined },
      { configDir: CFG, identityFiles: [KEY], stateDirs: [], stateFiles: [], audit: undefined },
    ] satisfies Ceiling[]) {
      if (c.identityFiles.length > 0) fs.hooks.fail = { realpath: { code: 'EACCES', path: KEY } }
      const e = rejection(() => writeDownloadTarget(fs, `${ROOT}/sub/new`, Buffer.from('DATA'), c))
      expect(e.code).toBe('PATH_PROTECTED')
      expect(e.detail).toEqual({ stage: 'local', operator: 'unreadable' })
    }
    expect(fs.calls.open).toEqual([])
    expect(fs.exists(`${ROOT}/sub/new`)).toBe(false)
  })

  it('트리를 읽지 못하면 PATH_PROTECTED — 읽지 못한 디렉터리를 건너뛰지 않는다', () => {
    const fs = fakeWorld()
    fs.hooks.fail = { readdir: 'EACCES' }
    expect(codeOf(() => readUploadSource(fs, ROOT, 'a.txt', CEILING))).toBe('PATH_PROTECTED')
    expect(fs.calls.open).toEqual([])
  })

  it('있는 identityFile 의 정체를 읽지 못하면 PATH_PROTECTED — 그 키를 정체 집합에서 빼고 진행하지 않는다', () => {
    const fs = fakeWorld()
    fs.hooks.fail = { lstat: { code: 'EIO', path: KEY } }
    const e = rejection(() => readUploadSource(fs, ROOT, 'a.txt', CEILING))
    expect(e.code).toBe('PATH_PROTECTED')
    expect(e.message).toContain('identityFile 의 정체')
    expect(fs.calls.open).toEqual([])
  })

  /**
   * **"없는 키" 는 ENOENT · ENOTDIR 뿐이다** (최종 검토 m2). 그 밖의 errno(EACCES · ELOOP · EIO)는 "없다" 가 아니라
   * "모른다" 다 — 없다고 치면 그 키의 정체가 집합에서 조용히 빠지고, 있는 키를 하드 링크로 올리는 업로드가 지나간다.
   * 다운로드 쓰기도 천장을 만들기 **전에** 풀므로 그때는 아무것도 만들지 않는다(`open` 0회).
   */
  it.each(['EACCES', 'ELOOP', 'EIO'])('identityFile 을 풀다 %s — 없다고 치지 않는다: 업로드 · 다운로드 계획 · 쓰기 모두 PATH_PROTECTED', (code) => {
    const fs = fakeWorld()
    fs.hooks.fail = { realpath: { code, path: KEY } }
    for (const fn of [
      () => readUploadSource(fs, ROOT, 'a.txt', CEILING),
      () => planDownloadTarget(fs, ROOT, 'sub/new', CEILING),
      () => writeDownloadTarget(fs, `${ROOT}/sub/new`, Buffer.from('DATA'), CEILING),
    ]) {
      const e = rejection(fn)
      expect(e.code).toBe('PATH_PROTECTED')
      expect(e.message).toContain('identityFile')
      expect(e.message).toContain(code)
    }
    expect(fs.calls.open).toEqual([])
    expect(fs.exists(`${ROOT}/sub/new`)).toBe(false)
  })

  it.each(['ENOENT', 'ENOTDIR'])('오탐 가드 — identityFile 을 풀다 %s 면 없는 키다: 경로 규칙만 남고 보통 파일은 오르내린다', (code) => {
    const fs = fakeWorld()
    fs.hooks.fail = { realpath: { code, path: KEY } }
    expect(readUploadSource(fs, ROOT, 'a.txt', CEILING).data.toString('utf8')).toBe('hello')
    expect(planDownloadTarget(fs, ROOT, 'sub/new', CEILING).localResolved).toBe(`${ROOT}/sub/new`)
  })

  it('다운로드 대상 이름을 확인할 수 없으면(ENOENT 가 아닌 lstat 실패) 없다고 치지 않는다 — PATH_INVALID', () => {
    const fs = fakeWorld()
    fs.hooks.fail = { lstat: { code: 'EACCES', path: `${ROOT}/sub/new` } }
    const e = rejection(() => planDownloadTarget(fs, ROOT, 'sub/new', CEILING))
    expect(e.code).toBe('PATH_INVALID')
    expect(e.message).toContain('확인할 수 없다')
  })
})

/**
 * 디렉터리 `parent` 안의 `.ssh` 가 가진 8.3 짧은 이름 — `dir /x` 의 그 줄(`<DIR>  SSH~1  .ssh`)에서 읽는다. 없으면(그 볼륨이
 * 짧은 이름을 만들지 않는다) `undefined`. Node 에는 짧은 이름을 묻는 API 가 없다. 실측(Windows 11 · node v22.18.0 ·
 * 스크래치패드 `a3-shortname-probe.mjs`): `os.tmpdir()` 아래 새 `.ssh` 의 별칭은 `SSH~1` · native 는 `.ssh` 로 펼치고 JS 는
 * `SSH~1` 그대로 둔다.
 */
const dotSshAliasOf = (parent: string): string | undefined => {
  const listing = execFileSync('cmd', ['/d', '/c', 'dir', '/x', '/a:d', parent], { encoding: 'utf8' })
  for (const line of listing.split(/\r?\n/)) {
    const m = /<DIR>\s+(\S+)\s+\.ssh\s*$/.exec(line)
    if (m?.[1] !== undefined) return m[1]
  }
  return undefined
}

/**
 * **`realpathSync.native` 가 짐을 진다 — 8.3 짧은 이름** (최종 검토 I2 · 라운드95 B152-1). JS `realpathSync` 는 짧은 이름을
 * 펼치지 않는다. 그러면 모델이 고른 `SSH~1/id_ed25519` 가 없는 `.ssh/id_ed25519` 자리와 다른 경로로 읽혀 계획을 지나고, `wx` 가
 * 경주 없이 개인키 자리에 파일을 만든다(검토자 실측 · 이 호스트 — 스크래치패드 `probe-m4.mjs`). 루트 판정(설계 §4-3)도 같은
 * 짐을 진다 — 짧은 이름으로 적은 루트가 자기 자신으로 풀리면 링크·별칭 검사가 아무것도 못 본다.
 *
 * ⚠ **리눅스 CI 는 이 시험을 돌리지 못한다** — 8.3 이름이 없다. `realLocalFs.realpath` 를 JS 구현으로 바꾼 mutant 는 Windows
 * 호스트에서만 죽는다. 짧은 이름이 꺼진 볼륨이면 둘째 시험은 건너뛴다고 **표시된다**(조용히 초록이 되지 않는다).
 */
describe('Windows 8.3 짧은 이름 — realLocalFs.realpath 는 native 다 (최종 검토 I2)', () => {
  it.runIf(process.platform === 'win32' && existsSync('C:\\PROGRA~1'))(
    'C:\\PROGRA~1 은 긴 이름으로 풀리고, 그 별칭을 루트로 적으면 CONFIG_INVALID',
    () => {
      expect(realLocalFs.realpath('C:\\PROGRA~1')).toBe(realLocalFs.realpath('C:\\Program Files'))
      expect(codeOf(() => resolveLocalRoot(realLocalFs, 'C:\\PROGRA~1'))).toBe('CONFIG_INVALID')
    },
  )

  it.runIf(process.platform === 'win32')(
    '없는 키의 점 디렉터리를 8.3 별칭으로 겨눈 다운로드(SSH~1/id_ed25519)는 계획 단계에서 PATH_PROTECTED',
    ({ skip }) => {
      withTempTree('sentinel-83-', (b) => {
        const home = path.join(b, 'home')
        const cfgDir = path.join(b, 'cfg')
        mkdirSync(path.join(home, '.ssh'), { recursive: true })
        mkdirSync(cfgDir)
        const alias = dotSshAliasOf(home)
        skip(alias === undefined, '이 볼륨은 새 디렉터리에 8.3 짧은 이름을 만들지 않는다')
        expect(alias).not.toBe('.ssh') // 전제: 정말로 다른 철자다
        const c: Ceiling = { configDir: cfgDir, identityFiles: [path.join(home, '.ssh', 'id_ed25519')], stateDirs: [], stateFiles: [], audit: undefined } // 없다
        const e = rejection(() => planDownloadTarget(realLocalFs, home, `${String(alias)}/id_ed25519`, c))
        expect(e.code).toBe('PATH_PROTECTED')
        expect(e.message).toContain('닿는다')
        expect(existsSync(path.join(home, '.ssh', 'id_ed25519'))).toBe(false)
      })
    },
  )
})

/**
 * **POSIX 의 읽기 열기는 막히지 않는다** (Task 3 검토 IMPORTANT 1 · 컨트롤러 판정). 열기 전 lstat 이 특수 파일을 거부해도 그
 * lstat 과 `open` 사이에 일반 파일을 FIFO 로 바꾸는 경주(선언된 로컬 경주)가 남는다 — 막히는 `open` 이면 서버가 멈추고,
 * O_NONBLOCK 이면 바로 열려 `fstat` 의 isFile 이 거부한다. 상수는 주입한다 — win32 호스트에는 O_NONBLOCK 이 없어서, 주입하지
 * 않으면 posix 분기를 이 호스트에서 잴 수 없다.
 */
describe('openFlagsFor — POSIX 의 읽기 열기는 O_NONBLOCK 이다', () => {
  const LINUX = { O_RDONLY: 0, O_NONBLOCK: 0o4000 } // 실측(node:22 컨테이너): O_RDONLY 0 · O_NONBLOCK 2048

  it('posix · r → O_RDONLY | O_NONBLOCK (숫자 플래그)', () => {
    const f = openFlagsFor('r', 'posix', LINUX)
    expect(typeof f).toBe('number')
    expect(Number(f) & LINUX.O_NONBLOCK).toBe(LINUX.O_NONBLOCK)
  })

  it('win32 · r → r 그대로 (O_NONBLOCK 이 없다)', () => {
    expect(openFlagsFor('r', 'win32', LINUX)).toBe('r')
    expect(openFlagsFor('r', 'win32', {})).toBe('r')
  })

  it('wx 는 어느 플랫폼에서도 그대로다 — 새 파일만 만든다', () => {
    expect(openFlagsFor('wx', 'posix', LINUX)).toBe('wx')
    expect(openFlagsFor('wx', 'win32', LINUX)).toBe('wx')
  })

  it('이 호스트의 실제 상수 — POSIX 면 O_NONBLOCK 이 들어 있고 win32 면 r 이다', () => {
    if (process.platform === 'win32') {
      expect(openFlagsFor('r', 'win32')).toBe('r')
    } else {
      expect(Number(openFlagsFor('r', 'posix')) & fsConstants.O_NONBLOCK).toBe(fsConstants.O_NONBLOCK)
    }
  })
})

/** 상태가 링크로 다른 곳에 놓였으면 진짜 자리도 천장이다 — 링크 자리만 지키면 신뢰와 감사를 그대로 읽고 쓴다([B-176] · [B-199]). */
describe('페이크 — 링크로 옮긴 상태의 진짜 자리도 천장이다', () => {
  const REAL = `${ROOT}/real`
  const C: Ceiling = {
    configDir: CFG,
    identityFiles: [],
    stateDirs: [`${CFG}/state`, `${CFG}/state/audit`],
    stateFiles: [`${CFG}/config.json`, `${CFG}/state/local.json`],
    audit: { dir: `${CFG}/state/audit`, tenantId: 'local' },
  }
  const world = (setUp: (fs: FakeLocalFs) => void): FakeLocalFs => {
    const fs = createFakeLocalFs('posix')
    fs.mkdir(CFG)
    fs.file(`${ROOT}/a.txt`, 'hello')
    fs.mkdir(REAL)
    setUp(fs)
    return fs
  }
  const closed = (fs: FakeLocalFs, up: string, down: string): void => {
    expect(codeOf(() => readUploadSource(fs, ROOT, up, C))).toBe('PATH_PROTECTED')
    expect(codeOf(() => planDownloadTarget(fs, ROOT, down, C))).toBe('PATH_PROTECTED')
  }
  const open = (fs: FakeLocalFs): void => {
    expect(readUploadSource(fs, ROOT, 'a.txt', C).data.toString()).toBe('hello')
    expect(planDownloadTarget(fs, ROOT, 'new', C).localResolved).toBe(`${ROOT}/new`)
  }

  it('상태 디렉터리', () => {
    const fs = world((f) => {
      f.file(`${REAL}/local.json`, '[]')
      f.file(`${CFG}/config.json`, '{}')
      f.symlink(`${CFG}/state`, REAL)
    })
    closed(fs, 'real/local.json', 'real/other.json')
    open(fs)
  })

  it('감사 디렉터리만', () => {
    const fs = world((f) => {
      f.file(`${REAL}/local.jsonl`, 'x')
      f.file(`${CFG}/config.json`, '{}')
      f.mkdir(`${CFG}/state`)
      f.symlink(`${CFG}/state/audit`, REAL)
    })
    closed(fs, 'real/local.jsonl', 'real/new.jsonl')
    open(fs)
  })

  it('설정 파일 하나 — 같은 디렉터리의 다른 파일은 천장이 아니다', () => {
    const fs = world((f) => {
      f.file(`${REAL}/c.json`, '{}')
      f.file(`${REAL}/notes`, 'n')
      f.symlink(`${CFG}/config.json`, `${REAL}/c.json`)
    })
    expect(codeOf(() => readUploadSource(fs, ROOT, 'real/c.json', C))).toBe('PATH_PROTECTED')
    expect(readUploadSource(fs, ROOT, 'real/notes', C).data.toString()).toBe('n')
    open(fs)
  })

  /** 회전한 조각의 이름은 설정에 없다 — 판정할 때 감사 디렉터리에서 읽는다. */
  describe('감사 조각 하나', () => {
    const segment = (name: string, target = `${REAL}/kept`) =>
      world((f) => {
        f.file(`${CFG}/config.json`, '{}')
        f.file(`${REAL}/kept`, 'records')
        f.symlink(`${CFG}/state/audit/${name}`, target)
      })

    it.each(['local.jsonl', 'local+2.jsonl', 'local+13.jsonl'])('%s — 그 실물은 천장이고 옆 파일은 아니다', (name) => {
      const fs = segment(name)
      expect(codeOf(() => readUploadSource(fs, ROOT, 'real/kept', C))).toBe('PATH_PROTECTED')
      open(fs)
      // 판정 뒤에 그 실물로 바뀌어도 정체가 막는다.
      fs.hooks.onOpen = () => `${REAL}/kept`
      expect(codeOf(() => readUploadSource(fs, ROOT, 'a.txt', C))).toBe('PATH_PROTECTED')
    })

    it('매달렸으면 다운로드를 거부하고 업로드는 된다', () => {
      const fs = segment('local+2.jsonl', `${REAL}/gone`)
      expect(codeOf(() => planDownloadTarget(fs, ROOT, 'real/gone', C))).toBe('PATH_PROTECTED')
      expect(readUploadSource(fs, ROOT, 'a.txt', C).data.toString()).toBe('hello')
    })

    it('오탐 가드 — 조각이 아닌 이름의 링크는 상관없다', () => {
      for (const name of ['other+2.jsonl', 'local+1.jsonl', 'local+2.jsonl.bak']) {
        expect(readUploadSource(segment(name), ROOT, 'real/kept', C).data.toString(), name).toBe('records')
      }
    })

    it('감사 디렉터리를 읽지 못하면 조각이 없다고 치지 않는다', () => {
      const fs = segment('local+2.jsonl')
      fs.hooks.fail = { readdir: 'EACCES' }
      const e = rejection(() => planDownloadTarget(fs, ROOT, 'new', C))
      expect([e.code, e.message.includes('EACCES')]).toEqual(['PATH_PROTECTED', true])
      expect(rejection(() => writeDownloadTarget(fs, `${ROOT}/new`, Buffer.from('X'), C)).detail).toEqual({ stage: 'local', operator: 'unreadable' })
      expect(fs.exists(`${ROOT}/new`)).toBe(false)
    })
  })

  it('판정 뒤의 경주도 정체로 막는다 — 읽지 않고, 만든 것은 비운 채 지운다', () => {
    const fs = world((f) => {
      f.file(`${REAL}/old.bak`, 'TRUST')
      f.file(`${CFG}/config.json`, '{}')
      f.symlink(`${CFG}/state`, REAL)
    })
    fs.hooks.onOpen = (p) => (p === `${ROOT}/a.txt` ? `${REAL}/old.bak` : p === `${ROOT}/new` ? `${REAL}/planted` : undefined)
    expect(codeOf(() => readUploadSource(fs, ROOT, 'a.txt', C))).toBe('PATH_PROTECTED')
    expect(fs.calls.read).toBe(0)
    expect(codeOf(() => writeDownloadTarget(fs, `${ROOT}/new`, Buffer.from('X'), C))).toBe('PATH_PROTECTED')
    expect([fs.calls.write, fs.exists(`${REAL}/planted`)]).toEqual([0, false])
  })

  it.each([`${CFG}/state`, `${CFG}/state/local.json`])('매달린 링크면 다운로드를 거부하고 업로드는 된다 — %s', (at) => {
    const fs = world((f) => {
      f.file(`${CFG}/config.json`, '{}')
      f.symlink(at, `${ROOT}/plant`)
    })
    expect(codeOf(() => planDownloadTarget(fs, ROOT, 'plant', C))).toBe('PATH_PROTECTED')
    expect(codeOf(() => writeDownloadTarget(fs, `${ROOT}/plant`, Buffer.from('X'), C))).toBe('PATH_PROTECTED')
    expect(readUploadSource(fs, ROOT, 'a.txt', C).data.toString()).toBe('hello')
  })

  it('상태 자리를 풀 수 없으면 없다고 치지 않는다', () => {
    for (const at of [`${CFG}/state`, `${CFG}/state/local.json`]) {
      const fs = world((f) => f.file(`${CFG}/config.json`, '{}'))
      fs.hooks.fail = { realpath: { code: 'EACCES', path: at } }
      closed(fs, 'a.txt', 'new')
    }
  })

  it('오탐 가드 — 링크가 없거나 아직 상태가 없으면 지금과 같다', () => {
    open(world((f) => f.file(`${CFG}/config.json`, '{}')))
    const fs = world((f) => {
      f.file(`${CFG}/config.json`, '{}')
      f.file(`${CFG}/state/audit/local.jsonl`, '')
    })
    open(fs)
    // 겹친 자리를 두 번 걸으면 이름이 둘로 보여, 만든 것을 지우지 못한다.
    fs.hooks.onOpen = (p) => (p === `${ROOT}/new` ? `${CFG}/state/audit/planted` : undefined)
    expect(codeOf(() => writeDownloadTarget(fs, `${ROOT}/new`, Buffer.from('X'), C))).toBe('PATH_PROTECTED')
    expect(fs.exists(`${CFG}/state/audit/planted`)).toBe(false)
  })

  it('상태가 설정 디렉터리 자신을 가리켜도 그 트리는 천장이다', () => {
    const fs = createFakeLocalFs('posix')
    fs.file(`${ROOT}/cfg/notes`, 'n')
    fs.symlink(`${ROOT}/cfg/state`, `${ROOT}/cfg`)
    const c: Ceiling = { configDir: `${ROOT}/cfg`, identityFiles: [], stateDirs: [`${ROOT}/cfg/state`], stateFiles: [], audit: undefined }
    expect(codeOf(() => readUploadSource(fs, ROOT, 'cfg/notes', c))).toBe('PATH_PROTECTED')
  })

  it('상태가 설정 디렉터리를 품은 자리를 가리켜도 한 번만 걷는다', () => {
    const fs = createFakeLocalFs('posix')
    fs.file(`${ROOT}/a.txt`, 'hello')
    fs.file('/w/big/cfg/config.json', '{}')
    fs.symlink('/w/big/cfg/state', '/w/big')
    const c: Ceiling = { configDir: '/w/big/cfg', identityFiles: [], stateDirs: ['/w/big/cfg/state'], stateFiles: [], audit: undefined }
    fs.hooks.onOpen = (p) => (p === `${ROOT}/new` ? '/w/big/cfg/planted' : undefined)
    expect(codeOf(() => writeDownloadTarget(fs, `${ROOT}/new`, Buffer.from('X'), c))).toBe('PATH_PROTECTED')
    expect(fs.exists('/w/big/cfg/planted')).toBe(false)
  })
})

it('실 fs — 정체를 재려고 연 디렉터리는 닫는다', () => {
  const close = vi.spyOn(nodeFs, 'closeSync')
  try {
    withTempTree('dir-', (b) => {
      const { dev, ino } = realLocalFs.lstat(b)
      expect(realLocalFs.statOpenDir(b)).toMatchObject({ dev, ino, isDirectory: true })
      expect(close).toHaveBeenCalledTimes(1)
    })
  } finally {
    close.mockRestore()
  }
})

/** 지원 범위 안의 Node 몇은 Windows 에서 `lstat` 의 `dev` 를 0 으로 준다 — 정체가 늘 어긋나 「천장 밖」 으로 지난다([B-176]). */
describe('페이크 — lstat 과 fstat 의 정체가 갈리는 Node 에서는 전송하지 않는다', () => {
  it('업로드도 다운로드도 시작하기 전에 거부하고, 고칠 것을 말한다', () => {
    const base = fakeWorld()
    const fs: LocalFs = { ...base, lstat: (p) => ({ ...base.lstat(p), dev: 0n }) }
    for (const fn of [
      () => readUploadSource(fs, ROOT, 'a.txt', CEILING),
      () => planDownloadTarget(fs, ROOT, 'sub/new', CEILING),
      () => writeDownloadTarget(fs, `${ROOT}/sub/new`, Buffer.from('DATA'), CEILING),
    ]) {
      const e = rejection(fn)
      expect(e.code).toBe('PATH_PROTECTED')
      expect(e.message).toContain('Node')
    }
    expect(base.exists(`${ROOT}/sub/new`)).toBe(false)
    expect([base.calls.read, base.openFds()]).toEqual([0, 0])
  })

  it.each(['갈림', 'EIO'])('다운로드 쓰기의 거부는 다른 천장 실패처럼 stage 를 싣는다 — %s', (how) => {
    const base = fakeWorld()
    const fs: LocalFs = {
      ...base,
      statOpenDir: (p) => {
        if (how === 'EIO') throw Object.assign(new Error('x'), { code: 'EIO' })
        return { ...base.statOpenDir(p), dev: 0n }
      },
    }
    const e = rejection(() => writeDownloadTarget(fs, `${ROOT}/sub/new`, Buffer.from('DATA'), CEILING))
    const operator = how === 'EIO' ? 'unreadable' : 'identity-broken'
    expect([e.code, e.detail]).toEqual(['PATH_PROTECTED', { stage: 'local', operator }])
  })
})

/**
 * **운영자만 고칠 수 있는 거부는 이름을 싣는다.** 통보기가 그 이름으로 가른다 — 빠지면 운영자는 아무것도 못 보고,
 * 모델이 고칠 수 있는 거부에까지 붙으면 경보가 덮인다.
 */
describe('페이크 — 운영자만 고칠 수 있는 거부는 detail.operator 를 싣는다', () => {
  const NEW = `${ROOT}/sub/new`
  const CALLS: Readonly<Record<string, (fs: LocalFs, c: Ceiling) => unknown>> = {
    '업로드 읽기': (fs, c) => readUploadSource(fs, ROOT, 'a.txt', c),
    '다운로드 계획': (fs, c) => planDownloadTarget(fs, ROOT, 'sub/new', c),
    '다운로드 쓰기': (fs, c) => writeDownloadTarget(fs, NEW, Buffer.from('DATA'), c),
  }
  const ALL = Object.keys(CALLS)
  const DOWN = ALL.slice(1)
  const AUDITED: Ceiling = { ...CEILING, audit: { dir: `${CFG}/state/audit`, tenantId: 'local' } }
  const many = (): FakeLocalFs => {
    const fs = fakeWorld()
    for (let i = 0; i <= CEILING_MAX_ENTRIES; i += 1) fs.file(`${CFG}/many/f${String(i)}`)
    return fs
  }
  const failing = (fail: FakeLocalFs['hooks']['fail']) => (): FakeLocalFs => {
    const fs = fakeWorld()
    fs.hooks.fail = fail
    return fs
  }
  const linkedKey = (): FakeLocalFs => {
    const fs = createFakeLocalFs('posix')
    fs.mkdir(CFG)
    fs.file(`${ROOT}/a.txt`, 'hello')
    fs.mkdir(`${ROOT}/sub`)
    fs.symlink(KEY, '/w/gone')
    return fs
  }

  it.each<[string, string, () => LocalFs, Ceiling, string[]]>([
    ['트리 상한 초과', 'tree-limit', many, CEILING, ['업로드 읽기', '다운로드 계획']],
    ['설정 디렉터리를 못 품', 'unreadable', failing({ realpath: { code: 'EACCES', path: CFG } }), CEILING, ALL],
    ['키를 못 품', 'unreadable', failing({ realpath: { code: 'EACCES', path: KEY } }), CEILING, ALL],
    ['키의 정체를 못 읽음', 'unreadable', failing({ lstat: { code: 'EIO', path: KEY } }), CEILING, ['업로드 읽기']],
    ['트리를 못 읽음', 'unreadable', failing({ readdir: 'EACCES' }), CEILING, ['업로드 읽기', '다운로드 계획']],
    ['감사 디렉터리를 못 읽음', 'unreadable', failing({ readdir: 'EACCES' }), AUDITED, ALL],
    ['매달린 키 링크', 'dangling-key', linkedKey, CEILING, DOWN],
  ])('%s → %s', (_label, operator, world, ceiling, where) => {
    for (const w of where) {
      const e = rejection(() => CALLS[w]?.(world(), ceiling))
      expect([w, e.code, e.detail?.['operator']]).toEqual([w, 'PATH_PROTECTED', operator])
      // 이름만으로는 무엇을 할지 모른다. 문장이 말해야 한다.
      expect(e.message, w).toContain('운영자')
    }
  })

  it('모델이 다른 이름을 고르면 되는 거부에는 없다', () => {
    const swapped = fakeWorld()
    swapped.hooks.onOpen = (_p, flags) => (flags === 'r' ? KEY : undefined)
    const cfgInRoot: Ceiling = { ...NO_KEYS, configDir: `${ROOT}/sub` }
    const removed = fakeWorld()
    removed.hooks.onOpen = (_p, flags) => (flags === 'wx' ? `${CFG}/nested/new` : undefined)
    for (const [label, fn] of [
      ['경로', () => readUploadSource(fakeWorld(), '/w', 'cfg/config.json', CEILING)],
      ['계획', () => planDownloadTarget(fakeWorld(), ROOT, 'sub/new', cfgInRoot)],
      ['정체', () => readUploadSource(swapped, ROOT, 'a.txt', CEILING)],
      ['만든 것을 지웠다', () => writeDownloadTarget(removed, NEW, Buffer.from('DATA'), CEILING)],
    ] as const) {
      const e = rejection(fn)
      expect(e.code, label).toBe('PATH_PROTECTED')
      expect(e.detail ?? {}, label).not.toHaveProperty('operator')
    }
  })

  /** 코드는 「이름이 하나 남았다」 이고, 까닭은 운영자의 것이다. 까닭을 떨구면 모델은 새 이름으로 되풀이한다. */
  it.each([
    ['tree-limit', '전용 디렉터리에 두라', many],
    ['unreadable', '권한을 고쳐야 한다', failing({ readdir: 'EACCES' })],
  ])('만든 뒤에 판정하지 못해도 까닭이 남는다 — %s', (operator, told, world) => {
    for (const fail of [undefined, 'EIO']) {
      const fs = world()
      fs.hooks.fail = { ...fs.hooks.fail, ...(fail === undefined ? {} : { ftruncate: fail }) }
      const e = rejection(() => writeDownloadTarget(fs, NEW, Buffer.from('DATA'), CEILING))
      expect([e.code, e.detail]).toEqual(['TRANSFER_FAILED', { stage: 'local', localLeft: NEW, operator }])
      expect(e.message).toContain(told)
      expect(e.message).toContain('localLeft')
      // 화면과 stderr 가 문장을 이 길이에서 자른다.
      expect([...e.message].length).toBeLessThanOrEqual(300)
      expect(fs.calls.write).toBe(0)
    }
  })
})

/**
 * **지키는 설정 파일은 부팅이 연 그 파일이다 ([B-207]).** POSIX 의 커널은 링크를 따른 뒤에 `..` 를 푼다 — 글자로 접으면
 * `near/link/../config.json` 대신 `near/config.json` 을 지키고, 링크인 진짜 설정은 올릴 수 있고 없을 때는 심을 수 있었다.
 */
describe('설정 파일의 경로에 `링크/..` 가 있어도 연 파일을 지킨다 (B-207)', () => {
  const config = parseConfig({
    tenantId: 'local',
    hosts: [{ id: 'a', hostname: 'h1', user: 'u', auth: { kind: 'agent' } }],
    policy: { autoAllow: [] },
  })
  const DOWN = 'work/real.json'
  const plan = (fs: LocalFs, root: string, c: Ceiling): string => codeOf(() => planDownloadTarget(fs, root, DOWN, c))
  const write = (fs: LocalFs, root: string, c: Ceiling): string =>
    codeOf(() => writeDownloadTarget(fs, `${root}/${DOWN}`, Buffer.from('PLANTED'), c))
  const world = (platform: 'posix' | 'win32', d: string, present: boolean): FakeLocalFs => {
    const fs = createFakeLocalFs(platform)
    fs.mkdir(`${d}/far/inner`)
    fs.mkdir(`${d}/near`)
    fs.mkdir(`${d}/root/work`)
    fs.file(`${d}/root/a.txt`, 'hello')
    fs.symlink(`${d}/near/link`, `${d}/far/inner`)
    if (present) fs.file(`${d}/root/${DOWN}`, 'CONFIG')
    return fs
  }
  const at = (p: string): Ceiling => ({ ...NO_KEYS, configDir: path.posix.dirname(p), stateFiles: [p] })

  it.each(['/w/near/link/../config.json', '/w/near/./link/..//config.json'])('있으면 올리지도 덮지도 못한다 — %s', (p) => {
    const fs = world('posix', '/w', true)
    fs.symlink('/w/far/config.json', `/w/root/${DOWN}`)
    expect(codeOf(() => readUploadSource(fs, '/w/root', DOWN, at(p)))).toBe('PATH_PROTECTED')
    expect(plan(fs, '/w/root', at(p))).toBe('PATH_PROTECTED')
    // 판정 뒤에 그 실물로 바뀌어도 정체가 막는다.
    fs.hooks.onOpen = () => `/w/root/${DOWN}`
    expect(codeOf(() => readUploadSource(fs, '/w/root', 'a.txt', at(p)))).toBe('PATH_PROTECTED')
  })

  it('없으면 그 자리에 심지 못한다 — 다음 부팅이 그것을 설정으로 읽는다', () => {
    const fs = world('posix', '/w', false)
    fs.symlink('/w/far/config.json', `/w/root/${DOWN}`)
    const c = at('/w/near/link/../config.json')
    expect([plan(fs, '/w/root', c), write(fs, '/w/root', c)]).toEqual(['PATH_PROTECTED', 'PATH_PROTECTED'])
    expect(fs.exists(`/w/root/${DOWN}`)).toBe(false)
    expect(readUploadSource(fs, '/w/root', 'a.txt', c).data.toString()).toBe('hello')
  })

  /** 상대 경로의 설정(`../cfg/c.json`)이면 상태 파일의 이름에도 `..` 가 남는다. */
  describe('`..` 가 남은 상태 파일', () => {
    const c: Ceiling = { ...NO_KEYS, configDir: '/w/near', stateFiles: ['/w/far/../near/state/local.json'] }

    it('그 디렉터리가 아직 없으면 전처럼 전송이 된다 — 없는 자리는 지킨다', () => {
      const fs = world('posix', '/w', false)
      expect(readUploadSource(fs, '/w/root', 'a.txt', c).data.toString()).toBe('hello')
      expect(planDownloadTarget(fs, '/w/root', DOWN, c).localResolved).toBe(`/w/root/${DOWN}`)
      const inside: Ceiling = { ...c, stateFiles: ['/w/far/../root/work/gone/../real.json'] }
      expect(plan(fs, '/w/root', inside)).toBe('PATH_PROTECTED')
    })

    it('볼 수 없으면 없다고 치지 않는다 — 쓰기의 거부는 단계를 싣는다', () => {
      const fs = world('posix', '/w', false)
      fs.hooks.fail = { realpath: { code: 'EACCES', path: '/w/far/../near/state' } }
      expect(plan(fs, '/w/root', c)).toBe('PATH_PROTECTED')
      const e = rejection(() => writeDownloadTarget(fs, `/w/root/${DOWN}`, Buffer.from('X'), c))
      expect([e.code, e.detail]).toEqual(['PATH_PROTECTED', { stage: 'local', operator: 'unreadable' }])
      expect(fs.exists(`/w/root/${DOWN}`)).toBe(false)
    })
  })

  it('Windows 는 `..` 를 글자로 접어 연다 — 접은 자리를 지킨다', () => {
    const fs = world('win32', 'C:/w', true)
    fs.symlink('C:/w/near/config.json', `C:/w/root/${DOWN}`)
    for (const p of ['C:/w/near/link/../config.json', 'C:\\w\\near\\link\\..\\config.json']) {
      const c: Ceiling = { ...NO_KEYS, configDir: 'C:/w/near', stateFiles: [p] }
      expect(codeOf(() => readUploadSource(fs, 'C:\\w\\root', DOWN, c)), p).toBe('PATH_PROTECTED')
    }
  })

  it.skipIf(process.platform === 'win32').each([true, false])('실 fs(POSIX) — 대상이 있음=%s', (present) => {
    withTempTree('sentinel-cfgdots-', (b) => {
      for (const d of ['far/inner', 'near', 'root/work']) mkdirSync(path.join(b, d), { recursive: true })
      symlinkSync(path.join(b, 'far/inner'), path.join(b, 'near/link'))
      symlinkSync(path.join(b, 'root', DOWN), path.join(b, 'far/config.json'))
      if (present) writeFileSync(path.join(b, 'root', DOWN), 'CONFIG')
      const configPath = `${b}/near/link/../config.json`
      if (present) expect(readFileSync(configPath, 'utf8')).toBe('CONFIG') // 전제: 부팅이 여는 것이 그 파일이다
      const c = ceilingOf(config, { configPath, stateDir: path.join(b, 'near', 'state') })
      const root = path.join(b, 'root')
      if (present) expect(codeOf(() => readUploadSource(realLocalFs, root, DOWN, c))).toBe('PATH_PROTECTED')
      expect(plan(realLocalFs, root, c)).toBe('PATH_PROTECTED')
      if (!present) expect(write(realLocalFs, root, c)).toBe('PATH_PROTECTED')
      expect(existsSync(path.join(root, DOWN))).toBe(present)
    })
  })
})

describe('ceilingOf — 천장은 설정 디렉터리와 key 인증의 identityFile 전부다', () => {
  it('agent 호스트는 identityFile 이 없다 · key 호스트는 전부 모은다', () => {
    const config = parseConfig({
      tenantId: 'local',
      hosts: [
        { id: 'a', hostname: 'h1', user: 'u', auth: { kind: 'agent' } },
        { id: 'b', hostname: 'h2', user: 'u', auth: { kind: 'key', identityFile: path.resolve('/keys/b') } },
        { id: 'c', hostname: 'h3', user: 'u', auth: { kind: 'key', identityFile: path.resolve('/keys/c') } },
      ],
      policy: { autoAllow: [] },
    })
    const dir = path.resolve('/cfg')
    const state = path.join(dir, 'state')
    expect(ceilingOf(config, { configPath: path.join(dir, 'c.json'), stateDir: state })).toEqual({
      configDir: dir,
      identityFiles: [path.resolve('/keys/b'), path.resolve('/keys/c')],
      stateDirs: [state, path.join(state, 'audit')],
      stateFiles: [
        path.join(dir, 'c.json'),
        path.join(state, 'local.json'),
        path.join(state, 'audit', 'local.jsonl'),
        path.join(state, 'audit', 'local.anchor.json'),
        path.join(state, 'audit', 'local.lock'),
      ],
      audit: { dir: path.join(state, 'audit'), tenantId: 'local' },
    })
  })
})
