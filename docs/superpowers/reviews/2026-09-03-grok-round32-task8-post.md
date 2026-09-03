# 라운드32 — Task 8 사후 검증 (실물 코드)

> **껍데기를 위임 전에 만든다**(`/grok-round` §2). 본문은 응답 회수 · 직접 재현 뒤에 채운다.

## 대상

착지한 `ssh/collect.ts`(약 210행) · `ssh/exec.ts`(약 230행) ·
`test/collect.test.ts`(약 340행) · `test/ssh-exec.test.ts`(약 220행).

**사전이 사후를 대체하지 못한다** — 라운드29/30 에서 성격이 완전히 다른 것이 나왔다.

## 수단

`grok_build_delegate` · `read-only` · **축 하나**: *테스트 오라클이 구현의 실수를 그대로
고정하고 있지 않은가.* 라운드30에서 축을 넷으로 벌렸다가 900초 타임아웃으로 죽었고,
축 하나로 좁혀 회수했다. 그 실측을 따른다.

## 저자가 먼저 실측한 것 (재보고 금지)

- `npm run check` 초록 · 17 파일 · 789 passed + 1 skipped
- 라운드31 발견 셋(R31-01 뷰 별칭 · R31-02 `close()` throw · R31-03 조용한 소켓 종료)과
  `vetRecordOf` 1인자 오류는 **이미 고쳐졌다.**
- mutation **12종 전부 사멸**:

```
기준선                                789 passed | 1 skipped
M1  청크 사본 → 뷰 보관 (R31-01)          3 failed
M2  close() try 제거 (R31-02)          2 failed
M3  예산 공유 → 스트림당 (B-45)            1 failed
M4  UTF-8 후퇴 삭제 (B-1)                4 failed
M5  4바이트 선두를 3으로                    1 failed
M6  i===0 가드 삭제                      1 failed
M7  close/end 배선 삭제 (R31-03)         5 failed
M8  end 배선만 삭제                       1 failed
M9  실패 시 destroy 삭제 (P2-08)          4 failed
M10 readyTimeout 미전달                 1 failed
M11 abort 배선 삭제                      1 failed
M12 store-unavailable → unknown 병합    1 failed
복원 후                                789 passed | 1 skipped
```

## 판정

(회수 후 기록)
