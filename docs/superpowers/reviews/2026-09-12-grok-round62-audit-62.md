# 라운드62 — 전면 감사 2/5: exec 파이프라인 (불변조건 1·4·8)

- **대상**: `assemble.ts`(유일 인용기) · `vet.ts`(유일 게이트) · `engine.ts`(allowlist) ·
  `pipeline.ts`(순서) · `ssh/exec.ts`(어댑터)
- **수단**: `grok_build_delegate` · `sandbox: read-only` · `effort: high` · 세션 `01a09366`
- **묻는 것**: **`ssh2.exec` 에 닿는 바이트가 정책이 검사하고 감사가 기록한 바이트와
  달라지는 경로가 남았는가**

**판정: `BREAKS`.** 그리고 이것이 이번 감사 전체에서 **가장 무거운 발견**이다 —
1-T 가 아니라 **1-A 의 중심 주장**이 깨져 있었다.

## S3-1 · 호출자 `Intent` 를 네 번 읽는다 · HIGH · conf 95 — **재현됨**

`runPipeline` 은 `intent` 를 **네 번** 읽었다:
`assemble`(와이어) · `timeoutMs` · `describe`(감사) · `policy.evaluate`(판정).
`intent` 는 **호출자가 준 객체**이므로 getter 하나면 그 넷이 서로 다른 값을 본다.

저장소 테스트로 직접 재현했다(프로브 출력 그대로):

    PROBE sent= ["'rm' '-rf' '/'"]  auditArgv= ["df","-h"]  decision= allow  reads= 5

즉 **`rm -rf /` 가 원격에 가고, 감사는 `df -h` 를 적고, 정책은 `allow` 라고 말했다.**
불변조건 8 의 문장이 금지하는 것 그 자체다.

### ⚠ 방어가 **이미 절반** 있었다 — 그것이 이 결함의 실체다

`pipeline.ts` 의 `timeoutMs` 주석은 위험을 정확히 적는다:

> **한 번만 읽는다.** … `intent` 는 호출자가 준 객체이고 getter 를 가질 수 있다.
> 첫 읽기로 통과하고 둘째 읽기에서 2^31 을 돌려주면 검사가 통째로 무의미해진다.

같은 논거가 `argv`·`cwd`·`env`·`script`·`kind` 에 **적용되지 않았다.** 위험을 알고
한 필드만 막은 비대칭이고, 그래서 "몰랐다" 가 아니라 "옮기지 않았다" 다.

### 심각도 — **잠복이다, 오늘 열려 있지 않다**

`tools/exec.ts` 의 `extract` 가 Zod 파싱 값으로 **새 평범한 객체**를 만든다(실측).
그래서 **모델은 오늘 이 경로로 못 들어온다.** 그러나 `runPipeline` 은 `core` 의 **공개
exec 진입점**이고 전송이 늘어나는 날(슬라이스 7 HTTP) 그 경계가 사라진다 —
[B-119] 와 같은 분류다. 굳기 전에 세운다.

**고침**: `snapshotIntent` 가 `assemble` **보다 먼저** 한 번 읽고 얼린다. 그 아래로는
아무도 `intent` 를 다시 읽지 않는다.

## S3-2 · Proxy 가 인용기와 매처를 가른다 · HIGH · conf 90 — **재현됨(단, 조건이 다르다)**

인용기는 `argv.map`(인덱스), 매처는 `[head, ...rest]`(iterator)를 쓴다.

⚠ **Grok 의 재현 조건은 불충분했다 — 저자가 좁힌다.** 인덱스 `get` 만 바꾸는 Proxy 로는
**안 갈린다**: 배열의 기본 iterator 도 결국 인덱스 `get` 을 타므로 둘이 같은 값을 본다.
실측으로 확인했다 — 그 모양의 테스트에서는 `argv` 를 안 굳히는 mutant 가 **살아남았다.**
갈라놓으려면 **`Symbol.iterator` 자체**를 다른 것으로 답해야 한다. 그렇게 고치자 죽었다.

**고침**: 스냅샷이 `Array.from` 으로 한 번 굳힌다 — 양쪽이 같은 배열을 본다.

## S1-1 · 동결을 통과하는 가변 바이트 · MEDIUM · conf 90 — 재현됨

`frozenShapeIssue` 는 **데이터 프로퍼티 + 동결**만 본다. `wire.text` 가 `Buffer` 면
3단 동결을 전부 통과하고도 `buf.write(...)` 로 **검증 뒤에 바이트가 바뀐다** — B-52 의
동결이 막으려던 것이 그대로 열린다. 동결은 **재할당**만 막는다.

제품 경로는 영향이 없다(`assemble` 은 언제나 문자열). `vet` 은 공개 표면에 없으므로
외부에서 못 닿는다 — **코어 내부 호출자에 대한 심도방어**다.

**고침**: `text` 가 문자열인지, `argvCanonical` 원소가 전부 문자열인지 본다.

⚠ **hash ↔ text 결합은 이번에 하지 않았다.** `vet` 이 `sha256(sourceKind\0text)` 를
재계산해 맞춰야 하는데, 그것은 `assemble` 과 **두 번째 해석기**를 만들 위험이 있어
설계 판단이 필요하다 — [B-127] 로 등재한다.

## 무너지지 않은 것

- **S1 `assemble` 동결** — `op.wire.text = …` · `argvCanonical.push` · `wire` 재정의
  전부 `TypeError`. `Vetted` 를 Proxy 로 감싸면 `NOT_VETTED`
- **S2 WeakMap 브랜드** — 구조 복사 · 다른 호스트 · `{config:B, tenantId/epoch:A}` ·
  재-vet 전부 `NOT_VETTED`(`vet.ts:141-157`)
- **S4 순서** — deny·abort·`begin` throw 어느 경로도 `adapter.exec` 에 닿지 않는다.
  allow 는 `begin → exec → end` 다
- **S3 안정 Intent** — NFC≠NFD 가 양쪽에서 같게 갈린다 · `cwd:'proj'` 는 에스컬레이션 ·
  빈 argv 는 양쪽에서 거부 · `'-h'` 가 인용된다

## 반영

| ID | 조치 |
|---|---|
| S3-1 | `snapshotIntent` — `assemble` 보다 먼저 한 번 읽고 얼린다. mutation 4/5 사멸 |
| S3-2 | `Array.from` 으로 굳힌다 + **`Symbol.iterator` 를 가르는** 테스트 |
| S1-1 | `wire.text`·`argvCanonical` 원소의 문자열 검사. mutation 2/2 사멸 |
| hash↔text | **미반영** → [B-127] (두 번째 해석기 위험, 설계 판단 필요) |

`npm run check` 초록(1364).

    VERDICT: BREAKS — pipeline exec bytes are not what policy matched   (Grok, 반영 전)
    → 반영 후: S3-1 · S3-2 · S1-1 해소. hash↔text 는 [B-127] 로 연다.
