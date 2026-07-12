# Grok ↔ Claude 핑퐁 핸드오프 협업 설계

> Claude(메인 구현)와 Grok(독립 적대검증)이 **자연스럽게 서로 주고받는** 왕복 협업을 하기 위한
> 프로토콜 설계. 기존 한 방향 핸드오프(Claude 빌드 → Grok 리뷰 → 끝)에 **왕복 루프**와
> **누구 차례인지 아는 장치**를 얹는다. Grok의 역할은 적대검증 리뷰어로 **유지**한다(역할 안 섞음).
> 작성: 2026-07-12. 이 문서는 협업 프로토콜의 설계 근거(rationale)이며, 실행 규칙의 단일 출처는
> 구현될 `docs/superpowers/handoff/PROTOCOL.md`다.

## 0. 확정된 결정 (브레인스토밍 결과)

브레인스토밍에서 사용자가 고른 두 갈림길 + 세 세부 선택:

| 결정 | 선택 | 근거 |
|------|------|------|
| Grok 역할 | **적대검증 유지 + 왕복 루프** | 독립 검증이 이 협업의 핵심 가치 → 역할 혼선 회피 |
| 통신 토대 | **repo 안 공유 스레드 파일** | 두 별도 CLI가 실시간 채널 없이 git으로만 왕복 가능 |
| 배너 형식 | **한 줄 사람-먼저 배너** | "자연스러운" 느낌 우선, 기계도 파싱 가능 |
| 스레드 단위 | **슬라이스당 하나** | 컨텍스트 유계 + 슬라이스 워크플로우와 정합 |
| 반박 루프 | **양방향(Claude 반박 가능)** | "서로 주고받는"의 알맹이 — 맹종 아닌 증거 기반 논쟁 |

## 1. 목표와 비목표

**목표**
- Claude ↔ Grok이 **왕복(ping-pong) 루프**로 협업한다: `빌드 → 적대검증 → 수정/반박 → 재검증 → 승인`.
- 각 CLI가 **자기 차례인지 스스로 안다** — 사용자는 짧은 "네 차례" 넛지만 준다.
- 모든 왕복이 **git 추적 아티팩트**로 남아 세션·기계를 넘어 이어진다.
- Claude에게 **반박 권리**를 부여해 진짜 양방향 대화가 되게 한다(맹종 금지).
- 기존 자산(GROK_ROLE.md, 리뷰 리포트, LEARNING_LOG)을 **중복 없이 확장**한다.

**비목표**
- 상대 에이전트를 자동 호출하는 파일-워처/데몬 (트리거는 사용자의 "네 차례").
- 실시간 채널·공유 메모리 서버.
- Grok을 빌더로 전환하거나 역할을 대칭 피어로 만드는 것 (역할 유지).
- 에이전트가 생성하는 타임스탬프 (신뢰 불가 → 라운드 카운터 + git 커밋 시각 사용).

## 2. 통로 — 슬라이스당 스레드 파일

- 경로: `docs/superpowers/handoff/YYYY-MM-DD-<slice-slug>.md`
- 작업 한 단위(슬라이스 / PR / 집중 토픽)마다 스레드 하나.
- **append-only 대화.** 양쪽은 자기 턴 시작 때 스레드 전체를 읽고, 끝에 자기 턴을 추가한다.
- git 추적 → 실시간 채널 없이도 세션·기계를 넘어 이어지고 전체 감사 추적이 남는다.
- 슬라이스별 분리 이유: 컨텍스트가 유계라 둘 다 스레드 전체를 싸게 읽을 수 있고, 끝난 스레드는
  그 슬라이스의 spec·review 옆에 아티팩트로 남는다.

## 3. 턴 신호 — 한 줄 배너 (🎾 "공"이 누구에게)

매 턴, **핸드오프하는 쪽이 배너를 갱신**한다. 사람이 먼저 읽히되 기계도 파싱 가능:

```markdown
> 🎾 **차례: Grok** · 상태: 재검증 대기 · 라운드 2 · updated_by: claude
> spec: [slice-19](../specs/2026-07-13-...-design.md) · 리뷰: [report](../reviews/2026-07-13-slice19.md)
```

- `차례(ball)` = 다음에 행동할 주체: `claude` | `grok` | `user`
- `상태(state)` = 루프 위치. 두 종류로 나뉜다:
  - **작업 중(공 보유) 상태:** `building`(Claude 최초 빌드 중), `fixing`(Claude 수정/반박 중) — 아직 핸드오프 전.
  - **핸드오프·정지 상태:** `awaiting-review` | `changes-requested` | `re-verifying` | `approved` | `merged`.
  - 배너의 `상태`는 보통 방금 넘긴 핸드오프 상태를 가리킨다(예: Claude가 수정을 마치고 넘기면 `re-verifying`).
- `라운드(round)` = 왕복 카운터. **규칙: Claude가 턴을 여는 순간 +1**(최초 빌드 = 라운드 1, 이후 각 수정 턴마다 +1).
  같은 라운드 안에서 Claude 턴과 그에 대한 Grok 응답 턴이 짝을 이룬다. 시각 대신 "몇 번 오갔나"를 표현.
- `updated_by` = 배너를 마지막으로 갱신한 주체

**핵심 규칙 — 배너 우선 확인:** 각 CLI는 호출되면 **먼저 배너를 읽는다.** 공이 내 것이 아니면
"지금은 {X} 차례입니다" 하고 **멈춘다**(중복 행동 방지). 내 것이면 턴을 수행하고 공을 넘긴다.
→ 사용자는 각 CLI에 "네 차례" 한마디만 하면 자동 라우팅된다.

## 4. 왕복 루프 (상태 기계)

```
[building]           Claude 완료 ─────────────▶ [awaiting-review]   (공→Grok)
[awaiting-review]    Grok: 이슈 있음 ──────────▶ [changes-requested] (공→Claude)
                     Grok: 이슈 없음 ──────────▶ [approved]          (공→User)
[changes-requested]  Claude: 수정 또는 반박 ───▶ [re-verifying]      (공→Grok)
[re-verifying]       Grok: 해소됨 ────────────▶ [approved]          (공→User)
                     Grok: 미해소 ────────────▶ [changes-requested] (공→Claude, 루프)
[approved]           User: 머지 ──────────────▶ [merged]  (스레드 아카이브)
```

- **정지 조건:** Grok `approve`(열린 medium+ 이슈 없음) → 공=User → 사용자가 머지 결정 →
  스레드 `merged`로 아카이브. 반박이 안 풀리면 → 공=User(사용자가 tiebreaker, Accountable).

## 5. 반박 규율 — "서로 주고받는"의 알맹이

`changes-requested`를 받으면 Claude는 **superpowers:receiving-code-review** 규율을 적용한다:
각 발견을 검증한 뒤 둘 중 하나 —

- **수정** — 커밋 노트와 함께 고친다.
- **반박** — 기술적 근거로 이견을 제시하거나, 대안을 내거나, "의도된 잔여 위험"으로 수용 표시한다.
  → 공을 Grok에게 되넘겨 Grok이 물러서거나(concede) 고수(hold)한다.

이 반박 권리가 일방향("Grok이 뛰어 → Claude가 얼마나 높이")을 양방향 논쟁으로 바꾼다.
증거로 겨루고, 안 풀리면 사용자가 최종 결정한다. 동시에 Grok은 독립성 유지 — 수정본을 다시
공격하지 rubber-stamp 하지 않는다(기존 adversarial-review 스킬의 anti-pattern 그대로).

**턴 하나의 형식** (스레드가 PR 대화처럼 위→아래로 읽힘):

```markdown
## 라운드 2 · Claude · fixing→re-verifying
**수정:** #1 reparse 체크 추가 (commit abc123), #3 테스트 보강
**반박:** #2 — 이건 의도된 opt-in 동작. 근거: … → Grok 판단 요청
**재검증 요청:** #1·#3 회귀 + #2 판단
```

## 6. 단일 진실원 + 대칭 스킬

### 6.1 `handoff/PROTOCOL.md` — 루프 규칙의 단일 출처

배너·상태·반박·정지 조건 등 실행 규칙은 **한 곳**에만 쓴다: `docs/superpowers/handoff/PROTOCOL.md`.
양쪽 스킬은 이 문서를 "따르라"고 가리키기만 한다(GROK_ROLE.md가 역할의 단일 출처인 것과 같은 DRY
패턴). 프로토콜이 바뀌면 한 파일만 고친다.

### 6.2 대칭 스킬 — Claude 쪽도 스킬을 가진다

지금은 `.grok/skills/`에만 스킬이 있어 프로토콜이 **비대칭**(Grok만 규칙을 앎)이다. 대칭으로 맞춘다:

| 쪽 | 스킬 | 하는 일 |
|----|------|---------|
| Grok | `.grok/skills/adversarial-review/`(기존, 수정) | 공격·리뷰 + **재검증** 턴. PROTOCOL.md 준수 링크 + 재검증 상태 전이 추가 |
| Claude | `.claude/skills/handoff/SKILL.md`(신규) | 배너 읽기 → 내 차례면 빌드/수정/**반박** → 공 넘기기. receiving-code-review 규율 적용 |

두 스킬 모두 얇게: 역할("너는 Claude / 너는 Grok")만 선언하고 실제 규칙은 PROTOCOL.md로 위임.

## 7. 트리거 (사용자가 각 CLI에 치는 말)

| 대상 | 입력 예 | 동작 |
|------|---------|------|
| Claude | `핸드오프 <슬라이스>` | 빌드 → 스레드 생성(TEMPLATE.md 기반) → 배너 공=Grok |
| Claude | `네 차례` / `Grok 응답 확인` | 스레드 읽기 → 수정 또는 반박 → 공=Grok |
| Grok | `적대검증`(기존) | 스레드 읽기 → 공격/재검증 → 리포트+로그 기록 → 공=Claude 또는 User |
| 양쪽 | (아무 턴) | **먼저 배너 확인** — 공이 내 것 아니면 "지금 {X} 차례" 하고 정지 |

## 8. 기존 자산과의 관계 (중복 없음)

- **스레드** = 새 "빠른 대화" 층 (핑퐁이 사는 곳).
- **리뷰 리포트**(`reviews/YYYY-MM-DD-*.md`) + **LEARNING_LOG** = 그대로 유지되는 **내구 아티팩트**.
  스레드는 여기를 *링크*만 한다. Grok은 자기 턴에 스레드 요약 + 정식 리포트 둘 다 기록한다.
- **GROK_ROLE.md** = 새 섹션 8 "핑퐁 핸드오프 스레드"(루프 + 배너 의미) 추가, 섹션 4 핸드오프
  프로토콜을 스레드 기반으로 갱신.
- **CLAUDE.md** = "Agent roles" 섹션에 스레드 워크플로우 한 단락 + 트리거 표 포인터 추가.

## 9. 산출물 (이 설계가 만들/고칠 파일)

```
신규  docs/superpowers/handoff/PROTOCOL.md          ← 루프 단일 진실원 (배너·상태·반박·정지)
신규  docs/superpowers/handoff/TEMPLATE.md          ← 빈 스레드 양식(배너 + 첫 턴 스캐폴드)
신규  .claude/skills/handoff/SKILL.md               ← Claude 쪽 대칭 스킬
수정  .grok/skills/adversarial-review/SKILL.md      ← 재검증 턴 상태 전이 + PROTOCOL 링크
수정  docs/superpowers/GROK_ROLE.md                 ← 섹션 8 신설 + 섹션 4 갱신
수정  CLAUDE.md                                     ← 스레드 워크플로우 포인터
```

## 10. 워크드 예시 — 한 슬라이스의 전체 스레드

프로토콜을 무의미한 추상이 아니라 구체로 못박기 위한 샘플 (`handoff/2026-07-13-slice19-x.md`):

```markdown
> 🎾 **차례: User** · 상태: approved · 라운드 2 · updated_by: grok
> spec: [slice-19](../specs/2026-07-13-slice19-x-design.md) · 리뷰: [report](../reviews/2026-07-13-slice19.md)

## 라운드 1 · Claude · building→awaiting-review
**구현:** slice-19 X 기능. build 0/0, test 260/260 green, 1차 적대검증 통과.
**특별히 볼 것:** 신규 파싱 경로가 untrusted 입력을 어떻게 다루는지.
**공→Grok.**

## 라운드 1 · Grok · awaiting-review→changes-requested
**이슈 #1 (high):** untrusted 입력 Y가 Z 싱크에 이스케이프 없이 도달 — repro: …
**이슈 #2 (medium):** 문서가 A라 주장하나 코드는 B.
상세: [report](../reviews/2026-07-13-slice19.md) · LEARNING_LOG 태그 2건 추가.
**공→Claude.**

## 라운드 2 · Claude · changes-requested→re-verifying
**수정:** #1 이스케이프 추가 (commit abc123) + 회귀 테스트.
**반박:** #2 — 문서는 최신이 맞고 Grok이 옛 커밋을 봄. 근거: main@def456 라인 …
**재검증 요청:** #1 회귀 + #2 재확인.
**공→Grok.**

## 라운드 2 · Grok · re-verifying→approved
**#1 해소 확인**(회귀 테스트 GREEN). **#2 반박 수용**(내 착오, main 재확인).
**판정: approve.** 열린 medium+ 없음.
**공→User (머지 결정).**
```

## 11. 검증 & 성공 기준

이 설계는 코드가 아니라 프로세스라, 검증은 **드라이런 워크스루**로 한다:

- **드라이런:** 위 §10 예시 스레드를 실제로 한 번 굴려본다 — Claude가 `핸드오프`로 스레드를 만들고,
  Grok이 `적대검증`으로 이슈를 스레드에 적고, Claude가 `네 차례`로 수정+반박하고, Grok이 재검증으로
  `approve`까지. 배너가 매 턴 정확히 갱신되고, "배너 우선 확인" 규칙으로 잘못된 차례에 아무도
  행동하지 않는지 관찰한다.
- **성공 기준:**
  - 사용자가 슬라이스 하나를 `핸드오프` → `적대검증` → `네 차례` → `적대검증` → … → `approve`로,
    짧은 "네 차례" 넛지만으로 몰 수 있고 스레드가 하나의 일관된 양방향 대화로 읽힌다.
  - Claude가 정당할 땐 실제로 **반박**한다(맹종 아님), Grok은 수정본을 실제로 **재공격**한다(rubber-stamp 아님).
  - 모든 핑퐁이 git에 흔적을 남기고, LEARNING_LOG에 패턴이 계속 쌓인다.
  - 프로토콜 규칙이 PROTOCOL.md **한 곳**에만 있고 두 스킬은 그것을 가리키기만 한다(중복 0).

## 12. 리스크 & 완화

| 리스크 | 완화 |
|--------|------|
| 배너 갱신 누락 → 공 소재 혼란 | "핸드오프하는 쪽이 배너 갱신"을 PROTOCOL.md 필수 규칙으로, 턴 형식 템플릿에 배너 갱신 포함 |
| 스레드가 리뷰 리포트와 내용 중복 | 스레드는 **요약 + 링크**만, 상세는 리포트에 (역할 분리 명시) |
| Claude 반박이 회피 수단으로 오용 | 반박은 반드시 **기술 근거 + 재현/라인 인용** 필요, 안 풀리면 User가 tiebreaker |
| 프로토콜 규칙이 스킬마다 갈라짐(drift) | 단일 진실원 PROTOCOL.md, 스킬은 링크만 |
| Grok이 수정본을 rubber-stamp | 기존 adversarial-review anti-pattern 규칙 유지 + 재검증도 독립 공격 |
