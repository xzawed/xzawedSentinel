/**
 * **Windows 가 적은 이름과 다른 것을 여는 조각 — 잎 모듈이다** (설계 §4-2 · §4-3 · 1-C 최종 검토 m4).
 *
 * 두 표면이 같은 술어를 **부른다** — 모델이 준 로컬 조각(`transfer/paths.ts` 의 `localPathIssue`)과 `transfer.localRoot` 의
 * win32 부팅 판정(`config/schema.ts` 의 `localRootIssue`). 아무것도 가져오지 않는 잎이라 둘 다 이것을 가져올 수 있다 —
 * `schema.ts` 는 `paths.ts` 를 가져오지 못한다(그쪽이 `schema.ts` 를 가져온다). 사본을 두면 한쪽만 넓어진다.
 *
 *     끝 점 · 끝 공백   Windows 는 이름 끝의 점과 공백을 떼고 연다 — 적은 이름과 열리는 이름이 갈린다
 *     장치 이름         CON · PRN · AUX · NUL · COM0-9 · LPT0-9 · 위첨자 1·2·3 (확장자가 붙어도) — 파일이 아니라 장치다
 *     금지 문자         ? * < > | " — NTFS 가 이름에 받지 않는다. **루트 판정만** 부른다(아래 `hasWin32ForbiddenChar`)
 *
 * 저자 실측(Windows 11 · node v22.18.0 · 설계 §4-2): 끝 점 · 끝 공백 · `CON` · `nul.txt` 는 `realpathSync.native` 가
 * ENOENT 다. 그래서 조각이면 열 수 없는 이름이고, 루트면 영원히 자기 자신으로 풀리지 않는 죽은 설정이다(검토자 프로브
 * `probe-root-dead.mjs` — 부팅은 받았고 전송은 매번 CONFIG_INVALID 였다).
 */

/**
 * Windows 장치 이름. 정규식 **리터럴**이다 — 문자열로 적으면 백슬래시가 한 겹 더 필요하고, 그것을 틀리면 클래스가
 * 평범한 글자(`p`)를 문다(CLAUDE.md 「정규식 집합을 문자열로 적지 마라」). 플래그 `g` 가 없어 `.test` 에 상태가 없다.
 *
 * 설계 목록(CON PRN AUX NUL COM1-9 LPT1-9)에 `COM0` · `LPT0` · 위첨자 1·2·3(U+00B9 · U+00B2 · U+00B3)을 더했다 —
 * Windows 문서가 그것들도 예약으로 적는다. 더 막는 쪽이다(1-C 계획이 정한 것 14). `COM10` · `CONSOLE.txt` 는 접두가
 * 같을 뿐 장치가 아니다 — 이름 뒤에는 끝이나 `.` 만 올 수 있다.
 */
const WINDOWS_DEVICE_NAME = /^(con|prn|aux|nul|com[0-9\u00b9\u00b2\u00b3]|lpt[0-9\u00b9\u00b2\u00b3])(\..*)?$/i

/** 조각의 끝이 점이나 공백인가 — Windows 는 그것을 떼고 연다. */
export function endsWithDotOrSpace(segment: string): boolean {
  return segment.endsWith('.') || segment.endsWith(' ')
}

/**
 * 조각에 NTFS 가 이름에 쓰지 못하게 하는 문자(`? * < > | "`)가 있는가 (1-C 후속 판정 F2). 그런 이름의 디렉터리는 만들 수도
 * 열 수도 없다 — 루트면 `realpathSync.native` 가 ENOENT 라 영원히 풀리지 않는다. `:` 은 여기 없다(드라이브 뒤에서는 대체
 * 데이터 스트림이라 부르는 쪽이 따로 말한다). 제어문자는 `hasDeceptive` 가 먼저 문다.
 *
 * ⚠ **루트 판정만 부른다** — 로컬 조각 규칙(`localPathIssue`)은 설계 §4-2 의 목록이 정하고, 리눅스에서는 정상 이름이다.
 */
export function hasWin32ForbiddenChar(segment: string): boolean {
  return /[?*<>|"]/.test(segment)
}

/** 조각이 Windows 장치 이름인가 — 확장자가 붙어도(`nul.txt`) 장치다. */
export function isWindowsDeviceName(segment: string): boolean {
  return WINDOWS_DEVICE_NAME.test(segment)
}
