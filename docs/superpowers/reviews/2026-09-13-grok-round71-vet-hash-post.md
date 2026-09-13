# 라운드71 — `vet` 해시 결합 **사후** 검증 (B-127 착지 직후)

- **대상**: `wire/hash.ts`(신규) · `policy/vet.ts` 의 `frozenShapeIssue` · `wire/assemble.ts` 의 `wire()`
- **수단**: `grok_build_delegate` · `sandbox: read-only` · **1축** · 두 방향(거짓 음성·거짓 양성)
- **시점**: [B-127] 착지 **직후**. 라운드70 은 사전이었고, `CLAUDE.md` 규칙 3 이 사후를 필수로 만든다.
- **판정**: `BINDS — check bites; honest pipeline still vets`

## 발견 0건. 그런데 실측 하나가 코드를 한 줄 바꿨다

Grok 이 등급 있는 발견을 내지 않았다. **그것이 이 라운드의 결과이고 그대로 적는다.**
다만 보고서가 지나가듯 센 수치 하나가 값을 했다:

```
wire.text GET = 2회   (typeof 검사에서 한 번, 해시 대조에서 또 한 번)
```

**오늘 그것이 안전한 이유는 검사 순서다** — 저자가 양쪽을 직접 쟀다:

```
동결 대상 위 Proxy 로 값 뒤집기   → TypeError ('text' is read-only and non-configurable)
비동결 wire 에 뒤집는 게터        → NOT_VETTED (동결 검사가 먼저 문다)
```

즉 **구멍은 없었다.** 그러나 그것은 코드의 성질이 아니라 **순서에 대한 의존**이고,
누가 순서를 바꾸면 두 번 읽기가 그대로 구멍이 된다. `text` 를 **한 번만 읽어 붙잡도록**
고쳤다(실측으로 GET 2 → 1). `wire-and-vet.md` §1-b 가 `Intent` 에 대해 세운 규율과 같다.

⚠ **테스트 주석을 한 번 고쳤다 — 기록해 둔다.** 처음엔 새 테스트를 "동결 검사가 먼저임을
잠근다" 로 적었는데, 단일 읽기로 만든 순간 그 서술이 **거짓**이 됐다(실제로 무는 것은
`isDataProp` 다). 계약을 *"거짓말하는 `wire` 가 통과하지 않는다"* 하나로 좁히고, **어느
층이 무는지는 단언하지 않는다** — 박으면 층 하나를 재배치하는 것만으로 테스트가 빨개지고
정작 지키려는 성질은 그대로인데 다음 사람이 테스트를 고치게 된다.

## 무너지지 않은 것 — 이 라운드의 본론

**거짓 양성 0건이 가장 중요했다.** 해시 대조를 잘못 구현하면 제품 경로가 통째로 막히는데,
Grok 이 실물 `runPipeline` 을 열 가지 입력으로 끝까지 돌려 전부 `adapterHashOk: true` ·
exit 0 을 확인했다:

    맨몸 · cwd · env · cwd+env · shell · shell+cwd ·
    비ASCII(`'echo' '한글' 'café' '日本語'`) · 작은따옴표 포함 인자 ·
    4096바이트 인자 · 경로형 argv0(`'/usr/bin/df' '-h'`)

저자도 같은 축을 오탐 가드 다섯으로 잠갔고, **실셸 통합 테스트 95건이 초록**이다
(`npm run test:integration`, Docker 실 sshd).

**실패한 회피 시도들** (Grok 이 돌리고 저자가 형태를 확인한 것):

- df 해시 + rm 와이어 → `NOT_VETTED`
- `sourceKind` 를 `exec`→`shell` 로만 교체 → `NOT_VETTED`
- `sftp` + **일관된 해시** → `sourceKind 가 exec·shell 이 아니다`
- 상속된 `sourceKind`/`hash` 접근자 → `isDataProp` 가 거부(프로토타입 체인은 안 본다)
- `{valueOf}`·`Object('exec')` 래퍼 → `!==` 는 강제 변환하지 않아 거부
- `SHA256:` 대문자 · 공백 · 전각 `０` → 해시 불일치
- 정직한 값을 주는 `hash` 게터 → `hash 가 데이터 프로퍼티가 아니다`
- `op.wire.text = ...` 대입 → `TypeError`, 원본 그대로 통과

**NFC/NFD 는 바이패스가 아니다** — 해시 문자열이 ASCII 라 정규화가 항등이다. Grok 이
그것을 발견으로 내지 않고 명시적으로 "바이패스 아님" 으로 분류한 것이 정확하다.

## `wireHashOf` 의 강제 변환 — 발견이 아닌 이유

`wireHashOf` 는 템플릿 리터럴이라 `${undefined}`·`${['a']}`·`{toString}` 을 문자열로 바꾼다.
그러나 `vet` 은 **`typeof text === 'string'` 을 통과한 뒤에만** 그것을 부른다. 그리고
`assemble` 은 **자기가 저장한 바로 그 `text`** 를 해싱한다(`assemble.ts`). 그러므로
강제 변환이 두 값을 갈라놓는 경로가 없다. 이것도 그대로 적어 둔다 — "위험해 보이지만
아닌 것" 을 적지 않으면 다음 사람이 같은 것을 다시 판정한다.

## mutation

| 변이 | 결과 |
|---|---|
| T1 `wire` 동결 검사 제거 | **사멸** — 기존 라운드62 테스트가 문다 |

(B-127 본체의 변이 S1~S5 는 [라운드70 문서](2026-09-13-grok-round70-wire-single-truth.md)에 있다.)

## 백로그

신설 없음. [B-136](../backlog.md) 은 라운드70 이 남긴 그대로다.
