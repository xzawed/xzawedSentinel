# 설계안 초안 ① — 아키텍처 (적대 검증 요청본)

> 상태: **미승인 초안.** 브레인스토밍 중 아키텍처 섹션만 작성된 상태이며,
> 데이터 흐름 / 에러 처리 / 테스트 전략 섹션은 아직 작성되지 않았다.
> 이 문서는 Grok의 적대 검증을 받기 위한 것이다.

---

## 0. 프로젝트 컨텍스트

**무엇을 만드는가**: AI 어시스턴트(Claude Code / Codex)에게 원격 서버 SSH 접근을 제공하는
MCP 서버. TypeScript. `bvisible/mcp-ssh-manager`(JS, 37툴, v3.7.0)에서 아이디어를 착안하되
클론이 아니다.

**저장소 상태**: 완전히 비어 있음 (기존 .NET 프로젝트 전부 폐기, 커밋 `558b817`).
그린필드다. 기존 코드와의 호환 제약은 **없다**.

**로컬 환경**: Windows 11, Node v24.14.1, npm 11.19, pnpm 10.33, OpenSSH 클라이언트 10.3.
**`~/.ssh` 디렉터리가 존재하지 않는다** — 로컬에 SSH 키·known_hosts·config가 전무하다.

### 0-1. 사용자가 확정한 결정 사항 (변경 대상 아님, 단 결과에 대한 지적은 환영)

| # | 결정 | 내용 |
|---|---|---|
| D1 | 목적지 | **엔터프라이즈**(원격 서버 + 멀티테넌시)가 최종 목표. 개인/소규모로 시작. 애자일 슬라이스로 완성도·단위테스트·확장성을 점증. |
| D2 | 지금 심을 씨앗 | 트랜스포트 추상화 · `principal`(누가 요청했는가) 전 계층 관통 · `taintId` |
| D3 | 명령 인터페이스 | **argv 코어 + 게이트된 raw 툴 1개.** `Vetted` 브랜디드 타입으로 미검사 실행을 컴파일 에러화 |
| D4 | 신뢰 모델 | allowlist = **무승인 통과 목록**. 그 외는 **승인 에스컬레이션**. 승인자 부재·거부·타임아웃 = **DENY** |
| D5 | 승인 계층 | 교체 가능한 `Approver` 이음매. 슬라이스 1은 MCP elicitation |
| D6 | 출력 taint | 슬라이스 1 = provenance 봉투 태깅. 이후 슬라이스 = 전파 + 승인 등급 자동 상향 |
| D7 | 슬라이스 1 범위 | **코어 6툴** (list_hosts, exec, exec_shell, upload, download, approve_host_key) |
| D8 | 인증 수단 | **키/agent 전용.** 비밀번호 인증 코드 경로를 아예 만들지 않음 |
| D9 | 코드 구조 | **`core` + `mcp-server` 2패키지** (npm workspaces) |
| D10 | MCP SDK | **`@modelcontextprotocol/server@2.0.0`** (v2, Node 20+, zod4). v1은 유지보수 모드 |
| D11 | 테스트 하네스 | Docker sshd 컨테이너 기반 (실서버 의존 금지) |

### 0-2. 레퍼런스 조사에서 나온, 이 설계가 대응하려는 실증 결함

전문은 `00-research-synthesis.md` 참조. 핵심만:

- **C1** 서버명 해석 불일치 → 정책·감사 전면 우회. `getServerConfig`는 정확 일치만
  (`index.js:262`), 실제 연결은 `resolveServerName`이 부분 문자열·호스트 substring까지 매칭
  (`server-aliases.js:46-88`). `evaluatePolicy(null, …)` = `{allowed:true}` (`policy.js:160-163`),
  감사도 무기록 (`audit.js:59`).
- **C2** `cwd`가 정책 검사를 우회해 셸에 직결. 정책엔 `expandedCommand`만 전달
  (`index.js:688`), 실행은 `` `cd ${workingDir} && ${expandedCommand}` `` (`index.js:716`, 인용 전무).
- **C3** `ssh_db_query`에 `applyServerPolicy` 호출 자체가 없음 → 비게이트·무감사.
- **C4** "읽기 전용"으로 문서화된 툴들이 실제로는 셸 문자열 조립 (`ssh_tail`, `ssh_service_status`,
  `ssh_process_manager`).
- **C5** 훅 시스템이 **원격이 반환한 에러 문자열**을 로컬 셸에서 `execAsync`로 실행 → 운영자
  워크스테이션 RCE.
- **호스트키 검증 no-op**: `hostVerifier`의 모든 분기가 `return true` (`ssh-manager.js:112-150`),
  주석에 `TODO: Implement proper fingerprint comparison`. `isHostKnown`은 `line.includes(hostEntry)`
  substring 검사라 `evil-example.com`이 `example.com` 엔트리에 매칭.
- **H4** 34개 정규식 denylist가 `cp`/`ln`/`bash -c`/`R=rm; $R -rf /`/`$(echo cm0=|base64 -d)`/
  `> ~/.ssh/authorized_keys`로 자명하게 우회됨. 반대로 오탐(`echo "kill the process"` 차단)이
  운영자를 `unrestricted`(기본값)로 몰아감.
- **M5** 커넥션 풀에 in-flight 프로미스 맵이 없어 동시 호출 시 인스턴스 누수.
- **구조**: `src/index.js` 4,931줄 / `export` **0개** / 이 파일을 import하는 테스트 **0개**.
  import하면 stdio 서버가 부팅되는 부작용 때문. 코드의 85%가 구조적으로 단위 테스트 불가능.

### 0-3. ssh2 라이브러리 관련 확정 사실

- **`hostVerifier`를 지정하지 않으면 ssh2는 호스트 키를 무조건 수락한다.**
  `lib/protocol/kex.js`: `if (this._protocol._hostVerifier === undefined) { ret = true; … }`
- Terrapin/CVE-2023-48795 대응 완료 — 최소 버전 `>=1.15.0`, 실무 `^1.17.0`.
- `@types/ssh2`(1.15.5)가 ssh2(1.17.0)보다 뒤처짐. `hostVerifier`의 `key`가 Buffer인지 string인지
  타입이 구분 못 함(런타임에 `hostHash` 설정 여부로 결정) → **`hostHash`를 설정하지 말 것**
  (그래야 `key`가 원본 Buffer이고 그 base64가 known_hosts 3번째 필드와 1:1 일치).
- `hostVerifier` 안에서 throw 금지 → `false` 리턴, 원인은 밖으로.
- ssh2는 `ProxyCommand` 미지원. ProxyJump는 홉의 `forwardOut()` Duplex를 다음 홉의 `sock`에 연결,
  **홉마다 그 홉의 호스트 키를 검증해야 함**.
- `exec(cmd, {pty:true})`는 stderr가 stdout에 합쳐짐. 종료 코드는 `'exit'` 이벤트에서만.
- ssh2 버스 팩터 = 1 (mscdex 단독).

### 0-4. MCP / 클라이언트 측 확정 제약

- **stdout 한 줄이라도 오염되면 stdio 연결이 끊긴다.** 모든 로깅은 `console.error`.
- Claude Code stdio: **idle timeout 30분**, progress 알림이 한도를 연장하지 않음, **자동 재연결 없음**.
- elicitation: Claude Code 2.1.76+(2026-03-14) 지원. **Codex 지원은 확정 근거 없음.**
- cancellation: Claude Code 버그 다수(#44006), Codex는 `notifications/cancelled` 미발송(#26956).
  → **취소가 안 올 수 있다고 가정하고 서버측 자체 타임아웃 필수.**
- `outputSchema` 선언 시 `structuredContent` 필수, 하위호환으로 같은 JSON을 `content` text 블록에도.

---

## 1. 핵심 원리

레퍼런스의 Critical 5건은 전부 같은 병이다 — **"검사한 것"과 "실행된 것"이 달랐다.**

설계 축: **실행될 최종 형태를 하나의 값으로 만들고, 그 값만 검사하고, 그 값만 실행한다.**

```ts
// core/policy/types.ts
export type Intent =
  | { kind: 'exec';     argv: string[]; cwd?: string; env?: Record<string,string> }
  | { kind: 'shell';    script: string; cwd?: string }
  | { kind: 'upload';   localPath: string; remotePath: string }
  | { kind: 'download'; remotePath: string; localPath: string }

declare const VettedBrand: unique symbol
export type Vetted<T extends Intent = Intent> = T & { readonly [VettedBrand]: true }

// SshAdapter는 Vetted만 받는다 → 미검사 Intent 실행은 컴파일 에러
export interface SshAdapter {
  run(host: ResolvedHost, intent: Vetted, signal: AbortSignal): Promise<RawResult>
}
```

`cwd`/`env`가 **`Intent`의 필드**인 것이 핵심이다. 레퍼런스처럼 나중에 문자열로 덧붙이지 않으므로
정책이 못 보는 입력이 원리적으로 없다 (C2 대응).

## 2. 파이프라인

모든 원격 작업이 이 단일 진입점을 통과한다. 툴은 `Intent`를 **기술만** 하고 직접 SSH를 만지지 못한다.

```
Request { principal, hostRef, intent }
   │
   ├─ resolve      HostRef → ResolvedHost{ id, config }      ← 해석 함수는 단 하나
   ├─ vet          policy.evaluate(principal, host, intent)
   │                 → Vetted | NeedsApproval | Denied
   ├─ approve      NeedsApproval일 때만. 부재·거부·타임아웃 = Denied
   ├─ audit.begin  ← 기록 실패 시 여기서 중단 (auditRequired)
   ├─ execute      SshAdapter.run(host, vetted, signal)
   ├─ taint        provenance 봉투 + taintId 발급
   ├─ truncate     바이트 상한 + truncated 플래그
   └─ audit.end
```

`resolve`가 단일 함수인 것으로 C1이 구조적으로 사라진다. 부분 문자열/호스트 substring 매칭은
**구현하지 않는다**.

## 3. 이음매 (교체 가능 지점)

엔터프라이즈 최종형은 아래 인터페이스의 **구현만** 교체해서 도달한다. 구조는 바뀌지 않는다.

| 이음매 | 슬라이스 1 구현 | 엔터프라이즈 구현 |
|---|---|---|
| `HostInventory` | zod 검증된 설정 파일 | DB / 인벤토리 API, 테넌트별 |
| `PolicyEngine` | argv[0] allowlist + 에스컬레이션 | policy-as-code, 서명된 정책 |
| `Approver` | MCP elicitation | out-of-band (직무 분리) |
| `AuditSink` | 해시 체인 JSONL 파일 | SIEM 반출, 서명 |
| `CredentialProvider` | `SSH_AUTH_SOCK` + IdentityFile | 서버 보관 vault |
| `HostKeyStore` | `known_hosts` 파일 | 중앙 신뢰 저장소 |
| `Transport` | stdio | Streamable HTTP + 인증 |

`Principal`은 슬라이스 1에서 `{ kind: 'local', id: 'local' }` 하나뿐이지만,
**`resolve`·`vet`·`approve`·`audit` 전부가 처음부터 인자로 받는다.**

## 4. 패키지 경계

```
packages/core/          ← MCP를 import하지 않는다 (의존성 규칙으로 강제)
  principal.ts
  inventory/  { types.ts, file-inventory.ts }
  ssh/        { connection.ts, host-key.ts, exec.ts, sftp.ts }
  policy/     { types.ts, allowlist.ts, engine.ts }
  approve/    { types.ts, grant.ts }
  audit/      { chain.ts, redact.ts }
  taint/      { envelope.ts, session.ts }
  pipeline.ts   ← 위 순서를 강제하는 단일 진입점
  errors.ts

packages/mcp-server/    ← 로직 없음. 배선만.
  tools/      { register.ts, list-hosts.ts, exec.ts, exec-shell.ts,
                upload.ts, download.ts, approve-host-key.ts }
  approver/elicitation.ts
  server.ts
```

`tools/register.ts`는 **`policy` 메타데이터를 필수 인자로 요구**한다 → 정책 등급 미지정 툴은
컴파일 에러 (C3 대응). 레퍼런스는 이를 "`applyServerPolicy`를 부르는 규율"에 맡겼고 누락됐다.

`core`를 import해도 **아무것도 부팅되지 않는다** (레퍼런스 4,931줄 index.js 문제 대응).

---

## 5. 이 설계가 주장하는 것 (= 공격 대상)

아래는 **주장**이다. 반증을 원한다.

1. `Vetted` 브랜디드 타입으로 미검사 Intent의 실행이 **컴파일 타임에** 불가능하다.
2. `cwd`/`env`가 `Intent` 필드이므로 C2 계열(정책이 못 보는 입력)이 원리적으로 없다.
3. `resolve` 단일 함수로 C1(해석 불일치)이 구조적으로 제거된다.
4. `register.ts`가 policy 메타를 필수로 요구하므로 C3(게이트 누락)이 컴파일 에러가 된다.
5. `core`가 MCP를 모르므로 SDK v2의 초기 버그 리스크가 `mcp-server` 안에 격리된다.
6. 이음매 7개의 구현 교체만으로 엔터프라이즈(원격+멀티테넌시)에 도달하며 구조 변경은 불필요하다.
7. 키/agent 전용이므로 비밀번호 유출 취약점 클래스가 원천적으로 존재하지 않는다.
8. `Principal`을 처음부터 전 계층이 받으므로 멀티테넌시 도입 시 시그니처 변경이 없다.

## 6. 아직 작성되지 않은 것 (검증 시 감안)

- 데이터 흐름 상세 (정상 경로 / 에스컬레이션 경로)
- 에러 처리 정책 전체
- 테스트 전략 상세
- `PolicyEngine`의 allowlist 규칙 문법
- `Grant`의 스코프/TTL 의미론
- taint 봉투의 정확한 표현 형식
- 설정 파일 스키마
- 커넥션 풀 수명주기 (M5 대응 설계는 언급만 됨)
