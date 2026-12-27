import { createHash } from 'node:crypto'
import { posix } from 'node:path'
import { canonicalAbsPathIssue } from '../config/schema.js'
import { SentinelError } from '../errors.js'
import type { ResolvedHost } from '../inventory/types.js'
import type { TransferStage } from '../audit/chain.js'
import { MAX_TRANSFER_BYTES, SFTP_CHUNK_BYTES, TRANSFER_ABORTED_CLEANUP_MS, TRANSFER_CLEANUP_MS, tempNameOf } from '../transfer/limits.js'
import { remoteUnder } from '../transfer/paths.js'
import { redeemTicket, type TicketGrant, type TransferTicket } from '../transfer/ticket.js'
import { createClient, endClient } from './client.js'
import { connectReady, type Ready, type ReadyClientLike } from './connect.js'
import type { HostKeyStore } from './trust-store.js'

export type SftpStatsLike = {
  isFile(): boolean
  isSymbolicLink(): boolean
  readonly mode?: number
  readonly size?: number
}
type Done = (err?: Error) => void
type Got<T> = (err: Error | undefined, value: T) => void
/** ssh2 `SFTPWrapper` 중 우리가 부르는 것만. **일반 `rename` 을 두지 않는다.** */
export type SftpWrapperLike = {
  readonly _extensions?: Readonly<Record<string, string>>
  on(event: string, cb: (...args: never[]) => void): unknown
  realpath(p: string, cb: Got<string>): void
  lstat(p: string, cb: Got<SftpStatsLike>): void
  open(p: string, flags: 'wx' | 'r', attrs: { readonly mode?: number }, cb: Got<Buffer>): void
  write(h: Buffer, buf: Buffer, off: number, len: number, pos: number, cb: Done): void
  read(h: Buffer, buf: Buffer, off: number, len: number, pos: number, cb: Got<number>): void
  fstat(h: Buffer, cb: Got<SftpStatsLike>): void
  fsetstat(h: Buffer, attrs: { readonly mode: number }, cb: Done): void
  close(h: Buffer, cb: Done): void
  unlink(p: string, cb: Done): void
  ext_openssh_rename(from: string, to: string, cb: Done): void
  end(): void
}
export type SftpClientLike = ReadyClientLike & { sftp(cb: Got<SftpWrapperLike>): unknown }

/** 시험 전용. 제품 배선은 넘기지 않는다. */
export type StageHooks = {
  readonly afterContain?: () => Promise<void>
  readonly beforeOpen?: () => Promise<void>
  readonly beforeRename?: () => Promise<void>
}
export type TransferOpts = { readonly timeoutMs: number; readonly hooks?: StageHooks }
export type UploadDone = { readonly remoteResolved: string; readonly bytes: number; readonly sha256: string }
export type DownloadDone = { readonly remoteResolved: string; readonly data: Buffer; readonly sha256: string }
export type TransferAdapter = {
  upload(host: ResolvedHost, ticket: TransferTicket, signal: AbortSignal, opts: TransferOpts): Promise<UploadDone>
  download(host: ResolvedHost, ticket: TransferTicket, signal: AbortSignal, opts: TransferOpts): Promise<DownloadDone>
}

const POSIX_RENAME = 'posix-rename@openssh.com'
const END_OF_FILE = 1
const NO_SUCH_FILE = 2
/** 원격이 답한 오류에만 있는 상태 번호. 없으면 답을 **못 받은** 것이다. */
const statusOf = (e: unknown): number | undefined => {
  const code = (e as { readonly code?: unknown } | undefined)?.code
  return typeof code === 'number' ? code : undefined
}

const UNRESOLVED =
  '원격 경로를 풀 수 없다 — 파일(업로드면 부모 폴더)이 없거나, 폴더 자리에 파일이 있거나, 링크가 끊겼거나 돈다. 폴더는 만들지 않는다'
const NOT_A_FILE = '원격 대상이 일반 파일이 아니다 — 폴더 · 장치 · FIFO 는 전송하지 않는다'
const NO_SFTP = '서버가 SFTP 를 열어 주지 않는다 — sftp 서브시스템이 켜져 있는지 운영자가 확인해야 한다'
const IS_LINK = '그 원격 이름은 심볼릭 링크다 — 링크가 가리키는 다른 파일이 바뀌므로 올리지 않는다. 실제 파일의 경로로 다시 부르라'
const MAYBE_PLACED = '이름이 이미 바뀌었을 수 있다 — 원격 파일을 확인하기 전에 다시 올리지 마라'
/** 답은 왔는데 있어야 할 것이 없다. 짐작해 이어 가지 않는다. */
const malformed = (missing: string): SentinelError => new SentinelError('TRANSFER_FAILED', `원격의 답에 ${missing} 없다 — 전송을 멈췄다`)

/** 지금 어디인가. 실패하면 이것이 그대로 `detail` 이 된다. */
type Progress = {
  stage: TransferStage
  remoteResolved?: string
  /** 원격에 있을 수 있는 임시 이름. **보낼 때** 적는다 — 답을 못 받아도 파일은 생겼을 수 있고, 안 보냈으면 없다. */
  temp?: string
  handle?: Buffer
  /** rename 을 보냈고 아직 답을 모른다. */
  renaming?: boolean
}

type Ask = <T>(send: (cb: (err: Error | undefined, value?: T) => void) => void) => Promise<T>

/**
 * **답이 안 올 수 있는 요청을 약속으로 바꾼다.** ssh2 가 콜백을 부르지 않는 자리가 둘이다 — 닫힌 채널에 보낸 요청,
 * 그리고 답의 몸이 깨진 요청(지운 뒤에 몸을 읽고 채널을 닫는다). 그래서 채널의 끝을 직접 듣고, 기다리던 것도 그때 끝낸다.
 */
function askerOf(): {
  readonly gone: () => boolean
  readonly watch: (sftp: SftpWrapperLike) => void
  readonly until: (halt: AbortSignal) => Ask
} {
  const over = new AbortController()
  let why = '채널이 끝났다'
  return {
    gone: () => over.signal.aborted,
    watch: (sftp) => {
      for (const event of ['error', 'end', 'close']) {
        sftp.on(event, (err?: Error) => {
          if (err) why = err.message
          over.abort()
        })
      }
    },
    until: (halt) => (send) =>
      new Promise((resolve, reject) => {
        if (over.signal.aborted || halt.aborted) return reject(new Error('보내지 않았다'))
        const release = (): void => {
          over.signal.removeEventListener('abort', onOver)
          halt.removeEventListener('abort', onHalt)
        }
        const quit = (e: Error): void => {
          release()
          reject(e)
        }
        // 신호의 `reason` 을 그대로 넘기지 않는다 — 그 오류에는 번호가 있어 원격이 답한 것으로 읽힌다(`statusOf`).
        const onOver = (): void => quit(new Error(why))
        const onHalt = (): void => quit(new Error('기다리기를 멈췄다'))
        over.signal.addEventListener('abort', onOver, { once: true })
        halt.addEventListener('abort', onHalt, { once: true })
        try {
          send((err, value) => {
            if (err) return quit(err)
            release()
            resolve(value as never)
          })
        } catch (e) {
          quit(e instanceof Error ? e : new Error(String(e)))
        }
      }),
  }
}

/** `remote` 를 `sftp` 라고 부르지 않는다 — 채널을 여는 `client.sftp` 하나만 세는 구조 게이트가 흐려진다. */
type Session = { readonly remote: SftpWrapperLike; readonly ask: Ask; readonly at: Progress; readonly hooks: StageHooks }

/** `realpath` 의 답은 원격이 고른 글자다. 정규형 절대 경로가 아니면 포함 판정에 넣지 않는다. */
async function resolved(s: Session, p: string): Promise<string> {
  const answer = await s.ask<unknown>((cb) => s.remote.realpath(p, cb))
  if (typeof answer !== 'string' || canonicalAbsPathIssue(answer) !== undefined) {
    throw malformed('정규형 절대 경로가')
  }
  return answer
}

/** 성공이라면서 속성이 없는 답을 "그런 파일이 없다" 로 읽지 않는다 — 그러면 링크를 못 보고 그 위에 올린다. */
async function statted(s: Session, send: (cb: Got<SftpStatsLike>) => void): Promise<SftpStatsLike & { readonly mode: number }> {
  const st = await s.ask<SftpStatsLike | undefined>(send)
  if (typeof st?.mode !== 'number') throw malformed('파일의 종류와 모드가')
  return st as SftpStatsLike & { readonly mode: number }
}

async function contained(s: Session, target: string, rootReal: string): Promise<void> {
  s.at.stage = 'contain'
  s.at.remoteResolved = target
  if (!remoteUnder(target, rootReal)) {
    throw new SentinelError('PATH_OUTSIDE_ROOT', '원격 경로를 풀면 transfer.remoteRoots 아래가 아니다')
  }
  await s.hooks.afterContain?.()
  s.at.stage = 'open'
}

async function opened(s: Session, p: string, flags: 'wx' | 'r', attrs: { readonly mode?: number }): Promise<Buffer> {
  try {
    const handle = await s.ask<unknown>((cb) => {
      if (flags === 'wx') s.at.temp = p
      s.remote.open(p, flags, attrs, cb)
    })
    if (!Buffer.isBuffer(handle)) throw malformed('파일 핸들이')
    s.at.handle = handle
    return handle
  } catch (e) {
    // 원격이 안 된다고 **답했으면** 만들어지지 않았다. 답을 못 받았으면 만들어졌을 수 있다.
    if (statusOf(e) !== undefined) delete s.at.temp
    throw e
  }
}

async function closed(s: Session, handle: Buffer): Promise<void> {
  await s.ask((cb) => s.remote.close(handle, cb))
  delete s.at.handle
}

/** `rwx` 아홉 비트. 특수 비트는 옮기지 않는다(설계 §3-3). */
const permissionsOf = (st: { readonly mode: number }): number => st.mode & 0o777

/** **이 폴더에서 새 파일이 받는 모드.** umask 를 묻는 요청은 없으므로 모드 없이 빈 파일을 만들어 읽고 지운다. */
async function defaultMode(s: Session, temp: string): Promise<number> {
  const probe = await opened(s, temp, 'wx', {})
  const mode = permissionsOf(await statted(s, (cb) => s.remote.fstat(probe, cb)))
  await closed(s, probe)
  await s.ask((cb) => s.remote.unlink(temp, cb))
  delete s.at.temp
  return mode
}

async function uploadIn(s: Session, grant: TicketGrant & { readonly data: Buffer }): Promise<UploadDone> {
  s.at.stage = 'sftp'
  if (s.remote._extensions?.[POSIX_RENAME] !== '1') {
    throw new SentinelError('SFTP_UNSUPPORTED', `서버가 ${POSIX_RENAME} 확장을 광고하지 않는다 — 아무것도 만들지 않았다`)
  }
  s.at.stage = 'realpath'
  const rootReal = await resolved(s, grant.remoteRoot)
  // **마지막 이름은 풀지 않는다** — 풀면 그것이 링크여도 가리키는 파일만 보인다(후속 계획 결정 6).
  const dirReal = await resolved(s, posix.dirname(grant.remotePath))
  const target = posix.join(dirReal, posix.basename(grant.remotePath))
  await contained(s, target, rootReal)

  const before = await statted(s, (cb) => s.remote.lstat(target, cb)).catch((e: unknown) => {
    if (statusOf(e) === NO_SUCH_FILE) return undefined
    throw e
  })
  if (before?.isSymbolicLink()) throw new SentinelError('TRANSFER_SOURCE_INVALID', IS_LINK)
  if (before && !before.isFile()) throw new SentinelError('TRANSFER_SOURCE_INVALID', NOT_A_FILE)

  const temp = posix.join(dirReal, tempNameOf(grant.transferId))
  const mode = before === undefined ? await defaultMode(s, temp) : permissionsOf(before)
  const handle = await opened(s, temp, 'wx', { mode: 0o600 })
  s.at.stage = 'write'
  const sent = createHash('sha256')
  for (let pos = 0; pos < grant.data.length; pos += SFTP_CHUNK_BYTES) {
    const chunk = grant.data.subarray(pos, pos + SFTP_CHUNK_BYTES)
    await s.ask((cb) => s.remote.write(handle, chunk, 0, chunk.length, pos, cb))
    sent.update(chunk)
  }
  // 바이트를 다 쓴 뒤 · 이름을 놓기 전이다. 앞이면 쓰는 동안 남이 읽고, 뒤면 0600 인 파일이 잠깐 서비스된다.
  await s.ask((cb) => s.remote.fsetstat(handle, { mode }, cb))
  await closed(s, handle)

  s.at.stage = 'rename'
  const sha256 = sent.digest('hex')
  if (sha256 !== grant.sha256) throw new SentinelError('INTERNAL', '올린 바이트가 승인된 바이트와 다르다 — 이름을 놓지 않았다')
  await s.hooks.beforeRename?.()
  await s.ask((cb) => {
    s.at.renaming = true
    s.remote.ext_openssh_rename(temp, target, cb)
  })
  return { remoteResolved: target, bytes: grant.data.length, sha256 }
}

/**
 * **원격이 끝이라고 말했는가.** ssh2 는 EOF 도, 바이트 없이 성공이라고만 한 답도 0 바이트로 준다. 한 바이트를 더 청하며
 * EOF 를 오류로 달라고 해서 가른다. 본 읽기에는 그렇게 하지 않는다 — ssh2 가 나눈 읽기의 앞 조각 길이를 잃는다.
 */
async function atEnd(s: Session, handle: Buffer, pos: number): Promise<boolean> {
  try {
    const n = await s.ask<number>((cb) => s.remote.read(handle, Buffer.alloc(1), 0, 1, pos, Object.assign(cb, { _wantEOFError: true })))
    if (n === 0) throw malformed('바이트도 파일의 끝이라는 말도')
    return false
  } catch (e) {
    if (statusOf(e) === END_OF_FILE) return true
    throw e
  }
}

async function downloadIn(s: Session, grant: TicketGrant): Promise<DownloadDone> {
  s.at.stage = 'realpath'
  const rootReal = await resolved(s, grant.remoteRoot)
  const target = await resolved(s, grant.remotePath)
  await contained(s, target, rootReal)

  // FIFO 를 열면 원격 sftp-server 가 멈추고 연결을 끊어도 남는다. 그래서 열기 전에 본다. 이 뒤에 FIFO 로 바뀐 것은 못 막는다(설계 §3-4).
  const before = await statted(s, (cb) => s.remote.lstat(target, cb))
  if (!before.isFile()) throw new SentinelError('TRANSFER_SOURCE_INVALID', NOT_A_FILE)
  await s.hooks.beforeOpen?.()
  const handle = await opened(s, target, 'r', {})
  const st = await statted(s, (cb) => s.remote.fstat(handle, cb))
  if (!st.isFile()) throw new SentinelError('TRANSFER_SOURCE_INVALID', NOT_A_FILE)
  const tooLarge = (): SentinelError =>
    new SentinelError('TRANSFER_TOO_LARGE', `원격 파일이 전송 상한(${String(MAX_TRANSFER_BYTES)} 바이트)을 넘는다`)
  if ((st.size ?? 0) > MAX_TRANSFER_BYTES) throw tooLarge()

  const chunks: Buffer[] = []
  let total = 0
  for (;;) {
    const buf = Buffer.allocUnsafe(Math.min(SFTP_CHUNK_BYTES, MAX_TRANSFER_BYTES + 1 - total))
    const n = await s.ask<number>((cb) => s.remote.read(handle, buf, 0, buf.length, total, cb))
    if (n === 0) {
      if (await atEnd(s, handle, total)) break
      continue
    }
    total += n
    if (total > MAX_TRANSFER_BYTES) throw tooLarge()
    chunks.push(buf.subarray(0, n))
  }
  await closed(s, handle)
  const data = Buffer.concat(chunks, total)
  return { remoteResolved: target, data, sha256: createHash('sha256').update(data).digest('hex') }
}

/** 표가 이 방향의 것이고 재료를 갖췄는가. **연결 전에** 본다 — 표는 호스트만 묶는다. */
function checkGrant(grant: TicketGrant, direction: 'upload' | 'download'): void {
  if (grant.direction !== direction) throw new SentinelError('INTERNAL', '전송 표의 방향이 부른 것과 다르다')
  if (!/^[0-9a-f]{32}$/.test(grant.transferId)) throw new SentinelError('INTERNAL', '전송 id 가 32자 hex 가 아니다')
  if (direction === 'upload' && (grant.data === undefined || grant.sha256 === undefined)) {
    throw new SentinelError('INTERNAL', '업로드 표에 바이트나 sha256 이 없다')
  }
}

const sentenceOf = (at: Progress, e: unknown): string => {
  const status = statusOf(e)
  if (status === NO_SUCH_FILE && (at.stage === 'realpath' || at.stage === 'open')) return UNRESOLVED
  return `원격 전송이 ${at.stage} 단계에서 실패했다 (${status === undefined ? '연결이 끊겼거나 답이 없거나 틀렸다' : `상태 ${String(status)}`})`
}

export function createSsh2TransferAdapter(deps: {
  readonly store: HostKeyStore
  readonly tenantId: string
  readonly makeClient?: () => SftpClientLike
}): TransferAdapter {
  const makeClient = deps.makeClient ?? ((): SftpClientLike => createClient() as unknown as SftpClientLike)

  const run = async <T>(
    host: ResolvedHost,
    grant: TicketGrant,
    signal: AbortSignal,
    opts: TransferOpts,
    body: (s: Session) => Promise<T>,
  ): Promise<T> => {
    const at: Progress = { stage: 'connect' }
    const halt = new AbortController()
    let stopped: 'TIMEOUT' | 'ABORTED' | undefined
    const stop = (why: 'TIMEOUT' | 'ABORTED'): void => {
      stopped ??= why
      halt.abort()
    }
    const onAbort = (): void => stop('ABORTED')
    // 시한은 연결부터 rename 까지 하나다. ssh2 의 `readyTimeout` 보다 먼저 건다 — 같은 때에 울리면 앞선 것이 이긴다.
    const timer = setTimeout(() => stop('TIMEOUT'), opts.timeoutMs)
    if (signal.aborted) onAbort()
    else signal.addEventListener('abort', onAbort, { once: true })

    let ready: Ready<SftpClientLike> | undefined
    let asker: ReturnType<typeof askerOf> | undefined
    let sftp: SftpWrapperLike | undefined
    try {
      ready = await connectReady(makeClient, host, deps, { signal: halt.signal, timeoutMs: opts.timeoutMs })
      const { client } = ready
      at.stage = 'sftp'
      asker = askerOf()
      const ask = asker.until(halt.signal)
      const { watch } = asker
      let cut = false
      for (const event of ['error', 'end', 'close']) client.on(event, () => void (cut = true))
      const channel = await ask<SftpWrapperLike>((cb) =>
        client.sftp((err, opened) => {
          // 콜백 **안에서** 듣는다. 약속이 풀린 뒤에 들으면 그 사이의 끝을 놓치고 다음 요청이 매달린다.
          if (err === undefined) watch(opened)
          // ssh2 는 거절에도 끊김에도 번호 없는 오류를 준다. 연결이 살아 있으면 서버가 안 된다고 한 것이다.
          cb(err === undefined || cut ? err : new SentinelError('SFTP_UNSUPPORTED', NO_SFTP, { why: err.message }), opened)
        }),
      )
      sftp = channel
      const result = await body({ remote: channel, ask, at, hooks: opts.hooks ?? {} })
      channel.end()
      endClient(client)
      return result
    } catch (e) {
      // 정리하는 동안 울린 시한이 진짜 원인을 덮지 않게 먼저 적는다.
      const ended = stopped
      // 정리는 끊기 **전에** 한다 — 끊은 뒤의 unlink 는 나가지 않는다.
      const swept = await sweep(at, sftp, asker, signal)
      if (ready !== undefined) {
        ready.client.destroy()
        // 원격이 먼저 닫은 소켓에는 `destroy` 가 듣지 않는다. 못 보낸 것이 남았으면 이것이 끊는다(B-169).
        endClient(ready.client)
      }
      // 원격이 rename 에 답했으면 결말을 안다. 못 받았어도 임시 이름을 지웠으면 rename 은 없었다.
      const maybePlaced = at.renaming === true && statusOf(e) === undefined && swept !== 'removed'
      const why = e instanceof Error ? e.message : String(e)
      const known =
        ended === 'TIMEOUT'
          ? new SentinelError('TIMEOUT', `시한 안에 전송을 마치지 못했다 (${at.stage})`)
          : ended === 'ABORTED'
            ? new SentinelError('ABORTED', '전송이 취소됐다')
            : (ready?.hostKeyRefusal() ??
              (e instanceof SentinelError ? e : new SentinelError('TRANSFER_FAILED', sentenceOf(at, e), { why })))
      throw new SentinelError(known.code, maybePlaced ? `${known.message.replace(/\.$/, '')}. ${MAYBE_PLACED}` : known.message, {
        ...known.detail,
        stage: at.stage,
        ...(at.remoteResolved === undefined ? {} : { remoteResolved: at.remoteResolved }),
        ...(maybePlaced ? { placed: 'unknown' } : {}),
        ...(at.temp !== undefined && swept === 'left' ? { tempLeft: at.temp } : {}),
      })
    } finally {
      clearTimeout(timer)
      signal.removeEventListener('abort', onAbort)
    }
  }

  return Object.freeze({
    async upload(host: ResolvedHost, ticket: TransferTicket, signal: AbortSignal, opts: TransferOpts) {
      const grant = redeemTicket(ticket, host)
      checkGrant(grant, 'upload')
      return run(host, grant, signal, opts, (s) => uploadIn(s, grant as TicketGrant & { readonly data: Buffer }))
    },
    async download(host: ResolvedHost, ticket: TransferTicket, signal: AbortSignal, opts: TransferOpts) {
      const grant = redeemTicket(ticket, host)
      checkGrant(grant, 'download')
      return run(host, grant, signal, opts, (s) => downloadIn(s, grant))
    },
  })
}

/**
 * **임시 파일을 치운다.** 채널이 살아 있을 때만 되므로 `destroy` 앞이고, 답하지 않는 원격을 끝없이 기다리지 않는다.
 * 취소가 오면 그때부터 짧은 상한을 잰다 — 까닭은 `TRANSFER_ABORTED_CLEANUP_MS` 에 있다.
 *
 *   removed  지웠다            absent  그런 이름이 없다(만들지 않았거나 rename 이 가져갔다)
 *   left     남았거나 모른다
 */
async function sweep(
  at: Progress,
  sftp: SftpWrapperLike | undefined,
  asker: ReturnType<typeof askerOf> | undefined,
  signal: AbortSignal,
): Promise<'removed' | 'absent' | 'left'> {
  const { temp, handle } = at
  if (temp === undefined) return 'absent'
  if (sftp === undefined || asker === undefined || asker.gone()) return 'left'
  const late = new AbortController()
  const giveUp = (): void => late.abort()
  const timers = [setTimeout(giveUp, TRANSFER_CLEANUP_MS)]
  const hurry = (): void => void timers.push(setTimeout(giveUp, TRANSFER_ABORTED_CLEANUP_MS))
  if (signal.aborted) hurry()
  else signal.addEventListener('abort', hurry, { once: true })
  const ask = asker.until(late.signal)
  try {
    if (handle !== undefined) void ask((cb) => sftp.close(handle, cb)).catch(() => undefined)
    await ask((cb) => sftp.unlink(temp, cb))
    return 'removed'
  } catch (e) {
    return statusOf(e) === NO_SUCH_FILE ? 'absent' : 'left'
  } finally {
    for (const t of timers) clearTimeout(t)
    signal.removeEventListener('abort', hurry)
  }
}
