import { isIPv6 } from 'node:net'
import path from 'node:path'
import { z } from 'zod'
import { MAX_AUTO_ALLOW_ARG_BYTES, hasDotDotSegment } from '../policy/rules.js'
import { MAX_TRANSFER_PATH_CHARS } from '../transfer/limits.js'
import { hasDeceptive } from '../text/deceptive.js'
import { endsWithDotOrSpace, hasWin32ForbiddenChar, isWindowsDeviceName } from '../transfer/win32-names.js'
import { wireEncodableIssue } from '../wire/quote.js'

/**
 * **영원히 매칭되지 않는 규칙을 부팅에서 거부한다 (R20-01, 라운드20).**
 *
 * `matchArgRule` 의 전역 가드는 규칙 종류와 무관하게 `..` 세그먼트와 4096바이트 초과를
 * 먼저 거부한다. 그래서 `{"arg": ".."}` 나 4097바이트짜리 `arg` 로 쓴 규칙은 등록은
 * 되는데 **절대 발동하지 않는다** — 부팅도 통과하고 경고도 없다. 운영자는 자기 규칙이
 * 죽은 줄 모른 채 "왜 승인을 물어보지" 라고 생각하게 된다.
 *
 * B-31 이 `pathUnder` 의 NUL·고립 서로게이트에서 세운 원칙 그대로다:
 * **조용히 죽은 규칙보다 부팅 오류가 낫다.**
 *
 * 판정 근거를 `policy/rules.js` 에서 가져오는 것이 핵심이다 — 부팅이 "죽었다" 고
 * 판정하는 기준과 매칭이 실제로 거부하는 기준이 **같은 함수**여야 한다. 갈리면
 * 한쪽만 고쳐졌을 때 죽은 규칙이 조용히 살아나거나 산 규칙이 조용히 죽는다.
 */
function deadRuleIssue(s: string): string | undefined {
  if (hasDotDotSegment(s)) {
    return '".." 세그먼트를 포함한다 — 전역 가드가 매칭 전에 거부하므로 이 규칙은 영원히 매칭되지 않는다'
  }
  if (Buffer.byteLength(s, 'utf8') > MAX_AUTO_ALLOW_ARG_BYTES) {
    return `${MAX_AUTO_ALLOW_ARG_BYTES}바이트를 넘는다 — 길이 상한을 넘는 인자는 auto-allow 되지 않으므로 이 규칙은 영원히 매칭되지 않는다`
  }
  /**
   * **와이어에 실을 수 없는 값은 죽은 규칙이다 (라운드68 G3-1).**
   *
   * `pathUnderIssue` 가 **이미** 같은 근거로 거부하고 있었는데(§4-1 이 그런 인자를
   * 먼저 거부한다) `arg`·`argv0` 에는 안 걸려 있었다 — 결정이 아니라 누락이다.
   * 실측: NUL 을 담은 `arg` 규칙은 부팅을 통과하고 매처도 물지만, `assemble` 이
   * `UNQUOTABLE_ARG` 로 죽인다. 그 규칙은 **영원히 발동하지 않는다.**
   *
   * ⚠ 여기서 닫는 것은 **와이어 정의역**(NUL · 고립 서로게이트)뿐이다. BiDi·zero-width
   * 같은 표시 계열은 와이어를 지나므로 죽은 규칙이 아니다 — 이름에서는 아래 `notDeceptive` 가 막는다.
   */
  const wire = wireEncodableIssue(s)
  if (wire !== undefined) {
    return `${wire} — §4-1 이 그런 인자를 이미 거부하므로 이 규칙은 영원히 매칭되지 않는다`
  }
  return undefined
}

/**
 * **정규형 절대경로인가 — 경로 모양 하나만 판정한다** ([B-40] · 소유자 결정 2026-09-19).
 *
 * `pathUnder` 와 `transfer.remoteRoots` 가 **같은 술어를 부른다.** 같은 문자열
 * `/srv/app/../..` 가 한쪽은 `CONFIG_INVALID`, 다른 쪽은 통과하던 비대칭이 [B-40] 이고,
 * 라운드83 이 비정규형 5종 전부에서 그것을 실측했다.
 *
 * ⚠ **`pathUnderIssue` 를 통째로 공유하지 않는 이유.** 그 함수에는 **allowlist 전용
 * 의미론**이 두 줄 섞여 있다 — `"/"` 금지("모든 절대 경로가 auto-allow 가 된다")와
 * 자식 길이 상한(매처가 `pathUnder + "/x"` 를 요구해서 생긴다). 전송 루트에는 매처도
 * auto-allow 도 없으므로 그 둘은 **거기서는 근거 없는 제약**이다. 공유하는 것은
 * 경로 모양뿐이다.
 *
 * ⚠ **`"/"` 는 여기서 통과한다.** 루트는 끝 슬래시를 가진 유일한 정규형이다.
 * `pathUnder` 쪽의 `"/"` 거부는 **호출자가 자기 의미론으로** 한다.
 *
 * ⚠ **와이어 정의역은 여기 두지 않는다** — 주인은 `wire/quote.js` 하나이고, 두 호출자가
 * 각자 자기 문장으로 덧붙인다(라운드68 A1: 사본을 두면 둘이 갈린다).
 */
export function canonicalAbsPathIssue(p: string): string | undefined {
  if (!p.startsWith('/')) return '절대 경로여야 한다'
  if (p !== '/' && p.endsWith('/')) {
    return '끝에 "/" 를 붙이지 않는다 — 정규형은 하나여야 한다'
  }
  if (path.posix.normalize(p) !== p) {
    return `정규형이 아니다: ${JSON.stringify(path.posix.normalize(p))} 로 정규화된다 — 규칙은 매칭 시점에 정규화되지 않으므로 쓴 그대로 검사된다`
  }
  return undefined
}

/**
 * `pathUnder` 규칙은 **정규형 절대경로만** 받는다 (스펙 §6-2 전역 가드 1).
 *
 * 초안은 매칭 시점에 `path.posix.normalize(rule.pathUnder)` 를 불렀다. 그러면 인자에는
 * "정규화 결과가 원본과 다르면 거부" 를 적용하면서 **규칙은 조용히 정규화**하는 비대칭이
 * 생기고, 규칙 한 줄이 allowlist 를 통째로 연다. 실측:
 *
 *     "/srv/app/../.."  → normalize → "/"
 *     → /etc/shadow · /root/.ssh/id_rsa · /home/u/.aws/credentials 전부 auto-allow
 *
 * 부팅에서 잡으면 **매칭 시점에 정규화할 일이 없어져 비대칭 자체가 사라진다.**
 *
 * 다섯 조건 중 뒤 둘은 Grok 라운드15 가 A안에 더한 것이다:
 * - **끝의 `/` 금지**: `"/var/log/"` 는 정규화 항등이라 그냥은 통과하는데 `"/var/log"` 와
 *   같은 범위다. 같은 범위에 표기가 둘이면 정규형이 둘인 셈이고, 그게 없애려던 것이다.
 * - **NUL·고립 서로게이트 금지**: §4-1 이 그런 *인자*를 이미 거부하므로 그런 규칙은
 *   **영원히 매칭되지 않는다.** 조용히 죽은 규칙보다 부팅 오류가 낫다. 그 정의역의
 *   주인은 `wire/quote.js` 하나다 — 여기 사본을 두면 둘이 갈린다(라운드68 A1).
 *
 * 라운드68 이 **여섯째**를 더했다: 가장 짧은 자식조차 전역 가드의 길이 상한을 넘으면
 * 그 규칙도 영원히 매칭되지 않는다(G1-1).
 *
 * ⚠ **export 인 이유 (R28-M2, 라운드28).**
 *
 * 아래 주석은 이 함수의 두 줄이 mutation 에서 생존한다는 것을 이미 알고 있었고
 * "재사용될 때 스키마 없이도 완전해야 한다" 를 이유로 들었다. 그런데 정작 그 완전성을
 * 확인하는 자리가 없었다 — `ArgRuleSchema` 를 통해서만 관측되므로 `startsWith('/')` 를
 * 지워도 625 테스트가 전부 초록이었다(실측). **검사받지 않는 방어는 다음 사람이 지운다.**
 *
 * 그래서 계약을 직접 테스트할 수 있게 연다.
 */
export function pathUnderIssue(p: string): string | undefined {
  // `p === '/'` 는 아래 `canonicalAbsPathIssue` 의 끝 슬래시 검사가 **잡지 않는다** —
  // 루트는 그 자체가 정규형이고, 그래서 공유 술어는 그것을 통과시킨다([B-40] 소유자
  // 결정). 여기서 먼저 거부하는 이유는 **allowlist 의미론**이다: `"/"` 를 받으면
  // 모든 절대 경로가 auto-allow 가 되어 allowlist 자체가 무의미해진다.
  //
  // ⚠ 이 줄을 공유 술어로 밀지 마라. 전송 루트에는 그 뜻이 없다.
  if (p === '/') {
    return '"/" 는 모든 절대 경로를 auto-allow 로 만들어 allowlist 를 무의미하게 한다 — 그것이 의도면 anyOne 을 쓰라'
  }
  const shape = canonicalAbsPathIssue(p)
  if (shape !== undefined) return shape
  const wire = wireEncodableIssue(p)
  if (wire !== undefined) {
    return `${wire} — 그런 인자는 §4-1 이 이미 거부하므로 이 규칙은 영원히 매칭되지 않는다`
  }
  /**
   * **매처는 자식을 요구한다 (라운드68 G1-1).**
   *
   * `matchArgRule` 은 `arg.startsWith(pathUnder + "/")` 다 — 가장 짧은 매칭 인자가
   * `pathUnder` + 2바이트(구분자 + 한 글자)이고, 그것이 전역 가드의 상한을 넘으면
   * 규칙은 **영원히 발동하지 않는다.** 실측:
   *
   *     pathUnder 4094B → child 4096B → 매처 true
   *     pathUnder 4095B → child 4097B → 매처 false   ← 게이트는 통과시켰다
   */
  if (Buffer.byteLength(p, 'utf8') + 2 > MAX_AUTO_ALLOW_ARG_BYTES) {
    return `가장 짧은 자식 인자조차 ${MAX_AUTO_ALLOW_ARG_BYTES}바이트를 넘는다 — 매칭은 자식(구분자 + 최소 한 글자)을 요구하므로 이 규칙은 영원히 매칭되지 않는다`
  }
  return undefined
}

/**
 * **중첩 수량자를 부팅에서 거부한다 (B-6 재판정, 라운드19).**
 *
 * `argPattern` 은 운영자가 쓰지만 **매칭당하는 argv 는 모델이 만든다** — 방아쇠가 신뢰
 * 경계 밖이다. B-6 은 이것을 `DEFERRED` 로 두고 근거를 "인자 길이 상한 4096 이 지수를
 * 줄인다" 로 적었는데, 실측이 그 서술을 무너뜨린다 (node v24.14.1):
 *
 *     (a+)+$   인자 29B → 1,741 ms · 31B → 7,921 ms · 32B → 15,040 ms   (1바이트당 2배)
 *
 * **폭발 지점이 31바이트다.** 4096 은 그보다 132배 위이므로 길이 상한이 주는 실질 완화는
 * 0이다. 그래서 완화가 아니라 **부팅 거부**로 간다 — B-31 이 `pathUnder` 에서 세운
 * "조용히 죽은 규칙보다 부팅 오류가 낫다" 와 같은 원칙이다.
 *
 * 규칙은 하나뿐이다: **수량자가 걸린 그룹 안에 또 수량자가 있으면 거부.** 실측으로 고른
 * 경계다(인자 24바이트 기준). 아래 표에는 오탐이 없지만 `(?:\d+\.)+\d+` 처럼 폭발하지 않는 꼴도 거부한다([B-171]):
 *
 *     거부                          허용
 *     (a+)+$      1,043.9 ms       a+$               0.0 ms
 *     (a*)*$      1,771.9 ms       (a+)$             0.0 ms
 *     ([a-z]+)*$    871.9 ms       (abc|def)+$       0.0 ms
 *     (a|a?)+$    6,761.2 ms       [a-z]+\.log$      0.0 ms
 *     (a{1,3})+$    157.6 ms       nginx|nginx-full  0.0 ms
 *
 * (위 표는 이 게이트의 경계를 고를 때 잰 것이라 **끝 앵커만 단** `…$` 형태다. 제품 매처는
 * `^(?:p)$` 로 감싼다(B-32) — 그 형태의 실측은 스펙 §9-14 한 곳에만 둔다.)
 *
 * **이 게이트가 막지 못하는 것 — 교대 중복.** `(a|aa)+` 는 중첩 수량자가 없어 통과하지만
 * 지수 시간이다. 교대의 겹침 판정은 정적으로 어렵고, 잡으려면 `(abc|def)+` 같은 정상
 * 규칙까지 거부해야 한다. **그래서 B-6 은 부팅 경고 유지로 닫혔다**(2026-10-27 소유자 결정) —
 * 근본 해결은 선형 엔진(RE2)이거나 매칭 시간 예산이며 둘 다 슬라이스 1 밖이다.
 */
function nestedQuantifierIssue(p: string): string | undefined {
  // 수량자 길이를 돌려준다(0 이면 수량자가 아니다). `{` 는 `{n}`·`{n,}`·`{n,m}` 만 센다 —
  // 그 밖의 `{` 는 u 플래그에서 컴파일 오류이고 그건 위 컴파일 검사가 이미 잡는다.
  const quantifierLength = (k: number): number => {
    const c = p[k]
    if (c === '*' || c === '+' || c === '?') return 1
    if (c === '{') {
      const m = /^\{\d+(?:,\d*)?\}/.exec(p.slice(k))
      return m === null ? 0 : m[0].length
    }
    return 0
  }

  // 그룹마다 "안에 수량자가 있었나" 를 들고 다닌다. 닫을 때 뒤에 수량자가 붙어 있으면
  // 그것이 중첩이다. 그룹이 수량자 없이 닫히면 안쪽 사실을 바깥으로 올린다 — `((a+))+`
  // 처럼 한 겹 더 감싸도 같은 판정이 나와야 한다.
  const stack: { hasQuantifier: boolean }[] = [{ hasQuantifier: false }]
  const markTop = (): void => {
    const top = stack[stack.length - 1]
    if (top !== undefined) top.hasQuantifier = true
  }

  let i = 0
  while (i < p.length) {
    const c = p[i]

    // 이스케이프된 것은 리터럴이다. `a\+\+` 의 `+` 는 수량자가 아니다.
    if (c === '\\') {
      i += 2
      continue
    }

    // 문자 클래스 안에서는 `+`·`*` 가 리터럴이다. `[a-z+]` 를 수량자로 세면 오탐이 난다.
    if (c === '[') {
      i++
      while (i < p.length && p[i] !== ']') {
        if (p[i] === '\\') i++
        i++
      }
      i++
      const q = quantifierLength(i)
      if (q > 0) {
        markTop()
        i += q
      }
      continue
    }

    if (c === '(') {
      i++
      // `(?:` · `(?=` · `(?!` · `(?<=` · `(?<!` · `(?<name>` 의 `?` 는 수량자가 아니다.
      const m = /^\?(?::|=|!|<=|<!|<[A-Za-z_$][\w$]*>)/.exec(p.slice(i))
      if (m !== null) i += m[0].length
      stack.push({ hasQuantifier: false })
      continue
    }

    if (c === ')') {
      i++
      const frame = stack.pop()
      const parent = stack[stack.length - 1]
      // 불균형 괄호는 여기서 판정하지 않는다 — 위의 bare 컴파일이 이미 거부했다(B-32).
      if (frame === undefined || parent === undefined) return undefined
      const q = quantifierLength(i)
      if (q > 0) {
        if (frame.hasQuantifier) {
          return '중첩 수량자를 포함한다 — 수량자가 걸린 그룹 안에 또 수량자가 있으면 백트래킹이 지수로 폭발한다. 인자는 모델이 만들며 31바이트에 7.9초가 걸린다(실측). 예: (a+)+ → a+'
        }
        parent.hasQuantifier = true
        i += q
      } else if (frame.hasQuantifier) {
        parent.hasQuantifier = true
      }
      continue
    }

    const q = quantifierLength(i)
    if (q > 0) {
      markTop()
      i += q
      continue
    }
    i++
  }
  return undefined
}

/**
 * `tenantId` 는 상태 파일명의 조각이 된다 — `state/<tenantId>.json` ·
 * `state/audit/<tenantId>.jsonl` (스펙 §6-3). 제한하지 않으면 상태 파일이 의도한 디렉터리
 * 밖에 쓰인다. 실측:
 *
 *     "../evil"               → ~/.sentinel-ssh/evil.json          (state 밖)
 *     "foo/../../etc/passwd"  → ~/.sentinel-ssh/etc/passwd.json    (두 단계 위)
 *
 * 운영자가 쓰는 값이라 외부 공격 경로는 아니지만, **설정 게이트는 이 설계가 fail-closed
 * 라고 약속한 유일한 지점**이다(불변조건 9).
 *
 * 첫 글자를 영숫자로 강제해 `..` 과 `.hidden` 을 함께 막는다. ASCII 로 좁혀 NFC/NFD
 * 파일명 충돌도 없앤다 — 슬라이스 1에 유니코드 테넌트 id 가 필요한 이유가 없다.
 *
 * **소문자만 받는다 (B-66, 라운드29).** 초판은 `Team_A` 를 받았는데 대소문자 무시
 * 파일시스템(Windows · 기본 macOS)에서 `Team_A.json` 과 `team_a.json` 이 **같은 파일**이다.
 * 서로 다른 두 테넌트가 한 신뢰 저장소를 공유하게 되고, 그것은 격리가 파일명 층에서
 * 무너지는 것이다. 소비 측에서 소문자로 접으면 **조용한 병합**이 되므로 그렇게 하지
 * 않는다 — 부팅에서 거부한다(불변조건 9: 조용히 죽은 규칙보다 부팅 오류가 낫다).
 *
 * **소비 측 이중 방어가 이제 있다** — `ssh/trust-store.ts` 가 상태 경로를 조립하기 전에
 * `isValidTenantId` 를 부른다(B-27). 중요한 것은 그것이 **같은 술어**라는 점이다.
 * 라운드29 실측: 계획 스니펫의 `path.basename` 중화는 `../evil` 을 거부하지 않고
 * `evil.json` 으로 **바꿔** 써서, 탈출은 막으면서 두 테넌트를 한 파일로 합쳤다.
 * 더 느슨한 두 번째 술어는 첫 번째를 보증하지 못한다.
 */
const TENANT_ID = /^[a-z0-9][a-z0-9._-]{0,63}$/

/**
 * `tenantId` 판정의 **단일 정의**. 부팅 게이트(zod)와 상태 경로 조립이 이것을 공유한다 —
 * `policy/rules.ts` 가 부팅 거부와 매칭에 같은 함수를 쓰게 한 것과 같은 이유다.
 */
export function isValidTenantId(t: string): boolean {
  return TENANT_ID.test(t)
}

/**
 * 클라이언트 idle 타임아웃(30분)과 서버 실행 한도의 관계 (스펙 §6-5).
 *
 * 상한이 idle 과 **같으면 안 된다**. 서버가 먼저 타임아웃해야 제대로 된 오류를 돌려주고
 * 감사에 결말이 남는다 — 클라이언트가 먼저 포기하면 `audit.end` 없이 끊긴다.
 * 여유 60초가 그 차이다.
 */
const CLIENT_IDLE_MS = 1_800_000
/**
 * **export 하는 이유 (B-24 · 라운드39).** 요청이 들고 오는 `intent.timeoutMs` 도 같은
 * 범위를 써야 하고, MCP 툴 스키마도 같은 범위를 써야 한다. 리터럴을 세 군데에 다시
 * 적으면 하나만 고쳐진다 — 그러면 **설정으로는 못 넣는 값을 요청으로 넣을 수 있게 된다.**
 */
export const MAX_TIMEOUT_MS = CLIENT_IDLE_MS - 60_000 // 1,740,000 (29분)
export const MIN_TIMEOUT_MS = 1_000

/**
 * `intent.timeoutMs` 가 쓸 수 있는 값인가. **`defaultTimeoutMs` 와 같은 술어**다.
 *
 * 상한이 없으면 32비트를 넘는 값에서 Node `setTimeout` 이 **1ms 로 접는다**(실측:
 * TimeoutOverflowWarning). 그러면 타임아웃이 길어지는 게 아니라 사라지고 모든 명령이
 * 즉시 `timedOut` 이 된다 — 정반대로 동작한다.
 */
export function isValidTimeoutMs(ms: number): boolean {
  return Number.isInteger(ms) && ms >= MIN_TIMEOUT_MS && ms <= MAX_TIMEOUT_MS
}

/**
 * **기만 코드포인트는 부팅을 통과하지 못한다 (B-129 · 라운드82).**
 *
 * 불변조건 9 의 자리다. 이 술어가 없으면 NUL·BiDi·zero-width 가 설정에 눌러앉고,
 * 그것들이 가는 곳은 **사람이 읽는 표면**(승인 화면 · 운영자 stderr · 감사)과
 * **연결 문자열**(ssh2 `host`·`username`)이다.
 *
 * ⚠ **`hostname` 이 이론이 아닌 이유**: Node 의 IDNA 매핑이 zero-width 를 **지운다.**
 * 실측 `domainToASCII('exam<ZWSP>ple.com') === 'example.com'` — 설정의 두 값이 같은
 * 곳에 접속하는데 신뢰 저장소는 원시 문자열로 키잉한다(라운드81 이 `hostId` 만
 * 정준화했고 `hostname` 은 퓨니코드 접힘 위험 때문에 의도적으로 두었다).
 * 한 호스트에 **두 개의 신뢰 슬롯**이 생긴다.
 *
 * ⚠ **거부지 스트립이 아니다.** 지우면 두 이름이 **합쳐지고** 파일과 로드된 설정이
 * 갈린다 — 불변조건 9 는 부분 로드를 금지한다.
 *
 * ⚠ **`argPattern` 에는 걸지 않는다.** 정규식 소스는 연결 문자열도 사람이 읽는
 * 표면도 아니다. 인자에 온 기만 코드포인트는 와이어를 지나고(와이어는 NUL · 고립
 * 서로게이트만 거부한다) 승인 화면이 이스케이프해 보인다. 감사에는 값 그대로 남는다.
 * `tenantId` 도 걸지 않는다 — 이미 정규식이 닫는다(실측: 표본 전부 거부).
 */
const notDeceptive = (v: string): boolean => !hasDeceptive(v)
const DECEPTIVE_MSG =
  '제어문자·BiDi·zero-width 등 보이지 않는 문자(이모지에 딸린 U+FE0F 포함)는 설정에 쓸 수 없다 — 사람이 읽는 이름과 실제 접속 대상이 갈린다. IDN 은 punycode(xn--…)로 적으라'

/**
 * 붙을 수 없는 이름을 부팅에서 거른다(B-197). `deploy@h` · `h:22` · `[::1]` 은 전부 스키마를 지나 첫 연결에서야
 * 「이름을 찾을 수 없다」 로 죽는다. IPv6 만 `:` 를 가질 수 있다.
 */
const connectable = (v: string): boolean => !/[\s@/[\]*]/u.test(v) && (!v.includes(':') || isIPv6(v))
const CONNECTABLE_MSG =
  '이름이나 IP 만 적는다 — 사용자와 포트는 각자의 칸에, IPv6 는 대괄호 없이 적는다. 공백과 * 는 쓸 수 없다'

export const AuthSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('agent') }).strict(),
  z
    .object({
      kind: z.literal('key'),
      identityFile: z.string().min(1).refine(notDeceptive, DECEPTIVE_MSG),
    })
    .strict(),
])

export const HostSchema = z
  .object({
    id: z.string().min(1).refine(notDeceptive, DECEPTIVE_MSG),
    hostname: z.string().min(1).refine(notDeceptive, DECEPTIVE_MSG).refine(connectable, CONNECTABLE_MSG),
    port: z.number().int().min(1).max(65535).default(22),
    user: z
      .string()
      .min(1)
      .refine(notDeceptive, DECEPTIVE_MSG)
      .refine((v) => v.trim() === v, '앞뒤에 공백이 있다'),
    auth: AuthSchema,
    shellFamily: z.literal('posix-sh').default('posix-sh'),
    defaultTimeoutMs: z.number().int().min(MIN_TIMEOUT_MS).max(MAX_TIMEOUT_MS).default(120_000),
    maxOutputBytes: z.number().int().min(1_024).max(10_485_760).default(102_400),
  })
  .strict()

export const ArgRuleSchema = z.union([
  z.object({ arg: z.string().refine(notDeceptive, DECEPTIVE_MSG) }).strict(),
  /**
   * ⚠ **이 패턴은 모델이 보낸 인자에 대해 실행된다** — 운영자 정직 가정 밖이다(B-6).
   *
   * 중첩 반복(`(a+)+`)은 `nestedQuantifierIssue` 가 부팅에서 거부한다. 그래도 정규식을
   * 쓸 때는 백트래킹을 생각하라 — 게이트가 막지 못하는 교대 중복(`(a|aa)+`)이 남아 있고
   * 지수 시간이다(실측은 스펙 §9-14). 가능하면 `arg`(정확 일치)나 `pathUnder` 를 쓰라.
   *
   * 200자 상한은 ReDoS 완화가 아니라 오류 메시지 크기 통제다 — 폭발은 6자 패턴으로 난다.
   */
  z.object({ argPattern: z.string().min(1).max(200) }).strict(),
  z.object({ pathUnder: z.string().startsWith('/').refine(notDeceptive, DECEPTIVE_MSG) }).strict(),
  z.object({ anyOne: z.literal(true) }).strict(),
], { error: '인자 규칙은 arg · argPattern · pathUnder · anyOne 가운데 정확히 하나만 갖는다' })

export const AllowRuleSchema = z
  .object({
    argv0: z.string().min(1).refine(notDeceptive, DECEPTIVE_MSG),
    args: z.array(ArgRuleSchema),
  })
  .strict()

/**
 * **경로 문법의 플랫폼.** 로컬 경로 술어는 이것을 **인자로** 받는다 (설계 §4-3).
 *
 * 술어 안에서 `process.platform` 을 읽으면 분기를 호스트가 고른다 — 윈도우 개발기가 초록인 채로 리눅스 CI 가
 * win32 분기를 한 번도 못 보고(또는 그 반대), 그 틈이 곧 "로컬이 초록인데 CI 가 빨갛다" 다. 인자로 받으면 두
 * 분기가 어느 호스트에서나 시험된다.
 */
export type PathPlatform = 'posix' | 'win32'

/**
 * 이 프로세스의 플랫폼. **기본값으로만 쓴다** — `parseConfig(raw, platform = HOST_PLATFORM)` 이 부팅의 길이고,
 * 술어 안에서는 읽지 않는다(위).
 */
export const HOST_PLATFORM: PathPlatform = process.platform === 'win32' ? 'win32' : 'posix'

/**
 * 전송 경로가 기만 코드포인트(제어문자 · BiDi · zero-width · 줄 구분자)를 담았을 때의 사유.
 *
 * 한 문장이 설정값(`remoteRoots` · `localRoot`)과 모델이 보낸 경로(원격 `remotePath` · 로컬 조각) **양쪽에서**
 * 읽히므로 "경로" 라고만 말한다. 값을 되풀이하지 않는다 — 되풀이하면 사유가 그 문자를 사람이 읽는 표면으로
 * 실어 나른다.
 */
export const DECEPTIVE_PATH_MSG =
  '제어문자·BiDi·zero-width 등 보이지 않는 문자(이모지에 딸린 U+FE0F 포함)를 담은 경로는 쓸 수 없다 — 사람이 읽는 경로와 실제 경로가 갈린다'

/**
 * **원격 경로의 단일 판정 — `remoteRoots` 부팅 판정과 모델이 보낸 `remotePath` 가 같이 부른다**
 * (설계 §4-1 · 1-C 계획이 정한 것 4).
 *
 * 모양(`canonicalAbsPathIssue`) → 와이어 정의역(`wireEncodableIssue`) → 표시 정의역(기만 코드포인트) 순이다.
 * 앞의 둘은 `pathUnderIssue` 도 부르는 공유 술어이고 **셋째 절이 전송 표면의 것**이다: 전송 경로는 이제 승인
 * 화면에 가므로 사람이 읽는 경로와 실제 경로가 갈리면 안 된다([B-129] 가 사람이 읽는 표면으로 가는 설정에 세운
 * 원칙). BiDi · zero-width 는 와이어를 **무사히 건너므로** 와이어 절이 대신 막아 주지 않는다.
 *
 * ⚠ **두 표면이 같은 함수를 호출한다.** 한쪽에 사본을 두면 같은 입력을 부팅은 받고 요청은 거부하는(또는 그
 * 반대의) 틈이 생긴다. `config.test.ts` 의 B-40 블록이 비정규형 다섯 모양에서 부팅 사유와 요청 사유가 같은
 * 문장인지 본다.
 */
export function remotePathIssue(p: string): string | undefined {
  const shape = canonicalAbsPathIssue(p)
  if (shape !== undefined) return shape
  const wire = wireEncodableIssue(p)
  if (wire !== undefined) return wire
  return hasDeceptive(p) ? DECEPTIVE_PATH_MSG : undefined
}

/**
 * 어떤 요청도 담지 못하는 루트인가 — 조용히 죽은 설정이다(소유자 결정 2026-12-27 · [B-162]). 그 아래의 가장 짧은 경로는 구분자와 한
 * 글자를 더한 것이고, 요청의 길이 상한(`requestedRemoteIssue`)이 그것도 거부한다. 두 상한이 갈리지 않는지는 `config.test.ts` 가
 * 요청 쪽 판정에 물어서 본다.
 */
const tooLongRootIssue = (root: string): string | undefined =>
  root.length + '/x'.length > MAX_TRANSFER_PATH_CHARS
    ? `너무 길다 — 요청 경로는 ${String(MAX_TRANSFER_PATH_CHARS)}자(UTF-16 코드 유닛)까지라 이 루트 아래의 경로를 하나도 요청할 수 없다`
    : undefined

const ROOT_TRAILING_SEPARATOR_MSG =
  '끝에 구분자를 붙이지 않는다 — 정규형은 하나여야 한다 (예외는 루트 자체뿐이다)'
const ROOT_NON_CANONICAL_MSG =
  '정규형이 아니다 — ".." · "." · 연속된 구분자가 없는 정규형을 적어야 한다 (비정규형은 루트를 다른 곳으로 겨눌 수 있다)'
const POSIX_ROOT_ABSOLUTE_MSG = '절대 경로여야 한다 — 이 플랫폼(posix)의 절대 경로는 "/" 로 시작한다'
const WIN32_ROOT_UNC_MSG =
  'UNC 경로와 장치 경로(역슬래시 둘로 시작하는 경로)는 쓸 수 없다 — 드라이브 절대 경로를 적으라 (예: C:/work)'
const WIN32_ROOT_DRIVE_MSG =
  '드라이브 절대 경로여야 한다 (예: C:/work) — 드라이브 없는 경로 · 드라이브 상대 경로 · 상대 경로는 쓸 수 없다'
/** 와이어 사유(`wireEncodableIssue`)에 덧붙이는 결과. 사유 자체는 그 함수의 문장 그대로다 — 문구도 사본을 두지 않는다. */
const ROOT_WIRE_CONSEQUENCE_MSG = '설정에 적은 이름과 파일시스템이 여는 이름이 갈린다 — 이름을 고쳐 적으라'
/** win32 조각 규칙의 결과 — 그 루트는 적은 이름으로 영원히 풀리지 않아 모든 전송이 전송 시점에 실패한다(죽은 설정). */
const WIN32_ROOT_DEAD_SUFFIX = '그 루트는 적은 이름으로 풀리지 않아 모든 전송이 실패하는 죽은 설정이다. 실제 디렉터리 이름을 적으라'
const WIN32_ROOT_STREAM_MSG = `드라이브 뒤의 조각에 ":" 를 쓸 수 없다 — Windows 는 그것을 대체 데이터 스트림으로 읽는다. ${WIN32_ROOT_DEAD_SUFFIX}`
const WIN32_ROOT_FORBIDDEN_MSG = `조각에 NTFS 가 이름에 쓰지 못하게 하는 문자(? * < > | ")가 있다 — 그런 이름의 디렉터리는 만들 수도 열 수도 없다. ${WIN32_ROOT_DEAD_SUFFIX}`
const WIN32_ROOT_TRAILING_MSG = `조각이 공백이나 "." 로 끝나면 안 된다 — Windows 는 끝의 공백·점을 떼어 다른 이름을 연다. ${WIN32_ROOT_DEAD_SUFFIX}`
const WIN32_ROOT_DEVICE_MSG = `Windows 장치 이름(CON · PRN · AUX · NUL · COM0-9 · LPT0-9, 확장자가 붙어도)인 조각은 쓸 수 없다 — 디렉터리가 아니라 장치를 가리킨다. ${WIN32_ROOT_DEAD_SUFFIX}`

function posixRootShapeIssue(p: string): string | undefined {
  if (!p.startsWith('/')) return POSIX_ROOT_ABSOLUTE_MSG
  if (p !== '/' && p.endsWith('/')) return ROOT_TRAILING_SEPARATOR_MSG
  if (path.posix.normalize(p) !== p) return ROOT_NON_CANONICAL_MSG
  return undefined
}

function win32RootShapeIssue(p: string): string | undefined {
  // 순서가 계약이다 — 정규화에 기대지 않는다. `path.win32.normalize` 는 끝 구분자(`C:\a\`)와 장치 경로(`\\?\C:\a` ·
  // `\\.\C:\a`)를 **항등**으로 두고 셋 다 `isAbsolute` 가 참이며, `/srv/x` 는 `\srv\x` 로 바꿔 `isAbsolute` 를 참으로
  // 만든다(루트 `\`). 그래서 정규화 항등만 보면 넷이 다 통과한다 — 앞의 세 검사가 그것들을 먼저 거른다.
  if (p.startsWith('\\\\')) return WIN32_ROOT_UNC_MSG
  if (!/^[A-Za-z]:[\\/]/.test(p)) return WIN32_ROOT_DRIVE_MSG
  const isDriveRoot = p.length === 3
  if (!isDriveRoot && /[\\/]$/.test(p)) return ROOT_TRAILING_SEPARATOR_MSG
  const separatorNormalized = p.replaceAll('/', '\\')
  if (path.win32.normalize(separatorNormalized) !== separatorNormalized) return ROOT_NON_CANONICAL_MSG
  // **드라이브 뒤의 조각마다** — Windows 가 적은 이름과 다른 것을 여는 조각이면 그 루트는 영원히 자기 자신으로 풀리지 않는다
  // (최종 검토 m4 · 검토자 프로브: 부팅은 받았고 전송은 매번 CONFIG_INVALID 였다). 정규화는 이것들을 항등으로 둔다. 끝
  // 점·공백과 장치 이름은 로컬 조각 규칙과 **같은 잎 술어**를 부른다(`transfer/win32-names.ts` — 사본을 두지 않는다). NTFS 금지
  // 문자(`? * < > | "`)도 같은 잎 모듈의 술어지만 루트만 부른다(후속 판정 F2 — 로컬 조각 규칙은 설계 §4-2 의 목록이 정한다).
  if (isDriveRoot) return undefined
  for (const segment of separatorNormalized.slice(3).split('\\')) {
    if (segment.includes(':')) return WIN32_ROOT_STREAM_MSG
    if (hasWin32ForbiddenChar(segment)) return WIN32_ROOT_FORBIDDEN_MSG
    if (endsWithDotOrSpace(segment)) return WIN32_ROOT_TRAILING_MSG
    if (isWindowsDeviceName(segment)) return WIN32_ROOT_DEVICE_MSG
  }
  return undefined
}

/**
 * **`transfer.localRoot` 의 부팅 판정 — 플랫폼별 정규 절대 경로만 받는다** (설계 §4-3 · [B-155] · 1-C 결정 3).
 *
 *     posix   `/` 로 시작 · `path.posix.normalize` 항등 · 끝 `/` 없음 (`/` 자체는 통과)
 *     win32   드라이브 절대(`X:\` 또는 `X:/`) · 구분자를 `\` 로 바꾼 값이 `path.win32.normalize` 항등 ·
 *             끝 구분자 없음(드라이브 루트는 통과) · UNC 와 장치 경로(`\\?\` · `\\.\`) 거부
 *
 * ⚠ **win32 는 드라이브 뒤의 조각마다** 끝 점·공백 · `:`(대체 데이터 스트림) · NTFS 금지 문자(`? * < > | "`) · 장치 이름을
 * 거부한다 (최종 검토 m4 · 후속 판정 F2). 그런 루트는 적은 이름으로 영원히 풀리지 않아 전송마다 `CONFIG_INVALID` 로 실패한다 —
 * 조용히 죽은 설정보다 부팅 오류가 낫다(불변조건 9). 끝 점·공백과 장치 이름은 로컬 조각 규칙과 같은 잎 술어
 * (`transfer/win32-names.ts`)다. 금지 문자 술어도 그 모듈에 있지만 루트만 부른다.
 *
 * ⚠ **`canonicalAbsPathIssue` 를 부르지 않는다** (결정 3). 그것은 POSIX 술어라 Windows 경로(`C:/w`)를 거부한다.
 * **`C:/w` 는 win32 에서 통과한다** — 운영자가 JSON 에 백슬래시를 이스케이프해 적게 만들지 않는다.
 *
 * ⚠ **넓이는 판정하지 않는다** — `/` 도 `C:\` 도 통과한다([B-40] 과 같은 원칙). 넓이와 무관하게 막는 것이 천장이다.
 * 존재도 보지 않는다 — 디렉터리는 나중에 만들 수 있고, 링크를 거치는지는 전송 시점의 `realpath` 비교가 본다(설계 §4-3).
 *
 * 기만 코드포인트는 원격 경로와 같은 절·같은 문장으로 거부한다(`DECEPTIVE_PATH_MSG`). 사유는 값을 싣지 않는다.
 *
 * ⚠ **와이어 정의역(NUL · 고립 서로게이트)도 거른다 — `wireEncodableIssue` 를 부른다.** 고립 서로게이트는 `hasDeceptive` 가
 * 못 물고(Cs), `fs` 는 그것을 U+FFFD 이름으로 바꿔 연다 — 설정에 적은 이름과 열리는 이름이 다른 **쓸 수 없는 루트**,
 * 곧 죽은 설정이다(불변조건 9: 조용히 죽은 설정보다 부팅 오류가 낫다). `remoteRoots` 는 같은 정의역을 `remotePathIssue`
 * 로 이미 거른다. 이 정의역의 주인은 `wire/quote.ts` 하나라 **부르고** 사본을 두지 않는다. NUL 은 앞의 `hasDeceptive`
 * 가 먼저 문다(Cc). 근거와 실측은 `transfer-paths.test.ts` 의 「근거: UTF-8 인코딩은 …」.
 *
 * `platform` 은 **인자**다(`PathPlatform`). 기본값은 호출자가 `HOST_PLATFORM` 으로 준다 — 이 함수는 읽지 않는다.
 */
export function localRootIssue(p: string, platform: PathPlatform): string | undefined {
  const shape = platform === 'win32' ? win32RootShapeIssue(p) : posixRootShapeIssue(p)
  if (shape !== undefined) return shape
  if (hasDeceptive(p)) return DECEPTIVE_PATH_MSG
  const wire = wireEncodableIssue(p)
  if (wire !== undefined) return `${wire}. ${ROOT_WIRE_CONSEQUENCE_MSG}`
  return undefined
}

/**
 * 전송 루트. **`remoteRoots` 는 `remotePathIssue` 를 탄다** — `canonicalAbsPathIssue` 에서 시작한다 ([B-40]).
 *
 * 여기 `startsWith('/')` 만 두면 `/srv/app/../..` 가 통과한다 — 정규화하면 `/` 가 되므로
 * **가두려던 루트가 파일시스템 전체**가 된다. 실제 판정은 아래 `superRefine` 이 하고,
 * 이 `startsWith` 는 타입 층의 1차 가드로 남는다.
 *
 * ⚠ **`localRoot` 는 여기서 판정하지 못한다** — 그 판정은 플랫폼을 인자로 받아야 하는데 이 스키마는 모듈
 * 상수다. `parseConfig` 가 스키마를 통과한 뒤 · 동결 전에 `localRootIssue` 를 부른다([B-155]).
 */
export const TransferSchema = z
  .object({ localRoot: z.string().min(1), remoteRoots: z.array(z.string().startsWith('/')).min(1) })
  .strict()

/**
 * **터널이 열 수 있는 자원. 셋이 한 튜플이다 (B-113).**
 *
 * 라운드52가 **실물 피벗으로** 보였다: `remotePort` 만 핀하면 `forwardOut` 의 `dstIP` 를
 * 바꿔 **배스천이 닿는 임의 호스트**에 도달한다(측정된 sshd 는 `permitopen any` —
 * OpenSSH 기본값). 등재된 포트 하나가 그 포트를 가진 **모든 내부 호스트**로 번진다.
 *
 * 그래서 `remoteHost` 는 **optional 이 아니다.** 셋 중 하나라도 빠진 설정은 부팅에서
 * 거부한다 — 위험한 설정은 스키마가 만들어 주지 않는다(불변조건 9).
 *
 * `remoteHost` 를 **정규화하지 않는다.** `localhost` 와 `127.0.0.1` 은 다른 문자열이고
 * **해석하는 것은 원격**이다 — 우리가 정규화하면 검사한 값과 넘긴 값이 갈린다.
 */
/**
 * **호스트 id 동치 판정 — 정의는 여기 하나다.**
 *
 * C1 구조 가드(`resolver-singleton.test.ts`)가 NFC 정규화를 **해석기와 설정 게이트**로
 * 제한한다. 터널 자원 매칭도 같은 판정이 필요한데, 거기서 `normalize('NFC')` 를 다시
 * 쓰면 **세 번째 해석기**가 된다 — 그리고 레퍼런스 C1 은 정확히 "해석 함수가 둘이고
 * 규칙이 갈린" 사고였다.
 *
 * 그래서 술어를 여기서 내보내고 `tunnel/resolve.ts` 가 **가져다 쓴다.** 부팅이 죽은
 * 규칙을 판정하는 기준과 런타임이 자원을 고르는 기준이 **같은 함수**여야 한다 —
 * `deadRuleIssue` 가 `policy/rules.js` 에서 판정 근거를 가져오는 것과 같은 이유다.
 */
export function sameHostId(a: string, b: string): boolean {
  return canonicalHostId(a) === canonicalHostId(b)
}

/**
 * **키잉용 정준형 (B-130 F3 · 라운드81).**
 *
 * `sameHostId` 는 **비교**를 하고 이 함수는 **키**를 만든다 — 신뢰 저장소는 Map·배열의
 * 키가 필요하지 불리언이 아니다. 둘이 갈리면 "같다고 본 둘" 이 "다른 슬롯" 에 살 수
 * 있으므로 **같은 술어 위에** 세운다.
 *
 * ⚠ **이 함수가 `normalize` 를 갖는 이유가 곧 이 파일에 있는 이유다.**
 * `resolver-singleton.test.ts` 의 C1 가드는 `normalize('NF…')` 를 **해석기와 이
 * 파일에만** 허용한다. 소비처(신뢰 저장소)가 복사하면 그 가드가 빨개진다 — 정규화
 * 규칙이 둘로 갈리는 것을 막는 장치이고, 그래서 소비처는 **가져다 쓴다.**
 *
 * ⚠ **NFC 만이다.** NFKC 는 전각·합자·원문자를 접어 서로 다른 두 호스트를 한 슬롯에
 * 넣는다 — 레퍼런스 C1 이 무너진 방식이고 같은 가드가 프로덕션에서 금지한다.
 */
export function canonicalHostId(id: string): string {
  return id.normalize('NFC')
}

export const TunnelAllowSchema = z
  .object({
    hostId: z.string().min(1),
    remoteHost: z.string().min(1).refine(notDeceptive, DECEPTIVE_MSG).refine(connectable, CONNECTABLE_MSG),
    remotePort: z.number().int().min(1).max(65_535),
  })
  .strict()

/** 만료·설정 강화 시 살아 있는 터널에 주는 유예. 하한 1ms · 상한 1시간. */
export const CLOSE_GRACE_MS_DEFAULT = 5_000

/**
 * 터널 하나가 동시에 붙일 수 있는 로컬 연결 수 (B-123 · 소유자 결정 2026-09-12).
 *
 * 프로토콜 세션(psql · JDBC · 브라우저)은 보통 한 자릿수라 32 면 넉넉하고, 폭주는 막는다.
 */
export const MAX_CONCURRENT_DEFAULT = 32

export const TunnelsSchema = z
  .object({
    allowOpen: z.array(TunnelAllowSchema).min(1),
    /**
     * **상수가 아니라 설정이다** (소유자 결정 2026-09-11). 값을 코드·문서에 박으면
     * B-105 클래스(미검증 상수가 문서를 건너오며 사실이 됨)를 반복한다.
     */
    closeGraceMs: z.number().int().min(1).max(3_600_000).default(CLOSE_GRACE_MS_DEFAULT),
    /**
     * **동시 연결 상한 (B-123 · 라운드59 F3).**
     *
     * 리스너는 무한히 accept 했다. 실측상 **누수는 아니었지만**(정리 뒤 채널 0) 상한이
     * 없으면 listen 백로그가 ~297에서 먼저 무너진다 — 무너지는 방식을 **OS 가 고른다.**
     *
     * ⚠ **하한이 1 이다.** `0` 은 "터널 기능이 켜져 있는데 아무것도 못 연다" 라 설정
     * 실수이고, 그런 설정은 스키마가 만들어 주지 않는다(불변조건 9). 기능을 끄고
     * 싶으면 `tunnels` 절을 **지운다** — 그것이 fail-closed 한 표현이다.
     *
     * 상한 1024 는 "사실상 무제한" 을 설정으로 쓰지 못하게 하는 자리다.
     */
    maxConcurrent: z.number().int().min(1).max(1_024).default(MAX_CONCURRENT_DEFAULT),
  })
  .strict()

export const ConfigSchema = z
  .object({
    tenantId: z.string().regex(TENANT_ID, 'tenantId 는 소문자 영숫자로 시작하는 1~64자 [a-z0-9._-] 여야 한다 — 상태 파일명이 되고, 대소문자 무시 파일시스템에서 두 테넌트가 한 파일을 공유하기 때문이다').default('local'),
    hosts: z.array(HostSchema).min(1),
    policy: z.object({ autoAllow: z.array(AllowRuleSchema) }).strict(),
    transfer: TransferSchema.optional(),
    /**
     * **없으면 터널 기능 비활성** — `transfer` 와 같은 fail-closed 규율.
     * "설정이 없으면 다 연다" 가 되면 그것이 곧 무승인 개방이다.
     */
    tunnels: TunnelsSchema.optional(),
  })
  .strict()
  .superRefine((cfg, ctx) => {
    // NFC 정규화 기준으로 중복을 본다. 정규화 없이 검사하면 "café"(U+00E9) 와
    // "café"(NFD) 가 서로 다른 id 로 통과한 뒤, resolve 의 NFC 맵에서
    // 뒤 항목이 앞을 덮어써 앞 호스트 설정이 조용히 사라진다.
    const seen = new Set<string>()
    for (const h of cfg.hosts) {
      const key = h.id.normalize('NFC')
      if (seen.has(key)) {
        ctx.addIssue({ code: 'custom', message: `호스트 id 중복(NFC 기준): ${h.id}`, path: ['hosts'] })
      }
      seen.add(key)
    }

    /**
     * **죽은 `allowOpen` 규칙을 거부한다 (라운드54 A2).**
     *
     * 이 파일이 `deadRuleIssue`·`pathUnderIssue` 로 이미 세운 원칙이다 —
     * **조용히 죽은 규칙보다 부팅 오류가 낫다**(B-31 · B-50). Task 2 착지분은 그것을
     * `allowOpen` 에 적용하지 않았고, 실측으로 존재하지 않는 `hostId` 가 통과했다:
     * 운영자는 터널을 등재했다고 믿는데 그 규칙은 **영원히 매칭되지 않는다.**
     *
     * **NFC 로 비교하는 이유**: 위 호스트 중복 검사와 인벤토리 조회가 NFC 이므로
     * 여기만 바이트 비교를 하면 **부팅은 통과하고 매칭에서 갈린다.** 같은 술어를 쓴다.
     */
    if (cfg.tunnels !== undefined) {
      const hostIds = new Set(cfg.hosts.map((h) => h.id.normalize('NFC')))
      const tuples = new Set<string>()
      for (const [i, t] of cfg.tunnels.allowOpen.entries()) {
        const at = (k: string): (string | number)[] => ['tunnels', 'allowOpen', i, k]

        if (!hostIds.has(t.hostId.normalize('NFC'))) {
          ctx.addIssue({
            code: 'custom',
            message: `hosts 에 없는 hostId 다: ${JSON.stringify(t.hostId)} — 이 규칙은 영원히 매칭되지 않는다`,
            path: at('hostId'),
          })
        }

        // `pathUnderIssue` 가 같은 이유로 거부하는 값이다. NUL 은 C 층에서 문자열을
        // 자를 수 있어 **검사한 값과 `forwardOut` 에 넘긴 값이 갈린다.**
        if (wireEncodableIssue(t.remoteHost) !== undefined) {
          ctx.addIssue({
            code: 'custom',
            message: 'remoteHost 에 NUL 또는 고립 서로게이트가 있다 — 검사한 값과 넘긴 값이 갈릴 수 있다',
            path: at('remoteHost'),
          })
        }

        // 같은 자원을 두 번 적으면 둘 중 하나는 의미가 없다 — 호스트 id 중복과 같은 클래스다.
        const key = JSON.stringify([t.hostId.normalize('NFC'), t.remoteHost, t.remotePort])
        if (tuples.has(key)) {
          ctx.addIssue({
            code: 'custom',
            message: `allowOpen 자원 중복: ${t.hostId}:${t.remoteHost}:${String(t.remotePort)}`,
            path: at('hostId'),
          })
        }
        tuples.add(key)
      }
    }

    // argPattern 을 부팅 시점에 컴파일한다. 매칭 시점에 컴파일하면 잘못된 패턴이
    // 요청 경로에서 SyntaxError 를 던져 툴이 감사도 없이 터진다. 설정 검증 실패는
    // 프로세스 종료라는 원칙(스펙 §6-1)과도 일관되게 만든다.
    for (const [ri, rule] of cfg.policy.autoAllow.entries()) {
      // argv0 에도 전역 가드가 걸리므로(matchAllowRule) 같은 판정을 받는다.
      const argv0Issue = deadRuleIssue(rule.argv0)
      if (argv0Issue !== undefined) {
        ctx.addIssue({
          code: 'custom',
          message: `argv0: ${argv0Issue}`,
          path: ['policy', 'autoAllow', ri, 'argv0'],
        })
      }

      for (const [ai, a] of rule.args.entries()) {
        if ('arg' in a) {
          const issue = deadRuleIssue(a.arg)
          if (issue !== undefined) {
            ctx.addIssue({
              code: 'custom',
              message: `arg: ${issue}`,
              path: ['policy', 'autoAllow', ri, 'args', ai],
            })
          }
          continue
        }
        if ('argPattern' in a) {
          try {
            new RegExp(a.argPattern, 'u')
          } catch (e) {
            ctx.addIssue({
              code: 'custom',
              message: `argPattern 을 컴파일할 수 없다: ${String(e)}`,
              path: ['policy', 'autoAllow', ri, 'args', ai],
            })
            // 컴파일되지 않는 패턴은 아래 중첩 검사를 태우지 않는다 — 괄호가 불균형이면
            // 스택 판정이 의미를 잃고, 오류 두 줄이 같은 원인을 서로 다르게 설명한다.
            continue
          }
          const redos = nestedQuantifierIssue(a.argPattern)
          if (redos !== undefined) {
            ctx.addIssue({
              code: 'custom',
              message: `argPattern: ${redos}`,
              path: ['policy', 'autoAllow', ri, 'args', ai],
            })
          }
          continue
        }
        if ('pathUnder' in a) {
          const issue = pathUnderIssue(a.pathUnder)
          if (issue !== undefined) {
            ctx.addIssue({
              code: 'custom',
              message: `pathUnder: ${issue}`,
              path: ['policy', 'autoAllow', ri, 'args', ai],
            })
          }
        }
      }
    }

    /**
     * **전송 루트도 정규형이어야 한다** ([B-40] · 라운드83 실측).
     *
     * `remoteRoots` 는 전송이 갇히는 범위다. `/srv/app/../..` 를 받으면 정규화 결과가
     * `/` 이므로 **가두려던 것이 파일시스템 전체**가 된다 — `pathUnder` 가 같은 이유로
     * 부팅에서 거부하는 값인데 이 표면만 통과하고 있었다.
     *
     * ⚠ **여기서 거는 것은 경로 모양과 정의역과 죽은 길이뿐이고 넓이는 아니다** (소유자 결정 2026-09-19).
     * `"/"` 금지와 매처의 자식 길이 상한(4096 바이트)은 allowlist 의미론이라 전송에 근거가 없다 —
     * `canonicalAbsPathIssue` 가 그 경계다. 길이는 **요청의 상한**으로 본다(`tooLongRootIssue` · 2026-12-27). 와이어 정의역은 `pathUnder` 와 같은 이유로 여기서도
     * 막는다: 실어 나를 수 없는 경로는 **영원히 쓰이지 않는 설정**이고, 조용히 죽은 설정보다
     * 부팅 오류가 낫다. 기만 코드포인트는 전송 루트가 이제 **승인 화면에 가기** 때문에 막는다
     * (1-C 계획이 정한 것 4) — 셋은 모두 `remotePathIssue` 하나가 갖는다.
     *
     * ⚠ **배열 전체를 돈다.** 첫 원소만 보면 뒤에 숨긴 한 줄이 통과한다.
     */
    cfg.transfer?.remoteRoots.forEach((root, i) => {
      const issue = remotePathIssue(root) ?? tooLongRootIssue(root)
      if (issue !== undefined) {
        ctx.addIssue({
          code: 'custom',
          message: `remoteRoots: ${issue}`,
          path: ['transfer', 'remoteRoots', i],
        })
      }
    })
  })

export type AuthConfig = z.infer<typeof AuthSchema>
export type HostConfig = z.infer<typeof HostSchema>
export type ArgRule = z.infer<typeof ArgRuleSchema>
export type AllowRule = z.infer<typeof AllowRuleSchema>
export type TransferConfig = z.infer<typeof TransferSchema>
export type SentinelConfig = z.infer<typeof ConfigSchema>
