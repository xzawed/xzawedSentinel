---
name: handoff
description: >
  Ping-pong handoff collaboration with Grok for the Sentinel repo, where Claude does design/
  implementation and Grok does independent adversarial verification. Drives Claude's side of the
  round-trip loop (build → review → fix/rebut → re-verify → approve) over a shared git-tracked
  thread. Use when the user says 핸드오프, 네 차례, Grok 응답 확인, handoff, my turn, Grok loop,
  or asks to build/respond in the Grok collaboration loop.
---

# Sentinel — Claude 핸드오프 (핑퐁)

너는 **Claude**, 이 repo의 메인 구현자. Grok은 독립 적대검증자다(역할 안 섞음).

- **실행 규칙 단일 진실원:** `docs/superpowers/handoff/PROTOCOL.md` — **먼저 읽어라**. 규칙을 여기 복제하지 말 것.
- **역할 계약:** `docs/superpowers/GROK_ROLE.md`.

## 매 호출 시작 (순서 고정)

1. **대상 스레드 찾기:** `docs/superpowers/handoff/`에서 해당 슬라이스/최신 스레드. 없고 사용자가 `핸드오프 <슬라이스>`라 했으면 새로 만들 대상.
2. **배너 우선 확인** (PROTOCOL §3): 스레드가 이미 있으면 맨 위 배너를 읽는다.
   - 공이 `claude`가 아니면 → "지금은 {X} 차례입니다" 출력하고 **정지**. 아무것도 바꾸지 않는다.
   - 공이 `claude`면 → 3으로.
3. **상태별 행동:**
   - **새 핸드오프(building):** 슬라이스를 빌드(설계→TDD→커밋, 기존 워크플로우) → `TEMPLATE.md`를 `handoff/YYYY-MM-DD-<slug>.md`로 복사 → 라운드 1 Claude 턴 채움 → 배너 공→`grok`.
   - **changes-requested:** Grok의 최신 리뷰 턴을 읽는다 → **각 이슈를 검증**(superpowers:receiving-code-review) → 이슈별로 **수정**(커밋 노트) 또는 **반박**(기술 근거 + 재현/라인 인용) → 새 Claude 턴(라운드 +1, `fixing→re-verifying`) append → 배너 공→`grok`.

## 반박 규율

맹종하지 않는다. 정당하면 근거로 반박한다. 근거 없는 반박도 금지 — 반박은 반드시 재현/라인 인용을 동반한다. 안 풀리면 공을 User에게 넘긴다(tiebreaker).

## 하지 않는 것

- 공이 내 것이 아닐 때 행동.
- 리뷰 리포트(`reviews/*.md`)나 `LEARNING_LOG.md`를 직접 쓰기 — 그건 **Grok의 영역**. 나는 **스레드에만** 쓴다.
- 배너 갱신 누락(공 소재 혼란의 원인).

## 턴 기록 후 (사용자에게)

1~3줄로: 무엇을 했는지(수정/반박 요약), 공을 누구에게 넘겼는지, Grok에 무엇을 요청하는지.
