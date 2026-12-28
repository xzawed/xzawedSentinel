import path from 'node:path'
import type { PathPlatform } from '../../src/config/schema.js'
import type { LocalFs, LocalStat } from '../../src/transfer/local.js'

/**
 * **메모리 위의 `LocalFs` — 천장 판정을 경주 · bigint · 하드 링크로 흔드는 시험 도구 (1-C Task 3).**
 *
 * 실 파일시스템으로는 만들 수 없는 순간을 만든다: 경로 판정이 끝난 **뒤** `open` 이 다른 inode 를 여는 경주
 * (`hooks.onOpen`) · number 로는 같고 bigint 로는 다른 `ino` · 상한을 넘는 크기 · 쓰기 도중의 실패.
 *
 *     inode     bigint dev · ino · 종류(파일 · 디렉터리 · 심볼릭 링크 · FIFO) · nlink 는 그 inode 를 가리키는 이름 수
 *     이름      정규 철자(spelling) → inode. win32 는 대소문자를 접어 찾고 **저장한 철자**를 돌려준다(Windows 처럼)
 *     realpath  조각마다 심볼릭 링크를 따른다 · lstat 은 마지막 조각을 따르지 않는다
 *     `..`      POSIX 는 링크를 따른 **뒤의** 부모다(커널) · win32 는 여는 쪽이 먼저 글자로 접는다
 *     open      'r' 은 디렉터리도 연다(실측: Windows 도 열린다) · 'wx' 는 마지막 조각이 링크여도 EEXIST
 *     지우기    unlink 은 디렉터리를 지우지 않는다(EPERM) · rmdir 은 빈 디렉터리만 지운다 — 링크는 ENOTDIR(POSIX 처럼)
 *
 * 경로 문법은 **자기 `platform` 필드로** 고른다(`path.win32` / `path.posix`) — 호스트를 보지 않으므로 리눅스 CI 와 이
 * 윈도우 호스트에서 같은 답을 낸다. 절대 경로만 받는다. 실제 디스크를 건드리지 않는다.
 */

type FileInode = { kind: 'file'; dev: bigint; ino: bigint; content: Buffer | number; size?: bigint }
type DirInode = { kind: 'dir'; dev: bigint; ino: bigint }
type LinkInode = { kind: 'symlink'; dev: bigint; ino: bigint; target: string }
/** 특수 파일의 대역(FIFO). `open('r')` 은 막히지 않고 열린다 — 제품의 POSIX 열기가 O_NONBLOCK 이라서다. 읽기는 EAGAIN. */
type FifoInode = { kind: 'fifo'; dev: bigint; ino: bigint }
type Inode = FileInode | DirInode | LinkInode | FifoInode

type Entry = { readonly spelling: string; readonly name: string; readonly parentKey: string; readonly inode: Inode }

/** `file()` 의 선택. `size` 는 `fstat` 이 보고하는 크기만 바꾼다 — 읽기는 실제 내용을 준다(자라는 파일). */
export type FakeFileOptions = { readonly dev?: bigint; readonly ino?: bigint; readonly size?: bigint }

export type FakeOp =
  | 'realpath'
  | 'lstat'
  | 'readdir'
  | 'open'
  | 'fstat'
  | 'read'
  | 'write'
  | 'ftruncate'
  | 'close'
  | 'unlink'
  | 'rmdir'

export type FakeHooks = {
  /**
   * **경로 판정 뒤의 바꿔치기.** `open(p, flags)` 이 실제로 열(만들) 경로를 돌려준다 — `undefined` 면 `p` 그대로.
   * `{ path, as: 'dir' }` 는 'wx' 가 그 자리에 **빈 디렉터리**를 만들고 그 fd 를 준다: Windows 에서 매달린(dangling)
   * 정션 이름에 `wx` 를 하면 정션이 가리키는 자리에 그렇게 된다(저자 실측 · node v22.18.0 — `transfer-local.test.ts` 의
   * 실 fs 경주 시험). 그때 `path` 가 정션이 가리키는 자리다.
   */
  onOpen?: ((p: string, flags: 'r' | 'wx') => string | { readonly path: string; readonly as: 'dir' } | undefined) | undefined
  /**
   * 그 연산이 이 errno 코드로 던진다 — `{ code, path }` 면 인자가 그 경로일 때만. `close` 는 fd 를 놓은 **뒤에**
   * 던진다(POSIX 처럼).
   */
  fail?: Partial<Record<FakeOp, string | { readonly code: string; readonly path: string }>> | undefined
  /** `write` 한 번이 받는 최대 바이트 — 부분 쓰기. `0` 이면 진행하지 않는다. */
  writeChunk?: number | undefined
  /** 이만큼 받은 뒤의 `write` 는 `ENOSPC` 다 — 쓰다 만 파일을 만든다. */
  writeBudget?: number | undefined
}

export type FakeCalls = {
  readonly open: { path: string; flags: 'r' | 'wx' }[]
  read: number
  write: number
  readonly ftruncate: { fd: number; len: number }[]
  close: number
  readonly unlink: string[]
  readonly rmdir: string[]
}

export type FakeLocalFs = LocalFs & {
  readonly calls: FakeCalls
  readonly hooks: FakeHooks
  /** `mkdir -p`. 있는 조각이 링크면 따라간다. */
  mkdir(p: string): void
  /** 부모를 만들고 파일을 둔다. 내용이 number 면 그 길이의 **가상** 0 바이트다(64 MiB 를 메모리에 담지 않는다). */
  file(p: string, content?: string | Buffer | number, opts?: FakeFileOptions): void
  /** 하드 링크 — 같은 inode 에 이름 하나를 더한다. */
  hardlink(existing: string, p: string): void
  /** 심볼릭 링크(정션의 대역). `target` 은 절대 경로다. */
  symlink(p: string, target: string): void
  /** FIFO(특수 파일의 대역) — `lstat` · `fstat` 이 파일도 디렉터리도 링크도 아니라고 답한다. */
  fifo(p: string): void
  exists(p: string): boolean
  contentOf(p: string): Buffer
  openFds(): number
  /** `read` 가 지금까지 내준 바이트 수 — 상한 + 1 에서 멈췄는지 본다. */
  served(): number
}

const errno = (code: string, where: string): Error => Object.assign(new Error(`${code}: ${where}`), { code })

const lengthOf = (content: Buffer | number): number => (typeof content === 'number' ? content : content.length)
const bufferOf = (content: Buffer | number): Buffer =>
  typeof content === 'number' ? Buffer.alloc(content) : content

export function createFakeLocalFs(platform: PathPlatform): FakeLocalFs {
  const mod = platform === 'win32' ? path.win32 : path.posix
  const names = new Map<string, Entry>()
  const children = new Map<string, Set<string>>()
  const links = new Map<Inode, number>()
  const roots = new Map<string, DirInode>()
  const fds = new Map<number, { inode: Inode; pos: number }>()
  const calls: FakeCalls = { open: [], read: 0, write: 0, ftruncate: [], close: 0, unlink: [], rmdir: [] }
  const hooks: FakeHooks = {}
  let nextIno = 100n
  let nextFd = 3
  let served = 0
  let written = 0

  const fail = (op: FakeOp, where: string): void => {
    const f = hooks.fail?.[op]
    if (f === undefined) return
    if (typeof f === 'string') throw errno(f, where)
    if (f.path === where) throw errno(f.code, where)
  }
  const keyOf = (p: string): string => (platform === 'win32' ? p.toLowerCase() : p)
  const freshIno = (): bigint => {
    nextIno += 1n
    return nextIno
  }

  const rootOf = (n: string): string => {
    const root = mod.parse(n).root
    if (root === '') throw new Error(`fake: 절대 경로만 받는다 — ${n}`)
    return platform === 'win32' ? root.charAt(0).toUpperCase() + root.slice(1) : root
  }
  const rootInode = (root: string): DirInode => {
    const k = keyOf(root)
    let inode = roots.get(k)
    if (inode === undefined) {
      inode = { kind: 'dir', dev: 1n, ino: freshIno() }
      roots.set(k, inode)
    }
    return inode
  }
  const partsOf = (n: string, root: string): string[] =>
    n.slice(root.length).split(mod.sep).filter((s) => s !== '' && s !== '.')
  const spelledBy = (p: string): string => (platform === 'win32' ? mod.normalize(p) : p)
  const isRoot = (n: string): boolean => keyOf(n) === keyOf(rootOf(n))

  const inodeAtReal = (real: string): Inode => {
    if (isRoot(real)) return rootInode(rootOf(real))
    const e = names.get(keyOf(real))
    if (e === undefined) throw errno('ENOENT', real)
    return e.inode
  }

  const resolveReal = (p: string, depth: number): string => {
    if (depth > 32) throw errno('ELOOP', p)
    const n = spelledBy(p)
    const root = rootOf(n)
    const parts = partsOf(n, root)
    let cur = root
    for (const [i, part] of parts.entries()) {
      if (part === '..') {
        cur = mod.dirname(cur)
        continue
      }
      const e = names.get(keyOf(mod.join(cur, part)))
      if (e === undefined) throw errno('ENOENT', p)
      cur = e.inode.kind === 'symlink' ? resolveReal(e.inode.target, depth + 1) : e.spelling
      if (i < parts.length - 1 && inodeAtReal(cur).kind !== 'dir') throw errno('ENOTDIR', p)
    }
    return cur
  }

  /** 마지막 조각을 따르지 않는 자리 — 부모만 푼다. 이름이 없으면 `spelling` 만 있고 `entry` 는 없다. */
  const slotOf = (p: string): { spelling: string; entry: Entry | undefined; parentReal: string } => {
    const n = spelledBy(p)
    const parentReal = resolveReal(mod.dirname(n), 0)
    if (inodeAtReal(parentReal).kind !== 'dir') throw errno('ENOTDIR', p)
    const spelling = mod.join(parentReal, mod.basename(n))
    return { spelling, entry: names.get(keyOf(spelling)), parentReal }
  }

  const addName = (spelling: string, inode: Inode): void => {
    const parentKey = keyOf(mod.dirname(spelling))
    names.set(keyOf(spelling), { spelling, name: mod.basename(spelling), parentKey, inode })
    let kids = children.get(parentKey)
    if (kids === undefined) {
      kids = new Set<string>()
      children.set(parentKey, kids)
    }
    kids.add(keyOf(spelling))
    links.set(inode, (links.get(inode) ?? 0) + 1)
  }
  const removeName = (e: Entry): void => {
    names.delete(keyOf(e.spelling))
    children.get(e.parentKey)?.delete(keyOf(e.spelling))
    links.set(e.inode, (links.get(e.inode) ?? 1) - 1)
  }

  const statOf = (inode: Inode): LocalStat => ({
    isFile: inode.kind === 'file',
    isDirectory: inode.kind === 'dir',
    isSymbolicLink: inode.kind === 'symlink',
    nlink: BigInt(links.get(inode) ?? 1),
    size: inode.kind === 'file' ? (inode.size ?? BigInt(lengthOf(inode.content))) : 0n,
    dev: inode.dev,
    ino: inode.ino,
  })

  const fdEntry = (fd: number): { inode: Inode; pos: number } => {
    const f = fds.get(fd)
    if (f === undefined) throw errno('EBADF', String(fd))
    return f
  }

  const mkdirp = (p: string): string => {
    const n = mod.normalize(p)
    const root = rootOf(n)
    rootInode(root)
    let cur = root
    for (const part of partsOf(n, root)) {
      const spelling = mod.join(cur, part)
      const e = names.get(keyOf(spelling))
      if (e === undefined) {
        addName(spelling, { kind: 'dir', dev: inodeAtReal(cur).dev, ino: freshIno() })
        cur = spelling
      } else if (e.inode.kind === 'symlink') {
        cur = resolveReal(e.inode.target, 0)
      } else if (e.inode.kind === 'dir') {
        cur = e.spelling
      } else {
        throw new Error(`fake: 파일 아래에 디렉터리를 만들 수 없다 — ${spelling}`)
      }
    }
    return cur
  }
  const newSlot = (p: string): string => {
    const n = mod.normalize(p)
    const spelling = mod.join(mkdirp(mod.dirname(n)), mod.basename(n))
    if (names.has(keyOf(spelling))) throw new Error(`fake: 이미 있다 — ${spelling}`)
    return spelling
  }

  const fake: FakeLocalFs = {
    platform,
    calls,
    hooks,

    realpath(p) {
      fail('realpath', p)
      return resolveReal(p, 0)
    },
    lstat(p) {
      fail('lstat', p)
      const n = spelledBy(p)
      if (isRoot(n)) return statOf(rootInode(rootOf(n)))
      const { entry } = slotOf(n)
      if (entry === undefined) throw errno('ENOENT', p)
      return statOf(entry.inode)
    },
    readdir(p) {
      fail('readdir', p)
      const real = resolveReal(p, 0)
      if (inodeAtReal(real).kind !== 'dir') throw errno('ENOTDIR', p)
      return [...(children.get(keyOf(real)) ?? [])].map((k) => {
        const e = names.get(k)
        if (e === undefined) throw new Error(`fake: 고아 항목 — ${k}`)
        return e.name
      })
    },
    statOpenDir(p) {
      const inode = inodeAtReal(resolveReal(p, 0))
      if (inode.kind !== 'dir') throw errno('ENOTDIR', p)
      return statOf(inode)
    },
    open(p, flags) {
      calls.open.push({ path: p, flags })
      fail('open', p)
      const swap = hooks.onOpen?.(p, flags)
      const actual = swap === undefined ? p : typeof swap === 'string' ? swap : swap.path
      let inode: Inode
      if (flags === 'r') {
        inode = inodeAtReal(resolveReal(actual, 0))
      } else {
        const { spelling, entry, parentReal } = slotOf(actual)
        if (entry !== undefined) throw errno('EEXIST', actual)
        const dev = inodeAtReal(parentReal).dev
        inode =
          typeof swap === 'object'
            ? { kind: 'dir', dev, ino: freshIno() }
            : { kind: 'file', dev, ino: freshIno(), content: Buffer.alloc(0) }
        addName(spelling, inode)
      }
      nextFd += 1
      fds.set(nextFd, { inode, pos: 0 })
      return nextFd
    },
    fstat(fd) {
      fail('fstat', String(fd))
      return statOf(fdEntry(fd).inode)
    },
    read(fd, buf, offset, length) {
      calls.read += 1
      fail('read', String(fd))
      const f = fdEntry(fd)
      if (f.inode.kind === 'fifo') throw errno('EAGAIN', String(fd))
      if (f.inode.kind !== 'file') throw errno('EISDIR', String(fd))
      const n = Math.max(0, Math.min(length, lengthOf(f.inode.content) - f.pos))
      const content = f.inode.content
      if (typeof content === 'number') buf.fill(0, offset, offset + n)
      else content.copy(buf, offset, f.pos, f.pos + n)
      f.pos += n
      served += n
      return n
    },
    write(fd, buf, offset, length) {
      calls.write += 1
      fail('write', String(fd))
      const f = fdEntry(fd)
      if (f.inode.kind !== 'file') throw errno('EISDIR', String(fd))
      if (hooks.writeBudget !== undefined && written >= hooks.writeBudget) throw errno('ENOSPC', String(fd))
      let n = Math.min(length, hooks.writeChunk ?? length)
      if (hooks.writeBudget !== undefined) n = Math.min(n, hooks.writeBudget - written)
      const before = bufferOf(f.inode.content)
      f.inode.content = Buffer.concat([
        before.subarray(0, f.pos),
        buf.subarray(offset, offset + n),
        before.subarray(f.pos + n),
      ])
      f.pos += n
      written += n
      return n
    },
    ftruncate(fd, len) {
      calls.ftruncate.push({ fd, len })
      fail('ftruncate', String(fd))
      const f = fdEntry(fd)
      if (f.inode.kind !== 'file') throw errno('EINVAL', String(fd))
      const before = bufferOf(f.inode.content)
      f.inode.content =
        len <= before.length ? Buffer.from(before.subarray(0, len)) : Buffer.concat([before, Buffer.alloc(len - before.length)])
    },
    close(fd) {
      calls.close += 1
      fdEntry(fd)
      fds.delete(fd)
      fail('close', String(fd))
    },
    unlink(p) {
      calls.unlink.push(p)
      fail('unlink', p)
      const { entry } = slotOf(p)
      if (entry === undefined) throw errno('ENOENT', p)
      if (entry.inode.kind === 'dir') throw errno('EPERM', p)
      removeName(entry)
    },
    rmdir(p) {
      calls.rmdir.push(p)
      fail('rmdir', p)
      const { spelling, entry } = slotOf(p)
      if (entry === undefined) throw errno('ENOENT', p)
      if (entry.inode.kind !== 'dir') throw errno('ENOTDIR', p)
      if ((children.get(keyOf(spelling))?.size ?? 0) > 0) throw errno('ENOTEMPTY', p)
      removeName(entry)
    },

    mkdir(p) {
      mkdirp(p)
    },
    file(p, content = '', opts = {}) {
      const spelling = newSlot(p)
      const inode: FileInode = {
        kind: 'file',
        dev: opts.dev ?? inodeAtReal(mod.dirname(spelling)).dev,
        ino: opts.ino ?? freshIno(),
        content: typeof content === 'string' ? Buffer.from(content, 'utf8') : content,
      }
      if (opts.size !== undefined) inode.size = opts.size
      addName(spelling, inode)
    },
    hardlink(existing, p) {
      const { entry } = slotOf(existing)
      if (entry === undefined) throw new Error(`fake: 원본이 없다 — ${existing}`)
      addName(newSlot(p), entry.inode)
    },
    symlink(p, target) {
      addName(newSlot(p), { kind: 'symlink', dev: 1n, ino: freshIno(), target })
    },
    fifo(p) {
      const spelling = newSlot(p)
      addName(spelling, { kind: 'fifo', dev: inodeAtReal(mod.dirname(spelling)).dev, ino: freshIno() })
    },
    exists(p) {
      try {
        return slotOf(p).entry !== undefined
      } catch {
        return false
      }
    },
    contentOf(p) {
      const { entry } = slotOf(p)
      if (entry?.inode.kind !== 'file') throw new Error(`fake: 파일이 아니다 — ${p}`)
      return bufferOf(entry.inode.content)
    },
    openFds() {
      return fds.size
    },
    served() {
      return served
    },
  }
  return fake
}
