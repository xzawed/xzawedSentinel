# 라운드33 — Task 9 사전 검증 (감사 해시 체인)

> **껍데기를 위임 전에 만든다**(`/grok-round` §2). 본문은 응답 회수 · 직접 재현 뒤에 채운다.

## 대상

계획의 **Task 9 절 — 293~810행(518행)**. 미착수이므로 스니펫이 곧 다음에 타이핑될 코드다.

**사전 Grok 이 필수인 셋(7·9·11) 중 둘째**다. 근거는 보안 불변조건 1 — `audit.begin` 기록
실패는 툴 거부이고, **무감사 실행은 없다.** 감사가 거짓을 말하면 나머지 아홉 개 불변조건의
증거가 사라진다.

산출 예정물: `packages/core/src/audit/redact.ts` · `audit/chain.ts` · `test/audit.test.ts`.

## 수단

`grok_build_delegate` · `read-only` · **공격 축 셋**.
라운드30이 넷으로 벌렸다가 900초 타임아웃을 실측했고 라운드31·32가 셋·하나로 회수했다.

## 저자가 먼저 실측한 것 (재보고 금지)

- `npm run check` 초록 · 17 파일 · 797 passed + 1 skipped
- **`file()` 이 `path.basename(t)` 로 중화한다** — 라운드29가 신뢰 저장소에서 잡은 것과
  **같은 자리**다(`../evil` 이 거부되지 않고 `evil.jsonl` 로 바뀌어 두 테넌트가 한 감사
  파일을 공유한다). Task 7 이 `isValidTenantId` 를 단일 술어로 세웠으므로 그것을 쓴다.
- 스니펫이 `forMessage` 를 부르는데 그 함수는 `inventory/file-inventory.ts` 의 모듈
  private 다 — 계획이 이미 경고한 클래스이고 `tsc` 가 문다.
- `tailOf` 가 `verifyChain(rows)` 를 **앵커 없이** 부른다 — B-46 이 그것으로는 꼬리
  절단·파일 통째 삭제를 못 잡는다고 이미 적었다.
- **B-33 이 이 태스크의 핵심 결함**이고 `begin` 이 `wireText` 를 그대로 싣는 것이 그 실체다.

## 판정

(회수 후 기록)
