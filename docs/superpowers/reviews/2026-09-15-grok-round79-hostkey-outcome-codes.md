# 라운드79 — 호스트키 **결말 → 오류 코드** 매핑 (B-130 F2 + 새 실측)

- **대상**: `packages/core/src/ssh/host-verifier.ts` 의 `hostKeyErrorOf` (173줄 중 115~173) ·
  `packages/core/src/ssh/trust-store.ts` 의 `read()` (152~175) · `packages/core/src/errors.ts`
- **수단**: `grok_build_delegate` · `sandbox: read-only` · **1축**(매핑 하나)
- **왜 1축인가**: B-130 은 두 결함(F2 코드 분리 · F3 NFC/NFD 키잉)인데 **파일도 기전도
  다르다.** 라운드63·66 이 4축으로 900초 유휴 타임아웃에 죽었다 — **F3 은 다음 라운드**다.
- **묻는 것**: 결말 넷이 코드 둘로 접히는 것을 어떻게 풀 것인가. **새 코드를 몇 개** 만들고,
  **모델과 운영자에게 각각 무엇을 보일 것인가.**

## 저자 사전 실측 (전부 재현했다)

**F2 — 코드가 접힌다.** `unknown` · `store-unavailable` · `malformed` 셋이 전부
`HOST_KEY_UNKNOWN` 이다. 문안은 다르지만 **자동화와 모델은 코드를 본다.**

    손상된 저장소 → 코드 HOST_KEY_UNKNOWN   (진짜 미등록과 구별 불가)

**⚠ 새 실측 — B-139 부류가 이 자리에 살아 있다.** `store-unavailable` 은 라이브러리 원문을
**모델이 보는 `message` 에** 싣고 `detail` 은 **비어 있다**. 같은 파일의 주석이 *"모델에게
가는 것은 message 뿐이고 detail 은 감사와 운영자 stderr 로만 간다"* 고 적은 바로 아래다.

    코드   : HOST_KEY_UNKNOWN
    문안   : …저장소를 먼저 고쳐라: SentinelError: 신뢰 저장소가 손상됐다:
             SyntaxError: Expected property name or '}' in JSON at position 2 (line 1 column 3)
    detail : undefined

경로가 샐 수 있다 — `open` 단계 fs 오류는 **경로를 싣는다**(실측: `EBUSY: resource busy or
locked, open 'C:\pagefile.sys'` → 경로 포함 YES). `read` 단계는 안 싣는다(`EISDIR` → no).
`ENOENT` 는 빈 배열로 흡수되므로 이 경로에 닿지 않는다.

## 판정

    A1 | 코드는 하나가 아니라 **둘**이다        | conf 88
    A2 | 둘 다 OPERATOR_VISIBLE_CODES 에       | conf 90
    A3 | 원문은 message 가 아니라 detail.why   | conf 92
    A4 | 테스트가 옛 동작을 고정한다           | conf 95
    A5 | 불변조건 2 는 약해지지 않는다          | conf 80
    A6 | mutant — 코드만 만들고 집합을 잊는다   | conf 90

    RECOMMEND: 2 new codes: TRUST_STORE_UNREADABLE, HOST_KEY_MALFORMED
                operator-visible: both
                riskiest: 집합에서 빠뜨리고 message 에 원문을 남기는 것

**전건을 저자가 재현했다.** 반박한 것은 없다.

### A1 — 저자는 하나를 생각했고 Grok 이 둘이라고 했다

저자의 백로그 문장은 *"새 `SentinelErrorCode` **하나**"* 였다. Grok 이 `malformed`
도 접혀 있다고 지적했다 — 그리고 **어느 쪽으로도 접으면 안 된다**는 논거가 둘 다
구체적이었다:

- `SSH_CONNECT_FAILED` 로 접으면: 그 코드의 조치는 "에이전트·주소·방화벽" 인데
  **KEX 가 이미 바이트를 내놓은 뒤**다. 중간자가 쓰레기를 보내는 것이 정확히 이
  모양이고, 연결 문제로 읽으면 **재시도**가 된다.
- `HOST_KEY_UNKNOWN` 으로 접으면: `trust add` 를 시키는데 **harvest 가 그 blob 을
  다시 거부**한다. 운영자가 두 번 헛돈다.

저자 확인: `harvest.ts` 가 harvest 불가를 `SSH_CONNECT_FAILED` 로 접는 것은 맞다 —
**그러나 그것을 exec 이 베끼면 안 된다**는 것이 Grok 의 요점이고, 그 구별이 옳다.

### A2·A6 — 이 라운드가 실제로 막은 사고

Grok 의 A6: *"코드를 만들고 `OPERATOR_VISIBLE_CODES` 를 안 고친다 — 나머지는 전부
초록"*. 라운드74 가 `SSH_CONNECT_FAILED` 에서 **이미 낸 사고**다(표에는 "채택",
집합에는 없음).

그래서 게이트를 **손목록이 아니라 유도**로 만들었다 — `hostKeyErrorOf` **본문에서**
던지는 코드를 세서 전부 집합에 있는지 본다. 구현 중간에 실제로 빨강이 났다:

    × 그 코드가 전부 OPERATOR_VISIBLE_CODES 에 있다
      운영자에게 침묵하는 호스트키 결말: HOST_KEY_MALFORMED · TRUST_STORE_UNREADABLE

### A3 — 그리고 테스트가 누출을 고정하고 있었다

Grok 이 `ssh-exec.test.ts` 의 `expect(err.message).toContain('EACCES')` 를 지목했다.
그 위 주석은 *"코드는 같아도 메시지가 달라야 한다"* 였다 — **의도적으로 접은 것**
이고, 그 선택이 원문을 모델 문안에 붙들어 뒀다. 오라클이 취약점을 정상 동작으로
잠근 **여섯 번째** 사례다([B-143] 로 등재).

고친 모양은 `connectFailure` 와 같다 — 분류된 한국어 문안 + `{ why }`. 그리고
verifier 가 `String(e)` 로 **한 겹 더 감싸던** 것도 풀었다(`whyOf`). 저장소가 이미
`why` 에 담아 던지므로, 감싸면 원문이 문안 뒤로 밀리고 운영자 줄의 64 코드포인트
절단이 앞당겨진다.

### A5 — 불변조건 2 에 손대지 않았다

Grok 이 이름 하나를 바꾸게 했다: `UNAVAILABLE` 이 아니라 **`UNREADABLE`**.
`APPROVAL_UNAVAILABLE`(사람이 없었다 → 나중에 되기도 한다)과 닮으면 **재시도로**
읽히는데, 저장소를 못 읽는 동안 그 호스트는 하드 실패다. 이름이 곧 방어다.

⚠ Grok 은 불변조건 2 에 한 줄(`검증 불능도 하드 실패`)을 **제안**했다. 그것은
**문안 변경이라 소유자 결정**이므로 저자가 적용하지 않았다 — 「올린다」로 보낸다.

## 변이 실측 — 여섯 중 하나가 살아남았다

    사멸 ✔  M1 코드를 되돌린다 (저장소→미등록)      1건 빨강
    사멸 ✔  M2 원문을 문안에 되박는다               1건 빨강
    사멸 ✔  M3 why 를 뺀다                          1건 빨강
    사멸 ✔  M4 기형 키를 미등록으로 접는다          2건 빨강
    사멸 ✔  M5 집합에서 새 코드 둘을 뺀다           1건 빨강
    생존 ✗  M6 whyOf 를 String(e) 로 되돌린다

**M6 은 코드가 아니라 테스트를 고쳐 잡았다.** 다른 테스트가 결말을 **직접 주입**
해서 verifier 의 catch 를 지나지 않았다 — 부품을 아무리 시험해도 안 보이는 자리다.
저장소가 실제로 던지는 경로를 태우는 테스트를 더하니 사멸했다.

## 공격했으나 무너지지 않은 것

- **`HOST_KEY_UNKNOWN` 에 분기하는 소비자가 있는가** — `src` 에 **없다**(실측).
  집합 소속 검사뿐이다. 그래서 운영 코드가 조용히 매칭을 멈추는 일은 없다.
  **조용한 실패는 반대 방향**이었고 그것이 A6 다.
- **`put` 이 손상된 파일을 덮어쓰는가** — 아니다. `put` 도 `read()` 를 지나므로
  던진다. 위험은 조용한 손실이 아니라 **틀린 코드**였다.
- **게이트가 공허하지 않은가** — 유도가 0건이 되면 아무것도 세지 않으므로,
  `> 3` 과 `HOST_KEY_MISMATCH` 포함을 같이 단언한다.

## 올린다 — 소유자 결정

**불변조건 2 문안에 한 줄을 더할 것인가.** Grok 의 제안:
*「검증 불능(저장소 읽기 실패·키 기형)도 하드 실패. 미등록으로 취급하지 않는다.」*
지금 문안은 "미등록/불일치 = 하드 실패" 라 **코드를 이름으로 부르지 않으므로**
이번 분리로 약해지지 않는다. 그래서 **필수가 아니라 명료화**다. 다만 문안 변경은
GOVERNANCE 가 진실원이고 소유자 결정이라 **저자가 지어내지 않는다.**
