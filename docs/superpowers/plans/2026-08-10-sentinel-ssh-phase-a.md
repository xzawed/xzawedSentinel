# sentinel-ssh 슬라이스 1 — A단계 구현 계획 (뼈대 + 무승인 경로)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** allowlist에 등재된 명령만 무승인 실행하고, 그 외는 거부하며, 호스트키를 실제로 검증하고 모든 실행을 해시 체인 감사에 남기는 동작하는 MCP 서버를 만든다.

**Architecture:** `packages/core`(MCP를 모르는 순수 도메인) + `packages/mcp-server`(배선만). 모든 원격 작업은 `runPipeline` 단일 진입점을 통과한다: resolve → assemble → vet → audit.begin → execute → truncate → taint → audit.end. 실행 어댑터는 `Vetted` 브랜디드 타입(+WeakMap 런타임 토큰)만 받는다.

**Tech Stack:** TypeScript 5.x strict / ESM / Node ≥20 · npm workspaces · zod 4 · ssh2 1.17 · `@modelcontextprotocol/server` 2.0.0 · vitest · eslint 9 flat config · dependency-cruiser · Docker(통합 테스트)

**스펙:** [docs/superpowers/specs/2026-08-10-sentinel-ssh-slice1-design.md](../specs/2026-08-10-sentinel-ssh-slice1-design.md)

## ⚠ A단계의 명시적 정책 절단 — 조용한 범위 축소가 아니다

A단계에는 **`Approver`가 없다.** 따라서 스펙 §6-2의 "allowlist 매칭 실패 = 승인 에스컬레이션"이
A단계에서는 **`NeedsApproval` ≡ `DENY`**로 동작한다. 승인이 붙는 것은 B단계다.

이것은 스펙 §9-13("Approver 부재 = 전면 DENY")과 **모순되지 않는다** — 같은 fail-closed 규칙의
극단적 형태다. 다만 A단계만 놓고 보면 제품이 "allowlist 전용 도구"이므로, 이 절단을 계획 맨 위에
적어 둔다. 나중에 "왜 승인이 안 뜨지"가 버그로 보고되는 것을 막고, 무엇보다 **범위 축소를
문서 없이 진행하지 않기 위해서**다.

파이프라인은 A단계에서도 `Decision.NeedsApproval`을 **생성**한다. `Approver`가 주입되지 않았을 때
`DENY`로 귀결시키는 것은 파이프라인이지 정책 엔진이 아니다 — B단계에서 `Approver`를 주입하면
정책 코드를 고치지 않고 승인이 켜진다.

---

## Global Constraints

- 패키지명: `@sentinel-ssh/core`, `@sentinel-ssh/mcp-server`. 저장소 루트는 npm workspaces.
- **`packages/core`는 `@modelcontextprotocol/*`를 절대 import하지 않는다.** (C단계 T4 메타테스트로 강제)
- **stdout 오염 금지.** 모든 로깅은 `console.error`. `console.log` / `process.stdout.write` 사용 금지.
- `tsconfig`: `strict: true`, `noUncheckedIndexedAccess: true`, `module: "NodeNext"`, `target: "ES2023"`, `"type": "module"`.
- 경고는 에러다: `tsc --noEmit`와 `eslint`가 모두 0이어야 커밋한다.
- ssh2는 `^1.17.0` 고정 (Terrapin/CVE-2023-48795 대응 최소 `>=1.15.0`).
- **`hostVerifier`를 반드시 지정한다.** 미지정 시 ssh2는 모든 호스트 키를 무조건 수락한다.
- **`hostHash`는 설정하지 않는다.** 그래야 verifier가 원본 키 blob Buffer를 받는다.
- 설정 소스는 **단 하나**: `SENTINEL_SSH_CONFIG` 환경변수 → 없으면 `~/.sentinel-ssh/config.json`. 폴백 체인 금지.
- 설정 검증 실패 = **프로세스 종료**(exit code 1). 부분 로드·기본값 강등 금지.
- 상수 (스펙 §6-5): `maxOutputBytes` 102400 · `defaultTimeoutMs` 120000 · 풀 idle TTL 60000 · argv 인자 auto-allow 상한 4096바이트 · 봉투 nonce 48비트 hex(충돌 시 최대 8회 재생성).
- 커밋 메시지는 한국어 본문 + conventional prefix (`feat:`, `test:`, `chore:`).

---

## File Structure

```
package.json                       루트. workspaces: ["packages/*"]
tsconfig.base.json                 공통 컴파일러 옵션
eslint.config.js                   flat config
vitest.config.ts                   루트. unit/integration 프로젝트 분리
.gitignore
.dockerignore

packages/core/
  package.json
  tsconfig.json
  src/
    errors.ts                      SentinelError + 코드 유니온
    principal.ts                   Principal, localPrincipal()
    types.ts                       Intent · WireCommand · SftpOperation · Operation
    config/
      schema.ts                    zod 스키마 (SentinelConfig)
      load.ts                      단일 소스 로더 + canonicalJson + epochOf
    inventory/
      types.ts                     HostConfig · ResolvedHost · HostInventory
      file-inventory.ts            설정 기반 구현 (NFC 정규화, 정확 일치)
    wire/
      quote.ts                     posixQuote — 보안 경계
      assemble.ts                  Intent → Operation (cwd/env 인코딩)
    policy/
      rules.ts                     ArgRule · AllowRule · RISKY_ARGV0
      allowlist.ts                 matchAllowRule · isAutoAllowed (.. 가드, 4096 가드)
      vet.ts                       Vetted 브랜드 + WeakMap 토큰
    ssh/
      key-blob.ts                  parseKeyType · sha256Fingerprint
      trust-store.ts               HostKeyStore 이음매 + 파일 구현
      host-verifier.ts             makeHostVerifier
      exec.ts                      SshAdapter (ssh2 exec, exit/signal, timeout, abort)
    audit/
      redact.ts                    Secret 마스킹
      chain.ts                     AuditSink 이음매 + 해시 체인 파일 구현
    output/
      truncate.ts                  바이트 상한
      envelope.ts                  provenance 봉투 + nonce
    pipeline.ts                    runPipeline (단일 진입점, resolve 유일 호출 사이트)
  test/                            *.test.ts (unit)

packages/mcp-server/
  package.json
  tsconfig.json
  src/
    register.ts                    registerPipelineTool / registerLocalTool
    tools/
      exec.ts                      ssh_exec
      list-hosts.ts                ssh_list_hosts
      approve-host-key.ts          ssh_approve_host_key
    server.ts                      부팅 + serveStdio
test/
  docker/
    Dockerfile.sshd                dash/bash/ash 매트릭스용 sshd 이미지
    harness.ts                     컨테이너 기동/키 주입/포트 할당
  integration/
    quote-roundtrip.test.ts        T1 · T1b
    wire-snapshot.test.ts          T2
    host-key.test.ts               T5
```

각 파일은 하나의 책임만 진다. `pipeline.ts`만이 `inventory.resolve()`를 호출한다 — 이것이 C1(해석 불일치) 재발 방지의 구조적 지점이다.

---

## Task 1: 저장소 부트스트랩 + POSIX 인용기

인용기가 이 설계의 보안 경계다(스펙 §4-1). 첫 테스트 사이클이 돌아가는 데 필요한 워크스페이스 설정을 이 태스크에 접는다.

**Files:**
- Create: `package.json`, `tsconfig.base.json`, `eslint.config.js`, `vitest.config.ts`, `.gitignore`
- Create: `packages/core/package.json`, `packages/core/tsconfig.json`
- Create: `packages/core/src/errors.ts`, `packages/core/src/wire/quote.ts`
- Test: `packages/core/test/quote.test.ts`

**Interfaces:**
- Produces:
  - `class SentinelError extends Error { readonly code: SentinelErrorCode; readonly detail?: Record<string, unknown> }`
  - `type SentinelErrorCode` — 유니온 (아래 Step 3 전체 목록)
  - `function posixQuote(s: string): string` — NUL 포함 시 `SentinelError('UNQUOTABLE_ARG')`
  - `function quoteArgv(argv: readonly string[]): string`

- [ ] **Step 1: 워크스페이스 뼈대 생성**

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
    "vitest": "^2.1.0",
    "eslint": "^9.17.0",
    "typescript-eslint": "^8.19.0"
  }
}
```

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

- [ ] **Step 2: 실패하는 테스트 작성**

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

- [ ] **Step 3: 테스트가 실패하는지 확인**

```bash
npm install
npx vitest run --project unit packages/core/test/quote.test.ts
```
Expected: FAIL — `Cannot find module '../src/wire/quote.js'`

- [ ] **Step 4: 최소 구현**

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
export function posixQuote(s: string): string {
  if (s.includes('\0')) {
    throw new SentinelError('UNQUOTABLE_ARG', 'NUL 바이트를 포함한 인자는 셸로 전달할 수 없다')
  }
  return `'${s.replaceAll("'", "'\\''")}'`
}

export function quoteArgv(argv: readonly string[]): string {
  return argv.map(posixQuote).join(' ')
}
```

- [ ] **Step 5: 테스트 통과 확인**

```bash
npx vitest run --project unit packages/core/test/quote.test.ts
npm run typecheck && npm run lint
```
Expected: 13 tests PASS, typecheck/lint 0 에러

- [ ] **Step 6: 커밋**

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
- Test: `packages/core/test/assemble.test.ts`

**Interfaces:**
- Consumes: `posixQuote`, `quoteArgv`, `SentinelError` (Task 1)
- Produces:
  - `type ShellFamily = 'posix-sh'`
  - `type Intent` — **2-변형 유니온** (`exec` | `shell`). `upload`/`download`는 C단계 전송 태스크에서 추가한다
  - `type WireCommand = { readonly text: string; readonly argvCanonical: readonly string[]; readonly quoteStyle: ShellFamily }`
  - `type Operation = { readonly kind: 'exec'; readonly wire: WireCommand; readonly hash: string }`
  - `function assemble(intent: Intent, shellFamily: ShellFamily): Operation` — `hash`는 `sha256(wire.text)`

- [ ] **Step 1: 실패하는 테스트 작성**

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
    expect(op.wire.text).toBe("cd -- '/var/www' && 'ls'")
  })

  it('- 로 시작하는 cwd 도 안전하다', () => {
    const op = exec(['ls'], { cwd: '-rf' })
    if (op.kind !== 'exec') throw new Error('unreachable')
    expect(op.wire.text).toBe("cd -- '-rf' && 'ls'")
  })

  it('env 는 대입 접두로 인코딩한다', () => {
    const op = exec(['printenv', 'FOO'], { env: { FOO: 'b ar' } })
    if (op.kind !== 'exec') throw new Error('unreachable')
    expect(op.wire.text).toBe("FOO='b ar' 'printenv' 'FOO'")
  })

  it('cwd 와 env 가 함께면 cd 가 먼저다', () => {
    const op = exec(['x'], { cwd: '/tmp', env: { A: '1' } })
    if (op.kind !== 'exec') throw new Error('unreachable')
    expect(op.wire.text).toBe("cd -- '/tmp' && A='1' 'x'")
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
    expect(prefix).toBe("cd -- '/tmp' && A='1' ")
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
    expect(op.wire.text).toBe("cd -- '/tmp/a b\nc' && 'x'")
  })

  it('timeoutMs 는 wire 와 hash 에 영향을 주지 않는다', () => {
    const a = exec(['df', '-h'], { timeoutMs: 1000 })
    const b = exec(['df', '-h'], { timeoutMs: 9999 })
    if (a.kind !== 'exec' || b.kind !== 'exec') throw new Error('unreachable')
    expect(a.wire.text).toBe(b.wire.text)
    expect(a.hash).toBe(b.hash)
  })

  it('hash 는 wire.text 만의 sha256 이다', () => {
    const op = exec(['df', '-h'])
    if (op.kind !== 'exec') throw new Error('unreachable')
    const expected = createHash('sha256').update(op.wire.text, 'utf8').digest('hex')
    expect(op.hash).toBe(`sha256:${expected}`)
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
    expect(op.wire.text).toBe("cd -- '/tmp' && ls")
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

- [ ] **Step 2: 테스트가 실패하는지 확인**

```bash
npx vitest run --project unit packages/core/test/assemble.test.ts
```
Expected: FAIL — `Cannot find module '../src/wire/assemble.js'`

- [ ] **Step 3: 타입 정의**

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
export type Operation = { readonly kind: 'exec'; readonly wire: WireCommand; readonly hash: string }
```

- [ ] **Step 4: assemble 구현**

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

function cdPrefix(cwd: string | undefined): string {
  return cwd === undefined ? '' : `cd -- ${posixQuote(cwd)} && `
}

function envPrefix(env: Readonly<Record<string, string>> | undefined): string {
  if (env === undefined) return ''
  const keys = Object.keys(env).sort()
  for (const k of keys) {
    if (!ENV_KEY.test(k)) {
      throw new SentinelError('INVALID_ENV_KEY', `환경변수 키가 규칙에 맞지 않는다: ${JSON.stringify(k)}`)
    }
  }
  if (keys.length === 0) return ''
  return `${keys.map((k) => `${k}=${posixQuote(env[k] as string)}`).join(' ')} `
}

function wire(text: string, argvCanonical: readonly string[]): Operation {
  const w: WireCommand = { text, argvCanonical, quoteStyle: 'posix-sh' }
  return { kind: 'exec', wire: w, hash: sha256(text) }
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
      const text = `${cdPrefix(intent.cwd)}${envPrefix(intent.env)}${quoteArgv(intent.argv)}`
      return wire(text, [...intent.argv])
    }
    case 'shell': {
      if (intent.script.includes('\0')) {
        throw new SentinelError('UNQUOTABLE_ARG', 'NUL 바이트를 포함한 스크립트는 전달할 수 없다')
      }
      return wire(`${cdPrefix(intent.cwd)}${intent.script}`, [])
    }
  }
}
```

- [ ] **Step 5: 테스트 통과 확인**

```bash
npx vitest run --project unit packages/core/test/assemble.test.ts
npm run typecheck && npm run lint
```
Expected: 17 tests PASS

- [ ] **Step 6: 커밋**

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

**Files:**
- Create: `packages/core/src/config/schema.ts`, `packages/core/src/config/load.ts`
- Test: `packages/core/test/config.test.ts`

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

- [ ] **Step 1: 실패하는 테스트 작성**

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

- [ ] **Step 2: 테스트가 실패하는지 확인**

```bash
npx vitest run --project unit packages/core/test/config.test.ts
```
Expected: FAIL — 모듈 없음

- [ ] **Step 3: zod 의존성 추가**

```bash
npm install -w @sentinel-ssh/core zod@^4.2.0
```

- [ ] **Step 4: 스키마 구현**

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
    defaultTimeoutMs: z.number().int().min(1_000).max(1_800_000).default(120_000),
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
    tenantId: z.string().min(1).default('local'),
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

- [ ] **Step 5: 테스트 통과 확인**

```bash
npx vitest run --project unit packages/core/test/config.test.ts
npm run typecheck && npm run lint
```
Expected: 13 tests PASS

- [ ] **Step 6: 커밋**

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

- [ ] **Step 1: 실패하는 테스트 작성**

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

- [ ] **Step 2: 테스트가 실패하는지 확인**

```bash
npx vitest run --project unit packages/core/test/inventory.test.ts
```
Expected: FAIL — 모듈 없음

- [ ] **Step 3: 구현**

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

- [ ] **Step 4: 테스트 통과 확인**

```bash
npx vitest run --project unit packages/core/test/inventory.test.ts
npm run typecheck && npm run lint
```
Expected: 9 tests PASS

- [ ] **Step 5: 커밋**

```bash
git add -A
git commit -m "feat(core): HostInventory + resolve — 정확 일치만

부분 문자열/hostname/대소문자 매칭을 구현하지 않는다. 레퍼런스 C1 은
정책용 해석기와 연결용 해석기가 달라 정책이 null 을 받고 허용을
반환하는 동안 연결은 성공한 결함이었다. resolve 는 null 대신 던진다."
```

