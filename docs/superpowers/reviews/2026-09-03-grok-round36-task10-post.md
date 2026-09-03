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

**판정** `VERDICT: the tests are an honest oracle — NO because real escapes and allowlist go unasserted`

## 발견 — mutant 5종, 전부 생존

라운드32·34에 이어 세 번째로 **Grok 이 지목한 것이 전부 맞았다.**

### M2 — `frozenSource` 의 필드별 복사가 곧 B-33 allowlist 인데 아무도 안 봤다

`{...s, hostId: s.hostId, …}` 로 바꾸면 호출자가 넣은 **아무 필드나** 세션에 남는다 —
`wireText` 든 `env` 든. 그런데 `toMatchObject` 는 여분 키를 허용하고 픽스처가 그런 필드를
한 번도 안 넣어서 898 이 전부 초록이었다.

**allowlist 는 "무엇이 있는가" 가 아니라 "무엇이 없는가" 로 검사해야 한다.**
키 집합을 전수로 걸었다(exec 3개 · shell 4개).

### M1·M3·M4·M5 — 이스케이프가 무엇을 만드는지 아무도 안 봤다

속성 위조 표는 "한 줄인가 · 따옴표가 12개인가" 만 본다. 그래서 넷이 살아남았다:

- **M1** `&` 이스케이프 삭제 — 픽스처에 **기존 엔티티가 없어서** 안 걸린다.
  값 안의 `&quot;` 가 진짜 따옴표로 읽히면 그것이 곧 속성 위조다
- **M3** `\p{Cf}` 제거 — BiDi 는 개행도 따옴표도 아니다
- **M4** `>` 이스케이프 삭제 — **첫 `>` 가 태그를 끝내는 그 `>`** 인지 아무도 안 봤다.
  `host="a&lt;b>c"` 는 태그를 속성 한가운데서 끝낸다
- **M5** `g` 플래그 제거 — 픽스처가 위험 문자를 **하나씩만** 넣었다

## 반영 — 다섯 다 메우고 재확인

```
기준선                                907 passed | 2 skipped
M1 & 이스케이프 삭제                     1 failed
M2 source 를 통째 스프레드                1 failed
M3 DECEPTIVE 에서 Cf 제거               2 failed
M4 > 이스케이프 삭제                     1 failed
M5 DECEPTIVE 에서 g 플래그 제거           1 failed
복원 후                                907 passed | 2 skipped
```

## 지운 것 — `candidate !== ''`

Grok 이 "살아 있는 방어가 아니다" 로 지목했고 확인해 보니 `''.includes('')` 가 `true` 라
아래 `!body.includes(candidate)` 가 이미 빈 문자열을 거부한다. 설령 통과해도
`nonce === ''` 가 다시 잡는다 — **이중 중복**이다.

라운드34에서 `redact` 의 `toJSON` 분기를 지운 것과 같은 판단이다:
**테스트가 죽일 수 없는 방어는 방어가 아니다.**

## HELD — Grok 이 넘지 못한 것

- `DECEPTIVE` 통째 삭제 — `개행` 케이스가 막는다(`\n` 이 태그를 두 줄로 쪼갠다)
- `&` 를 마지막에 돌리기 — 따옴표 위조 테스트의 `toContain('&quot;')` 가 막는다
  (과잉 이스케이프하면 `&amp;quot;` 가 되어 그 부분문자열이 사라진다)
- `body.includes(candidate)` 삭제 — nonce 재뽑기 테스트(`n === 2`)가 막는다
- argv 사본·내부 동결 삭제 — 호출자 객체 변조 테스트와 `isFrozen` 이 막는다
- `refs.slice(-n)` — `recent(0) === []` 가 막는다(`-0` 은 `0` 이라 전부 반환된다)

## 이 라운드가 남긴 것

라운드34가 "픽스처가 한 번도 흔들지 않는 필드는 봉인된 적이 없다" 였다면, 여기서는
**"방어가 만든 결과를 보지 않고 부작용만 보면 그 방어는 검사받지 않은 것"** 이다.
"한 줄인가 · 따옴표가 12개인가" 는 이스케이프의 **부작용**이지 이스케이프 자체가 아니다.
엔티티 결과를 직접 단언하는 것이 그 클래스의 처방이다.
