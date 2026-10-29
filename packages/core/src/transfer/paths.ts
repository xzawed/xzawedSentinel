import path from 'node:path'
import { remotePathIssue, DECEPTIVE_PATH_MSG, type PathPlatform } from '../config/schema.js'
import { hasDeceptive } from '../text/deceptive.js'
import { wireEncodableIssue } from '../wire/quote.js'
import { MAX_TRANSFER_PATH_CHARS } from './limits.js'

/**
 * **전송 경로 술어 — 순수 문자열 판정만 있다** (설계 §4-1 · §4-2 · §4-3 · [B-155]).
 *
 * 파일시스템도 네트워크도 건드리지 않는다. 그래서 플랫폼 분기를 **인자로** 받고(`path` 의 기본 모듈을 쓰지 않는다 —
 * 호스트가 시험의 분기를 정하면 리눅스 CI 가 win32 분기를 못 본다) 어느 호스트에서나 같은 답을 낸다.
 *
 *     로컬 조각 규칙     localPathIssue                                   모델이 준 `localPath` (§4-2)
 *     원격 어휘 포함     requestedRemoteIssue · remoteUnder · containingRemoteRoot   (§4-1)
 *     플랫폼 포함·부팅   isSameOrUnder · localRootBootIssue                          (§4-3 · §4-4)
 *
 * ⚠ **어느 것도 경계가 아니라 하한이다.** 로컬은 풀린(`realpath`) 경로로, 원격은 append 뒤에 풀린 경로로 다시
 * 판정한다(설계 §4-1 · §4-4). 여기서 통과한 문자열이 안전하다는 뜻이 아니다.
 *
 * 이 파일은 `config/schema.ts` 에서 가져오고 그 반대는 없다 — 부팅 술어(`remotePathIssue` · `localRootIssue`)는
 * 설정 게이트의 것이다.
 */

/**
 * 길이 상한(`MAX_TRANSFER_PATH_CHARS`, UTF-16 코드 유닛)을 넘는가. 로컬 조각 규칙과 원격 요청이 **같은 문장**을
 * 쓴다. 자르지 않고 거부한다 — 승인 화면에 잘린 경로가 오르면 사람이 보는 것과 원격에 가는 것이 갈린다.
 */
function tooLongIssue(p: string): string | undefined {
  if (p.length <= MAX_TRANSFER_PATH_CHARS) return undefined
  return `경로가 ${String(MAX_TRANSFER_PATH_CHARS)}자(UTF-16 코드 유닛)를 넘는다 — 잘린 경로를 승인하게 하지 않으려고 길이를 제한한다`
}

const LOCAL_RELATIVE_FORM_MSG =
  'transfer.localRoot 기준 상대 경로여야 하고 구분자는 "/" 하나다 — 절대 경로 · 드라이브 · 역슬래시 · ":" 는 쓸 수 없다'
const LOCAL_EMPTY_PART_MSG = '비어 있는 조각이 있다 — 빈 경로 · 연속된 "/" · 끝의 "/" 는 쓸 수 없다'
const LOCAL_DOT_PART_MSG =
  '"." 와 ".." 조각은 쓸 수 없다 — 경로는 쓴 그대로 하나의 형태여야 하고 루트 위로 오르면 안 된다'
const LOCAL_TRAILING_PART_MSG =
  '조각이 공백이나 "." 로 끝나면 안 된다 — Windows 는 끝의 공백·점을 떼어 다른 이름을 연다'
const LOCAL_DEVICE_PART_MSG =
  'Windows 장치 이름(CON · PRN · AUX · NUL · COM0-9 · LPT0-9, 확장자가 붙어도)은 쓸 수 없다 — 파일이 아니라 장치가 열린다'
/** 와이어 사유(`wireEncodableIssue`)에 덧붙이는 결과. 사유 자체는 그 함수의 문장 그대로다 — 문구도 사본을 두지 않는다. */
const LOCAL_WIRE_CONSEQUENCE_MSG = '승인 화면에 보인 이름과 로컬에서 실제로 열리거나 만들어지는 이름이 갈린다'

/**
 * Windows 장치 이름. 정규식 **리터럴**이다 — 문자열로 적으면 백슬래시가 한 겹 더 필요하고, 그것을 틀리면 클래스가
 * 평범한 글자(`p`)를 문다(CLAUDE.md 「정규식 집합을 문자열로 적지 마라」). 플래그 `g` 가 없어 `.test` 에 상태가 없다.
 *
 * 설계 목록(CON PRN AUX NUL COM1-9 LPT1-9)에 `COM0` · `LPT0` · 위첨자 1·2·3(U+00B9 · U+00B2 · U+00B3)을 더했다 —
 * Windows 문서가 그것들도 예약으로 적는다. 더 막는 쪽이다(1-C 계획이 정한 것 14). `COM10` · `CONSOLE.txt` 는 접두가
 * 같을 뿐 장치가 아니다 — 이름 뒤에는 끝이나 `.` 만 올 수 있다.
 */
const WINDOWS_DEVICE_NAME = /^(con|prn|aux|nul|com[0-9\u00b9\u00b2\u00b3]|lpt[0-9\u00b9\u00b2\u00b3])(\..*)?$/i

/**
 * **모델이 준 `localPath` 의 조각 규칙 — `transfer.localRoot` 기준 상대 경로이고 구분자는 `/` 하나다** (설계 §4-2).
 *
 *     전체   길이 ≤ MAX_TRANSFER_PATH_CHARS · 절대 경로가 아니다 · "\" 와 ":" 가 없다 · 기만 코드포인트(제어문자 포함)가 없다 ·
 *            와이어 정의역(NUL · 고립 서로게이트)이 아니다
 *     조각   비어 있지 않다 · "." / ".." 가 아니다 · 끝이 공백·점이 아니다 · Windows 장치 이름이 아니다
 *
 * **모든 플랫폼에서 같은 규칙이다** — 모델이 플랫폼 차이를 보지 않는다. 절대 경로를 받지 않는 이유는 그것이
 * **플랫폼 문법**이라서다: 드라이브 상대(`C:x`) · UNC · `\\?\` · 대체 데이터 스트림(`a:b`) · 끝 점 제거 · 장치 이름.
 * 이 규칙이 그 정의역을 표 하나로 셀 수 있게 줄인다.
 *
 * ⚠ **고립 서로게이트는 `hasDeceptive` 가 못 문다**(Cs 라서 Cc/Cf 가 아니다). 그것이 통과하면 승인 화면이 보여 준 이름과
 * `fs` 가 만드는 이름(U+FFFD 로 바뀐다)이 다른 파일이 된다 — "화면 ≠ 실제". 이 정의역의 주인은 `wire/quote.ts` 의
 * `wireEncodableIssue` 하나이고 원격 경로가 이미 그것을 부른다 — 여기서도 **부르고** 사본을 두지 않는다. NUL 은 위의
 * `hasDeceptive` 가 먼저 문다(Cc, 더 알맞은 문장). 근거와 실측은 `transfer-paths.test.ts` 의 「근거: UTF-8 인코딩은 …」.
 *
 * 사유 문장은 **고칠 형태**를 말한다(검토 초점 5) — 모델은 이 문장만 보고 다시 부른다. 입력 경로를 싣지 않는다.
 */
export function localPathIssue(rel: string): string | undefined {
  const tooLong = tooLongIssue(rel)
  if (tooLong !== undefined) return tooLong
  if (rel.startsWith('/') || rel.includes('\\') || rel.includes(':')) return LOCAL_RELATIVE_FORM_MSG
  // 제어문자의 정의는 `text/deceptive.ts` 하나다 — 여기서 클래스를 다시 쓰지 않는다(`resolver-singleton` 게이트가 문다).
  if (hasDeceptive(rel)) return DECEPTIVE_PATH_MSG
  const wire = wireEncodableIssue(rel)
  if (wire !== undefined) return `${wire}. ${LOCAL_WIRE_CONSEQUENCE_MSG}`
  for (const part of rel.split('/')) {
    if (part === '') return LOCAL_EMPTY_PART_MSG
    if (part === '.' || part === '..') return LOCAL_DOT_PART_MSG
    if (part.endsWith('.') || part.endsWith(' ')) return LOCAL_TRAILING_PART_MSG
    if (WINDOWS_DEVICE_NAME.test(part)) return LOCAL_DEVICE_PART_MSG
  }
  return undefined
}

/**
 * **모델이 준 `remotePath` 의 판정** (설계 §4-1): 길이 상한을 먼저 보고 `remotePathIssue` 를 부른다.
 *
 * `remoteRoots` 부팅 판정과 **같은 술어를 호출한다**(사본 없음). 원격 경로는 POSIX 다 — 라운드100 Q3 이 "모순" 이라고 한
 * `canonicalAbsPathIssue` 호출은 **로컬** 검사에 대한 말이었다.
 */
export function requestedRemoteIssue(p: string): string | undefined {
  return tooLongIssue(p) ?? remotePathIssue(p)
}

/**
 * **어휘 포함 — `root` 아래인가 (루트 자체는 아니다)** (설계 §4-1).
 *
 * 접두는 `root + '/'` 이지 `root` 가 아니다: `/srv/app` 은 `/srv/application` 을 담지 않는다(`allowlist.test.ts` 의
 * 형제 접두 사례). 루트 `/` 는 이미 구분자로 끝나므로 하나 더 붙이지 않는다 — 붙이면 `//` 가 되어 아무것도 물지
 * 못한다. `p !== root` 는 그 `/` 를 위한 줄이다(`'/'.startsWith('/')` 는 참이다).
 *
 * ⚠ **입력은 정규형 절대 경로여야 하고, 그것을 보증하는 것은 이 함수가 아니라 호출자다** — `requestedRemoteIssue` 와
 * `remoteRoots` 부팅 판정이 보증한다. 이 함수는 정규화하지 않으므로 비정규형은 여기서 걸러지지 않는다:
 * `/srv/app/../../etc/x` 는 접두가 맞아 `/srv/app` 아래로 읽힌다. 그래서 포함 판정은 `requestedRemoteIssue` 를 통과한
 * 값에만 부른다. 상대 경로만은 접두가 맞지 않아 거짓이 된다(루트 `/` 도 마찬가지다).
 */
export function remoteUnder(p: string, root: string): boolean {
  const prefix = root === '/' ? '/' : `${root}/`
  return p !== root && p.startsWith(prefix)
}

/**
 * `p` 를 담는 **가장 긴** 루트. 겹치는 루트(`/srv/app` 과 `/srv/app/releases`)에서는 가장 구체적인 쪽이 그 경로의
 * 루트다. 담는 루트가 없으면 `undefined` — 밖이다. 설계 §4-1: 밖이면 **거부이지 에스컬레이션이 아니다**(승인으로도 열
 * 수 없으므로 화면을 띄우지 않는다).
 */
export function containingRemoteRoot(p: string, roots: readonly string[]): string | undefined {
  let best: string | undefined
  for (const root of roots) {
    if (!remoteUnder(p, root)) continue
    if (best === undefined || root.length > best.length) best = root
  }
  return best
}

/**
 * **플랫폼 문법으로 본 "같거나 그 아래"** (설계 §4-3 · §4-4). 입력은 **이미 정규화된 절대 경로**(`realpath` 의 결과나
 * `path.resolve` 한 값)다 — 이 함수는 정규화하지 않는다. 같으면 참이다.
 *
 * `how` 는 **어느 쪽으로 틀려도 되는가**로 고른다.
 *
 *     'exact'   통과시키는 판정(루트 포함)    win32 에서도 대소문자를 가른다
 *     'fold'    거부하는 판정(천장 · 부팅)    win32 에서 대소문자를 접는다
 *
 * **거부 쪽만 접는다.** 통과 쪽을 접으면 대소문자를 가르는 NTFS 디렉터리에서 **다른 디렉터리를 루트 안으로 읽는다.**
 * 접는 쪽은 더 많이 거부할 뿐이라 틀려도 닫힌 쪽이다. posix 는 두 값이 같다 — 둘 다 문자열 그대로 가른다.
 *
 * win32 는 두 값 모두 먼저 `/` 를 `\` 로 맞춘다. 드라이브 루트(`C:\`)는 이미 구분자로 끝나므로 하나 더 붙이지 않는다.
 */
export function isSameOrUnder(
  child: string,
  parent: string,
  platform: PathPlatform,
  how: 'exact' | 'fold',
): boolean {
  const win32 = platform === 'win32'
  const separator = win32 ? '\\' : '/'
  let c = child
  let p = parent
  if (win32) {
    c = c.replaceAll('/', separator)
    p = p.replaceAll('/', separator)
    if (how === 'fold') {
      c = c.toLowerCase()
      p = p.toLowerCase()
    }
  }
  if (c === p) return true
  return c.startsWith(p.endsWith(separator) ? p : p + separator)
}

const LOCAL_ROOT_DEAD_MSG =
  'localRoot 가 설정 디렉터리와 같거나 그 안이다 — 모든 전송이 천장(설정 디렉터리 전체)에 걸려 거부되는 죽은 설정이다. 설정 디렉터리 밖의 디렉터리를 적으라'

/**
 * **`localRoot` 가 설정 디렉터리와 같거나 그 안이면 부팅 실패다** — 모든 전송이 천장(설정 디렉터리 전체)에 걸리는
 * **죽은 설정**이다(설계 §4-3 · 불변조건 9 의 원칙: 조용히 죽은 규칙보다 부팅 오류가 낫다).
 *
 * 설정 디렉터리는 스키마가 모르는 값(`configPath` 의 dirname)이라 `parseConfig` 가 아니라 **파싱 뒤의 부팅이** 본다
 * (설계 §4-3). 반대(설정 디렉터리가 루트 안)는 정상이다 — 그때를 위해 천장이 있다.
 *
 * 두 값을 **인자가 고른 플랫폼 모듈**(`path.posix` / `path.win32`)로 `resolve` 한 뒤 `'fold'` 로 본다 — 호스트 기본
 * `path` 를 쓰면 호스트가 분기를 고른다. `configDir` 는 해당 플랫폼의 절대 경로여야 한다 — 상대 경로는 호스트의 현재
 * 디렉터리로 풀려 답을 호스트가 정하게 된다. `localRoot` 의 모양은 `localRootIssue` 의 일이다. 사유는 경로를 싣지 않는다.
 */
export function localRootBootIssue(
  localRoot: string,
  configDir: string,
  platform: PathPlatform,
): string | undefined {
  const mod = platform === 'win32' ? path.win32 : path.posix
  return isSameOrUnder(mod.resolve(localRoot), mod.resolve(configDir), platform, 'fold')
    ? LOCAL_ROOT_DEAD_MSG
    : undefined
}
