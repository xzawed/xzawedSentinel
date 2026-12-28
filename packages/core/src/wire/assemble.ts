import { SentinelError } from '../errors.js'
import type { Intent, Operation, ShellFamily, WireCommand } from '../types.js'
import { wireHashOf } from './hash.js'
import { assertWireEncodable, posixQuote, quoteArgv } from './quote.js'

const ENV_KEY = /^[A-Za-z_][A-Za-z0-9_]*$/

/**
 * **프로토타입 이름은 식별자 모양을 통과한다 (R28-03, 라운드28).**
 *
 * `ENV_KEY` 는 `__proto__` · `constructor` · `prototype` 을 전부 받는다. `envPrefix`
 * 자신은 문자열 접합이라 오늘은 안전하다 — 실측으로 확인했다. 위험한 것은 **소비 측**이다:
 * `JSON.parse` 가 만든 `Intent.env` 에서 `__proto__` 는 객체 리터럴과 달리 **own 프로퍼티로
 * 실재**한다. 감사 레코드나 승인 화면이 그 키를 일반 객체로 복사하는 순간 그 레코드의
 * 프로토타입이 갈린다(실측):
 *
 *     Object.assign({}, JSON.parse('{"__proto__":{"polluted":true}}')).polluted === true
 *
 * 소비 측 `Object.create(null)` 이 정공법이지만 그건 소비 측마다 지켜야 하는 약속이다.
 * **경계에서 막는 것이 fail-closed** 이고, `__proto__` 를 환경변수 이름으로 쓸 정당한
 * 이유가 없으므로 막아서 잃는 것이 없다.
 *
 * ⚠ **MCP 로 온 `__proto__` 는 여기 닿기 전에 지워진다** — 인자 맨 위의 것은 SDK 가, `env` 안의
 * 것은 툴의 입력 스키마가 거부 없이 뺀다(F321 실측). 그 이름 하나에 대해 이 문은 `core` 를 직접
 * 부르는 쪽의 것이다. `constructor` 같은 나머지 이름은 MCP 로도 여기까지 온다.
 *
 * **손목록을 쓰지 않는다.** `Object.prototype` 의 이름은 런타임이 아는 전수 집합이다 —
 * 손으로 적으면 `__lookupGetter__` 같은 것을 빠뜨리고, 이 저장소는 그 형태로 이미
 * 무너졌다(`RISKY_ARGV0` 누락, Grok T5-02). `prototype` 만 따로 더한다(함수 쪽 이름이라
 * `Object.prototype` 에는 없다).
 */
const PROTOTYPE_KEYS: ReadonlySet<string> = new Set([
  ...Object.getOwnPropertyNames(Object.prototype),
  'prototype',
])



/**
 * 빈 `cwd` 는 거부한다.
 *
 * "지정했다"와 "지정하지 않았다"가 서로 다른 결과를 내야 하는데 빈 문자열은 그 구분을
 * 흐린다(스펙 §4-3). 그리고 **실패를 기대할 수 없다** — 초안 주석은 "`cd -- ''` 는
 * POSIX sh 에서 반드시 실패한다"고 적었으나 틀렸다. POSIX 는 빈 피연산자를 미명세로 두고
 * **dash 는 rc=0 으로 성공하며 chdir 하지 않는다**(실측). 즉 `&&` 뒤가 로그인 디렉터리에서
 * 실행된다. bash 만 실패한다.
 */
function assertCwd(cwd: string | undefined): void {
  if (cwd === '') {
    throw new SentinelError('UNQUOTABLE_ARG', 'cwd 가 빈 문자열이다 — 지정하지 않으려면 필드를 생략하라')
  }
}

/**
 * `cwd` 를 `cd` 의 피연산자로 안전한 형태로 정규화한다 (스펙 §4-3 `norm`).
 *
 * **`cd --` 의 `--` 는 옵션만 종료시킨다.** 그래서 `-rf` 처럼 `-` 로 *시작하는* 값은
 * 막지만 **`-` 자신은 막지 못한다** — POSIX 에서 `-` 는 옵션이 아니라
 * `cd "$OLDPWD" && pwd` 를 뜻하는 **특수 피연산자**다. 실측:
 *
 *     env -u OLDPWD dash -c "CDPATH= cd -- '-' && cat WHICH"
 *       → /tmp/hy/login   (cd 가 stdout 에 경로를 찍는다)
 *       → IN_LOGIN        ('-' 디렉터리가 아니라 로그인 디렉터리에서 실행) · rc=0
 *
 * dash·busybox ash 에서 **rc=0 으로 성공**하므로 `&&` 와 `|| exit $?` 가 **둘 다 발동하지
 * 않고**, `CDPATH=` 가드도 이 stdout 출력은 막지 못한다. 승인된 디렉터리와 실행 디렉터리가
 * 달라진다 — 불변조건 8. dash 는 데비안·우분투의 기본 `/bin/sh` 다.
 *
 * 부수 효과로 **`CDPATH` 가 구조적으로 무관해진다**: POSIX 는 피연산자가 `/`·`./`·`../` 로
 * 시작하면 `CDPATH` 를 쓰지 않는다. 그래서 `CDPATH_GUARD` 는 이제 이중 방어다.
 *
 * 이것은 **의미 선택**이다. `CDPATH` 가 설정된 원격에서 `cwd: "proj"` 는 POSIX 상
 * "`CDPATH` 를 뒤져라"일 수 있는데, 이 설계는 항상 "현재 디렉터리의 proj" 로 고정한다.
 *
 * ---
 *
 * **export 하는 이유 — B-26 계약 (스펙 §4-3).**
 *
 * 이 함수 때문에 `Intent.cwd` 원본과 실제 실행되는 피연산자가 갈린다
 * (`'proj'` → `'./proj'` · `'-'` → `'./-'`). 지금은 발현하지 않는다 — allowlist 가
 * `intent.cwd !== undefined` 로 **존재만** 보고 값을 비교하지 않기 때문이다.
 *
 * **cwd 값으로 경로 판정을 하는 코드가 생기는 날**, 그 코드는 반드시 이 함수의 결과
 * (또는 wire 의 `cd` 피연산자)를 써야 한다 — 원본 `Intent.cwd` 단독 판정은 금지다.
 * 그래야 "정책이 본 값 = 실행된 값"(불변조건 8)이 유지된다. 그 코드가 **같은 함수를
 * 부르도록** 정의를 하나로 둔다.
 *
 * ⚠ **결과는 정규형이 아니다** — `..` 도 `//` 도 남는다(`/srv/app/../../etc` 는 그대로다). 접두를
 * 견주기 전에 `canonicalAbsPathIssue`(`config/schema.ts`)를 통과시켜라.
 *
 * 멱등이다: `normalizeCwd(normalizeCwd(x)) === normalizeCwd(x)`. 그래서 나중에 파이프라인
 * 초입에서 Intent 를 정규화하더라도 `assemble` 안의 이 호출을 제거할 필요가 없다 —
 * 이중 적용이 안전하므로 방어를 남긴 채로 옮길 수 있다.
 */
export function normalizeCwd(cwd: string): string {
  if (cwd.startsWith('/') || cwd.startsWith('./') || cwd.startsWith('../')) return cwd
  return `./${cwd}`
}

/**
 * `CDPATH=` 는 원격 프로필의 `CDPATH` 를 무력화한다 — 상대 `cwd` 가 다른 디렉터리로
 * 해석되는 것과, POSIX 가 요구하는 `cd` 의 stdout 출력(= 봉투 본문 오염)을 함께 막는다.
 *
 * **지금 이 조립 결과에서는 이미 무관하다.** `normalizeCwd` 이후 피연산자는 항상 `/`·`./`·
 * `../` 중 하나로 시작하고, POSIX 는 그럴 때 `CDPATH` 를 쓰지 않는다. 즉 이 가드가
 * 실제로 무언가를 막는 경로는 **0개**다(Grok 라운드9 직답 3).
 *
 * 그럼에도 남기는 이유는 **회귀 대비 이중 방어** 하나뿐이다 — `normalizeCwd` 가 제거되거나
 * 우회되는 경로가 생기면 같은 클래스를 다시 막는다. 비용이 8바이트라 남긴다.
 * "지금도 이것이 CDPATH 를 막고 있다" 고 읽으면 틀린 서술이다.
 */
const CDPATH_GUARD = 'CDPATH= '

/** `exec` 용 접두. 뒤따르는 것이 인용된 단일 단순 명령이라 `&&` 로 충분하다. */
function cdPrefixExec(cwd: string | undefined): string {
  return cwd === undefined ? '' : `${CDPATH_GUARD}cd -- ${posixQuote(normalizeCwd(cwd))} && `
}

/**
 * `shell` 용 접두. **`&&` 를 쓰면 안 된다.**
 *
 * POSIX 에서 `&&` 와 `||` 는 같은 우선순위·좌결합이라, 접두를 `&&` 로 붙이면 스크립트
 * 본문의 최상위 `||` 가 접두와 결합한다:
 *
 *     cd -- '/no/such/dir' && echo SAFE || echo LEAK
 *     → (cd … && echo SAFE) || echo LEAK
 *     → cd 실패 시 LEAK 가 **원래 디렉터리에서** 실행된다
 *
 * 승인자가 승인한 것과 실행되는 것이 달라진다(불변조건 8). `|| exit $?` 로 셸 자체를
 * 죽이고 스크립트를 다음 줄에 붙인다 — 스크립트를 `{ }` 나 `( )` 로 감싸지 않는 이유는
 * 감싸는 순간 사용자 스크립트가 조립기 구문 안에 들어가 here-doc·끝나는 주석·불균형
 * 중괄호가 조립을 깨뜨리기 때문이다.
 */
function cdPrefixShell(cwd: string | undefined): string {
  return cwd === undefined ? '' : `${CDPATH_GUARD}cd -- ${posixQuote(normalizeCwd(cwd))} || exit $?\n`
}

function envPrefix(env: Readonly<Record<string, string>> | undefined): string {
  if (env === undefined) return ''
  // 기본 sort() 는 UTF-16 코드 유닛 순서이며 locale 에 의존하지 않는다 — 그래서 해시가
  // 머신·Node 버전에 걸쳐 재현된다. **localeCompare 로 바꾸지 말 것.** 정렬 결과가
  // 로케일에 따라 달라지면 같은 Intent 가 서버마다 다른 wireHash 를 갖게 된다.
  const keys = Object.keys(env).sort()
  // 빈 객체는 거부한다. 통과시키면 `env:{}` 와 `env` 생략이 같은 wire·같은 해시가 되어
  // "env 를 지정했으므로 에스컬레이션"(불변조건 5)이 감사에서 복원되지 않는다.
  if (keys.length === 0) {
    throw new SentinelError('INVALID_ENV_KEY', 'env 가 빈 객체다 — 지정하지 않으려면 필드를 생략하라')
  }
  for (const k of keys) {
    if (!ENV_KEY.test(k)) {
      throw new SentinelError('INVALID_ENV_KEY', `환경변수 키가 규칙에 맞지 않는다: ${JSON.stringify(k)}`)
    }
    if (PROTOTYPE_KEYS.has(k)) {
      throw new SentinelError(
        'INVALID_ENV_KEY',
        `프로토타입 이름은 환경변수 키로 쓸 수 없다: ${JSON.stringify(k)}`,
      )
    }
  }
  return `${keys.map((k) => `${k}=${posixQuote(env[k] as string)}`).join(' ')} `
}

function wire(sourceKind: 'exec' | 'shell', text: string): Operation {
  /**
   * **2단 동결. 불변조건 8의 자리다 (SC-1 · T6-02).**
   *
   * `vet()` 은 `Operation` 을 **객체 동일성**으로 표시하고 같은 객체를 돌려준다.
   * 동결하지 않으면 검증 이후에 바이트를 갈아끼울 수 있고, `hash` 는 만들 때 한 번
   * 계산되므로 **옛날 값 그대로 남는다** — 감사에 남은 것과 실행된 것이 갈린다:
   *
   *     op.wire.text = "'rm' '-rf' '/'"   ← 동결 전에는 통과했다(실측)
   *     op.hash                            ← f17264d4… 그대로
   *     vetRecordOf(op)                    ← 여전히 성공
   *
   * 두 단계가 다 필요하다. `readonly` 는 타입 마찰일 뿐 런타임에 아무것도 막지 않고,
   * 얕은 동결은 `wire` 를 못 지킨다(둘 다 실측으로 확인하고 각각 테스트로 잠갔다).
   *
   * ⚠ **한때 3단이었다** — `wire.argvCanonical` 배열이 셋째였다. 그 필드는 소비자가
   * 없어 없앴다([B-136], 소유자 결정 2026-09-13). 남은 값은 문자열 `text` 하나이고
   * 문자열은 그 자체로 불변이라 셋째 단이 필요 없다 — `vet` 이 `typeof` 로 그것을
   * 집행한다(`Buffer` 는 동결을 통과하고도 `write()` 로 바뀐다 — 라운드62 실측).
   *
   * **동결의 주인이 여기인 이유**: Task 6 에서 동결하면 "만든 뒤 vet 전에 바꾸는" 창이
   * 남는다. `assemble` 이 스스로 "이후 정책·감사·grant·실행의 유일한 진실" 이라고
   * 선언한 자리에서 닫는 것이 맞다. `ResolvedHost` 는 이미 라운드11·13 에서 2단
   * 동결됐는데 정작 와이어를 나르는 `Operation` 만 안 돼 있었다.
   */
  const w: WireCommand = Object.freeze({ text, quoteStyle: 'posix-sh' })
  // **해시 식은 여기 없다** — `wire/hash.ts` 하나가 갖고 `vet` 도 그것으로 대조한다.
  // 여기 다시 적으면 검증과 생성이 갈릴 수 있다(B-127 · 두 번째 해석기).
  return Object.freeze({
    kind: 'exec',
    sourceKind,
    wire: w,
    hash: wireHashOf(sourceKind, text),
  })
}

/**
 * Intent 를 "실제로 수행될 연산"의 확정 표현으로 바꾼다.
 * 여기서 나온 값이 이후 정책·감사·grant·실행의 유일한 진실이다.
 */
export function assemble(intent: Intent, shellFamily: ShellFamily): Operation {
  if (shellFamily !== 'posix-sh') {
    throw new SentinelError('SHELL_FAMILY_UNSUPPORTED', `지원하지 않는 셸 계열: ${String(shellFamily)}`)
  }

  switch (intent.kind) {
    case 'exec': {
      if (intent.argv.length === 0) {
        throw new SentinelError('UNQUOTABLE_ARG', 'argv 가 비어 있다')
      }
      /**
       * **여기에 인자 길이 검사를 넣지 않는다 (B-34). 빠뜨린 것이 아니라 선택이다.**
       *
       * 4096바이트(`MAX_AUTO_ALLOW_ARG_BYTES`)는 **auto-allow 임계값**이지 실행 상한이
       * 아니다. 넘는 인자는 `isAutoAllowed` 가 false 를 내어 **승인 에스컬레이션**이 되고,
       * 승인되면 실행된다(스펙 §6-2 가드 2 · §8 오류표 policy 행).
       *
       * 여기서 던지면 그 등급이 **거부**로 바뀐다 — 승인으로도 못 가는 명령이 된다.
       * "승인만 받으면 실행" 과 "승인으로도 못 감" 의 갈림을 여기서 조용히 결정하지 않는다.
       *
       * 길이 판정의 주인은 `policy/allowlist.ts` 의 전역 가드다.
       */
      assertCwd(intent.cwd)
      const text = `${cdPrefixExec(intent.cwd)}${envPrefix(intent.env)}${quoteArgv(intent.argv)}`
      return wire('exec', text)
    }
    case 'shell': {
      // script 는 인용하지 않고 원문 그대로 싣는다(그래서 항상 승인 대상이다). 인용을
      // 거치지 않으므로 posixQuote 의 정의역 검사도 타지 않는다 — 여기서 직접 부른다.
      assertWireEncodable(intent.script, '스크립트')
      assertCwd(intent.cwd)
      return wire('shell', `${cdPrefixShell(intent.cwd)}${intent.script}`)
    }
  }
}
