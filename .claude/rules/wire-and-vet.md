---
paths:
  - "packages/core/src/wire/**"
  - "packages/core/src/policy/**"
  - "packages/core/test/{assemble,quote,vet,allowlist}.test.ts"
---

# 와이어와 검증 — "검사한 값 = 실행되는 값"

불변조건 8이 이 저장소의 중심이다. 그것을 지키는 장치가 셋이고, 셋 다 **왜 그 모양인지**가
코드에서 유도되지 않는다.

## 1. `assemble` 이 유일한 인용기 — 결과는 3단 동결

`Operation` · `wire` · `argvCanonical` 을 전부 동결한다. 하나라도 빠지면:

```
vet(op, …)                        ← 정책·감사가 "'df' '-h'" 를 본다
op.wire.text = "'rm' '-rf' '/'"   ← 통과했었다
op.hash                           ← 옛날 값 그대로. 감사와 실행이 갈린다
```

**동결의 주인이 `assemble` 인 이유**: Task 6에서 동결하면 "만든 뒤 vet 전에 바꾸는" 창이
남는다. `assemble` 이 스스로 "이후 정책·감사·grant·실행의 유일한 진실" 이라고 선언한
자리에서 닫는다. `readonly` 는 타입 마찰일 뿐 런타임에 아무것도 막지 않는다.

어댑터는 **재조립하지 않는다**. `vetted.wire.text` 를 그대로 보낸다.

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
3단 동결)을 요구한다. 동결된 객체도 getter 를 가질 수 있어 `get wire()` 로 우회됐다(R21-01).
`Object.isFrozen(undefined) === true` 도 함정이다.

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
`(a|aa)+` 는 통과하며 실측상 지수다(인자 40바이트에서 20초 초과). B-6 `DONE-PARTIAL`.

## 4096 은 ReDoS 통제가 아니다

에스컬레이션 임계값이다(B-34). ReDoS 폭발 지점이 31바이트라 4096 은 132배 위다 —
"길이 상한이 지수를 줄인다" 는 서술은 **도달하지 않는 지점을 자르고 있었다**(B-6 재판정).

## 전역 가드는 판정 함수 **안**에 둔다

`..` 세그먼트와 4096 검사는 `matchAllowRule` 의 루프가 아니라 `matchArgRule` 안에 있다.
루프에만 있으면 공개 API 를 직접 부르는 다음 호출자가 조용히 건너뛴다(T5-10).
`argv0` 에도 걸린다 — "전역" 이라는 이름이 인자 일부에만 참이면 안 된다(T5-12).
