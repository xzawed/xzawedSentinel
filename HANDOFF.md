# 인수인계 — 다른 PC에서 이어서 작업하기

> **이 문서는 "클론 → 같은 환경 → 다음 한 걸음" 까지만 다룬다.**
>
> 세션 로그를 여기 쌓지 않는다. 무엇을 왜 고쳤는지는 커밋 메시지와 `docs/superpowers/reviews/`
> 에 있다 — 두 곳에 쓰면 한쪽이 낡고, **최종 갱신일만 최신인 거짓 문서**가 된다.
> 실제로 그렇게 됐다: 2026-08-13 갱신 표기를 달고 "Task 4 완료 · 다음은 Task 5 · 380 tests"
> 라고 말하고 있었다(실제로는 6 완료 · 592 tests). 그 사고를 막으려고 이 형태로 줄였다.

## 1. 현재 상태

| 항목 | 값 |
|---|---|
| 단계 | 슬라이스 1 · **A단계** (뼈대 + 무승인 경로) |
| 태스크 | 13개 중 **1~6 완료**, 7~13 미착수 |
| 다음 | **Task 7 — 자체 신뢰 저장소 + `hostVerifier`** |
| 게이트 | `npm run check` **초록** (개수는 여기 안 적는다 — `npm test` 가 진실원) |
| 백로그 | 55건 · 219행 — 착지 17. 나머지는 **소유 태스크 절**에 걸려 있다 |
| 적대 검증 | Grok 라운드 **24**까지 · 치명 0 |

**아직 없는 것**: `packages/mcp-server/` · `test/` · `.github/`(CI 없음, B-30).

> 이 표가 낡았다고 의심되면 **`CLAUDE.md` 의 "지금" 절이 우선**이다. 둘이 갈리면
> 그것 자체가 결함이므로 고치고 진행하라 — 모순된 지시는 임의로 하나가 선택된다.

## 2. 환경 재현

```bash
git clone https://github.com/xzawed/xzawedSentinel.git
cd xzawedSentinel
npm install --ignore-scripts     # --ignore-scripts 필수 (R10 공급망)
npm run check                    # 전부 초록이 정상
```

`package-lock.json` 은 커밋돼 있다. **의존 상향은 반드시 별도 커밋으로만 한다**(R12 · B-17).

### 검증된 버전 조합

| | 버전 |
|---|---|
| Node | **v24.14.1** (`engines: >=20`) · npm 11.19.0 |
| typescript | 5.9.3 · **vitest 4.1.10** · zod 4.4.3 |
| eslint | 9.39.5 · typescript-eslint 8.67.0 · @types/node 22.20.1 |

vitest 를 2.x 로 내리면 `test.projects` 문법이 깨지고 npm audit critical 1건이 되살아난다(B-17).

### 셸 의존 검증 환경

보안 경계가 POSIX 인용기라 **실제 셸**로만 증명된다. 이 PC(Windows + Git Bash) 실측:

| 셸 | 여기서 | 비고 |
|---|---|---|
| `dash` | ✅ `/usr/bin/dash` | 데비안·우분투 기본 `/bin/sh` |
| `bash` | ✅ `/usr/bin/bash` | |
| `busybox ash` | ❌ 없음 | **Task 13 Docker 하네스가 유일한 경로** |
| Docker | ✅ 29.7.2 | 하네스 이미지는 아직 없음 |

셸 동작을 문서에 적을 때는 **어느 셸의 어느 버전으로 쟀는지 함께 적는다**(5축 감사 M-2).

## 3. 다음 한 걸음 — Task 7

**착수 전 차단 사항은 없다.** 라운드19가 낸 4건은 전부 해소됐고(B-6 재판정 · `test:integration`
fail-closed · 계획 스니펫 24곳 배선 · Task 5 체크리스트), 백로그 상태도 2026-08-13에 전수
정리했다.

Task 7 스니펫에는 **B-4**(tmp+rename 원자 교체) · **B-27**(경로 방어) · **P2-05**(`get()` 이
던져도 `hostVerifier` 는 안 던진다)가 이미 배선돼 있다. **그 셋을 다시 유도할 필요가 없다**는 뜻이다.

> ⚠ **스니펫은 전사(轉寫) 대상이지 복사 대상이 아니다.** 계획 블록을 그대로 파일로 만들면
> `tsc` 가 미import 심볼 3개로 죽는다(실측: TS2304 5건). 그중 `forMessage` 는
> `inventory/file-inventory.ts` 의 **모듈 private** 라 import 자체가 불가능하고,
> export 로 올릴지 공용 모듈로 뺄지는 백로그 **B-39**(승인 화면 위생)가 가진 살아 있는
> 결정이다 — "정의를 세 군데로 갈라놓지 말 것". 착수를 막지는 않는다(`npm run check` 가
> 즉시 문다. 조용히 열리는 경로가 아니다).

Task 7 은 **사전 Grok 이 필수인 셋 중 하나**다(신뢰 저장소 = 보안 경계).

1. `/grok-round` 로 **착수 전** 스니펫을 공격시킨다
2. TDD로 구현 — 빨간 확인 → 최소 구현 → mutation 으로 새 방어가 물리는지 확인
   (`.claude/rules/tdd-evidence.md` 가 자동으로 붙는다)
3. `/grok-round` 로 **구현 후** 실물을 공격시킨다 — 사전이 사후를 대체하지 못한다
4. 커밋 (`npm run check` 초록 + `reviews/` 산출물 + 새 발견은 백로그 등재)

## 4. 읽을 것

프로젝트 규약은 **`CLAUDE.md`** 가 매 세션 자동으로 싣는다. 경로별 규칙(`.claude/rules/`)은
해당 파일을 열 때 붙는다. 이 문서가 그것을 되풀이하지 않는 이유가 그것이다.

| 파일 | 언제 읽나 |
|---|---|
| `docs/superpowers/specs/…slice1-design.md` | 설계 근거가 필요할 때. **진실원** |
| `docs/superpowers/plans/…phase-a.md` | 태스크 착수 시. ⚠ 착지한 태스크는 실물 코드가 진실원 |
| `docs/superpowers/backlog.md` | 태스크 착수 시 **그 태스크 절만** |
| `docs/superpowers/GOVERNANCE.md` | 불변조건을 바꾸려 할 때 (112행 헌법) |
| `docs/superpowers/reviews/` | "왜 이렇게 돼 있지" 를 물을 때 |

## 5. 남아 있는 것 — 정직하게

- **라운드 15·16 리뷰 파일** — B-28 위반이 B-28 등재 이후 재발했던 것을 2026-08-13에
  [`reviews/2026-08-13-grok-rounds-15-16-restored.md`](docs/superpowers/reviews/2026-08-13-grok-rounds-15-16-restored.md)
  로 복원했다. **그 라운드의 스냅샷이 아니라 사후 재구성**이다 — 결론과 근거는 살렸지만
  "무엇을 공격했고 무엇이 반박됐는지의 전체 목록" 은 복원할 수 없었다.
- **B-33 `OPEN`** — `env` 비밀이 감사·승인 화면·taint 세 싱크로 나간다. Task 9·11.
- **`DONE-PARTIAL` 3건** — B-6(교대 중복 ReDoS 잔여) · B-26(cwd 값 판정 도입일) ·
  B-44(3축 리뷰 파일 미수정).
- **CI 없음**(B-30) — 모든 불변조건의 집행자는 `npm run check` 를 치는 사람이다.
