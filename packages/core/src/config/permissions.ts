import path from 'node:path'

/**
 * 상태 파일 권한 점검 결과. `undefined` 는 "지적할 것 없음".
 *
 * **경고이지 거부가 아니다** (스펙 §6-3). 종료하지 않는 이유는, 권한이 느슨한 것이
 * 설정이 틀린 것과 다르기 때문이다 — 후자는 fail-closed(프로세스 종료)지만 전자는
 * 운영자가 의도했을 수 있고, 여기서 죽으면 복구 수단까지 막힌다.
 */
export type PermissionWarning = {
  readonly code: 'WORLD_READABLE' | 'OUTSIDE_HOME' | 'WRITABLE_BY_OTHERS'
  readonly message: string
}

/**
 * 상태 파일이 남에게 열려 있는지 본다.
 *
 * **순수 함수다** — `stat` 을 직접 부르지 않고 `mode` 를 인자로 받는다. 부팅 경로(서버·CLI)가
 * 파일시스템을 만지고 이 함수는 판정만 한다. 그래야 플랫폼·파일시스템 없이 판정 규칙을
 * 테스트할 수 있다.
 *
 * 플랫폼별 판정이 다른 이유(스펙 §6-3 · §9-8):
 * - **POSIX**: `0600` 으로 만들고, group/other 비트가 서 있으면 경고
 * - **Windows**: 대응하는 모드 비트가 없어 `fs.chmod` 가 사실상 무의미하다. 그래서
 *   **사용자 프로필 아래에 있는지만** 본다. ACL 강제는 슬라이스 1 범위 밖이다.
 *
 * @param filePath 점검할 상태 파일 경로
 * @param opts.platform `process.platform`
 * @param opts.home `os.homedir()`
 * @param opts.mode POSIX 에서 `fs.statSync(filePath).mode`. Windows 에서는 무시된다
 */
export function checkStatePermissions(
  filePath: string,
  opts: { readonly platform: string; readonly home: string; readonly mode?: number },
): PermissionWarning | undefined {
  if (opts.platform === 'win32') {
    return isUnderWin32(opts.home, filePath)
      ? undefined
      : {
          code: 'OUTSIDE_HOME',
          message:
            `상태 파일이 사용자 프로필 밖에 있다: ${filePath}\n` +
            'Windows 에서는 0600 상당의 ACL 을 강제하지 않는다 — 이 파일을 읽을 수 있는 ' +
            '사용자가 누구인지 직접 확인하라 (스펙 §9-8).',
      }
  }

  if (opts.mode === undefined) return undefined
  // group/other 의 어떤 비트라도 서 있으면 경고. 실행 비트까지 보는 이유는 상태 파일에
  // 실행 권한이 서 있을 이유가 없고, 그런 파일은 대개 잘못 만들어진 것이기 때문이다.
  const looseBits = opts.mode & 0o077
  if (looseBits === 0) return undefined
  return {
    code: 'WORLD_READABLE',
    message:
      `상태 파일 권한이 느슨하다: ${filePath} (mode ${(opts.mode & 0o777).toString(8)})\n` +
      '0600 이어야 한다: chmod 600 을 실행하라.',
  }
}

/**
 * 상태 디렉터리에 남이 쓸 수 있는지 본다. 감사와 신뢰 저장소의 보증은 «서비스 계정만 쓸 수 있다» 위에 선다
 * (GOVERNANCE §2-1) — 파일이 0600 이어도 디렉터리에 쓸 수 있으면 지우고 갈아 끼운다(B-198).
 *
 * 읽히기만 하는 것은 지적하지 않는다: 파일이 0600 이다. 디렉터리가 **다른 계정의 것**이거나 그 위의 디렉터리가 열려
 * 있는 것은 여기서 보지 못한다. Windows 는 대응하는 비트가 없어 위의 경로 점검이 대신한다.
 */
export function checkStateDirectory(
  dirPath: string,
  opts: { readonly platform: string; readonly mode: number | undefined },
): PermissionWarning | undefined {
  if (opts.platform === 'win32' || opts.mode === undefined || (opts.mode & 0o022) === 0) return undefined
  return {
    code: 'WRITABLE_BY_OTHERS',
    message:
      `상태 디렉터리에 다른 계정이 쓸 수 있다: ${dirPath} (mode ${(opts.mode & 0o7777).toString(8)})\n` +
      '감사 기록과 호스트 키 등록을 남이 갈아 끼울 수 있다: chmod go-w 를 실행하라.',
  }
}

/**
 * `child` 가 `parent` 아래에 있는가. 심링크는 해석하지 않는다 — 호출자가 realpath 를 넘긴다.
 *
 * **`path` 가 아니라 `path.win32` 를 쓴다.** 그냥 `path` 를 쓰면 *이 코드가 도는 플랫폼*의
 * 규칙을 적용하는데, 이 함수가 판정하는 것은 *대상 플랫폼*(win32)의 경로다. 리눅스에서
 * 이 함수를 부르면 `C:\Users\me\x` 가 백슬래시를 구분자로 보지 않아 **통째로 한 세그먼트**가
 * 되고 판정이 전부 뒤집힌다 — CI 가 리눅스면 조용히 다른 것을 검사하게 된다.
 *
 * 문자열 `startsWith` 로 구현하지 않는 이유는 `C:\Users\me2` 가 `C:\Users\me` 아래로
 * 오인되기 때문이다.
 */
function isUnderWin32(parent: string, child: string): boolean {
  const w = path.win32
  const rel = w.relative(w.resolve(parent), w.resolve(child))
  // 빈 문자열은 "같은 경로" — 파일이 홈 자신일 수는 없으므로 아래가 아니라고 본다.
  if (rel === '') return false
  // **첫 세그먼트가 `..` 일 때만 밖이다 (라운드95 B152-2).** `rel.startsWith('..')` 는 홈 아래의
  // `..tools` 같은 **이름**을 부모로 읽어 밖이라고 오진했다.
  const first = rel.split(/[\\/]/)[0]
  return first !== '..' && !w.isAbsolute(rel)
}
