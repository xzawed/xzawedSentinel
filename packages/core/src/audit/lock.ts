import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import { SentinelError } from '../errors.js'

/** 잠금을 잡고 놓는 함수를 돌려준다. 못 잡으면 `AUDIT_WRITE_FAILED`. */
export type AuditLock = (file: string) => () => void

/**
 * **감사 기록 하나를 쓰는 동안의 잠금 (B-172).**
 *
 * 세 플랫폼 모두 **커널이 쥐는 잠금**이다 — 쥔 프로세스가 어떻게 죽든 커널이 푼다. 이름을 만들어 두는 잠금은 죽은 주인을
 * 가려내야 하고, 컨테이너 둘이 디렉터리를 나누면 그것을 가려낼 수 없다.
 *
 * ⚠ 잠금 파일은 지우지 않는다. 지우면 옛 파일을 쥔 쪽과 새 파일을 쥔 쪽이 함께 쓴다.
 * ⚠ 기다리는 동안 이벤트 루프가 멈춘다 — 그래서 상한이 짧다. 한 줄을 쓰는 시간은 그보다 훨씬 짧다.
 */
const WAIT_MS = 2000

export const nap = (ms: number): void => {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
}
const codeOf = (e: unknown): string => (e as NodeJS.ErrnoException).code ?? 'UNKNOWN'
const fail = (m: string): SentinelError => new SentinelError('AUDIT_WRITE_FAILED', m)
const busy = (): SentinelError =>
  fail('다른 서버 프로세스가 감사 잠금을 쥐고 있다 — 체인이 깨진 것은 아니다. 멈춘 서버가 없는지 보고 다시 하라')

/** Windows 의 `UV_FS_O_EXLOCK`(공유 없이 열기)과 macOS 의 `O_EXLOCK`. Node 가 이름으로 내놓지 않는다. */
const EXLOCK: Readonly<Record<string, number>> = { win32: 0x10000000, darwin: 0x20 | fs.constants.O_NONBLOCK }

/**
 * 기다리는 줄이 없는 잠금이라 놓자마자 다시 잡으면 옆 프로세스가 굶는다 — 셋이 쉬지 않고 쓸 때 한 번을 7초 넘게 기다렸다
 * (실측). 방금 놓았으면 한 번 양보한다. `flock` 은 커널이 줄을 세우므로 필요 없다.
 */
const openLock = (exlock: number, waitMs: number): AuditLock => {
  let releasedAt = -Infinity
  return (file) => {
    if (performance.now() - releasedAt < 5) nap(1)
    const until = Date.now() + waitMs
    for (;;) {
      try {
        const fd = fs.openSync(file, exlock | fs.constants.O_RDWR | fs.constants.O_CREAT, 0o600)
        return () => {
          fs.closeSync(fd)
          releasedAt = performance.now()
        }
      } catch (e) {
        if (codeOf(e) !== 'EBUSY' && codeOf(e) !== 'EAGAIN') throw fail(`감사 잠금을 열 수 없다: ${codeOf(e)}`)
        if (Date.now() >= until) throw busy()
        nap(5)
      }
    }
  }
}

/**
 * Node 는 `flock(2)` 를 내놓지 않는다. `flock` 명령에 우리 fd 를 물려주면 잠금은 그 **열린 파일**에 걸리고, 명령이 끝나도
 * 우리 fd 가 닫힐 때까지 남는다.
 */
export const flockLock =
  (waitMs = WAIT_MS, command = 'flock'): AuditLock =>
  (file) => {
    let fd: number
    try {
      fd = fs.openSync(file, fs.constants.O_RDWR | fs.constants.O_CREAT, 0o600)
    } catch (e) {
      throw fail(`감사 잠금을 열 수 없다: ${codeOf(e)}`)
    }
    const r = spawnSync(command, ['-x', '3'], { stdio: ['ignore', 'ignore', 'pipe', fd], timeout: waitMs, killSignal: 'SIGKILL' })
    if (r.status === 0) {
      return () => {
        fs.closeSync(fd)
      }
    }
    fs.closeSync(fd)
    if (r.error !== undefined && codeOf(r.error) === 'ETIMEDOUT') throw busy()
    if (r.error !== undefined && codeOf(r.error) === 'ENOENT') {
      throw fail(`\`${command}\` 명령이 없어 감사 잠금을 잡을 수 없다 — util-linux(또는 busybox)를 설치하라`)
    }
    throw fail(`감사 잠금을 잡을 수 없다: ${r.error === undefined ? r.stderr.toString('utf8').trim() : codeOf(r.error)}`)
  }

export const defaultLock = (waitMs = WAIT_MS): AuditLock => {
  const exlock = EXLOCK[process.platform]
  return exlock === undefined ? flockLock(waitMs) : openLock(exlock, waitMs)
}
