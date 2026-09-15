# 라운드75 — 감사 `end` 의 **범위 결정** (B-138 착수 전)

- **대상**: `core/src/audit/chain.ts` 의 `AuditEvent` · `core/src/pipeline.ts` 의 `audit.end` ·
  설계 문서 §6-5(구현 상수)와 §8(오류표)
- **수단**: `grok_build_delegate` · `sandbox: read-only` · **범위 결정 라운드**
- **시점**: [B-138] 착수 **전**. 라운드74 가 이 항목에 *"화이트리스트를 코딩 전에 못박으면
  불변조건이 아니라 스키마 작업"* 이라는 조건을 달았고, 이 라운드가 그 못박기다.
- **판정**: `Two changes; B-138 first with its own bounded end.detail set.`

**이것은 코드 리뷰가 아니라 결정 라운드다.** 사용자의 요청으로 작업 방식을 바꿨다 —
무엇을 어떻게 할지를 Grok 에게 **먼저 묻고** 그 권장안으로 수행한다. Claude 가 설계·구현·
검증을 겸하는 것에 대한 구조적 완화다(GOVERNANCE §1).

## 저자 사전 실측 (Grok 이 이 위에서 답했다)

1. **스펙은 감사 레코드를 고정하지 않는다** — §6-5 가 고정하는 것은 `structuredContent`
   (MCP 응답, 12필드)다. `AuditEvent` 의 `end` 모양은 코드가 진실원이다.
2. **`end` 에 `detail` 이 없다** — `HOST_KEY_MISMATCH` 의 지문이 증적에 안 남는다.
3. ⚠ **스펙 §8 이 요구하는 것이 구현돼 있지 않다**: `audit.end | 기록 실패 | … + **stderr
   경보** + 재시도 큐`. 실물은 `catch { auditIncomplete = true }` 로 **조용히 삼킨다.**

## Grok 의 답과 저자의 검증

### S1 · 하나인가 둘인가 → **둘, B-138 먼저**

*"B-138 은 쓰기가 **성공했을 때** 체인이 무엇을 남기는가이고, §8 경보는 그 쓰기가 **일어나지
않았을 때**의 관찰자다 — 다른 데이터, 다른 패키지, 다른 테스트."* 채택했다. 지문은 쓰기가
성공해도 사라지고 있었으므로 그쪽이 먼저다.

### S2 · 화이트리스트 → **집합은 둘, 거르는 함수는 하나**

가장 값진 답이다. *"합치는 것은 라운드73 이 `known`/`offered` 를 `security` 에 넣고 아무
일도 안 일어난 방식이고, 합치면 무계 `why` 가 실행 **전** 이벤트에도 열린다.
**집합을 가르는 것이 방어이고 함수를 공유하는 것이 단일 해석기**다."*

`END_DETAIL_KEYS` = `known` · `offered` · `fingerprint` · `keyType` · `why`.
값은 **문자열만**, 지문류 128 · `why` 1024 코드포인트. `error` 는 최상위 문자열로 그대로 둔다.

**들이지 않는 것**: `script`·`text`·`argv`·`env`·본문·키 blob 원본·`identityFile` 경로·
스택·중첩 객체. *"`redact()` 는 키 **이름**만 보므로 값의 관문은 이 화이트리스트다."*

정제기는 새로 쓰지 않았다 — `forAuditDetail` 이 `forMessage` 와 **같은 `DECEPTIVE` 술어와
같은 `escapeCodePoint`** 를 쓴다(다만 `JSON.stringify` 로 감싸지 않는다 — 감사 레코드는
그 자체가 직렬화되므로 따옴표가 두 겹이 된다).

### S3 · 호환성 → **안전. 마이그레이션도 버전 표식도 불필요** (저자가 실측으로 검증)

```
canonicalJson({...base, detail: undefined}) === canonicalJson(base)  → YES  (안전)
canonicalJson({...base, detail: {}})        === canonicalJson(base)  → NO   (해시가 바뀐다)
sha256Fingerprint → SHA256:ZWAocNeil4BaA3N7WZ+5SKeuwLGJDheN2haGYTxHZ8Y  (50자, 경계 일치)
기존 레코드만 verifyChain                                             → {"ok":true}
```

Grok 의 *"`detail: {}` 를 쓰지 마라 — `canonicalJson` 은 `undefined` 는 지우지만 빈 객체는
남긴다"* 가 **정확했다.** 그래서 실을 것이 없으면 키 자체를 안 만든다.

### S4 · 재시도 큐 → **넣지 않는다** (판단 일치)

*"체인은 append-only 라 '재시도' 는 구멍을 메우는 것이 아니라 **늦은 별도 레코드**다.
메모리 큐는 정작 필요한 크래시에서 같이 죽고, 디스크 가득은 재시도해도 같이 실패하며,
종료 시 동작이 정의돼 있지 않다. **정직한 최소 버전이 없다.**"* 별도 백로그로 남긴다.

## Grok 이 예고한 실패 모드와 저자의 mutation

*"`endRecord` 의 `as` 캐스트가 런타임에서 여분 키를 이미 받는다. 새 화이트리스트 없이
`e.detail` 을 펼치거나 `DETAIL_KEYS` 로 거르면, 무계 덤프가 되거나 `detail` 은 생겼는데
지문은 여전히 없다."*

| 변이 | 결과 |
|---|---|
| Y1 `end` 에서 `detail` 제거 | **사멸** (2건) |
| Y2 화이트리스트 없이 `e.detail` 을 펼침 — **Grok 이 예고한 그것** | **사멸** (2건) |
| Y3 `security` 를 `END_DETAIL_KEYS` 로 바꿈 (`why` 가 샌다) | **사멸** (2건) |
| Y4 `why` 의 상한 제거 | **사멸** |
| Y5 빈 `detail` 을 붙임 | **생존 → 분기를 겨눈 뒤 사멸(Y5b)** |

**Y5 가 이 라운드의 교훈이다.** 그 자리를 **성공 경로**로 시험했는데 변이는 **예외 경로**에
있었다 — 둘은 다른 `append` 를 쓴다. 분기가 있는 곳을 겨워야 한다.

## 저자가 덧붙인 것

`hostKeyErrorOf` 의 **불일치가 `keyType` 을 안 싣고 있었다** — 미등록 경로는 싣는데 불일치는
빠져 있었다. 조사하는 사람에게 "무슨 종류의 키가 왔나" 는 지문만큼 먼저 보는 것이다
(알고리즘이 바뀌었으면 서버 교체일 수 있다).

## 백로그

[B-138] `DONE`. [B-140] 신설 — §8 이 요구하는 `audit.end` 실패의 **stderr 경보**
(실측: 구현돼 있지 않다). [B-141] 신설 — §8 의 **재시도 큐**(정직한 최소 버전이 없다).
