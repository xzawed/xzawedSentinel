# 라운드76 — `audit.end` 실패 경보의 **범위 결정** (B-140 착수 전)

- **대상**: `core/src/pipeline.ts` 의 `audit.end` 블록 · `PipelineDeps` ·
  `mcp-server/src/register.ts` 의 `createFailureNotifier` · `server.ts` 의 `warn` 배선
- **수단**: `grok_build_delegate` · `sandbox: read-only` · **범위 결정 라운드**
- **시점**: [B-140] 착수 **전**. 라운드75 가 이것을 **별도 변경**으로 분리했고, 그때
  *"[B-137] 과 억제 규칙을 맞춰야 한다"* 를 조건으로 달았다. 이 라운드가 그 맞추기다.
- **묻는 것**: 경보를 **어느 층에서** 낼 것인가. 그리고 억제 상태가 **둘로 갈리는 것**을
  어떻게 막을 것인가.

## 저자 사전 실측

1. `audit.end` 실패는 `catch { auditIncomplete = true }` 로 **삼켜진다** — 던지지 않는다.
   그래서 [B-137] 의 통보기(툴 catch 에 걸려 있다)에 **닿지 않는다.**
2. `audit.begin` 실패는 **던진다** → 툴 catch → 통보기 → stderr. 즉 같은 근본 원인
   (감사가 죽음)이 **경로에 따라 보이기도 하고 안 보이기도 한다.**
3. B-137 의 억제 상태(`seen`)는 `registerAll` 의 클로저에 산다 — `mcp-server` 다.
   core 가 따로 통보하면 **억제 상태가 둘**이 되고 같은 사유가 두 번 찍힐 수 있다.
4. `PipelineDeps` 는 선택 주입(`approver?`·`grants?`·`now?`·`nonceSource?`)을 이미 쓴다.
   반면 B-137 은 `RegisterContext.warn` 을 **필수**로 뒀다 — *"선택이면 잊을 수 있다"*.
5. `auditIncomplete` 는 이미 `structuredContent` 에 실려 툴 층이 볼 수 있다.

<!-- 본문은 응답 회수 후 채운다 (grok-round §2: 껍데기를 위임 전에 만든다) -->
