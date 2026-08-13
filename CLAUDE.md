# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

<!-- 유지보수 메모: 이 파일은 "매 세션 필요한 사실"만 담는다. 코드에서 유도 가능한
     아키텍처 개요·파일 트리는 넣지 않는다(/doctor 가 잘라내라고 지목하는 유형).
     범위가 좁은 것은 .claude/rules/, 다단계 절차는 .claude/skills/ 로 보낸다. -->

`sentinel-ssh` — MCP 서버로 LLM이 원격 SSH 명령을 실행하게 하되 allowlist · 호스트키 검증 ·
해시체인 감사 · `Vetted` 브랜디드 타입으로 봉쇄하는 **보안 도구**. 문서·커밋·대화는 한국어다.

## 명령

```bash
npm install --ignore-scripts   # --ignore-scripts 필수 (R10 공급망)
npm run check                  # typecheck + lint + test — 커밋 전 필수
npm test                       # vitest run --project unit
npx vitest run --project unit packages/core/test/allowlist.test.ts   # 단일 파일
npx vitest run --project unit -t '중첩 수량자'                        # 단일 테스트
```

**`npm run test:integration` 이 EXIT=1 인 것은 정상이다.** `--passWithNoTests` 를 의도적으로
제거했고 `test/integration/` 은 Task 13 이 만든다 — 그때까지 빨간 것이 맞다(B-30 인접, PG-1).
`npm run check` 는 이것을 포함하지 않는다.

## 착지한 태스크는 실물 코드가 진실원이다

계획 스니펫(`docs/superpowers/plans/`)은 착지 이후 반영된 수정을 담고 있지 않다.
**그대로 복사하면 이미 고친 결함이 되살아난다.** 이 저장소는 그 사고를 두 번 겪었다
(5축 감사 M-4 · 라운드7). Task 1~6 스니펫에는 ⚠ 경고가 달려 있다.

## 보안 불변조건 (GOVERNANCE §8)

바꾸려면 **반드시 사용자 결정**을 받는다. 전문은 `docs/superpowers/GOVERNANCE.md` 의 **§8 보안 불변조건 목록**.

1. **무감사 실행 금지** — `audit.begin` 없이 `execute` 를 부르는 코드는 커밋하지 않는다
2. 호스트키 미등록/불일치 = 하드 실패. 자동 TOFU 없음
4. allowlist 매칭 실패 = **에스컬레이션**(거부가 아니다). 자동 허용으로 강등 금지
7. `packages/core` 의 MCP 의존 금지
8. **와이어 단일 진실** — 정책·감사·grant 가 본 값 = `ssh2.exec` 에 넘기는 문자열
9. **설정 fail-closed** — 검증 실패는 프로세스 종료. 부분 로드·폴백 체인 금지
10. **stdout 청정** — `console.log`/`process.stdout.write` 금지. 한 줄이면 stdio MCP 가 죽는다

## 커밋

한국어 본문 + conventional prefix. 본문에 **무엇을 왜 고쳤는지와 실측 근거**를 담는다 —
이 저장소의 커밋 메시지는 설계 기록이다. 트레일러:

```
Co-Authored-By: Claude Opus 5 (1M context) <noreply@anthropic.com>
```

`git add -A` 전에 `npm run check`. `repo-hygiene.test.ts` 가 **C0 제어문자**를 전 저장소에서
잡으므로, 실측 출력을 문서에 붙일 때 NUL·ESC 가 섞이면 게이트가 운다.

## 문서 지도

| 파일 | 역할 |
|---|---|
| `docs/superpowers/specs/…slice1-design.md` | 설계 진실원 |
| `docs/superpowers/plans/…phase-a.md` | 13개 태스크 실행 순서 (⚠ 위 진실원 규칙) |
| `docs/superpowers/backlog.md` | 추적 55건 (B-1~B-55) |
| `docs/superpowers/GOVERNANCE.md` | 운영 모델 — TDD · 품질 게이트 · 불변조건 |
| `HANDOFF.md` | 환경 재현 + 재개 지점 |

경로별 규칙은 `.claude/rules/` 에 있고 해당 파일을 열 때 자동으로 붙는다.
Grok 적대 검증 절차는 `/grok-round` 스킬이다.

## 현재 상태

A단계 13개 중 **1~6 완료**, 7~13 미착수. `npm run check` 592 tests.
`packages/mcp-server/` · `test/` · `.github/` 는 아직 없다 — **CI 가 없으므로** "CI 에 박는다"
는 서술은 아직 참이 아니다(B-30).

다음은 Task 7(신뢰 저장소 + `hostVerifier`). 스니펫에 B-4 · B-27 · P2-05 가 배선돼 있다.

## 셸 의존 검증

보안 경계가 POSIX 인용기라 **실제 셸**로만 증명된다. 이 환경(Windows + Git Bash)에서
`dash`(`/usr/bin/dash`)·`bash` 는 잴 수 있고 **busybox ash 는 없다** — Task 13 Docker 하네스가
유일한 경로다. 셸 동작을 적을 때는 **어느 셸의 어느 버전으로 쟀는지 함께 적는다**(5축 M-2).
