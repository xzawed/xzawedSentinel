# 라운드43 — `exit` 종료 래치 수정 사후 적대 검증

**대상** `packages/core/src/ssh/collect.ts` · `packages/core/src/ssh/exec.ts` 및 그 테스트
`collect.test.ts` · `ssh-exec.test.ts`.

**축** — 보안 경계는 **불변조건 8의 출력 쪽**이다: 원격이 실제로 낸 종료 코드와 감사 체인·
봉투에 기록되는 값이 같은가. 이번 수정이 그 갈림을 닫았는지, 그리고 **새 갈림을 열지 않았는지.**

**사전 라운드** 없음 — 계획 스니펫이 아니라 착지 코드의 결함 수정이다.

**수단** Grok(`grok_build_delegate`, `read-only`). **1회차 900초 타임아웃**([B-86] 이 예고한
단일 공급자 용량 문제) → 축을 5개에서 2개로 좁혀 2회차에 붙었다. 모델 교체까지는 안 갔다.

**판정**

```
VERDICT: does the latch seeding lose bytes or leave a surviving mutant
      — YES because EE post-close stdout is dropped vs later(0),
        and M4/M7/M9/M12/M13 all stay green on 1050 unit tests
```

**Grok 이 옳았던 것 하나, 반박된 것 셋.** 판정은 `YES` 였고 그 절반은 맞다.

---

## 고쳐진 결함 (라운드 대상)

`exit` 은 **스트림 이벤트가 아니다.** ssh2 파서는 한 소켓 읽기 안에서 `client.exec` 콜백 ·
데이터 · EOF · exit-status · close 를 **연달아 동기로** 발화시킨다. 어댑터는
`await openChannel(...)` 이므로 `collectChannel` 이 리스너를 붙이는 것은 **한 마이크로태스크
뒤**다. `data`·`end`·`close` 는 스트림이라 버퍼가 흘러 살아남지만 `exit` 은 평범한
EventEmitter 이벤트라 **영원히 잃는다.**

계측이 확정했다 — 같은 실행에서 exec 콜백 시점 리스너는 `code=0` 을 잡았고 `collectChannel`
은 그것을 놓쳤다:

```
[DEBUG-EARLY-EXIT] exec 콜백 시점 리스너가 exit 을 잡았다 code=0
[DEBUG-NULL-EXIT]  trace=[onEnd(sawExit=false) -> onEnd(sawExit=false)]
```

**유예 시간 문제가 아니다** — 250ms 로 늘려도 그대로 빨갰고 0ms 는 통과했다. 고칠 자리는
**부착 시점**이다. 처리는 [B-92].

실측 빈도: 수정 전 전체 스위트 12회 중 **8회 빨강**(67%), 수정 후 **10회 중 0회**
(M4 채택 전 5회 + 채택 후 5회).

---

## 확인된 것

### T1-01 · 래치를 `sawExit` 에 실으면 `close` 뒤 같은 틱 stdout 을 버린다 · HIGH

초판은 `let sawExit = latch?.seen === true` 였다. 그러면 `onEnd` 가 **즉시** 결말을 내고
그 틱에 아직 오고 있던 바이트가 `Cap` 에 못 들어간다. `bytesRawStdout` 은 감사 레코드에
실리므로 **조용한 바이트 손실은 고치려던 결함보다 나쁘다.**

직접 재현했다(EventEmitter 페이크, `collect.test.ts` 와 같은 형태):

```
A(래치+선exit)   stdout=""      bytes=0  exit=0     ← 초판
B(무래치·무exit)  stdout="HELLO" bytes=5  exit=null  ← Grok 이 비교한 "구 동작"
C(무래치·선exit)  stdout=""      bytes=0  exit=0     ← 구 코드도 똑같이 버린다
```

**처리: Grok 의 제안(M4)을 채택했다** — 값 세 개만 물려받고 `sawExit` 은 `false` 로 둔다.
이 수정이 바꾸는 것은 "종료값을 잃지 않는다" 하나여야 하고 타이밍은 건드리지 않는다.

---

## 반박된 것 (재현 실패 · 근거와 함께 남긴다)

### R43-A · "손실이 이번 수정의 회귀다" — **부분 반박**

위 표의 **C행**이 근거다. 구 코드도 `exit` 이 `close` 보다 먼저 오면 같은 틱 데이터를
똑같이 버렸다. Grok 은 A를 **B**(exit 이 아예 없는 경로)와 비교했으나 같은 종류가 아니다 —
서버가 exit-status 를 보낸 상황의 올바른 분류는 C다. B의 관대함은 *`exit` 을 잃었기 때문에*
생긴 우연이었다.

그리고 Grok 자신의 HELD 가 적었듯 **실제 ssh2 채널은 스트림**이라 `close` 시점에 `data` 가
이미 배출된다(PassThrough 로 확인하니 5바이트 보존). 즉 현실에서는 나지 않는다.

**그럼에도 M4 를 채택했다** — 더 관대한 쪽이고 변경 폭이 더 작다. 옳아서가 아니라 안전해서다.

### R43-B · "M9 · M12 · M13 이 생존하는 구멍이다" — **반박. 등가 mutant다**

```
M9   exitCode   = latch?.code ?? null              (seen 검사 제거)
M12  exitSignal = latch?.signal ?? null
M13  coreDumped = latch?.coreDumped === true
```

셋 다 초록으로 생존하는 것은 맞다. 그러나 **어떤 테스트로도 죽일 수 없다** —
`latchExit` 이 `{ seen: false, code: null, signal: null, coreDumped: false }` 로 초기화하고,
`latch` 필드에 쓰는 곳은 `exit` 핸들러 **하나뿐**이며 거기서 `seen = true` 를 먼저 세운다
(전수 확인: `collect.ts:150-155`). 그러므로 `seen === false ∧ code ≠ null` 인 상태는
**존재할 수 없고**, `seen` 검사와 `?? null` 은 관측상 동일하다.

생존 = 구멍이 아니다. 이것은 **관측 불가능한 변형**이다. `seen` 검사는 방어가 아니라
의도 표기로 남긴다.

### R43-C · "M7 이 생존하는 구멍이다" — **반박. 결과 동일**

`M7 = onEnd 가 항상 later(finishNow, 0)`. 초록으로 생존한다. 그러나 M4 채택 후 `sawExit` 은
래치와 무관하므로 M7 은 **결말을 한 매크로태스크 늦출 뿐** 어떤 필드도 다르게 만들지 않는다.
관측 가능한 차이가 없으므로 테스트가 없는 것이 옳다.

---

## 죽는 것을 확인한 mutant

| mutant | 결과 | 죽인 테스트 |
|---|---|---|
| `exitCode` seed 제거 | **2 failed** | `리스너를 붙이기 전에 발화한 exit 을 잃지 않는다` |
| `exitSignal`·`coreDumped` seed 제거 | **failed** | `부착 이전 신호 종료도 보존한다` |
| `sawExit = latch?.seen === true` (T1-01 재도입) | **1 failed** | `래치가 exit 을 봤어도 close 뒤 같은 틱의 stdout 을 버리지 않는다` |
| 래치를 `exec` 콜백 밖에서 건다 | **2 failed** | `exec 콜백 직후 동기로 온 exit 을 래치가 잡는다` |

**T1-01 은 이제 잠겼다** — Grok 이 "아무것도 단언하지 않는다" 고 지적한 자리에 테스트가 생겼고,
그 테스트가 초판 코드를 죽인다.

---

## 공격했으나 무너지지 않은 것 (HELD)

- **실제 스트림에서의 바이트 보존** — `PassThrough` 에 `write('HELLO')` + `end` 후 래치된
  exit 으로 수집하면 5바이트가 그대로 남는다. `data` 가 `close` 보다 먼저 배출되기 때문이다.
- **값 seed 의 정확성** — `code` · `signal` · `coreDumped` 세 값 모두 seed 를 지우면 죽는다.
  값이 잘못 실릴 여지는 없다.
- **래치 부착 시점** — `exec` 콜백 밖으로 옮기는 mutant 가 죽는다. 이 수정의 핵심 방어가
  실재한다는 증거다.
- **오류·중단 경로** — `openChannel` 이 객체를 이행하도록 바뀌었지만 `fail()` 은 그대로
  `client.destroy()` 를 부르고 `finally { client.end() }` 도 모든 경로에서 돈다.
  R31-03 계열 테스트 전부 초록.

---

## 남긴 것

- [B-92] `DONE` — 이 결함과 처리.
- [B-93] 신설 — 계획의 `**DONE**` 표기와 백로그 상태를 아무도 대조하지 않는다. 이 라운드가
  실측으로 드러낸 자리다([B-18] 이 계획에선 `DONE`, 백로그에선 OPEN, 실물은 둘 다 아니었다).
- [B-86] 이 다시 물렸다 — 1회차 900초 타임아웃. **범위 축소로 회복**했고 모델 교체는 불필요했다.
  재시도 정책을 규정에 적을지는 여전히 **사용자 결정**이다.
