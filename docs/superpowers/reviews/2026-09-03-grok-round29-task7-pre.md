# 라운드29 — Task 7 사전 검증 (신뢰 저장소 + `hostVerifier`)

> **대상** 계획의 Task 7 절 — 250~700행(451행). 미착수 태스크이므로 **스니펫이 곧 코드**다.
> **수단** `grok_build_delegate` · `sandbox: read-only` · 공격 축 다섯.
> **판정** `VERDICT: type these snippets as-is — NO because never-throw and live refs remain`

사전 검증이 필수인 셋(7·9·11) 중 첫째다. 근거는 신뢰 저장소가 보안 경계라는 것이다
(불변조건 2 — 호스트키 미등록/불일치 = 하드 실패).

## 저자가 먼저 실측하고 재보고를 금지한 것

- `npm run check` 초록 · 14 파일 · 662 tests
- 스니펫에 **B-4**(tmp+rename) · **B-27**(경로 방어) · **P2-05**(`get()` 이 던져도 verifier 는
  안 던진다)가 이미 배선돼 있다. 그 셋의 부재 보고는 무효.
- 미import 심볼은 계획이 이미 경고했고 `tsc` 가 문다. 보고 대상 아님.

## 발견 — 전건 직접 재현 (계획 스니펫을 그대로 전사해 node 로 돌림)

### R29-01 | 형상 오류 엔트리가 `verify` 를 던진다 | HIGH | conf 99

스니펫은 `store.get()` **만** try 로 감쌌다. 바로 위 주석이 "절대 던지지 않는다" 라고
약속하는데도 그렇다.

```
keyBlobBase64 누락      ⚠ 던졌다 — TypeError
keyBlobBase64 가 숫자    ⚠ 던졌다 — TypeError
keyBlobBase64 가 객체    ⚠ 던졌다 — TypeError
keyBlobBase64 가 빈 배열  반환 false · outcome mismatch
```

ssh2 안에서 던지면 원인을 알 수 없는 프로토콜 에러가 되어 `outcome()` 매핑이 통째로
죽는다. **보증의 자리는 함수 전체**다.

### R29-02 | 메모리 저장소가 호출자 객체를 그대로 보관 | HIGH | conf 99

```
등록 직후 정상 키 verify              true
공격자 키 verify (변조 전)            false
⚠ 호출자 객체 변조 후 공격자 키 verify   true
list()[0] 이 같은 참조인가            true
저장된 엔트리가 동결됐는가             false
```

`readonly` 는 타입 마찰일 뿐이다 — 라운드28과 같은 문장이고, 이번에는 **신뢰 저장소**다.

### R29-03 | `host` 를 verify 마다 라이브로 읽고 반환 객체가 비동결 | HIGH | conf 99

```
web2 키를 web1 verifier 로 (변조 전)   false
⚠ host 변조 후 web2 키 verify         true
verifier 객체가 동결됐는가             false
⚠ v.verify 교체 성공                  true
outcome 이 동결됐는가                 false
⚠ outcome 변조 후 kind               ok
```

`createPolicyEngine`(epoch 스냅샷 · `autoAllow` 라이브)과 **같은 모양**이다. 라운드28이
닫은 클래스를 Task 7 이 그대로 다시 여는 참이었다.

### R29-04 | `read()` 가 JSON 문법만 본다 | MEDIUM | conf 95

```
배열이 아닌 객체 {}   get 던짐 → TypeError        | verify false · store-unavailable
숫자 배열 [1,2,3]    get → undefined            | verify false · unknown      ← 오진
빈 파일             get 던짐 → SentinelError     | verify false · store-unavailable
```

`[1,2,3]` 이 **조용히 미등록으로 보이는 것**이 가장 나쁘다. 운영자가 그 말을 듣고
`trust add` 를 하면 그 쓰기가 손상된 파일을 덮어써 남은 키까지 지운다.

## 저자가 Grok 의 HELD 에서 더 찾은 것 — B-27 의 오라클이 틀렸다

Grok 은 `../evil`·`foo/../../etc/passwd` 가 "basename 으로 dir 안. 탈출 실패" 라며
HELD 로 넘겼다. 탈출하지 않는다는 것은 **맞다.** 그런데 실측하면:

```
tenantId "../evil"                 허용 → evil.json
tenantId "foo/../../etc/passwd"    허용 → passwd.json
tenantId ""                        허용 → .json
tenantId "a\b"                     허용 → b.json
디렉터리 최종 내용                   .json, b.json, evil.json, passwd.json
```

**거부되지 않는다.** `basename` 이 조용히 중화해서 `../evil` 과 `evil` 이 **같은 신뢰
저장소를 공유**한다 — 테넌트 격리가 파일명 층에서 무너진다. 그리고 B-27 이 명세한
테스트("상태 디렉터리를 벗어나지 못한다")는 이 상태에서도 **통과한다.**

발견이 아니라 **오라클이 틀린 자리**다. 이중 방어는 스키마와 **같은 술어**여야 한다 —
더 느슨한 두 번째 술어는 첫 번째를 보증하지 못한다.

## 저자의 프로브가 틀렸던 두 곳

1차 프로브에서 두 번 틀렸다. 기록해 둔다:

- **R29-02 의 ESC 판정이 오탐**이었다. ESC 가 이스케이프된 뒤에도 남는 `[` 를 "원문
  통과" 로 셌다. 정밀 판정으로 다시 쟀다.
- **R29-03 이 전부 거짓 음성**이었다. `assemble(intent)` 를 1인자로 불러 전부
  `SHELL_FAMILY_UNSUPPORTED` 로 죽은 것을 "키가 거부됐다" 로 읽었다. **Grok 이 옳았다.**

## HELD — 공격했으나 무너지지 않은 것

- `parseKeyType` 길이 판정: `blob.length<4` · 거짓 길이 9999 · `len>64` 전부 `''`
- 경로 탈출 자체: `..`·`.` 는 거부되고 나머지도 디렉터리 밖으로 나가지 않는다
- 바이트 동치 판정: 다른 키는 false. 저장된 `keyType` 이 거짓이어도 blob 이 같으면 true
- P2-05 배선은 동작한다(던지는 `get` → `store-unavailable`) — **테스트만 없었다**
- 내부 Map 은 밖으로 노출되지 않는다

## 예정 테스트 개수 — 계획이 13 이라 했고 실제는 12 다

```
$ awk 'NR>=250 && NR<=700' <plan> | grep -c "^\s*it("
12
```

빠진 13번째는 구현 주석이 스스로 요구한 `throwingStore()` 페이크다. 그리고 예정 테스트는
**전부 메모리 저장소**만 쓴다 — 원자 쓰기·손상 검출·경로 방어는 예정 테스트가 0건이었다.

## 반영

TDD 로 다시 썼다. RED(모듈 없음)를 눈으로 확인하고 최소 구현 → GREEN.
**662 → 737 passed + 1 skipped.** mutation 12종 중 9종 사멸, 생존 3종은 라운드30 문서에
사유와 함께 적었다.

함께 닫은 것: **B-4**(원자 쓰기 + fsync) · **B-27**(같은 술어로 거부) · **B-66**(스키마를
소문자로 좁혀 부팅에서 거부) · **B-60**(갱신일 게이트 — Task 7 이 GOVERNANCE 를 건드리자
같은 자리에서 두 번째로 밟았다).

**사전이 사후를 대체하지 못한다** — 이어서 라운드30을 돌렸고, 거기서 오라클 공백 다섯이
더 나왔다.
