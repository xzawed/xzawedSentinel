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
> 🎾 **차례: {Claude|Grok|User}** · 상태: {state} · 라운드 {n} · updated_by: {who}
> spec: [<slice>](../specs/YYYY-MM-DD-<slug>-design.md) · 리뷰: [report](../reviews/YYYY-MM-DD-<slug>.md)
```

- **차례(ball):** 다음에 행동할 주체 — `Claude` | `Grok` | `User` (대소문자 무관; 배너 예시는 고유명사처럼 대문자로 표기).
- **상태(state):** 두 종류.
  - 작업 중(공 보유): `building`(Claude 최초 빌드), `fixing`(Claude 수정/반박).
  - 핸드오프·정지: `awaiting-review` | `changes-requested` | `re-verifying` | `approved` | `merged`.
  - **배너의 `상태`에는 핸드오프·정지 상태만 쓴다.** `building`/`fixing`은 배너 값이 아니라 **턴 헤더의 `{from}`**(§5)에만 나타나는 작업 상태다 — 스레드는 핸드오프 시점에만 append 되므로 배너가 `building`/`fixing`으로 남는 일은 없다.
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
재검증 미해소가 **수정 부족**(고친 게 불충분)이면 → 공=Claude(재수정 루프). **반박 교착**(Claude 반박 ↔ Grok 고수로 같은 이슈가 재검증을 2라운드 초과해 넘나들면)이면 → 공=User(tiebreaker, Accountable).

## 5. 턴 형식

각 턴은 `## 라운드 {n} · {Claude|Grok} · {from}→{to}` 헤더 + 짧은 본문. 위→아래로 PR 대화처럼 읽힌다.
`{from}` = 그 턴이 **수행/다루는 상태**, `{to}` = **넘기는 핸드오프 상태**. 각 턴은 아래 정규 형태를 **그대로** 쓴다(임의 변형 금지):

- **Claude 빌드 턴** (`building→awaiting-review`): 구현 요약 / build·test 결과 / 특별히 볼 것 / `공→Grok`.
- **Grok 리뷰 턴** (`awaiting-review→changes-requested` 또는 `→approved`): 이슈 목록(severity) / 리포트·LEARNING_LOG 링크 / 판정 / `공→Claude|User`.
- **Claude 수정 턴** (`fixing→re-verifying`): 수정(커밋 노트) / 반박(근거) / 재검증 요청 / `공→Grok`.
- **Grok 재검증 턴** (`re-verifying→approved` 또는 `→changes-requested`): 해소 확인 / 반박 수용·고수 / 판정 / `공→Claude|User`.

## 6. 반박 규율 (양방향)

`changes-requested`를 받은 Claude는 superpowers:receiving-code-review 규율을 적용한다:
각 발견을 검증 → **수정**(커밋 노트) 또는 **반박**(기술 근거 + 재현/라인 인용). 맹종·무근거 반박 금지.
Grok은 수정본을 재공격한다(rubber-stamp 금지). 안 풀리면 User가 tiebreaker.

## 7. Grok이 자기 턴에 남기는 것

- 스레드에 요약 턴(이슈 + 링크).
- 정식 리포트 `docs/superpowers/reviews/YYYY-MM-DD-<slug>.md` (`reviews/TEMPLATE.md` 기반).
- `docs/superpowers/reviews/LEARNING_LOG.md`에 패턴 1줄+ (이슈 있을 때).
- 판정 하나: `approve` | `approve-with-nits` | `request-changes`. §4의 "해소됨/미해소"도 이 셋으로 기록한다 — 해소됨 → `approve`(잔여 nit만 있으면 `approve-with-nits`), 미해소 → `request-changes`.
- 리포트·LEARNING_LOG는 슬라이스당 **한 파일을 라운드마다 갱신**한다(재검증은 새 섹션 추가; 매 라운드 새 파일을 만들지 않는다).

## 8. 트리거

| 대상 | 입력 예 | 동작 |
|------|---------|------|
| Claude | `핸드오프 <슬라이스>` | 빌드 → 스레드 생성(`handoff/TEMPLATE.md`) → 배너 공=Grok |
| Claude | `네 차례` / `Grok 응답 확인` | 스레드 읽기 → 수정 또는 반박 → 배너 공=Grok |
| Grok | `적대검증` | 스레드 읽기 → 공격/재검증 → 리포트+로그 → 배너 공=Claude 또는 User |
| 양쪽 | (아무 턴) | **먼저 배너 확인** — 공이 내 것 아니면 정지 |
