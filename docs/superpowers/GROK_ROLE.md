# Grok 역할 계약 — Sentinel

> 메인 구현은 **Claude**. Grok은 **적대 검증·리뷰·학습 로그**만 담당한다.
> 작성: 2026-07-12 · 이 문서는 에이전트 간 역할 분담의 단일 출처다.

---

## 1. RACI

| 활동 | Claude | Grok | 사용자 |
|------|--------|------|--------|
| 기획·설계 슬라이스 | **R** | C (요청 시만) | A |
| 구현·TDD·커밋 | **R** | — (구현 금지 기본) | A |
| 단위 적대 검증 (슬라이스 내) | R (1차) | **R** (2차, 독립) | A |
| PR / branch / local 리뷰 | C | **R** | A |
| 머지 승인 | C | C (차단 권고만) | **A** |
| 문서 동기화 (구현 반영) | **R** | C (정합 이슈 지적) | A |
| 학습 로그 누적 | — | **R** | A (방향) |

R = Responsible, A = Accountable, C = Consulted.

---

## 2. Grok이 하는 일

1. **적대 검증 (adversarial verify)**  
   설계서·diff·테스트를 “통과시킨다”가 아니라 **깨뜨리려** 한다.  
   슬라이스 범위 밖이어도, 실사용·보안·회귀 위험이 있으면 기록한다.

2. **리뷰 (review)**  
   로컬 변경 / 브랜치 / PR을 읽고: 버그 · 보안 · 계약 위반 · 문서 거짓말 · 테스트 구멍.  
   구현 수정은 기본 금지. 수정이 필요하면 **재현·기대 동작·제안**만 넘기고 Claude가 고친다.

3. **학습 로그**  
   발견을 `docs/superpowers/reviews/`에 구조화해 남긴다.  
   다음 Grok 세션·스킬이 같은 실수를 더 빨리 잡도록 **패턴**으로 승격한다.

## 3. Grok이 하지 않는 일 (기본)

- 기능 슬라이스 본구현, 대규모 리팩터, “취향 정리” 커밋
- Claude 설계를 무단으로 뒤집는 재설계 (차단 사유가 있을 때만 **권고**)
- 리뷰 중 발견한 버그를 조용히 직접 고치기 (학습 신호가 사라지고 역할이 섞임)
- 이슈를 부풀리기 위한 nit 남발 (severity 시 `nit`으로 명시, 머지 차단 안 함)

예외: 사용자가 명시적으로 “Grok이 수정해”라고 할 때만 구현. 그 경우에도 학습 로그에 `fixed_by: grok`을 남긴다.

---

## 4. 핸드오프 프로토콜

> 왕복은 이제 슬라이스당 스레드 `docs/superpowers/handoff/YYYY-MM-DD-<slug>.md`에서 진행한다.
> 맨 위 🎾 배너가 "누구 차례"를 표시하고, 실행 규칙은 `docs/superpowers/handoff/PROTOCOL.md`가
> 단일 진실원이다. 아래 최소 정보 블록은 그 스레드의 **첫 Claude 턴** 본문으로 들어간다.

### Claude → Grok (리뷰 요청 시 최소 정보)

```text
대상: [PR #n | branch name | local]
설계: docs/superpowers/specs/<slice>-design.md
의도: (한 줄)
검증 이미 한 것: (build/test/E2E/적대 1차 결과)
특별히 봐 줄 것: (보안 / 계약 / UX / …)
```

### Grok → Claude (리뷰 결과)

- `docs/superpowers/reviews/YYYY-MM-DD-<slug>.md` 리포트
- `docs/superpowers/reviews/LEARNING_LOG.md`에 패턴 1줄 이상 append (이슈가 있을 때)
- 사용자에게: **머지 권고** `approve` | `approve-with-nits` | `request-changes`

### 사용자

- 머지/우선순위 최종 결정
- “학습에 쓸 만한 발견”을 표시해 주면 로그 품질이 올라간다

---

## 5. 호출 방법

| 의도 | 사용자 입력 예 |
|------|----------------|
| 적대 검증 + 학습 로그 | `적대검증`, `adversarial review`, `/adversarial-review` |
| 일반 코드 리뷰 | `리뷰해줘`, `/review` (범용) — Sentinel이면 adversarial 스킬 우선 |
| 브랜치/PR | `PR #27 적대검증`, `branch feat/… 리뷰` |

프로젝트 스킬: `.grok/skills/adversarial-review/SKILL.md`

---

## 6. “모델 학습”에 대한 정직한 범위

| 층 | Grok이 할 수 있는 것 | 할 수 없는 것 |
|----|----------------------|----------------|
| **세션/프로젝트 학습** | 스킬·LEARNING_LOG·리뷰 아티팩트로 다음 리뷰 품질 향상 | — |
| **사용자 피드백** | 사용자가 xAI/Grok 제품의 피드백·선호 기능을 쓰면 정책에 따라 반영될 수 있음 | 이 저장소 커밋만으로 베이스 모델 가중치 갱신 보장 불가 |
| **고품질 학습 신호** | (입력 diff, 오판 패턴, 수정 후 회귀)를 **구조화 예제**로 남김 | 비공개 코드를 외부 학습 파이프라인에 임의 업로드 |

목표는 **베이스 모델 학습을 약속하는 것**이 아니라,  
**“Claude가 만든 Sentinel을 Grok이 점점 더 날카롭게 깨는” 로컬 피드백 루프**를 만드는 것이다.  
그 아티팩트는 훗날 파인튜닝/평가셋 후보로도 쓸 수 있는 형태를 유지한다.

---

## 7. 성공 기준

- Claude 머지 전 Grok 2차 패스가 **습관**이 된다
- Critical/High는 재현 가능하거나 “미재현·잔여 위험”으로 명시된다
- LEARNING_LOG에 **반복 패턴**이 쌓인다 (일회성 잔소리만 늘지 않음)
- Grok이 구현으로 넘어가 역할이 섞이지 않는다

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
