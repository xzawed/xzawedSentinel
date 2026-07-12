# Grok ↔ Claude 핑퐁 핸드오프 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Claude(구현)와 Grok(적대검증)이 git 추적 스레드 위에서 왕복(빌드→적대검증→수정/반박→재검증→승인)으로 협업하도록, 프로토콜 문서 + 대칭 스킬 + 기존 문서 갱신을 만든다.

**Architecture:** 실행 규칙은 `docs/superpowers/handoff/PROTOCOL.md` **한 곳**에만 두고(단일 진실원), Claude 쪽 신규 스킬과 Grok 쪽 기존 스킬이 그 문서를 가리킨다. 왕복은 슬라이스당 `handoff/*.md` 스레드에 살고, 맨 위 🎾 배너가 "누구 차례"를 표시한다. Grok의 적대검증 역할은 유지(역할 안 섞음).

**Tech Stack:** Markdown only. 코드/컴파일 없음. 검증은 spec 대비 정합성 체크 + 최종 드라이런 워크스루.

## Global Constraints

- 설계 근거 단일 출처: `docs/superpowers/specs/2026-07-12-grok-claude-pingpong-handoff-design.md` (이미 작성·승인됨). 이 플랜은 그 spec을 구현한다.
- 실행 규칙 단일 진실원: `docs/superpowers/handoff/PROTOCOL.md`. 두 스킬은 규칙을 **복제하지 말고** 이 파일을 링크만 한다(DRY).
- 상태 집합(정확히 이 7개): `building | awaiting-review | changes-requested | fixing | re-verifying | approved | merged`.
- 배너 문법(정확히 이 두 줄): `> 🎾 **차례: {claude|grok|user}** · 상태: {state} · 라운드 {n} · updated_by: {who}` / `> spec: [..](..) · 리뷰: [..](..)`.
- 라운드 규칙: Claude가 턴을 여는 순간 +1 (최초 빌드=라운드 1).
- 반박 규율: `changes-requested`를 받은 Claude는 superpowers:receiving-code-review 적용 — 검증 후 수정 또는 근거 있는 반박. 맹종 금지. Grok은 rubber-stamp 금지.
- 비밀 금지: 어떤 문서에도 API 키/토큰/비밀번호 금지.
- 브랜치: `feat/grok-handoff-loop`. main 직접 커밋 금지 — PR로 머지(사용자 워크플로우).
- 문서 언어: 한국어(기존 spec/GROK_ROLE와 동일 톤), 스킬 frontmatter의 `description`은 영어 트리거 키워드 포함(스킬 매칭 정확도).

---

### Task 1: 브랜치 + 기반 커밋 + `PROTOCOL.md` (단일 진실원)

**Files:**
- Create: `docs/superpowers/handoff/PROTOCOL.md`
- Seed-commit (기존 미커밋): `docs/superpowers/specs/2026-07-12-grok-claude-pingpong-handoff-design.md`, `docs/superpowers/GROK_ROLE.md`, `docs/superpowers/reviews/`, `.grok/`, `CLAUDE.md`(현재 Agent roles 변경분)

**Interfaces:**
- Produces: `PROTOCOL.md` — 이후 모든 스킬/문서가 링크하는 규칙 원본. 배너 문법·상태 집합·상태 기계·턴 형식·반박 규율·트리거를 정의.

- [ ] **Step 0: 브랜치 생성 + 기반 커밋**

Run:
```bash
cd d:/Source/xzawedSentinel
git checkout -b feat/grok-handoff-loop
git add CLAUDE.md .grok docs/superpowers/GROK_ROLE.md docs/superpowers/reviews docs/superpowers/specs/2026-07-12-grok-claude-pingpong-handoff-design.md
git commit -m "chore(collab): Grok 협업 기반(역할계약·적대검증 스킬·리뷰 로그·핑퐁 설계) 시드"
```
Expected: 브랜치 `feat/grok-handoff-loop` 생성, 기반 파일 커밋됨.

- [ ] **Step 1: `docs/superpowers/handoff/PROTOCOL.md` 작성**

아래 내용 그대로 작성:

````markdown
# 핑퐁 핸드오프 프로토콜 — Sentinel

> Claude(구현)와 Grok(적대검증)이 왕복으로 협업하는 규칙의 **단일 진실원(single source of truth)**.
> `.claude/skills/handoff/`와 `.grok/skills/adversarial-review/`가 이 문서를 가리킨다 — 규칙을 복제하지 말 것.
> 역할 정의는 `docs/superpowers/GROK_ROLE.md`, 이 문서는 **왕복 루프의 실행 규칙**. 설계 근거는
> `docs/superpowers/specs/2026-07-12-grok-claude-pingpong-handoff-design.md`. 작성: 2026-07-12.

## 1. 한눈에

작업 한 단위(슬라이스/PR/토픽)마다 `docs/superpowers/handoff/YYYY-MM-DD-<slug>.md` 스레드 하나.
둘 다 자기 턴에 스레드 전체를 읽고 끝에 자기 턴을 append 한다. 맨 위 🎾 배너가 "누구 차례"를 표시한다.
git이 왕복 전체를 추적하므로 실시간 채널 없이 세션·기계를 넘어 이어진다.

## 2. 배너 (매 턴 갱신)

스레드 맨 위 두 줄. **핸드오프하는 쪽이 갱신한다.**

```
> 🎾 **차례: {claude|grok|user}** · 상태: {state} · 라운드 {n} · updated_by: {who}
> spec: [<slice>](../specs/YYYY-MM-DD-<slug>-design.md) · 리뷰: [report](../reviews/YYYY-MM-DD-<slug>.md)
```

- **차례(ball):** 다음에 행동할 주체 — `claude` | `grok` | `user`.
- **상태(state):** 두 종류.
  - 작업 중(공 보유): `building`(Claude 최초 빌드), `fixing`(Claude 수정/반박).
  - 핸드오프·정지: `awaiting-review` | `changes-requested` | `re-verifying` | `approved` | `merged`.
  - 배너의 상태는 보통 방금 넘긴 핸드오프 상태를 가리킨다.
- **라운드(round):** Claude가 턴을 여는 순간 +1 (최초 빌드=1). 같은 라운드에 Claude 턴과 Grok 응답이 짝을 이룬다.
- **updated_by:** 배너를 마지막으로 갱신한 주체.

## 3. 배너 우선 확인 (필수 · 안전장치)

각 CLI는 호출되면 **먼저 배너를 읽는다.**

- 공이 내 것이 아니면 → "지금은 {X} 차례입니다" 출력하고 **정지**. 스레드/코드를 바꾸지 않는다.
- 공이 내 것이면 → 턴 수행 → 배너 갱신(공 넘기기).

이 규칙이 두 CLI가 실시간으로 서로를 못 봐도 중복 행동을 막는다.

## 4. 상태 기계

```
[building]           Claude 완료 ─────────────▶ [awaiting-review]   (공→Grok)
[awaiting-review]    Grok: 이슈 있음 ──────────▶ [changes-requested] (공→Claude)
                     Grok: 이슈 없음 ──────────▶ [approved]          (공→User)
[changes-requested]  Claude: 수정 또는 반박 ───▶ [re-verifying]      (공→Grok)
[re-verifying]       Grok: 해소됨 ────────────▶ [approved]          (공→User)
                     Grok: 미해소 ────────────▶ [changes-requested] (공→Claude, 루프)
[approved]           User: 머지 ──────────────▶ [merged]  (스레드 아카이브)
```

정지: Grok `approve`(열린 medium+ 없음) → 공=User → 사용자 머지 결정 → `merged`.
반박 미해소 → 공=User (tiebreaker, Accountable).

## 5. 턴 형식

각 턴은 `## 라운드 {n} · {Claude|Grok} · {from}→{to}` 헤더 + 짧은 본문. 위→아래로 PR 대화처럼 읽힌다.

- **Claude 빌드 턴:** 구현 요약 / build·test 결과 / 특별히 볼 것 / `공→Grok`.
- **Grok 리뷰 턴:** 이슈 목록(severity) / 리포트·LEARNING_LOG 링크 / 판정 / `공→Claude|User`.
- **Claude 수정 턴:** 수정(커밋 노트) / 반박(근거) / 재검증 요청 / `공→Grok`.
- **Grok 재검증 턴:** 해소 확인 / 반박 수용·고수 / 판정 / `공→Claude|User`.

## 6. 반박 규율 (양방향)

`changes-requested`를 받은 Claude는 superpowers:receiving-code-review 규율을 적용한다:
각 발견을 검증 → **수정**(커밋 노트) 또는 **반박**(기술 근거 + 재현/라인 인용). 맹종·무근거 반박 금지.
Grok은 수정본을 재공격한다(rubber-stamp 금지). 안 풀리면 User가 tiebreaker.

## 7. Grok이 자기 턴에 남기는 것

- 스레드에 요약 턴(이슈 + 링크).
- 정식 리포트 `docs/superpowers/reviews/YYYY-MM-DD-<slug>.md` (`reviews/TEMPLATE.md` 기반).
- `docs/superpowers/reviews/LEARNING_LOG.md`에 패턴 1줄+ (이슈 있을 때).
- 판정 하나: `approve` | `approve-with-nits` | `request-changes`.

## 8. 트리거

| 대상 | 입력 예 | 동작 |
|------|---------|------|
| Claude | `핸드오프 <슬라이스>` | 빌드 → 스레드 생성(`handoff/TEMPLATE.md`) → 배너 공=Grok |
| Claude | `네 차례` / `Grok 응답 확인` | 스레드 읽기 → 수정 또는 반박 → 배너 공=Grok |
| Grok | `적대검증` | 스레드 읽기 → 공격/재검증 → 리포트+로그 → 배너 공=Claude 또는 User |
| 양쪽 | (아무 턴) | **먼저 배너 확인** — 공이 내 것 아니면 정지 |
````

- [ ] **Step 2: 정합성 검증 (spec 대비)**

Run:
```bash
cd d:/Source/xzawedSentinel
grep -c -E "building|awaiting-review|changes-requested|fixing|re-verifying|approved|merged" docs/superpowers/handoff/PROTOCOL.md
grep -F "🎾 **차례:" docs/superpowers/handoff/PROTOCOL.md
grep -F "receiving-code-review" docs/superpowers/handoff/PROTOCOL.md
```
Expected: 상태 7개 모두 등장(첫 grep ≥1 매칭 라인), 배너 문법 라인 출력, 반박 규율 라인 출력.

- [ ] **Step 3: 커밋**

```bash
git add docs/superpowers/handoff/PROTOCOL.md
git commit -m "docs(collab): 핑퐁 핸드오프 프로토콜 단일 진실원(PROTOCOL.md)"
```

---

### Task 2: `handoff/TEMPLATE.md` (빈 스레드 스캐폴드)

**Files:**
- Create: `docs/superpowers/handoff/TEMPLATE.md`

**Interfaces:**
- Consumes: PROTOCOL.md §2 배너 문법 (라운드 1, 공=grok, 상태=awaiting-review).
- Produces: Claude가 `핸드오프` 트리거 시 복사해 새 스레드를 시작하는 양식.

- [ ] **Step 1: `docs/superpowers/handoff/TEMPLATE.md` 작성**

아래 내용 그대로 작성:

````markdown
<!-- 새 스레드 시작: 이 파일을 handoff/YYYY-MM-DD-<slug>.md 로 복사하고 <...> 채운 뒤,
     매 턴 맨 위 배너를 갱신할 것. 규칙: docs/superpowers/handoff/PROTOCOL.md -->

> 🎾 **차례: Grok** · 상태: awaiting-review · 라운드 1 · updated_by: claude
> spec: [<slice>](../specs/YYYY-MM-DD-<slug>-design.md) · 리뷰: (아직 없음)

## 라운드 1 · Claude · building→awaiting-review
**구현:** <무엇을 만들었나 — 슬라이스/기능 한두 줄>.
**검증(1차):** build <__/__>, test <__/__>, 적대검증 1차 <통과|이슈 N>.
**특별히 볼 것:** <보안 / 계약 / untrusted 입력 / host-fault 등 초점>.
**공→Grok.**

<!-- 이후 턴은 아래에 append. Claude 수정 턴 / Grok 리뷰·재검증 턴 형식은 PROTOCOL §5 참조. -->
````

- [ ] **Step 2: 정합성 검증 (배너가 PROTOCOL 문법과 일치)**

Run:
```bash
cd d:/Source/xzawedSentinel
grep -F "🎾 **차례: Grok** · 상태: awaiting-review · 라운드 1 · updated_by: claude" docs/superpowers/handoff/TEMPLATE.md
```
Expected: 정확히 그 배너 라인 출력(라운드 규칙·상태·공 방향이 PROTOCOL과 일치).

- [ ] **Step 3: 커밋**

```bash
git add docs/superpowers/handoff/TEMPLATE.md
git commit -m "docs(collab): 핸드오프 스레드 빈 양식(TEMPLATE.md)"
```

---

### Task 3: `.claude/skills/handoff/SKILL.md` (Claude 쪽 대칭 스킬)

**Files:**
- Create: `.claude/skills/handoff/SKILL.md`

**Interfaces:**
- Consumes: PROTOCOL.md(규칙), TEMPLATE.md(새 스레드), GROK_ROLE.md(역할).
- Produces: 사용자가 `핸드오프` / `네 차례`라고 할 때 Claude가 배너-우선 확인 → 빌드/수정/반박 → 공 넘기기를 수행하는 스킬.

- [ ] **Step 1: `.claude/skills/handoff/SKILL.md` 작성**

아래 내용 그대로 작성:

````markdown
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
````

- [ ] **Step 2: 정합성 검증**

Run:
```bash
cd d:/Source/xzawedSentinel
grep -F "docs/superpowers/handoff/PROTOCOL.md" .claude/skills/handoff/SKILL.md
grep -F "배너 우선 확인" .claude/skills/handoff/SKILL.md
grep -F "receiving-code-review" .claude/skills/handoff/SKILL.md
head -1 .claude/skills/handoff/SKILL.md
```
Expected: PROTOCOL 링크·배너-우선·반박 규율 라인 출력, 첫 줄이 `---`(유효 frontmatter).

- [ ] **Step 3: 커밋**

```bash
git add .claude/skills/handoff/SKILL.md
git commit -m "feat(collab): Claude 쪽 대칭 핸드오프 스킬(.claude/skills/handoff)"
```

---

### Task 4: `.grok/skills/adversarial-review/SKILL.md` 수정 (재검증 턴 + PROTOCOL 링크)

**Files:**
- Modify: `.grok/skills/adversarial-review/SKILL.md` (섹션 추가 — 기존 워크플로우 보존)

**Interfaces:**
- Consumes: PROTOCOL.md(배너·상태·재검증 전이).
- Produces: Grok이 스레드 배너를 우선 확인하고, 자기 턴을 스레드에 기록하며, `re-verifying` 상태에서 수정본을 재공격하고 배너를 갱신하는 절차.

- [ ] **Step 1: 기존 스킬 끝(“## Output to user (always)” 블록 뒤)에 아래 섹션 추가**

기존 파일의 마지막 코드펜스 뒤에 append. 기존 내용은 건드리지 않는다.

````markdown

## 핑퐁 핸드오프 스레드 (필수)

이 리뷰는 **왕복 루프**의 일부다. 실행 규칙 단일 진실원: `docs/superpowers/handoff/PROTOCOL.md` — 먼저 읽어라.

**매 호출 시작 (배너 우선 확인, PROTOCOL §3):**

1. 대상 스레드 `docs/superpowers/handoff/<...>.md`의 맨 위 배너를 읽는다.
2. 공이 `grok`이 아니면 → "지금은 {X} 차례입니다" 출력하고 **정지**.
3. 공이 `grok`이면 상태별로:
   - **awaiting-review:** 위 워크플로우(공격/리뷰)를 수행 → 스레드에 Grok 리뷰 턴(이슈 + 리포트/LEARNING_LOG 링크 + 판정) append.
   - **re-verifying:** Claude의 수정·반박 턴을 읽는다 → 각 이슈에 대해 **수정본을 독립 재공격**(rubber-stamp 금지) + **반박을 수용/고수**(근거로) → 스레드에 Grok 재검증 턴 append.

**턴 끝 배너 갱신:**

- 열린 medium+ 이슈 있음 → 상태 `changes-requested`, 공→`claude`.
- 열린 medium+ 없음(반박도 해소) → 상태 `approved`, 공→`user`.
- 라운드 번호는 **직전 Claude 턴의 라운드와 동일**하게 유지(같은 라운드의 응답 턴).

정식 리포트(`reviews/*.md`)와 LEARNING_LOG는 기존대로 기록하고, 스레드 턴에서는 **요약 + 링크**만 남긴다(중복 방지).
````

- [ ] **Step 2: 정합성 검증 (섹션 추가됨 + 기존 보존)**

Run:
```bash
cd d:/Source/xzawedSentinel
grep -F "docs/superpowers/handoff/PROTOCOL.md" .grok/skills/adversarial-review/SKILL.md
grep -F "re-verifying" .grok/skills/adversarial-review/SKILL.md
grep -c -F "## " .grok/skills/adversarial-review/SKILL.md
git diff --stat .grok/skills/adversarial-review/SKILL.md
```
Expected: PROTOCOL 링크·`re-verifying` 라인 출력, 섹션 헤더 수 증가, diff가 **추가만**(기존 라인 삭제 0에 가까움).

- [ ] **Step 3: 커밋**

```bash
git add .grok/skills/adversarial-review/SKILL.md
git commit -m "feat(collab): Grok 적대검증 스킬에 재검증 턴+PROTOCOL 연동"
```

---

### Task 5: `docs/superpowers/GROK_ROLE.md` 수정 (섹션 8 신설 + 섹션 4 갱신)

**Files:**
- Modify: `docs/superpowers/GROK_ROLE.md`

**Interfaces:**
- Consumes: PROTOCOL.md(루프·배너).
- Produces: 역할 계약 문서가 왕복 스레드 워크플로우를 반영 — 섹션 4 핸드오프가 스레드를 가리키고, 섹션 8이 루프/배너 의미를 요약.

- [ ] **Step 1: 섹션 4 핸드오프 프로토콜 상단에 스레드 안내 추가**

`## 4. 핸드오프 프로토콜` 헤더 바로 아래에 아래 한 문단을 삽입(기존 Claude→Grok / Grok→Claude 블록은 유지):

````markdown
> 왕복은 이제 슬라이스당 스레드 `docs/superpowers/handoff/YYYY-MM-DD-<slug>.md`에서 진행한다.
> 맨 위 🎾 배너가 "누구 차례"를 표시하고, 실행 규칙은 `docs/superpowers/handoff/PROTOCOL.md`가
> 단일 진실원이다. 아래 최소 정보 블록은 그 스레드의 **첫 Claude 턴** 본문으로 들어간다.
````

- [ ] **Step 2: 파일 끝에 섹션 8 추가**

`## 7. 성공 기준` 블록 뒤(파일 끝)에 아래를 append:

````markdown

---

## 8. 핑퐁 핸드오프 스레드 (왕복 루프)

한 방향 핸드오프(Claude 빌드 → Grok 리뷰 → 끝)를 **왕복 루프**로 확장한다. Grok의 역할은 그대로
(독립 적대검증) — 바뀌는 건 *반복이 자연스럽게 돈다*는 것뿐이다.

- **통로:** 슬라이스당 `docs/superpowers/handoff/<...>.md` 스레드 하나. 둘 다 append.
- **차례 신호:** 맨 위 🎾 배너(`차례/상태/라운드/updated_by`). **배너 우선 확인** — 공이 내 것 아니면 정지.
- **루프:** `building → awaiting-review → changes-requested ⇄ re-verifying → approved → merged`.
- **반박(양방향):** Claude는 Grok 발견을 검증 후 수정 **또는** 근거 있는 반박을 할 수 있다. Grok은
  수정본을 재공격(rubber-stamp 금지). 안 풀리면 사용자가 tiebreaker.
- **아티팩트 분리:** 스레드=빠른 대화(요약+링크). 정식 리뷰 리포트(`reviews/*.md`)와 LEARNING_LOG는
  기존대로 유지, 스레드가 링크만 한다.

실행 규칙 전체는 `docs/superpowers/handoff/PROTOCOL.md`(단일 진실원)를 따른다.
````

- [ ] **Step 3: 정합성 검증**

Run:
```bash
cd d:/Source/xzawedSentinel
grep -F "## 8. 핑퐁 핸드오프 스레드" docs/superpowers/GROK_ROLE.md
grep -F "docs/superpowers/handoff/PROTOCOL.md" docs/superpowers/GROK_ROLE.md
grep -c -F "handoff/" docs/superpowers/GROK_ROLE.md
```
Expected: 섹션 8 헤더 출력, PROTOCOL 링크 출력(섹션 4·8 최소 2회), `handoff/` 참조 ≥2.

- [ ] **Step 4: 커밋**

```bash
git add docs/superpowers/GROK_ROLE.md
git commit -m "docs(collab): GROK_ROLE 섹션 8(핑퐁 스레드)+섹션 4 스레드 연동"
```

---

### Task 6: `CLAUDE.md` 수정 (Agent roles 섹션에 스레드 워크플로우 + 트리거 포인터)

**Files:**
- Modify: `CLAUDE.md` (기존 “## Agent roles (Claude main / Grok adversarial)” 섹션 확장)

**Interfaces:**
- Consumes: PROTOCOL.md, GROK_ROLE.md.
- Produces: 프로젝트 최상위 안내에 왕복 스레드 워크플로우 한 단락 + 트리거 표 포인터.

- [ ] **Step 1: “## Agent roles” 섹션의 마지막 불릿 뒤에 아래를 추가**

`- Treat Grok \`request-changes\` ...` 불릿 바로 다음에 append:

````markdown
- **왕복(핑퐁) 협업:** 슬라이스는 `docs/superpowers/handoff/<날짜>-<slug>.md` 스레드에서
  `빌드 → 적대검증 → 수정/반박 → 재검증 → 승인`으로 오간다. 맨 위 🎾 배너가 차례를 표시하고,
  실행 규칙은 `docs/superpowers/handoff/PROTOCOL.md`(단일 진실원)를 따른다. 트리거 — Claude:
  `핸드오프 <슬라이스>` / `네 차례`, Grok: `적대검증`. Claude 쪽 스킬은 `.claude/skills/handoff/`,
  Grok 쪽은 `.grok/skills/adversarial-review/`.
````

- [ ] **Step 2: 정합성 검증**

Run:
```bash
cd d:/Source/xzawedSentinel
grep -F "왕복(핑퐁) 협업" CLAUDE.md
grep -F "docs/superpowers/handoff/PROTOCOL.md" CLAUDE.md
```
Expected: 두 라인 모두 출력.

- [ ] **Step 3: 커밋**

```bash
git add CLAUDE.md
git commit -m "docs(collab): CLAUDE.md Agent roles에 핑퐁 스레드 워크플로우 포인터"
```

---

### Task 7: 드라이런 워크스루 + PR

**Files:**
- (임시) `docs/superpowers/handoff/2026-07-12-dryrun.md` — 드라이런 산출물(검증용, 커밋 안 함/사후 삭제)

**Interfaces:**
- Consumes: PROTOCOL.md, TEMPLATE.md, 두 스킬.
- Produces: 프로토콜이 자기완결적이고 따라 하기 가능함을 증명하는 완결 스레드 1건 + PR.

- [ ] **Step 1: TEMPLATE로 드라이런 스레드 생성 후 프로토콜만 보고 4턴 진행**

TEMPLATE.md를 `docs/superpowers/handoff/2026-07-12-dryrun.md`로 복사하고, spec §10 시나리오(이슈 2건: 하나 수정·하나 반박 → 재검증 approve)를 **PROTOCOL.md 규칙만 참조**해 라운드 1 Claude→Grok, 라운드 2 Claude(수정+반박)→Grok(approve)까지 손으로 채운다.

- [ ] **Step 2: 드라이런 검증 체크리스트 (각 항목 눈으로 확인)**

- 배너가 매 턴 갱신되고 `차례/상태/라운드`가 상태 기계(PROTOCOL §4)와 일치하는가?
- 라운드 규칙(Claude 턴마다 +1, Grok 응답은 같은 라운드) 지켜지는가? (예상: R1 Claude/R1 Grok/R2 Claude/R2 Grok)
- "배너 우선 확인" 규칙대로, 공이 상대에게 있을 때 아무도 행동하지 않는 흐름이 되는가?
- 반박 턴이 근거(라인/커밋 인용)를 동반하는가? Grok 재검증이 수정본을 재공격+반박 판정을 내리는가?
- 최종 배너가 `차례: user · 상태: approved`인가?

Expected: 모든 항목 예(YES). 한 항목이라도 아니오면 → 해당 규칙이 애매한 것 → PROTOCOL.md를 고치고(Task 1 파일) 재확인.

- [ ] **Step 3: 드라이런 산출물 정리**

Run:
```bash
cd d:/Source/xzawedSentinel
rm docs/superpowers/handoff/2026-07-12-dryrun.md
```
Expected: 임시 드라이런 파일 삭제(스레드는 실제 슬라이스에서만 커밋). 만약 PROTOCOL.md를 고쳤다면:
```bash
git add docs/superpowers/handoff/PROTOCOL.md && git commit -m "docs(collab): 드라이런 반영 PROTOCOL 명료화"
```

- [ ] **Step 4: 전체 정합성 스윕 (플랜 종료 전)**

Run:
```bash
cd d:/Source/xzawedSentinel
echo "=== 규칙 복제 여부(스킬은 링크만) ==="; grep -rF "docs/superpowers/handoff/PROTOCOL.md" .claude/skills/handoff/SKILL.md .grok/skills/adversarial-review/SKILL.md
echo "=== 산출 파일 존재 ==="; ls docs/superpowers/handoff/PROTOCOL.md docs/superpowers/handoff/TEMPLATE.md .claude/skills/handoff/SKILL.md
echo "=== 비밀 스캔(없어야 함) ==="; grep -riE "api[_-]?key|bot[_-]?token|password|webhook" docs/superpowers/handoff/ .claude/skills/handoff/ || echo "clean"
```
Expected: 두 스킬 모두 PROTOCOL 링크 보유, 3개 산출 파일 존재, 비밀 스캔 `clean`.

- [ ] **Step 5: 푸시 + PR 생성**

Run:
```bash
cd d:/Source/xzawedSentinel
git push -u origin feat/grok-handoff-loop
gh pr create --base main --head feat/grok-handoff-loop \
  --title "feat(collab): Grok↔Claude 핑퐁 핸드오프 왕복 루프" \
  --body "$(cat <<'EOF'
## 무엇을
Claude(구현)와 Grok(적대검증)이 git 추적 스레드 위에서 왕복(빌드→적대검증→수정/반박→재검증→승인)으로 협업하도록 프로토콜+스킬+문서를 추가.

## 설계
- spec: docs/superpowers/specs/2026-07-12-grok-claude-pingpong-handoff-design.md
- plan: docs/superpowers/plans/2026-07-12-grok-claude-handoff.md

## 핵심
- 단일 진실원 docs/superpowers/handoff/PROTOCOL.md (배너·상태기계·반박·트리거)
- 슬라이스당 스레드 + 🎾 한 줄 배너("누구 차례") + 배너 우선 확인
- Claude 쪽 신규 스킬(.claude/skills/handoff) / Grok 쪽 재검증 턴 추가
- GROK_ROLE 섹션 8 + CLAUDE.md 포인터
- Grok 역할은 적대검증 유지(역할 안 섞음), Claude 반박 권리로 양방향

## 검증
- spec 대비 정합성 체크(상태 7·배너 문법·반박 규율) 통과
- 드라이런 워크스루로 프로토콜 자기완결성 확인(R1→R2 approve)

🤖 Generated with [Claude Code](https://claude.com/claude-code)
EOF
)"
```
Expected: 브랜치 푸시됨, PR 생성 URL 출력.

---

## Self-Review

**1. Spec coverage** (spec 각 섹션 → 태스크 매핑):
- §2 통로(슬라이스당 스레드) → Task 1(PROTOCOL §1), Task 2(TEMPLATE).
- §3 배너 → Task 1(PROTOCOL §2), Task 2.
- §3 배너 우선 확인 → Task 1(PROTOCOL §3), Task 3·4 스킬 절차.
- §4 상태 기계 → Task 1(PROTOCOL §4).
- §5 반박 규율 → Task 1(PROTOCOL §6), Task 3(스킬).
- §6.1 단일 진실원 → Task 1(PROTOCOL.md).
- §6.2 대칭 스킬 → Task 3(Claude 신규), Task 4(Grok 수정).
- §7 트리거 → Task 1(PROTOCOL §8), Task 6(CLAUDE.md).
- §8 기존 자산 통합 → Task 4(리포트/로그 링크만), Task 5(GROK_ROLE), Task 6(CLAUDE.md).
- §9 산출물 6파일 → Task 1~6이 정확히 그 6개 생성/수정.
- §11 검증(드라이런) → Task 7.
- 갭 없음.

**2. Placeholder scan:** 각 파일 내용은 완전한 실제 텍스트. `<slug>`·`<슬라이스>`·`<__/__>`는 **양식 자리표시**(TEMPLATE/배너 문법의 일부)로 의도된 것 — 플랜의 미완성 표시가 아님. "TODO/TBD/나중에" 없음.

**3. Type/이름 일관성:** 상태 7개·배너 필드명(`차례/상태/라운드/updated_by`)·트리거어(`핸드오프`/`네 차례`/`적대검증`)·파일 경로가 모든 태스크에서 동일. 라운드 규칙(Claude 턴마다 +1)이 PROTOCOL·TEMPLATE·드라이런 체크에서 일치.
