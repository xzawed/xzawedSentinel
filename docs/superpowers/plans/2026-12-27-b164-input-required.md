# 새 프로토콜 판의 승인(B-164) 실행계획

> **에이전트 작업자에게:** 필수 하위 스킬 — `superpowers:subagent-driven-development`(권장) 또는
> `superpowers:executing-plans` 로 태스크 단위로 구현한다. 단계는 체크박스(`- [ ]`)다.

**목표** MCP `2026-07-28` 판으로 붙은 클라이언트에서도 사람이 승인한다 — 승인한 뒤에는 무엇이 실행되는지를 아무도 바꾸지 못한다. 2025 판의 동작은
그대로다.

**아키텍처** 첫 요청의 파이프라인을 `elicitInput` 에서 세워 두고, 다시 온 요청의 답을 일회용 표로 그 자리에 건넨다. 세우고 잇는 것은
`packages/mcp-server/src/parking.ts` 하나다. 두 판은 `stdio.ts` 의 문 뒤에서 `serveStdio` 가 연다. `core` 는 판을 모른다.

**스펙** [B-164 설계](../specs/2026-12-27-b164-input-required-design.md) — 까닭과 순서표는 전부 거기 있고 여기 옮기지 않는다. 실행자는 **둘 다** 읽는다.
불변조건 문안은 [GOVERNANCE](../GOVERNANCE.md) §2, 순서와 소유자 결정은 [후속 계획](2026-12-26-audit-followup.md)의 18번이다.

**새 의존성은 없다.** SDK 도 올리지 않는다.

## 전역 제약

- **불변조건은 바뀌지 않는다.** 설계 §9 의 표가 이 계획의 계약이다.
- **다시 온 요청의 인자는 견주기만 한다.** 핸들러 · 조립 · 열쇠 만들기에 넘기는 코드가 생기면 멈추고 설계를 다시 읽는다.
- `requestState` 와 `inputResponses` 를 읽는 것은 `parking.ts` 뿐이다. 표를 감사 · stderr · 모델의 글에 싣지 않는다.
- 사람의 거부가 창을 닫는 자리는 `approve/denial.ts` 하나다.
- 새 오류 코드는 없다. `detail.approval` 의 낱말만 셋 는다: `used` · `changed` · `unasked`.
- `parking.test.ts` 는 진짜 SDK 를 stdio 바이트로 몰고 진짜 `registerAll` 과 `runPipeline` 을 쓴다. 손으로 만든 ctx 로는 이 설계의 구멍이 안 보인다.
- **TDD**: 실패 시험 → 실패를 눈으로 확인 → 최소 구현 → 통과 → 커밋 → 변이. 변이 전후로 `git status --short` 가 비어 있고, 치환기는 대상 문자열이
  없으면 실패로 끝난다(`tdd-evidence.md`).
- **커밋**은 `npm run check && git add <파일> && git commit`. PR 마다 `npm run test:integration` 과 CI 초록을 눈으로 본다.
- 보안 경계라 사전 · 사후 적대 검증이 필수다(후속 계획 18번). **라운드 하나에 한 축**이다.

## 소유자에게 물을 것 — 언제까지

**둘 다 답을 받았다**(2026-12-28 — 설계 §15).

| 설계 §15 | 언제 필요한가 |
|---|---|
| 2 — 늦은 거부 · 모르는 표의 거부 · 늦은 Esc 의 뜻 | **PR B 의 Task 5 앞.** 답이 다르면 그 태스크의 표 두 줄과 Task 3 의 `declineAll` 이 바뀐다 |
| 1 — 실제 클라이언트로 눌러 보기 | **PR C 의 병합 앞.** 화면 앞에 사람이 있어야 한다 |

## PR 단위

| PR | 태스크 | 병합하면 사용자에게 |
|---|---|---|
| A 전송 | 1 · 2 | 바뀌는 것이 없다. 겹친 요청 id 만 거절된다([B-185]) |
| B 세우기 | 3 · 4 · 5 · 6 | 새 판은 여전히 거절된다. 바뀌는 문안은 셋이다: 명령 자리의 거절 · 되풀이 경고 · 답이 없거나 양식과 맞지 않을 때의 까닭(`form`) |
| C 열기 | 7 · 8 · 9 | 새 판으로 붙는다. **이 PR 만 되돌리면 다시 닫힌다** |

앞의 것이 병합된 뒤에 다음을 연다. A 와 B 는 새 판의 요청을 거절하는 지금의 시험을 그대로 초록으로 둔다 — 그것이 "아직 안 열렸다" 의 증거다.

---

## PR A — 전송

> ⚠ **구현했다 — 실물(`stdio.ts` · `cli.ts`)이 진실원이다.** 아래는 근거용이고, 만들면서 고친 것은 「달라진 것」에 적었다.

### Task 1: `serveStdio` 로 옮긴다 — 옛 판만

**고침:** `packages/mcp-server/src/stdio.ts` · `packages/mcp-server/src/cli.ts` · `packages/mcp-server/test/stdio.test.ts` · `test/integration/process-survival.test.ts`
**새로:** `packages/mcp-server/test/stdio-factory.test.ts` — SDK 의 진입점을 바꿔 끼우는 시험. 진짜 SDK 로 도는 파일과 섞지 않는다

**인터페이스** — `connectStdio` 는 약속 대신 둘을 준다:

```ts
connectStdio(server, sinks, transport?): { readonly started: Promise<void>; hangUp(): void }
```

- `started` 는 **감싼 전송의 `start()` 약속**이다. `serveStdio` 는 그 실패를 삼킨다. `cli.ts` 의 `connect` 가 이것을 돌려준다.
- `hangUp` 은 전송을 닫는다. `serveStdio` 의 손잡이를 닫지 않는다(설계 §7).
- 팩토리는 문이 `initialize` 를 넘긴 뒤의 옛 판에만 서버를 준다. 아니면 **`sinks.warn` 한 줄 뒤에** 던진다.
- 문의 판정은 지금 그대로다 — `server/discover` 는 `-32601`, 새 판은 `-32022`.

**달라진 것** — 처음 계획대로 옮기기만 하면 지금 되던 것 둘이 깨진다:

- `initialize` 앞의 알림은 문이 버리고 `ping` 은 문이 답한다. 넘기면 `serveStdio` 가 옛 판으로 굳으면서 팩토리의 확인에 걸린다.
- **새 판의 봉투를 실은 `initialize`** 는 판 주장을 떼고 넘긴다. 지금은 옛 판으로 붙는데, 그대로 넘기면 SDK 가 새 판으로 갈라 `-32603` 이 된다.

설계 §8 의 표가 틀렸던 것이 하나 더 있다. 표는 `initialize` 가 거절된 **뒤의** 알림까지 버리라고 했다. 거기 붙어 온 요청이 이미 돌고 있을 수 있고, 버리면 그 취소가
닿지 않는다 — 전처럼 넘긴다.

**받아들인 차이** — `serveStdio` 는 한 덩이로 온 메시지를 하나씩 쉬어 가며 넘긴다. 요청과 취소 사이에 다른 메시지가 여럿 끼면 취소가 전보다 늦게 닿는다. 무엇이 달라지는지는
설계 §13 이 갖는다.

그리고 `serveStdio` 가 전송을 시작하지 않으면 `connectStdio` 가 던진다 — 기다릴 약속이 없는 것을 부팅 성공으로 읽지 않는다. 서버는 하나만 받는다. 둘로 바꾸는 것은
Task 6 이다.

- [x] **시험을 쓴다**
  - `start` 가 거절하는 전송 → `started` 가 거절된다. `boot.test.ts` 의 「전송 연결이 던져도 exit(1) 한다」 와 이어진다. `cli.ts` 가 그것을 기다리는지는 실물 CLI 로 잰다.
  - 도는 요청이 있고 stdout 이 막힌 채 `hangUp()` → 그 요청의 신호가 바로 중단된다.
  - 팩토리의 두 번째 확인을 억지로 어긋나게 한다 → `warn` 에 한 줄, 요청에는 `-32603`.
  - 글자 게이트를 바꾼다: `serveStdio` 는 `stdio.ts` 에만 있고, `cli.ts` 는 `connectStdio` 를 부른다.
- [x] **실패를 본다 → 구현한다 → 통과를 본다.** 나머지 2025 시험(양식 · 시한 · 능력 없음 · 떠난 클라이언트 · 거부 뒤의 취소)은 **고치지 않고** 초록이어야 한다.
- [x] **변이** — `started` 를 `Promise.resolve()` 로 · `hangUp` 이 손잡이를 닫는다 · 팩토리의 확인을 지운다 · `warn` 없이 던진다 · 거절된 `initialize` 를 연 것으로 친다.

### Task 2: 진행 중인 요청 id 를 다시 쓰면 거절한다 ([B-185])

**고침:** `packages/mcp-server/src/stdio.ts` · `packages/mcp-server/test/stdio.test.ts` · `docs/superpowers/backlog.md`

- [x] **시험을 쓴다** — 겹친 id 는 `-32600` 이고 툴에 닿지 않는다 · 그 뒤 stdin 을 닫으면 앞의 명령이 바로 `ABORTED` 다 · 답이 나간 id 는 다시 쓸 수 있다(오탐
  가드) · 취소되어 답이 없는 id 는 연결이 끝날 때까지 쓴 것이다 · 문자열 `"1"` 과 숫자 `1` 은 다른 id 다 · 서버가 보낸 질문과 그 답의 id 는 세지 않는다(서버도 0 부터
  센다) · 문의 거절은 앞 요청의 답이 아니다.
- [x] **실패를 본다 → 구현한다 → 통과를 본다.**
- [x] **변이** — 거절을 지운다 · 답이 나가도 안 지운다 · id 를 글자로 바꿔 견준다 · 문의 거절을 앞 요청의 답으로 센다 · 두 방향의 id 를 섞는다 · 취소가 id 를 푼다.

**PR A 를 끝내는 조건** — `npm run check` 와 통합 시험(`process-survival` · `cli-smoke`) 초록, 변이 전부 사멸, 사후 라운드 하나(축: 전송을 닫는 순서와 문).

---

## PR B — 세우기

> ⚠ **구현했다 — 실물(`parking.ts` · `denial.ts` · `server.ts` 의 `main`)이 진실원이다.** 아래는 근거용이다. 사후 검토는 라운드146 · 147 이다. 소유자 질문 2 는 권고대로 정해졌다(설계 §15).

### Task 3: `core` — 묶인 거부와 답의 기록

**새로:** `packages/core/src/approve/answer-refusal.ts`
**고침:** `packages/core/src/approve/types.ts` · `denial.ts` · `grant.ts` · `packages/core/src/pipeline.ts` · `packages/core/src/transfer/run.ts` ·
`packages/core/src/index.ts` · 그 시험들(`grant` · `pipeline` · `transfer-run`)

```ts
denial(message, grants, who, request?): (after?: 'timeout' | 'used') => SentinelError   // 묻기 전에 묶는다
deniedUnasked(grants, { tenantId, principalId }): SentinelError              // 모르는 표의 거부
GrantStore.declineAll({ tenantId, principalId }): number                     // 그 사람의 exec 창 전부
recordAnswerRefusal(audit, { tenantId, principalId, tool, host }, e): void   // op: 'approval.answer'
```

승인 요청(명령 · 전송)에 `refuse` 가 **필수 필드**로 든다. 제때 온 거부도 같은 함수를 부른다 — `deniedByHuman` 은 사라졌다. 터널도 같은 이름을 쓰고 있어 묶는 자리는 이 태스크에서 함께 옮겼다.

- [x] **시험을 쓴다**
  - `declineAll` 이 모든 호스트의 `exec` 창을 닫고 수를 돌려준다. 다른 principal · 다른 테넌트의 창과 터널 창은 그대로다.
  - 승인자가 `req.refuse()` 를 나중에 부르면 그 호스트의 창이 닫히고 그 명령은 새 창을 못 탄다. 명령 · 전송 둘 다. 호스트 id 를 다른 정규형으로 불러도 같다.
  - `refuse('used')` 의 감사에 `approval: 'used'` 가 있고, 문장이 앞의 것이 돌았을 수 있다는 것과 `ssh_tunnel_close` 를 말한다. 300자를 넘지 않는다.
  - 기록이 던져도 거부가 나온다. 호스트 이름은 정제되고, 스크립트와 env 는 실리지 않는다.
  - `form` 의 문장이 답이 없을 때도 맞다.
- [x] **실패를 본다 → 구현한다 → 통과를 본다.** 제때 온 거부의 감사와 문장은 **지금과 글자까지 같아야 한다.**
- [x] **변이** — 요청의 열쇠를 빼고 묶는다 · 인자의 이름으로 묶는다 · `declineAll` 이 principal 을 안 본다 · 터널 창도 닫는다 · 낱말을 뺀다.

### Task 4: `parking.ts` — 세우는 쪽

**새로:** `packages/mcp-server/src/parking.ts` · `packages/mcp-server/test/parking.test.ts`
**고침:** `packages/mcp-server/src/server.ts`(`elicitInput` 옵션의 `refuse`, 터널) · 승인자 셋 · `packages/mcp-server/src/approver/unavailable.ts`

설계 §3-1 의 순서 그대로다. 다시 온 요청은 이 태스크에서 **전부** `unasked` 로 거절한다.
`grants` · `now` · `size.settled` 는 그것을 쓰는 Task 5 가 더한다.

- [x] **시험을 쓴다** — 설계 §12 에서 첫 요청의 줄: 묻기 전의 답(빈 객체 · `__proto__`) · 첫 요청과 취소를 한 덩이로 · 못 그리는 클라이언트(없음 · `url` 만 · 빈
  `elicitation`) · 만료 · 자리가 비는지(명령 · 전송 · 터널) · 질문 끝의 시각 · 끊기와 `size.live`.
- [x] **실패를 본다 → 구현한다 → 통과를 본다.**
- [x] **변이** — 그 줄들의 것 전부. 자리 줄은 「시한에 파이프라인을 깨우지 않는다」, 끊기 줄은 「도는 집합에서 안 뺀다」가 `size.live` 에서 죽는지 본다.

⚠ `finished` 에 빈 `catch` 를 달지 않는다. `Promise.race` 가 이미 듣고 있어 지워도 아무 시험도 안 죽는다(실측).

### Task 5: `parking.ts` — 잇는 쪽

**고침:** `packages/mcp-server/src/parking.ts` · `packages/mcp-server/test/parking.test.ts`

설계 §3-2 의 표가 순서의 계약이다. 표를 꺼내 없애기까지 `await` 가 없다.

Task 4 가 남겨 여기서 한 것 — 가운데 둘은 소유자 질문 2 의 결정(설계 §15)이다:

- `grants` 와 `now` 를 받고 `size.settled` 를 센다. 기다리는 목록은 답 · 시한 · 묶인 거부 · 견줄 인자를 든다.
- 질문 끝의 줄에 "거부는 늦어도 받는다" 를 더했다.
- 모르는 표의 **거부**는 `deniedUnasked` 다 — `APPROVAL_DENIED` 이고 모든 호스트의 창을 닫는다.
- 되풀이되는 `warn` 을 누르는 것은 부르는 쪽이다(`onceByReason`). Task 6 이 부팅에서 감쌌다.

- [x] **시험을 쓴다** — 설계 §12 의 나머지 줄 전부. 아래는 빠뜨리기 쉽다:
  - `__proto__` 는 **살아 있는 표와 함께** 보내야 프로토타입으로 읽는 구현이 갈린다. 표가 없으면 두 구현이 같은 답을 낸다.
  - 늦은 `cancel` 은 판정하는 자리가 둘이다 — 타이머가 이미 끝낸 표와, 타이머가 늦어 `now` 로 가려지는 표. **하나만 시험하면 다른 쪽의 변이가 산다**(실측).
  - 늦은 거부는 명령 · 터널 · 전송 셋 다.
  - 만료된 표 뒤로 쓴 표 999개 · 1,000개. 시한은 주입한 시계로 넘긴다.
  - 같은 표에 승인과 거부를 한 덩이로 → 명령은 돌고, 창은 닫히고, 답은 `used` 를 말한다. 터널도.
  - 업로드: 기다리는 사이 파일을 바꿔도 화면에 보인 sha256 의 버퍼가 간다.
- [x] **실패를 본다 → 구현한다 → 통과를 본다.**
- [x] **변이** — 설계 §12 의 오른쪽 칸 전부.

### Task 6: 서버 둘을 부팅에서 만든다

**고침:** `packages/mcp-server/src/server.ts` · `cli.ts` · `stdio.ts`(서명만) · `packages/mcp-server/src/approver/elicit.ts` · `boot.test.ts` · `approver.test.ts` ·
`stdio.test.ts` · `stdio-factory.test.ts`(서명만) · `packages/core/test/structure-gates.test.ts`
**새로:** `packages/mcp-server/test/boot-modern.test.ts` · `packages/mcp-server/test/helpers/modern-client.ts`

- `connect` 가 `(legacy, modern)` 을 받는다. `connectStdio` 는 둘을 받되 문은 새 판을 계속 거절한다.
- 두 서버가 `deps` · 자리 · 창 · 터널을 나눠 갖는다. 둘 다 `inputRequired: { legacyShim: false }` 다.
- `onShutdown` 은 `parking.hangUp()` 뒤에 터널을 닫는다.
- 명령의 `TOO_MANY_IN_FLIGHT` 문장 끝에 "승인 화면이 쥔 자리는 사람이 답하거나 화면이 만료되면(길어야 5분) 빈다" 를 더한다. 수는 `APPROVAL_TIMEOUT_MS` 에서 온다.
- 되풀이 경고의 「화면이 이미 떠 있습니다」를 「이미 승인을 기다리고 있습니다」로 고친다.

- [x] **시험을 쓴다** — 새 판 서버의 등록이 던지면 종료 1 · 모든 툴이 떠도는 표를 거절한다(`ALL_TOOLS` 전수) · 새 판에서 연 창을 옛 판 서버가 타고 새 판의 거부가
  그것을 닫는다 · 종료 훅이 도는 명령을 **터널을 닫기 전에** 끊고, 기다리던 승인은 `ABORTED` 로 남는다 · 두 문장.
  감사의 순서로는 재지 않는다: 터널은 그 자리에서 닫고 적지만 `ABORTED` 는 깨어난 파이프라인이 적으므로 그 줄이 뒤에 온다. 순서가 지키는 것은 줄이 아니라 유예다.
- [x] **실패를 본다 → 구현한다 → 통과를 본다.**
- [x] **변이** — 새 판 등록기를 감싸지 않는다 · 모드 하나를 감싸지 않는다 · 창을 서버마다 만든다 · 끊는 순서를 바꾼다 · `legacyShim` 을 켠다.
- [x] **구조 게이트** — `requestState` · `inputResponses` 는 `parking.ts` 에만, `elicitInput` 을 부르는 것은 승인자 셋뿐.

**PR B 를 끝내는 조건** — `npm run check` 초록, 설계 §12 의 변이 전부 사멸(기록을 PR 에 남긴다), 새 판의 요청이 여전히 거절된다(`stdio.test.ts` 의 그 넷이 그대로다), 사후
라운드 둘(축: 잇는 순서 · 늦은 거부와 창).

---

## PR C — 열기

> ⚠ **Task 7 · 8 은 구현했다 — 실물(`stdio.ts` 의 `judge` 와 그 시험들)이 진실원이다.**

### Task 7: 문을 두 판으로

**고침:** `packages/mcp-server/src/stdio.ts` · `packages/mcp-server/test/stdio.test.ts` · `stdio-factory.test.ts`(새 판의 요청은 문을 안 지나도 새 판의 서버가 받는다) ·
`boot-modern.test.ts` 와 `helpers/modern-client.ts`(새 판도 제품의 문을 지난다)
**새로:** `packages/mcp-server/test/stdio-order.test.ts`

설계 §8 의 표가 계약이다. 판정은 SDK 의 `classifyInboundRequest` 를 부르고 **판의 이름까지** 본다. 표에서 하나를 바로잡았다: 판이 정해지기 전의 알림은 봉투를 실었어도
버린다. 넘기면 SDK 가 그것으로 새 판에 굳는다.

- [x] **시험을 쓴다** — 표의 줄마다 하나, 그리고 여는 순서의 전수(메시지 스물한 가지의 둘 · 셋짜리)를 문과 진짜 `serveStdio` 에 태운다. 단언은 셋이다: 답 없는 요청 0 ·
  팩토리의 두 번째 확인에 걸린 것 0 · 능력을 모르는 채 돈 것은 깨진 `initialize` 와 한 덩이인 것뿐. 새 판을 거절하던 네 시험은 여기서 뒤집힌다. 전부 거절하는 문도 그 셋을
  지나므로 **두 판이 실제로 열린 순서**를 함께 단언한다.
- [x] **실패를 본다 → 구현한다 → 통과를 본다.** 2025 회귀 시험은 고치지 않는다.
- [x] **변이** — 설계 §12 의 `stdio.test.ts` 문단 전부.

### Task 8: 실물 CLI 로 두 판을 잰다

**고침:** `test/integration/cli-smoke.test.ts` · `test/integration/process-survival.test.ts`

- [x] `discover` → 질문 → 답 · 탐침 없는 새 판 · `discover` → `initialize` → 질문.
- [x] 승인이 기다리는 중의 stdin 닫힘과 SIGTERM — **두 판 모두**. `ABORTED` 가 남고 정해진 코드로 끝난다. SIGTERM 은 자식 안에서 낸다 — Windows 에는 처리할 수 있는
  신호가 없다. 진짜 신호는 전부터 있던 시험이 Linux 에서 본다.
- [x] 같은 상태 디렉터리로 두 프로세스를 동시에. 끝난 뒤 `audit verify` 가 0 이다.
- [x] 버려진 업로드 화면 둘 → 셋째가 `TOO_MANY_IN_FLIGHT` 이고, 시한 뒤에는 묻는다.

### Task 9: 문서와 실제 클라이언트

**고침:** `docs/operator-guide.md` · `packages/mcp-server/test/operator-guide.test.ts` · `CLAUDE.md` · `docs/superpowers/backlog.md` · 1-B 설계의 승인자 절. 새 판은 물을 수 없다고 적은 주석은
Task 7 이 고쳤다

- [x] 가이드 · `CLAUDE.md` · 1-B 설계. 고칠 자리는 설계 §16 이 갖는다. 가이드에서 셋을 잊지 않는다: 새 판에서 양식을 못 그리는 클라이언트의 증상은 `-32021` 이다 · 「새 판이면 옛 빌드다」는 거짓이 된다 · 버려진
  화면에는 답할 수 없으니 자리는 시한이 비운다. 가이드가 옮겨 적은 서버의 글자와 `approval` 낱말의 표는 `operator-guide.test.ts` 가 대조한다.
- [x] 백로그의 이 항목. [B-185] 는 PR A 에서 닫혔다.
- [x] **소유자와 함께 누른다**(설계 §15 의 1) — 소유자가 병합의 조건에서 뺐고, 뒤에 소유자의 위임으로 가상 터미널에서 쟀다([B-211] · 결과는 설계 §13). 먼저 새 판으로 붙었는지 본다 — `MCP_PROTOCOL_NEGOTIATION=auto` · 접속 기록의 `negotiatedProtocolVersion`(화면 끝의 "까지 유효하다"
  줄은 Claude Code 가 접는다). 안 맞으면 여섯을 눌러 봐야 옛 판을 잰 것이다. 승인 · 거부 · 늦은 승인 · 늦은 거부 · 1분 넘는 명령은 클라이언트의 훅이 답하게 해서 이미 쟀다(설계 §13).
  사람이 볼 것은 화면의 끝줄 · Esc · 만료된 화면이다. 감사 줄을 함께 남긴다.
- [x] ([B-211]) Esc 는 바로 `cancel` 을 보낸다 — 자리가 시한까지 차지 않는다.

**PR C 를 끝내는 조건** — `npm run check` · 통합 시험 · CI 초록, 실제 클라이언트의 여섯이 새 판에서 통과(Esc 는 [B-211] 로 옮겼다), 사후 라운드 하나(축: 문과 여는 순서), 백로그 B-164 와 B-185 의 줄이 전부 처분됐다.
