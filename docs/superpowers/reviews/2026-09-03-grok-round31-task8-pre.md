# 라운드31 — Task 8 사전 검증 (SSH exec 어댑터 + 출력 수집기)

> **껍데기를 위임 전에 만든다**(`/grok-round` §2). 본문은 응답 회수 · 직접 재현 뒤에 채운다.

## 대상

계획의 **Task 8 절 — 270~900행(631행)**. 미착수이므로 스니펫이 곧 다음에 타이핑될 코드다.

사전 필수 셋(7·9·11)에 Task 8 은 없다. 그래도 붙이는 이유는 셋이다 —
① 이 태스크가 **원격 실행 경로를 처음 여는 자리**이고(불변조건 1·8),
② 라운드29가 사전에서 `NO` 를 냈던 전례가 바로 앞 태스크이며,
③ 미해결 백로그 셋(B-1 · B-45 · B-23)이 전부 여기 걸려 있다.

산출 예정물: `packages/core/src/ssh/collect.ts` · `ssh/exec.ts` · `test/collect.test.ts`.

## 수단

`grok_build_delegate` · `sandbox: read-only` · 공격 축 다섯.
**축을 넷 이상으로 벌리면 죽는다** — 라운드30에서 900초 타임아웃으로 실측했다. 상한을 건다.

## 저자가 먼저 실측한 것 (재보고 금지)

- `npm run check` 초록 · 15 파일 · 745 passed + 1 skipped
- **`vetRecordOf` 호출이 틀렸다.** 스니펫은 `vetRecordOf(vetted)` 인데 실제 시그니처는
  `vetRecordOf(op: Operation, host: ResolvedHost)` 2인자다(`vet.ts:136`).
  `tsc` 가 즉시 물지만, 진짜 문제는 주석이 그것을 "런타임 토큰 확인" 이라고만 적어
  **호스트 결합 검사가 목적이라는 사실을 놓치고 있다**는 점이다 —
  `.claude/rules/wire-and-vet.md` 가 P2-01 로 못 박은 자리다.
- 예정 테스트는 **14건**인데 계획 Step 4 는 `8 tests PASS` 라고 적는다.
- `ssh2` 는 아직 의존이 아니다(`packages/core` 는 `zod` 하나).
- `maxOutputBytes` 는 호스트별 필드이고 기본 102,400 · 범위 1,024~10,485,760 이다.

## 판정

(회수 후 기록)
