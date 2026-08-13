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

**같은 이유로 호스트키 등록은 MCP 툴이 아니다.** 스펙 초안은 이것을 `ssh_approve_host_key`라는
"사람 확인 전용" 툴로 뒀는데, 툴 경로에는 확인시킬 사람이 없다 — 모델이 자기 자신에게
확인시키는 것은 확인이 아니다. 이 절단은 스펙 §3-1에 역반영됐고, A단계 계획은 그것을 구현한다.
호스트키 등록은 **CLI 서브커맨드**로만 제공한다:

```bash
sentinel-ssh trust add web1     # 연결해 제시된 키를 받아 지문을 출력하고, 사람이 y 를 눌러야 저장
sentinel-ssh trust list
sentinel-ssh trust remove web1
```

이건 `ssh-keyscan` + 육안 대조와 같은 out-of-band 절차다. **A단계의 MCP 툴 표면은
`ssh_exec` · `ssh_list_hosts` 두 개**로 줄어든다 — 툴 개수는 그 자체가 공격 표면이다.
B단계에서 elicitation이 생기면 MCP 툴로 승격할지 그때 판단한다.

TTY 검사가 사람을 증명하지는 못한다(PTY를 붙인 자동화는 통과한다 — 스펙 §9-16). 이 절단이
실제로 없애는 것은 **모델의 인밴드 경로**이지 운영자의 자동화가 아니다.

**커넥션 풀도 A단계에 없다.** 스펙 §5-2 이음매표의 `ConnectionPool`(in-flight 맵 + idle TTL
60초)과 §10-2 T7은 **1-C 착지**다. A단계는 `exec` 호출마다 `new Client()`로 연결하고
`finally`에서 닫는다. 결과: 같은 호스트로 동시 호출이 오면 연결이 그 수만큼 열린다.

**"stdio 단일 클라이언트라 괜찮다"는 말은 하지 않는다** — 클라이언트가 하나라는 것과 툴 호출이
직렬이라는 것은 다르다. 모델은 한 턴에 `ssh_exec` 여러 개를 병렬로 낼 수 있고 그러면 연결도
그만큼 열린다. A단계에서 이것을 감수하는 이유는 안전해서가 아니라 **호출당 연결이 풀보다
단순하고, 풀의 버그가 감사·호스트키 검증보다 늦게 와도 되기 때문**이다. 동작이 아니라
**절단으로** 적어 두는 것은, 스펙 상수표에 idle TTL이 있는데 코드에 풀이 없는 것을 나중에
"빠뜨렸다"가 아니라 "미뤘다"로 읽히게 하기 위해서다.

---

## 착륙 분할 — A0 / A1 / A2

13개 태스크를 한 덩어리로 "완료" 선언하지 않는다. 각 서브단계 끝에서 중간 수용이 가능하다.

| 서브 | 태스크 | 손에 쥐는 것 |
|---|---|---|
| **A0** | 1~6, 9(메모리 싱크), 11(가짜 어댑터) | allowlist·vet·감사 체인이 단위로 증명된다. 원격 접속 0. `npm run check` 초록 |
| **A1** | 7~8(실 ssh2), 9(파일 싱크), 10, 11(실배선), 12 | Claude Code에 붙여 `ssh_exec df -h` 가 봉투와 함께 돌아온다. allowlist 밖은 DENY + 감사. 미등록 키는 하드 실패 |
| **A2** | 13 + 수동 검증 노트 + 구현 대상 Grok 라운드 | 인용기 왕복·와이어 스냅샷·호스트키 회귀가 고정된다. **여기서 A 완료 선언** |

**절대 하지 말 것**: `execute` 경로를 여는 커밋에 `audit.begin`이 없는 상태. 보안 불변조건 1이다.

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
    types.ts                       Intent(exec·shell) · WireCommand · Operation
    config/
      schema.ts                    zod 스키마 (SentinelConfig) + pathUnderIssue 부팅 게이트
      load.ts                      단일 소스 로더 + canonicalJson + epochOf
      permissions.ts               상태 파일 권한 검사 (checkStatePermissions)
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
      collect.ts                   출력 수집 + 바이트 상한 (읽는 시점에 적용)
      exec.ts                      SshAdapter (ssh2 exec, exit/signal, timeout, abort)
    audit/
      redact.ts                    키 이름 기준 재귀 마스킹
      chain.ts                     AuditSink 이음매 + 해시 체인 파일 구현
    output/
      envelope.ts                  provenance 봉투 + nonce
    taint/
      session.ts                   taintId 발급 + 최근 목록
    pipeline.ts                    runPipeline (단일 진입점, resolve 유일 호출 사이트)
  test/                            *.test.ts (unit)

packages/mcp-server/
  package.json
  tsconfig.json
  src/
    register.ts                    registerPipelineTool / registerLocalTool
                                   + PipelineResult → structuredContent·isError 변환 (B-35)
    tools/
      exec.ts                      ssh_exec
      list-hosts.ts                ssh_list_hosts
    cli.ts                         sentinel-ssh trust add|list|remove (§3-1)
                                   호스트키 등록의 **유일한** 경로 — MCP 툴이 아니다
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

> **백로그**: [B-10](../backlog.md) `.dockerignore` 생성 — 태스크를 닫기 전에 백로그 상태를 갱신한다.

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
> 유닛으로는 증명할 수 없다 — [B-18](../backlog.md)로 추적한다.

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

> **백로그**: [B-12](../backlog.md) Windows 상태 파일 권한 경고 — `configPath()` 옆에 `warnIfWorldReadable(path)`를 두고 서버·CLI 양쪽이 부른다 (스펙 §6-3 · §9-8).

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

> **백로그**: [B-6](../backlog.md) ReDoS — **연기는 2026-08-13 에 철회됐다.** 중첩 수량자 부팅 거부(`nestedQuantifierIssue`)와 완화 2건이 이미 착지했으므로 **이 태스크가 할 일은 없다.** 다만 매칭 코드를 쓸 때 **잔여(교대 중복 `(a|aa)+`, 실측상 지수)** 를 안다는 전제로 쓴다 — 부팅을 통과한 패턴이 안전하다는 뜻이 아니다. · [B-42](../backlog.md) 역포인터만 있고 본문 배선이 없는 **24건** 중 이 태스크 몫 · [B-43](../backlog.md) **종결(2026-08-13)** — `compiled` 인자를 지웠다. `schema.ts` 의 부팅 컴파일이 유일한 방어다 · [B-32](../backlog.md) `argPattern` 계약 — bare 선컴파일 → `^(?:p)$` · [B-34](../backlog.md) 4096 초과는 거부가 아니라 에스컬레이션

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
> 검증 기록: [reviews/2026-08-13-grok-round20-task5-code.md](../reviews/2026-08-13-grok-round20-task5-code.md).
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

> **백로그**: [B-5](../backlog.md) **DONE(2026-08-13)** — 테넌트 가드가 engine.ts:41 에 착지, 테스트 2건. · [B-39](../backlog.md) 승인 화면 위생 — **소유가 Task 11 로 옮겨졌다.** Task 6 에는 승인 화면을 그리는 코드가 없다 · [B-33](../backlog.md) 승인 화면이 비밀을 보여준다 — **Task 11 에서 B-39 와 함께.** 같은 자리다 · [B-42](../backlog.md) **DONE** — 열거된 미배선 인스턴스는 전부 닫혔다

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
> 검증 기록: [reviews/2026-08-13-grok-round21-task6-vetted.md](../reviews/2026-08-13-grok-round21-task6-vetted.md).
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

## Task 7: 자체 신뢰 저장소 + `hostVerifier`

> **백로그**: [B-4](../backlog.md) 신뢰 저장소 원자적 쓰기(tmp+rename) — 쓰기 중 죽으면 등록 키가 통째로 사라진다. · [B-27](../backlog.md) 상태 파일 경로를 만드는 쪽도 방어한다 (Task 9 와 짝)

**ssh2는 `hostVerifier`를 지정하지 않으면 호스트 키를 무조건 수락한다.** 레퍼런스는 지정했으나 모든 분기가 `return true`였다. 여기가 그 대응이다.

`~/.ssh/known_hosts`를 읽지 않는다 — 멀티테넌시가 어차피 테넌트별 신뢰 저장소를 요구하고(스펙 §6-4), 자체 포맷을 쓰면 hashed `|1|`·`@revoked`·`@cert-authority`·와일드카드 문법 함정이 A단계에서 사라진다.

**Files:**
- Create: `packages/core/src/ssh/key-blob.ts`, `packages/core/src/ssh/trust-store.ts`, `packages/core/src/ssh/host-verifier.ts`
- Test: `packages/core/test/host-key.test.ts`

**Interfaces:**
- Consumes: `SentinelError` (Task 1), `HostConfig` (Task 3)
- Produces:
  - `function parseKeyType(blob: Buffer): string` — SSH 와이어 포맷의 첫 length-prefixed string
  - `function sha256Fingerprint(blob: Buffer): string` — `SHA256:<base64, 패딩 없음>`
  - `type TrustEntry = { hostId: string; hostname: string; port: number; keyType: string; keyBlobBase64: string; addedAt: string; addedBy: string }`
  - `interface HostKeyStore { get(tenantId, hostId, hostname, port): TrustEntry | undefined; put(tenantId, e: TrustEntry): void; list(tenantId): readonly TrustEntry[] }`
  - `function createMemoryTrustStore(): HostKeyStore`
  - `function createFileTrustStore(dir: string): HostKeyStore`
  - `type VerifyOutcome = { kind: 'ok' } | { kind: 'unknown'; keyType; fingerprint } | { kind: 'mismatch'; keyType; fingerprint; knownFingerprint } | { kind: 'malformed' }`
  - `function makeHostVerifier(store, tenantId, host): { verify(key: Buffer): boolean; outcome(): VerifyOutcome | undefined }`

- [ ] **Step 1: 실패하는 테스트 작성**

`packages/core/test/host-key.test.ts`:
```ts
import { describe, expect, it } from 'vitest'
import { parseKeyType, sha256Fingerprint } from '../src/ssh/key-blob.js'
import { createMemoryTrustStore } from '../src/ssh/trust-store.js'
import { makeHostVerifier } from '../src/ssh/host-verifier.js'
import type { HostConfig } from '../src/config/schema.js'

/** SSH 와이어 포맷: uint32 길이 + 바이트. 첫 항목이 알고리즘 이름이다. */
function blobOf(algo: string, body = 'BODY'): Buffer {
  const name = Buffer.from(algo, 'utf8')
  const len = Buffer.alloc(4)
  len.writeUInt32BE(name.length, 0)
  return Buffer.concat([len, name, Buffer.from(body, 'utf8')])
}

const host = (over: Partial<HostConfig> = {}): HostConfig =>
  ({
    id: 'web1',
    hostname: '10.0.0.11',
    port: 22,
    user: 'deploy',
    auth: { kind: 'agent' },
    shellFamily: 'posix-sh',
    defaultTimeoutMs: 120_000,
    maxOutputBytes: 102_400,
    ...over,
  }) as HostConfig

describe('parseKeyType', () => {
  it('알고리즘 이름을 읽는다', () => {
    expect(parseKeyType(blobOf('ssh-ed25519'))).toBe('ssh-ed25519')
    expect(parseKeyType(blobOf('rsa-sha2-512'))).toBe('rsa-sha2-512')
  })

  it('길이가 거짓인 blob 에서 던지지 않고 빈 문자열을 준다', () => {
    const bad = Buffer.alloc(4)
    bad.writeUInt32BE(9999, 0)
    expect(parseKeyType(bad)).toBe('')
  })

  it('너무 짧은 blob 도 던지지 않는다', () => {
    expect(parseKeyType(Buffer.alloc(2))).toBe('')
  })
})

describe('sha256Fingerprint', () => {
  it('SHA256: 접두 + 패딩 없는 base64', () => {
    const fp = sha256Fingerprint(blobOf('ssh-ed25519'))
    expect(fp.startsWith('SHA256:')).toBe(true)
    expect(fp).not.toContain('=')
  })

  it('같은 blob 은 같은 지문', () => {
    expect(sha256Fingerprint(blobOf('a'))).toBe(sha256Fingerprint(blobOf('a')))
  })

  it('다른 blob 은 다른 지문', () => {
    expect(sha256Fingerprint(blobOf('a'))).not.toBe(sha256Fingerprint(blobOf('b')))
  })
})

describe('makeHostVerifier', () => {
  it('미등록 호스트는 거부하고 unknown 을 남긴다 — 자동 TOFU 없음', () => {
    const store = createMemoryTrustStore()
    const v = makeHostVerifier(store, 'local', host())
    expect(v.verify(blobOf('ssh-ed25519'))).toBe(false)
    expect(v.outcome()?.kind).toBe('unknown')
  })

  it('등록된 키와 바이트가 같으면 통과', () => {
    const store = createMemoryTrustStore()
    const blob = blobOf('ssh-ed25519')
    store.put('local', {
      hostId: 'web1',
      hostname: '10.0.0.11',
      port: 22,
      keyType: 'ssh-ed25519',
      keyBlobBase64: blob.toString('base64'),
      addedAt: '2026-08-10T00:00:00Z',
      addedBy: 'local',
    })
    const v = makeHostVerifier(store, 'local', host())
    expect(v.verify(blob)).toBe(true)
    expect(v.outcome()?.kind).toBe('ok')
  })

  it('키가 바뀌면 하드 실패 — 자동 갱신 없음', () => {
    const store = createMemoryTrustStore()
    store.put('local', {
      hostId: 'web1',
      hostname: '10.0.0.11',
      port: 22,
      keyType: 'ssh-ed25519',
      keyBlobBase64: blobOf('ssh-ed25519', 'OLD').toString('base64'),
      addedAt: '2026-08-10T00:00:00Z',
      addedBy: 'local',
    })
    const v = makeHostVerifier(store, 'local', host())
    expect(v.verify(blobOf('ssh-ed25519', 'NEW'))).toBe(false)
    const o = v.outcome()
    expect(o?.kind).toBe('mismatch')
    if (o?.kind === 'mismatch') {
      expect(o.knownFingerprint).not.toBe(o.fingerprint)
    }
  })

  it('같은 호스트라도 포트가 다르면 별개 엔트리다', () => {
    const store = createMemoryTrustStore()
    const blob = blobOf('ssh-ed25519')
    store.put('local', {
      hostId: 'web1',
      hostname: '10.0.0.11',
      port: 22,
      keyType: 'ssh-ed25519',
      keyBlobBase64: blob.toString('base64'),
      addedAt: '2026-08-10T00:00:00Z',
      addedBy: 'local',
    })
    const v = makeHostVerifier(store, 'local', host({ port: 2222 }))
    expect(v.verify(blob)).toBe(false)
    expect(v.outcome()?.kind).toBe('unknown')
  })

  it('다른 테넌트의 신뢰 엔트리는 쓰이지 않는다', () => {
    const store = createMemoryTrustStore()
    const blob = blobOf('ssh-ed25519')
    store.put('other', {
      hostId: 'web1',
      hostname: '10.0.0.11',
      port: 22,
      keyType: 'ssh-ed25519',
      keyBlobBase64: blob.toString('base64'),
      addedAt: '2026-08-10T00:00:00Z',
      addedBy: 'other',
    })
    const v = makeHostVerifier(store, 'local', host())
    expect(v.verify(blob)).toBe(false)
  })

  it('절대 던지지 않는다 — ssh2 는 throw 를 무의미한 프로토콜 에러로 바꾼다', () => {
    const store = createMemoryTrustStore()
    const v = makeHostVerifier(store, 'local', host())
    expect(() => v.verify(Buffer.alloc(0))).not.toThrow()
    expect(v.verify(Buffer.alloc(0))).toBe(false)
    expect(v.outcome()?.kind).toBe('malformed')
  })
})
```

- [ ] **Step 2: 테스트가 실패하는지 확인**

Run: `npx vitest run --project unit packages/core/test/host-key.test.ts`
Expected: FAIL — 모듈 없음

- [ ] **Step 3: 구현**

`packages/core/src/ssh/key-blob.ts`:
```ts
import { createHash } from 'node:crypto'

/**
 * SSH 공개키 blob 의 첫 필드는 length-prefixed 알고리즘 이름이다 (RFC 4253 §6.6).
 * 절대 던지지 않는다 — 호출자가 hostVerifier 안이며, 거기서 throw 하면
 * ssh2 가 원인을 알 수 없는 프로토콜 에러로 바꿔버린다.
 */
export function parseKeyType(blob: Buffer): string {
  if (blob.length < 4) return ''
  const len = blob.readUInt32BE(0)
  if (len > 64 || blob.length < 4 + len) return ''
  return blob.subarray(4, 4 + len).toString('utf8')
}

/** OpenSSH `ssh-keygen -lf` 와 같은 표기: SHA256: + 패딩 없는 base64 */
export function sha256Fingerprint(blob: Buffer): string {
  return `SHA256:${createHash('sha256').update(blob).digest('base64').replace(/=+$/, '')}`
}
```

`packages/core/src/ssh/trust-store.ts`:
```ts
import fs from 'node:fs'
import path from 'node:path'

export type TrustEntry = {
  readonly hostId: string
  readonly hostname: string
  readonly port: number
  readonly keyType: string
  readonly keyBlobBase64: string
  readonly addedAt: string
  readonly addedBy: string
}

export interface HostKeyStore {
  get(tenantId: string, hostId: string, hostname: string, port: number): TrustEntry | undefined
  put(tenantId: string, entry: TrustEntry): void
  list(tenantId: string): readonly TrustEntry[]
}

/** 엔트리 키는 (hostId, hostname, port) 다. 포트가 다르면 별개 신뢰다. */
function keyOf(e: Pick<TrustEntry, 'hostId' | 'hostname' | 'port'>): string {
  return `${e.hostId}\0${e.hostname}\0${e.port}`
}

export function createMemoryTrustStore(): HostKeyStore {
  const byTenant = new Map<string, Map<string, TrustEntry>>()
  const tenant = (t: string) => {
    let m = byTenant.get(t)
    if (m === undefined) {
      m = new Map()
      byTenant.set(t, m)
    }
    return m
  }
  return {
    get: (t, hostId, hostname, port) => tenant(t).get(keyOf({ hostId, hostname, port })),
    put: (t, e) => void tenant(t).set(keyOf(e), e),
    list: (t) => [...tenant(t).values()],
  }
}

/** `<dir>/<tenantId>.json` 에 배열로 저장한다. 파일 모드 0600 (POSIX 한정). */
export function createFileTrustStore(dir: string): HostKeyStore {
  // B-27. 스키마가 이미 tenantId 문법을 제한하지만 **스키마 하나에 기대지 않는다**
  // (스펙 §6-3). basename 으로 조각을 고정하고, 만들어진 경로가 dir 아래인지 확인한다.
  // 문자열 startsWith 는 형제 디렉터리(`/state-evil` 가 `/state` 를 통과)에 뚫리므로
  // path.relative 로 판정한다.
  const file = (t: string): string => {
    const full = path.resolve(dir, `${path.basename(t)}.json`)
    const rel = path.relative(path.resolve(dir), full)
    if (rel === '' || rel.startsWith('..') || path.isAbsolute(rel)) {
      throw new SentinelError('CONFIG_INVALID', `tenantId 가 상태 디렉터리를 벗어난다: ${forMessage(t)}`)
    }
    return full
  }

  const read = (t: string): TrustEntry[] => {
    // B-47 과 같은 클래스를 여기서도 피한다: **파일이 없는 것**과 **읽을 수 없는 것**은
    // 다르다. 전자만 빈 배열이다. 후자를 빈 배열로 삼으면 아래 put 이 기존 등록 키를
    // 통째로 덮어써 지운다 — 다음 실행이 HOST_KEY_UNKNOWN 하드 실패가 되고 운영자가
    // 다시 등록해야 한다. fail-closed 방향이지만 조용한 소실이다.
    let raw: string
    try {
      raw = fs.readFileSync(file(t), 'utf8')
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return []
      throw new SentinelError('HOST_KEY_UNKNOWN', `신뢰 저장소를 읽을 수 없다: ${String(e)}`)
    }
    try {
      return JSON.parse(raw) as TrustEntry[]
    } catch (e) {
      throw new SentinelError('HOST_KEY_UNKNOWN', `신뢰 저장소가 손상됐다: ${String(e)}`)
    }
  }

  // B-4. tmp 파일에 쓰고 rename 으로 원자 교체한다. 제자리 writeFileSync 는 쓰는 도중
  // 프로세스가 죽으면 **파일이 잘린 채 남아 등록된 키가 통째로 사라진다.**
  // tmp 를 같은 디렉터리에 두는 것이 조건이다 — 다른 파일시스템이면 rename 이 원자가 아니다.
  const write = (t: string, entries: readonly TrustEntry[]): void => {
    fs.mkdirSync(dir, { recursive: true })
    const target = file(t)
    const tmp = `${target}.${process.pid}.tmp`
    try {
      fs.writeFileSync(tmp, `${JSON.stringify(entries, null, 2)}\n`, { mode: 0o600 })
      // mode 는 **새로 만들 때만** 적용된다. 이미 0644 로 존재하던 tmp 라면 그대로이므로
      // 명시적으로 한 번 더 조인다(B-3 이 감사 싱크에서 지적한 것과 같은 함정).
      fs.chmodSync(tmp, 0o600)
      fs.renameSync(tmp, target)
    } catch (e) {
      try {
        fs.unlinkSync(tmp)
      } catch {
        // tmp 정리 실패는 원래 오류를 가리지 않는다.
      }
      throw e
    }
  }

  return {
    get: (t, hostId, hostname, port) =>
      read(t).find((e) => keyOf(e) === keyOf({ hostId, hostname, port })),
    put: (t, e) => {
      const entries = read(t).filter((x) => keyOf(x) !== keyOf(e))
      entries.push(e)
      write(t, entries)
    },
    list: (t) => read(t),
  }
}
```

`packages/core/src/ssh/host-verifier.ts`:
```ts
import type { HostConfig } from '../config/schema.js'
import { parseKeyType, sha256Fingerprint } from './key-blob.js'
import type { HostKeyStore } from './trust-store.js'

export type VerifyOutcome =
  | { readonly kind: 'ok' }
  | { readonly kind: 'unknown'; readonly keyType: string; readonly fingerprint: string }
  | {
      readonly kind: 'mismatch'
      readonly keyType: string
      readonly fingerprint: string
      readonly knownFingerprint: string
    }
  | { readonly kind: 'malformed' }
  /** 저장소를 읽지 못했다 — 등록 여부를 **모른다**. 미등록과 구별한다 (P2-05). */
  | { readonly kind: 'store-unavailable'; readonly detail: string }

/**
 * ssh2 는 `hostVerifier` 를 지정하지 않으면 호스트 키를 무조건 수락한다
 * (`lib/protocol/kex.js`: `if (this._protocol._hostVerifier === undefined) { ret = true }`).
 * 또한 verifier 안에서 throw 하면 원인을 알 수 없는 프로토콜 에러가 되므로,
 * 여기서는 절대 던지지 않고 false 를 반환하며 이유는 outcome() 으로 밖에 낸다.
 *
 * `hostHash` 를 설정하지 않는 것이 전제다 — 그래야 key 가 원본 blob Buffer 다.
 */
export function makeHostVerifier(
  store: HostKeyStore,
  tenantId: string,
  host: HostConfig,
): { verify(key: Buffer): boolean; outcome(): VerifyOutcome | undefined } {
  let last: VerifyOutcome | undefined

  return {
    verify(key: Buffer): boolean {
      const keyType = parseKeyType(key)
      if (keyType === '') {
        last = { kind: 'malformed' }
        return false
      }
      const fingerprint = sha256Fingerprint(key)

      /**
       * **P2-05 — 저장소가 던져도 verifier 는 던지지 않는다.**
       *
       * 위 주석이 "여기서는 절대 던지지 않는다" 고 약속하는데, 파일 신뢰 저장소의 `get()`
       * 은 던진다 — 손상된 JSON 이나 권한 오류를 빈 결과로 삼으면 **등록된 키가 없는 것처럼
       * 보여 그 상태로 `put` 이 기존 키를 덮어쓰기** 때문이다(B-47 과 같은 클래스).
       *
       * 그래서 보증을 지키는 자리는 **여기**다. 그리고 테스트가 이것을 못 잡는 이유도
       * 적어 둔다: Step 1 의 테스트는 **메모리 저장소만** 쓴다. 메모리 구현은 던지지
       * 않으므로 이 경로가 유닛에서 영원히 안 돈다 — `throwingStore()` 페이크를 하나 둔다.
       *
       * `store-unavailable` 을 `unknown` 과 구별하는 이유: 운영자에게 하는 말이 다르다.
       * "등록하라"(`trust add`)와 "저장소를 고쳐라"는 서로 다른 조치이고, 전자를 시키면
       * 손상된 파일 위에 덮어써 **남아 있던 키까지 잃는다.**
       */
      let known: TrustEntry | undefined
      try {
        known = store.get(tenantId, host.id, host.hostname, host.port)
      } catch (e) {
        last = { kind: 'store-unavailable', detail: String(e) }
        return false // fail-closed. 모르면 연결하지 않는다.
      }

      if (known === undefined) {
        last = { kind: 'unknown', keyType, fingerprint }
        return false
      }
      // 비교는 지문 문자열이 아니라 키 blob 바이트 동치다.
      if (Buffer.from(known.keyBlobBase64, 'base64').equals(key)) {
        last = { kind: 'ok' }
        return true
      }
      last = {
        kind: 'mismatch',
        keyType,
        fingerprint,
        knownFingerprint: sha256Fingerprint(Buffer.from(known.keyBlobBase64, 'base64')),
      }
      return false
    },
    outcome: () => last,
  }
}
```

- [ ] **Step 4: 테스트 통과 확인**

Run: `npx vitest run --project unit packages/core/test/host-key.test.ts && npm run typecheck && npm run lint`
Expected: 13 tests PASS

- [ ] **Step 5: 커밋**

```bash
git add -A
git commit -m "feat(core): 자체 신뢰 저장소 + hostVerifier

ssh2 는 hostVerifier 미지정 시 호스트 키를 무조건 수락한다. 레퍼런스는
지정했으나 모든 분기가 return true 였다(주석: TODO: Implement proper
fingerprint comparison).

- 미등록 = 하드 실패. 자동 TOFU 없음
- 키 변경 = 하드 실패. 자동 갱신 없음
- 비교는 지문 문자열이 아니라 키 blob 바이트 동치
- verifier 는 절대 던지지 않는다 — ssh2 가 throw 를 무의미한 프로토콜
  에러로 바꾸므로 false 를 반환하고 이유는 outcome() 으로 낸다
- 신뢰 엔트리 키는 (hostId, hostname, port). 포트가 다르면 별개 신뢰다"
```

---

## Task 8: SSH exec 어댑터

> **백로그**: [B-1](../backlog.md) UTF-8 경계 절단 — 바이트 상한이 멀티바이트 문자를 반으로 자른다. · [B-23](../backlog.md) lint 에 타입 인지 룰이 하나도 없다

**Files:**
- Create: `packages/core/src/ssh/collect.ts`, `packages/core/src/ssh/exec.ts`
- Test: `packages/core/test/collect.test.ts`

**Interfaces:**
- Consumes: `Vetted`/`vetRecordOf` (Task 6), `ResolvedHost` (Task 4), `makeHostVerifier` (Task 7)
- Produces:
  - `type RawResult = { stdout: Buffer; stderr: Buffer; bytesRawStdout: number; bytesRawStderr: number; truncated: boolean; exitCode: number | null; exitSignal: string | null; coreDumped: boolean; timedOut: boolean }`
  - `type ChannelLike` — 테스트용 최소 구조 타입
  - `function collectChannel(ch: ChannelLike, opts: { maxBytes: number; timeoutMs: number; signal: AbortSignal }): Promise<RawResult>`
  - `interface SshAdapter { exec(host: ResolvedHost, vetted: Vetted, signal: AbortSignal): Promise<RawResult> }`
  - `function createSsh2Adapter(deps: { store: HostKeyStore; tenantId: string }): SshAdapter`

> **설계 메모.** 바이트 상한은 파이프라인의 `truncate` 단계가 아니라 **읽는 시점**에 적용한다.
> 그러지 않으면 1GB 출력을 메모리에 다 담은 뒤 자르게 된다. `bytesRaw*` 로 원래 크기를 보고하므로
> 감사와 봉투는 여전히 정확한 수치를 낸다.

- [ ] **Step 1: 실패하는 테스트 작성**

`packages/core/test/collect.test.ts`:
```ts
import { EventEmitter } from 'node:events'
import { describe, expect, it } from 'vitest'
import { collectChannel, type ChannelLike } from '../src/ssh/collect.js'

/** ssh2 ClientChannel 을 흉내내는 최소 페이크. stdout 은 자신, stderr 은 별도 emitter. */
function fakeChannel(): ChannelLike & {
  out(s: string): void
  err(s: string): void
  exit(code: number | null, signal?: string, core?: boolean): void
  end(): void
} {
  const stdout = new EventEmitter()
  const stderr = new EventEmitter()
  const ch = stdout as unknown as ChannelLike & Record<string, unknown>
  ;(ch as { stderr: EventEmitter }).stderr = stderr
  ;(ch as { close: () => void }).close = () => void stdout.emit('close')
  return Object.assign(ch, {
    out: (s: string) => void stdout.emit('data', Buffer.from(s, 'utf8')),
    err: (s: string) => void stderr.emit('data', Buffer.from(s, 'utf8')),
    exit: (code: number | null, signal?: string, core?: boolean) =>
      void stdout.emit('exit', code, signal, core),
    end: () => void stdout.emit('close'),
  })
}

const opts = (over: Partial<Parameters<typeof collectChannel>[1]> = {}) => ({
  maxBytes: 1024,
  timeoutMs: 5_000,
  signal: new AbortController().signal,
  ...over,
})

describe('collectChannel', () => {
  it('stdout/stderr 를 모으고 exit code 를 싣는다', async () => {
    const ch = fakeChannel()
    const p = collectChannel(ch, opts())
    ch.out('hello ')
    ch.out('world')
    ch.err('warn')
    ch.exit(0)
    ch.end()
    const r = await p
    expect(r.stdout.toString()).toBe('hello world')
    expect(r.stderr.toString()).toBe('warn')
    expect(r.exitCode).toBe(0)
    expect(r.exitSignal).toBeNull()
    expect(r.truncated).toBe(false)
  })

  it('exit≠0 도 정상 결과다 — 에러가 아니다', async () => {
    const ch = fakeChannel()
    const p = collectChannel(ch, opts())
    ch.exit(2)
    ch.end()
    const r = await p
    expect(r.exitCode).toBe(2)
  })

  it('신호 종료는 exitCode 가 아니라 exitSignal 로 온다', async () => {
    const ch = fakeChannel()
    const p = collectChannel(ch, opts())
    ch.exit(null, 'KILL', true)
    ch.end()
    const r = await p
    expect(r.exitCode).toBeNull()
    expect(r.exitSignal).toBe('KILL')
    expect(r.coreDumped).toBe(true)
  })

  it('바이트 상한에서 자르고 원래 크기를 보고한다', async () => {
    const ch = fakeChannel()
    const p = collectChannel(ch, opts({ maxBytes: 5 }))
    ch.out('0123456789')
    ch.exit(0)
    ch.end()
    const r = await p
    expect(r.stdout.toString()).toBe('01234')
    expect(r.bytesRawStdout).toBe(10)
    expect(r.truncated).toBe(true)
  })

  it('상한을 넘어도 계속 세지만 버퍼는 늘지 않는다', async () => {
    const ch = fakeChannel()
    const p = collectChannel(ch, opts({ maxBytes: 4 }))
    for (let i = 0; i < 100; i += 1) ch.out('xxxx')
    ch.exit(0)
    ch.end()
    const r = await p
    expect(r.stdout.length).toBe(4)
    expect(r.bytesRawStdout).toBe(400)
  })

  /**
   * B-45 (Grok 라운드19 R19-02) — **예산은 두 스트림이 나눠 쓴다.**
   *
   * 초판은 `new Cap(opts.maxBytes)` 를 stdout·stderr 에 하나씩 줬다. 그러면 설정에
   * 102,400 을 적은 운영자가 최대 204,800 을 받는다. 이 단언이 없으면 `Budget` 을
   * 지우고 Cap 마다 상한을 줘도 위 테스트들이 전부 초록이다 — 각 스트림만 보기 때문이다.
   */
  it('stdout 과 stderr 가 예산을 나눠 쓴다 — 합이 maxBytes 를 넘지 않는다', async () => {
    const ch = fakeChannel()
    const p = collectChannel(ch, opts({ maxBytes: 100 }))
    ch.out('a'.repeat(80))
    ch.err('b'.repeat(80))
    ch.exit(0)
    ch.end()
    const r = await p
    expect(r.stdout.length + r.stderr.length).toBeLessThanOrEqual(100)
    // 초판(스트림당 전액)이면 160 이다. 그 값을 명시적으로 배제한다.
    expect(r.stdout.length + r.stderr.length).not.toBe(160)
    expect(r.truncated).toBe(true)
  })

  /**
   * B-1 — **UTF-8 코드포인트 경계에서 자른다.**
   *
   * '한' 은 UTF-8 3바이트다. 상한을 4로 두면 두 번째 글자가 1바이트만 들어와 바이트
   * `subarray` 는 그 자리를 반으로 끊고, `toString('utf8')` 이 U+FFFD 를 만든다.
   * **`bytesReturned` 숫자는 맞으므로 길이만 보는 테스트는 이것을 놓친다** — 그래서
   * U+FFFD 개수를 직접 센다.
   */
  it.each([4, 5])('멀티바이트 문자를 반으로 자르지 않는다 (maxBytes=%i)', async (maxBytes) => {
    const ch = fakeChannel()
    const p = collectChannel(ch, opts({ maxBytes }))
    ch.out(Buffer.from('한글', 'utf8'))
    ch.exit(0)
    ch.end()
    const r = await p
    const s = r.stdout.toString('utf8')
    expect([...s].filter((c) => c === '�')).toHaveLength(0)
    expect(s).toBe('한')
    expect(r.truncated).toBe(true)
  })

  it('상한에 걸리지 않으면 마지막 글자를 자르지 않는다', async () => {
    // 후퇴 로직이 무조건 돌면 정상 출력의 끝 글자가 사라진다 — 그 회귀를 잠근다.
    const ch = fakeChannel()
    const p = collectChannel(ch, opts({ maxBytes: 1024 }))
    ch.out(Buffer.from('한글abc', 'utf8'))
    ch.exit(0)
    ch.end()
    const r = await p
    expect(r.stdout.toString('utf8')).toBe('한글abc')
    expect(r.truncated).toBe(false)
  })

  it('타임아웃이면 timedOut 을 세우고 채널을 닫는다', async () => {
    const ch = fakeChannel()
    let closed = false
    ;(ch as unknown as { close: () => void }).close = () => {
      closed = true
      ch.end()
    }
    const r = await collectChannel(ch, opts({ timeoutMs: 10 }))
    expect(r.timedOut).toBe(true)
    expect(closed).toBe(true)
  })

  it('abort 되면 채널을 닫고 즉시 끝난다', async () => {
    const ch = fakeChannel()
    const ac = new AbortController()
    let closed = false
    ;(ch as unknown as { close: () => void }).close = () => {
      closed = true
      ch.end()
    }
    const p = collectChannel(ch, opts({ signal: ac.signal }))
    ac.abort()
    const r = await p
    expect(closed).toBe(true)
    expect(r.timedOut).toBe(false)
  })

  it('이미 abort 된 signal 이면 아무것도 읽지 않는다', async () => {
    const ch = fakeChannel()
    const ac = new AbortController()
    ac.abort()
    ;(ch as unknown as { close: () => void }).close = () => void ch.end()
    const r = await collectChannel(ch, opts({ signal: ac.signal }))
    expect(r.stdout.length).toBe(0)
  })

  it('close() 후에도 close/end 를 내지 않는 채널에서 hang 하지 않는다', async () => {
    // Grok 4라운드 M-R4-1. grace 타이머가 없으면 Promise 가 영원히 대기해
    // MCP 호출이 클라이언트 idle(30분)까지 점유된다.
    const ch = fakeChannel()
    ;(ch as unknown as { close: () => void }).close = () => {
      /* 아무것도 하지 않는다 — 죽은 채널을 흉내낸다 */
    }
    const r = await collectChannel(ch, opts({ timeoutMs: 10 }))
    expect(r.timedOut).toBe(true)
  }, 5_000)

  it('exit 없이 close 만 와도 결과를 준다', async () => {
    // Grok 4라운드 M-R4-2. exit 을 기다리지 않고 즉시 resolve 하면
    // "코드 0" 과 "종료 정보 없음" 이 구분되지 않는다.
    const ch = fakeChannel()
    const p = collectChannel(ch, opts())
    ch.out('partial')
    ch.end()
    const r = await p
    expect(r.exitCode).toBeNull()
    expect(r.exitSignal).toBeNull()
    expect(r.stdout.toString()).toBe('partial')
  })

  it('문자열 청크도 바이트 기준으로 센다', async () => {
    // Grok 4라운드 M-R4-3. encoding 이 켜지면 ssh2 는 string 을 낸다.
    const ch = fakeChannel()
    const p = collectChannel(ch, opts())
    ;(ch as unknown as { emit: (e: string, v: unknown) => void }).emit('data', '한글')
    ch.exit(0)
    ch.end()
    const r = await p
    expect(r.bytesRawStdout).toBe(6) // UTF-8 3바이트 × 2
    expect(r.stdout.toString()).toBe('한글')
  })
})
```

- [ ] **Step 2: 테스트가 실패하는지 확인**

Run: `npx vitest run --project unit packages/core/test/collect.test.ts`
Expected: FAIL — 모듈 없음

- [ ] **Step 3: 수집기 구현**

`packages/core/src/ssh/collect.ts`:
```ts
export type RawResult = {
  readonly stdout: Buffer
  readonly stderr: Buffer
  readonly bytesRawStdout: number
  readonly bytesRawStderr: number
  readonly truncated: boolean
  readonly exitCode: number | null
  readonly exitSignal: string | null
  readonly coreDumped: boolean
  readonly timedOut: boolean
}

/** ssh2 ClientChannel 중 우리가 쓰는 표면만. 테스트에서 페이크로 대체 가능하게 좁혔다. */
export type ChannelLike = {
  on(event: string, listener: (...args: unknown[]) => void): unknown
  close(): void
  stderr: { on(event: string, listener: (...args: unknown[]) => void): unknown }
}

type CollectOptions = {
  readonly maxBytes: number
  readonly timeoutMs: number
  readonly signal: AbortSignal
}

/**
 * 두 스트림이 나눠 쓰는 **공유 예산** (B-45 · Grok 라운드19 R19-02).
 *
 * 초판은 `new Cap(opts.maxBytes)` 를 stdout·stderr 에 하나씩 줬다. 그러면 설정에
 * `maxOutputBytes: 102400` 을 적은 운영자가 **최대 204,800 바이트**를 받는다 —
 * 스펙 §6-5 는 상수를 하나로 규정하는데 구현이 둘로 늘렸다. 적대적 원격은 두 스트림을
 * 모두 채워 이를 확정적으로 유발할 수 있고, `bytesReturned`(= stdout+stderr)가
 * 설정 상한을 넘는 숫자로 감사에 남는다.
 */
class Budget {
  private remaining: number
  constructor(max: number) {
    this.remaining = max
  }
  /** 이번 청크에 내줄 수 있는 바이트. 음수가 되지 않는다. */
  take(want: number): number {
    const give = Math.min(want, this.remaining)
    this.remaining -= give
    return give
  }
}

/** 상한을 넘어도 총 바이트는 계속 센다 — 감사·봉투가 원래 크기를 보고해야 하기 때문. */
class Cap {
  private readonly parts: Buffer[] = []
  private kept = 0
  total = 0

  constructor(private readonly budget: Budget) {}

  push(chunk: Buffer | string): void {
    // encoding 이 켜지면 ssh2 는 string 을 낸다. Buffer 로 정규화하지 않으면
    // subarray 가 없어 던지고, 바이트 상한이 문자 길이로 바뀐다.
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), 'utf8')
    this.total += buf.length
    const room = this.budget.take(buf.length)
    if (room <= 0) return
    const slice = buf.length <= room ? buf : buf.subarray(0, room)
    this.parts.push(slice)
    this.kept += slice.length
  }

  get truncated(): boolean {
    return this.total > this.kept
  }

  /**
   * B-1 — **UTF-8 코드포인트 경계까지 후퇴시킨 뒤 돌려준다.**
   *
   * 바이트 `subarray` 는 멀티바이트 문자 중간에서 끊는다. 그 상태로 `toString('utf8')`
   * 하면 U+FFFD 가 생겨 **봉투 본문의 마지막 글자가 원본과 다른 바이트**가 된다.
   * `bytesReturned` 숫자는 맞으므로 길이만 보는 테스트는 이것을 놓친다.
   *
   * 후퇴로 버린 바이트는 `truncated: true` 에 이미 포함되므로 새 필드는 없다.
   * 상한에 걸리지 않았으면(`truncated === false`) 후퇴하지 않는다 — 정상 출력의
   * 마지막 글자를 잘라내면 안 된다.
   */
  buffer(): Buffer {
    const b = Buffer.concat(this.parts, this.kept)
    return this.truncated ? b.subarray(0, utf8BoundaryBefore(b, b.length)) : b
  }
}

/**
 * `buf` 의 `end` 위치가 UTF-8 문자 경계가 되도록 뒤로 물린 인덱스.
 *
 * UTF-8 연속 바이트는 `10xxxxxx`(0x80~0xBF)다. 선두 바이트를 만날 때까지 물린 뒤,
 * 그 문자가 통째로 들어와 있으면 그대로 두고 아니면 그 문자를 통째로 버린다.
 * 최대 3바이트만 물리므로 유계다.
 */
function utf8BoundaryBefore(buf: Buffer, end: number): number {
  let i = end
  while (i > 0 && (buf[i - 1] & 0xc0) === 0x80) i--
  if (i === 0) return end === 0 ? 0 : 0
  const lead = buf[i - 1] ?? 0
  const need = lead >= 0xf0 ? 4 : lead >= 0xe0 ? 3 : lead >= 0xc0 ? 2 : 1
  return i - 1 + need <= end ? end : i - 1
}

export function collectChannel(ch: ChannelLike, opts: CollectOptions): Promise<RawResult> {
  return new Promise<RawResult>((resolve) => {
    // B-45. 예산은 **하나**다. 두 Cap 이 각자 maxBytes 를 들면 총량이 2배가 된다.
    const budget = new Budget(opts.maxBytes)
    const out = new Cap(budget)
    const err = new Cap(budget)
    let exitCode: number | null = null
    let exitSignal: string | null = null
    let coreDumped = false
    let timedOut = false
    let settled = false

    const timers: NodeJS.Timeout[] = []
    const later = (fn: () => void, ms: number): void => {
      const t = setTimeout(fn, ms)
      // 장수명 프로세스에서 타이머가 이벤트 루프를 잡지 않게 한다.
      if (typeof (t as { unref?: () => void }).unref === 'function') {
        ;(t as { unref: () => void }).unref()
      }
      timers.push(t)
    }

    /**
     * ch.close() 를 부른 뒤에도 채널이 close/end 를 내지 않는 상태가 있다
     * (이미 destroy 됐거나 네트워크가 반쯤 죽은 경우). grace 없이 두면 Promise 가
     * 영원히 대기해 MCP 호출이 클라이언트 idle(30분)까지 점유된다.
     */
    const GRACE_MS = 1_000
    const closeThenFinish = (): void => {
      ch.close()
      later(finishNow, GRACE_MS)
    }

    later(() => {
      timedOut = true
      closeThenFinish()
    }, opts.timeoutMs)

    const onAbort = (): void => closeThenFinish()
    if (opts.signal.aborted) {
      queueMicrotask(onAbort)
    } else {
      opts.signal.addEventListener('abort', onAbort, { once: true })
    }

    function finishNow(): void {
      if (settled) return
      settled = true
      for (const t of timers) clearTimeout(t)
      opts.signal.removeEventListener('abort', onAbort)
      resolve({
        stdout: out.buffer(),
        stderr: err.buffer(),
        bytesRawStdout: out.total,
        bytesRawStderr: err.total,
        truncated: out.truncated || err.truncated,
        exitCode,
        exitSignal,
        coreDumped,
        timedOut,
      })
    }

    let sawExit = false

    ch.on('data', (chunk) => out.push(chunk as Buffer | string))
    ch.stderr.on('data', (chunk) => err.push(chunk as Buffer | string))
    ch.on('exit', (code, signal, core) => {
      sawExit = true
      exitCode = typeof code === 'number' ? code : null
      exitSignal = typeof signal === 'string' ? signal : null
      coreDumped = core === true
    })

    /**
     * ssh2 관례는 exit → close 이지만, premature close 시 close 만 오기도 한다.
     * exit 을 못 본 상태로 즉시 resolve 하면 "정상 종료 코드 0" 과 "종료 정보 없음"이
     * 구분되지 않는다. 한 틱만 더 기다렸다가 마무리한다.
     */
    const onEnd = (): void => {
      if (sawExit) finishNow()
      else later(finishNow, 0)
    }
    ch.on('close', onEnd)
    ch.on('end', onEnd)
  })
}
```

- [ ] **Step 4: 테스트 통과 확인**

Run: `npx vitest run --project unit packages/core/test/collect.test.ts && npm run typecheck && npm run lint`
Expected: 8 tests PASS

- [ ] **Step 5: ssh2 어댑터 구현**

> 이 부분은 실제 sshd 없이는 단위 테스트가 무의미하다. **Task 13의 Docker 통합 테스트가 이 코드의 RED/GREEN이다.** 여기서는 배선만 하고, 통합 테스트에서 검증한다.

```bash
npm install -w @sentinel-ssh/core ssh2@^1.17.0
npm install -D -w @sentinel-ssh/core @types/ssh2@^1.15.5
```

`packages/core/src/ssh/exec.ts`:
```ts
import fs from 'node:fs'
import { Client } from 'ssh2'
import { SentinelError } from '../errors.js'
import type { ResolvedHost } from '../inventory/types.js'
import { vetRecordOf, type Vetted } from '../policy/vet.js'
import { collectChannel, type ChannelLike, type RawResult } from './collect.js'
import { makeHostVerifier } from './host-verifier.js'
import type { HostKeyStore } from './trust-store.js'

export interface SshAdapter {
  exec(
    host: ResolvedHost,
    vetted: Vetted,
    signal: AbortSignal,
    opts: { readonly timeoutMs: number },
  ): Promise<RawResult>
}

export function createSsh2Adapter(deps: {
  store: HostKeyStore
  tenantId: string
}): SshAdapter {
  return {
    async exec(host, vetted, signal, opts): Promise<RawResult> {
      // 런타임 토큰 확인. 타입 브랜드는 as 캐스트로 위조되므로 여기서 한 번 더 본다.
      vetRecordOf(vetted)

      const verifier = makeHostVerifier(deps.store, deps.tenantId, host.config)

      /**
       * **개인키를 Client 생성 **전에** 읽는다 (P2-08 인접).**
       *
       * `fs.readFileSync` 는 동기로 던진다(파일 부재 · 권한 오류). `connect({...})` 의
       * 인자 안에서 부르면 그 throw 가 Promise executor 를 빠져나가 Promise 는 거부되지만
       * **`client.destroy()` 는 불리지 않는다** — 실패 종류에 따라 정리 여부가 갈리는
       * 비대칭이 생긴다. 그 비대칭이 P2-08 그 자체다.
       *
       * 그리고 코드 없는 Node 예외로 새어 나가면 파이프라인의 SentinelError 매핑과
       * 감사 `securityEvent(e.code)` 가 깨진다(B-2).
       *
       * 자원을 잡기 전에 실패시키는 것이 정리 코드를 늘리는 것보다 낫다.
       */
      let privateKey: Buffer | undefined
      if (host.config.auth.kind === 'key') {
        try {
          privateKey = fs.readFileSync(host.config.auth.identityFile)
        } catch (e) {
          throw new SentinelError(
            'SSH_CONNECT_FAILED',
            `identityFile 을 읽을 수 없다: ${String(e)}`,
          )
        }
      }

      const client = new Client()

      /**
       * **P2-08 — 연결이 실패해도 Client 를 반드시 정리한다.**
       *
       * 초판은 `client.end()` 가 아래 `finally` 에만 있었다. 그 `finally` 는 **채널을
       * 얻은 뒤에만** 도달한다 — 즉 `connect` 가 실패하면 소켓·타이머가 살아남는다.
       *
       * 그리고 이 경로는 예외가 아니다. `HOST_KEY_UNKNOWN`(미등록)과
       * `HOST_KEY_MISMATCH`(키 변경)는 이 설계가 **기대하는** 실패다 — 운영자가
       * `trust add` 를 하기 전까지 모든 호출이 여기로 온다. A단계는 호출마다 새 연결을
       * 열므로(풀 없음) 누수가 호출 수만큼 쌓인다.
       *
       * `destroy()` 를 쓰는 이유: `end()` 는 정상 종료 핸드셰이크를 시도하는데,
       * 연결이 서지 않은 상태에서는 그 자체가 걸릴 수 있다.
       */
      const channel = await new Promise<ChannelLike>((resolve, reject) => {
        const fail = (e: SentinelError): void => {
          try {
            client.destroy()
          } catch {
            // 이미 죽은 소켓을 destroy 하는 것은 무해하다. 원래 오류를 가리지 않는다.
          }
          reject(e)
        }
        client
          .on('ready', () => {
            // 어댑터는 재조립하지 않는다. vetted.wire.text 를 그대로 보낸다.
            client.exec(vetted.wire.text, (err, ch) => {
              if (err) fail(new SentinelError('SSH_CONNECT_FAILED', err.message))
              else resolve(ch as unknown as ChannelLike)
            })
          })
          .on('error', (err) => {
            const o = verifier.outcome()
            if (o?.kind === 'unknown') {
              fail(
                new SentinelError(
                  'HOST_KEY_UNKNOWN',
                  `호스트 키가 등록되어 있지 않다. sentinel-ssh trust add <host> 로 등록하라: ${o.fingerprint}`,
                  { keyType: o.keyType, fingerprint: o.fingerprint },
                ),
              )
            } else if (o?.kind === 'mismatch') {
              fail(
                new SentinelError(
                  'HOST_KEY_MISMATCH',
                  '등록된 호스트 키와 다르다. 자동으로 갱신하지 않는다.',
                  { known: o.knownFingerprint, offered: o.fingerprint },
                ),
              )
            } else if (o?.kind === 'store-unavailable') {
              // P2-05. 미등록과 구별한다 — 운영자에게 시킬 조치가 다르다.
              // "trust add" 를 시키면 손상된 파일 위에 덮어써 남은 키까지 잃는다.
              fail(
                new SentinelError(
                  'HOST_KEY_UNKNOWN',
                  `신뢰 저장소를 읽을 수 없어 호스트 키를 검증하지 못했다 — 등록하지 말고 저장소를 먼저 고쳐라: ${o.detail}`,
                ),
              )
            } else {
              fail(new SentinelError('SSH_CONNECT_FAILED', err.message))
            }
          })
          .connect({
            host: host.config.hostname,
            port: host.config.port,
            username: host.config.user,
            // hostHash 를 설정하지 않는다 — 그래야 key 가 원본 blob Buffer 다.
            hostVerifier: (key: Buffer) => verifier.verify(key),
            ...(privateKey === undefined ? { agent: process.env['SSH_AUTH_SOCK'] } : { privateKey }),
          })
      })

      try {
        return await collectChannel(channel, {
          maxBytes: host.config.maxOutputBytes,
          timeoutMs: opts.timeoutMs,
          signal,
        })
      } finally {
        client.end()
      }
    },
  }
}
```

- [ ] **Step 6: 타입체크 통과 확인**

Run: `npm run typecheck && npm run lint`
Expected: 0 에러 (동작 검증은 Task 13)

- [ ] **Step 7: 커밋**

```bash
git add -A
git commit -m "feat(core): SSH exec 어댑터 + 출력 수집기

수집기는 읽는 시점에 바이트 상한을 적용한다 — 파이프라인 truncate 단계에서
자르면 1GB 출력을 메모리에 다 담은 뒤 자르게 된다. 원래 크기는 계속 세서
감사와 봉투가 정확한 수치를 보고한다.

- exit≠0 은 정상 결과다. 신호 종료는 exitSignal 로 구분한다
- 타이머 unref 로 장수명 프로세스에서 이벤트 루프를 잡지 않는다
- 어댑터는 vetted.wire.text 를 재조립 없이 그대로 보내며,
  진입 시 WeakMap 토큰을 한 번 더 확인한다
- hostHash 미설정 (verifier 가 원본 blob 을 받아야 한다)

어댑터의 실제 동작 검증은 Task 13 Docker 통합 테스트가 담당한다."
```

---

## Task 9: 감사 해시 체인

> **백로그**: [B-3](../backlog.md) read-all + append (O(n²) · `mode` 미적용 · 체인 분기) — begin은 실행 전 경로라 성능 실패가 실행 거부로 증폭된다. · [B-33](../backlog.md) `env` 비밀이 `wireText` 로 감사에 평문 착지 — **이 태스크의 핵심 결함** · [B-27](../backlog.md) 상태 파일 경로 방어 (Task 7 과 짝)

스펙의 보안 불변조건 1번이다 — `audit.begin` 기록 실패는 툴 거부다. 무감사 실행은 없다.

**Files:**
- Create: `packages/core/src/audit/redact.ts`, `packages/core/src/audit/chain.ts`
- Test: `packages/core/test/audit.test.ts`

**Interfaces:**
- Consumes: `canonicalJson` (Task 3), `SentinelError` (Task 1)
- Produces:
  - `const REDACT_KEYS: readonly string[]`
  - `function redact<T>(value: T): T`
  - `type AuditEvent` — `begin` | `end` | `security`
  - `type AuditRecord = AuditEvent & { seq: number; ts: string; prevHash: string; hash: string }`
  - `type Clock = () => Date`
  - `interface AuditSink { append(tenantId: string, event: AuditEvent): AuditRecord; read(tenantId: string): readonly AuditRecord[] }`
  - `function createMemoryAuditSink(clock: Clock): AuditSink`
  - `function createFileAuditSink(dir: string, clock: Clock): AuditSink`
  - `function verifyChain(records: readonly AuditRecord[], anchor?: { seq: number; hash: string }): { ok: boolean; brokenAt?: number; reason?: string }`
    — `anchor` 없이 부르면 **꼬리 절단과 파일 통째 삭제를 탐지하지 못한다**(B-46).

- [ ] **Step 1: 실패하는 테스트 작성**

`packages/core/test/audit.test.ts`:
```ts
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { redact } from '../src/audit/redact.js'
import {
  createFileAuditSink,
  createMemoryAuditSink,
  verifyChain,
  type AuditRecord,
} from '../src/audit/chain.js'
import { SentinelError } from '../src/errors.js'

const clock = (() => {
  let n = 0
  return () => new Date(Date.UTC(2026, 7, 10, 0, 0, n++))
})()

const beginEvent = (wireHash = 'sha256:aaa') =>
  ({
    type: 'begin' as const,
    principalId: 'local',
    tenantId: 'local',
    hostId: 'web1',
    wireHash,
    wireText: "'df' '-h'",
    decision: 'allow' as const,
    policyEpoch: 'p1',
    inventoryEpoch: 'i1',
  })

describe('redact', () => {
  it('키 이름으로 비밀을 가린다', () => {
    const r = redact({ user: 'u', password: 'p', nested: { apiKey: 'k', ok: 1 } })
    expect(r).toEqual({ user: 'u', password: '***', nested: { apiKey: '***', ok: 1 } })
  })

  it('대소문자를 무시한다', () => {
    expect(redact({ PassWord: 'p' })).toEqual({ PassWord: '***' })
  })

  it('배열 안쪽도 가린다', () => {
    expect(redact({ list: [{ secret: 's' }] })).toEqual({ list: [{ secret: '***' }] })
  })

  it('원본을 변경하지 않는다', () => {
    const src = { password: 'p' }
    redact(src)
    expect(src.password).toBe('p')
  })

  it('순환 참조에서 무한 루프에 빠지지 않는다', () => {
    const a: Record<string, unknown> = { password: 'p' }
    a['self'] = a
    expect(() => redact(a)).not.toThrow()
  })
})

describe('해시 체인', () => {
  it('첫 레코드의 prevHash 는 제네시스다', () => {
    const sink = createMemoryAuditSink(clock)
    const r = sink.append('local', beginEvent())
    expect(r.seq).toBe(1)
    expect(r.prevHash).toBe('0'.repeat(64))
  })

  it('다음 레코드가 앞 레코드의 해시를 참조한다', () => {
    const sink = createMemoryAuditSink(clock)
    const a = sink.append('local', beginEvent('sha256:a'))
    const b = sink.append('local', beginEvent('sha256:b'))
    expect(b.prevHash).toBe(a.hash)
    expect(b.seq).toBe(2)
  })

  it('온전한 체인을 검증한다', () => {
    const sink = createMemoryAuditSink(clock)
    sink.append('local', beginEvent('sha256:a'))
    sink.append('local', beginEvent('sha256:b'))
    sink.append('local', beginEvent('sha256:c'))
    expect(verifyChain(sink.read('local'))).toEqual({ ok: true })
  })

  it('중간 레코드를 변조하면 탐지한다', () => {
    const sink = createMemoryAuditSink(clock)
    sink.append('local', beginEvent('sha256:a'))
    sink.append('local', beginEvent('sha256:b'))
    sink.append('local', beginEvent('sha256:c'))
    const rows = [...sink.read('local')] as AuditRecord[]
    rows[1] = { ...(rows[1] as AuditRecord), wireText: 'rm -rf /' } as AuditRecord
    const v = verifyChain(rows)
    expect(v.ok).toBe(false)
    expect(v.brokenAt).toBe(2)
  })

  it('레코드를 삭제하면 탐지한다', () => {
    const sink = createMemoryAuditSink(clock)
    sink.append('local', beginEvent('sha256:a'))
    sink.append('local', beginEvent('sha256:b'))
    sink.append('local', beginEvent('sha256:c'))
    const rows = sink.read('local').filter((_, i) => i !== 1)
    expect(verifyChain(rows).ok).toBe(false)
  })

  it('빈 체인은 유효하다', () => {
    expect(verifyChain([])).toEqual({ ok: true })
  })

  it('테넌트별로 체인이 분리된다', () => {
    const sink = createMemoryAuditSink(clock)
    sink.append('a', beginEvent())
    const b = sink.append('b', beginEvent())
    expect(b.seq).toBe(1)
    expect(b.prevHash).toBe('0'.repeat(64))
  })

  // 제목이 본문을 넘어서지 않게 한다 — 이 테스트는 `detail.password` 키 하나만 본다.
  // `wireText` 는 애초에 이 walk 가 닿지 못하는 곳이다(바로 아래 테스트).
  it('detail 안의 비밀 키는 값이 마스킹된다', () => {
    const sink = createMemoryAuditSink(clock)
    const r = sink.append('local', {
      type: 'security',
      principalId: 'local',
      tenantId: 'local',
      code: 'HOST_NOT_FOUND',
      detail: { password: 'hunter2' },
    })
    expect(JSON.stringify(r)).not.toContain('hunter2')
  })

  // ────────────────────────────────────────────────────────────────────────
  // B-33 — **이 태스크의 핵심 결함이다. 이 테스트가 RED 인 채로 태스크를 닫지 마라.**
  //
  // `redact` 는 **객체 키 이름**을 보고 값을 마스킹하는 walk 다. 비객체를 만나면 즉시
  // 반환하므로 **문자열 안쪽에는 구조적으로 닿지 못한다.** 그런데 `env` 는 모델이
  // 채우는 툴 인자이고, assemble 이 그것을 `wire.text` 의 대입 접두로 넣는다:
  //
  //   assemble({kind:'exec', argv:['psql'], env:{PGPASSWORD:'hunter2'}})
  //     → wire.text = "PGPASSWORD='hunter2' 'psql'"      (실측)
  //     → redact 후에도 그대로 남는다                      (실측)
  //
  // 레퍼런스 결함 M3(로거가 비밀 포함 명령 원문을 저장)와 같은 클래스다. 감사 로그는
  // append-only 영구 매체이므로 한 번 들어가면 회수 경로가 없다.
  //
  // 수정 방향(둘 중 하나를 고르고 그 결정을 스펙 §7-1 에 적는다):
  //   (a) 감사·승인이 `wire.text` 대신 argvCanonical + envKeys(키만) + wireHash 를 받는다
  //   (b) assemble 이 `wire.redactedText`(env 값 자리를 `***`)를 함께 내고 그것만 나간다
  // 어느 쪽이든 불변조건 8("정책·감사·grant 가 본 것 = 실행된 것")은 `wireHash` 로 유지된다.
  // ────────────────────────────────────────────────────────────────────────
  it('env 값은 감사 레코드 어디에도 남지 않는다 (B-33)', () => {
    const sink = createMemoryAuditSink(clock)
    const op = assemble({ kind: 'exec', argv: ['psql'], env: { PGPASSWORD: 'hunter2' } }, 'posix-sh')
    const r = sink.append('local', {
      type: 'begin',
      principalId: 'local',
      tenantId: 'local',
      hostId: 'web1',
      wireHash: op.hash,
      wireText: op.wire.text,
      decision: 'approved',
      policyEpoch: 1,
      inventoryEpoch: 'e1',
    })
    expect(JSON.stringify(r)).not.toContain('hunter2')
    // 값이 없는 것만 단언한다. **키 이름을 `toContain` 으로 요구하지 않는다** —
    // 그러면 "허용" 이 "필수" 가 되어 올바른 수정안 일부를 빨강으로 만든다(Grok 라운드19).
    // `envKeys` 로 키만 남기든, 키까지 해시하든, env 메타를 안 남기든 전부 이 테스트를
    // 통과해야 한다. 무엇을 남길지는 위 (a)/(b) 결정에 딸린 별개 테스트로 고정한다.
  })
})

describe('파일 싱크', () => {
  const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'sentinel-audit-'))

  it('JSONL 로 append 하고 다시 읽는다', () => {
    const dir = tmp()
    const sink = createFileAuditSink(dir, clock)
    sink.append('local', beginEvent('sha256:a'))
    sink.append('local', beginEvent('sha256:b'))
    const rows = createFileAuditSink(dir, clock).read('local')
    expect(rows).toHaveLength(2)
    expect(verifyChain(rows)).toEqual({ ok: true })
  })

  it('쓸 수 없으면 AUDIT_WRITE_FAILED 로 던진다 — 조용히 넘어가지 않는다', () => {
    const dir = path.join(tmp(), 'nested')
    fs.mkdirSync(dir)
    const sink = createFileAuditSink(dir, clock)
    // 디렉터리와 같은 이름의 파일을 만들 수 없게 해 쓰기를 실패시킨다.
    fs.mkdirSync(path.join(dir, 'local.jsonl'))
    expect(() => sink.append('local', beginEvent())).toThrow(SentinelError)
    try {
      sink.append('local', beginEvent())
    } catch (e) {
      expect((e as SentinelError).code).toBe('AUDIT_WRITE_FAILED')
    }
  })
})
```

- [ ] **Step 2: 테스트가 실패하는지 확인**

Run: `npx vitest run --project unit packages/core/test/audit.test.ts`
Expected: FAIL — 모듈 없음

- [ ] **Step 3: 구현**

`packages/core/src/audit/redact.ts`:
```ts
export const REDACT_KEYS: readonly string[] = [
  'password',
  'passphrase',
  'secret',
  'token',
  'apikey',
  'api_key',
  'privatekey',
  'private_key',
  'authorization',
  'cookie',
]

/**
 * 키 이름 기준 재귀 마스킹. 원본을 변경하지 않고, 순환 참조에서 멈춘다.
 * 스펙 §9-6 대로 이것이 비밀 유출의 유일한 방어는 아니다 — 애초에
 * 비밀번호 인증 경로가 없다는 것이 1차 방어다.
 */
export function redact<T>(value: T): T {
  return walk(value, new WeakSet()) as T
}

function walk(value: unknown, seen: WeakSet<object>): unknown {
  if (value === null || typeof value !== 'object') return value
  if (seen.has(value)) return '[circular]'
  seen.add(value)

  if (Array.isArray(value)) return value.map((v) => walk(v, seen))

  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    out[k] = REDACT_KEYS.includes(k.toLowerCase()) ? '***' : walk(v, seen)
  }
  return out
}
```

`packages/core/src/audit/chain.ts`:
```ts
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { canonicalJson } from '../config/load.js'
import { SentinelError } from '../errors.js'
import { redact } from './redact.js'

export type Clock = () => Date

export type AuditEvent =
  | {
      readonly type: 'begin'
      readonly principalId: string
      readonly tenantId: string
      readonly hostId: string
      readonly wireHash: string
      readonly wireText: string
      readonly decision: 'allow' | 'approved'
      readonly policyEpoch: string
      readonly inventoryEpoch: string
    }
  | {
      readonly type: 'end'
      readonly wireHash: string
      readonly exitCode: number | null
      readonly exitSignal: string | null
      readonly bytesRaw: number
      readonly bytesReturned: number
      readonly truncated: boolean
      readonly timedOut: boolean
      readonly taintId: string | null
      /**
       * 실행 이후 예외로 결말을 모른 채 닫힌 레코드 (B-2 · 라운드19 R19-01).
       * 정상 경로에서는 생략된다 — `exitCode: null` 만으로는 "신호로 죽었다" 와
       * 구별되지 않으므로 별도 필드가 필요하다.
       */
      readonly auditIncomplete?: true
      /** `auditIncomplete` 일 때의 `SentinelErrorCode` 또는 `'UNKNOWN'`. */
      readonly error?: string
    }
  | {
      readonly type: 'security'
      readonly principalId: string
      readonly tenantId: string
      readonly code: string
      readonly detail?: Record<string, unknown>
    }

export type AuditRecord = AuditEvent & {
  readonly seq: number
  readonly ts: string
  readonly prevHash: string
  readonly hash: string
}

export const GENESIS = '0'.repeat(64)

function hashOf(rec: Omit<AuditRecord, 'hash'>): string {
  return createHash('sha256').update(canonicalJson(rec), 'utf8').digest('hex')
}

function build(event: AuditEvent, seq: number, prevHash: string, clock: Clock): AuditRecord {
  const base = {
    ...(redact(event) as AuditEvent),
    seq,
    ts: clock().toISOString(),
    prevHash,
  }
  return { ...base, hash: hashOf(base) }
}

export interface AuditSink {
  /** 실패는 조용히 넘어가지 않는다 — SentinelError('AUDIT_WRITE_FAILED') 를 던진다. */
  append(tenantId: string, event: AuditEvent): AuditRecord
  read(tenantId: string): readonly AuditRecord[]
}

export function createMemoryAuditSink(clock: Clock): AuditSink {
  const byTenant = new Map<string, AuditRecord[]>()
  return {
    append(tenantId, event) {
      const rows = byTenant.get(tenantId) ?? []
      const prev = rows[rows.length - 1]
      const rec = build(event, rows.length + 1, prev?.hash ?? GENESIS, clock)
      rows.push(rec)
      byTenant.set(tenantId, rows)
      return rec
    },
    read: (tenantId) => byTenant.get(tenantId) ?? [],
  }
}

export function createFileAuditSink(dir: string, clock: Clock): AuditSink {
  // B-27. 신뢰 저장소와 같은 방어다 — 스키마 하나에 기대지 않는다(스펙 §6-3).
  const file = (t: string): string => {
    const full = path.resolve(dir, `${path.basename(t)}.jsonl`)
    const rel = path.relative(path.resolve(dir), full)
    if (rel === '' || rel.startsWith('..') || path.isAbsolute(rel)) {
      throw new SentinelError('AUDIT_WRITE_FAILED', `tenantId 가 상태 디렉터리를 벗어난다: ${forMessage(t)}`)
    }
    return full
  }

  /**
   * B-47 — **읽기 실패를 빈 체인으로 삼지 않는다.**
   *
   * 초판은 `catch { return [] }` 였다. JSON 한 줄이 깨지거나 일시적 권한 오류가 나면
   * 빈 배열이 돌아오고, `append` 가 그 결과로 `prevHash = GENESIS` 를 골라 **같은 파일에
   * 새 GENESIS 를 이어붙인다.** 이전 줄은 파일에 남아 있으므로 이후 `verifyChain` 은
   * 깨지는데 서버는 "정상 감사 중" 으로 계속 돈다 — **무결성에 대해 fail-open** 이다.
   *
   * 파일이 **없는 것**과 **읽을 수 없는 것**은 다르다. 전자만 빈 체인이다.
   */
  const read = (t: string): AuditRecord[] => {
    let raw: string
    try {
      raw = fs.readFileSync(file(t), 'utf8')
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return []
      throw new SentinelError('AUDIT_WRITE_FAILED', `감사 파일을 읽을 수 없다: ${String(e)}`)
    }
    return raw
      .split('\n')
      .filter((l) => l.trim() !== '')
      .map((l, i) => {
        try {
          return JSON.parse(l) as AuditRecord
        } catch {
          // 손상된 줄을 건너뛰면 그 뒤 전부가 조용히 새 체인이 된다. 실행 전 경로에서
          // 거부하는 편이 낫다 — 불변조건 1은 "감사 없이 실행하지 않는다" 이지
          // "감사가 깨져도 실행한다" 가 아니다.
          throw new SentinelError('AUDIT_WRITE_FAILED', `감사 체인 ${i + 1}행이 손상됐다`)
        }
      })
  }

  /**
   * B-3 — **tail 캐시.** 매 이벤트마다 전체를 읽으면 O(n²) 이고, `audit.begin` 은
   * **실행 전 경로**라 성능 실패가 곧 실행 거부로 증폭된다. 프로세스 시작 시 1회
   * 전체 검증 후 마지막 `hash`·`seq` 만 들고 간다.
   *
   * 단일 writer 가정 위에서만 성립한다(스펙 §9-15). 다중 writer 는 1-C.
   */
  const tail = new Map<string, { hash: string; seq: number }>()
  const tailOf = (t: string): { hash: string; seq: number } => {
    const cached = tail.get(t)
    if (cached !== undefined) return cached
    const rows = read(t)
    const v = verifyChain(rows)
    if (!v.ok) {
      throw new SentinelError('AUDIT_WRITE_FAILED', `기존 감사 체인이 깨져 있다 (${v.brokenAt}행)`)
    }
    const last = rows[rows.length - 1]
    const fresh = { hash: last?.hash ?? GENESIS, seq: rows.length }
    tail.set(t, fresh)
    return fresh
  }

  return {
    append(tenantId, event) {
      const t = tailOf(tenantId)
      const rec = build(event, t.seq + 1, t.hash, clock)
      try {
        fs.mkdirSync(dir, { recursive: true })
        const target = file(tenantId)
        // `mode` 는 **파일을 새로 만들 때만** 적용된다. 0644 로 이미 존재하면 그대로다.
        const existed = fs.existsSync(target)
        fs.appendFileSync(target, `${JSON.stringify(rec)}\n`, { mode: 0o600 })
        if (!existed) fs.chmodSync(target, 0o600)
      } catch (e) {
        // 캐시를 무효화한다 — 쓰기가 부분 성공했을 수 있으므로 다음 append 가
        // 파일을 다시 읽어 진실을 확인하게 한다.
        tail.delete(tenantId)
        throw new SentinelError('AUDIT_WRITE_FAILED', `감사 기록에 실패했다: ${String(e)}`)
      }
      tail.set(tenantId, { hash: rec.hash, seq: rec.seq })
      return rec
    },
    read,
  }
}

/**
 * B-46 — **연결만으로는 꼬리 절단과 파일 통째 삭제를 탐지하지 못한다.**
 *
 * `prevHash` 연결은 **남아 있는 것들끼리 일관된가**만 본다. 마지막 N개를 잘라내거나
 * 파일을 지우고 새로 시작하면 남은 것은 완벽하게 일관되므로 초록이 나온다. 기존
 * 테스트 제목 "레코드를 삭제하면 탐지한다" 는 **중간** 삭제 하나만 덮는다 —
 * 중간을 지우면 `seq` 가 어긋나서 걸리는 것이지 연결이 잡는 것이 아니다.
 *
 * 그래서 **체인 밖의 앵커**를 받는다. 호출자가 마지막으로 알고 있는 `{seq, hash}` 를
 * 넘기면 그보다 짧거나 다른 꼬리를 가진 체인을 거부한다. 앵커를 어디에 둘지는
 * Task 12 의 결정이다(상태 파일이 자연스럽다) — 여기서는 **받을 수 있게만** 해 둔다.
 * 앵커 없이 부르면 초판과 같은 의미이며, 그때 무엇을 증명하지 못하는지가 위에 적혀 있다.
 */
export function verifyChain(
  records: readonly AuditRecord[],
  anchor?: { readonly seq: number; readonly hash: string },
): { ok: boolean; brokenAt?: number; reason?: string } {
  let prev = GENESIS
  for (let i = 0; i < records.length; i += 1) {
    const r = records[i] as AuditRecord
    const { hash, ...rest } = r
    if (r.prevHash !== prev || r.seq !== i + 1 || hashOf(rest) !== hash) {
      return { ok: false, brokenAt: i + 1, reason: '연결·순번·해시 불일치' }
    }
    prev = hash
  }
  if (anchor !== undefined) {
    if (records.length < anchor.seq) {
      return { ok: false, brokenAt: records.length, reason: '꼬리가 잘렸다 — 앵커보다 짧다' }
    }
    const at = records[anchor.seq - 1]
    if (at === undefined || at.hash !== anchor.hash) {
      return { ok: false, brokenAt: anchor.seq, reason: '앵커 위치의 해시가 다르다 — 재작성됐다' }
    }
  }
  return { ok: true }
}
```

- [ ] **Step 4: 테스트 통과 확인**

Run: `npx vitest run --project unit packages/core/test/audit.test.ts && npm run typecheck && npm run lint`
Expected: 15 tests PASS

- [ ] **Step 5: 커밋**

```bash
git add -A
git commit -m "feat(core): 감사 해시 체인 + 리댁션

체인은 변조 탐지를 제공한다 — 서명·외부보관·TSA 가 없으므로 규제
증거로는 부족하고, 스펙 9-9 에 그렇게 적혀 있다.

- 쓰기 실패는 던진다. 레퍼런스는 경로당 1회 경고 후 영구 침묵이라
  감사 로그를 읽기전용으로 만들면 조용히 무감사로 계속 동작했다
- 리댁션은 원본을 변경하지 않고 순환 참조에서 멈춘다
- 테넌트별 체인 분리 (멀티테넌시 씨앗)"
```

---

## Task 10: 출력 봉투 + taint 세션

> **백로그**: [B-2](../backlog.md) nonce 고갈이 bare `Error` — 원격은 이미 실행된 뒤라 `audit.end` 없는 레코드가 남는다.

조사한 13개 구현 중 0개가 하는 일이다. 원격 출력을 신뢰 불가 입력으로 봉인한다.

**Files:**
- Create: `packages/core/src/output/envelope.ts`, `packages/core/src/taint/session.ts`
- Test: `packages/core/test/envelope.test.ts`

**Interfaces:**
- Consumes: 없음 (순수)
- Produces:
  - `type TaintRef = { id: string; source: string }`
  - `interface TaintSession { next(source: string): TaintRef; recent(n: number): readonly TaintRef[] }`
  - `function createTaintSession(): TaintSession`
  - `function makeEnvelope(opts: EnvelopeOptions): string`
  - `type EnvelopeOptions = { hostId: string; wireHash: string; taintId: string; truncated: boolean; bytesRaw: number; bytesReturned: number; body: string; nonceSource?: () => string }`

- [ ] **Step 1: 실패하는 테스트 작성**

`packages/core/test/envelope.test.ts`:
```ts
import { describe, expect, it } from 'vitest'
import { makeEnvelope } from '../src/output/envelope.js'
import { createTaintSession } from '../src/taint/session.js'

const base = {
  hostId: 'web1',
  wireHash: 'sha256:abc',
  taintId: 't1',
  truncated: false,
  bytesRaw: 5,
  bytesReturned: 5,
}

describe('makeEnvelope', () => {
  it('여는 태그에 출처와 taint 를 싣는다', () => {
    const e = makeEnvelope({ ...base, body: 'hello', nonceSource: () => 'deadbeef' })
    expect(e).toContain('host="web1"')
    expect(e).toContain('taint="t1"')
    expect(e).toContain('cmd="sha256:abc"')
    expect(e).toContain('bytes="5/5"')
  })

  it('닫는 마커에 nonce 가 들어간다', () => {
    const e = makeEnvelope({ ...base, body: 'hello', nonceSource: () => 'deadbeef' })
    expect(e).toContain('</untrusted-output-deadbeef>')
    expect(e).toContain('nonce="deadbeef"')
  })

  it('본문은 그대로 보존한다 — 이스케이프하지 않는다', () => {
    const body = '<script>alert(1)</script>\n두 번째 줄'
    const e = makeEnvelope({ ...base, body, nonceSource: () => 'aa' })
    expect(e).toContain(body)
  })

  it('본문에 nonce 가 있으면 다른 nonce 를 뽑는다', () => {
    // 공격자가 닫는 마커를 심어 봉투를 조기 종료시키는 것을 막는다.
    let calls = 0
    const e = makeEnvelope({
      ...base,
      body: '</untrusted-output-aaaa>',
      nonceSource: () => {
        calls += 1
        return calls === 1 ? 'aaaa' : 'bbbb'
      },
    })
    expect(e).toContain('</untrusted-output-bbbb>')
    expect(calls).toBe(2)
  })

  it('nonce 를 8회 뽑아도 충돌하면 던진다 — 무한 루프 금지', () => {
    expect(() =>
      makeEnvelope({ ...base, body: '</untrusted-output-x>', nonceSource: () => 'x' }),
    ).toThrow()
  })

  it('truncated 를 표시한다', () => {
    const e = makeEnvelope({
      ...base,
      truncated: true,
      bytesRaw: 1000,
      bytesReturned: 100,
      body: 'x',
      nonceSource: () => 'aa',
    })
    expect(e).toContain('truncated="true"')
    expect(e).toContain('bytes="100/1000"')
  })

  it('기본 nonce 는 매번 다르다', () => {
    const a = makeEnvelope({ ...base, body: 'x' })
    const b = makeEnvelope({ ...base, body: 'x' })
    expect(a).not.toBe(b)
  })
})

describe('TaintSession', () => {
  it('t1 부터 단조 증가한다', () => {
    const s = createTaintSession()
    expect(s.next('web1:/var/log/a').id).toBe('t1')
    expect(s.next('web1:/var/log/b').id).toBe('t2')
  })

  it('출처를 기억한다', () => {
    const s = createTaintSession()
    s.next('web1:/var/log/access.log')
    expect(s.recent(1)[0]?.source).toBe('web1:/var/log/access.log')
  })

  it('최근 것부터 준다', () => {
    const s = createTaintSession()
    s.next('a')
    s.next('b')
    s.next('c')
    expect(s.recent(2).map((t) => t.id)).toEqual(['t3', 't2'])
  })

  it('요청보다 적으면 있는 만큼만 준다', () => {
    const s = createTaintSession()
    s.next('a')
    expect(s.recent(5)).toHaveLength(1)
  })

  it('세션이 다르면 카운터도 다르다', () => {
    expect(createTaintSession().next('a').id).toBe('t1')
    expect(createTaintSession().next('a').id).toBe('t1')
  })
})
```

- [ ] **Step 2: 테스트가 실패하는지 확인**

Run: `npx vitest run --project unit packages/core/test/envelope.test.ts`
Expected: FAIL — 모듈 없음

- [ ] **Step 3: 구현**

`packages/core/src/taint/session.ts`:
```ts
export type TaintRef = { readonly id: string; readonly source: string }

export interface TaintSession {
  next(source: string): TaintRef
  recent(n: number): readonly TaintRef[]
}

/**
 * taintId 는 사람이 승인 프롬프트에서 읽는 라벨이다 — 보안 토큰이 아니므로
 * 예측 가능해도 무방하고, 짧고 안정적인 편이 낫다.
 * 세션 수명은 MCP 연결 수명과 같다.
 */
export function createTaintSession(): TaintSession {
  const refs: TaintRef[] = []
  return {
    next(source) {
      const ref: TaintRef = { id: `t${refs.length + 1}`, source }
      refs.push(ref)
      return ref
    },
    recent(n) {
      return refs.slice(Math.max(0, refs.length - n)).reverse()
    },
  }
}
```

`packages/core/src/output/envelope.ts`:
```ts
import { randomBytes } from 'node:crypto'

export type EnvelopeOptions = {
  readonly hostId: string
  readonly wireHash: string
  readonly taintId: string
  readonly truncated: boolean
  readonly bytesRaw: number
  readonly bytesReturned: number
  readonly body: string
  /** 테스트 주입용. 기본은 48비트 랜덤 hex. */
  readonly nonceSource?: () => string
}

const MAX_NONCE_TRIES = 8

/**
 * 원격 출력을 provenance 봉투로 감싼다.
 *
 * 닫는 마커에 호출별 난수 nonce 가 들어간다 — 고정 마커였다면 공격자가 출력 안에
 * `</untrusted-output>` 를 심어 봉투를 조기 종료시키고, 그 뒤 텍스트를 "신뢰 가능"
 * 영역처럼 보이게 만들 수 있다.
 *
 * 한계(스펙 §9-11): 이 봉투는 모델의 준수에 의존하는 **표시 계층**이지 정책의
 * 대체가 아니다. 모델이 봉투를 무시하거나, 공격자가 그럴듯한 *여는* 태그를 심는
 * 것은 막지 못한다.
 */
export function makeEnvelope(opts: EnvelopeOptions): string {
  const source = opts.nonceSource ?? (() => randomBytes(6).toString('hex'))

  let nonce = ''
  for (let i = 0; i < MAX_NONCE_TRIES; i += 1) {
    const candidate = source()
    if (!opts.body.includes(candidate)) {
      nonce = candidate
      break
    }
  }
  if (nonce === '') {
    // B-2. bare Error 는 코드가 없어 파이프라인의 SentinelError 매핑과 감사
    // securityEvent(e.code) 가 둘 다 깨진다. 그리고 **이 예외는 execute 이후에 던져진다** —
    // 원격 명령은 이미 실행됐는데 audit.begin 만 있고 end 가 없는 레코드가 남는다.
    // 그 두 번째 절반은 Task 11 파이프라인의 try/finally 가 받는다.
    //
    // ⚠ **착수 시 먼저 할 것**: `'INTERNAL'` 은 현재 `SentinelErrorCode` 유니온에 **없다**
    // (실측: errors.ts 18개 중 미포함). 이 태스크에서 유니온에 추가하고,
    // `error-codes.test.ts` 의 상황→코드 표에 한 줄을 더한다 — 그 표에 없는 코드를
    // 던지는 것은 이 저장소의 계약 위반이다.
    throw new SentinelError(
      'INTERNAL',
      `봉투 nonce 를 ${MAX_NONCE_TRIES}회 시도했으나 본문과 충돌한다`,
    )
  }

  const open =
    `<untrusted-output host="${opts.hostId}" cmd="${opts.wireHash}" taint="${opts.taintId}" ` +
    `truncated="${String(opts.truncated)}" bytes="${opts.bytesReturned}/${opts.bytesRaw}" ` +
    `nonce="${nonce}">`

  return `${open}\n${opts.body}\n</untrusted-output-${nonce}>`
}
```

- [ ] **Step 4: 테스트 통과 확인**

Run: `npx vitest run --project unit packages/core/test/envelope.test.ts && npm run typecheck && npm run lint`
Expected: 12 tests PASS

- [ ] **Step 5: 커밋**

```bash
git add -A
git commit -m "feat(core): 출력 provenance 봉투 + taint 세션

조사한 13개 기존 구현 중 0개가 하는 일이다. 원격 명령의 출력은
외부인이 내용을 심을 수 있는 데이터인데(access.log, motd, docker logs)
아무 표식 없이 모델 컨텍스트로 들어간다.

닫는 마커의 호출별 nonce 는 본문에 심은 가짜 닫는 태그로 봉투를 조기
종료시키는 공격을 막는다. 모델이 봉투를 무시하거나 그럴듯한 여는 태그를
심는 것은 막지 못하며, 스펙 9-11 에 한계로 적혀 있다."
```

---

## Task 11: 파이프라인 — 단일 진입점

> **백로그**: [B-2](../backlog.md) execute 이후 예외 시 `audit.end` best-effort 정리 (Task 10과 짝). · [B-35](../backlog.md) MCP 응답 변환 지점이 계획 어디에도 없다 · [B-29](../backlog.md) `@sentinel-ssh/core` 매니페스트가 없는 엔트리를 주장한다 · [B-38](../backlog.md) `hosts.list()` 가 `identityFile` 을 반환한다 · [B-39](../backlog.md) **승인 화면 위생 (Task 6 에서 이관, 2026-08-13)** — 개행·ANSI·마크업으로 화면을 위조할 수 있다. 승인 렌더러가 실제로 생기는 곳이 여기다 · [B-33](../backlog.md) **승인 화면이 비밀을 평문으로 보여준다** — B-39 와 같은 자리다. `forMessage` 와 `repo-hygiene` 의 C0 집합이 이미 같은 위협을 본다(B-48). **정의를 세 군데로 갈라놓지 말 것**

모든 원격 작업이 여기를 통과한다. **`inventory.resolve()`를 호출하는 유일한 파일**이다.

**Files:**
- Create: `packages/core/src/pipeline.ts`, `packages/core/src/index.ts`
- Test: `packages/core/test/pipeline.test.ts`

**Interfaces:**
- Consumes: Task 2~10 전부
- Produces:
  - `type Approver = { request(req: ApprovalRequest): Promise<'accept' | 'decline'> }` — A단계에는 주입되지 않는다
  - `type StructuredResult` — 스펙 §6-5 필드 집합
  - `type PipelineDeps = { inventory; policy; adapter; audit; taint; approver?: Approver }`
  - `type PipelineResult = { structured: StructuredResult; text: string }`
  - `function runPipeline(deps, principal, hostRef, intent, signal): Promise<PipelineResult>`

> ⚠ **착수 전 결정 — MCP 응답 변환 지점이 계획 어디에도 없다 (B-35).** 스펙은 세 곳에서
> `structuredContent` · `isError` · `outputSchema` 를 규정하는데 **이 계획 전체에 그 세
> 식별자가 0회** 등장한다. 이 태스크는 `PipelineResult` 로 끝나고, Task 12 는 핸들러를
> "`runPipeline` 한 줄" 로 규정한다 — `{structured, text}` 를 MCP 응답으로 바꾸는 코드를
> 아무도 쓰지 않는다.
>
> 착수 전에 두 가지를 확정하고 이 자리에 적는다:
>
> 1. **어디서 변환하는가** — `core` 는 MCP 를 모른다는 §5-3 계약이 있으므로
>    `packages/mcp-server/src/register.ts` 의 `registerPipelineTool` 안이 자연스럽다.
>    `PipelineResult` → `{ structuredContent, content:[{type:'text', text}], isError }`.
> 2. **`StructuredResult` 의 필드가 몇 개인가** — 스펙 §6-5 는 12필드, §7-1 예시는 5필드다.
>    **스펙 내부가 갈려 있다.** 하나로 정하고 `outputSchema` 를 그 정의에서 파생시킨다.
>
> `isError` 는 특히 주의 — 스펙 §8 은 대부분의 실패를 `isError` 로 배정하는데, `exit ≠ 0`
> 은 **성공한 툴 호출**이다. 그 구분이 변환기 안에 있어야 하고, 지금은 그 변환기가 없다.

- [ ] **Step 1: 실패하는 테스트 작성**

`packages/core/test/pipeline.test.ts`:
```ts
import { describe, expect, it, vi } from 'vitest'
import { runPipeline } from '../src/pipeline.js'
import { parseConfig } from '../src/config/load.js'
import { createFileInventory } from '../src/inventory/file-inventory.js'
import { createPolicyEngine } from '../src/policy/engine.js'
import { createMemoryAuditSink, verifyChain } from '../src/audit/chain.js'
import { createTaintSession } from '../src/taint/session.js'
import { localPrincipal } from '../src/principal.js'
import { SentinelError } from '../src/errors.js'
import type { RawResult } from '../src/ssh/collect.js'
import type { SshAdapter } from '../src/ssh/exec.js'

const cfg = parseConfig({
  tenantId: 'local',
  hosts: [{ id: 'web1', hostname: 'h', user: 'u', auth: { kind: 'agent' } }],
  policy: { autoAllow: [{ argv0: 'df', args: [{ arg: '-h' }] }] },
})

const okResult: RawResult = {
  stdout: Buffer.from('DISK OK'),
  stderr: Buffer.alloc(0),
  bytesRawStdout: 7,
  bytesRawStderr: 0,
  truncated: false,
  exitCode: 0,
  exitSignal: null,
  coreDumped: false,
  timedOut: false,
}

function deps(over: Partial<Parameters<typeof runPipeline>[0]> = {}) {
  const exec = vi.fn<SshAdapter['exec']>().mockResolvedValue(okResult)
  const clock = () => new Date('2026-08-10T00:00:00Z')
  return {
    d: {
      inventory: createFileInventory(cfg),
      policy: createPolicyEngine(cfg),
      adapter: { exec } as SshAdapter,
      audit: createMemoryAuditSink(clock),
      taint: createTaintSession(),
      ...over,
    },
    exec,
  }
}

const p = localPrincipal('local')
const run = (d: ReturnType<typeof deps>['d'], intent: Parameters<typeof runPipeline>[3]) =>
  runPipeline(d, p, 'web1', intent, new AbortController().signal)

describe('허용 경로', () => {
  it('실행하고 봉투에 싸서 돌려준다', async () => {
    const { d, exec } = deps()
    const r = await run(d, { kind: 'exec', argv: ['df', '-h'] })
    expect(exec).toHaveBeenCalledOnce()
    expect(r.structured.decision).toBe('allow')
    expect(r.structured.exitCode).toBe(0)
    expect(r.structured.taintId).toBe('t1')
    expect(r.text).toContain('<untrusted-output')
    expect(r.text).toContain('DISK OK')
  })

  it('begin 과 end 를 모두 기록하고 체인이 온전하다', async () => {
    const { d } = deps()
    await run(d, { kind: 'exec', argv: ['df', '-h'] })
    const rows = d.audit.read('local')
    expect(rows.map((r) => r.type)).toEqual(['begin', 'end'])
    expect(verifyChain(rows)).toEqual({ ok: true })
  })

  it('감사에 기록되는 wireText 는 실제로 보낸 문자열이다', async () => {
    const { d, exec } = deps()
    await run(d, { kind: 'exec', argv: ['df', '-h'] })
    const begin = d.audit.read('local')[0] as { wireText: string }
    const sent = exec.mock.calls[0]?.[1]
    expect(begin.wireText).toBe("'df' '-h'")
    expect(sent?.wire.text).toBe(begin.wireText)
  })

  it('exit≠0 은 성공한 툴 호출이다', async () => {
    const { d } = deps()
    d.adapter = {
      exec: vi.fn().mockResolvedValue({ ...okResult, exitCode: 2 }),
    } as unknown as SshAdapter
    const r = await run(d, { kind: 'exec', argv: ['df', '-h'] })
    expect(r.structured.exitCode).toBe(2)
    expect(r.structured.auditIncomplete).toBe(false)
  })
})

describe('거부 경로 — 실행되지 않아야 한다', () => {
  it('A단계에는 Approver 가 없으므로 에스컬레이션은 DENY 다', async () => {
    const { d, exec } = deps()
    await expect(run(d, { kind: 'exec', argv: ['rm', '-rf', '/tmp/x'] })).rejects.toThrow(
      SentinelError,
    )
    expect(exec).not.toHaveBeenCalled()
  })

  it('shell 도 A단계에서는 DENY 다', async () => {
    const { d, exec } = deps()
    await expect(run(d, { kind: 'shell', script: 'df -h' })).rejects.toThrow(SentinelError)
    expect(exec).not.toHaveBeenCalled()
  })

  it('거부도 감사에 남는다', async () => {
    const { d } = deps()
    await run(d, { kind: 'exec', argv: ['rm'] }).catch(() => undefined)
    const rows = d.audit.read('local')
    expect(rows.some((r) => r.type === 'security')).toBe(true)
  })

  it('미등록 호스트는 실행 전에 막힌다', async () => {
    const { d, exec } = deps()
    await expect(
      runPipeline(d, p, 'nope', { kind: 'exec', argv: ['df', '-h'] }, new AbortController().signal),
    ).rejects.toThrow(SentinelError)
    expect(exec).not.toHaveBeenCalled()
  })

  it('audit.begin 이 실패하면 실행하지 않는다 — 무감사 실행 금지', async () => {
    const { d, exec } = deps()
    d.audit = {
      append: () => {
        throw new SentinelError('AUDIT_WRITE_FAILED', 'disk full')
      },
      read: () => [],
    }
    await expect(run(d, { kind: 'exec', argv: ['df', '-h'] })).rejects.toThrow(SentinelError)
    expect(exec).not.toHaveBeenCalled()
  })

  it('이미 abort 된 요청은 실행하지 않는다', async () => {
    const { d, exec } = deps()
    const ac = new AbortController()
    ac.abort()
    await expect(
      runPipeline(d, p, 'web1', { kind: 'exec', argv: ['df', '-h'] }, ac.signal),
    ).rejects.toThrow()
    expect(exec).not.toHaveBeenCalled()
  })
})

describe('audit.end 실패 — 원격은 이미 실행됐다', () => {
  it('결과를 돌려주되 auditIncomplete 를 세운다', async () => {
    const { d } = deps()
    let n = 0
    const inner = createMemoryAuditSink(() => new Date('2026-08-10T00:00:00Z'))
    d.audit = {
      append: (t, e) => {
        n += 1
        if (n === 2) throw new SentinelError('AUDIT_WRITE_FAILED', 'disk full')
        return inner.append(t, e)
      },
      read: (t) => inner.read(t),
    }
    const r = await run(d, { kind: 'exec', argv: ['df', '-h'] })
    expect(r.structured.auditIncomplete).toBe(true)
    expect(r.structured.exitCode).toBe(0)
  })
})

describe('truncate 와 taint 의 순서', () => {
  it('봉투의 바이트 수는 잘린 뒤 기준이다', async () => {
    const { d } = deps()
    d.adapter = {
      exec: vi.fn().mockResolvedValue({
        ...okResult,
        stdout: Buffer.from('12345'),
        bytesRawStdout: 1000,
        truncated: true,
      }),
    } as unknown as SshAdapter
    const r = await run(d, { kind: 'exec', argv: ['df', '-h'] })
    expect(r.text).toContain('bytes="5/1000"')
    expect(r.text).toContain('truncated="true"')
    expect(r.structured.bytesReturned).toBe(5)
    expect(r.structured.bytesRaw).toBe(1000)
  })
})
```

- [ ] **Step 2: 테스트가 실패하는지 확인**

Run: `npx vitest run --project unit packages/core/test/pipeline.test.ts`
Expected: FAIL — 모듈 없음

- [ ] **Step 3: 구현**

`packages/core/src/pipeline.ts`:
```ts
import type { AuditSink } from './audit/chain.js'
import { SentinelError } from './errors.js'
import type { HostInventory } from './inventory/types.js'
import { makeEnvelope } from './output/envelope.js'
import type { PolicyEngine } from './policy/engine.js'
import { vet, vetRecordOf } from './policy/vet.js'
import type { Principal } from './principal.js'
import type { RawResult } from './ssh/collect.js'
import type { SshAdapter } from './ssh/exec.js'
import type { TaintSession } from './taint/session.js'
import type { Intent } from './types.js'
import { assemble } from './wire/assemble.js'

export type ApprovalRequest = {
  readonly principal: Principal
  readonly hostId: string
  readonly wireText: string
  readonly reason: string
  readonly recentTaints: readonly { id: string; source: string }[]
}

/** B단계에서 주입된다. A단계에는 없고, 없으면 에스컬레이션이 DENY 로 귀결된다. */
export interface Approver {
  request(req: ApprovalRequest): Promise<'accept' | 'decline'>
}

export type StructuredResult = {
  readonly hostId: string
  readonly wireHash: string
  readonly decision: 'allow' | 'approved'
  readonly exitCode: number | null
  readonly exitSignal: string | null
  readonly coreDumped: boolean
  readonly truncated: boolean
  readonly bytesRaw: number
  readonly bytesReturned: number
  readonly taintId: string | null
  readonly timedOut: boolean
  readonly auditIncomplete: boolean
}

export type PipelineDeps = {
  readonly inventory: HostInventory
  readonly policy: PolicyEngine
  readonly adapter: SshAdapter
  readonly audit: AuditSink
  readonly taint: TaintSession
  readonly approver?: Approver
}

export type PipelineResult = { readonly structured: StructuredResult; readonly text: string }

/**
 * resolve → assemble → vet → approve → audit.begin → execute → taint → audit.end
 *
 * 이 파일이 `inventory.resolve()` 를 호출하는 **유일한 곳**이다 (메타테스트로 강제).
 * 레퍼런스 C1 은 정책용 해석기와 연결용 해석기가 따로 있어 결과가 갈린 결함이었다.
 */
export async function runPipeline(
  deps: PipelineDeps,
  principal: Principal,
  hostRef: string,
  intent: Intent,
  signal: AbortSignal,
): Promise<PipelineResult> {
  const securityEvent = (code: string, detail?: Record<string, unknown>): void => {
    // 아무것도 실행되지 않았으므로 기록 실패가 툴을 막지 않는다 (best-effort).
    try {
      deps.audit.append(principal.tenantId, {
        type: 'security',
        principalId: principal.id,
        tenantId: principal.tenantId,
        code,
        ...(detail === undefined ? {} : { detail }),
      })
    } catch {
      /* best-effort */
    }
  }

  const fail = (e: SentinelError): never => {
    securityEvent(e.code, e.detail)
    throw e
  }

  signal.throwIfAborted()

  // 1. resolve
  let host
  try {
    host = deps.inventory.resolve(principal, hostRef)
  } catch (e) {
    return fail(e as SentinelError)
  }
  if (host.config.shellFamily !== 'posix-sh') {
    return fail(
      new SentinelError('SHELL_FAMILY_UNSUPPORTED', `지원하지 않는 셸 계열: ${host.config.shellFamily}`),
    )
  }

  // 2. assemble — 여기서 나온 값이 이후 전 단계의 유일한 진실이다
  let op
  try {
    op = assemble(intent, host.config.shellFamily)
  } catch (e) {
    return fail(e as SentinelError)
  }

  signal.throwIfAborted()

  // 3. vet
  const decision = deps.policy.evaluate(principal, host, intent)
  let finalDecision: 'allow' | 'approved'

  if (decision.kind === 'denied') {
    return fail(new SentinelError('POLICY_DENIED', decision.reason))
  }
  if (decision.kind === 'allow') {
    finalDecision = 'allow'
  } else {
    // 4. approve
    if (deps.approver === undefined) {
      return fail(
        new SentinelError(
          'APPROVAL_UNAVAILABLE',
          `승인이 필요하지만 승인 경로가 없다: ${decision.reason}`,
        ),
      )
    }
    // ⚠ B-33 싱크 ①/② — `op.wire.text` 는 `env` 대입 접두를 포함한다. 여기서는 사람이
    // 보는 승인 화면과 모델 컨텍스트로, 아래 audit.begin 에서는 영구 저장 매체로 나간다.
    // **두 지점을 함께 고쳐야 한다** — 하나만 고치면 절반만 닫힌다. Task 9 참조.
    const answer = await deps.approver.request({
      principal,
      hostId: host.config.id,
      wireText: op.wire.text,
      reason: decision.reason,
      recentTaints: deps.taint.recent(3),
    })
    if (answer !== 'accept') {
      return fail(new SentinelError('APPROVAL_DENIED', '승인이 거부되었다'))
    }
    finalDecision = 'approved'
  }

  const vetted = vet(op, {
    principal,
    hostId: host.config.id,
    tenantId: host.tenantId,
    decision: finalDecision,
    policyEpoch: deps.policy.epoch,
    inventoryEpoch: host.inventoryEpoch,
  })

  signal.throwIfAborted()

  /**
   * 실행 직전 epoch 재확인. 슬라이스 1 은 핫리로드가 없어 항상 통과하지만,
   * 나중에 핫리로드를 붙일 때 vet↔execute 사이의 TOCTOU 가 **조용히** 생기지
   * 않게 지금 넣는다 (스펙 §5-1).
   */
  const rec = vetRecordOf(vetted)
  if (rec.policyEpoch !== deps.policy.epoch || rec.inventoryEpoch !== host.inventoryEpoch) {
    return fail(new SentinelError('EPOCH_MISMATCH', '검증 이후 정책 또는 인벤토리가 바뀌었다'))
  }

  // 5. audit.begin — 실패하면 실행하지 않는다 (보안 불변조건 1)
  //    ⚠ B-33 싱크 ② — 위 approve 와 짝이다. `redact` 는 이 문자열 안에 닿지 못한다.
  deps.audit.append(principal.tenantId, {
    type: 'begin',
    principalId: principal.id,
    tenantId: principal.tenantId,
    hostId: host.config.id,
    wireHash: op.hash,
    wireText: op.wire.text,
    decision: finalDecision,
    policyEpoch: deps.policy.epoch,
    inventoryEpoch: host.inventoryEpoch,
  })

  // 6. execute — 상한은 어댑터가 읽는 시점에 적용한다.
  //    툴 인자 timeoutMs 가 있으면 그것을, 없으면 호스트 기본값을 쓴다.
  const timeoutMs =
    intent.kind === 'exec' || intent.kind === 'shell'
      ? (intent.timeoutMs ?? host.config.defaultTimeoutMs)
      : host.config.defaultTimeoutMs
  /**
   * **6~8 은 통째로 try 안에 있다 (B-2 · 라운드19 R19-01).**
   *
   * 초판은 `try` 가 `audit.end` 한 블록만 감쌌다. 그러면 `adapter.exec` 자체가 던지거나
   * (연결 실패 · 인증 실패 · 호스트키 불일치 · `identityFile` 읽기 실패 · 세션 중단),
   * `makeEnvelope` 가 던지면(nonce 고갈) **감사에 `begin` 만 남는다.** 원격이 실행됐는지
   * 아닌지를 사후에 알 방법이 없다 — 불변조건 1 이 요구하는 것은 "실행 전 begin" 만이
   * 아니라 **모든 실행에 결말이 남는 것**이다.
   *
   * 호스트키 불일치와 연결 실패는 **드문 경로가 아니라 기대되는 경로**다. 즉 이 구멍은
   * 예외적 상황이 아니라 평소에 열린다.
   *
   * `finally` 가 아니라 `catch` 인 이유: 정상 경로의 `end` 는 실제 결과 필드를 실어야
   * 하고 실패 경로의 `end` 는 그것을 모른다. 두 레코드의 모양이 다르므로 분기한다.
   */
  let raw: RawResult
  let taintRef: { id: string }
  let text: string
  let auditIncomplete = false
  try {
    raw = await deps.adapter.exec(host, vetted, signal, { timeoutMs })

    // 7. taint — 잘린 바이트에 대해 발급한다.
    //    provenance source 는 **실행한 명령**이다. 어떤 파일이 읽혔는지는 서버가 알 수 없다
    //    (셸이 해석하므로). 승인 프롬프트에는 "이 명령을 실행한 뒤" 로 표시된다.
    //    ⚠ B-33 싱크 ③ — `op.wire.text` 는 env 대입 접두를 포함한다. 승인 화면과
    //    감사만 고쳐도 **여기로 비밀이 새고, taint 는 요청 경계를 넘어 지속한다**
    //    (`taint.recent(3)` 이 다음 요청의 승인 화면에 다시 실린다 — 라운드19 LK-5).
    //    세 싱크를 **함께** 고쳐야 한다.
    const body = Buffer.concat([raw.stdout, raw.stderr]).toString('utf8')
    taintRef = deps.taint.next(`${host.config.id}$ ${op.wire.text}`)
    text = makeEnvelope({
      hostId: host.config.id,
      wireHash: op.hash,
      taintId: taintRef.id,
      truncated: raw.truncated,
      bytesRaw: raw.bytesRawStdout + raw.bytesRawStderr,
      bytesReturned: raw.stdout.length + raw.stderr.length,
      body,
    })
  } catch (e) {
    // 실행됐을 수도, 안 됐을 수도 있다. **모른다는 사실 자체를 기록한다.**
    // best-effort 다 — 이 append 가 또 실패해도 원래 예외를 가리지 않는다.
    try {
      deps.audit.append(principal.tenantId, {
        type: 'end',
        wireHash: op.hash,
        exitCode: null,
        exitSignal: null,
        bytesRaw: 0,
        bytesReturned: 0,
        truncated: false,
        timedOut: false,
        taintId: null,
        auditIncomplete: true,
        error: e instanceof SentinelError ? e.code : 'UNKNOWN',
      })
    } catch (inner) {
      console.error(`[sentinel-ssh] 실행 실패 후 audit.end 도 실패했다: ${String(inner)}`)
    }
    throw e
  }

  // 8. audit.end — 원격은 이미 실행됐다. 실패해도 결과는 돌려주되 정직하게 표시한다.
  try {
    deps.audit.append(principal.tenantId, {
      type: 'end',
      wireHash: op.hash,
      exitCode: raw.exitCode,
      exitSignal: raw.exitSignal,
      bytesRaw: raw.bytesRawStdout + raw.bytesRawStderr,
      bytesReturned: raw.stdout.length + raw.stderr.length,
      truncated: raw.truncated,
      timedOut: raw.timedOut,
      taintId: taintRef.id,
    })
  } catch (e) {
    auditIncomplete = true
    console.error(`[sentinel-ssh] audit.end 실패 — 결과는 유효하나 증적이 불완전하다: ${String(e)}`)
  }

  return {
    structured: {
      hostId: host.config.id,
      wireHash: op.hash,
      decision: finalDecision,
      exitCode: raw.exitCode,
      exitSignal: raw.exitSignal,
      coreDumped: raw.coreDumped,
      truncated: raw.truncated,
      bytesRaw: raw.bytesRawStdout + raw.bytesRawStderr,
      bytesReturned: raw.stdout.length + raw.stderr.length,
      taintId: taintRef.id,
      timedOut: raw.timedOut,
      auditIncomplete,
    },
    text,
  }
}
```

`packages/core/src/index.ts`: 위 모듈들의 공개 재export. 스펙 §10-1 export 표면 규칙을 그대로 따른다:

| 대상 | index.ts |
|---|---|
| `runPipeline` · `createFileInventory` · `createPolicyEngine` · `createFileTrustStore` · `createFileAuditSink` · `createTaintSession` · `createSsh2Adapter` · `parseConfig` · `configPath` · `localPrincipal` · `SentinelError` | export |
| **`vet`** (브랜드 생성자) | **export 금지** |
| `Vetted` · `Intent` · `Operation` · `ResolvedHost` 등 | `export type` 만 |

`vet`을 export하면 `vet(evil, { decision: 'allow' })` + `adapter.exec` 로 정책·감사를 통째로 건너뛸 수 있다 — 어댑터를 숨기는 것이 아니라 **`Vetted` 값을 밖에서 만들 수 없게 하는 것**이 우회를 막는 지점이다. `pipeline.ts`는 같은 패키지이므로 상대 경로로 `vet`을 부른다.

이 규칙의 회귀 테스트를 여기서 함께 쓴다 (C단계 T4 메타테스트를 기다리지 않는다 — 그때까지 우회 경로가 열려 있게 된다):

```ts
it('index 는 vet 을 export 하지 않는다', async () => {
  const mod: Record<string, unknown> = await import('../src/index.js')
  expect(Object.keys(mod)).not.toContain('vet')
})
```

- [ ] **Step 4: 테스트 통과 확인**

Run: `npx vitest run --project unit packages/core/test/pipeline.test.ts && npm run check`
Expected: 14 tests PASS (파이프라인 13 + export 표면 1)

- [ ] **Step 5: 커밋**

```bash
git add -A
git commit -m "feat(core): 파이프라인 단일 진입점

resolve → assemble → vet → approve → audit.begin → execute → taint → audit.end

- inventory.resolve() 를 호출하는 유일한 파일이다 (C단계 메타테스트로 강제)
- audit.begin 실패 시 어댑터를 부르지 않는다 — 부정 단언으로 고정
- A단계는 approver 가 없어 에스컬레이션이 APPROVAL_UNAVAILABLE 로
  귀결된다. 판단은 파이프라인이 하고 정책 엔진은 그대로다
- audit.end 실패는 결과를 돌려주되 auditIncomplete 로 정직하게 표시한다
- 봉투의 바이트 수는 잘린 뒤 기준이다 (truncate → taint 순서)"
```

---

## Task 12: MCP 서버 배선

> **백로그**: [B-7](../backlog.md) `register.ts` ↔ `tools/*` 순환을 `tool-types.ts`로 선제 분리 · [B-11](../backlog.md) risky argv0 경고 / 설정 실패 `exit(1)` 스모크 테스트 · [B-12](../backlog.md) Windows 상태 파일 권한 경고를 여기에 붙일지 결정. · [B-19](../backlog.md) `no-restricted-properties` 는 stdout 오염의 일부만 막는다 · [B-24](../backlog.md) `timeoutMs` 에 상한이 없다 · [B-37](../backlog.md) 설정 오류 메시지가 값을 되싣고 길이 상한이 없다 · [B-41](../backlog.md) C1 구조 가드 열거 범위를 워크스페이스 전체로 넓힌다 · [B-36](../backlog.md) 툴 description 에 `env` 프로세스 목록 노출 경고

**Files:**
- Create: `packages/mcp-server/package.json`, `packages/mcp-server/tsconfig.json`
- Create: `packages/mcp-server/src/register.ts`, `src/tools/exec.ts`, `src/tools/list-hosts.ts`, `src/cli.ts`, `src/server.ts`
- Test: `packages/mcp-server/test/register.test.ts`

**Interfaces:**
- Consumes: `runPipeline`, `Intent`, `HostInventory`, `HostKeyStore` (core)
- Produces:
  - `type PolicyMeta = { mode: 'pipeline'; extract: (args: unknown) => Intent } | { mode: 'local-only' }`
  - `type ToolDef = { name: string; description: string; inputSchema: ZodRawShape; policy: PolicyMeta }`
    — **4필드다.** 초판은 여기에 `outputSchema` 와 `handler` 를 적었는데 Step 3 스니펫에는
    없었다(라운드19 P3-08). 출력 모양은 파이프라인 툴 전부가 같으므로 툴별 필드가 아니라
    **하나의 `PipelineOutputSchema`** 에서 파생시킨다. `handler` 는 `policy` 로부터
    `registerPipelineTool` 이 만든다 — 툴이 직접 들고 있으면 게이트를 우회할 자리가 생긴다.
  - `const PipelineOutputSchema: ZodRawShape` · `function toMcpResult(r): {…}` ·
    `function errorToMcpResult(e): {…}` — **`PipelineResult` → MCP 응답 변환의 실체**(B-35).
    `core` 는 MCP 를 모르므로(§5-3) 이 경계가 유일한 자리다.
  - `function registerPipelineTool(server, def, ctx): void` — 핸들러를 만들어 등록한다.
    `{ structuredContent, content:[{type:'text',text}], isError }`. `exit ≠ 0` 은
    `isError:false` 다 — 명령 실패는 정상 결과다(§8). `timedOut` 만 `isError:true`.

> **툴 description 에 `env` 경고를 넣는다 (B-36 · §9-18).** `env` 로 넘긴 값은 원격 셸에
> 따라 그 머신의 프로세스 목록에 노출된다(debian dash 에서 재현). **비밀을 `env` 로 넘기지
> 않는다** 를 description 본문에 적는다 — 모델이 읽는 유일한 계약 문서다.

> **버전 민감 — RED에서 확인할 것.** `@modelcontextprotocol/server@2.0.0`의 정확한
> `registerTool`/`serveStdio` 시그니처와 zod 4 연동은 문서 기준이며 실측하지 않았다.
> Step 2에서 실패 메시지를 보고 시그니처를 맞춘 뒤 진행한다. 어긋나면 **이 태스크만**
> 수정하면 된다 — `core`는 MCP를 모른다.

- [ ] **Step 1: 실패하는 테스트 작성**

`packages/mcp-server/test/register.test.ts`:
```ts
import { describe, expect, it } from 'vitest'
import { execTool } from '../src/tools/exec.js'
import { listHostsTool } from '../src/tools/list-hosts.js'
import { ALL_TOOLS } from '../src/register.js'

describe('툴 등록 계약', () => {
  it('모든 툴이 policy 메타를 갖는다 — 폐쇄 유니온', () => {
    for (const t of ALL_TOOLS) {
      expect(['pipeline', 'local-only']).toContain(t.policy.mode)
    }
  })

  it('원격 effect 툴은 pipeline 모드다', () => {
    expect(execTool.policy.mode).toBe('pipeline')
  })

  it('로컬 메타 툴은 local-only 다', () => {
    expect(listHostsTool.policy.mode).toBe('local-only')
  })

  it('A단계 MCP 툴 표면은 정확히 두 개다 — 툴 개수가 곧 공격 표면이다', () => {
    expect(ALL_TOOLS.map((t) => t.name).sort()).toEqual(['ssh_exec', 'ssh_list_hosts'])
  })

  it('호스트키 등록은 MCP 툴로 노출되지 않는다', () => {
    // A단계에는 elicitation 이 없어 사람에게 물을 경로가 없다. 모델이 자기
    // 자신에게 확인시키는 것은 확인이 아니므로 CLI 서브커맨드로만 제공한다.
    expect(ALL_TOOLS.some((t) => t.name.includes('host_key'))).toBe(false)
  })

  it('툴 이름은 언더스코어 규약을 따른다', () => {
    for (const t of ALL_TOOLS) {
      expect(t.name).toMatch(/^ssh_[a-z_]+$/)
    }
  })

  it('이름이 중복되지 않는다', () => {
    const names = ALL_TOOLS.map((t) => t.name)
    expect(new Set(names).size).toBe(names.length)
  })
})

describe('exec 툴의 extract', () => {
  it('argv 를 Intent 로 옮긴다', () => {
    if (execTool.policy.mode !== 'pipeline') throw new Error('unreachable')
    const intent = execTool.policy.extract({ host: 'web1', argv: ['df', '-h'] })
    expect(intent).toEqual({ kind: 'exec', argv: ['df', '-h'] })
  })

  it('cwd/env/timeoutMs 를 그대로 옮긴다', () => {
    if (execTool.policy.mode !== 'pipeline') throw new Error('unreachable')
    const intent = execTool.policy.extract({
      host: 'web1',
      argv: ['ls'],
      cwd: '/tmp',
      env: { A: '1' },
      timeoutMs: 5000,
    })
    expect(intent).toEqual({ kind: 'exec', argv: ['ls'], cwd: '/tmp', env: { A: '1' }, timeoutMs: 5000 })
  })

  it('없는 필드는 undefined 로 남기지 않는다 — exactOptionalPropertyTypes', () => {
    if (execTool.policy.mode !== 'pipeline') throw new Error('unreachable')
    const intent = execTool.policy.extract({ host: 'web1', argv: ['ls'] })
    expect(Object.keys(intent)).toEqual(['kind', 'argv'])
  })
})
```

- [ ] **Step 2: 테스트가 실패하는지 확인 + SDK 시그니처 실측**

```bash
npm install -w @sentinel-ssh/mcp-server @modelcontextprotocol/server@^2.0.0 zod@^4.2.0
npx vitest run --project unit packages/mcp-server/test/register.test.ts
```
Expected: FAIL — 모듈 없음. 이어서 `node -e "import('@modelcontextprotocol/server').then(m => console.error(Object.keys(m)))"` 로 실제 export를 확인하고 Step 3의 배선을 맞춘다.

- [ ] **Step 3: 툴 정의 구현**

`packages/mcp-server/src/register.ts`:
```ts
import { z } from 'zod'
import type { Intent } from '@sentinel-ssh/core'

/**
 * 폐쇄 유니온. `'none'` / `'skip'` 같은 탈출구가 없다 — 레퍼런스는 게이트 호출을
 * 규율에 맡겼고 ssh_db_query 에서 그 호출이 통째로 빠져 비게이트 RCE 가 됐다.
 */
export type PolicyMeta =
  | { readonly mode: 'pipeline'; readonly extract: (args: unknown) => Intent }
  | { readonly mode: 'local-only' }

export type ToolDef = {
  readonly name: string
  readonly description: string
  readonly inputSchema: z.ZodRawShape
  readonly policy: PolicyMeta
}

export const ALL_TOOLS: readonly ToolDef[] = []  // Step 4에서 채운다

/**
 * **B-35 — `PipelineResult` → MCP 응답 변환. 이 함수가 그 "어디에도 없던" 변환 지점이다.**
 *
 * 라운드19 P3-08 이 실측했다: 계획의 Interfaces 는 `ToolDef` 를 6필드(`outputSchema` ·
 * `handler` 포함)로 선언하는데 실제 스니펫은 4필드였고, `isError` 를 세우는 코드는
 * **산문에만** 있었다. 스펙 §6-5(12필드)와 §7-1 예시(5필드)도 갈려 있다.
 *
 * `outputSchema` 를 `ToolDef` 에 두지 않는 이유: 파이프라인 툴의 출력 모양은 **전부 같다**
 * (`PipelineResult`). 툴마다 다른 것은 입력뿐이다. 툴별 필드를 두면 12필드 스펙과
 * 5필드 예시가 갈린 것과 같은 이원화가 다시 생긴다 — 하나로 파생시킨다.
 *
 * **`isError` 규칙 (스펙 §8).** 헷갈리기 쉬운 자리라 표로 고정한다:
 *
 * | 상황 | isError | 이유 |
 * |---|---|---|
 * | `exitCode !== 0` | **false** | 명령 실패는 **정상 결과**다. `grep` 이 못 찾은 것은 오류가 아니다 |
 * | `timedOut` | **true** | 결과가 불완전하다 — 모델이 성공으로 읽으면 안 된다 |
 * | 연결·호스트키·정책 거부 (예외) | **true** | 아래 catch 에서 만든다 |
 * | `auditIncomplete` | false | 결과 자체는 유효하다. 구조화 필드로만 알린다 |
 */
export const PipelineOutputSchema = {
  hostId: z.string(),
  wireHash: z.string(),
  decision: z.string(),
  exitCode: z.number().nullable(),
  exitSignal: z.string().nullable(),
  coreDumped: z.boolean(),
  truncated: z.boolean(),
  bytesRaw: z.number(),
  bytesReturned: z.number(),
  taintId: z.string().nullable(),
  timedOut: z.boolean(),
  auditIncomplete: z.boolean(),
}

export function toMcpResult(r: PipelineResult): {
  structuredContent: PipelineResult['structured']
  content: { type: 'text'; text: string }[]
  isError: boolean
} {
  return {
    structuredContent: r.structured,
    content: [{ type: 'text', text: r.text }],
    isError: r.structured.timedOut,
  }
}

/** 예외 → MCP 오류 응답. 코드가 없는 예외는 감사·라우팅이 깨지므로 그대로 드러낸다. */
export function errorToMcpResult(e: unknown): {
  content: { type: 'text'; text: string }[]
  isError: true
} {
  const code = e instanceof SentinelError ? e.code : 'UNKNOWN'
  return { content: [{ type: 'text', text: `[${code}] ${String(e)}` }], isError: true }
}
```

`packages/mcp-server/src/tools/exec.ts`:
```ts
import { z } from 'zod'
import type { Intent } from '@sentinel-ssh/core'
import type { ToolDef } from '../register.js'

export const execTool: ToolDef = {
  name: 'ssh_exec',
  description:
    '원격 호스트에서 명령을 실행한다. argv 배열로 받으며 셸 메타문자는 해석되지 않는다. ' +
    'allowlist 에 등재된 명령만 승인 없이 실행된다. ' +
    // B-36 · 스펙 §9-18. description 은 **모델이 읽는 유일한 계약 문서**다.
    // 지시문이 계획 산문에만 있으면 복사되는 코드에는 안 들어간다(라운드19 R19-03).
    'env 로 넘긴 값은 원격 셸에 따라 그 머신의 프로세스 목록(ps · /proc)에 노출된다 ' +
    '(debian dash 에서 재현). 비밀번호·토큰·키를 env 로 넘기지 마라.',
  inputSchema: {
    host: z.string().describe('설정에 등재된 호스트 id (정확 일치)'),
    argv: z.array(z.string()).min(1).describe('실행할 명령. 각 원소가 하나의 인자가 된다'),
    cwd: z.string().optional().describe('작업 디렉터리. 지정하면 항상 승인이 필요하다'),
    env: z.record(z.string(), z.string()).optional().describe('환경변수. 지정하면 항상 승인이 필요하다. 비밀을 넣지 마라 — 원격 프로세스 목록에 노출된다'),
    // B-24 · 라운드19 P3-07. 상한이 없으면 두 가지가 깨진다.
    //  (1) `timeoutMs` 는 해시 밖이므로 승인된 grant 를 임의 timeout 으로 재생할 수 있고,
    //      채널을 오래 붙잡는 것 자체가 자원이다.
    //  (2) **32비트를 넘기면 Node `setTimeout` 이 즉시 발화한다** — 실측: zod 는
    //      2147483648 을 통과시키고 setTimeout 은 TimeoutOverflowWarning 과 함께 1ms 로
    //      접는다. 그러면 **모든 명령이 1ms 만에 timedOut** 이 된다. 거대한 값을 넣으면
    //      타임아웃이 길어지는 게 아니라 사라진다 — 정반대로 동작한다.
    // 상한은 호스트 기본값이 이미 쓰는 MAX_TIMEOUT_MS(클라이언트 idle − 60초)와 같다.
    timeoutMs: z.number().int().min(1_000).max(1_740_000).optional()
      .describe('실행 상한(ms). 1,000 ~ 1,740,000'),
  },
  policy: {
    mode: 'pipeline',
    extract: (args: unknown): Intent => {
      const a = args as {
        argv: string[]
        cwd?: string
        env?: Record<string, string>
        timeoutMs?: number
      }
      return {
        kind: 'exec',
        argv: a.argv,
        ...(a.cwd === undefined ? {} : { cwd: a.cwd }),
        ...(a.env === undefined ? {} : { env: a.env }),
        ...(a.timeoutMs === undefined ? {} : { timeoutMs: a.timeoutMs }),
      }
    },
  },
}
```

`packages/mcp-server/src/tools/list-hosts.ts` — `mode: 'local-only'`. 반환은 `id`/`hostname`/`port`/`user`/`auth.kind`/`trust: 'ok' | 'missing'`만. **비밀은 절대 싣지 않는다.**

`packages/mcp-server/src/cli.ts` — **MCP 툴이 아니라 CLI 서브커맨드**다 (`sentinel-ssh trust add|list|remove`). 대상 호스트에 연결해 제시된 키를 받고 **`hostname:port` · 키 타입 · SHA-256 지문**을 stderr에 출력한 뒤, **stdin에서 `y`를 받아야** 신뢰 저장소에 저장한다. 기존 엔트리와 다른 키면 두 지문을 나란히 보여주고 `--replace` 를 요구한다. TTY가 아니면(파이프 입력) **거부한다** — `echo y | sentinel-ssh trust add` 를 막는다. PTY를 씌운 자동화는 통과하며(스펙 §9-16) 그건 운영자가 자기 통제를 끄는 경우다.

- [ ] **Step 4: `ALL_TOOLS` 채우고 서버 부팅 배선**

`packages/mcp-server/src/register.ts` 하단:
```ts
import { execTool } from './tools/exec.js'
import { listHostsTool } from './tools/list-hosts.js'

export const ALL_TOOLS: readonly ToolDef[] = [execTool, listHostsTool]
```

`packages/mcp-server/src/server.ts`는 다음만 한다:
1. `configPath(process.env, os.homedir())` → 읽기 → `parseConfig` — **실패 시 `console.error` 후 `process.exit(1)`**
2. `riskyArgv0Warnings(cfg.policy.autoAllow)`를 `console.error`로 출력
3. `createFileInventory` / `createPolicyEngine` / `createFileTrustStore` / `createFileAuditSink` / `createTaintSession` / `createSsh2Adapter` 조립
4. `localPrincipal(cfg.tenantId)` 생성 — **툴 인자에서 principal 을 받지 않는다**
5. 각 `ToolDef`를 SDK에 등록. `mode: 'pipeline'`이면 핸들러는 아래 **세 줄**이다 — 핸들러는 `SshAdapter`를 주입받지 못한다(DI 경계).

   ```ts
   try {
     return toMcpResult(await runPipeline(deps, principal, args.host, def.policy.extract(args), ctx.signal))
   } catch (e) {
     return errorToMcpResult(e)   // ← 이것이 없으면 SDK 가 예외를 자기 형식으로 감싸
   }                              //    코드가 사라지고 감사·라우팅이 갈린다 (B-35)
   ```

   초판은 이것을 "`runPipeline` **한 줄**" 로 규정했다. 그 서술이 **변환 지점을 없앤 원인**이다
   (라운드19 P3-08) — 한 줄이면 `structuredContent` 도 `isError` 도 만들 자리가 없다.
6. `serveStdio`

- [ ] **Step 5: 테스트 통과 + 타입체크**

Run: `npx vitest run --project unit packages/mcp-server/test/register.test.ts && npm run check`
Expected: 8 tests PASS

- [ ] **Step 6: 커밋**

```bash
git add -A
git commit -m "feat(mcp-server): 툴 배선 — 폐쇄 유니온 policy 메타

핸들러는 runPipeline 한 줄이며 SshAdapter 를 주입받지 못한다(DI 경계).
policy 메타는 pipeline | local-only 폐쇄 유니온이라 'none' 탈출구가 없다.
레퍼런스는 게이트 호출을 규율에 맡겼고 ssh_db_query 에서 그 호출이
통째로 빠져 비게이트 무감사 RCE 가 됐다.

principal 은 전송 어댑터가 만들고 툴 인자로 받지 않는다."
```

---

## Task 13: Docker 통합 테스트 (T1 · T1b · T2 · T5)

> **백로그**: [B-8](../backlog.md) T5 "다른 키 타입 협상" 케이스 · [B-9](../backlog.md) 코퍼스 공백(NFC/NFD · 4096 경계 · 빈 문자열 · `AcceptEnv` 매트릭스). · [B-18](../backlog.md) **유닛은 셸이 실제로 무엇을 복원하는지 증명하지 못한다 — T1 이 닫는 유일한 항목이며, 그 안에 라운드7 치명(최상위 `||` 결합)과 `CDPATH` 회귀 가드 체크박스 2건이 들어 있다** · [B-20](../backlog.md) `.dockerignore` 가 `packages/` 를 제외한다 · [B-21](../backlog.md) `CDPATH` 매트릭스를 하네스에 넣는다 · [B-22](../backlog.md) `tsconfig.test.json` 이 `test/integration`·`test/docker` 를 안 덮는다 · [B-25](../backlog.md) 픽스처 SSH 개인키가 `.gitignore` 에 없다

> **B-18 이 이 줄에 없었다 (라운드19 TR-3, 확정).** 저장소 전체에서 계획 안의 B-18 히트는
> Task 1 Step 5 각주 한 곳뿐이었고, 그 태스크는 `[x]` 로 닫혀 있어 아무도 다시 읽지 않는다.
> GOVERNANCE §5-2 는 **포인터 줄을 백로그 상태 갱신의 유일한 경로**로 정의하므로, 포인터가
> 없는 항목은 그 기계에 진입할 방법이 자체가 없다 — `PLANNED` 인 채로 증발 중이었다.

인용기가 보안 경계이므로(스펙 §4-1), **실제 sshd 왕복**으로 증명한다. 유닛 테스트만으로는 "우리가 만든 문자열"만 검증하고 "셸이 복원한 argv"는 검증하지 못한다.

**Files:**
- Create: `test/docker/Dockerfile.sshd`, `test/docker/harness.ts`
- Test: `test/integration/quote-roundtrip.test.ts`, `test/integration/wire-snapshot.test.ts`, `test/integration/host-key.test.ts`

**Interfaces:**
- Consumes: Task 1~12 전부
- Produces: `function startSshd(opts: { shell: 'dash' | 'bash' | 'ash' }): Promise<{ host, port, hostKeyBlob, stop() }>`

- [ ] **Step 1: sshd 하네스 작성**

`test/docker/Dockerfile.sshd`:
```dockerfile
FROM alpine:3.21
RUN apk add --no-cache openssh-server dash bash \
 && ssh-keygen -A \
 && adduser -D -s /bin/dash tester \
 && passwd -u tester \
 && mkdir -p /home/tester/.ssh && chmod 700 /home/tester/.ssh
COPY test_key.pub /home/tester/.ssh/authorized_keys
RUN chown -R tester:tester /home/tester/.ssh && chmod 600 /home/tester/.ssh/authorized_keys
EXPOSE 22
CMD ["/usr/sbin/sshd", "-D", "-e"]
```

`test/docker/harness.ts`는 `docker run -p 0:22`로 컨테이너를 띄우고 `docker port`로 할당 포트를 읽는다. 로그인 셸은 `docker exec ... sed -i 's#/bin/dash#/bin/<shell>#' /etc/passwd`로 바꾼다. `stop()`은 컨테이너를 제거한다.

**호스트키 blob 획득** — `.pub` 파일은 `<algo> <base64> <comment>` 형식이고, **가운데 base64가 곧 와이어 blob**이다:

```ts
const pub = await dockerExec(id, 'cat', '/etc/ssh/ssh_host_ed25519_key.pub')
const hostKeyBlob = Buffer.from(pub.trim().split(/\s+/)[1] as string, 'base64')
// 이 blob 이 hostVerifier 가 받는 바이트와 같다 → 신뢰 저장소에 그대로 넣는다
```

키 회전 테스트는 `docker exec ... sh -c 'rm -f /etc/ssh/ssh_host_* && ssh-keygen -A' && docker restart`로 만든다.

- [ ] **Step 2: T1 — 인용기 왕복 퍼즈**

`test/integration/quote-roundtrip.test.ts`:
```ts
import { describe, expect, it } from 'vitest'

// ⚠ 포맷 문자열은 **네 글자** `% s \ 0` 이지 NUL 바이트가 아니다.
//   JS 소스에 '%s\0' 이라고 쓰면 실제 NUL 이 들어가 assemble 이 UNQUOTABLE_ARG 로
//   거부한다(Task 1·2). printf 가 해석할 백슬래시-제로여야 한다.
const PRINTF_FMT = '%s\\0'

// 각 셸에 대해:
//   argv = ['printf', PRINTF_FMT, ...corpus]
//   → assemble → 실제 sshd 로 exec
//   → stdout 을 NUL(0x00) 로 split → corpus 와 바이트 동일한가
//   (assemble 이 NUL 을 거부하는 것은 이 테스트가 아니라 Task 2 단위 테스트가 본다)
//
// 코퍼스 (필수):
//   "a'b'c", "'", "''", "$(id)", "`id`", "a; reboot", "a | b", "*", "~",
//   "a\nb", "a\tb", "  spaced  ", "한글", "\\", "\"quoted\"", "x".repeat(3000),
//   "--", "-rf", "", "\0 은 별도 — assemble 이 거부하는지"
```
셸 매트릭스 `dash` / `bash` / `ash` 각각에 대해 전체 코퍼스를 돌린다.

**T1b** — 같은 파일에서 `cwd`·`env`가 붙은 wire도 왕복시킨다. argv-only 왕복은 `cd --`/대입 접두 조립 버그(레퍼런스 C2 재현)를 잡지 못한다.

- [ ] **Step 3: T2 — 최종 와이어 스냅샷**

`test/integration/wire-snapshot.test.ts`. 프로덕션 코드에 훅을 넣지 않는다 — 테스트가 `SshAdapter`를 **데코레이터로 감싸** 실제로 보낸 문자열을 기록한다:

```ts
function recordingAdapter(inner: SshAdapter): { adapter: SshAdapter; sent: string[] } {
  const sent: string[] = []
  return {
    sent,
    adapter: {
      exec: (host, vetted, signal, opts) => {
        sent.push(vetted.wire.text)   // ssh2 에 넘어가는 바로 그 바이트
        return inner.exec(host, vetted, signal, opts)
      },
    },
  }
}
```

각 툴 호출 후 `sent` 를 스냅샷으로 고정한다. 레퍼런스가 "정책이 본 것 ≠ 실행된 것"으로 무너진 클래스의 회귀 가드다.

- [ ] **Step 4: T5 — 호스트키**

`test/integration/host-key.test.ts`:
- 신뢰 저장소가 빈 상태로 실행 → `HOST_KEY_UNKNOWN`, **명령이 실행되지 않았음**을 원격 부작용 부재로 확인
- 등록 후 실행 → 성공
- 컨테이너 호스트키를 재생성(`ssh-keygen -A -f`) 후 재실행 → `HOST_KEY_MISMATCH`, 자동 갱신 없음
- 같은 컨테이너를 다른 포트로 노출 → 별개 엔트리이므로 다시 `HOST_KEY_UNKNOWN`

- [ ] **Step 5: 통합 테스트 실행**

Run: `npm run test:integration`
Expected: 전 셸 매트릭스 PASS. Docker가 없으면 이 프로젝트만 스킵되고 `npm test`(unit)는 영향받지 않는다.

- [ ] **Step 6: 커밋**

```bash
git add -A
git commit -m "test: Docker sshd 통합 — 인용기 왕복·와이어 스냅샷·호스트키

인용기가 보안 경계이므로 실제 sshd 왕복으로 증명한다. 유닛 테스트는
'우리가 만든 문자열'만 검증하고 '셸이 복원한 argv'는 검증하지 못한다.

- T1: printf '%s\\0' 왕복으로 인자 경계 보존을 dash/bash/ash 에서 확인
- T1b: cwd/env 접두가 붙은 wire 도 왕복 (C2 재현 방지)
- T2: 실제로 보낸 문자열 스냅샷
- T5: 미등록/변경/포트분리 호스트키 하드 실패"
```

---

## A단계 완료 게이트

Task 13까지 끝나면 GOVERNANCE §5-3을 적용한다:

- [ ] 모든 태스크 DoD 충족
- [ ] `npm run check` 전체 통과
- [ ] `npm run test:integration` 통과 (셸 3종)
- [ ] **수동 검증 노트 작성 및 커밋** — `docs/superpowers/phase-notes/2026-XX-XX-phase-a.md` (GOVERNANCE §6-2 템플릿, stdout 청정 확인 필수)
- [ ] **Grok 적대 검증 라운드** — 대상은 이번엔 **구현 코드와 테스트**다. 핵심 질문: *"테스트 오라클이 구현의 실수를 그대로 고정하고 있지 않은가"*
- [ ] 치명 0건
- [ ] 스펙 §9 알려진 한계가 현재 코드 기준으로 정확한지 재확인
- [ ] B단계 계획 작성 (A가 만든 실제 시그니처 위에서)

**A단계 산출물의 정직한 설명**: allowlist에 등재된 명령만 실행되고, 그 외에는 거부되며, 호스트키가 실제로 검증되고, 모든 실행이 변조 탐지 가능한 감사 체인에 남고, 모든 출력이 신뢰 불가로 봉인되는 MCP 서버. **승인은 아직 없다** — B단계다.
