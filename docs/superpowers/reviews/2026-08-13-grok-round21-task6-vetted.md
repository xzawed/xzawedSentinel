# 라운드 21 — Task 6 `Vetted` 이중 경계 적대 검증 (Grok)

> **대상** `packages/core/src/policy/{vet,engine}.ts` · `src/wire/assemble.ts`(동결) · `test/vet.test.ts`
> **시점** 2026-08-13 · 구현 커밋 `87fab6e` 직후
> **수단** Grok Build 2회 — 착수 전 스니펫(T6-01~06) + 구현 후 실물(R21-01~06)
> \+ 저자 전건 실측 재현 + mutation 13종
> **결과** 사전 6건 · 사후 6건 · **Grok 판정 두 번 다 "이중 경계는 거짓(NO)"** → 수정 후 6개 공격 전부 차단
>
> 592 tests (Task 6 착수 전 550). mutation 12/13 사멸(1건 치환 패턴 불일치).

---

## 0. 이 태스크의 교훈 — 이름이 보증이 아니다

계획은 이 태스크를 **"타입 브랜드 + WeakMap 런타임 토큰의 이중 경계"** 라고 불렀다.
Grok 은 착수 전에 한 번, 구현 후에 한 번 **둘 다 "NO"** 를 냈다. 두 번의 이유가 달랐다:

| | 무너진 이유 |
|---|---|
| 사전(T6-02) | 토큰이 **객체 동일성**인데 그 객체가 동결돼 있지 않았다 |
| 사후(R21-01·03) | 동결을 확인하는 방법이 `Object.isFrozen` 뿐이라 **getter 로 우회**됐고, 결합 검사가 **이름만** 봐서 위조 봉투가 통과했다 |

**두 번째가 더 값지다.** 첫 번째는 계획을 읽으면 보이지만, 두 번째는 "고쳤다" 고 믿은 뒤에야
드러난다. 사전 검증만 했으면 이중 경계는 여전히 거짓인 채로 Task 8 이 그 위에 올라갔을 것이다.

---

## 1. 사전 발견 (T6-01~06) — 요지

| ID | 등급 | 요지 |
|---|:--:|---|
| **T6-02** | **CRITICAL** | vet 이후 `op.wire.text` 교체가 멤버십을 유지하고 **`hash` 는 옛날 값 그대로** — 불변조건 8 붕괴 |
| **T6-03** | HIGH | `vetRecordOf(op)` 가 존재 확인만 — `VetRecord` 의 범위 필드 3개가 설계상 죽은 필드(라운드19 P2-01 재확인) |
| **T6-04** | HIGH | 재-vet 이 덮어쓴다 · 기록을 **참조로** 저장해 사후 변조가 조회에 반영 |
| T6-01 | MEDIUM | 깊은 경로 import 를 막는 것은 `exports: {"."}` 이지 "index 에서 re-export 안 함" 이 아니다 |
| T6-05 | MEDIUM | `epochOf(cfg.policy)` 는 테넌트·호스트 정체성·transfer 변경에 반응하지 않는다 |
| T6-06 | MEDIUM | `evaluate` 가 `isAutoAllowed` 를 안 부르고 인라인 매처를 쓰면 `env`·`cwd` 가 새는데 테스트가 초록 |

**동결의 주인은 Task 2 로 정했다.** Task 6 에서 동결하면 "만든 뒤 vet 전에 바꾸는" 창이
남는다. `assemble` 이 스스로 "이후 정책·감사·grant·실행의 유일한 진실" 이라고 선언한
자리에서 3단 동결(`Operation`·`wire`·`argvCanonical`)했다. `ResolvedHost` 는 이미
라운드11·13 에서 2단 동결됐는데 정작 와이어를 나르는 `Operation` 만 안 돼 있었다(SC-1).

---

## 2. 사후 발견 (R21) — 고친 뒤에도 뚫렸다

### R21-01 · `Object.isFrozen` 은 getter 를 막지 못한다 — `HIGH` · 확신 99

동결된 객체도 **접근자 프로퍼티**를 가질 수 있다. 호출마다 다른 객체를 돌려주면
`vet` 은 정상 wire 를 검사하고 어댑터는 악성 wire 를 읽는다:

```
isFrozen(op)=true · isFrozen(op.wire)=true → vet 통과
이후 op.wire.text === "'rm' '-rf' '/'"     ← 어댑터가 보낼 값
```

**처리** `assemble` 이 내보내는 **모양**을 요구한다 — `wire`·`text`·`argvCanonical` 이
전부 **데이터 프로퍼티**여야 하고, 3단 다 동결이어야 한다.

### R21-02 · `Object.isFrozen(undefined) === true` — `MEDIUM`

`{wire: undefined}` 를 동결하면 통과했다. `argvCanonical` 미동결도 통과해 `push` 가 됐다.

### R21-03 · 결합 검사가 이름만 봐서 위조 봉투가 통과한다 — `HIGH` · 확신 99

`vetRecordOf` 는 `hostId`·`tenantId`·`inventoryEpoch` 만 봤다. 셋 다 문자열이므로
**A의 epoch 에 B의 config 를 끼운 봉투**가 통과한다(실측):

```
정직한 hostB   → EPOCH_MISMATCH        (인벤토리 경로는 작동)
위조 봉투      → **통과**
                 기록상 web1, 실제 접속 evil.example root:2222 key=/tmp/stolen
```

`inventoryEpoch` 은 인벤토리 **버전**이지 호스트 **정체성**이 아니다. 정직한 hostB 가
걸리는 것은 우연이지 정체성을 본 것이 아니다.

**처리** `hostIdentity = epochOf(host.config)` 를 vet 시점에 저장하고 조회 때 재계산해
대조한다. hostname·port·user·auth·shellFamily 중 하나만 달라도 걸린다.
**두 축이 각자 다른 것을 잡는다** — 정체성(digest)과 버전(`inventoryEpoch`).

### R21-04 · `evaluate` 는 `host` 를 보지 않는다 — `MEDIUM`

A단계 설계상 의도다(호스트별 정책이 없다). 다만 R21-03 과 겹치면 **정책도 vet 도
접속 대상을 고정하지 않는 상태**였다. R21-03 을 고치면서 그 축은 `vetRecordOf` 가 맡는다.

### R21-05 · `principal` 동결이 1단 — `LOW`

`Principal` 의 필드는 전부 문자열이라 오늘 새는 것은 없다. 중첩 객체가 생기는 날 열린다.
`isFrozen(got.principal)` 테스트로 잠갔다.

### R21-06 · 초록으로 남는 mutant — `HIGH (테스트 공백)`

Grok 이 지목한 것: `||`→`&&`(반쪽 동결 픽스처 부재) · `vetRecordOf` 검사 순서 ·
`principal` 동결 제거 · `_host` 무시. 각각을 죽이는 테스트를 넣었다.

---

## 3. API 가 바뀌었다 — 계약으로 막는다

호출자가 검사를 **건너뛸 방법 자체를 없애는** 것이 이 라운드의 설계 결론이다.

```ts
// 이전 — 호출자가 호스트 결합 필드를 직접 채운다. 기록과 실제 대상이 갈릴 수 있다.
vet(op, rec: VetRecord)
vetRecordOf(op)

// 이후 — vet 이 host 에서 파생한다. vetRecordOf 는 host 를 필수로 받는다.
vet(op, host: ResolvedHost, input: VetInput)   // VetInput = { principal, decision, policyEpoch }
vetRecordOf(op, host: ResolvedHost): VetRecord // + hostId · tenantId · inventoryEpoch · hostIdentity
```

**1인자 오버로드를 두지 않는다.** 라운드19 P2-01 이 실측했듯, 편의 오버로드가 있으면
어댑터는 그것을 쓰고 결합 검사는 죽은 코드가 된다.

---

## 4. 수정 후 재공격 — 6/6 차단

```
차단  R21-03 위조 봉투(A epoch + B config)   NOT_VETTED
차단  R21-01 getter wire 바꿔치기            NOT_VETTED
차단  R21-01 getter text                     NOT_VETTED
차단  R21-02 argvCanonical 미동결            NOT_VETTED
차단  R21-02 wire:undefined                  NOT_VETTED
차단  R21-06 반쪽 동결                       NOT_VETTED

정상 경로: web1 / principal 동결 true
```

**mutation 13종 중 12 사멸** (1건은 치환 패턴 불일치로 미실행):
`assemble` argvCanonical 동결 · `vet` 모양검사 · getter 검사 · argvCanonical 동결검사 ·
재-vet 금지 · 기록 동결 · principal 동결 · `vetRecordOf` 정체성/이름/epoch 검사 ·
`engine` 테넌트 검사 · `engine` 인라인 매처.

---

## 5. 남은 것

- **`evaluate` 는 여전히 `host` 를 쓰지 않는다** — A단계 설계다. 호스트별 정책이 생기는
  B/C단계에서 그 인자가 살아난다. 지금 접속 대상을 고정하는 것은 `vetRecordOf` 뿐이다.
- **패키지 내부는 신뢰 경계가 아니다** — `import { vet }` 는 패키지 안에서 누구나 할 수
  있다. 스펙 §9 도 그렇게 주장하지 않는다. 밖을 막는 것은 `exports: {"."}` 이고
  회귀 테스트 3건이 있다.
- **B-33(승인 화면 비밀) · B-39(승인 화면 위생)** — Task 6 의 역포인터에 걸려 있으나
  **렌더링 계층이 아직 없어** 이 라운드에서 닫지 않았다. Task 11(승인 화면 배선) 몫이다.
