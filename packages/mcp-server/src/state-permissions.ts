import fs from 'node:fs'
import path from 'node:path'
import { auditDirOf, auditFilesOf, auditSegmentOf, auditSegmentsIn, checkStateDirectory, checkStatePermissions, configPath, trustFileOf } from '@sentinel-ssh/core'

/**
 * 상태 파일을 보는 바깥 세계. **주입**이라 시험이 플랫폼과 모드를 흔들 수 있다
 * (`BootIo` 와 같은 규율). 기본값은 진짜 `fs`·`process.platform` 이다.
 */
export type StateFs = {
  readonly platform: string
  /** POSIX 모드. **없거나 못 읽으면 `undefined`** — 경고 점검이 부팅을 죽이면 안 된다. */
  readonly statMode: (p: string) => number | undefined
  /**
   * 심링크를 푼 경로. **가장 가까운 실재 조상**을 `realpath` 하고 나머지를 붙인다 — 홈과
   * 파일을 같은 방식으로 정규화해야 비교가 성립한다(한쪽만 풀면 표기가 갈려 가짜 경고가 난다).
   * 판정 함수는 심링크를 따라가지 않으므로 여기서 푼다(`permissions.ts` 의 `isUnderWin32`).
   */
  readonly resolve: (p: string) => string
  /** 디렉터리의 이름들. **없거나 못 읽으면 비어 있다** — `statMode` 와 같은 까닭이다. */
  readonly readdir: (p: string) => readonly string[]
}

const resolveExisting = (p: string): string => {
  const abs = path.resolve(p)
  const rest: string[] = []
  let cur = abs
  for (;;) {
    try {
      // **native 다 (라운드95 B152-1).** JS 구현은 Windows 의 8.3 짧은 이름(`C:\PROGRA~1`)을 그대로
      // 두고 native 는 긴 이름으로 펼친다 — 홈과 파일이 다른 표기로 오면 같은 자리를 밖이라고 오진한다.
      return path.join(fs.realpathSync.native(cur), ...rest.reverse())
    } catch {
      const parent = path.dirname(cur)
      if (parent === cur) return abs
      rest.push(path.basename(cur))
      cur = parent
    }
  }
}

export const realStateFs: StateFs = {
  platform: process.platform,
  statMode: (p) => {
    try {
      return fs.statSync(p).mode
    } catch {
      return undefined
    }
  },
  resolve: resolveExisting,
  readdir: (p) => {
    try {
      return fs.readdirSync(p)
    } catch {
      return []
    }
  },
}

/** 설정 디렉터리. 전송의 천장이 이 트리 전체다 — 상태 디렉터리와 다른 식으로 구하면 천장이 빈 자리를 지킨다. */
export const configDirOf = (env: NodeJS.ProcessEnv, home: string): string => path.dirname(configPath(env, home))

/**
 * 상태 디렉터리 — **설정 파일을 따라간다**(스펙 §6-3). 서버 부팅과 `trust` CLI 가 같은 식을
 * 써야 하므로 한 자리에 둔다(전에는 `server.ts`·`cli.ts` 에 사본이 하나씩 있었다).
 */
export const stateDirOf = (env: NodeJS.ProcessEnv, home: string): string =>
  path.join(configDirOf(env, home), 'state')

/**
 * **부팅 때 상태 파일의 권한·위치를 경고한다 (스펙 §6-3 · §9-8 · B-152).**
 *
 * 판정은 `checkStatePermissions` 가 한다 — 그 함수는 시험되고 있었지만 **부팅이 부르지 않아**
 * 스펙이 약속한 경고가 한 번도 나오지 않았다([B-101] 과 같은 부류). 여기는 파일시스템을
 * 만지고 판정 함수에 넘길 뿐이다.
 *
 * - **경고이지 거부가 아니다.** 던지지 않고 문안만 돌려준다 — 부르는 쪽이 stderr 로 낸다.
 *   점검이 던지면 경고가 부팅 실패로 바뀐다.
 * - **POSIX 는 모드로 판정**하므로 파일이 있어야 한다. 없는 파일은 아직 안 만들어진 것이고
 *   만들 때 0600 이다. 점검하려고 파일을 만들지 않는다.
 * - **Windows 는 경로로 판정**하므로 없는 파일도 본다 — 그래야 첫 부팅부터 경고한다.
 * - 디렉터리는 POSIX 에서 남이 **쓸 수 있는지**만 본다(B-198).
 * - 대상은 §6-3 의 상태 파일 — 신뢰 저장소 · 감사 앵커 · 감사 체인의 모든 조각이다. 설정 파일은 운영자가 쓰는 것이라 대상이 아니다.
 */
export function stateFileWarnings(
  env: NodeJS.ProcessEnv,
  home: string,
  tenantId: string,
  sfs: StateFs = realStateFs,
): string[] {
  const dir = stateDirOf(env, home)
  // 잠금 파일은 내용이 없다 — 읽혀도 새는 것이 없다.
  const audit = auditDirOf(dir)
  const found = auditSegmentsIn(sfs.readdir(audit), tenantId)
  // 하나도 없으면 아직 안 만든 것이라 첫 조각의 자리를 본다. 뒤의 것이 있는데 첫째가 없으면 운영자가 옮긴 것이다.
  const segments = found.length === 0 ? [1] : found
  const files = [trustFileOf(dir, tenantId), auditFilesOf(audit, tenantId).anchor, ...segments.map((n) => auditSegmentOf(audit, tenantId, n))]
  const out: string[] = []
  for (const d of [dir, audit]) {
    const w = checkStateDirectory(d, { platform: sfs.platform, mode: sfs.statMode(d) })
    if (w !== undefined) out.push(w.message)
  }
  for (const f of files) {
    const mode = sfs.statMode(f)
    if (sfs.platform !== 'win32' && mode === undefined) continue
    const w = checkStatePermissions(sfs.resolve(f), {
      platform: sfs.platform,
      home: sfs.resolve(home),
      ...(mode === undefined ? {} : { mode }),
    })
    if (w !== undefined) out.push(w.message)
  }
  return out
}
