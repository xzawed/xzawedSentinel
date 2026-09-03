# 라운드29 — Task 7 사전 검증 (신뢰 저장소 + `hostVerifier`)

> **껍데기를 위임 전에 만든다**(`/grok-round` §2). 본문은 응답 회수 · 직접 재현 뒤에 채운다.

## 대상

계획 `docs/superpowers/plans/2026-08-10-sentinel-ssh-phase-a.md` 의 **Task 7 절 — 250~700행(451행)**.
미착수 태스크이므로 **스니펫이 곧 다음에 타이핑될 코드**다. 사전 검증이 필수인 셋(7·9·11) 중 첫째이고,
근거는 신뢰 저장소가 보안 경계라는 것이다(불변조건 2 — 호스트키 미등록/불일치 = 하드 실패).

산출 예정물: `packages/core/src/ssh/key-blob.ts` · `trust-store.ts` · `host-verifier.ts` ·
`packages/core/test/host-key.test.ts`.

## 수단

`grok_build_delegate` · `sandbox: read-only` · 공격 축 다섯 —
호스트키 판정 · 원자 쓰기와 손상 검출 · 경로 조립 · 라운드28 클래스 재발 · **테스트 공백**.

## 저자가 먼저 실측한 것 (Grok 에게 재보고를 금지한 항목)

- `npm run check` 초록 · 14 파일 · 662 tests (vitest 4.1.10)
- 스니펫에 **B-4**(tmp+rename) · **B-27**(경로 탈출 이중 방어) · **P2-05**(`get()` 이 던져도
  verifier 는 안 던진다)가 **이미 배선돼 있다.** 그 셋의 부재를 보고하는 것은 무효다.
- 미import 심볼(`SentinelError` · `forMessage` · `TrustEntry`)은 계획이 이미 경고했다 —
  "스니펫은 전사 대상이지 복사 대상이 아니다". `tsc` 가 즉시 문다. 보고 대상이 아니다.
- **B-66** 등재됨: `tenantId` 대소문자 폴딩이 대소문자 무시 파일시스템에서 상태 파일을 공유시킨다.

## 판정

(회수 후 기록)
