# 라운드70 — 와이어 단일 진실의 **출력 쪽** (불변조건 8 · B-127 착수 전)

- **대상**: `wire/assemble.ts`(237행) · `policy/vet.ts`(176행) · `ssh/exec.ts` 의 전송 지점 ·
  `pipeline.ts` 의 감사 기록
- **수단**: `grok_build_delegate` · `sandbox: read-only` · **1축**
- **시점**: [B-127] 착수 **전**. 고치기 전에 **묶어야 할 것이 정말 hash↔text 뿐인지** 물었다.
- **판정**: `SPLIT — vet accepts uncoupled records; assemble path holds`

**사전 라운드를 돌린 것이 값을 했다.** B-127 이 적은 것은 hash↔text 하나였는데, 라운드가
**세 종류**를 찾았고 그중 하나(W2)는 백로그에 없던 이음매다. 그리고 **순진한 수정이 왜
거짓인지**를 미리 알려 줘서 그 구현을 하지 않았다.

## 판정 요약

| ID | 주장 | 저자 실측 | 처리 |
|---|---|---|---|
| W1-1 | hash(A)+text(B) 가 `VETTED` | **재현됨** | 채택 — 이번에 고침 |
| W1-2 | `hash` 가 접근자여도 통과 | **재현됨** | 채택 |
| W3-1 | `sourceKind` 가 없거나 접근자여도 통과 | **재현됨** | 채택 |
| W2-1·W2-2 | `text` ⟂ `argvCanonical`, `endsWith` 는 거짓 수정 | **재현됨** | **미반영** — 소유자 결정([B-136]) |

---

## W1-1 · 해시가 다른 명령을 말해도 통과한다 — HIGH · 채택

```
hash      = sha256:f17264d4…   ← "'df' '-h'" 의 해시
wire.text = "'rm' '-rf' '/'"   ← 보낼 것
vet       = VETTED
```

감사·봉투는 `op.hash` 를 싣고(`pipeline.ts`) 어댑터는 `wire.text` 를 보낸다(`exec.ts:236`).
즉 **증적이 실행된 바이트를 서술하지 않는다.**

**도달 가능성을 정확히 적는다.** `vet`·`assemble` 은 `index.ts` 에 없고 패키지 `exports` 가
깊은 import 를 막는다(`ERR_PACKAGE_PATH_NOT_EXPORTED`). `src` 안에서 `Operation` 을 만드는
곳은 `assemble` 하나다. 그러므로 이것은 **오늘의 취약점이 아니라 심도방어**다 — `vet` 의
기존 주석이 이미 그렇게 적고 있었고, 그 서술이 맞다.

**수정은 B-127 이 지정한 모양 그대로다.** 해시 식이 `assemble` 안에 인라인으로만 있어서
`vet` 이 대조하려면 공식을 다시 적어야 했다. `wire/hash.ts` 의 `wireHashOf` 하나를 양쪽이
**호출**한다. 지역 `sha256` 헬퍼는 죽은 코드가 되어 지웠다.

⚠ **구현 중 실측으로 잡은 것**: 그 헬퍼는 `sha256:` **접두사를 붙이고 있었다.** 빠뜨렸으면
오탐 가드가 제품 경로를 통째로 막았을 것이다. 접두사까지가 계약이라고 주석에 적었다.

## W1-2 · `hash` 가 접근자 · W3-1 · `sourceKind` 가 없거나 접근자 — MED · 채택

라운드62 가 `isDataProp` 를 `wire`·`text`·`argvCanonical` 에 걸었는데 **해시 정의역의 두
필드는 빠져 있었다.** 접근자면 검사 시점과 사용 시점에 다른 값을 준다:

```
vet = VETTED · 읽을 때마다: f17264d4… / 846c5ca0…
sourceKind 없음 → vet = VETTED (값은 undefined)
```

둘 다 데이터 프로퍼티 + 값 검사를 걸었다.

## W2 · `text` ⟂ `argvCanonical` — **미반영** ([B-136])

**Grok 이 가장 값진 일을 한 지점이고, 그 값은 "고치지 말라" 는 정보였다.**

실측으로 셋이 확인됐다:

```
맨몸      text="'df' '-h'"                        quoteArgv=같다
cwd       text="CDPATH= cd -- '/tmp' && 'df' '-h'" quoteArgv=다르다  끝이같다=true
env       text="A='1' 'df' '-h'"                   quoteArgv=다르다  끝이같다=true
shell     text="rm -rf /"                          quoteArgv=""      끝이같다=true(무엇이든)
덫        text="'rm' '-rf' '/' && 'df' '-h'"       해시 정직         끝이같다=true
```

즉 **`endsWith` 는 거짓 수정이다** — 덫이 통과하고, `shell` 은 `quoteArgv([]) === ""` 이라
무엇이든 통과한다. 진짜 관계는 `text === cdPrefix? + envPrefix? + quoteArgv(argv)` 인데
`cwd`·`env` 는 `Intent` 에 있고 `Operation` 에 없어 **`vet` 이 재구성할 수 없다.** 적으면
`assemble` 의 접두사 문법과 **두 번째 해석기**가 된다 — B-127 이 피하라고 한 바로 그것이다.

**저자가 덧붙인 측정 하나가 이 항목의 성격을 바꿨다.** `op.wire.argvCanonical` 을 읽는
제품 코드가 **0건**이다(grep 전수). 정책·감사·승인화면·taint 는 전부 `Intent` 스냅샷을
쓰고 어댑터는 `text` 만 본다 — `vet` 의 모양 검사가 **유일한 독자**다. 그러므로 오늘은
결과가 없고, 위험은 **누가 그것을 읽는 순간** 생긴다([B-110] 의 화면 ≠ 와이어).

선택지 셋(해시 정의역에 넣기 = 스펙 §2-1 변경 · 필드 제거 · "읽지 마라" 규칙)은 전부
소유자 결정이라 [B-136] 으로 남겼다.

---

## 무너지지 않은 것

- **제품 경로는 성립한다** — `runPipeline` 은 언제나 `assemble(snap)` 을 거치므로 정직한
  exec 의 해시 = 보낸 바이트, `sourceKind` 는 스냅샷과 Operation 이 같다.
- **`snapshotIntent`** 가 `Intent` 의 게터가 정책·감사·와이어를 갈라놓는 것을 막는다
  (라운드63 이 세운 자리가 여기서 다시 확인됐다).
- **패키지 `exports`** 가 `@sentinel-ssh/core/dist/policy/vet.js` 깊은 import 를 막는다.
- **3단 동결**은 그대로 문다(라운드62에서 mutation 으로 잠갔다).

## mutation

| 변이 | 결과 | 비고 |
|---|---|---|
| S1 `vet` 의 해시 대조 제거 | **사멸** (2건) | |
| S2 해시 정의역에서 `sourceKind` 제거 | **사멸** (5건) | 기존 회귀 가드가 같이 물었다 |
| S3 `isDataProp(op,'hash')` 제거 | **생존 → 테스트 고친 뒤 사멸(S3b)** | 아래 |
| S4 `isDataProp(op,'sourceKind')` 제거 | **사멸** | |
| S5 `sourceKind` 값 검사 제거 | **생존 → 테스트 더한 뒤 사멸(S5b)** | 아래 |

**생존 둘이 이 라운드의 교훈이다.**

- **S3** — 게터 테스트가 `n === 1 ? 정직 : 거짓` 이었다. 그러면 `typeof` 검사와 해시 대조가
  **두 번 읽는 우연**으로 잡는다. 읽기 횟수는 구현 세부이고 공격자가 맞출 수 있다.
  게터가 **항상 정직한 값**을 주게 바꾸고, 그래도 거부되는지(= 모양으로 거부하는지)를 센다.
  `reads === 0` 까지 단언해 "값으로 잡은 것" 과 "모양으로 잡은 것" 을 갈랐다.
- **S5** — `sourceKind` 값 검사가 **해시 대조에 가려** 있었다. `undefined` 는 해시가 안 맞아
  잡히지만, **그 값으로 계산한 해시를 같이 달면** 통과한다. 스펙이 `sftp` 를 미래 종류로
  적어 두었으므로 그 케이스를 테스트로 세웠다 — 도달하지 않아도 지우면 조용히 열린다.

## 백로그

[B-127] `DONE`. [B-136] 신설 — `argvCanonical` 을 아무도 읽지 않는다(소유자 결정 셋).
