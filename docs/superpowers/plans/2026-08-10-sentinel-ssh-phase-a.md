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

> ⚠ **이 표는 순서를 지시하지 않는다 (B-78, 사용자 결정 2026-09-03).**
>
> 초판은 A0 에 "1~6, **9**(메모리 싱크), **11**(가짜 어댑터)" 를 넣어 9·11 을 7 보다 먼저
> 요구했다. 그런데 `wbs-status.test.ts` 의 유도는 **"착지하지 않은 최소 번호"** 라 7 을
> 가리킨다 — **두 문서가 다음 걸음을 다르게 말하고 있었다.** 라운드19 PG-2 는 그보다 앞서
> A0 의 의존이 성립하지 않는다고 지적했다(9·11 은 7~8 의 시그니처 위에 선다).
>
> **진실원은 기계 유도다.** 순서는 `계획 ∩ 파일시스템` 이 정하고, 이 표는 **무엇을 손에
> 쥐는가**만 말한다. 그래서 아래 태스크 칸은 "그 시점까지 착지해 있는 범위" 로 읽는다.

| 서브 | 그 시점까지 착지한 범위 | 손에 쥐는 것 |
|---|---|---|
| **A0** | 1~6 | allowlist·vet·설정 게이트가 단위로 증명된다. 원격 접속 0. `npm run check` 초록 |
| **A1** | 7~12 | Claude Code에 붙여 `ssh_exec df -h` 가 봉투와 함께 돌아온다. allowlist 밖은 DENY + 감사. 미등록 키는 하드 실패 |
| **A2** | 13 + 수동 검증 노트 + 구현 대상 Grok 라운드 | 인용기 왕복·와이어 스냅샷·호스트키 회귀가 고정된다. **여기서 A 완료 선언** |

감사 체인(9)과 파이프라인(11)을 가짜 싱크·가짜 어댑터로 먼저 세우고 싶다면 그것은
**태스크 순서가 아니라 그 태스크 안의 단계**다 — Task 9·11 의 Step 1 이 이미 그 모양이다.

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

> ## ⚠ Task 1~6 은 착지했다 — 실물 코드가 진실원이다
>
> 아래 여섯 절은 **제목 · 백로그 포인터 · 실물 파일 목록**만 남긴 스텁이다.
> 계획 당시의 스니펫 2,139행은
> [archive/2026-08-10-phase-a-tasks-1-6-as-planned.md](archive/2026-08-10-phase-a-tasks-1-6-as-planned.md)
> 로 분리했다 — **착지 이후 반영된 수정을 담고 있지 않으므로 복사하지 마라.**
> 경고를 붙여 두어도 복사는 일어난다는 것을 이 저장소가 두 번 겪었다(5축 M-4 · 라운드7).

## Task 1: 저장소 부트스트랩 + POSIX 인용기

> **백로그**: [B-10](../backlog.md) `.dockerignore` 생성 — 태스크를 닫기 전에 백로그 상태를 갱신한다.

**실물:**
- `packages/core/src/errors.ts`
- `packages/core/src/wire/quote.ts`
- `packages/core/test/quote.test.ts`

---

## Task 2: assemble — Intent → Operation

**실물:**
- `packages/core/src/types.ts`
- `packages/core/src/wire/assemble.ts`
- `packages/core/test/assemble.test.ts`
- `packages/core/test/helpers/shell-split.ts`

---

## Task 3: 설정 스키마 · 단일 소스 로더 · epoch

> **백로그**: [B-12](../backlog.md) Windows 상태 파일 권한 경고 — `configPath()` 옆에 `warnIfWorldReadable(path)`를 두고 서버·CLI 양쪽이 부른다 (스펙 §6-3 · §9-8).

**실물:**
- `packages/core/src/config/schema.ts`
- `packages/core/src/config/load.ts`
- `packages/core/src/config/permissions.ts`
- `packages/core/test/config.test.ts`
- `packages/core/test/permissions.test.ts`

---

## Task 4: HostInventory + resolve (C1 대응)

**실물:**
- `packages/core/src/principal.ts`
- `packages/core/src/inventory/types.ts`
- `packages/core/src/inventory/file-inventory.ts`
- `packages/core/test/inventory.test.ts`
- `packages/core/test/resolver-singleton.test.ts`

---

## Task 5: allowlist 매칭 엔진

> **백로그**: [B-6](../backlog.md) ReDoS — **연기는 2026-08-13 에 철회됐다.** 중첩 수량자 부팅 거부(`nestedQuantifierIssue`)와 완화 2건이 이미 착지했으므로 **이 태스크가 할 일은 없다.** 다만 매칭 코드를 쓸 때 **잔여(교대 중복 `(a|aa)+`, 실측상 지수)** 를 안다는 전제로 쓴다 — 부팅을 통과한 패턴이 안전하다는 뜻이 아니다. · [B-42](../backlog.md) 역포인터만 있고 본문 배선이 없는 **24건** 중 이 태스크 몫 · [B-43](../backlog.md) **종결(2026-08-13)** — `compiled` 인자를 지웠다. `schema.ts` 의 부팅 컴파일이 유일한 방어다 · [B-32](../backlog.md) `argPattern` 계약 — bare 선컴파일 → `^(?:p)$` · [B-34](../backlog.md) 4096 초과는 거부가 아니라 에스컬레이션

**실물:**
- `packages/core/src/policy/rules.ts`
- `packages/core/src/policy/allowlist.ts`
- `packages/core/test/allowlist.test.ts`

---

## Task 6: 정책 엔진 + `Vetted` 이중 경계

> **백로그**: [B-5](../backlog.md) **DONE(2026-08-13)** — 테넌트 가드가 engine.ts:41 에 착지, 테스트 2건. · [B-39](../backlog.md) 승인 화면 위생 — **소유가 Task 11 로 옮겨졌다.** Task 6 에는 승인 화면을 그리는 코드가 없다 · [B-33](../backlog.md) 승인 화면이 비밀을 보여준다 — **Task 11 에서 B-39 와 함께.** 같은 자리다 · [B-42](../backlog.md) **DONE** — 열거된 미배선 인스턴스는 전부 닫혔다

**실물:**
- `packages/core/src/policy/vet.ts`
- `packages/core/src/policy/engine.ts`
- `packages/core/test/vet.test.ts`

---

## Task 7: 자체 신뢰 저장소 + `hostVerifier`

> **백로그**: [B-4](../backlog.md) 신뢰 저장소 원자적 쓰기(tmp+rename) — 쓰기 중 죽으면 등록 키가 통째로 사라진다. · [B-27](../backlog.md) 상태 파일 경로를 만드는 쪽도 방어한다 (Task 9 와 짝) · [B-66](../backlog.md) `tenantId` 대소문자 폴딩이 상태 파일을 공유시킨다 · [B-67](../backlog.md) 착지하면 README 두 벌의 "`fs` 호출 0" 주장이 거짓이 된다

### 착수 전에 알고 있어야 하는 것

**차단 사항은 없다.** 라운드19가 낸 4건은 전부 해소됐고(B-6 재판정 · `test:integration`
fail-closed · 계획 스니펫 24곳 배선 · Task 5 체크리스트), 백로그 상태도 2026-08-13에
전수 정리했다.

아래 스니펫에는 **B-4**(tmp+rename 원자 교체) · **B-27**(경로 방어) ·
**P2-05**(`get()` 이 던져도 `hostVerifier` 는 안 던진다)가 **이미 배선돼 있다** —
그 셋을 다시 유도할 필요가 없다는 뜻이다.

> ⚠ **스니펫은 전사(轉寫) 대상이지 복사 대상이 아니다.** 계획 블록을 그대로 파일로
> 만들면 `tsc` 가 미import 심볼로 죽는다(실측: TS2304 5건). 그중 `forMessage` 는
> `inventory/file-inventory.ts` 의 **모듈 private** 라 import 자체가 불가능하고,
> export 로 올릴지 공용 모듈로 뺄지는 백로그 **B-39**(승인 화면 위생)가 가진 살아 있는
> 결정이다 — "정의를 세 군데로 갈라놓지 말 것". 착수를 막지는 않는다
> (`npm run check` 가 즉시 문다. 조용히 열리는 경로가 아니다).

Task 7 은 **사전 Grok 이 필수인 셋 중 하나**다 — 신뢰 저장소가 보안 경계이기 때문이다.
단계별 통과조건은 `docs/superpowers/WORKFLOW.md` 가 갖는다.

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

> **백로그**: [B-1](../backlog.md) UTF-8 경계 절단 — 바이트 상한이 멀티바이트 문자를 반으로 자른다. · [B-23](../backlog.md) lint 에 타입 인지 룰이 하나도 없다 · [B-45](../backlog.md) **maxOutputBytes 가 스트림당 적용돼 총 예산이 2배** — Cap 둘이 하나의 Budget 을 나눠 쓴다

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

> **백로그**: [B-3](../backlog.md) read-all + append (O(n²) · `mode` 미적용 · 체인 분기) — begin은 실행 전 경로라 성능 실패가 실행 거부로 증폭된다. · [B-33](../backlog.md) `env` 비밀이 `wireText` 로 감사에 평문 착지 — **이 태스크의 핵심 결함** · [B-27](../backlog.md) 상태 파일 경로 방어 (Task 7 과 짝) · [B-46](../backlog.md) **verifyChain 이 제품 코드에서 호출되지 않고 체인에 앵커가 없다** — 꼬리 절단·전체 삭제가 초록 통과 · [B-47](../backlog.md) **감사 파일 한 줄 손상이 전 이력을 지우고 체인을 조용히 리셋한다** — read() 는 ENOENT 만 빈 체인으로 본다 · [B-66](../backlog.md) `tenantId` 대소문자 폴딩 (Task 7 과 짝)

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

> **백로그**: [B-2](../backlog.md) execute 이후 예외 시 `audit.end` best-effort 정리 (Task 10과 짝). · [B-35](../backlog.md) MCP 응답 변환 지점이 계획 어디에도 없다 · [B-29](../backlog.md) `@sentinel-ssh/core` 매니페스트가 없는 엔트리를 주장한다 · [B-38](../backlog.md) `hosts.list()` 가 `identityFile` 을 반환한다 · [B-39](../backlog.md) **승인 화면 위생 (Task 6 에서 이관, 2026-08-13)** — 개행·ANSI·마크업으로 화면을 위조할 수 있다. 승인 렌더러가 실제로 생기는 곳이 여기다 · [B-33](../backlog.md) **승인 화면이 비밀을 평문으로 보여준다** — B-39 와 같은 자리다. `forMessage` 와 `repo-hygiene` 의 C0 집합이 이미 같은 위협을 본다(B-48). **정의를 세 군데로 갈라놓지 말 것** · [B-72](../backlog.md) File Structure 트리가 `src/index.ts` 를 빠뜨렸다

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

> **백로그**: [B-7](../backlog.md) `register.ts` ↔ `tools/*` 순환을 `tool-types.ts`로 선제 분리 · [B-11](../backlog.md) risky argv0 경고 / 설정 실패 `exit(1)` 스모크 테스트 · [B-12](../backlog.md) Windows 상태 파일 권한 경고를 여기에 붙일지 결정. · [B-19](../backlog.md) `no-restricted-properties` 는 stdout 오염의 일부만 막는다 · [B-24](../backlog.md) `timeoutMs` 에 상한이 없다 · [B-37](../backlog.md) 설정 오류 메시지가 값을 되싣고 길이 상한이 없다 · [B-41](../backlog.md) C1 구조 가드 열거 범위를 워크스페이스 전체로 넓힌다 · [B-36](../backlog.md) 툴 description 에 `env` 프로세스 목록 노출 경고 · [B-68](../backlog.md) MCP SDK 패키지명 실측 · [B-69](../backlog.md) CLI `bin`·배포 형태·CHANGELOG · [B-70](../backlog.md) 운영자 설치·설정 가이드 · [B-72](../backlog.md) File Structure 트리 누락

**Files:**
- Create: `packages/mcp-server/package.json`, `packages/mcp-server/tsconfig.json`
- Create: `packages/mcp-server/src/register.ts`, `packages/mcp-server/src/tools/exec.ts`, `packages/mcp-server/src/tools/list-hosts.ts`, `packages/mcp-server/src/cli.ts`, `packages/mcp-server/src/server.ts`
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

> **백로그**: [B-8](../backlog.md) T5 "다른 키 타입 협상" 케이스 · [B-9](../backlog.md) 코퍼스 공백(NFC/NFD · 4096 경계 · 빈 문자열 · `AcceptEnv` 매트릭스). · [B-18](../backlog.md) **유닛은 셸이 실제로 무엇을 복원하는지 증명하지 못한다 — T1 이 닫는 유일한 항목이며, 그 안에 라운드7 치명(최상위 `||` 결합)과 `CDPATH` 회귀 가드 체크박스 2건이 들어 있다** · [B-20](../backlog.md) `.dockerignore` 가 `packages/` 를 제외한다 · [B-21](../backlog.md) `CDPATH` 매트릭스를 하네스에 넣는다 · [B-22](../backlog.md) `tsconfig.test.json` 이 `test/integration`·`test/docker` 를 안 덮는다 · [B-25](../backlog.md) 픽스처 SSH 개인키가 `.gitignore` 에 없다 · [B-56](../backlog.md) `engines.node` 가 실제 하한(vite 8 의 20.19)보다 낮아 조용히 통과한다 · [B-71](../backlog.md) 픽스처 SSH 키쌍 생성 절차

> **B-18 이 이 줄에 없었다 (라운드19 TR-3, 확정).** 저장소 전체에서 계획 안의 B-18 히트는
> Task 1 Step 5 각주 한 곳뿐이었고, 그 태스크는 `[x]` 로 닫혀 있어 아무도 다시 읽지 않는다.
> **포인터 줄이 백로그 상태 갱신의 유일한 경로**이므로, 포인터가 없는 항목은 그 기계에
> 진입할 방법 자체가 없다 — `PLANNED` 인 채로 증발 중이었다. 이제
> `doc-integrity.test.ts` 의 포인터 양방향 검사가 이 클래스를 전수로 잡는다.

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

Task 13까지 끝나면 아래를 적용한다:

- [ ] 모든 태스크 DoD 충족
- [ ] `npm run check` 전체 통과
- [ ] `npm run test:integration` 통과 (셸 3종)
- [ ] **수동 검증 노트 작성 및 커밋** — `docs/superpowers/phase-notes/2026-XX-XX-phase-a.md` (**stdout 청정 확인 필수** — 불변조건 10)
- [ ] **Grok 적대 검증 라운드** — 대상은 이번엔 **구현 코드와 테스트**다. 핵심 질문: *"테스트 오라클이 구현의 실수를 그대로 고정하고 있지 않은가"*
- [ ] 치명 0건
- [ ] 스펙 §9 알려진 한계가 현재 코드 기준으로 정확한지 재확인
- [ ] B단계 계획 작성 (A가 만든 실제 시그니처 위에서)

**A단계 산출물의 정직한 설명**: allowlist에 등재된 명령만 실행되고, 그 외에는 거부되며, 호스트키가 실제로 검증되고, 모든 실행이 변조 탐지 가능한 감사 체인에 남고, 모든 출력이 신뢰 불가로 봉인되는 MCP 서버. **승인은 아직 없다** — B단계다.

