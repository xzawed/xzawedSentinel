import path from 'node:path'
import type { AllowRule, ArgRule } from '../config/schema.js'
import type { Intent } from '../types.js'
import {
  MAX_AUTO_ALLOW_ARG_BYTES,
  hasDotDotSegment,
  hasNewline,
  isRiskyArgv0,
  RISKY_ARGV0,
} from './rules.js'

/**
 * `argPattern` 을 매칭용 정규식으로 만든다 (B-32 계약).
 *
 * **순서가 계약이다.** 두 줄의 역할이 다르고 둘 다 필요하다:
 *
 * 1. `new RegExp(pattern, 'u')` — **정의역 검증.** 그룹 탈출을 막는 것은 이 줄이다.
 *    감싸기만 하면 불균형 괄호가 살아난다(실측):
 *
 *        p = 'x)|(.*)|(?:y'
 *        new RegExp('^(?:' + p + ')$','u')  → 컴파일 성공
 *        source = ^(?:x)|(.*)|(?:y)$ · .test('rm -rf /') === true   ← 탈출 성립
 *
 * 2. `^(?:p)$` — **앵커.** 스펙 §6-2 의 "자동 `^…$`" 를 실제로 준다. 앵커 없이
 *    `exec` 결과 길이로 흉내 내면 `nginx|nginx-full` 규칙이 `nginx-full` 에 매칭되지
 *    않는다 — JS 교대는 좌측 우선이고 외부 길이 조건을 만족시키려 백트래킹하지 않는다.
 *    운영자가 쓴 규칙이 **조용히 영원히 발동하지 않는 규칙**이 된다.
 *
 * 플래그는 `u` 단독이다. `s`(dotAll)를 더하면 `.` 이 개행을 삼켜 앵커 계약이 무너지고,
 * `g` 는 `lastIndex` 상태를 만든다. `u` 를 빼면 정의역이 코드유닛 단위로 바뀌어
 * **부팅 컴파일과 매칭이 서로 다른 정의역**을 갖는다.
 *
 * ⚠ **부팅을 통과한 패턴이 안전하다는 뜻은 아니다.** `config/schema.ts` 의
 * `nestedQuantifierIssue` 는 중첩 수량자만 거부한다. 교대 중복 `(a|aa)+` 는 통과하며
 * 지수 시간이다 — **이 함수가 만드는 `^(?:p)$` 형태**의 실측은 스펙 §9-14 한 곳에만 둔다
 * (라운드91: 여기 적혀 있던 숫자는 끝 앵커만 단 `(a|aa)+$` 의 것이었다). 여기에 시간
 * 예산은 없다 — 남은 위험은 스펙 §9-14 에 한계로 적혀 있다.
 */
export function compilePattern(pattern: string): RegExp {
  new RegExp(pattern, 'u') // ① 정의역 검증. 던지면 여기서 부팅이 죽는다.
  return new RegExp(`^(?:${pattern})$`, 'u') // ② 앵커
}

/**
 * 규칙 종류와 무관하게 먼저 적용되는 **전역 가드**.
 *
 * `matchAllowRule` 의 루프가 아니라 **판정 함수 안**에 둔다. 가드가 루프에만 있으면
 * 공개 API 인 `matchArgRule` 을 직접 부르는 다음 호출자(B단계 동적 정책 · 승인 화면
 * 미리보기)가 조용히 가드를 건너뛴다(T5-10, 실측 재현).
 */
function violatesGlobalGuard(arg: string): boolean {
  if (hasDotDotSegment(arg)) return true
  if (hasNewline(arg)) return true
  if (Buffer.byteLength(arg, 'utf8') > MAX_AUTO_ALLOW_ARG_BYTES) return true
  return false
}

export function matchArgRule(rule: ArgRule, arg: string): boolean {
  if (violatesGlobalGuard(arg)) return false

  /**
   * 종류 판별에는 세 가지 규율이 있다. 셋 다 라운드에서 실측으로 얻은 것이다.
   *
   * 1. **`in` 이 아니라 `Object.hasOwn`** — `in` 은 프로토타입 체인을 걷는다.
   *    `Object.prototype.anyOne` 이 오염되면 **모든 pathUnder·argPattern 규칙이
   *    anyOne 으로 승격**한다(T5-03, 실측).
   * 2. **키의 존재만이 아니라 값의 타입도 본다** — `hasOwn('anyOne')` 만 보고 통과시키면
   *    `{anyOne:false}` 가 와일드카드가 되고, `{argPattern:undefined}` 는
   *    `^(?:undefined)$` 로 컴파일되어 문자열 `"undefined"` 에 매칭된다(R20-06, 실측).
   * 3. **네 종류를 다 놓치면 `false`** — 예전에는 `rule as {pathUnder:string}` 로 떨어져
   *    `path.posix.normalize(undefined)` 가 TypeError 를 던졌다(R20-05, 실측).
   *    그것도 **인자가 절대 경로일 때만** 던져서, 인자에 따라 크래시 여부가 갈렸다.
   *
   * 스키마가 이 셋을 부팅에서 이미 거부한다. 그래도 여기서 막는 이유는 **부팅을 타지
   * 않는 호출자**(B단계 동적 정책 · 승인 화면 미리보기 · 직접 호출) 때문이며,
   * 전역 가드를 이 함수 안으로 옮긴 이유와 같다. 그 호출자에게 크래시를 주는 것은
   * 이 함수가 내세우는 fail-closed 와 정반대다.
   */
  if (Object.hasOwn(rule, 'arg')) {
    const { arg: expected } = rule as { arg: unknown }
    return typeof expected === 'string' && expected === arg
  }
  if (Object.hasOwn(rule, 'anyOne')) {
    return (rule as { anyOne: unknown }).anyOne === true
  }
  if (Object.hasOwn(rule, 'argPattern')) {
    const { argPattern } = rule as { argPattern: unknown }
    return typeof argPattern === 'string' && compilePattern(argPattern).test(arg)
  }
  if (!Object.hasOwn(rule, 'pathUnder')) return false

  const { pathUnder } = rule as { pathUnder: unknown }
  if (typeof pathUnder !== 'string') return false

  // ── 인자 쪽 계약 ──
  if (!arg.startsWith('/')) return false
  if (path.posix.normalize(arg) !== arg) return false
  // 끝 슬래시를 거부한다. `path.posix.normalize('/var/log/')` 는 끝 슬래시를 **보존**하므로
  // 위 정규형 검사를 통과하고, `'/var/log/'.startsWith('/var/log/')` 가 true 가 되어
  // **접두 디렉터리 자체가 한 글자로 열린다**(T5-01, 실측). B-31 이 규칙 쪽 끝 슬래시를
  // 부팅에서 거부한 근거("같은 범위에 표기가 둘이면 정규형이 둘")가 인자에도 적용된다.
  if (arg.endsWith('/')) return false

  // ── 규칙 쪽 계약 (fail-closed) ──
  // **규칙을 정규화하지 않는다.** 초안은 여기서 `normalize(rule.pathUnder)` 를 불렀는데,
  // 그러면 인자에 적용하는 계약을 규칙에는 적용하지 않는 비대칭이 생기고 규칙
  // `"/srv/app/../.."` 가 조용히 `/` 가 되어 **모든 절대 경로**를 연다(3축 검증 ACC-1).
  // 정규형 요구는 `config/schema.ts` 의 `pathUnderIssue` 가 부팅에서 강제한다.
  //
  // 아래 세 줄은 A단계에서 도달하지 않는다 — 부팅 게이트가 먼저 잡는다. 그래도 두는
  // 이유는 **부팅을 타지 않는 규칙**(테스트 직접 호출 · B단계 동적 정책)이 들어올 때
  // 정규화해서 통과시키는 대신 거부하기 위해서다. "중복" 으로 보고 지우지 말 것.
  if (path.posix.normalize(pathUnder) !== pathUnder) return false
  if (pathUnder === '/' || pathUnder.endsWith('/')) return false

  return arg.startsWith(`${pathUnder}/`)
}

/**
 * 위치 기반 · 정확 소비. `anyRest`(나머지 전부 삼키기)는 존재하지 않는다 —
 * 그것 하나가 래퍼 argv0(`timeout`/`env`/`xargs`)을 무승인 임의 실행으로 바꾸는 단일 지점이다.
 */
export function matchAllowRule(rule: AllowRule, argv: readonly string[]): boolean {
  if (argv.length === 0) return false
  const [head, ...rest] = argv
  if (head === undefined) return false

  // 전역 가드는 argv0 에도 걸린다. 초판은 `rest` 에만 걸었는데, 그러면 "전역" 이라는
  // 이름이 인자 일부에만 참이 된다(T5-12). argv0 은 운영자가 쓰므로 도달 확률은 낮지만
  // 스키마는 `min(1)` 만 보므로 `../evil` 도 부팅을 통과한다.
  if (violatesGlobalGuard(head)) return false

  // argv0 은 **경로 없는 정확 일치**다. `/bin/df` 는 `df` 와 다르고 대소문자도 폴딩하지
  // 않는다 — 여기서 관대해지면 auto-allow 범위가 넓어진다.
  if (head !== rule.argv0) return false
  if (rest.length !== rule.args.length) return false

  for (let i = 0; i < rule.args.length; i += 1) {
    const arg = rest[i]
    const argRule = rule.args[i]
    if (arg === undefined || argRule === undefined) return false
    if (!matchArgRule(argRule, arg)) return false
  }
  return true
}

export function isAutoAllowed(rules: readonly AllowRule[], intent: Intent): boolean {
  if (intent.kind !== 'exec') return false
  // `cwd`/`env` 를 정책 문법으로 표현할 방법이 슬라이스 1에 없으므로,
  // **표현 못 하는 것을 통과시키지 않는다.**
  //
  // `!== undefined` 이지 truthiness 가 아니다. `if (intent.cwd)` 로 바꾸면 `cwd: ''` 가
  // auto-allow 된다(T5-08). 실행은 `assemble` 이 빈 cwd 를 거부하므로 일어나지 않지만,
  // **정책이 "승인 불필요" 라고 판정한 사실 자체가 감사에 남는다.**
  if (intent.cwd !== undefined || intent.env !== undefined) return false
  return rules.some((r) => matchAllowRule(r, intent.argv))
}

/**
 * 부팅 시 stderr 로 낼 경고. **차단이 아니다** — 스펙 §6-2.
 *
 * 배선은 서버·CLI 몫(Task 12)이다. 순수 함수여야 부팅 없이 테스트할 수 있다.
 */
export function riskyArgv0Warnings(rules: readonly AllowRule[]): readonly string[] {
  return rules
    .filter((r) => isRiskyArgv0(r.argv0))
    .map(
      (r) =>
        `위험한 argv0 규칙: ${JSON.stringify(r.argv0)} — 이 이름은 인자를 다시 프로그램으로 ` +
        `실행할 수 있다(래퍼·인터프리터·셸 내장). 인자 슬롯이 느슨하면(anyOne · 넓은 argPattern) ` +
        `allowlist 가 임의 실행 허가증이 된다. 차단하지는 않으니 규칙을 다시 확인하라.`,
    )
}

/**
 * 명령 줄을 한 칸에 적은 것 같은 규칙. `{"argv0":"df -h"}` 는 `df -h` 라는 이름의 프로그램만 맞아서, 운영자는 허용한
 * 줄 아는데 매번 승인을 묻는다(B-197). 공백이 든 이름과 인자는 실제로 있을 수 있으므로 거부하지 않고 경고한다.
 */
export function splitWordWarnings(rules: readonly AllowRule[]): readonly string[] {
  return rules.flatMap((r) =>
    [
      ...(/\s/u.test(r.argv0) ? [r.argv0] : []),
      ...r.args.flatMap((a) => ('arg' in a && /^-[^\s=]+\s/u.test(a.arg) ? [a.arg] : [])),
    ].map(
      (v) =>
        `규칙의 한 칸에 여러 단어가 있다: ${JSON.stringify(v)} — 단어마다 칸 하나다. ` +
        `{ "argv0": "df", "args": [{ "arg": "-h" }] } 처럼 나누지 않으면 뜻한 명령에 맞지 않는다.`,
    ),
  )
}

export { MAX_AUTO_ALLOW_ARG_BYTES, RISKY_ARGV0, hasDotDotSegment }
