# 1-T 포트 포워딩 실행계획

> ⚠ **전부 착지했다 — 실물이 진실원이다.** 빈 체크박스는 미착수가 아니다. 실물은 `core/src/tunnel/` ·
> `mcp-server/src/server.ts` 이고, 승인 화면(Task 7)은 `elicit.ts` 가 아니라 `approver/tunnel-elicit.ts` 에 있다.

> **에이전트 작업자에게:** 태스크 단위로 구현한다. 단계는 `- [ ]` 체크박스다.

**목표** 사람·로컬 도구가 쓰는 **프로토콜 세션**(대화형 psql · 브라우저 · JDBC)을 위해
`-L` 터널을 연다. **AI 는 열고 닫기만 한다.**

**아키텍처** `core` 에 순수 자원 grant(판별 유니온)와 터널 레지스트리를 두고, MCP 쪽에
**새 `PolicyMeta` 모드**로 툴 셋을 붙인다. `core` 는 MCP 를 모른다(불변조건 7).

**스펙** [`specs/2026-09-11-slice1t-tunnel-design.md`](../specs/2026-09-11-slice1t-tunnel-design.md)
— 이 계획은 그 문서를 논거로 삼는다. 실행자는 **둘 다** 읽는다.
결정 근거는 [결정 메모](../specs/2026-09-11-slice1t-owner-decisions.md),
공격 기록은 [라운드52](../reviews/2026-09-11-grok-round52-1t-grant-design.md) ·
[라운드53](../reviews/2026-09-11-grok-round53-1t-design.md).

## 전역 제약

- **불변조건 10개**는 `GOVERNANCE.md` 가 진실원이다. **1 과 4 는 1-T 가 이미 개정했다** —
  더 손대지 않는다.
- `packages/core` 는 **MCP 를 import 하지 않는다**(불변조건 7).
- `stdout` 금지(불변조건 10). `localPort` 는 **stderr** 로 낸다.
- 커밋 전 `npm run check` 필수. **보안 경계를 건드리므로 `npm run test:integration` 도 돌린다.**
- `main` 직접 커밋 금지 — 브랜치 → PR.
- **TDD**: 실패 테스트 → **실패를 눈으로 확인** → 최소 구현 → 통과.
- 새 방어를 넣었으면 **그것을 지운 mutant 가 죽는지** 같이 본다. **치환이 실제로 적용됐는지
  먼저 확인**하고 판정한다(`tdd-evidence.md`).
- **문서 파일을 파이썬으로 쓰지 마라** — CRLF 가 섞인다(PR #57 이 그 사고다). `Edit`/`Write`.

## 파일 구조

| 파일 | 책임 |
|---|---|
| `packages/core/src/approve/grant.ts` | 수정. `GrantScope` 를 **판별 유니온**으로 |
| `packages/core/src/tunnel/registry.ts` | **신규.** `tunnelId → {server, channels, counters, expiresAt, timer}` · 유예 후 닫기 |
| `packages/core/src/tunnel/open.ts` | **신규.** 동결 튜플 → `forwardOut` 배선. 감사 순서 소유 |
| `packages/core/src/config/schema.ts` | 수정. `tunnels.allowOpen` 튜플 · 유예 설정 |
| `packages/core/src/audit/chain.ts` | 수정. `tunnel.open` · `tunnel.bound` · `tunnel.close` |
| `packages/core/src/index.ts` | 수정. 새 표면 export |
| `packages/mcp-server/src/tool-types.ts` | 수정. **세 번째 `PolicyMeta` 모드** |
| `packages/mcp-server/src/tools/tunnel.ts` | **신규.** `ssh_tunnel_open`·`close`·`list` |
| `packages/mcp-server/src/approver/elicit.ts` | 수정. **터널 전용 문안**(exec 세션 문장 금지) |
| `packages/mcp-server/src/server.ts` | 수정. 레지스트리 주입 배선 |

---

## Task 1: `GrantScope` 판별 유니온 + **게이트 1**

**Files:** `packages/core/src/approve/grant.ts` · `packages/core/test/grant.test.ts`

`sourceKind` 를 판별자로 **유지**한다(라운드53 A1: `kind` 로 이름을 바꾸면 `pipeline.ts:325`
리터럴과 기존 exec HMAC 이 갈린다 — 이주 비용만 생기고 얻는 것이 없다).

```ts
type GrantScope =
  | { sourceKind: 'exec';   tenantId; principalId; hostId; policyEpoch; inventoryEpoch }
  | { sourceKind: 'tunnel'; tenantId; principalId; hostId; policyEpoch; inventoryEpoch;
      remoteHost: string; remotePort: number }
```

- [ ] **게이트 1 을 먼저 빨갛게 세운다.** exec scope 를 민트한 뒤 터널 scope 로 `find()`
      하면 `undefined` 인가. **그리고 런타임 캐스트로 튜플 없는 터널 scope 를 만들어**
      민트했을 때 다른 포트와 매칭되면 빨강인가.
      ⚠ 타입만으로는 부족하다 — 그 케이스는 컴파일이 안 돼 테스트가 사라진다(라운드53 A5).
- [ ] 유니온으로 바꾸고 초록 확인
- [ ] mutant: 터널 scope 에서 `remotePort` 를 `keyOf` 입력에서 빼면 게이트 1 이 죽는가

## Task 2: 설정 — `tunnels.allowOpen` 튜플

**Files:** `packages/core/src/config/schema.ts` · `packages/core/test/config.test.ts`

- [ ] 빨강: `allowOpen` 항목에 `remoteHost` 가 없으면 **부팅 거부**인가(불변조건 9)
- [ ] 빨강: `tunnels` 절이 없으면 터널 기능이 **비활성**인가(fail-closed)
- [ ] 유예 길이는 **설정**이다(상수 금지 — B-105 클래스). 하한·상한을 스키마가 건다
- [ ] mutant: `remoteHost` 를 optional 로 바꾸면 위 빨강이 죽는가

## Task 3: 감사 이벤트 셋 + 순서

**Files:** `packages/core/src/audit/chain.ts` · `packages/core/test/audit.test.ts`

`AuditEvent` 에 `tunnel.open` · `tunnel.bound` · `tunnel.close` 를 더한다.
**`begin` 을 재사용하지 않는다** — 빈 `argvCanonical`·가짜 `wireHash` 로 채우면 타입은
통과하고 증적이 **가짜 exec** 를 말한다(라운드53 A4).

- [ ] 빨강: 세 타입이 체인에 실리고 `verifyChain` 이 통과시키는가
- [ ] `tunnel.open` 은 `localPort` 를 **갖지 않는다**(순서 때문이다 — 아래 Task 4)

## Task 4: `tunnel/open.ts` — 감사 순서와 **게이트 2**

**Files:** `packages/core/src/tunnel/open.ts` · `packages/core/test/tunnel-open.test.ts`

순서를 **코드가 소유**한다:

    append(tunnel.open) → 실패면 끝 (forwardOut 도 listen 도 없다)
    → listen(0,'127.0.0.1') → append(tunnel.bound) → 실패면 **리스너 destroy** 하고 끝
    → 이후 연결마다 forwardOut(src, 0, 동결.remoteHost, 동결.remotePort)

- [ ] **게이트 2 를 먼저 빨갛게.** 툴 인자가 `10.0.0.5` 를 밀어 넣어도
      **`forwardOut` 의 3번째 = 동결 `remoteHost`, 4번째 = 동결 `remotePort`** 인가.
      ⚠ `forwardOut(srcIP, srcPort, dstIP, dstPort, cb)` — **dstIP 가 3번째다.**
      4번째만 보면 설정 포트를 보게 되어 **피벗이 초록으로 통과한다**(라운드53 A5).

      ⚠⚠ **발산 센티널을 쓴다** (라운드54 A5). 설정·툴 인자·기대값을 **같은 리터럴**로
      두면 구현이 **요청 dst 를 그대로 넣어도 초록**이다 — 형태는 맞아 보이는데 피벗이
      통과한다. 반드시 갈라 둔다:

          설정(동결)   remoteHost: 'FROZEN-DST'   remotePort: 5432
          툴 인자      remoteHost: '10.0.0.5'     remotePort: 9999

      그리고 **둘 다** 단언한다 — `calls[0][2] === 'FROZEN-DST'` **그리고**
      `calls[0][2] !== '10.0.0.5'`, `calls[0][3] === 5432` **그리고** `!== 9999`.
      `toHaveBeenCalled()` · `expect.any(String)` 은 이 결함을 **못 잡는다.**

      ⚠ 스파이 대상도 본다: `Client.prototype.forwardOut` 만 감시하고 구현이
      `openssh_forwardOutStreamLocal` 을 쓰면 **스파이 0회인데 피벗은 산다**(라운드52 곁가지).
- [ ] mint/find 는 **동결 튜플 하나**에서 만든다 — 서로 다른 리터럴로 조립하면
      `canonicalJson` 이 다른 키를 내 방금 준 창을 못 찾는다(라운드54 A1).
- [ ] 빨강: `append(tunnel.open)` 이 던지면 `forwardOut` 0회 **그리고 listen 0회**
- [ ] 빨강: `append(tunnel.bound)` 가 던지면 **리스너가 destroy** 되는가
- [ ] 빨강: listen 주소가 `127.0.0.1` 인가(`0.0.0.0` 금지)
- [ ] mutant 넷: 동결 대신 인자 사용 · open append 무시 · bound 실패 시 리스너 방치 ·
      바인드 주소를 `0.0.0.0` 으로

## Task 5: 레지스트리와 만료 — 유예 후 끊기

**Files:** `packages/core/src/tunnel/registry.ts` · `packages/core/test/tunnel-registry.test.ts`

**`GrantStore` 는 만료를 못 한다** — `find()` 가 조회될 때만 지우고 타이머가 없다
(라운드53 A2c). 그래서 레지스트리가 따로 소유한다.

- [ ] 빨강: 만료 시각이 지나면 **경고 → 유예 → 닫기** 순서로 가는가
- [ ] 빨강: 닫힘 뒤 `tunnel.close` 가 남는가(크래시의 open-only 와 구별)
- [ ] 빨강: `policyEpoch` 변경·`allowOpen` 축소가 살아 있는 터널에 **닿는가**
- [ ] mutant: 유예를 0으로/무한으로 바꾸면 각각 어느 테스트가 죽는가

## Task 6: MCP 툴 + **게이트 3**

**Files:** `packages/mcp-server/src/tool-types.ts` · `src/tools/tunnel.ts` ·
`packages/mcp-server/test/tunnel-tool.test.ts`

- [ ] **게이트 3 을 먼저 빨갛게.** 터널 툴의 `policy.mode` 가 **새 모드**인가.
      ⚠ 앞의 둘은 **코어 게이트**라 `local-only` 나 이름 분기로 등록하면 **한 번도 안
      닿는다**(라운드53 A5). 이 게이트가 그 경로를 막는다.
- [ ] `PolicyMeta` 에 세 번째 모드를 더하고 등록기의 `never` 가 **컴파일로** 막는지 확인
- [ ] 빨강: `ssh_tunnel_open` 반환에 **`localPort` 가 없는가**(§5-1) ·
      `ssh_tunnel_list` 도 마찬가지
- [ ] `localPort` 는 **stderr** 로만
- [ ] mutant: 반환에 `localPort` 를 넣으면 위 테스트가 죽는가

## Task 7: 터널 전용 승인 화면

**Files:** `packages/mcp-server/src/approver/elicit.ts` · `packages/mcp-server/test/elicit.test.ts`

지금 문안은 `"session" 을 고르면 … allowlist 밖 **exec** 을 다시 묻지 않습니다` 다
(`elicit.ts:77-78`). **터널이 이것을 재사용하면 사람은 exec 세션을 준 줄 안다**
— 라운드48(화면 ≠ 실제) 클래스.

- [ ] 빨강: 터널 승인 화면이 **자원 튜플**(`hostId · remoteHost · remotePort`)을 싣는가
- [ ] 빨강: 터널 화면에 **exec 세션 문장이 없는가**
- [ ] mutant: exec 문안을 재사용하면 죽는가

## Task 7b: 배선 — **능력이 열리는 지점** (라운드55) — ✅ **착지**

**Files:** `packages/mcp-server/src/server.ts` · `packages/mcp-server/test/tunnel-wiring.test.ts`

부품은 다 있다(`resolveAllowedResource` · `createTunnelApprover` · `openTunnel` ·
`createTunnelRegistry`). **이음매가 남았고 라운드55가 거기서 CRITICAL 둘을 찾았다.**

순서(exec `pipeline.ts` 선례를 따른다):

    resolve(동결 튜플) → 미등재면 TUNNEL_NOT_ALLOWED (천장, 묻지 않는다)
    → grants.find(scope)
    → 없으면 승인 (승인자 부재 = APPROVAL_UNAVAILABLE · reject·cancel = DENY)
    → session 이면 mint  (session:false 면 **민트하지 않는다**)
    → openTunnel  → registry.add  → 반환

- [ ] ⚠ **호스트키 검증된 연결을 쓴다** (R55-A1 · CRITICAL). ssh2 는 `hostVerifier` 가
      없으면 **호스트키를 무조건 수락한다**(`kex.js:1194-1196` 실측). exec 은
      `createSsh2Adapter` 가 연결마다 `makeHostVerifier` 를 붙이는데 터널엔 그 자리가
      **없었다.** `ForwardingClient` 에 `forwardOut` 하나뿐이라 `client` 를 자유 주입으로
      두면 미검증 연결이 들어온다.
      **게이트 1·2·3 은 전부 정의역 밖이다** — 연결 경로를 보는 게이트가 없다.
      빨강: 미등록 호스트키로 open → `HOST_KEY_UNKNOWN` · **listen 0회 · forwardOut 0회**
- [ ] ⚠ **`sweep()` 호출자를 부팅이 건다** (R55-A4 · CRITICAL). 실측: `src` 의 sweep 호출
      **0건**, 테스트의 호출 **10건** — **테스트가 대행하므로 배선이 `add` 만 해도 전부
      초록**이다. 그러면 승인 창이 끝난 뒤에도 포워딩이 계속되고 B-115 가 연극이 된다.
      빨강: 핸들러로 연 뒤 **테스트가 `sweep()` 을 부르지 않고** 시계만 넘긴다 →
      리스너가 닫히고 `tunnel.close` 가 남는가
- [ ] `registry.add` 가 던지면 **리스너를 닫는다** — 레지스트리 밖 리스너는 sweep 이 못 닫는다
- [ ] 핸들러 반환에 **`localPort`·`server` 가 없다**(R55-A3). `openTunnel` 은
      `{tunnelId, localPort, server}` 를 주므로 **`{...opened}` 한 줄이면 라운드53
      CRITICAL 이 그대로 착지한다.** 게이트 3 이 미뤄 둔 단언이 여기다.
- [ ] `tunnelId` 길이를 명시한다 — `randomBytes()` 는 인자 없이 **던진다**(실측).
      grant 와 같은 12바이트.
- [ ] 승인자 부재·reject·`abort`·epoch 재확인을 **exec `fail()` 선례**에 맞춘다
- [ ] mutant: hostVerifier 미부착 · sweep 미스케줄 · `session:false` 인데 항상 mint ·
      반환에 `localPort` 포함

### 라운드56이 더한 것 — **내 수정안이 불충분했다**

- [ ] ⚠ **커넥터는 연결마다 `makeHostVerifier` 를 만든다.** "부팅의 `defaultBuildDeps`
      에서 만든다" 는 내 안은 **문법적으로 불가능**하다 — `makeHostVerifier(store, tenantId,
      host: HostConfig)` 가 `HostConfig` 를 요구하는데 부팅엔 어느 호스트인지가 없다.
      그리고 `host-verifier.ts:34-36` 이 적는다: *"verifier 는 연결 하나짜리다 — 재사용하면
      남의 결말을 읽는다."* exec 은 `exec.ts:189` 에서 **연결마다** 만든다.
- [ ] **SSH 사망 시 그 리스너를 닫는다.** rekey 는 재검증을 부르지만(`kex.js:548` 이
      `_hostVerified=false`), **실패하면 소켓만 죽고 리스너는 산다.** 신뢰 저장소에서
      항목을 지워도 **다음 KEX 까지는 안 죽는다** — 그 사실을 문서에 적는다.
- [ ] ⚠ **sweep 시험은 스파이가 아니다.** `expect(setInterval).toHaveBeenCalled()` 는
      콜백이 `() => {}` 여도 · **다른 레지스트리**여도 · 첫 발화 전 `clearInterval` 돼도
      초록이다. `unref` 는 타이머가 산다는 증거가 **아니다**(프로세스가 끝날 수 있다는
      증거일 뿐).
      **최소 단언**: `main`/`registerAll` 을 구동 → **등록된 핸들러로** 열고 →
      **`sweep()` 을 절대 부르지 않고** → **레지스트리가 쓰는 그 시계**를
      `expiresAtMs + graceMs` 너머로 → **그 리스너가 닫히고 그 싱크에 그 `tunnelId` 의
      `tunnel.close` 가 있는가.**
- [ ] **반환 잠금은 MCP 결과 전체**를 직렬화해 본다 — `{tunnelId}` 만 보면 공허하다
      (`content[].text` 에 실릴 수 있다).
- [ ] **선행: [B-120]** — 착지한 `openTunnel` 이 소켓을 안 잇고 `forwardOut` 콜백도 없다.
      **바이트를 하나도 안 나르는데 게이트 2 가 초록이다.** 배선보다 이것이 먼저다.
- [ ] **선행: [B-121]** — `grantId` 필수라 `session:false` 여도 민트하게 떠밀린다

### ⚠ 착지했다 — **실물이 진실원이다**

위 체크박스는 착지 이후 수정을 담고 있지 않다. 실물은 `packages/mcp-server/src/server.ts`
의 `openTunnelOp` 외 · `packages/core/src/ssh/tunnel-connect.ts` · 게이트는
`packages/mcp-server/test/tunnel-wiring.test.ts`(19건)다.

[라운드58](../reviews/2026-09-12-grok-round58-1t-wiring-post.md)이 **여섯을 더 찾았고**
전부 오라클 공백이었다 — 구현 변경 0줄, 단언 여섯. 그중 **M6 은 CRITICAL** 이다:
부팅의 `warn` 을 `process.stdout.write` 로 바꿔도 초록이었고, 그러면 `localPort` 가
**stdio MCP 의 와이어**에 실린다. `installStdoutGuard` 는 `console.log` 만 돌리므로
그 구멍의 정의역 밖이다.

## Task 8: 실패 경로 메시지 — ✅ **착지**

**Files:** `packages/core/src/tunnel/open.ts` · 통합 테스트

- [ ] `AllowTcpForwarding no` 는 **흔하다**(alpine 배포 기본값). ssh2 가 주는
      `Channel open failure: open failed` 를 그대로 내지 않고 그 설정을 지목한다
- [ ] 미등재 자원 = DENY(승인 화면 없음) · 등재됐는데 승인자 부재 = DENY(불변조건 3) —
      **두 코드를 구별**한다

### ⚠ 착지했다 — **실물이 진실원이다**

`tunnelChannelHint` 는 **RFC 4254 숫자 reason 코드**로 판정한다(문자열 아님).
`description` 은 서버가 고르는 자유 문자열이라 그것으로 판정하면 구현마다 갈린다.
그리고 **거부(`APPROVAL_DENIED`)와 물어볼 수 없었던 것(`APPROVAL_UNAVAILABLE`)을**
가른다 — 계획이 적은 "두 코드 구별" 은 미등재/승인불가였고, 그 위에 하나가 더 갈렸다.

덤: **MCP 층에도 거부 코드 유도기를 세웠다**(`packages/mcp-server/test/error-codes.test.ts`).
`core` 쪽 게이트는 `core/src` 만 훑어 핸들러가 던지는 코드가 전수에 없었다.

## Task 9: 통합 — 실 sshd 왕복 — ✅ **착지**

**Files:** `test/docker/Dockerfile.sshd` · `test/integration/tunnel.test.ts`

- [ ] 하네스에 `AllowTcpForwarding yes` (기본이 `no` 다 — 실측)
- [ ] 실 터널로 배너 왕복 · 바이트 수가 `tunnel.close` 에 남는가
- [ ] **피벗 재현 테스트**: 등재되지 않은 dst 는 열리지 않는가

### ⚠ 착지했다 — **실물이 진실원이다**

`test/integration/tunnel.test.ts`(4건). 목적지는 **컨테이너 안의 sshd 자신**이다 —
결정론적 배너를 먼저 보내므로 우리가 아무것도 안 써도 **원격 → 로컬** 방향이 증명된다.

⚠⚠ **`AllowTcpForwarding yes` 는 덧붙이면 죽는다.** alpine 은 92행에 **활성**
`AllowTcpForwarding no` 를 싣고 OpenSSH 는 키워드마다 **첫 값**을 취한다 — 파일 끝에
`yes` 를 붙이면 설정에는 보이는데 `sshd -T` 는 `no` 라고 답한다(실측으로 그 상태를
만들어 봤고, 왕복 테스트 셋이 전부 타임아웃으로 죽었다). `sed` 로 **고쳐 쓰고**,
빌드가 `sshd -T` 로 **실효값을 검사**한다 — 죽은 설정이 초록으로 지나가지 않게.

## 완료 게이트 — ✅ **전부 충족**

- `npm run check` 초록(1340) · `npm run test:integration` 초록(93)
- **게이트 넷이 전부 존재하고 각각 mutant 로 물린다** — 1·2·3 에 **4(이음매)** 가 붙었다.
  앞의 셋은 전부 이음매의 **정의역 밖**이었다(호스트키·sweep·반환 잠금·grant 회수).
- Grok 사후 라운드 **셋**: [57](../reviews/2026-09-11-grok-round57-b120-post.md) ·
  [58](../reviews/2026-09-12-grok-round58-1t-wiring-post.md) ·
  [59](../reviews/2026-09-12-grok-round59-b122-dataplane.md)
- 백로그 B-111 · B-113 · B-114 · B-118 · B-119 · B-120 · B-121 · B-122 `DONE`,
  B-115 `DONE-PARTIAL`(설정 리로드가 없어 `revoke` 호출자가 **도달 불가**),
  **B-123 `DONE`**(로컬 연결 상한 — `tunnels.maxConcurrent` 로 설정에서 온다)

⚠ **라운드 셋의 결말이 갈렸다.** 57·58 은 *"구현은 옳고 오라클이 없다"* 였고(반영이
전부 테스트, 구현 변경 0줄) 59는 **실제 결함 둘**이었다. 차이는 **축**이다 — 앞의 둘은
게이트가 이미 보던 자리를 더 깊이 팠고, 59는 아무 게이트도 안 보던 축을 처음 열었다.
다음 슬라이스의 사전 라운드는 **축을 먼저 세는 것**부터 한다.
