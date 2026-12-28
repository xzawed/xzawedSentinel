---
paths:
  - "packages/core/src/wire/**"
  - "packages/core/src/policy/**"
  - "packages/core/test/{assemble,quote,vet,allowlist}.test.ts"
---

# 와이어와 검증 — "검사한 값 = 실행되는 값"

불변조건 8이 이 저장소의 중심이다. 그것을 지키는 장치가 셋이고, 셋 다 **왜 그 모양인지**가
코드에서 유도되지 않는다.

## 1. `assemble` 이 유일한 인용기 — 결과는 2단 동결

`Operation` 과 `wire` 를 둘 다 동결한다. 하나라도 빠지면:

```
vet(op, …)                        ← 정책·감사가 "'df' '-h'" 를 본다
op.wire.text = "'rm' '-rf' '/'"   ← 통과했었다
op.hash                           ← 옛날 값 그대로. 감사와 실행이 갈린다
```

**동결의 주인이 `assemble` 인 이유**: `vet` 에서 동결하면 "만든 뒤 vet 전에 바꾸는" 창이
남는다. `assemble` 이 스스로 "이후 정책·감사·grant·실행의 유일한 진실" 이라고 선언한
자리에서 닫는다. `readonly` 는 타입 마찰일 뿐 런타임에 아무것도 막지 않는다.

어댑터는 **재조립하지 않는다**. `vetted.wire.text` 를 그대로 보낸다.

**동결은 재할당만 막는다 — 값이 가변 객체면 안을 못 막는다.** `wire.text` 가 `Buffer` 면
동결을 전부 통과하고도 `buf.write(...)` 로 바이트가 바뀐다. 그래서 `vet` 이
**문자열인지까지** 본다(라운드62 S1-1). "동결했으니 안전하다" 를 전제하는 나머지 방어가
전부 그 위에 서 있다.

## 1-b. 호출자 `Intent` 는 **한 번만** 읽는다

`runPipeline` 이 `intent` 를 네 번 읽었다 — `assemble`(와이어) · `timeoutMs` ·
`describe`(감사) · `policy.evaluate`(판정). `intent` 는 **호출자가 준 객체**이므로
getter 하나면 그 넷이 다른 값을 본다. 실측:

```
sent     "'rm' '-rf' '/'"    ← ssh2.exec 에 간 바이트
audit    ["df","-h"]         ← 감사에 남은 것
decision allow               ← 정책이 본 것
```

`snapshotIntent` 가 **`assemble` 보다 먼저** 한 번 읽고 얼린다. **순서가 계약이다** —
뒤로 가면 와이어만 옛 값으로 굳는다. 그 아래로 `intent` 를 다시 읽는 코드를 넣지 마라.

`Array.from` 인 이유: spread 는 iterator 를, 인덱스 접근은 `get` 을 쓰고 **Proxy 는 그 둘에
다르게 답할 수 있다** — 인용기(`argv.map`)와 매처(`[head, ...rest]`)가 각각 다른 쪽을 쓴다.
⚠ 그것을 시험할 때 **인덱스만 바꾸면 안 갈린다**(배열 기본 iterator 도 인덱스 `get` 을
탄다) — `Symbol.iterator` 자체를 다르게 답해야 재현된다.

⚠ **이 방어는 한때 `timeoutMs` 에만 있었다.** 주석이 위험까지 정확히 적어 두고 한 필드만
막았다 — 같은 논거를 옮기지 않은 것이 결함이었다. 새 필드를 `Intent` 에 더하면
`snapshotIntent` 에도 더한다.

## 2. `Vetted` 이중 경계 — WeakMap 이 경계다

타입 브랜드는 마찰이고 **모듈 private WeakMap 이 경계**다. `as Vetted` 캐스트로 멤버십을
위조할 수 없는 이유가 그것이다.

API 계약 두 가지를 **깨지 마라**:

- `vet(op, host, input)` 이 호스트 결합 필드(`hostId`·`tenantId`·`inventoryEpoch`·
  `hostIdentity`)를 **`host` 에서 파생**한다. 호출자가 넘기게 두면 기록과 실제 접속 대상이
  갈린다 — A의 epoch 에 B의 config 를 끼운 봉투가 통과했었다(R21-03).
- `vetRecordOf(op, host)` 는 **1인자 오버로드가 없다.** 편의 오버로드가 있으면 어댑터는
  그것을 쓰고 결합 검사는 죽은 코드가 된다(P2-01 이 실측한 형태).

`vet` 은 `Object.isFrozen` 만 보지 않는다 — **`assemble` 이 내보내는 모양**(데이터 프로퍼티 ·
2단 동결)을 요구한다. 동결된 객체도 getter 를 가질 수 있어 `get wire()` 로 우회됐다(R21-01).
`Object.isFrozen(undefined) === true` 도 함정이다.

**모양만으로도 부족하다 — 해시가 그 와이어를 서술하는지 다시 계산한다**([B-127]). `df` 의 해시를 단 채 `rm -rf /` 를 담은 동결
객체가 통과했었다. 식은 `wire/hash.ts` 하나이고 `assemble` 과 `vet` 이 같이 부른다. 그 식에 들어가는 `sourceKind` 와 견주는
`hash` 도 데이터 프로퍼티여야 한다 — 접근자면 검사한 값과 쓰는 값이 갈린다.

## 3. 부팅 게이트 — "조용히 죽은 규칙보다 부팅 오류가 낫다"

`config/schema.ts` 가 `CONFIG_INVALID` 로 프로세스를 죽인다: 비정규형 `pathUnder` ·
컴파일 불가 `argPattern` · **중첩 수량자**(ReDoS) · 영원히 매칭되지 않는 죽은 규칙.

`policy/rules.ts` 가 **아무것도 import 하지 않는 잎 모듈**인 이유: 부팅 게이트와 매칭이
`hasDotDotSegment` · `MAX_AUTO_ALLOW_ARG_BYTES` 의 **같은 정의**를 써야 한다. 두 곳으로
갈리면 한쪽만 고쳐지고, 죽은 규칙이 조용히 살아나거나 산 규칙이 조용히 죽는다.

`argPattern` 계약은 **순서가 계약**이다 — bare 선컴파일(정의역 검증) → `^(?:p)$`(앵커).
감싸기만 하면 `x)|(.*)|(?:y` 가 임의 인자에 매칭되고, 앵커가 없으면 `nginx|nginx-full` 이
조용히 영원히 발동하지 않는다.

**부팅을 통과한 패턴이 안전하다는 뜻이 아니다.** 게이트는 중첩 수량자만 잡는다. 교대 중복
`(a|aa)+` 는 통과하며 지수 시간이다(실측은 스펙 §9-14 하나에만 있다 — 숫자를 옮겨 적지 마라).
B-6 은 **부팅 경고 유지**로 닫혔다(2026-10-27 소유자 결정) — 정적 거부로 되살리지 마라.

## 4096 은 ReDoS 통제가 아니다

에스컬레이션 임계값이다 — 넘으면 승인을 받고 실행된다(스펙 §6-2 가드 2 · B-34).
**ReDoS 통제로 착각하지 마라.** 실측 근거와 수치는 스펙 §6-2 한 곳에 있다.

## 전역 가드는 판정 함수 **안**에 둔다

`..` 세그먼트와 4096 검사는 `matchAllowRule` 의 루프가 아니라 `matchArgRule` 안에 있다.
루프에만 있으면 공개 API 를 직접 부르는 다음 호출자가 조용히 건너뛴다(T5-10).
`argv0` 에도 걸린다 — "전역" 이라는 이름이 인자 일부에만 참이면 안 된다(T5-12).
