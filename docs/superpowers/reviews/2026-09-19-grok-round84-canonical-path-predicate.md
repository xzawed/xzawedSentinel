# 라운드84 — 공유 정규형 술어의 사후 검증 (1축)

- **날짜**: 2026-09-19
- **축**: 단 하나 — **`canonicalAbsPathIssue` 분리가 `pathUnder` 계약을 약화시켰는가**
- **대상**: `packages/core/src/config/schema.ts`(술어 분리 + `transfer.remoteRoots`
  superRefine) · `packages/core/src/index.ts`(export) · `packages/core/test/config.test.ts`
- **수단**: `grok_build_delegate` · `sandbox: read-only` · 세션 `01a0b79a-3489-7ec2-acca-8abf7134f726`
- **왜 필수인가**: 불변조건 9(설정 fail-closed)의 표면이다. 「일하는 방식」 3 —
  보안 경계를 건드렸으면 사후 Grok 이 Claude 4역 겸직의 유일한 완화다.
- **기준선**: `npm run check` 1630 passed · 3 skipped · exit 0

## 판정

> `VERDICT: the pathUnder contract is INTACT — 같은 거부·같은 메시지, fail-closed 유지.
> 다만 새 remoteRoots 의 와이어 팔 하나가 시험되지 않았다.`

**계약은 살아 있고, 내 테스트에 구멍이 하나 있었다.** 그 구멍을 라운드가 찾았다.

## 결과

### R84-1 · 와이어 정의역이 **한 팔만** 잠겨 있었다 · MED · 재현됨 → **고쳤다**

`remoteRoots` 는 `canonicalAbsPathIssue(root) ?? wireEncodableIssue(root)` 를 부르는데,
내 테스트는 **NUL 만** 단언했다. 와이어 정의역은 두 팔(NUL · 고립 서로게이트)이다.

Grok 의 mutant — 서로게이트 팔만 제거:

    const issue = canonicalAbsPathIssue(root)
      ?? (root.includes(NUL) ? wireEncodableIssue(root) : undefined)

    → 고립 서로게이트를 담은 루트가 **부팅을 통과한다**
    → config.test.ts  222 passed   (전부 초록인 채로 살았다)

**직접 재현했다**(같은 mutant, 같은 결과 222 passed). `pathUnder` 쪽에는 서로게이트
단언이 line 165 에 있었고 **새 표면에만 없었다** — 계약을 옮기면서 테스트를 같이
옮기지 않은 것이다.

처리: `withRoots` 서로게이트 단언 추가. 같은 mutant 재적용 → **1 failed.**

    전체  1631 passed | 3 skipped | exit 0   (직전 1630)

### R84-2 · 재정렬은 관측상 무해하다 · 정보 · 재현됨

구 `pathUnderIssue` 는 `startsWith('/')` → `p === '/'` 순이었고 신판은 `p === '/'` 가
먼저다. **`'/'` 는 이미 `startsWith('/')` 를 만족하므로 순서가 결과를 바꿀 수 없다.**
Grok 이 40개 입력(`''` · `'/'` · `'/var/log/'` · `'//var/log'` · `'/var/./log'` · NUL ·
U+D800 · 4094/4095/5000바이트)에서 구·신 차이 **0건**을 실측했다.

`'/'` 의 `endsWith('/')` 백업이 공유 술어에서 사라진 것은 **설계다**(루트는 그 자체가
정규형). `pathUnder` 의 명시적 `p === '/'` 가 여전히 먼저 물고, `parseConfig` 로도
anyOne 메시지가 나온다 — 라운드28 이 잠근 **메시지 품질**이 유지된다.

## 무너지지 않은 것

- **`pathUnder` 거부 집합과 메시지가 전부 보존됐다**(구·신 40입력 차이 0).
- **`remoteRoots` 판정이 부팅 경로에서 전수다** — 배열 전 원소, 인덱스가 실린 issue
  경로, 둘 다 나쁘면 둘 다 보고. `transfer` 부재는 옵셔널 체이닝으로 단락된다.
- **타입 층으로는 못 샌다** — 비문자열 · `String` 객체 · 배열 유사 객체 · 프로토타입
  인덱스가 전부 `z.array(z.string().startsWith('/')).min(1)` 에서 `CONFIG_INVALID` 다.
- ⚠ **`TransferSchema.safeParse` 를 단독으로 부르면** `/srv/app/../..` 가 통과한다.
  그것은 타입 층이고 **부팅은 `ConfigSchema` 로만 들어간다** — 그러나 그 함수가
  export 이므로 다음 사람이 직접 부를 수 있다. 판정: 지금은 호출자가 없다.

## 저자 반박

**R84-X · "`repo-hygiene` 의 «탐지기가 실제로 문다» 가 복원된 트리에서도 실패한다" —
이 트리에서 거짓이다.**

    npx vitest run --project unit packages/core/test/repo-hygiene.test.ts
      → 38 passed (38)

원인 추정: 그 자기검사는 **임시 디렉터리에 프로브 파일을 쓴다.** Grok 은
`sandbox: read-only` 로 돌았으므로 쓰기가 막혀 실패했을 가능성이 크다. 라운드19 가
남긴 「Grok 샌드박스는 호스트와 다르다」의 같은 얼굴이다 — **환경 주장은 호스트에서
직접 잰다.**

## 저자 사고 — 편집 경로가 파일을 날렸다

이 라운드의 수정을 적용하다 **`config.test.ts` 가 0바이트가 됐다.** 두 함정이 겹쳤다:

1. 이스케이프 표기 `\uD800` 의 백슬래시가 한 겹 삼켜져 **실제 고립 서로게이트**가
   문자열에 박혔고, UTF-8 인코딩이 거기서 죽었다.
2. `open(path, 'w')` 는 **쓰기 전에 먼저 자른다.** 인코딩 예외가 그 뒤에 나므로
   **파일은 비어 있고 예외만 남는다.**

`git checkout` 으로 복원한 뒤 스크래치패드의 원본에서 재적용했다(커밋 전이라 손실은
이 세션의 편집분뿐이었다). 규칙 둘을 `CLAUDE.md` 환경 절에 못 박았다 —
**보이지 않는 문자는 `String.fromCharCode` 로** · **인코딩을 먼저 하고 바이트로 쓴다.**
