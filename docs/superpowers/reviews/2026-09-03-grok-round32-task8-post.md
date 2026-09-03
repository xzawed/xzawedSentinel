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

---

**판정** `VERDICT: the tests are an honest oracle — NO because raw stderr, UTF-8 classes, abort, succeed unpinned`

## 발견 — mutant 5종, **전부 생존**

라운드30과 달리 이번에는 **Grok 이 5건 전부 맞았다.** 적용해서 확인했다:

```
기준선                        797 → (메우기 전 789) passed
M1 bytesRawStderr → kept      생존
M2 2바이트 선두를 1로            생존
M3 3바이트 선두를 4로            생존
M4 이미 abort 인데 return 삭제  생존
M5 succeed 의 settled 삭제     생존
```

- **M1** `bytesRawStderr` 를 **아무도 읽지 않았다.** stdout 은 잘린 뒤 원래 크기가
  `10`·`400` 으로 잠겨 있는데 stderr 은 텍스트와 길이로만 확인됐다. 상한에 안 걸리면
  `kept === total` 이라 구분이 안 된다. 감사가 "원격이 얼마나 보냈나" 를 보고하는 값이다
- **M2** **2바이트 문자가 표본에 없었다.** B-1 표본은 ASCII(1)·한글(3)·이모지(4)·
  연속바이트뿐이다 — 손으로 고른 표본의 전형적인 구멍이고, 라운드30 M4(CR 누락)와 같은 형태다
- **M3** **완성된 경계에서 자르는 경우가 없었다.** `it.each([4, 5])` 는 둘 다 두 번째
  글자 *중간*을 자르므로 필요 바이트 수를 **과대** 추정해도 결과가 같다. 과대 추정은
  멀쩡한 마지막 글자를 버리는 결함인데 아무도 안 봤다
- **M4** `이미 abort 된 signal 이면 연결을 시도하지 않는다` 가 **코드만 봤다.** `return` 을
  지워도 microtask 가 거부하므로 초록이고, 그 사이 `connect()` 는 실제로 불린다.
  **제목이 주장하는 것을 단언하지 않는 테스트**의 표본이다
- **M5** ssh2 는 세션이 끝나면 `close` 를 낸다 — 그것은 **정상**이다. `succeed` 가
  `settled` 를 안 세우면 그 정상 `close` 가 `fail()` 로 들어가 `collectChannel` 이 읽는
  중에 `client.destroy()` 를 부른다. 초판 테스트는 `ready` 뒤에 아무 이벤트도 내지 않아
  그 줄을 지워도 초록이었다

## 반영 — 다섯 다 메우고 재확인

`1·2·3·4바이트 경계`를 `it.each` 로 전부 걸어 M2·M3 를 한 자리에서 닫았다.

```
기준선                        797 passed | 1 skipped
M1 bytesRawStderr → kept      1 failed
M2 2바이트 선두를 1로            1 failed
M3 3바이트 선두를 4로            2 failed
M4 이미 abort 인데 return 삭제  1 failed
M5 succeed 의 settled 삭제     1 failed
복원 후                        797 passed | 1 skipped
```

## HELD — Grok 이 넘지 못한 것

- 스트림당 `Cap` — `stdout 과 stderr 가 예산을 나눠 쓴다` 가 막는다
- `Buffer.from(wanted)` → `wanted` — `수집한 뒤 원본 슬랩을 덮어써도` 가 막는다
- `ch.close()` try 제거 — `close() 가 던져도 타임아웃 결말이 난다` 가 막는다
- `lead >= 0xf0 ? 4` → `3` — `4바이트 문자(이모지)를 반으로 자르지 않는다` 가 막는다
- `later(finishNow, 0)` → 즉시 — `close 뒤 같은 틱에 exit 이 오면` 이 막는다
- `readyTimeout` 미전달 — `핸드셰이크 타임아웃을 우리 timeoutMs 로 넘긴다` 가 막는다

## 이 라운드가 남긴 것

라운드30은 "Grok 이 지목한 mutant 가 **엉뚱한 이유로** 죽는 것" 을 조심하라고 했고,
라운드32는 반대쪽을 보여줬다 — **손으로 고른 표본은 반드시 구멍이 있다.**
CR(라운드30 M4)과 2바이트 문자(M2)는 같은 실패다. `it.each` 로 폭을 전수로 거는 것이
그 클래스의 유일한 처방이다.
