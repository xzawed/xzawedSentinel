# A단계 Task 1~6 — 계획 당시의 스니펫 (아카이브)

> ⚠⚠ **이 파일의 코드를 복사하지 마라. 진실원이 아니다.**
>
> Task 1~6은 착지했고 **실물 코드가 진실원**이다. 여기 있는 것은 *계획 당시에 그렇게
> 쓰려고 했던 것*이며, 착지 이후 반영된 수정 — Grok 라운드 6·7·15·16·20·21, 5축 감사,
> 3축 전수 검증, 라운드19 교차검증 — 을 **담고 있지 않다.**
>
> 이 저장소는 계획 스니펫이 치명 버그를 "정상 동작"으로 고정했던 사고를 **두 번** 겪었다
> (5축 감사 M-4 · 라운드7). 경고가 붙어 있어도 복사는 일어난다 — 그래서 라이브 계획에서
> **물리적으로 분리**했다.
>
> **그럼에도 지우지 않는 이유**: "왜 그 테스트가 저 모양인가"의 계보가 여기 있다.
> 삭제하면 그 답이 커밋 메시지에만 남고, 이 저장소는 그 경로로 발견이 증발한 적이 있다
> (B-28 · B-44).
>
> 읽을 일이 있다면 **실물과 대조하는 목적으로만** 읽어라.
> 라이브 계획: [../2026-08-10-sentinel-ssh-phase-a.md](../2026-08-10-sentinel-ssh-phase-a.md)

---

## Task 1: 저장소 부트스트랩 + POSIX 인용기

> **백로그**: [B-10](../../backlog.md) `.dockerignore` 생성 — 태스크를 닫기 전에 백로그 상태를 갱신한다.

인용기가 이 설계의 보안 경계다(스펙 §4-1). 첫 테스트 사이클이 돌아가는 데 필요한 워크스페이스 설정을 이 태스크에 접는다.

**Files:**
- Create: `package.json`, `tsconfig.json`(솔루션), `tsconfig.base.json`, `tsconfig.test.json`, `eslint.config.js`, `vitest.config.ts`, `.gitignore`, `.dockerignore`
- Create: `packages/core/package.json`, `packages/core/tsconfig.json`
- Create: `packages/core/src/errors.ts`, `packages/core/src/wire/quote.ts`
- Test: `packages/core/test/quote.test.ts`

**Interfaces:**
- Produces:
  - `class SentinelError extends Error { readonly code: SentinelErrorCode; readonly detail?: Record<string, unknown> }`
  - `type SentinelErrorCode` — 유니온 (아래 Step 3 전체 목록)
  - `function posixQuote(s: string): string` — **NUL 또는 고립 서로게이트** 포함 시 `SentinelError('UNQUOTABLE_ARG')`
  - `function quoteArgv(argv: readonly string[]): string`

- [x] **Step 1: 워크스페이스 뼈대 생성**

`package.json`:
```json
{
  "name": "sentinel-ssh",
  "private": true,
  "type": "module",
  "engines": { "node": ">=20" },
  "workspaces": ["packages/*"],
  "scripts": {
    "typecheck": "tsc -b --pretty false",
    "lint": "eslint .",
    "test": "vitest run --project unit",
    "test:integration": "vitest run --project integration",
    "check": "npm run typecheck && npm run lint && npm run test"
  },
  "devDependencies": {
    "@types/node": "^22.10.0",
    "typescript": "^5.7.0",
    "vitest": "^4.1.10",
    "eslint": "^9.17.0",
    "typescript-eslint": "^8.19.0"
  }
}
```

> **착수 시 정정 — vitest 핀 `^2.1.0` → `^4.1.10`.** 두 가지가 동시에 걸렸다.
> (1) 아래 `vitest.config.ts`의 `test.projects`는 **Vitest 3.2+ 문법**이다. 2.1.9에서는
> 프로젝트가 정의되지 않아 `--project unit`이 `No test files found`로 죽는다 —
> 기대한 RED(`Cannot find module`)와 다른 실패였고, GOVERNANCE §3 Step 2가 잡아야 할
> 지점이 정확히 이것이다.
> (2) `npm audit`이 2.1.9 체인에서 **critical 1**(Vitest UI 서버 리스닝 시 임의 파일
> 읽기·실행) + **high 1**(vite 경로 순회 · Windows UNC NTLM 해시 노출)을 보고한다.
> 개발 환경이 Windows이므로 후자는 실재 노출이다(R10).
> `^4.1.10`으로 올리면 둘 다 사라진다(`found 0 vulnerabilities`).

`tsconfig.json` (솔루션 — **없으면 `npm run typecheck`가 TS5057로 죽는다.** `tsc -b`는 인자
없이 실행되면 cwd의 `tsconfig.json`을 찾는데, `tsconfig.base.json`은 그 이름이 아니다):
```json
{
  "files": [],
  "references": [{ "path": "packages/core" }]
}
```

`tsconfig.test.json` — **테스트 파일은 `tsc -b` 밖에 있다.** `packages/*/tsconfig.json`이
`include: ["src"]`라 테스트가 컴파일 대상이 아니고, `typescript-eslint` recommended는 타입
인지 룰이 아니라 lint도 못 잡는다. 즉 이것이 없으면 `npm run check`가 초록인데 테스트의
타입 오류는 **아무도 보지 않는다**(Grok 라운드6 M3 — `const x: number = posixQuote('x')`가
통과하는 것을 실증했다):
```json
{
  "extends": "./tsconfig.base.json",
  "compilerOptions": {
    "noEmit": true, "composite": false, "declaration": false, "sourceMap": false,
    "types": ["node"]
  },
  "include": ["packages/*/test/**/*.ts", "vitest.config.ts"]
}
```
그리고 `typecheck` 스크립트를 두 단계로: `tsc -b --pretty false && tsc -p tsconfig.test.json --pretty false`

`tsconfig.base.json`:
```json
{
  "compilerOptions": {
    "target": "ES2023",
    "lib": ["ES2023"],
    "module": "NodeNext",
    "moduleResolution": "NodeNext",
    "strict": true,
    "noUncheckedIndexedAccess": true,
    "exactOptionalPropertyTypes": true,
    "noImplicitOverride": true,
    "isolatedModules": true,
    "declaration": true,
    "composite": true,
    "sourceMap": true,
    "skipLibCheck": true
  }
}
```

`packages/core/package.json`:
```json
{
  "name": "@sentinel-ssh/core",
  "version": "0.1.0",
  "private": true,
  "type": "module",
  "main": "./dist/index.js",
  "types": "./dist/index.d.ts",
  "exports": { ".": "./dist/index.js" }
}
```

`packages/core/tsconfig.json`:
```json
{
  "extends": "../../tsconfig.base.json",
  "compilerOptions": { "rootDir": "src", "outDir": "dist" },
  "include": ["src"]
}
```

`vitest.config.ts`:
```ts
import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    projects: [
      { test: { name: 'unit', include: ['packages/*/test/**/*.test.ts'] } },
      { test: { name: 'integration', include: ['test/integration/**/*.test.ts'], testTimeout: 120_000 } },
    ],
  },
})
```

`eslint.config.js`:
```js
import tseslint from 'typescript-eslint'

export default tseslint.config(
  { ignores: ['**/dist/**', 'node_modules/**'] },
  ...tseslint.configs.recommended,
  {
    rules: {
      'no-console': ['error', { allow: ['error', 'warn'] }],
      'no-restricted-properties': ['error', {
        object: 'process', property: 'stdout',
        message: 'stdout 오염은 stdio MCP 연결을 끊는다. console.error 를 쓸 것.',
      }],
    },
  },
)
```

`.gitignore`:
```
node_modules/
dist/
*.tsbuildinfo
.sentinel-ssh/
*.log
```

`.dockerignore` — sshd 이미지는 이 저장소의 소스를 전혀 필요로 하지 않는다. 컨텍스트에
소스·문서·의존을 넣으면 빌드가 느려지고, 무엇보다 fixture 아닌 키가 이미지에 섞여 들어갈
여지가 생긴다(R11). `.sentinel-ssh/`는 실키와 신뢰 저장소를 담으므로 반드시 제외한다.

`npm install`은 **`--ignore-scripts`로 한다**(R10). `package-lock.json`은 커밋한다.

- [x] **Step 2: 실패하는 테스트 작성**

`packages/core/test/quote.test.ts`:
```ts
import { describe, expect, it } from 'vitest'
import { posixQuote, quoteArgv } from '../src/wire/quote.js'
import { SentinelError } from '../src/errors.js'

describe('posixQuote', () => {
  it('평범한 문자열을 작은따옴표로 감싼다', () => {
    expect(posixQuote('hello')).toBe("'hello'")
  })

  it('작은따옴표를 닫기-이스케이프-열기로 처리한다', () => {
    expect(posixQuote("it's")).toBe("'it'\\''s'")
  })

  it('여러 개의 작은따옴표를 각각 처리한다', () => {
    expect(posixQuote("a'b'c")).toBe("'a'\\''b'\\''c'")
  })

  it('작은따옴표 단독', () => {
    expect(posixQuote("'")).toBe("''\\'''")
  })

  it('연속된 작은따옴표', () => {
    expect(posixQuote("''")).toBe("''\\'''\\'''")
  })

  it('셸 메타문자를 리터럴로 만든다', () => {
    for (const s of ['$(id)', '`id`', 'a; reboot', 'a | b', '*', '~', '>out']) {
      expect(posixQuote(s)).toBe(`'${s}'`)
    }
  })

  it('개행과 탭을 그대로 담는다', () => {
    expect(posixQuote('a\nb\tc')).toBe("'a\nb\tc'")
  })

  it('빈 문자열도 인자 하나로 보존한다', () => {
    expect(posixQuote('')).toBe("''")
  })

  it('NUL 바이트는 거부한다', () => {
    expect(() => posixQuote('a\0b')).toThrow(SentinelError)
    try {
      posixQuote('a\0b')
    } catch (e) {
      expect((e as SentinelError).code).toBe('UNQUOTABLE_ARG')
    }
  })
})

describe('quoteArgv', () => {
  it('인자를 공백으로 잇는다', () => {
    expect(quoteArgv(['ls', '-la', '/var/log'])).toBe("'ls' '-la' '/var/log'")
  })

  it('공백을 포함한 인자가 하나로 유지된다', () => {
    // 인용을 빠뜨린 join 구현을 잡는 케이스. 공백 없는 토큰만 쓰면 약한 구현이 살아남는다.
    expect(quoteArgv(['printf', '%s', 'a b'])).toBe("'printf' '%s' 'a b'")
  })

  it('요소 하나의 NUL 실패를 전파한다', () => {
    expect(() => quoteArgv(['ls', 'a\0b'])).toThrow(SentinelError)
  })

  it('빈 argv 는 빈 문자열', () => {
    expect(quoteArgv([])).toBe('')
  })
})
```

- [x] **Step 3: 테스트가 실패하는지 확인**

```bash
npm install
npx vitest run --project unit packages/core/test/quote.test.ts
```
Expected: FAIL — `Cannot find module '../src/wire/quote.js'`

- [x] **Step 4: 최소 구현**

`packages/core/src/errors.ts`:
```ts
export type SentinelErrorCode =
  | 'CONFIG_INVALID'
  | 'HOST_NOT_FOUND'
  | 'SHELL_FAMILY_UNSUPPORTED'
  | 'EPOCH_MISMATCH'
  | 'UNQUOTABLE_ARG'
  | 'INVALID_ENV_KEY'
  | 'POLICY_DENIED'
  | 'APPROVAL_DENIED'
  | 'APPROVAL_UNAVAILABLE'
  | 'AUDIT_WRITE_FAILED'
  | 'NOT_VETTED'
  | 'HOST_KEY_UNKNOWN'
  | 'HOST_KEY_MISMATCH'
  | 'SSH_CONNECT_FAILED'
  | 'TIMEOUT'
  | 'ABORTED'
  | 'TRANSFER_DISABLED'
  | 'PATH_OUTSIDE_ROOT'

export class SentinelError extends Error {
  constructor(
    readonly code: SentinelErrorCode,
    message: string,
    readonly detail?: Record<string, unknown>,
  ) {
    super(message)
    this.name = 'SentinelError'
  }
}
```

`packages/core/src/wire/quote.ts`:
```ts
import { SentinelError } from '../errors.js'

/**
 * POSIX sh 작은따옴표 인용.
 *
 * 작은따옴표 구간에서는 `'` 를 제외한 모든 바이트가 리터럴이다. `'` 자체는
 * 구간 안에 넣을 수 없으므로 닫기-이스케이프-열기(`'\''`)로 표현한다.
 * 이 두 규칙만으로 NUL 을 제외한 모든 바이트열에 대해 전역적으로 정의된다.
 *
 * 이 함수가 이 프로젝트의 보안 경계다 — SSH exec 요청은 argv 벡터가 아니라
 * 단일 문자열을 나르고(RFC 4254 §6.5), 원격 sshd 는 그것을 로그인 셸의 -c 로
 * 실행한다. argv 의미 보존은 이 인용의 정확성에만 의존한다.
 */
/**
 * 고립 서로게이트 탐지. `u` 플래그 정규식은 코드포인트 단위로 동작하므로 올바른 쌍은
 * astral 코드포인트로 합쳐져 `Cs`가 아니고, 짝 없는 것만 걸린다.
 * (`String.prototype.isWellFormed`는 ES2024라 `lib: ES2023`에 타입이 없다.)
 */
const LONE_SURROGATE = /\p{Surrogate}/u

export function posixQuote(s: string): string {
  if (s.includes('\0')) {
    throw new SentinelError('UNQUOTABLE_ARG', 'NUL 바이트를 포함한 인자는 셸로 전달할 수 없다')
  }
  // JS 문자열은 UTF-16 이고 고립 서로게이트는 UTF-8 로 왕복하지 못한다 — Buffer 인코딩이
  // U+FFFD 로 조용히 바꾼다. 그러면 정책·감사·grant 가 본 문자열과 원격이 받은 바이트가
  // 달라진다(불변조건 8, 스펙 §4-1). 조용한 변조 대신 여기서 거부한다.
  if (LONE_SURROGATE.test(s)) {
    throw new SentinelError(
      'UNQUOTABLE_ARG',
      '고립 서로게이트를 포함한 인자는 UTF-8 로 왕복할 수 없다 — 원격에 도달하는 바이트가 검사한 값과 달라진다',
    )
  }
  return `'${s.replaceAll("'", "'\\''")}'`
}

export function quoteArgv(argv: readonly string[]): string {
  return argv.map(posixQuote).join(' ')
}
```

- [x] **Step 5: 테스트 통과 확인**

```bash
npx vitest run --project unit packages/core/test/quote.test.ts
npm run typecheck && npm run lint
```
Expected: 13 tests PASS, typecheck/lint 0 에러

> **착수 후 보강 — 최종 53 tests.** 위 13개는 전부 `toBe(리터럴)`이라 "함수가 이 계획 문서에
> 박힌 문자열과 같은가"만 본다. 구현과 기대값을 같은 문단에서 가져왔으므로 알고리즘 이해가
> 틀렸다면 **둘이 나란히 틀린다**(Grok 라운드6 M1 — 오라클 공모). 그래서 테스트에
> **인용기를 다시 구현하지 않고 셸의 복원 규칙을 구현한 독립 오라클** `shellSplit`을 두고
> 29개 코퍼스를 왕복시킨다. 오라클 자체가 무디지 않은지도 한 줄로 단언한다 — 큰따옴표
> 구현은 이 왕복을 통과하지 못한다. 여기에 UTF-8 정의역 6건(고립 서로게이트 거부 · 정상
> 이모지 통과 · 코퍼스 전체의 UTF-8 왕복 바이트 동일)과 NUL 경계 3건이 더해져 53개다.
>
> GOVERNANCE §11 필수 코퍼스의 "유니코드" 칸이 원래 0건이었다(라운드6 M4). 지금은 한글·
> 이모지·NFC/NFD가 코퍼스에 있다.
>
> **유닛이 증명하지 못하는 것**: 실제 dash/bash/ash 가 이 모델과 같은가. 그건 T1(Task 13)이며
> 유닛으로는 증명할 수 없다 — [B-18](../../backlog.md)로 추적한다.

- [x] **Step 6: 커밋**

```bash
git add -A
git commit -m "feat(core): 워크스페이스 뼈대 + POSIX 인용기

SSH exec 요청은 argv 벡터가 아니라 단일 문자열을 나르고(RFC 4254 6.5)
원격 sshd 가 로그인 셸 -c 로 실행하므로, argv 의미 보존은 인용기의
정확성에만 의존한다. 이 함수가 보안 경계다."
```

---

## Task 2: assemble — Intent → Operation

**Files:**
- Create: `packages/core/src/types.ts`, `packages/core/src/wire/assemble.ts`
- Test: `packages/core/test/assemble.test.ts`, `packages/core/test/helpers/shell-split.ts`(Task 1에서 이동)

**Interfaces:**
- Consumes: `posixQuote`, `quoteArgv`, **`assertWireEncodable`**, `SentinelError` (Task 1)
- Produces:
  - `type ShellFamily = 'posix-sh'`
  - `type Intent` — **2-변형 유니온** (`exec` | `shell`). `upload`/`download`는 C단계 전송 태스크에서 추가한다
  - `type WireCommand = { readonly text: string; readonly argvCanonical: readonly string[]; readonly quoteStyle: ShellFamily }`
  - `type Operation = { readonly kind: 'exec'; readonly sourceKind: 'exec' | 'shell'; readonly wire: WireCommand; readonly hash: string }`
  - `function assemble(intent: Intent, shellFamily: ShellFamily): Operation` — `hash`는 `sha256(sourceKind + NUL + wire.text)` (Grok 라운드7 치명 2)

- [x] **Step 1: 실패하는 테스트 작성**

`packages/core/test/assemble.test.ts`:
```ts
import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { assemble } from '../src/wire/assemble.js'
import { SentinelError } from '../src/errors.js'

const exec = (argv: string[], extra: Record<string, unknown> = {}) =>
  assemble({ kind: 'exec', argv, ...extra } as never, 'posix-sh')

describe('assemble — exec', () => {
  it('argv 만 있으면 인용해 이어붙인다', () => {
    const op = exec(['df', '-h'])
    expect(op.kind).toBe('exec')
    if (op.kind !== 'exec') throw new Error('unreachable')
    expect(op.wire.text).toBe("'df' '-h'")
    expect(op.wire.argvCanonical).toEqual(['df', '-h'])
    expect(op.wire.quoteStyle).toBe('posix-sh')
  })

  it('cwd 는 cd -- 접두로 인코딩한다', () => {
    const op = exec(['ls'], { cwd: '/var/www' })
    if (op.kind !== 'exec') throw new Error('unreachable')
    expect(op.wire.text).toBe("CDPATH= cd -- '/var/www' && 'ls'")
  })

  it('- 로 시작하는 cwd 도 안전하다', () => {
    const op = exec(['ls'], { cwd: '-rf' })
    if (op.kind !== 'exec') throw new Error('unreachable')
    expect(op.wire.text).toBe("CDPATH= cd -- './-rf' && 'ls'")
  })

  it('env 는 대입 접두로 인코딩한다', () => {
    const op = exec(['printenv', 'FOO'], { env: { FOO: 'b ar' } })
    if (op.kind !== 'exec') throw new Error('unreachable')
    expect(op.wire.text).toBe("FOO='b ar' 'printenv' 'FOO'")
  })

  it('cwd 와 env 가 함께면 cd 가 먼저다', () => {
    const op = exec(['x'], { cwd: '/tmp', env: { A: '1' } })
    if (op.kind !== 'exec') throw new Error('unreachable')
    expect(op.wire.text).toBe("CDPATH= cd -- '/tmp' && A='1' 'x'")
  })

  it('env 키가 여러 개면 사전순으로 안정 정렬한다', () => {
    const op = exec(['x'], { env: { B: '2', A: '1' } })
    if (op.kind !== 'exec') throw new Error('unreachable')
    expect(op.wire.text).toBe("A='1' B='2' 'x'")
  })

  it('잘못된 env 키를 거부한다', () => {
    for (const bad of ['1A', 'A-B', 'A B', '', 'A=B']) {
      expect(() => exec(['x'], { env: { [bad]: 'v' } })).toThrow(SentinelError)
    }
  })

  it('조립기가 eval 접두를 생성하지 않는다', () => {
    // 오라클 주의: not.toContain('eval') 은 argv0 가 'eval' 이면 오탐이다.
    // 검사해야 할 것은 "조립기가 만든 접두"이므로 인용된 argv 부분을 잘라내고 본다.
    const op = exec(['x'], { cwd: '/tmp', env: { A: '1' } })
    if (op.kind !== 'exec') throw new Error('unreachable')
    const prefix = op.wire.text.slice(0, op.wire.text.indexOf("'x'"))
    expect(prefix).toBe("CDPATH= cd -- '/tmp' && A='1' ")
    expect(prefix).not.toMatch(/\beval\b/)
  })

  it('env 값의 작은따옴표를 인용한다', () => {
    const op = exec(['x'], { env: { MSG: "it's" } })
    if (op.kind !== 'exec') throw new Error('unreachable')
    expect(op.wire.text).toBe("MSG='it'\\''s' 'x'")
  })

  it('env 값의 NUL 을 거부한다', () => {
    expect(() => exec(['x'], { env: { A: 'b\0c' } })).toThrow(SentinelError)
  })

  it('공백·개행을 포함한 cwd 를 인용한다', () => {
    const op = exec(['x'], { cwd: '/tmp/a b\nc' })
    if (op.kind !== 'exec') throw new Error('unreachable')
    expect(op.wire.text).toBe("CDPATH= cd -- '/tmp/a b\nc' && 'x'")
  })

  it('timeoutMs 는 wire 와 hash 에 영향을 주지 않는다', () => {
    const a = exec(['df', '-h'], { timeoutMs: 1000 })
    const b = exec(['df', '-h'], { timeoutMs: 9999 })
    if (a.kind !== 'exec' || b.kind !== 'exec') throw new Error('unreachable')
    expect(a.wire.text).toBe(b.wire.text)
    expect(a.hash).toBe(b.hash)
  })

  it('hash 는 sourceKind + NUL + wire.text 의 sha256 이다', () => {
    const op = exec(['df', '-h'])
    if (op.kind !== 'exec') throw new Error('unreachable')
    const expected = createHash('sha256').update(`exec\0${op.wire.text}`, 'utf8').digest('hex')
    expect(op.hash).toBe(`sha256:${expected}`)
  })

  it('hash 는 wire.text 만의 sha256 이 아니다 (라운드7 치명 2 회귀 가드)', () => {
    const op = exec(['df', '-h'])
    if (op.kind !== 'exec') throw new Error('unreachable')
    const bare = createHash('sha256').update(op.wire.text, 'utf8').digest('hex')
    expect(op.hash).not.toBe(`sha256:${bare}`)
  })

  it('빈 argv 를 거부한다', () => {
    expect(() => exec([])).toThrow(SentinelError)
  })

  it('NUL 인자를 거부한다', () => {
    expect(() => exec(['ls', 'a\0b'])).toThrow(SentinelError)
  })

  it('같은 입력은 같은 해시를 준다', () => {
    expect(exec(['df', '-h']).hash).toBe(exec(['df', '-h']).hash)
  })

  it('다른 입력은 다른 해시를 준다', () => {
    expect(exec(['df', '-h']).hash).not.toBe(exec(['df', '-x']).hash)
  })
})

describe('assemble — shell', () => {
  it('스크립트를 원문 그대로 싣는다', () => {
    const op = assemble({ kind: 'shell', script: "df -h | awk '{print $5}'" }, 'posix-sh')
    if (op.kind !== 'exec') throw new Error('unreachable')
    expect(op.wire.text).toBe("df -h | awk '{print $5}'")
    expect(op.wire.argvCanonical).toEqual([])
  })

  it('cwd 가 있으면 cd 접두를 붙인다', () => {
    const op = assemble({ kind: 'shell', script: 'ls', cwd: '/tmp' }, 'posix-sh')
    if (op.kind !== 'exec') throw new Error('unreachable')
    expect(op.wire.text).toBe("CDPATH= cd -- '/tmp' || exit $?\nls")
  })

  it('스크립트는 인용하지 않는다 — 그래서 항상 승인 대상이다', () => {
    const op = assemble({ kind: 'shell', script: 'rm -rf /tmp/x || true' }, 'posix-sh')
    if (op.kind !== 'exec') throw new Error('unreachable')
    expect(op.wire.text).toBe('rm -rf /tmp/x || true')
    expect(op.wire.argvCanonical).toEqual([])
  })

  it('NUL 을 포함한 스크립트를 거부한다', () => {
    expect(() => assemble({ kind: 'shell', script: 'a\0b' }, 'posix-sh')).toThrow(SentinelError)
  })
})

describe('assemble — 미지원 셸', () => {
  it('posix-sh 가 아니면 거부한다', () => {
    expect(() =>
      assemble({ kind: 'exec', argv: ['ls'] }, 'powershell' as never),
    ).toThrow(SentinelError)
  })
})
```

- [x] **Step 2: 테스트가 실패하는지 확인**

```bash
npx vitest run --project unit packages/core/test/assemble.test.ts
```
Expected: FAIL — `Cannot find module '../src/wire/assemble.js'`

- [x] **Step 3: 타입 정의**

`packages/core/src/types.ts`:
```ts
export type ShellFamily = 'posix-sh'

/**
 * A단계는 exec 와 shell 만 다룬다. upload/download 변형은 SFTP realpath 해석이
 * 붙는 C단계 전송 태스크에서 이 유니온에 추가한다 — 지금 넣으면 realpath 없이
 * "Absolute" 라는 거짓 이름의 필드가 생긴다. 유니온에 나중에 추가하면 TypeScript
 * 망라성 검사가 assemble 을 강제로 갱신시킨다.
 */
export type Intent =
  | {
      readonly kind: 'exec'
      readonly argv: readonly string[]
      readonly cwd?: string
      readonly env?: Readonly<Record<string, string>>
      readonly timeoutMs?: number
    }
  | { readonly kind: 'shell'; readonly script: string; readonly cwd?: string; readonly timeoutMs?: number }

export type WireCommand = {
  readonly text: string
  readonly argvCanonical: readonly string[]
  readonly quoteStyle: ShellFamily
}

/**
 * hash 는 `sha256(wire.text)` 다 — 즉 **원격에 실제로 보낸 바이트**의 해시.
 * `timeoutMs` 는 wire 에 들어가지 않으므로 해시에도 들어가지 않는다(스펙 §4-2 정합).
 */
export type Operation = {
  readonly kind: 'exec'                   // 실행 채널 (나중에 sftp 가 추가된다)
  readonly sourceKind: 'exec' | 'shell'   // Intent 종류 — Grok 라운드7 치명 2
  readonly wire: WireCommand
  readonly hash: string                   // sha256(sourceKind + NUL + wire.text)
}
```

- [x] **Step 4: assemble 구현**

> ⚠⚠ **이 코드 블록은 실물과 동기화돼 있지 않다 — 그대로 옮기면 이 프로젝트의 첫 치명을
> 되살린다.** 아래 `cdPrefixExec`/`cdPrefixShell` 은 `posixQuote(cwd)` 를 그대로 부르는데,
> 실물은 **`posixQuote(normalizeCwd(cwd))`** 다. `normalizeCwd` 는 이 계획 문서에 **정의하는
> 블록이 없다**(교차검증 C1-01).
>
> 빠뜨리면: `cwd:'-'` → `CDPATH= cd -- '-' && 'ls'` → `cd -` 는 `$OLDPWD` 로 가고,
> OLDPWD 가 없으면 **dash·busybox ash 가 rc=0 으로 성공하며 chdir 하지 않는다.** `&&` 도
> `|| exit $?` 도 발동하지 않아 승인된 디렉터리와 실행 디렉터리가 갈린다(불변조건 8).
> dash 는 데비안·우분투의 기본 `/bin/sh` 다.
>
> **실물 `packages/core/src/wire/assemble.ts` 가 진실원이다.** 같은 태스크 Step 1 기대값
> (`"CDPATH= cd -- './-rf' && 'ls'"`)은 이미 정규화된 형태이므로, 아래 블록을 그대로 쓰면
> 그 자리에서 RED 가 뜬다 — 그것이 유일한 안전망이다. 스펙 §4-3 `norm` · 백로그 B-26.

`packages/core/src/wire/assemble.ts`:
```ts
import { createHash } from 'node:crypto'
import { SentinelError } from '../errors.js'
import type { Intent, Operation, ShellFamily, WireCommand } from '../types.js'
import { posixQuote, quoteArgv } from './quote.js'

const ENV_KEY = /^[A-Za-z_][A-Za-z0-9_]*$/

function sha256(s: string): string {
  return `sha256:${createHash('sha256').update(s, 'utf8').digest('hex')}`
}

// 원격 프로필의 CDPATH 를 무력화한다 — 상대 cwd 가 다른 디렉터리로 해석되는 것과,
// POSIX 가 요구하는 cd 의 stdout 출력(= 명령 출력 오염)을 함께 막는다. Grok 라운드7 M2.
const CDPATH_GUARD = 'CDPATH= '

/** exec 용. 뒤가 인용된 단일 단순 명령이라 && 로 충분하다. */
function cdPrefixExec(cwd: string | undefined): string {
  return cwd === undefined ? '' : `${CDPATH_GUARD}cd -- ${posixQuote(cwd)} && `
}

/**
 * shell 용. **&& 를 쓰면 안 된다** — POSIX 에서 && 와 || 는 같은 우선순위·좌결합이라
 * 스크립트 본문의 최상위 || 가 접두와 결합해, cd 가 실패해도 || 뒤가 원래 디렉터리에서
 * 실행된다(Grok 라운드7 치명 1, 실제 sh 로 실측). 스크립트를 { } 나 ( ) 로 감싸지도
 * 않는다 — 감싸면 here-doc·끝나는 주석·불균형 중괄호가 조립을 깨뜨린다.
 */
function cdPrefixShell(cwd: string | undefined): string {
  return cwd === undefined ? '' : `${CDPATH_GUARD}cd -- ${posixQuote(cwd)} || exit $?\n`
}

/**
 * 빈 cwd 는 거부한다. "지정했다"와 "생략했다"의 구분을 흐리고, **실패를 기대할 수 없다** —
 * POSIX 는 빈 피연산자를 미명세로 두고 dash 는 rc=0 으로 성공하며 chdir 하지 않는다(실측).
 * 초안이 "POSIX sh 에서 반드시 실패한다" 고 적은 것은 bash 하나로 재고 일반화한 오류다.
 */
function assertCwd(cwd: string | undefined): void {
  if (cwd === '') {
    throw new SentinelError('UNQUOTABLE_ARG', 'cwd 가 빈 문자열이다 — 지정하지 않으려면 필드를 생략하라')
  }
}

function envPrefix(env: Readonly<Record<string, string>> | undefined): string {
  if (env === undefined) return ''
  // 기본 sort() 는 UTF-16 코드 유닛 순서이며 locale 비의존이라 해시가 재현된다.
  // **localeCompare 로 바꾸지 말 것** — 같은 Intent 가 서버마다 다른 wireHash 를 갖게 된다.
  const keys = Object.keys(env).sort()
  // 빈 객체 거부: 통과시키면 env:{} 와 env 생략이 같은 wire·같은 해시가 되어
  // "env 를 지정했으므로 에스컬레이션"(불변조건 5)이 감사에서 복원되지 않는다.
  if (keys.length === 0) {
    throw new SentinelError('INVALID_ENV_KEY', 'env 가 빈 객체다 — 지정하지 않으려면 필드를 생략하라')
  }
  for (const k of keys) {
    if (!ENV_KEY.test(k)) {
      throw new SentinelError('INVALID_ENV_KEY', `환경변수 키가 규칙에 맞지 않는다: ${JSON.stringify(k)}`)
    }
  }
  return `${keys.map((k) => `${k}=${posixQuote(env[k] as string)}`).join(' ')} `
}

function wire(
  sourceKind: 'exec' | 'shell',
  text: string,
  argvCanonical: readonly string[],
): Operation {
  const w: WireCommand = { text, argvCanonical, quoteStyle: 'posix-sh' }
  // 구분자 NUL 은 wire.text 에 올 수 없으므로(§4-1) 접합 모호성이 없다.
  return { kind: 'exec', sourceKind, wire: w, hash: sha256(`${sourceKind}\0${text}`) }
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
      assertCwd(intent.cwd)
      const text = `${cdPrefixExec(intent.cwd)}${envPrefix(intent.env)}${quoteArgv(intent.argv)}`
      return wire('exec', text, [...intent.argv])
    }
    case 'shell': {
      // script 는 인용하지 않고 원문 그대로 싣는다(그래서 항상 승인 대상이다). 인용을
      // 거치지 않으므로 posixQuote 의 정의역 검사도 타지 않는다 — 여기서 직접 부른다.
      assertWireEncodable(intent.script, '스크립트')
      assertCwd(intent.cwd)
      return wire('shell', `${cdPrefixShell(intent.cwd)}${intent.script}`, [])
    }
  }
}
```

- [x] **Step 5: 테스트 통과 확인**

```bash
npx vitest run --project unit packages/core/test/assemble.test.ts
npm run typecheck && npm run lint
```
Expected: 17 tests PASS

> ⚠ **이 Step 1 블록은 실물과 동기화된 상태다 — 함부로 되돌리지 마라.** 5축 감사(M-4)가
> 잡았듯 한동안 이 블록이 라운드7 치명 2건(`cd … &&` · `sha256(wire.text)`)을 "정상 동작"
> 으로 고정하고 있었다. **계획을 재실행하면 그 테스트를 쓰고 구현을 버그로 되돌린다** —
> GOVERNANCE §3이 지목한 실패 모드가 계획 문서 안에 있었던 셈이다. 실물은
> `packages/core/test/assemble.test.ts` 이며 그쪽이 진실원이다.

> **착수 후 정정 — 실제 58 tests.** 위 "17"은 첫 `describe` 블록만 센 수치다(exec 17 + shell 4
> \+ 미지원 셸 1 = 22가 계획에 적힌 테스트의 실제 개수). 여기에 착수 중 발견한 두 묶음이
> 더해져 58이 됐다:
>
> **(1) `shell` 분기가 UTF-8 정의역 밖이었다.** `exec` 경로는 `posixQuote`가 막지만 `script`는
> **인용하지 않고 원문 그대로 싣기 때문에** 그 검사를 타지 않는다. NUL만 보고 있어서
> 고립 서로게이트가 통과했다 — 스펙 §4-1에 방금 추가한 조건이 한쪽 경로에만 적용된
> 상태였다. RED로 확인했더니 정확히 이 1건만 실패하고 argv·cwd·env 3건은 이미 통과했다.
>
> 수정은 **"와이어를 건널 수 없는 문자열"의 정의를 `assertWireEncodable`로 한 곳에 모으는
> 것**이다. 인용 여부와 무관한 검사이므로 `posixQuote` 안이 아니라 밖에 둔다. 정의가 두
> 군데로 갈라지면 한쪽만 고쳐지고, 그게 이 프로젝트가 반복해서 잡고 있는 결함 클래스다.
>
> **(2) 접두 조립을 셸 관점에서 검증한다.** Task 1의 독립 오라클 `shellSplit`을
> `test/helpers/`로 빼서 재사용한다. `toBe(리터럴)`은 조립기가 만든 문자열이 계획 문서와
> 같은지만 보지만, 여기서는 **셸이 그 문자열을 어떻게 토큰으로 가르는지**를 본다:
> `CDPATH= cd -- './tmp/a b' && 'ls' '-la'` → `['CDPATH=','cd','--','./tmp/a b','&&','ls','-la']`.
> **레퍼런스가 무너진 C2(cwd/env 접두 조립 버그)가 정확히 이 층이고**, 계획의 T1b가
> Docker에서 하려는 검증의 유닛 몫이다. 공용 코퍼스 29개를 `cwd`에 그대로 태운다.

- [x] **Step 6: 커밋**

```bash
git add -A
git commit -m "feat(core): assemble — Intent 를 확정 Operation 으로

cwd 는 cd -- 접두, env 는 대입 접두로 와이어에 인코딩한다.
SSH env 채널 요청을 쓰지 않는 이유는 서버 AcceptEnv 설정에 따라
조용히 무시될 수 있어 '보낸 것 = 실행된 환경' 이 깨지기 때문이다.
eval 은 절대 생성하지 않는다."
```

---

## Task 3: 설정 스키마 · 단일 소스 로더 · epoch

> **백로그**: [B-12](../../backlog.md) Windows 상태 파일 권한 경고 — `configPath()` 옆에 `warnIfWorldReadable(path)`를 두고 서버·CLI 양쪽이 부른다 (스펙 §6-3 · §9-8).

**Files:**
- Create: `packages/core/src/config/schema.ts`, `packages/core/src/config/load.ts`, `packages/core/src/config/permissions.ts`
- Test: `packages/core/test/config.test.ts`, `packages/core/test/permissions.test.ts`

**Interfaces:**
- Consumes: `SentinelError` (Task 1)
- Produces:
  - `type AuthConfig = { kind: 'agent' } | { kind: 'key'; identityFile: string }`
  - `type HostConfig = { id, hostname, port, user, auth, shellFamily, defaultTimeoutMs, maxOutputBytes }`
  - `type ArgRule`, `type AllowRule`, `type TransferConfig`, `type SentinelConfig`
  - `function canonicalJson(v: unknown): string`
  - `function epochOf(v: unknown): string`
  - `function parseConfig(raw: unknown): SentinelConfig` — 실패 시 `SentinelError('CONFIG_INVALID')`
  - `function configPath(env: NodeJS.ProcessEnv, home: string): string`
  - `type PermissionWarning = { code: 'WORLD_READABLE' | 'OUTSIDE_HOME'; message: string }`
  - `function checkStatePermissions(filePath: string, opts: { platform: string; home: string; mode?: number }): PermissionWarning | undefined` — B-12

- [x] **Step 1: 실패하는 테스트 작성**

`packages/core/test/config.test.ts`:
```ts
import { describe, expect, it } from 'vitest'
import { canonicalJson, configPath, epochOf, parseConfig } from '../src/config/load.js'
import { SentinelError } from '../src/errors.js'

const minimal = {
  tenantId: 'local',
  hosts: [{ id: 'web1', hostname: '10.0.0.11', user: 'deploy', auth: { kind: 'agent' } }],
  policy: { autoAllow: [{ argv0: 'uptime', args: [] }] },
}

describe('configPath — 단일 소스', () => {
  it('환경변수가 있으면 그것만 쓴다', () => {
    expect(configPath({ SENTINEL_SSH_CONFIG: '/etc/x.json' }, '/home/u')).toBe('/etc/x.json')
  })

  it('없으면 홈 아래 고정 경로', () => {
    expect(configPath({}, '/home/u')).toBe('/home/u/.sentinel-ssh/config.json')
  })
})

describe('parseConfig', () => {
  it('최소 설정을 파싱하고 기본값을 채운다', () => {
    const c = parseConfig(minimal)
    expect(c.hosts[0]?.port).toBe(22)
    expect(c.hosts[0]?.shellFamily).toBe('posix-sh')
    expect(c.hosts[0]?.defaultTimeoutMs).toBe(120_000)
    expect(c.hosts[0]?.maxOutputBytes).toBe(102_400)
    expect(c.transfer).toBeUndefined()
  })

  it('알 수 없는 shellFamily 를 거부한다', () => {
    const bad = { ...minimal, hosts: [{ ...minimal.hosts[0], shellFamily: 'powershell' }] }
    expect(() => parseConfig(bad)).toThrow(SentinelError)
  })

  it('호스트 id 중복을 거부한다', () => {
    const bad = { ...minimal, hosts: [minimal.hosts[0], minimal.hosts[0]] }
    expect(() => parseConfig(bad)).toThrow(SentinelError)
  })

  it('NFC 정규화 후 같아지는 id 도 중복으로 거부한다', () => {
    // "café"(U+00E9) 와 "café"(NFD) — 정규화 없이 검사하면 둘 다 통과한 뒤
    // resolve 의 NFC 맵에서 뒤 항목이 앞을 덮어써 앞 호스트가 조용히 사라진다.
    const bad = {
      ...minimal,
      hosts: [
        { ...minimal.hosts[0], id: 'café' },
        { ...minimal.hosts[0], id: 'café', hostname: '10.0.0.99' },
      ],
    }
    expect(() => parseConfig(bad)).toThrow(SentinelError)
  })

  it('비밀번호 인증을 거부한다 (코드 경로 자체가 없어야 한다)', () => {
    const bad = {
      ...minimal,
      hosts: [{ ...minimal.hosts[0], auth: { kind: 'password', password: 'x' } }],
    }
    expect(() => parseConfig(bad)).toThrow(SentinelError)
  })

  it('호스트가 하나도 없으면 거부한다', () => {
    expect(() => parseConfig({ ...minimal, hosts: [] })).toThrow(SentinelError)
  })

  it('중첩된 알 수 없는 키도 거부한다', () => {
    const bad = { ...minimal, hosts: [{ ...minimal.hosts[0], extra: 1 }] }
    expect(() => parseConfig(bad)).toThrow(SentinelError)
  })

  it('pathUnder 는 절대 경로여야 한다', () => {
    const bad = {
      ...minimal,
      policy: { autoAllow: [{ argv0: 'tail', args: [{ pathUnder: 'var/log' }] }] },
    }
    expect(() => parseConfig(bad)).toThrow(SentinelError)
  })

  it('argPattern 길이 상한을 넘으면 거부한다', () => {
    const bad = {
      ...minimal,
      policy: { autoAllow: [{ argv0: 'x', args: [{ argPattern: 'a'.repeat(201) }] }] },
    }
    expect(() => parseConfig(bad)).toThrow(SentinelError)
  })

  it('알 수 없는 최상위 키를 거부한다 (오타 강등 방지)', () => {
    expect(() => parseConfig({ ...minimal, polciy: {} })).toThrow(SentinelError)
  })

  it('알 수 없는 ArgRule 종류를 거부한다', () => {
    const bad = {
      ...minimal,
      policy: { autoAllow: [{ argv0: 'df', args: [{ anyRest: true }] }] },
    }
    expect(() => parseConfig(bad)).toThrow(SentinelError)
  })

  it('네 가지 ArgRule 을 받는다', () => {
    const c = parseConfig({
      ...minimal,
      policy: {
        autoAllow: [
          {
            argv0: 'tail',
            args: [{ arg: '-n' }, { argPattern: '[0-9]{1,5}' }, { pathUnder: '/var/log' }, { anyOne: true }],
          },
        ],
      },
    })
    expect(c.policy.autoAllow[0]?.args).toHaveLength(4)
  })

  it('transfer 가 있으면 그대로 보존한다', () => {
    const c = parseConfig({ ...minimal, transfer: { localRoot: 'C:/w', remoteRoots: ['/srv'] } })
    expect(c.transfer?.remoteRoots).toEqual(['/srv'])
  })
})

describe('canonicalJson / epochOf', () => {
  it('키 순서가 달라도 같은 결과', () => {
    expect(canonicalJson({ a: 1, b: 2 })).toBe(canonicalJson({ b: 2, a: 1 }))
    expect(epochOf({ a: 1, b: 2 })).toBe(epochOf({ b: 2, a: 1 }))
  })

  it('값이 다르면 다른 epoch', () => {
    expect(epochOf({ a: 1 })).not.toBe(epochOf({ a: 2 }))
  })

  it('중첩 객체와 배열도 안정적이다', () => {
    expect(canonicalJson({ x: [{ b: 1, a: 2 }] })).toBe(canonicalJson({ x: [{ a: 2, b: 1 }] }))
  })
})
```

- [x] **Step 2: 테스트가 실패하는지 확인**

```bash
npx vitest run --project unit packages/core/test/config.test.ts
```
Expected: FAIL — 모듈 없음

- [x] **Step 3: zod 의존성 추가**

```bash
npm install -w @sentinel-ssh/core zod@^4.2.0
```

- [x] **Step 4: 스키마 구현**

> ⚠⚠ **이 블록은 실물과 동기화돼 있지 않다 — 그대로 옮기면 부팅 게이트 둘이 사라진다**
> (라운드19 P1-03). 실물 `packages/core/src/config/schema.ts` 가 진실원이다.
>
> 아래 블록에 **없는 것**:
> - `pathUnderIssue()` — `pathUnder` 규칙의 다섯 조건 부팅 게이트(B-31 `DONE`).
>   빠뜨리면 `{"pathUnder": "/srv/app/../.."}` 한 줄이 정규화되어 **모든 절대 경로를
>   auto-allow** 로 만든다. 이 블록은 `z.string().startsWith('/')` 만 보므로 통과시킨다.
> - `nestedQuantifierIssue()` — 중첩 수량자 부팅 거부(B-6 재판정, 라운드19).
>   빠뜨리면 `(a+)+` 규칙이 등록되고 모델이 보낸 **32바이트 인자로 15초**가 걸린다(실측).
>
> Task 2 Step 4 와 달리 이 블록에는 오랫동안 경고가 없었다. 그래서 계획을 재실행하면
> 아무 저항 없이 두 게이트가 지워진다 — **5축 감사 M-4 가 지목한 실패 모드 그대로다.**

`packages/core/src/config/schema.ts`:
```ts
import { z } from 'zod'

export const AuthSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('agent') }).strict(),
  z.object({ kind: z.literal('key'), identityFile: z.string().min(1) }).strict(),
])

export const HostSchema = z
  .object({
    id: z.string().min(1),
    hostname: z.string().min(1),
    port: z.number().int().min(1).max(65535).default(22),
    user: z.string().min(1),
    auth: AuthSchema,
    shellFamily: z.literal('posix-sh').default('posix-sh'),
    // 상한은 클라이언트 idle(30분) **미만**이어야 한다 — 서버가 먼저 타임아웃해야
    // 감사에 결말이 남는다. MAX_TIMEOUT_MS = 1_800_000 - 60_000 (Grok 라운드10 M2).
    defaultTimeoutMs: z.number().int().min(1_000).max(MAX_TIMEOUT_MS).default(120_000),
    maxOutputBytes: z.number().int().min(1_024).max(10_485_760).default(102_400),
  })
  .strict()

export const ArgRuleSchema = z.union([
  z.object({ arg: z.string() }).strict(),
  z.object({ argPattern: z.string().min(1).max(200) }).strict(),
  z.object({ pathUnder: z.string().startsWith('/') }).strict(),
  z.object({ anyOne: z.literal(true) }).strict(),
])

export const AllowRuleSchema = z
  .object({ argv0: z.string().min(1), args: z.array(ArgRuleSchema) })
  .strict()

export const TransferSchema = z
  .object({ localRoot: z.string().min(1), remoteRoots: z.array(z.string().startsWith('/')).min(1) })
  .strict()

export const ConfigSchema = z
  .object({
    // tenantId 는 trust/<tenantId>.json · audit/<tenantId>.jsonl 의 조각이 된다(스펙 §6-3).
    // 제한이 없으면 "../evil" 이 상태 디렉터리 밖에 쓰인다 — Grok 라운드10 M1.
    tenantId: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/, '…').default('local'),
    hosts: z.array(HostSchema).min(1),
    policy: z.object({ autoAllow: z.array(AllowRuleSchema) }).strict(),
    transfer: TransferSchema.optional(),
  })
  .strict()
  .superRefine((cfg, ctx) => {
    // NFC 정규화 기준으로 중복을 본다. 정규화 없이 검사하면 "café"(U+00E9) 와
    // "café"(NFD) 가 서로 다른 id 로 통과한 뒤, resolve 의 NFC 맵에서
    // 뒤 항목이 앞을 덮어써 앞 호스트 설정이 조용히 사라진다.
    const seen = new Set<string>()
    for (const h of cfg.hosts) {
      const key = h.id.normalize('NFC')
      if (seen.has(key)) {
        ctx.addIssue({ code: 'custom', message: `호스트 id 중복(NFC 기준): ${h.id}`, path: ['hosts'] })
      }
      seen.add(key)
    }

    // argPattern 을 부팅 시점에 컴파일한다. 매칭 시점에 컴파일하면 잘못된 패턴이
    // 요청 경로에서 SyntaxError 를 던져 툴이 감사도 없이 터진다. 설정 검증 실패는
    // 프로세스 종료라는 원칙(스펙 §6-1)과도 일관되게 만든다.
    for (const [ri, rule] of cfg.policy.autoAllow.entries()) {
      for (const [ai, a] of rule.args.entries()) {
        if (!('argPattern' in a)) continue
        try {
          new RegExp(a.argPattern, 'u')
        } catch (e) {
          ctx.addIssue({
            code: 'custom',
            message: `argPattern 을 컴파일할 수 없다: ${String(e)}`,
            path: ['policy', 'autoAllow', ri, 'args', ai],
          })
        }
      }
    }
  })

export type AuthConfig = z.infer<typeof AuthSchema>
export type HostConfig = z.infer<typeof HostSchema>
export type ArgRule = z.infer<typeof ArgRuleSchema>
export type AllowRule = z.infer<typeof AllowRuleSchema>
export type TransferConfig = z.infer<typeof TransferSchema>
export type SentinelConfig = z.infer<typeof ConfigSchema>
```

`packages/core/src/config/load.ts`:
```ts
import { createHash } from 'node:crypto'
import path from 'node:path'
import { SentinelError } from '../errors.js'
import { ConfigSchema, type SentinelConfig } from './schema.js'

/** 설정 소스는 단 하나다. 폴백 체인을 추가하지 말 것 (스펙 §6-1). */
export function configPath(env: NodeJS.ProcessEnv, home: string): string {
  const explicit = env['SENTINEL_SSH_CONFIG']
  if (explicit !== undefined && explicit !== '') return explicit
  return path.join(home, '.sentinel-ssh', 'config.json')
}

export function parseConfig(raw: unknown): SentinelConfig {
  const r = ConfigSchema.safeParse(raw)
  if (!r.success) {
    throw new SentinelError('CONFIG_INVALID', '설정 검증 실패', {
      issues: r.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`),
    })
  }
  return r.data
}

/** 키 순서에 무관한 안정 직렬화. epoch 계산의 입력이다. */
export function canonicalJson(v: unknown): string {
  if (v === null || typeof v !== 'object') return JSON.stringify(v) ?? 'null'
  if (Array.isArray(v)) return `[${v.map(canonicalJson).join(',')}]`
  const entries = Object.entries(v as Record<string, unknown>)
    .filter(([, val]) => val !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
  return `{${entries.map(([k, val]) => `${JSON.stringify(k)}:${canonicalJson(val)}`).join(',')}}`
}

/** 스펙 §6-5 대로 sha256 hex 전체다. 잘라 쓰지 않는다 — 한쪽만 자르면 비교가 어긋난다. */
export function epochOf(v: unknown): string {
  return createHash('sha256').update(canonicalJson(v), 'utf8').digest('hex')
}
```

- [x] **Step 5: 테스트 통과 확인**

```bash
npx vitest run --project unit packages/core/test/config.test.ts
npm run typecheck && npm run lint
```
Expected: 13 tests PASS

> **착수 후 정정 — 실제 41 tests (config 25 + permissions 16).** 계획의 "13"은 첫 describe만
> 센 수치다. 착수 중 세 가지가 더 붙었다.
>
> **(1) NFC/NFD 픽스처를 이스케이프로 쓴다.** 위 Step 1 원문은 소스에 `'café'` 를 두 번 적고
> 하나에 `// NFD` 주석을 달았는데, 두 글자가 눈으로 구분되지 않아 **둘 다 NFC 여도 아무도
> 모른다** — 그러면 이 테스트는 "평범한 중복"만 검증하고 통과한다. 코퍼스에서 정확히 그
> 일이 있었다(Grok 라운드8 M2). 지금은 `String.fromCharCode(0x00e9)` / `(0x0301)` 로 써서
> **소스에 정규화될 문자가 아예 없고**, 두 값이 실제로 다른 정규화 형태인지 단언하는
> 전제 테스트를 앞에 뒀다. (이 세션에서 편집 도구가 실제로 두 번 정규화해 버렸고, 그때마다
> 전제 테스트가 잡았다.)
>
> **(2) `configPath` 기대값은 구분자 무관하게 쓴다.** 반환값은 로컬 파일 경로이므로
> 구분자는 **플랫폼 네이티브가 맞다**(Windows 에서 `C:\Users\x\...`). 리터럴로 박으면
> POSIX 에서만 통과한다.
>
> **(3) B-12 `checkStatePermissions` 를 여기서 만든다.** 스펙 §6-3 · §9-8. **순수 함수**로
> 두고 `stat` 은 호출자가 한다 — 그래야 파일시스템 없이, 그리고 테스트가 도는 플랫폼과
> 무관하게 두 플랫폼 규칙을 모두 검사할 수 있다. 홈 포함 판정은 **`path.win32` 를 명시**해야
> 한다: 그냥 `path` 를 쓰면 *이 코드가 도는 플랫폼*의 규칙이 적용돼 리눅스 CI 에서
> `C:\Users\me\x` 가 통째로 한 세그먼트가 되고 판정이 뒤집힌다(실측 확인).
> 서버·CLI 배선은 Task 12 다.

- [x] **Step 6: 커밋**

```bash
git add -A
git commit -m "feat(core): 설정 스키마 + 단일 소스 로더 + epoch

설정 소스는 SENTINEL_SSH_CONFIG 하나이며 폴백 체인이 없다.
zod strict 로 알 수 없는 키를 거부해 오타가 조용히 기본값으로
강등되는 경로를 없앤다. anyRest 는 스키마에 존재하지 않는다."
```

---

## Task 4: HostInventory + resolve (C1 대응)

**Files:**
- Create: `packages/core/src/principal.ts`, `packages/core/src/inventory/types.ts`, `packages/core/src/inventory/file-inventory.ts`
- Test: `packages/core/test/inventory.test.ts`

**Interfaces:**
- Consumes: `SentinelConfig`, `HostConfig`, `epochOf` (Task 3), `SentinelError` (Task 1)
- Produces:
  - `type Principal = { readonly tenantId: string; readonly id: string; readonly source: 'stdio-local' }`
  - `function localPrincipal(tenantId: string): Principal`
  - `type ResolvedHost = { readonly config: HostConfig; readonly tenantId: string; readonly inventoryEpoch: string }`
  - `interface HostInventory { readonly epoch: string; resolve(principal: Principal, name: string): ResolvedHost; list(principal: Principal): readonly HostConfig[] }`
  - `function createFileInventory(cfg: SentinelConfig): HostInventory`

- [x] **Step 1: 실패하는 테스트 작성**

`packages/core/test/inventory.test.ts`:
```ts
import { describe, expect, it } from 'vitest'
import { createFileInventory } from '../src/inventory/file-inventory.js'
import { localPrincipal } from '../src/principal.js'
import { parseConfig } from '../src/config/load.js'
import { SentinelError } from '../src/errors.js'

const cfg = parseConfig({
  tenantId: 'local',
  hosts: [
    { id: 'web1', hostname: '10.0.0.11', user: 'deploy', auth: { kind: 'agent' } },
    { id: 'db1', hostname: '10.0.0.12', user: 'deploy', auth: { kind: 'agent' } },
  ],
  policy: { autoAllow: [] },
})
const inv = createFileInventory(cfg)
const p = localPrincipal('local')

describe('resolve — 정확 일치만', () => {
  it('등록된 이름을 해석한다', () => {
    expect(inv.resolve(p, 'web1').config.hostname).toBe('10.0.0.11')
  })

  it('부분 문자열 매칭을 하지 않는다 (레퍼런스 C1)', () => {
    for (const bad of ['web', 'we', 'web12', '1']) {
      expect(() => inv.resolve(p, bad)).toThrow(SentinelError)
    }
  })

  it('호스트명(hostname)으로는 해석되지 않는다', () => {
    expect(() => inv.resolve(p, '10.0.0.11')).toThrow(SentinelError)
  })

  it('대소문자 폴딩을 하지 않는다', () => {
    expect(() => inv.resolve(p, 'WEB1')).toThrow(SentinelError)
  })

  it('유니코드 NFC 로 정규화한다', () => {
    const c2 = parseConfig({
      tenantId: 'local',
      hosts: [{ id: 'caf\u00e9', hostname: 'h', user: 'u', auth: { kind: 'agent' } }],
      policy: { autoAllow: [] },
    })
    const i2 = createFileInventory(c2)
    expect(i2.resolve(p, 'cafe\u0301').config.hostname).toBe('h')
  })

  it('키릴 문자 동형이의어를 거부한다', () => {
    expect(() => inv.resolve(p, '\u0440web1')).toThrow(SentinelError)
  })

  it('다른 테넌트의 호스트는 보이지 않는다', () => {
    const other = { tenantId: 'other', id: 'x', source: 'stdio-local' } as const
    expect(() => inv.resolve(other, 'web1')).toThrow(SentinelError)
  })

  it('해석 결과에 inventoryEpoch 이 실린다', () => {
    expect(inv.resolve(p, 'web1').inventoryEpoch).toBe(inv.epoch)
  })
})

describe('list', () => {
  it('테넌트의 호스트만 반환한다', () => {
    expect(inv.list(p).map((h) => h.id)).toEqual(['web1', 'db1'])
    expect(inv.list({ tenantId: 'other', id: 'x', source: 'stdio-local' })).toEqual([])
  })
})
```

- [x] **Step 2: 테스트가 실패하는지 확인**

```bash
npx vitest run --project unit packages/core/test/inventory.test.ts
```
Expected: FAIL — 모듈 없음

- [x] **Step 3: 구현**

> ⚠⚠ **이 블록은 실물과 동기화돼 있지 않다 — 라운드11·13 이 고친 4건이 전부 되돌아간다**
> (라운드19 P1-01). 실물 `packages/core/src/inventory/file-inventory.ts` 가 진실원이다.
>
> | 아래 블록 | 실물 | 되돌리면 |
> |---|---|---|
> | `return { config: host, … }` | `Object.freeze({ … })` | 해석 결과 봉투를 호출자가 바꿀 수 있다 |
> | (없음) | `Object.freeze({ ...h, auth: Object.freeze({ ...h.auth }) })` | 호스트 요소·`auth` 가 가변이다 |
> | `? cfg.hosts : []` | `? [...hosts] : []` | **내부 배열을 그대로 넘겨** 호출자가 인벤토리를 변조한다 |
> | `${name}` (원문) | `${forMessage(name)}` | 모델이 만든 제어문자·초장문이 오류 메시지·감사·stderr 로 그대로 나간다 |
>
> 마지막 줄은 특히 조용하다 — `cfg.hosts` 와 `[...hosts]` 는 눈으로 같아 보이고 타입도
> 같으며 테스트도 대부분 통과한다. **이 블록의 `- [x]` 완료 표시가 그 착시를 굳힌다.**

`packages/core/src/principal.ts`:
```ts
/**
 * 누가 요청했는가. 슬라이스 1 은 로컬 단일 principal 뿐이지만,
 * resolve·vet·approve·audit 이 처음부터 이것을 인자로 받는다.
 * 원격 전송 도입 시 Principal 은 전송 인증 결과에서만 만들어진다 — 툴 인자로 받지 않는다.
 */
export type Principal = {
  readonly tenantId: string
  readonly id: string
  readonly source: 'stdio-local'
}

export function localPrincipal(tenantId: string): Principal {
  return { tenantId, id: 'local', source: 'stdio-local' }
}
```

`packages/core/src/inventory/types.ts`:
```ts
import type { HostConfig } from '../config/schema.js'
import type { Principal } from '../principal.js'

export type ResolvedHost = {
  readonly config: HostConfig
  readonly tenantId: string
  readonly inventoryEpoch: string
}

export interface HostInventory {
  readonly epoch: string
  /** 실패 시 SentinelError('HOST_NOT_FOUND') 를 던진다. null 을 반환하지 않는다 — 정책이 null 을 받지 못하게. */
  resolve(principal: Principal, name: string): ResolvedHost
  list(principal: Principal): readonly HostConfig[]
}
```

`packages/core/src/inventory/file-inventory.ts`:
```ts
import { epochOf } from '../config/load.js'
import type { SentinelConfig } from '../config/schema.js'
import { SentinelError } from '../errors.js'
import type { Principal } from '../principal.js'
import type { HostInventory, ResolvedHost } from './types.js'

/**
 * 해석 규칙 (스펙 §5-5):
 *  - Unicode NFC 정규화 후 바이트 정확 일치
 *  - 대소문자 폴딩 없음 · 부분 문자열 매칭 없음 · hostname 매칭 없음
 *
 * 레퍼런스 C1 은 정책용 해석기(정확 일치)와 연결용 해석기(부분 매칭)가 따로 있어
 * 결과가 갈렸고, 그래서 정책이 "그런 서버 없음 → 허용" 을 반환하는 동안 연결은 성공했다.
 */
export function createFileInventory(cfg: SentinelConfig): HostInventory {
  const epoch = epochOf(cfg.hosts)
  const byId = new Map(cfg.hosts.map((h) => [h.id.normalize('NFC'), h]))

  return {
    epoch,
    resolve(principal: Principal, name: string): ResolvedHost {
      if (principal.tenantId !== cfg.tenantId) {
        throw new SentinelError('HOST_NOT_FOUND', `호스트를 찾을 수 없다: ${name}`)
      }
      const host = byId.get(name.normalize('NFC'))
      if (host === undefined) {
        throw new SentinelError('HOST_NOT_FOUND', `호스트를 찾을 수 없다: ${name}`)
      }
      return { config: host, tenantId: cfg.tenantId, inventoryEpoch: epoch }
    },
    list(principal: Principal) {
      return principal.tenantId === cfg.tenantId ? cfg.hosts : []
    },
  }
}
```

- [x] **Step 4: 테스트 통과 확인**

```bash
npx vitest run --project unit packages/core/test/inventory.test.ts
npm run typecheck && npm run lint
```
Expected: 9 tests PASS

> **착수 후 보강 — 29 tests.** 계획의 9개는 C1 의 *알려진* 형태(부분 문자열·hostname·
> 대소문자)만 본다. 이 태스크에는 **세 개의 설계 선택이 하중을 받고 있는데** 그중 어느
> 것도 테스트가 고정하지 않았다. 셋 다 mutation 으로 사멸을 확인했다.
>
> **(1) NFC 이지 NFKC 가 아니다** — NFKC 는 호환 분해라 전각·원문자·위첨자를 ASCII 로
> 접는다: `'ｗｅｂ１'.normalize('NFKC') === 'web1'`. 그러면 서로 다른 문자열이 같은
> 호스트로 해석되고 **그것이 정확히 C1 이 만든 결함 클래스**다. NFKC 로 바꾸면 2건 사멸.
> 전제 테스트(전각이 NFKC 로 실제 `web1` 이 되는가)도 함께 뒀다.
>
> **(2) 색인은 Map 이어야 한다** — 평범한 객체면 `obj['__proto__']` 가 `Object.prototype`
> 을 돌려주고 그 값이 `HostConfig` 인 척 파이프라인으로 흘러간다. 객체로 바꾸면 4건 사멸.
>
> **(3) `list()` 는 복사본을 준다** — 내부 배열을 그대로 넘기면 호출자가 인벤토리를 조용히
> 변조한다. `readonly` 는 타입 표시일 뿐 런타임에서 막지 않으므로 테스트가 캐스트로 뚫고
> 실제 변조를 시도한다. `cfg.hosts` 로 되돌리면 1건 사멸.
>
> 그 밖에: 영폭 문자·앞뒤 공백 거부 · 요청 경로가 `SentinelError` 외 예외를 던지지 않음
> (빈 문자열·고립 서로게이트·NUL·초장문·`__proto__`·`constructor`·`toString` 9종) ·
> **테넌트 불일치와 미등록 호스트가 같은 오류 코드**(다르면 다른 테넌트의 호스트 존재
> 여부가 샌다).

- [x] **Step 5: 커밋**

```bash
git add -A
git commit -m "feat(core): HostInventory + resolve — 정확 일치만

부분 문자열/hostname/대소문자 매칭을 구현하지 않는다. 레퍼런스 C1 은
정책용 해석기와 연결용 해석기가 달라 정책이 null 을 받고 허용을
반환하는 동안 연결은 성공한 결함이었다. resolve 는 null 대신 던진다."
```


---

## Task 5: allowlist 매칭 엔진

> **백로그**: [B-6](../../backlog.md) ReDoS — **연기는 2026-08-13 에 철회됐다.** 중첩 수량자 부팅 거부(`nestedQuantifierIssue`)와 완화 2건이 이미 착지했으므로 **이 태스크가 할 일은 없다.** 다만 매칭 코드를 쓸 때 **잔여(교대 중복 `(a|aa)+`, 실측상 지수)** 를 안다는 전제로 쓴다 — 부팅을 통과한 패턴이 안전하다는 뜻이 아니다. · [B-42](../../backlog.md) 역포인터만 있고 본문 배선이 없는 **24건** 중 이 태스크 몫 · [B-43](../../backlog.md) **종결(2026-08-13)** — `compiled` 인자를 지웠다. `schema.ts` 의 부팅 컴파일이 유일한 방어다 · [B-32](../../backlog.md) `argPattern` 계약 — bare 선컴파일 → `^(?:p)$` · [B-34](../../backlog.md) 4096 초과는 거부가 아니라 에스컬레이션

> **착수 체크리스트** (3축 전수 검증 + Grok 라운드15·16에서 확정)
>
> - [x] **`pathUnder` 규칙을 매칭 시점에 정규화하지 않는다** (B-31). 부팅 게이트가
>       정규형을 강제하므로 정규화할 일이 없다. 실물은 `packages/core/src/config/schema.ts`
>       의 `pathUnderIssue` 이며 **계획 문서에는 이 함수를 만드는 단계가 없다** — 그쪽이
>       진실원이다. 게이트를 우회한 규칙이 들어오면 **정규화 대신 `false`** — fail-closed.
> - [x] **`cwd` 값으로 경로 판정을 하지 않는다** (B-26). A단계 계약은 `intent.cwd !==
>       undefined` 로 **존재만** 보고 전량 에스컬레이션이다. 값 판정이 필요해지면
>       `normalizeCwd()` 결과를 쓴다 — 원본 `Intent.cwd` 단독 판정 금지. 실물은
>       `packages/core/src/wire/assemble.ts` 의 export 이며 **계획 문서에는 정의 블록이 없다.**
> - [x] **`argPattern` 은 "bare 선컴파일 → `^(?:p)$` 앵커" 순서로 만든다** (B-32, 스펙 §6-2).
>       두 줄의 역할이 다르고 둘 다 필요하다 — `(?:)` 감싸기만으로는 그룹 탈출을 못 막고,
>       앵커 없이 `exec` 길이로 흉내 내면 `nginx|nginx-full` 규칙이 조용히 죽는다.
>       **판별 케이스 6건(교대 3 + 부팅 거부 3) + `.source` 단언 1건이 아래 Step 1 에
>       `it` 블록 3개로 있다. 지우지 마라 — 그것이 없어서 이 결함이 네 번 발견되고
>       세 번 증발했다.**
> - [x] **4096바이트 초과 인자는 거부가 아니라 에스컬레이션이다** (B-34). 스펙 §8 표가
>       한동안 `assemble` 거부로 적고 있었다. `assemble` 에 길이 검사를 넣지 않는다.
> - [x] **거부 테스트는 코드까지 단언한다.** `toThrow(SentinelError)` 만으로는 거부 사유가
>       뒤바뀌어도 초록이다(3축 검증 M-α).
> - [x] **B-43 종결됨 (2026-08-13)** — `compiled` 3번째 인자를 **지웠다.** 사전 컴파일이
>       아끼는 것은 요청당 0.118 ms(SSH 왕복의 0.1%)이고, bare 가 통과하는데 wrap 이
>       던지는 패턴은 0/10 이었다. **`schema.ts` 의 부팅 컴파일이 유일한 방어다** —
>       중복으로 오해해 지우지 말 것.
>       (B-6 완화 2건도 2026-08-13 에 `schema.ts`·`load.ts` 로 착지했다 — 여기서 할 일 없음)
> - [x] **부팅을 통과한 `argPattern` 이 안전하다고 가정하지 않는다.** 부팅 게이트는
>       중첩 수량자만 거부한다. 교대 중복(`(a|aa)+`)은 통과하며 실측상 지수다
>       (인자 40바이트에서 20초 초과). 매칭 코드에 그 사실을 주석으로 남긴다.

> ⚠⚠ **착지 완료 2026-08-13 — 실물이 진실원이다.**
> `packages/core/src/policy/{rules,allowlist}.ts` 와 `test/allowlist.test.ts` 가 실물이며,
> 아래 스니펫은 **그 이후 반영된 20건을 담고 있지 않다.** 그대로 옮기면 되돌아간다:
>
> - Grok 사전 검증 12건(T5-01~12) — 끝 슬래시 · RISKY 목록 · `Object.hasOwn` ·
>   전역 가드를 `matchArgRule` 안으로 · argv0 가드 · 4096 주석
> - Grok 라운드20 8건(R20-01~08) — **정의역 밖 입력이 크래시했다**(`matchArgRule({}, '/etc/x')`
>   → TypeError) · `{anyOne:false}` 가 와일드카드였다 · 배포본 바이너리 14종이 경고를
>   빠져나갔다 · 죽은 규칙이 부팅을 통과했다
>
> 검증 기록: [reviews/2026-08-13-grok-round20-task5-code.md](../../reviews/2026-08-13-grok-round20-task5-code.md).
> mutation 22종 전부 사멸 확인.

정책 문법이 곧 보안 경계다. Grok 2라운드의 치명 3건이 전부 여기 있었다.

**Files:**
- Create: `packages/core/src/policy/rules.ts`, `packages/core/src/policy/allowlist.ts`
- Test: `packages/core/test/allowlist.test.ts`

**Interfaces:**
- Consumes: `ArgRule`, `AllowRule` (Task 3), `Intent` (Task 2)
- Produces:
  - `const RISKY_ARGV0: readonly string[]`
  - `const MAX_AUTO_ALLOW_ARG_BYTES = 4096`
  - `function hasDotDotSegment(s: string): boolean`
  - `function compilePattern(pattern: string): RegExp` — bare 선컴파일 → `^(?:p)$` (B-32)
  - `function matchArgRule(rule: ArgRule, arg: string): boolean`
    — **2인자다.** B-43 종결: `compiled?: RegExp` 를 지웠다(2026-08-13, 실측 근거는 본문).
  - `function matchAllowRule(rule: AllowRule, argv: readonly string[]): boolean`
  - `function isAutoAllowed(rules: readonly AllowRule[], intent: Intent): boolean`
  - `function riskyArgv0Warnings(rules: readonly AllowRule[]): readonly string[]`

- [x] **Step 1: 실패하는 테스트 작성**

`packages/core/test/allowlist.test.ts`:
```ts
import { describe, expect, it } from 'vitest'
import {
  compilePattern,
  hasDotDotSegment,
  isAutoAllowed,
  matchAllowRule,
  riskyArgv0Warnings,
} from '../src/policy/allowlist.js'
import { parseConfig } from '../src/config/load.js'
import { SentinelError } from '../src/errors.js'
import type { AllowRule } from '../src/config/schema.js'
import type { Intent } from '../src/types.js'

const exec = (argv: string[], extra: Record<string, unknown> = {}): Intent =>
  ({ kind: 'exec', argv, ...extra }) as Intent

describe('인자 개수 정확 소비', () => {
  const rule: AllowRule = { argv0: 'systemctl', args: [{ arg: 'status' }, { anyOne: true }] }

  it('개수가 맞고 값이 맞으면 통과', () => {
    expect(matchAllowRule(rule, ['systemctl', 'status', 'nginx'])).toBe(true)
  })

  it('인자가 부족하면 불통과', () => {
    expect(matchAllowRule(rule, ['systemctl', 'status'])).toBe(false)
  })

  it('인자가 남으면 불통과 — 숨은 인자 금지', () => {
    expect(matchAllowRule(rule, ['systemctl', 'status', 'nginx', ';reboot'])).toBe(false)
  })

  it('argv0 이 다르면 불통과', () => {
    expect(matchAllowRule(rule, ['systemctl2', 'status', 'nginx'])).toBe(false)
  })

  it('argv0 은 경로 없는 정확 일치', () => {
    expect(matchAllowRule(rule, ['/bin/systemctl', 'status', 'nginx'])).toBe(false)
  })

  it('argv0 대소문자를 폴딩하지 않는다', () => {
    expect(matchAllowRule(rule, ['SystemCtl', 'status', 'nginx'])).toBe(false)
  })

  it('인자 0개 규칙은 인자 0개만 받는다', () => {
    const r: AllowRule = { argv0: 'uptime', args: [] }
    expect(matchAllowRule(r, ['uptime'])).toBe(true)
    expect(matchAllowRule(r, ['uptime', '-p'])).toBe(false)
  })

  it('빈 argv 는 어떤 규칙에도 매칭되지 않는다', () => {
    expect(matchAllowRule({ argv0: 'uptime', args: [] }, [])).toBe(false)
  })
})

describe('argPattern — 자동 앵커링', () => {
  const rule: AllowRule = { argv0: 'systemctl', args: [{ arg: 'status' }, { argPattern: '[a-z]+' }] }

  it('전체가 매칭돼야 한다', () => {
    expect(matchAllowRule(rule, ['systemctl', 'status', 'nginx'])).toBe(true)
    expect(matchAllowRule(rule, ['systemctl', 'status', 'nginx; reboot'])).toBe(false)
    expect(matchAllowRule(rule, ['systemctl', 'status', 'NGINX'])).toBe(false)
  })

  it('개행을 넣어 앵커를 우회할 수 없다', () => {
    // JS 는 m 플래그 없으면 $ 가 끝 개행을 허용하지 않는다(실측: /^(?:[a-z]+)$/u.test('nginx\n')
    // === false). 다른 언어와 갈리는 지점이라 계약으로 고정한다.
    expect(matchAllowRule(rule, ['systemctl', 'status', 'nginx\nrm'])).toBe(false)
    expect(matchAllowRule(rule, ['systemctl', 'status', 'nginx\n'])).toBe(false)
  })

  it('설정에 사용자가 앵커를 넣어도 이중 앵커로 깨지지 않는다', () => {
    const r: AllowRule = { argv0: 'x', args: [{ argPattern: '^abc$' }] }
    // ^(?:^abc$)$ 는 abc 에 매칭된다 — 앵커가 중복돼도 동작이 무너지지 않는지 고정한다.
    expect(matchAllowRule(r, ['x', 'abc'])).toBe(true)
  })

  it('교대(|)가 들어가도 전체 일치가 강제된다', () => {
    const r: AllowRule = { argv0: 'x', args: [{ argPattern: 'a|b' }] }
    expect(matchAllowRule(r, ['x', 'a'])).toBe(true)
    expect(matchAllowRule(r, ['x', 'ac'])).toBe(false)
  })

  // ────────────────────────────────────────────────────────────────────────
  // 판별 테스트 (B-32). **지우지 마라.**
  //
  // 이 블록이 없으면 두 구현이 모두 초록이다:
  //   (A) new RegExp(p,'u') + exec 결과의 index===0 && length===arg.length
  //   (C) new RegExp(p,'u') 로 검증 후 new RegExp(`^(?:${p})$`,'u')
  // 위 테스트 전부가 A·C 를 함께 통과시킨다 — 오라클 공모다. 계약은 C 이고,
  // 아래 3건이 A 를 죽이는 유일한 자리다.
  //
  // A 가 틀리는 이유: JS 교대는 좌측 우선이고 외부 길이 조건을 만족시키려고
  // 백트래킹하지 않는다. `/a|ab/u.exec('ab')[0] === 'a'` 이므로 길이 검사가 false 를
  // 낸다 — 운영자가 쓴 규칙이 조용히 영원히 발동하지 않는 규칙이 된다.
  // ────────────────────────────────────────────────────────────────────────
  it('좌측 대안이 우측의 접두여도 전체 일치한다 — 길이 검사 방식은 여기서 죽는다', () => {
    const r = (p: string): AllowRule => ({ argv0: 'x', args: [{ argPattern: p }] })
    expect(matchAllowRule(r('a|ab'), ['x', 'ab'])).toBe(true)
    expect(matchAllowRule(r('nginx|nginx-full'), ['x', 'nginx-full'])).toBe(true)
    expect(matchAllowRule(r('[a-z]|[a-z]+'), ['x', 'ab'])).toBe(true)
  })

  it('그룹 탈출은 부팅에서 죽는다 — 감싸기가 아니라 bare 선컴파일이 막는다', () => {
    // (?:) 로 감싸는 것 자체는 막지 못한다(실측):
    //   new RegExp('^(?:' + 'x)|(.*)|(?:y' + ')$','u')  → 컴파일 성공.
    //   source = ^(?:x)|(.*)|(?:y)$ · .test('rm -rf /') === true
    // compilePattern 이 먼저 new RegExp(p,'u') 를 부르기 때문에 셋 다 여기서 죽는다.
    expect(() => compilePattern('x)|(.*)|(?:y')).toThrow()
    expect(() => compilePattern(')(')).toThrow()        // 감싸면 ^(?:)()$ 로 컴파일된다
    expect(() => compilePattern('a)|(b')).toThrow()     // 감싸면 ^(?:a)|(b)$ 로 컴파일된다
  })

  it('컴파일 결과가 실제로 앵커돼 있다 — 계약을 소스로 못 박는다', () => {
    // 구현이 조용히 A 로 바뀌는 것을 막는 마지막 못. 이 단언이 과하다고 느껴지면
    // 위 세 건이 이미 그 역할을 한다 — 그때는 이 것만 지운다.
    expect(compilePattern('a|ab').source).toBe('^(?:a|ab)$')
  })

  it('부분 일치 패턴은 전체 일치를 요구한다', () => {
    const r: AllowRule = { argv0: 'x', args: [{ argPattern: 'abc' }] }
    expect(matchAllowRule(r, ['x', 'abc'])).toBe(true)
    expect(matchAllowRule(r, ['x', 'xabcx'])).toBe(false)
    expect(matchAllowRule(r, ['x', 'abcd'])).toBe(false)
  })

  it('패턴 안의 ^ $ 는 그대로 동작한다', () => {
    const r: AllowRule = { argv0: 'x', args: [{ argPattern: '^abc$' }] }
    expect(matchAllowRule(r, ['x', 'abc'])).toBe(true)
  })
})

describe('패턴 프리컴파일 (Grok 4라운드 치명 2)', () => {
  it('설정 로드 시점에 컴파일 실패를 잡는다 — 요청 경로에서 터지지 않는다', () => {
    expect(() =>
      parseConfig({
        tenantId: 'local',
        hosts: [{ id: 'h', hostname: 'h', user: 'u', auth: { kind: 'agent' } }],
        policy: { autoAllow: [{ argv0: 'x', args: [{ argPattern: '(unclosed' }] }] },
      }),
    ).toThrow(SentinelError)
  })

  it('u 플래그에서 불법인 이스케이프도 로드 시점에 거부한다', () => {
    expect(() =>
      parseConfig({
        tenantId: 'local',
        hosts: [{ id: 'h', hostname: 'h', user: 'u', auth: { kind: 'agent' } }],
        policy: { autoAllow: [{ argv0: 'x', args: [{ argPattern: '\\p{Nope}' }] }] },
      }),
    ).toThrow(SentinelError)
  })
})

describe('.. 전역 가드 (Grok 2라운드 치명 1)', () => {
  it('세그먼트 .. 를 탐지한다', () => {
    expect(hasDotDotSegment('/var/log/../../etc/passwd')).toBe(true)
    expect(hasDotDotSegment('..')).toBe(true)
    expect(hasDotDotSegment('../x')).toBe(true)
    expect(hasDotDotSegment('x/..')).toBe(true)
  })

  it('세그먼트가 아닌 .. 는 탐지하지 않는다', () => {
    expect(hasDotDotSegment('a..b')).toBe(false)
    expect(hasDotDotSegment('/var/log/foo..bar')).toBe(false)
  })

  it('느슨한 argPattern 이라도 .. 는 auto-allow 되지 않는다', () => {
    // 이 규칙은 스펙 초안에 예시로 실렸다가 Grok 2라운드에서 탈출 가능으로 판정됐다.
    const rule: AllowRule = { argv0: 'cat', args: [{ argPattern: '/var/log/[A-Za-z0-9._/-]+' }] }
    expect(matchAllowRule(rule, ['cat', '/var/log/nginx.log'])).toBe(true)
    expect(matchAllowRule(rule, ['cat', '/var/log/../../etc/passwd'])).toBe(false)
    expect(matchAllowRule(rule, ['cat', '/var/log/./../../home/u/.ssh/id_rsa'])).toBe(false)
  })

  it('anyOne 규칙에도 적용된다', () => {
    expect(matchAllowRule({ argv0: 'cat', args: [{ anyOne: true }] }, ['cat', '../x'])).toBe(false)
  })
})

describe('pathUnder', () => {
  const rule: AllowRule = { argv0: 'tail', args: [{ pathUnder: '/var/log' }] }

  it('접두 아래 경로를 받는다', () => {
    expect(matchAllowRule(rule, ['tail', '/var/log/a/b.log'])).toBe(true)
  })

  it('접두 자체는 받지 않는다 (디렉터리이지 파일이 아니다)', () => {
    expect(matchAllowRule(rule, ['tail', '/var/log'])).toBe(false)
  })

  it('접두 문자열만 같은 형제 디렉터리를 거부한다', () => {
    expect(matchAllowRule(rule, ['tail', '/var/logsecret/x'])).toBe(false)
  })

  it('상대 경로를 거부한다', () => {
    expect(matchAllowRule(rule, ['tail', 'var/log/x'])).toBe(false)
  })

  it('중복 슬래시처럼 정규화가 필요한 형태를 거부한다', () => {
    // 정규화 결과가 원본과 다르면 거부한다 — 정규화 후 통과시키면
    // "설정 작성자가 본 문자열" 과 "검사한 문자열" 이 달라진다.
    expect(matchAllowRule(rule, ['tail', '/var//log/x'])).toBe(false)
    expect(matchAllowRule(rule, ['tail', '/var/log/./x'])).toBe(false)
  })

  it('.. 로 탈출할 수 없다', () => {
    expect(matchAllowRule(rule, ['tail', '/var/log/../../etc/passwd'])).toBe(false)
  })
})

describe('길이 상한 (ReDoS 유계화)', () => {
  const rule: AllowRule = { argv0: 'echo', args: [{ anyOne: true }] }

  it('4096 바이트까지는 통과한다', () => {
    expect(matchAllowRule(rule, ['echo', 'x'.repeat(4096)])).toBe(true)
  })

  it('4096 바이트를 넘으면 auto-allow 되지 않는다', () => {
    expect(matchAllowRule(rule, ['echo', 'x'.repeat(4097)])).toBe(false)
  })

  it('바이트 기준이다 — 멀티바이트 문자로 우회할 수 없다', () => {
    // 'ㄱ' 은 UTF-8 3바이트. 1400자 = 4200바이트 > 4096
    expect(matchAllowRule(rule, ['echo', 'ㄱ'.repeat(1400)])).toBe(false)
  })
})

describe('isAutoAllowed — kind 별 정책', () => {
  const rules: readonly AllowRule[] = [{ argv0: 'df', args: [{ arg: '-h' }] }]

  it('exec 은 매칭되면 통과', () => {
    expect(isAutoAllowed(rules, exec(['df', '-h']))).toBe(true)
  })

  it('cwd 가 있으면 매칭 자체를 건너뛴다', () => {
    expect(isAutoAllowed(rules, exec(['df', '-h'], { cwd: '/tmp' }))).toBe(false)
  })

  it('env 가 있으면 매칭 자체를 건너뛴다', () => {
    expect(isAutoAllowed(rules, exec(['df', '-h'], { env: { A: '1' } }))).toBe(false)
  })

  it('빈 env 객체여도 건너뛴다 — 필드 존재 자체가 신호다', () => {
    expect(isAutoAllowed(rules, exec(['df', '-h'], { env: {} }))).toBe(false)
  })

  it('shell 은 언제나 불통과', () => {
    expect(isAutoAllowed(rules, { kind: 'shell', script: 'df -h' })).toBe(false)
  })

  it('규칙이 하나도 없으면 아무것도 통과하지 않는다', () => {
    expect(isAutoAllowed([], exec(['df', '-h']))).toBe(false)
  })
})

describe('위험 argv0 경고 (Grok 2라운드 치명 3)', () => {
  it('래퍼·인터프리터를 경고한다', () => {
    const w = riskyArgv0Warnings([
      { argv0: 'timeout', args: [{ anyOne: true }] },
      { argv0: 'df', args: [{ arg: '-h' }] },
    ])
    expect(w).toHaveLength(1)
    expect(w[0]).toContain('timeout')
  })

  it('경고이지 차단이 아니다 — 매칭 자체는 정상 동작한다', () => {
    const rule: AllowRule = { argv0: 'timeout', args: [{ arg: '1' }, { arg: 'true' }] }
    expect(matchAllowRule(rule, ['timeout', '1', 'true'])).toBe(true)
  })

  it('위험 목록에 없으면 경고하지 않는다', () => {
    expect(riskyArgv0Warnings([{ argv0: 'uptime', args: [] }])).toHaveLength(0)
  })
})
```

- [x] **Step 2: 테스트가 실패하는지 확인**

Run: `npx vitest run --project unit packages/core/test/allowlist.test.ts`
Expected: FAIL — `Cannot find module '../src/policy/allowlist.js'`

- [x] **Step 3: 구현**

`packages/core/src/policy/rules.ts`:
```ts
/**
 * 다른 프로그램을 실행하는 래퍼·인터프리터. allowlist 에 올리면 argv0 검사의
 * 의미가 사라진다. 차단이 아니라 부팅 경고다 — 이건 denylist 가 아니라
 * 운영자에게 보내는 신호이며, 보안 경계는 여전히 인자 정확 소비 규칙이다.
 */
export const RISKY_ARGV0: readonly string[] = [
  'sh', 'bash', 'dash', 'ash', 'zsh',
  'env', 'xargs', 'timeout', 'nice', 'stdbuf', 'nohup',
  'sudo', 'su', 'busybox', 'find', 'eval',
  'python', 'python3', 'perl', 'ruby', 'node',
  'docker', 'nsenter', 'ssh', 'scp', 'rsync',
]

/** 정규식 매칭 입력을 유계로 만들어 ReDoS 를 구조적으로 제한한다. */
export const MAX_AUTO_ALLOW_ARG_BYTES = 4096
```

`packages/core/src/policy/allowlist.ts`:
```ts
import path from 'node:path'
import type { AllowRule, ArgRule } from '../config/schema.js'
import type { Intent } from '../types.js'
import { MAX_AUTO_ALLOW_ARG_BYTES, RISKY_ARGV0 } from './rules.js'

const DOT_DOT = /(^|\/)\.\.(\/|$)/

export function hasDotDotSegment(s: string): boolean {
  return DOT_DOT.test(s)
}

function withinLengthLimit(s: string): boolean {
  return Buffer.byteLength(s, 'utf8') <= MAX_AUTO_ALLOW_ARG_BYTES
}

/**
 * **검증 먼저, 앵커 나중.** 두 줄의 역할이 다르고 둘 다 필요하다 (스펙 §6-2 · B-32).
 *
 * ① `new RegExp(pattern,'u')` — 정의역 검증. **그룹 탈출을 막는 것은 이 줄이다.**
 *    `(?:…)` 로 감싸는 것 자체는 막지 못한다(실측):
 *      p = "x)|(.*)|(?:y"  →  ^(?:x)|(.*)|(?:y)$  로 정상 컴파일 · 임의 인자에 매칭
 *      p = ")("            →  ^(?:)()$            로 정상 컴파일
 *      p = "a)|(b"         →  ^(?:a)|(b)$         로 정상 컴파일
 *    bare 컴파일은 셋 다 `SyntaxError: Unmatched ')'` 로 죽인다. 부팅에서 죽는다.
 *
 * ② `^(?:pattern)$` — 앵커. 스펙이 약속한 "자동 `^…$`" 를 실제로 준다. 이걸 빼고
 *    `exec` 결과의 index·length 로 전체 일치를 흉내 내면 **틀린 답이 나온다**:
 *      /a|ab/u.exec('ab')[0] === 'a'  →  길이 검사 false
 *    JS 교대는 좌측 우선이고 외부 길이 조건을 만족시키려 백트래킹하지 않기 때문이다.
 *    그러면 운영자가 쓴 `nginx|nginx-full` 이 **조용히 영원히 발동하지 않는 규칙**이
 *    된다 — 같은 형태를 `pathUnder` 에서 이미 부팅 오류로 처리하기로 했다(B-31).
 *    fail-closed 방향이라는 것은 규칙을 죽여도 된다는 근거가 아니다.
 *
 * ①이 막는 것은 비균형 괄호뿐이다. 균형 잡힌 `x|(.*)|y` 는 컴파일되고 임의 인자에
 * 매칭된다 — 그건 탈출이 아니라 운영자가 쓴 광범위 규칙이고 §9-10 의 정직 가정 안이다.
 */
export function compilePattern(pattern: string): RegExp {
  new RegExp(pattern, 'u')                      // ① 던지면 여기서 부팅이 죽는다
  return new RegExp(`^(?:${pattern})$`, 'u')    // ② 앵커된 매칭용
}

export function matchArgRule(rule: ArgRule, arg: string): boolean {
  if ('arg' in rule) return rule.arg === arg
  if ('anyOne' in rule) return true
  if ('argPattern' in rule) {
    /**
     * **B-43 종결 (2026-08-13). 3번째 `compiled?: RegExp` 인자를 지웠다.**
     *
     * 그 인자는 "부팅 시 미리 컴파일된 것을 넘긴다" 고 설명돼 있었는데 **넘기는 호출부가
     * 하나도 없었다.** 존재하지 않는 두 번째 방어를 암시하는 주석이었고, 그 서술 때문에
     * `schema.ts` 의 부팅 컴파일이 "중복" 으로 오해받아 지워질 위험이 있었다.
     *
     * 배선하지 않고 지운 근거는 둘 다 실측이다 (node v24.14.1):
     *
     * 1. **아끼는 것이 없다.** 매칭 시점 컴파일 0.50 µs vs 사전 컴파일 0.03 µs.
     *    현실적 최악(규칙 50개 × 인자 5개 = 250 매칭)에도 요청당 **0.118 ms** 차이다.
     *    SSH 왕복 한 번이 10~100 ms 다 — 0.1% 를 위해 세 함수에 인자를 꿰지 않는다.
     * 2. **요청 경로에서 던질 수 없다.** 부팅 게이트가 bare 컴파일에 실패하는 설정을
     *    이미 거부한다. bare 가 통과하는데 wrap(`^(?:p)$`)이 던지는 패턴을 10종 시도해
     *    0건이었다(`(a)\1` · `(?<n>a)` · `a$` · `^a` · `\p{L}` · `(?=a)` · `a*?` 포함).
     *
     * **유일한 방어는 `config/schema.ts` 의 부팅 컴파일이다.** 그것을 지우면 잘못된 패턴이
     * 요청 경로에서 SyntaxError 를 던져 툴이 감사도 없이 터진다 — 중복이 아니라 단일 방어다.
     */
    return compilePattern(rule.argPattern).test(arg)
  }
  // pathUnder — 정규화 결과가 원본과 다르면 거부한다.
  // 정규화 후 통과시키면 "설정 작성자가 본 문자열"과 "검사한 문자열"이 달라진다.
  if (!arg.startsWith('/')) return false
  if (path.posix.normalize(arg) !== arg) return false
  // **규칙을 정규화하지 않는다.** 초안은 여기서 `path.posix.normalize(rule.pathUnder)` 를
  // 불렀는데, 그러면 위 두 줄이 인자에 적용하는 계약을 규칙에는 적용하지 않는 비대칭이
  // 생긴다 — 규칙 `"/srv/app/../.."` 가 조용히 `/` 가 되어 **모든 절대 경로**를 연다
  // (3축 전수 검증 ACC-1, 실측). 정규형 요구는 Task 3 의 `pathUnderIssue` 가 부팅에서
  // 강제하므로 여기서는 정규화할 일이 없다.
  //
  // 부팅 게이트를 우회한 규칙(테스트가 직접 호출 · B단계의 동적 정책)이 들어오면
  // **정규화해서 통과시키지 않고 false 를 반환한다** — fail-closed (Grok 라운드15).
  if (path.posix.normalize(rule.pathUnder) !== rule.pathUnder) return false
  if (rule.pathUnder === '/' || rule.pathUnder.endsWith('/')) return false
  return arg.startsWith(`${rule.pathUnder}/`)
}

/**
 * 위치 기반 · 정확 소비. anyRest(나머지 전부 삼키기)는 존재하지 않는다 —
 * 그것 하나가 래퍼 argv0(timeout/env/xargs)을 무승인 임의 실행으로 바꾸는 단일 지점이다.
 */
export function matchAllowRule(rule: AllowRule, argv: readonly string[]): boolean {
  if (argv.length === 0) return false
  const [head, ...rest] = argv
  if (head !== rule.argv0) return false
  if (rest.length !== rule.args.length) return false

  for (let i = 0; i < rule.args.length; i += 1) {
    const arg = rest[i] as string
    // 전역 가드: 규칙 종류와 무관하게 먼저 적용된다.
    if (hasDotDotSegment(arg)) return false
    if (!withinLengthLimit(arg)) return false
    if (!matchArgRule(rule.args[i] as ArgRule, arg)) return false
  }
  return true
}

export function isAutoAllowed(rules: readonly AllowRule[], intent: Intent): boolean {
  if (intent.kind !== 'exec') return false
  // cwd/env 를 정책 문법으로 표현할 방법이 없으므로, 표현 못 하는 것을 통과시키지 않는다.
  if (intent.cwd !== undefined || intent.env !== undefined) return false
  return rules.some((r) => matchAllowRule(r, intent.argv))
}

export function riskyArgv0Warnings(rules: readonly AllowRule[]): readonly string[] {
  return rules
    .filter((r) => RISKY_ARGV0.includes(r.argv0))
    .map(
      (r) =>
        `autoAllow 에 위험한 argv0 이 있다: ${r.argv0} — 다른 프로그램을 실행하는 래퍼/인터프리터이므로 allowlist 의 의미가 약해진다`,
    )
}
```

- [x] **Step 4: 테스트 통과 확인**

Run: `npx vitest run --project unit packages/core/test/allowlist.test.ts && npm run typecheck && npm run lint`
Expected: 31 tests PASS, typecheck/lint 0 에러

- [x] **Step 5: 커밋**

```bash
git add -A
git commit -m "feat(core): allowlist 매칭 엔진 — 위치 기반 정확 소비

Grok 2라운드 치명 3건 대응:
- argPattern 이 .. 를 허용해 /var/log/../../etc/passwd 가 통과하던 문제
  → 규칙 종류와 무관한 .. 세그먼트 전역 가드
- any 의 인자 개수 의미가 미정의라 구현마다 허용 집합이 달라지던 문제
  → 인자 개수 정확 일치 요구
- 래퍼 argv0 + 나머지 삼키기가 allowlist 를 무력화하던 문제
  → anyRest 부재 + 위험 argv0 부팅 경고"
```

---

## Task 6: 정책 엔진 + `Vetted` 이중 경계

> **백로그**: [B-5](../../backlog.md) **DONE(2026-08-13)** — 테넌트 가드가 engine.ts:41 에 착지, 테스트 2건. · [B-39](../../backlog.md) 승인 화면 위생 — **소유가 Task 11 로 옮겨졌다.** Task 6 에는 승인 화면을 그리는 코드가 없다 · [B-33](../../backlog.md) 승인 화면이 비밀을 보여준다 — **Task 11 에서 B-39 와 함께.** 같은 자리다 · [B-42](../../backlog.md) **DONE** — 열거된 미배선 인스턴스는 전부 닫혔다

> ⚠⚠ **착지 완료 2026-08-13 — 실물이 진실원이다.**
> `packages/core/src/policy/{vet,engine}.ts` 와 `test/vet.test.ts` 가 실물이며,
> 아래 스니펫은 **그 이후 반영된 12건을 담고 있지 않다.** 특히 **API 가 바뀌었다**:
>
> ```ts
> vet(op, host: ResolvedHost, input: VetInput)   // 이전: vet(op, rec)
> vetRecordOf(op, host: ResolvedHost)            // 이전: vetRecordOf(op) — 1인자 없음
> ```
>
> Grok 이 **착수 전과 구현 후 두 번 다 "이중 경계는 거짓(NO)"** 을 냈다. 무너진 이유:
> `Operation` 미동결(T6-02) → 고친 뒤에도 `Object.isFrozen` 이 **getter 로 우회**(R21-01) ·
> 결합 검사가 이름만 봐서 **위조 봉투 통과**(R21-03, 기록상 web1 / 실제 evil.example root:2222).
>
> 검증 기록: [reviews/2026-08-13-grok-round21-task6-vetted.md](../../reviews/2026-08-13-grok-round21-task6-vetted.md).
> 수정 후 6개 공격 전부 차단 · mutation 12/13 사멸.

브랜디드 타입만으로는 `as` 캐스트로 위조된다(Grok 1라운드 F2). 타입 브랜드 + WeakMap 런타임 토큰의 이중 경계로 만든다.

**Files:**
- Create: `packages/core/src/policy/vet.ts`, `packages/core/src/policy/engine.ts`
- Test: `packages/core/test/vet.test.ts`

**Interfaces:**
- Consumes: `Operation` (Task 2), `Principal` (Task 4), `ResolvedHost` (Task 4), `isAutoAllowed` (Task 5), `SentinelConfig`/`epochOf` (Task 3)
- Produces:
  - `type Decision = { kind: 'allow' } | { kind: 'needs-approval'; reason: string } | { kind: 'denied'; reason: string }`
  - `type VetRecord = { principal: Principal; hostId: string; tenantId: string; decision: 'allow' | 'approved'; policyEpoch: string; inventoryEpoch: string }`
  - `type Vetted` — `Operation`에 브랜드가 붙은 타입. **생성자는 export되지 않는다**
  - `function vet(op: Operation, rec: VetRecord): Vetted`
  - `function vetRecordOf(op: Operation): VetRecord` — 미검증이면 `SentinelError('NOT_VETTED')`
  - `interface PolicyEngine { readonly epoch: string; evaluate(principal, host, intent): Decision }`
  - `function createPolicyEngine(cfg: SentinelConfig): PolicyEngine`

- [x] **Step 1: 실패하는 테스트 작성**

`packages/core/test/vet.test.ts`:
```ts
import { describe, expect, it } from 'vitest'
import { vet, vetRecordOf } from '../src/policy/vet.js'
import { createPolicyEngine } from '../src/policy/engine.js'
import { assemble } from '../src/wire/assemble.js'
import { parseConfig } from '../src/config/load.js'
import { createFileInventory } from '../src/inventory/file-inventory.js'
import { localPrincipal } from '../src/principal.js'
import { SentinelError } from '../src/errors.js'
import type { VetRecord } from '../src/policy/vet.js'

const cfg = parseConfig({
  tenantId: 'local',
  hosts: [{ id: 'web1', hostname: 'h', user: 'u', auth: { kind: 'agent' } }],
  policy: { autoAllow: [{ argv0: 'df', args: [{ arg: '-h' }] }] },
})
const inv = createFileInventory(cfg)
const engine = createPolicyEngine(cfg)
const p = localPrincipal('local')
const host = inv.resolve(p, 'web1')

const record = (): VetRecord => ({
  principal: p,
  hostId: host.config.id,
  tenantId: host.tenantId,
  decision: 'allow',
  policyEpoch: engine.epoch,
  inventoryEpoch: inv.epoch,
})

describe('PolicyEngine.evaluate', () => {
  it('allowlist 매칭은 allow', () => {
    expect(engine.evaluate(p, host, { kind: 'exec', argv: ['df', '-h'] })).toEqual({ kind: 'allow' })
  })

  it('매칭 실패는 거부가 아니라 에스컬레이션이다', () => {
    const d = engine.evaluate(p, host, { kind: 'exec', argv: ['rm', '-rf', '/tmp/x'] })
    expect(d.kind).toBe('needs-approval')
  })

  it('shell 은 언제나 에스컬레이션이다 — 거부가 아니다', () => {
    const d = engine.evaluate(p, host, { kind: 'shell', script: 'df -h' })
    expect(d.kind).toBe('needs-approval')
  })

  it('cwd 가 있으면 에스컬레이션', () => {
    const d = engine.evaluate(p, host, { kind: 'exec', argv: ['df', '-h'], cwd: '/tmp' })
    expect(d.kind).toBe('needs-approval')
  })

  it('epoch 은 정책 내용의 해시다', () => {
    const other = createPolicyEngine(
      parseConfig({ ...JSON.parse(JSON.stringify(cfg)), policy: { autoAllow: [] } }),
    )
    expect(other.epoch).not.toBe(engine.epoch)
  })

  /**
   * B-5 — **다른 테넌트의 principal 은 auto-allow 규칙과 무관하게 거부된다.**
   *
   * A단계에서는 도달 불가능한 분기다(principal 은 언제나 `localPrincipal(cfg.tenantId)`).
   * 그래도 테스트를 두는 이유: 이 단언이 없으면 `evaluate` 가 `principal` 을 다시 버려도
   * 나머지 5건이 전부 초록이다. **인자를 받고 버리는 회귀는 조용하다.**
   *
   * `argv` 를 일부러 auto-allow 되는 `['df','-h']` 로 둔다. 그래야 "테넌트 검사가
   * allowlist 보다 먼저" 를 증명한다 — 순서가 뒤집히면 allow 가 나온다.
   */
  it('다른 테넌트의 principal 은 auto-allow 되는 명령이어도 거부한다', () => {
    const intruder = localPrincipal('other-tenant')
    const d = engine.evaluate(intruder, host, { kind: 'exec', argv: ['df', '-h'] })
    expect(d.kind).toBe('denied')
    // 사유까지 단언한다 — needs-approval 로 바뀌어도 kind 만 보면 잡히지 않는다.
    if (d.kind !== 'denied') throw new Error('unreachable')
    expect(d.reason).toMatch(/테넌트/)
  })
})

describe('Vetted — 이중 경계', () => {
  const op = assemble({ kind: 'exec', argv: ['df', '-h'] }, 'posix-sh')

  it('vet 을 거친 Operation 은 기록을 되돌려준다', () => {
    const v = vet(op, record())
    expect(vetRecordOf(v).decision).toBe('allow')
    expect(vetRecordOf(v).hostId).toBe('web1')
  })

  it('vet 을 거치지 않은 Operation 은 NOT_VETTED', () => {
    const raw = assemble({ kind: 'exec', argv: ['uptime'] }, 'posix-sh')
    expect(() => vetRecordOf(raw)).toThrow(SentinelError)
    try {
      vetRecordOf(raw)
    } catch (e) {
      expect((e as SentinelError).code).toBe('NOT_VETTED')
    }
  })

  it('as 캐스트로 위조할 수 없다 — WeakMap 멤버십은 타입이 아니다', () => {
    const forged = assemble({ kind: 'exec', argv: ['rm', '-rf', '/'] }, 'posix-sh')
    // 타입 시스템은 이 캐스트를 막지 못한다. 런타임 토큰이 막는다.
    const asVetted = forged as unknown as ReturnType<typeof vet>
    expect(() => vetRecordOf(asVetted)).toThrow(SentinelError)
  })

  it('JSON 왕복은 검증을 잃는다 — 의도된 동작이다', () => {
    const v = vet(op, record())
    const round = JSON.parse(JSON.stringify(v)) as typeof op
    expect(() => vetRecordOf(round)).toThrow(SentinelError)
  })

  it('vet 은 원본 객체 동일성을 보존한다', () => {
    const v = vet(op, record())
    expect(v).toBe(op)
  })

  it('서로 다른 Operation 의 기록이 섞이지 않는다', () => {
    const a = assemble({ kind: 'exec', argv: ['a'] }, 'posix-sh')
    const b = assemble({ kind: 'exec', argv: ['b'] }, 'posix-sh')
    vet(a, { ...record(), hostId: 'A' })
    vet(b, { ...record(), hostId: 'B' })
    expect(vetRecordOf(a).hostId).toBe('A')
    expect(vetRecordOf(b).hostId).toBe('B')
  })
})
```

- [x] **Step 2: 테스트가 실패하는지 확인**

Run: `npx vitest run --project unit packages/core/test/vet.test.ts`
Expected: FAIL — 모듈 없음

- [x] **Step 3: 구현**

`packages/core/src/policy/vet.ts`:
```ts
import { SentinelError } from '../errors.js'
import type { Principal } from '../principal.js'
import type { Operation } from '../types.js'

export type VetRecord = {
  readonly principal: Principal
  readonly hostId: string
  readonly tenantId: string
  readonly decision: 'allow' | 'approved'
  readonly policyEpoch: string
  readonly inventoryEpoch: string
}

declare const VettedBrand: unique symbol
export type Vetted = Operation & { readonly [VettedBrand]: true }

/**
 * 모듈 private. 이 파일 밖에서는 접근할 수 없으므로 `as Vetted` 캐스트로
 * 멤버십을 위조할 수 없다. 타입 브랜드는 마찰이고, 이 맵이 경계다.
 */
const vetted = new WeakMap<Operation, VetRecord>()

/** Vetted 를 만드는 유일한 함수. 다른 생성 경로를 추가하지 말 것. */
export function vet(op: Operation, rec: VetRecord): Vetted {
  vetted.set(op, rec)
  return op as Vetted
}

export function vetRecordOf(op: Operation): VetRecord {
  const rec = vetted.get(op)
  if (rec === undefined) {
    throw new SentinelError('NOT_VETTED', '검증되지 않은 Operation 을 실행하려 했다')
  }
  return rec
}
```

`packages/core/src/policy/engine.ts`:
```ts
import { epochOf } from '../config/load.js'
import type { SentinelConfig } from '../config/schema.js'
import type { ResolvedHost } from '../inventory/types.js'
import type { Principal } from '../principal.js'
import type { Intent } from '../types.js'
import { isAutoAllowed } from './allowlist.js'

export type Decision =
  | { readonly kind: 'allow' }
  | { readonly kind: 'needs-approval'; readonly reason: string }
  | { readonly kind: 'denied'; readonly reason: string }

export interface PolicyEngine {
  readonly epoch: string
  evaluate(principal: Principal, host: ResolvedHost, intent: Intent): Decision
}

export function createPolicyEngine(cfg: SentinelConfig): PolicyEngine {
  const epoch = epochOf(cfg.policy)
  return {
    epoch,
    evaluate(principal, _host, intent): Decision {
      // B-5. 이 분기는 A단계에서 **절대 발생하지 않는다** — principal 은 항상
      // localPrincipal(cfg.tenantId) 이다. 그래도 두는 이유는, 인자를 받고 버리는 것과
      // "발생하면 거부한다는 사실이 코드에 있는 것" 이 다르기 때문이다. 멀티테넌트가
      // 오는 날 "타입은 맞는데 격리는 없는" 코드가 조용히 통과하는 것을 막는다.
      //
      // 도달 불가능한 분기를 테스트하는 법: PolicyEngine 은 cfg 만 받으므로 다른
      // tenantId 를 가진 principal 을 직접 만들어 넣으면 된다(Step 1 참조).
      if (principal.tenantId !== cfg.tenantId) {
        return { kind: 'denied', reason: '테넌트가 일치하지 않는다' }
      }
      // `host` 인자는 B/C 단계 예고다 — 호스트별 정책이 생기면 여기서 쓴다.
      // 지금 쓰지 않는 것을 `_host` 로 명시해 "받고 버린다" 와 구별한다.
      if (isAutoAllowed(cfg.policy.autoAllow, intent)) return { kind: 'allow' }
      // 매칭 실패는 거부가 아니라 에스컬레이션이다. A단계에는 Approver 가 없어
      // 파이프라인이 이것을 DENY 로 귀결시키지만, 그 판단은 정책 엔진이 하지 않는다.
      return {
        kind: 'needs-approval',
        reason:
          intent.kind === 'shell'
            ? '원시 셸 스크립트는 항상 승인 대상이다'
            : 'allowlist 에 매칭되는 규칙이 없다',
      }
    },
  }
}
```

- [x] **Step 4: 테스트 통과 확인**

Run: `npx vitest run --project unit packages/core/test/vet.test.ts && npm run typecheck && npm run lint`
Expected: 12 tests PASS

- [x] **Step 5: 커밋**

```bash
git add -A
git commit -m "feat(core): 정책 엔진 + Vetted 이중 경계

Grok 1라운드 F2 대응: 타입 브랜드만으로는 as 캐스트로 위조된다.
vet() 만이 모듈 private WeakMap 에 등록하고, 실행 경로는 멤버십을
런타임 확인한다. JSON 왕복이 검증을 잃는 것은 의도된 동작이다.

정책 엔진은 매칭 실패를 needs-approval 로 반환한다. A단계에서 이것이
DENY 로 귀결되는 것은 파이프라인의 일이며, 정책 코드는 B단계에서
Approver 를 주입해도 바뀌지 않는다."
```

---

