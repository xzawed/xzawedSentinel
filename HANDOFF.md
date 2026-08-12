# 인수인계 — 다른 PC에서 이어서 작업하기

> 최종 갱신 **2026-08-12** · HEAD 기준 A단계 Task 4 완료 · 다음은 **Task 5(allowlist 매칭 엔진)**
>
> 이 문서는 "클론 → 같은 환경 → 다음 한 걸음" 까지만 다룬다. 설계 근거는 스펙, 실행 순서는 계획,
> 미해결은 백로그, 검증 기록은 reviews/ 에 있다 — 이 문서는 그 넷의 진입점이다.

---

## 1. 한 눈에 보는 현재 상태

| 항목 | 상태 |
|---|---|
| 단계 | 슬라이스 1 · **A단계** (뼈대 + 무승인 경로) |
| 태스크 | 13개 중 **1~4 완료**, 5~13 미착수 |
| 서브단계 | **A0 진행 중** (A0 = Task 1~6 + 9메모리싱크 + 11가짜어댑터) |
| 코드 | `packages/core` 만 존재 (714행). `packages/mcp-server` · `test/` 는 **아직 없다** |
| 게이트 | `npm run check` **초록 — 359/359** |
| 백로그 | 44건 (DONE 8 · PLANNED 32 · DEFERRED 2 · OPEN 2) |
| 치명 | **0건** (라운드 19 기준) |

**다음 한 걸음**: [계획 Task 5](docs/superpowers/plans/2026-08-10-sentinel-ssh-phase-a.md) —
단, 아래 §4 의 차단 사항을 먼저 처리해야 한다.

---

## 2. 환경 재현

### 2-1. 클론과 설치

```bash
git clone https://github.com/xzawed/xzawedSentinel.git
cd xzawedSentinel
npm install --ignore-scripts     # ← --ignore-scripts 필수 (R10 공급망)
npm run check                    # 359 passed 가 나와야 정상
```

`package-lock.json` 은 커밋돼 있다. **의존 상향은 반드시 별도 커밋으로만 한다**(R12, B-17 참조).

### 2-2. 검증된 버전 (이 저장소가 실제로 돌아간 조합)

| | 버전 |
|---|---|
| Node | **v24.14.1** (`engines: >=20`) |
| npm | 11.19.0 |
| typescript | 5.9.3 (`^5.7.0`) |
| vitest | **4.1.10** — 2.x 로 내리면 `test.projects` 문법이 깨지고 npm audit critical 1건이 되살아난다 |
| zod | 4.4.3 |
| eslint | 9.39.5 · typescript-eslint 8.67.0 |
| @types/node | 22.20.1 |

### 2-3. 스크립트

```
npm run typecheck        tsc -b + tsc -p tsconfig.test.json   (테스트도 타입체크한다)
npm run lint             eslint . --max-warnings 0
npm test                 vitest run --project unit
npm run test:integration ⚠ 현재 fail-open — §4-2 참조
npm run check            typecheck && lint && test            ← 커밋 전 필수
```

### 2-4. 셸 의존 검증 환경 (중요)

이 프로젝트의 보안 경계는 POSIX 인용기이고, 그 정확성은 **실제 셸**로만 증명된다.
개발 환경이 Windows 여서 여기서 무엇을 잴 수 있는지 실측해 두었다:

| 셸 | 이 PC(Windows + Git Bash) | 비고 |
|---|---|---|
| `dash` | ✅ `/usr/bin/dash` | 데비안·우분투 기본 `/bin/sh`. **여기서 잴 수 있다** |
| `bash` | ✅ `/usr/bin/bash` | |
| `busybox ash` | ❌ 부재 | **Task 13 Docker 하네스가 유일한 경로** |
| Docker | ✅ 29.7.2 설치됨 | 하네스 이미지는 아직 없음 |

> **규칙**: 셸 동작을 문서에 적을 때는 **어느 셸의 어느 버전으로 쟀는지 함께 적는다**
> (5축 감사 M-2). 이 규칙은 신설 이후에도 여러 번 위반됐다(FC-1) — 지키지 않으면
> 그 문장은 실측이 아니라 전언이다.

---

## 3. 이번 세션(2026-08-12)이 한 일 — 라운드 19

**전체 문서·코드 정밀 교차검증.** 결과는 두 파일에 있다:

- [reviews/2026-08-12-round19-multiagent-full-audit.md](docs/superpowers/reviews/2026-08-12-round19-multiagent-full-audit.md) — 판정·점수·권고
- [reviews/2026-08-12-round19-findings-appendix.md](docs/superpowers/reviews/2026-08-12-round19-findings-appendix.md) — 발견 154건 전문

| | |
|---|---|
| 수단 | Claude 다중 에이전트 43개(탐색 14 · 적대적 반증 22 · 채점 6 · 완전성비평 1) + Grok Build 독립 라운드 + 저자 직접 실측 |
| 규모 | 서브에이전트 토큰 4.48M · 툴 호출 1,413 · 77분 |
| 결과 | 발견 **154건** · 반증 통과 22건(확정 8 · 부분 14 · **기각 0**) · **치명 0** |

**문서별 점수** (정합성25·정확성25·완전성15·실효성25·추적성10 가중):

| 문서 | 종합 | 등급 |
|---|---:|:--:|
| 계획 phase-a.md | 51.0 | **F** |
| GOVERNANCE.md | 56.8 | D |
| backlog.md | 58.0 | D |
| reviews/ | 59.1 | D |
| 스펙 slice1-design.md | 65.3 | C |
| 코드 + 테스트 | 70.0 | C |

Grok 이 같은 5축을 독립으로 매긴 결과 **순위가 100% 일치**했고(계획 최하 → 코드 최상)
둘 다 `실효성` 을 여섯 대상 중 다섯에서 최저축으로 지목했다. **집행자가 0개**라는 뜻이다 —
`.github/` 없음, git hook 없음, 기계 집행은 eslint 의 stdout 룰 하나뿐.

**코드에는 새로 열린 보안 경계가 없다.** 구현된 714행은 세 갈래 공격(인용 탈출 · 정규화 우회 ·
테넌트 격리)을 전부 견뎠고 허위 `DONE` 은 8건 중 0건이었다. 결함은 전부 문서·추적에 있고,
그 문서가 곧 다음에 타이핑될 코드라는 점에서 무해하지 않다.

---

## 4. Task 5 착수 전 차단 사항

### 4-1. B-6(ReDoS)의 `DEFERRED` 가 무효다 — 최우선

연기 근거는 "4096 유계는 완화이지 제거가 아님" 이었다. 실측하면 **규모를 100배 이상 과소
서술**한다:

```
pattern (a+)+$   (6자 — 부팅 게이트 200자 제한을 통과한다)
인자 29바이트 →  1,741 ms
인자 31바이트 →  7,921 ms
인자 32바이트 → 15,040 ms     ← 1바이트당 정확히 2배
```

**31바이트에서 이미 8초다.** 4096 은 폭발 지점보다 132배 위라 실질 완화가 0이다.
게다가 B-6 의 연기는 A단계 완화 두 가지(스키마 주석 · 패턴 규칙 수 부팅 경고)를 실제로
넣는 것을 **명시적 전제 조건**으로 걸었는데, 계획 Task 5 본문에 **0줄**이고 `schema.ts` 는
Task 5 의 `Files:` 에 없다.

선택지: (a) 두 완화를 실제 배선 · (b) `argPattern` 문법 제한 · (c) 매칭에 시간·스텝 예산.
**지금 상태는 셋 다 아니다.** 사용자 결정이 필요한 항목이다.

### 4-2. 완료 게이트가 fail-open 이다

```
"test:integration": "vitest run --project integration --passWithNoTests"
test/ 디렉터리 부재 → npm run test:integration → EXIT=0
```

A단계 완료 게이트 8항목 중 "`test:integration` 통과(셸 3종)" 이 **테스트 0건으로 초록**이다.
`--passWithNoTests` 를 빼는 것이 한 줄 수정이다.

### 4-3. 계획 스니펫 24곳이 백로그 `PLANNED` 결함을 그대로 담고 있다

복사하면 **B-1 · B-2 · B-3 · B-4 · B-5 · B-24 · B-27 · B-33 이 그대로 제품이 된다.**
B-42 는 이 클래스를 정확히 명명했으나 범위를 "2건" 으로 적었다 — 실측 24건이다.

### 4-4. Task 5 자체의 착수 체크리스트 6건

[계획 1478~1502행](docs/superpowers/plans/2026-08-10-sentinel-ssh-phase-a.md)에 있다.
요약: `pathUnder` 를 매칭 시점에 정규화하지 않는다(B-31) · `cwd` 값 판정 금지(B-26) ·
`argPattern` 은 **bare 선컴파일 → `^(?:p)$` 앵커** 순서(B-32) · 4096 초과는 거부가 아니라
에스컬레이션(B-34) · 거부 테스트는 코드까지 단언 · B-42·B-43 동시 종결.

---

## 5. 이 저장소에서 반복되는 함정 — 읽지 않으면 재발한다

1. **계획 문서의 코드 블록은 실물과 갈릴 수 있다.** 실물이 진실원이다.
   Task 2 Step 4 는 ⚠ 경고가 있지만 **Task 3·4 는 경고 없이 갈려 있다**(P1-01 · P1-03).
   재실행하면 `pathUnder` 부팅 게이트와 라운드11·13 수정 4건이 사라진다.
2. **테스트가 초록인 것은 구현이 맞다는 뜻이 아니다.** 이 저장소는 오라클 공모를 다섯 번 겪었다.
   테스트와 구현을 같은 문단에서 가져오면 나란히 틀린다.
3. **역포인터는 계획이 아니다.** 백로그 링크가 있어도 본문에 배선이 없으면 그 항목은 없는 것이다.
4. **발견은 증발한다.** ACC-4 는 네 번 발견되고 세 번 증발했다. 리뷰 파일에 **ID 만 적지 마라** —
   B-44 규칙: ID 를 인용할 자격은 그 자리에 본문이 있을 때 생긴다.
5. **위생 게이트는 사례를 막지 클래스를 막지 않는다.** 라운드 19 의 부록 자체가 HID-3(원시 NUL)를
   재현했고 게이트가 잡았다 — 그런데 같은 파일의 **ESC(U+001B)는 통과했다.**

---

## 6. 도구 구성 (같은 방식으로 검증하려면)

- **Grok Build MCP** — 독립 적대 라운드용. `grok_auth_check` 로 구독 세션 확인 후
  `grok_build_delegate(prompt, cwd, sandbox:'read-only')`. 응답이 길면 잘리므로
  `resume: <sessionId>` 로 누락분을 재요청해야 한다(라운드 19 에서 2회 필요했다).
  Grok 샌드박스에서는 `/usr/bin/dash` 가 안 보였다 — 셸 주장은 호스트에서 직접 재라.
- **다중 에이전트 워크플로** — 유닛(문서×축) fan-out → 적대적 반증 → 채점 → 완전성 비평.
  반증 에이전트에게 **"이 발견은 틀렸다"를 기본 입장으로** 주는 것이 핵심이다.
  라운드 19 는 그 결과 154건 중 22건만 반증에 부쳤고 기각 0 · 등급 하향 14건을 얻었다.
- **CLAUDE.md 전역 규칙**: Codex 관련 작업은 `codex:codex-rescue` 서브에이전트로만 수행.

---

## 7. 파일 지도

```
docs/superpowers/
  GOVERNANCE.md          운영 모델 — TDD 사이클 · 품질 게이트 · 불변조건 10건
  backlog.md             미해결 44건 (B-1~B-44) — 상태·소유 태스크·근거
  specs/…slice1-design.md  진실원. §4 인용/조립 · §6 정책·상수 · §9 알려진 한계
  plans/…phase-a.md      13개 태스크 실행 순서. ⚠ 스니펫은 실물과 갈릴 수 있다
  reviews/               라운드 1~19 검증 기록 (15파일)
packages/core/
  src/  errors · principal · types · config/{schema,load,permissions}
        inventory/{types,file-inventory} · wire/{quote,assemble}
  test/ 359건 + helpers/shell-split.ts (독립 오라클)
```

**아직 없는 것**: `packages/core/src/{policy,ssh,audit,output,taint,pipeline}` ·
`packages/mcp-server/` 전체 · `test/{docker,integration}/` · `.github/`
