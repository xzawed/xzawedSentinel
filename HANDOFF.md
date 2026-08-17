# 인수인계 — 다른 PC에서 이어서 작업하기

> **이 문서는 "클론 → 같은 환경" 까지만 다룬다.**
>
> 세션 로그도, **진행 상태도** 여기 쌓지 않는다. 무엇을 왜 고쳤는지는 커밋 메시지와
> `docs/superpowers/reviews/` 에 있고, 어디까지 왔는지는 [CLAUDE.md](CLAUDE.md) 「지금」이
> 갖는다 — 두 곳에 쓰면 한쪽이 낡고, **최종 갱신일만 최신인 거짓 문서**가 된다.
> 실제로 그렇게 됐다: 2026-08-13 갱신 표기를 달고 "Task 4 완료 · 380 tests" 라고
> 말하고 있었다 — 그때 실물은 "6 완료 · 592 tests" 였다. 그 사고를 막으려고 이 형태로 줄였다.

## 1. 환경 재현

```bash
git clone https://github.com/xzawed/xzawedSentinel.git
cd xzawedSentinel
npm install --ignore-scripts     # --ignore-scripts 필수 (공급망)
npm run check                    # 전부 초록이 정상
```

`package-lock.json` 은 커밋돼 있다. **의존 상향은 반드시 별도 커밋으로만 한다**(B-17).

`npm run test:integration` 이 EXIT=1 인 것은 정상이다 — `test/integration/` 은 A단계
마지막 태스크가 만든다. `npm run check` 는 이것을 포함하지 않는다.

### 검증된 버전 조합

| | 버전 |
|---|---|
| Node | **v24.14.1** · npm 11.19.0 |
| typescript | 5.9.3 · **vitest 4.1.10** · zod 4.4.3 |
| eslint | 9.39.5 · typescript-eslint 8.67.0 · @types/node 22.20.1 |

vitest 를 2.x 로 내리면 `test.projects` 문법이 깨지고 npm audit critical 1건이 되살아난다(B-17).
`engines.node` 는 `>=20` 이라고 적혀 있지만 vitest 가 끌어오는 vite 8 이 실질 하한을
20.19 로 올린다 — B-56 이 그 자리다.

### 셸 의존 검증 환경

보안 경계가 POSIX 인용기라 **실제 셸**로만 증명된다. 이 PC(Windows + Git Bash) 실측:

| 셸 | 여기서 | 비고 |
|---|---|---|
| `dash` | ✅ `/usr/bin/dash` | 데비안·우분투 기본 `/bin/sh` |
| `bash` | ✅ `/usr/bin/bash` | |
| `busybox ash` | ❌ 없음 | **Docker 하네스 태스크가 유일한 경로** |
| Docker | ✅ 29.7.2 | 하네스 이미지는 아직 없음 |

셸 동작을 문서에 적을 때는 **어느 셸의 어느 버전으로 쟀는지 함께 적는다**(5축 감사 M-2).

## 2. 어디까지 왔고, 다음에 무엇을 하나

**여기 적지 않는다.** 진행 상태의 진실원은 계획이 선언한 산출물과 파일시스템의 대조이고,
사람이 읽는 자리는 [CLAUDE.md](CLAUDE.md) 「지금」 하나다.
[`wbs-status.test.ts`](packages/core/test/wbs-status.test.ts) 가 둘을 대조하므로,
갈리면 `npm run check` 가 빨강이 된다.

일이 흘러가는 방식과 각 단계의 통과조건은
[WORKFLOW](docs/superpowers/WORKFLOW.md) 가 갖는다. 문서별 권한 배분표도 거기 §4 다.
프로젝트 규약은 [CLAUDE.md](CLAUDE.md) 가 매 세션 자동으로 싣고,
경로별 규칙(`.claude/rules/`)은 해당 파일을 열 때 붙는다.
