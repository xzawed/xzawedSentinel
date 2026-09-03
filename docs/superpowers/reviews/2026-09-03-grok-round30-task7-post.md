# 라운드30 — Task 7 사후 검증 (실물 코드)

> **껍데기를 위임 전에 만든다**(`/grok-round` §2). 본문은 응답 회수 · 직접 재현 뒤에 채운다.

## 대상

착지한 실물 코드. 사전(라운드29)이 사후를 대체하지 못한다 — Task 6 은 사전에 CRITICAL 1건,
사후에 HIGH 2건이 나왔고 성격이 완전히 달랐다.

| 파일 | 행 |
|---|---|
| `packages/core/src/ssh/key-blob.ts` | 38 |
| `packages/core/src/ssh/trust-store.ts` | 217 |
| `packages/core/src/ssh/host-verifier.ts` | 137 |
| `packages/core/test/host-key.test.ts` | 447 |

## 수단

`grok_build_delegate` · `sandbox: read-only` · 공격 축 넷.
**핵심 질문은 "테스트 오라클이 구현의 실수를 그대로 고정하고 있지 않은가"** 다.

## 저자가 먼저 실측한 것 (재보고 금지)

- `npm run check` 초록 · 15 파일 · 737 passed + 1 skipped(POSIX 모드 검사는 win32 에서 skip)
- 라운드29 발견 넷(R29-01~04)과 저자 발견 하나(`../evil` 중화)는 **이미 고쳐졌다.**
- mutation 12종 중 **9종 사멸**. 생존 3종은 아래에 적었고 그 이유도 적었다:
  1. `knownBlob.equals(key)` → `sha256Fingerprint(knownBlob) === fingerprint` — **등가**로 본다
  2. 같은 자리 + 지문 15자 절단 비교 — 48비트라 이론상 구별 가능하나 테스트 비용이 2²⁴
  3. `fs.fsyncSync(fd)` 삭제 — 크래시 주입 없이 유닛에서 관측 불가

## 판정

(회수 후 기록)
