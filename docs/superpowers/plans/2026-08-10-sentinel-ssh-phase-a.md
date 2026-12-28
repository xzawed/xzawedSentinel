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
sentinel-ssh trust remove web1   # ← 만들지 않았다 (아래)
```

⚠ **`trust remove` 는 착지하지 않았고 스펙에서도 지웠다**(2026-09-15 · [B-112]) —
위 블록은 **그때의 계획**이라 남겨 둔다. 지우는 문은 재-TOFU 버튼이고, 키 교체는
`trust add --replace` 가 한다. **이 줄을 "미구현 잔여" 로 읽지 마라.**

이건 `ssh-keyscan` + 육안 대조와 같은 out-of-band 절차다. **A단계의 MCP 툴 표면은
`ssh_exec` · `ssh_list_hosts` 두 개**로 줄어든다 — 툴 개수는 그 자체가 공격 표면이다.
B단계에서 elicitation이 생기면 MCP 툴로 승격할지 그때 판단한다.

TTY 검사가 사람을 증명하지는 못한다(PTY를 붙인 자동화는 통과한다 — 스펙 §9-16). 이 절단이
실제로 없애는 것은 **모델의 인밴드 경로**이지 운영자의 자동화가 아니다.

**커넥션 풀도 A단계에 없다.** 스펙 §5-2 이음매표의 `ConnectionPool`(in-flight 맵 + idle TTL
60초)과 §10-2 T7은 [B-158](../backlog.md) 이 갖는다. A단계는 `exec` 호출마다 `new Client()`로 연결하고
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
      engine.ts                    PolicyEngine — allow/needs-approval/denied 판정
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
    index.ts                       공개 표면 (스펙 §10-1). **vet 은 나가지 않는다**
  test/                            *.test.ts (unit)

packages/mcp-server/
  package.json
  tsconfig.json
  src/
    tool-types.ts                  PolicyMeta · ToolDef — **타입만**. register↔tools 순환을 끊는다 (B-7)
    register.ts                    ALL_TOOLS + PipelineResult → structuredContent·isError 변환 (B-35)
    tools/
      exec.ts                      ssh_exec (ExecArgs 스키마 · extract)
      list-hosts.ts                ssh_list_hosts + publicHostView 화이트리스트 투영 (B-38)
    server.ts                      registerAll · bootConfig · installStdoutGuard · main
    cli.ts                         진입점. serveStdio 배선 (trust 서브커맨드는 B-89)
    index.ts                       공개 표면
  test/                            *.test.ts (unit)
test/
  docker/
    Dockerfile.sshd                sshd 이미지. **키를 굽지 않는다** — docker cp 로 주입
    harness.ts                     기동·키쌍 생성·셸 신원 확인·회전(재시작+포트 재획득)
  integration/
    client.ts                      최소 클라이언트 + splitNul. **전부 src 경로**(B-90)
    quote-roundtrip.test.ts        T1 · T1b — 실셸 왕복 + 틀린 인용기 대조군
    wire-snapshot.test.ts          T2 — 바이트 스냅샷 · ssh2 이음매 · 실셸 대조
    host-key.test.ts               T5 — 카나리로 부작용 부재를 증명한다
```

각 파일은 하나의 책임만 진다. 이 단계에서는 `pipeline.ts`만이 `inventory.resolve()`를 호출했다 — 이것이 C1(해석 불일치) 재발 방지의 구조적 지점이다. 터널과 전송이 생긴 지금 허용된 호출 자리는 `structure-gates.test.ts` 가 센다.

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

> **백로그**: [B-4](../backlog.md) **DONE** — tmp + fsync + rename, 실패 주입으로 확인 · [B-27](../backlog.md) **DONE** — 중화가 아니라 **거부**, 스키마와 같은 술어 · [B-66](../backlog.md) **DONE** — 스키마를 소문자로 좁혀 부팅에서 거부 · [B-67](../backlog.md) **DONE** — README 두 벌의 "`fs` 호출 0" 주장을 착지와 함께 정정

> ## ⚠ 착지했다 — 실물 코드가 진실원이다
>
> 계획 스니펫 451행은 **삭제했다.** Task 1~6 처럼 아카이브로 옮기지 않은 이유는,
> 라운드29가 그 스니펫에 `NO` 판정을 냈기 때문이다 — 남겨 두면 다음 사람이 복사할
> **틀린 코드**다(이 저장소는 착지 스니펫 재복사를 두 번 겪었다). 무엇이 왜 틀렸는지는
> [라운드29 리뷰](../reviews/2026-09-03-grok-round29-task7-pre.md)가 전건 재현 출력과
> 함께 갖고 있고, 착지한 뒤의 오라클 공백은
> [라운드30 리뷰](../reviews/2026-09-03-grok-round30-task7-post.md)가 갖는다.

**실물:**
- `packages/core/src/ssh/key-blob.ts`
- `packages/core/src/ssh/trust-store.ts`
- `packages/core/src/ssh/host-verifier.ts`
- `packages/core/test/host-key.test.ts`

---
## Task 8: SSH exec 어댑터

> **백로그**: [B-1](../backlog.md) **DONE** — UTF-8 경계, 1·2·3·4바이트 전수 · [B-45](../backlog.md) **DONE** — 두 Cap 이 하나의 Budget 을 나눠 쓴다 · [B-23](../backlog.md) **DONE** — 타입 인지 lint, 부동 프로미스 프로브로 확인

> ## ⚠ 착지했다 — 실물 코드가 진실원이다
>
> 계획 스니펫 631행은 **삭제했다.** Task 7 과 같은 이유다 — 라운드31이 그 스니펫에
> `NO` 판정을 냈으므로 남겨 두면 다음 사람이 복사할 **틀린 코드**다. 무엇이 왜
> 틀렸는지는 [라운드31 리뷰](../reviews/2026-09-03-grok-round31-task8-pre.md)가
> 전건 재현 출력과 함께 갖고 있고, 착지 뒤의 오라클 공백은
> [라운드32 리뷰](../reviews/2026-09-03-grok-round32-task8-post.md)가 갖는다.
>
> **어댑터의 실제 sshd 동작 검증은 Task 13 Docker 통합 테스트가 담당한다.** 다만
> connect 구간의 **이벤트 배선 논리**는 `openChannel` 로 분리해 페이크 클라이언트로
> 단위 검증한다 — R31-03 이 sshd 없이도 틀리는 자리였기 때문이다.

**실물:**
- `packages/core/src/ssh/collect.ts`
- `packages/core/src/ssh/exec.ts`
- `packages/core/test/collect.test.ts`
- `packages/core/test/ssh-exec.test.ts`

---
## Task 9: 감사 해시 체인

> **백로그**: [B-3](../backlog.md) **DONE** — tail 캐시(크기 + 꼬리 해시 재계산) · [B-33](../backlog.md) **DONE** — `begin` 이 `wireText` 를 싣지 않는다 · [B-47](../backlog.md) **DONE** — ENOENT 만 빈 체인 · [B-46](../backlog.md) **DONE** — 앵커 착지, 부팅 배선은 [B-83](../backlog.md) 이 닫았다(라운드49 · 도장은 라운드80 이 내렸다) · [B-27](../backlog.md) · [B-66](../backlog.md) **DONE** — Task 7 의 `isValidTenantId` 단일 술어 재사용

> ## ⚠ 착지했다 — 실물 코드가 진실원이다
>
> 계획 스니펫 518행은 **삭제했다.** Task 7·8 과 같은 이유다 — 라운드33이 그 스니펫에
> `NO` 판정을 냈으므로 남겨 두면 다음 사람이 복사할 **틀린 코드**다.
> 무엇이 왜 틀렸는지와 **`begin` 이 무엇을 남길 것인가에 대한 판단**은
> [라운드33 리뷰](../reviews/2026-09-03-grok-round33-task9-pre.md)가 갖고,
> 착지 뒤의 오라클 공백은
> [라운드34 리뷰](../reviews/2026-09-03-grok-round34-task9-post.md)가 갖는다.

**실물:**
- `packages/core/src/audit/redact.ts`
- `packages/core/src/audit/chain.ts`
- `packages/core/test/audit.test.ts`

---
## Task 10: 출력 봉투 + taint 세션

> **백로그**: [B-2](../backlog.md) **DONE-PARTIAL** — `INTERNAL` 코드와 봉투 쪽 절반은 착지, 파이프라인 `try/finally` 는 Task 11

> ## ⚠ 착지했다 — 실물 코드가 진실원이다
>
> 계획 스니펫 255행은 **삭제했다.** Task 7·8·9 와 같은 이유다 — 라운드35가 `NO` 판정을
> 냈으므로 남겨 두면 다음 사람이 복사할 **틀린 코드**다. 특히 그 스니펫의 봉투는
> **여는 태그명과 닫는 태그명이 달라** 스펙 §7-3 이 막겠다던 공격이 그대로 통과했다.
> 무엇이 왜 틀렸는지는 [라운드35 리뷰](../reviews/2026-09-03-grok-round35-task10-pre.md)가,
> 착지 뒤의 오라클 공백은 [라운드36 리뷰](../reviews/2026-09-03-grok-round36-task10-post.md)가 갖는다.

**실물:**
- `packages/core/src/output/envelope.ts`
- `packages/core/src/taint/session.ts`
- `packages/core/test/envelope.test.ts`

---
## Task 11: 파이프라인 — 단일 진입점

> **백로그**: [B-2](../backlog.md) **DONE** — `begin` 이후가 통째로 `try` 안이고 실패 경로에도 `auditIncomplete:true`·`error:code` 의 `end` 가 남는다 · [B-29](../backlog.md) **DONE** — `src/index.ts` 착지, `vet` 비export · [B-33](../backlog.md) **DONE** — 승인 요청이 **세 번째 싱크**이고 `describe()` 하나가 집합을 정의한다 · [B-35](../backlog.md) **DONE-PARTIAL** — 필드 집합을 **§6-5 의 12필드**로 확정(§11 이 스스로 §6-5 를 해소 지점으로 지목한다), 변환 코드는 Task 12 · [B-72](../backlog.md) **DONE** — 트리에 `index.ts`·`policy/engine.ts` 를 넣었고 Task 12 몫도 닫혔다(2026-09-04) · [B-38](../backlog.md) · [B-39](../backlog.md) **소유가 Task 12 로 옮겨졌다** — `hosts.list()` 도 승인 렌더러도 Task 11 에 없다. 파이프라인은 `ApprovalRequest` 의 **모양**만 정한다

> ## ⚠ 착지했다 — 실물 코드가 진실원이다
> 
> 계획 스니펫 555행은 **삭제했다.** Task 7·8·9·10 과 같은 이유다 — 라운드37이 `NO` 판정을
> 냈으므로 남겨 두면 다음 사람이 복사할 **틀린 코드**다. 그 스니펫은 셋을 동시에 틀렸다:
> `end` 에 `tenantId`·`beginSeq` 가 없어 착지한 싱크가 **항상 거절**했고(그래서 실패 경로가
> `begin` 만 남겼다), epoch 재확인이 **항진명제**였고, `catch` 의 `end` 쓰기가 던지면 **원래
> 오류를 가렸다.** 무엇이 왜 틀렸는지는
> `packages/core/test/pipeline.test.ts` 의 머리말이(R37-01~03 — 라운드37 리뷰 파일에는 본문이 없다), 착지 뒤의 오라클 공백은
> [라운드38 리뷰](../reviews/2026-09-03-grok-round38-task11-post.md)가 갖는다.

**실물:**
- `packages/core/src/pipeline.ts`
- `packages/core/src/index.ts`
- `packages/core/test/pipeline.test.ts`

---

## Task 12: MCP 서버 배선

> **백로그**: [B-7](../backlog.md) **DONE** — `tool-types.ts` 로 순환을 실제로 끊었다(계획은 지시만 하고 스니펫은 안 했다) · [B-24](../backlog.md) **DONE** — 상한을 core 가 스스로 걸고 MCP 스키마가 같은 상수를 쓴다 · [B-35](../backlog.md) **DONE** — `toMcpResult`·`errorToMcpResult` 착지 · [B-36](../backlog.md) **DONE** — description 의 env 경고를 테스트가 고정한다 · [B-38](../backlog.md) **DONE** — `publicHostView` 화이트리스트 투영 · [B-68](../backlog.md) **DONE** — SDK 패키지명·시그니처 실측 · [B-19](../backlog.md) **DONE-PARTIAL** — 런타임 stdout 가드 착지, 프로세스 스모크는 [B-88](../backlog.md) · [B-11](../backlog.md) · [B-12](../backlog.md) · [B-37](../backlog.md) · [B-41](../backlog.md) · [B-69](../backlog.md) · [B-70](../backlog.md) · [B-83](../backlog.md) · [B-72](../backlog.md) · [B-39](../backlog.md) · [B-85](../backlog.md) · [B-87](../backlog.md)

> ## ⚠ 착지했다 — 실물 코드가 진실원이다
> 
> 계획 스니펫 300줄은 **삭제했다.** Task 7~11 과 같은 이유다 — 라운드39가 `NO` 판정을
> 냈으므로 남겨 두면 다음 사람이 복사할 **틀린 코드**다. 특히 SDK 축이 넷 틀렸다(실측):
> `serveStdio` 는 루트가 아니라 `/stdio` 에 있고 **서버가 아니라 팩토리**를 받으며,
> `registerTool` 은 모듈 export 가 아니라 메서드이고, `ZodRawShape` 오버로드는
> **`@deprecated`** 이며, 시그널은 `ctx.signal` 이 아니라 **`ctx.mcpReq.signal`** 이다.
> 무엇이 왜 틀렸는지는 [라운드39 리뷰](../reviews/2026-09-04-grok-round39-task12-pre.md)가,
> 착지 뒤의 오라클 공백은 [라운드40 리뷰](../reviews/2026-09-04-grok-round40-task12-post.md)가 갖는다.

**실물:**
- `packages/mcp-server/package.json`
- `packages/mcp-server/tsconfig.json`
- `packages/mcp-server/src/tool-types.ts`
- `packages/mcp-server/src/register.ts`
- `packages/mcp-server/src/tools/exec.ts`
- `packages/mcp-server/src/tools/list-hosts.ts`
- `packages/mcp-server/src/server.ts`
- `packages/mcp-server/src/cli.ts`
- `packages/mcp-server/src/index.ts`
- `packages/mcp-server/test/register.test.ts`
- `packages/mcp-server/test/boot.test.ts`

---

## Task 13: Docker 통합 테스트 (T1 · T1b · T2 · T5)

> **백로그**: [B-8](../backlog.md) · [B-9](../backlog.md) · [B-18](../backlog.md) **DONE** — 실셸이 무엇을 복원하는지 T1 이 증명한다. 잔여였던 `CDPATH` + 상대 `cwd` 축은 **2026-09-11 에 [B-21] 이 `cwd-cdpath.test.ts` 로 닫았다**(계획 밖에서 닫힌 것이라 도장을 나중에 정정했다) · [B-20](../backlog.md) **DONE** — `.dockerignore` 는 이미 옳았다 · [B-21](../backlog.md) · [B-22](../backlog.md) **DONE** — `tsconfig.test.json` 이 `test/**` 를 덮는다 · [B-25](../backlog.md) **DONE** — `.keys/` 를 `.gitignore` 에 넣었다 · [B-56](../backlog.md) **DONE** — `engines.node` 를 vite 실제 하한으로 · [B-71](../backlog.md) **DONE** — 키쌍을 하네스가 컨테이너 안에서 만든다 · [B-86](../backlog.md) · [B-88](../backlog.md) · [B-90](../backlog.md) `dist`/`src` 혼용 금지 · [B-91](../backlog.md) 호스트 셸이 숨은 변수다 · [B-92](../backlog.md) **DONE** — `exit` 을 늦게 들어 정상 종료가 `exitCode: null` 이 됐다 (라운드43)

> ## ⚠ 착지했다 — 실물 코드가 진실원이다
> 
> 계획 스니펫 130줄은 **삭제했다.** Task 7~12 와 같은 이유다 — 라운드41이 `NO` 판정을
> 냈으므로 남겨 두면 다음 사람이 복사할 **틀린 코드**다. 특히 **T1 오라클 자체가 틀렸다**:
> `printf %s0` 은 구분자가 아니라 **종결자**를 찍어 꼬리 빈 조각이 항상 생기고,
> 계획 코퍼스 19개 중 **17개가 판별력 0** 이었다(실측). alpine 의 dash 는 `/usr/bin/dash`
> 이고, 호스트키 회전에는 **재시작**이 필요하며, `docker restart` 는 게시 포트를
> **재할당**한다. 무엇이 왜 틀렸는지는
> [라운드41 리뷰](../reviews/2026-09-04-grok-round41-task13-pre.md)가, 착지 뒤의 오라클
> 공백은 [라운드42 리뷰](../reviews/2026-09-04-grok-round42-task13-post.md)가 갖는다.

**실물:**
- `test/docker/Dockerfile.sshd`
- `test/docker/harness.ts`
- `test/integration/client.ts`
- `test/integration/quote-roundtrip.test.ts`
- `test/integration/wire-snapshot.test.ts`
- `test/integration/host-key.test.ts`

---

## A단계 완료 게이트

**전부 끝났다.** 아래는 그때의 기록이고 지금의 상태는 [GOVERNANCE](../GOVERNANCE.md) §5 와 [백로그](../backlog.md)가 갖는다.

- [x] **모든 태스크 DoD 충족** — 13/13 착지. 판정은 `wbs-status.test.ts` 가 계획의
      선언 산출물과 파일시스템을 대조해 유도한다(손으로 적지 않는다).
- [x] **`npm run check` 전체 통과** — 개수는 `npm test` 가 진실원이다(여기 적지 않는다).
- [x] **`npm run test:integration` 통과 (셸 3종)** — dash / bash / **busybox ash** 전부,
      그리고 CLI 프로세스 스모크. **한동안 산발적으로 빨갰고 그것이 실제 결함이었다** —
      전체 실행 12회 중 8회 실패, 원인은 `exit` 이벤트 소실([B-92](../backlog.md), 라운드43).
      수정 후 10회 연속 초록.
- [x] **수동 검증 노트 작성 및 커밋** — [phase-notes/2026-09-08-phase-a-manual-verification.md](../phase-notes/2026-09-08-phase-a-manual-verification.md).
      **stdout 청정을 프로세스 수준에서 확인했다** — `node dist/cli.js` 를 실제로 띄워
      정상 기동 · 인자 거절(exit 2) · 설정 파손(exit 1) 셋 다 쟀고, 오염 mutant 로 그
      확인이 공허하지 않음을 보였다. 상시 테스트는 `test/integration/cli-smoke.test.ts`
      ([B-88](../backlog.md) DONE).
- [x] **Grok 적대 검증 라운드 — 단계 전체 훑기** —
      [라운드44](../reviews/2026-09-08-grok-round44-phase-a-seams.md). 축 셋(감사 짝짓기 ·
      어댑터 결과 충실도 · MCP 오류 매핑)에서 4건. HIGH 1 + MEDIUM 2 를 고쳤고
      ([B-96](../backlog.md)·[B-97](../backlog.md)·[B-98](../backlog.md)),
      제품 결정이 필요한 1건은 [B-94](../backlog.md) 로 남겼다.
      **가장 값진 산출은 생존 mutant** — `truncated`↔`timedOut` 을 맞바꿔도 초록이었다([B-99](../backlog.md)).
- [x] **치명 0건** — 라운드44 판정이 근거다. 잔여 [B-94](../backlog.md)·[B-95](../backlog.md)·[B-100](../backlog.md)
      은 셋 다 치명이 아니다. 근거는 수동 검증 노트 §4.
- [x] **스펙 §9 알려진 한계가 현재 코드 기준으로 정확한지 재확인** — 18항목 전수 대조.
      16항목 그대로 참. §9-16 은 **없는 통제의 한계**를 현재형으로 적고 있어 주석을 달았고
      ([B-89](../backlog.md) 가 구현 소유), §9-14 는 **없는 완화를 주장**하고 있어 배선했다
      ([B-101](../backlog.md)). §9-17 은 이제 시험 가능한데 미시험이라 [B-100](../backlog.md) 으로 남겼다.
- [x] **B단계 계획 작성** — [1-B 실행계획](2026-09-10-slice1b-approval.md). A가 만든 **실제 시그니처** 위에서. 계획 스니펫이 아니라
      실물이 진실원이다(라운드37·39·41이 모두 스니펫에 `NO` 를 냈다).
- [x] **CI** — `.github/workflows/ci.yml` 세 잡: `check`(node 20.19 · 22.12 · 24 매트릭스) ·
      `integration`(우분투 러너에서 실셸 왕복 — [B-91](../backlog.md) 의 대조축) ·
      `audit`(런타임 의존, 현재 0건이라 실제로 문다). **Windows 에서 스킵되던 `0600` 모드
      검사 2건이 리눅스에서 처음으로 상시 집행된다** ([B-30](../backlog.md)).

**A단계 산출물의 정직한 설명**: allowlist에 등재된 명령만 실행되고, 그 외에는 거부되며, 호스트키가 실제로 검증되고, 모든 실행이 변조 탐지 가능한 감사 체인에 남고, 모든 출력이 신뢰 불가로 봉인되는 MCP 서버. 승인은 이 단계에 없었고 1-B 가 착지시켰다.

