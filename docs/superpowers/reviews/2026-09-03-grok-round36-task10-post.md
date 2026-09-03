# 라운드36 — Task 10 사후 검증 (실물 코드)

> **껍데기를 위임 전에 만든다**(`/grok-round` §2). 본문은 응답 회수 · 직접 재현 뒤에 채운다.

## 대상

착지한 `output/envelope.ts` · `taint/session.ts` · `test/envelope.test.ts`.

## 수단

`grok_build_delegate` · `read-only` · **축 하나**: *테스트 오라클이 구현의 실수를 그대로
고정하고 있지 않은가.*

## 저자가 먼저 실측한 것 (재보고 금지)

- `npm run check` 초록 · 19 파일 · 896 passed + 2 skipped
- 라운드35 발견 셋(R35-01 태그명 불일치 · R35-02 자유 문자열 source · R35-03 별칭 반환)과
  저자 발견(속성 이스케이프 부재)은 **이미 고쳤다.**
- mutation **11종 전부 사멸**:

```
기준선                                896 passed | 2 skipped
M1  nonce 검사를 닫개 전문으로            4 failed
M2  닫개에서 nonce 제거                 3 failed
M3  여는 태그에서 nonce 제거              3 failed
M4  SentinelError → bare Error       2 failed
M5  nonce 를 1바이트로                  1 failed
M6  속성 이스케이프 삭제                   3 failed
M7  제어문자 이스케이프만 삭제               1 failed
M8  recent 를 제자리 reverse 로          2 failed
M9  source 사본 → 원본 보관              2 failed
M10 ref 동결 해제                      1 failed
M11 argvCanonical 사본 삭제             2 failed
복원 후                                896 passed | 2 skipped
```

- 봉투가 **모델 준수에 의존하는 표시 계층**이라는 것은 스펙 §9-11 이 갖는다.
  "모델이 무시하면 못 막는다" 는 재보고 대상이 아니다.
