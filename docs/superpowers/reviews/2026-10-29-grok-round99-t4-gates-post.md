# 라운드99 — T4 구조 게이트 사후: 전부 초록으로 지나가는 싼 우회가 있는가 (1축)

- **날짜**: 2026-10-29
- **축**: 단 하나 — **"`structure-gates.test.ts` 의 네 게이트(불변조건 7 · `resolve()` 사이트 · 어댑터 실행 사이트 ·
  `Vetted` 위조)를 전부 초록으로 둔 채 그 성질을 깨는 *싸고 그럴듯한* 코드가 있는가 — 그리고 정당한 코드를
  빨갛게 만드는 오탐이 있는가"**
- **대상**: `packages/core/test/structure-gates.test.ts`(367행) · `packages/core/test/helpers/source-walk.ts`(70행) ·
  리팩터된 `packages/core/test/resolver-singleton.test.ts` — 커밋 `487b59c` · `d9d9bdc`
- **수단**: `grok_build_delegate` · `sandbox: read-only` · 새 세션(1-C 결정 맥락에 끌려가지 않게)
- **기준선**: 브랜치 `1c-meta-tests` = `d9d9bdc` · `npm run check` EXIT=0 (42 files · 1688 passed · 6 skipped) ·
  저자 mutant 11 전부 KILLED

## 판정

> `VERDICT: gates hold for cheap violations = NO; must-fix = G1, G2, G3, G4, G5`

**첫 위임은 900초 타임아웃** — 세션 id 가 돌아와 [B-86] 처방대로 "보고만" 회수했다(1턴). Grok 은 탐지기를
스크래치 `.mts` 로 복사해 `node --experimental-strip-types` 로 돌렸고, 복사본이 실물 트리에서 같은 자리(49
src 파일 · `pipeline.ts:710` · `server.ts:649` · `vet.ts:170` · 두 resolve 사이트)를 찾는 것을 먼저 확인했다.
**저자의 mutant 11 이 전부 죽은 것은 증거가 아니었다** — 저자가 심은 형태가 탐지기가 아는 형태였다.

## 결과 — 전부 반영 (커밋 `83da114`)

- **G1 · resolve 는 `*.inventory.resolve()` 만 봤다 · HIGH · conf 96** — `const { inventory } = deps; inventory.resolve()` ·
  `(deps.inventory).resolve` · `deps.inventory!.resolve` · `deps['inventory'].resolve` · `.resolve.call` 이 `MISS`.
  → 호출이 아니라 **꺼냄**(멤버 접근 · 구조 분해)을 세고, 받는 쪽은 괄호 · `!` · 단언 · 쉼표식을 벗긴 뒤 맨 식별자도 본다.
- **G2 · exec · createSsh2Adapter 는 직접 호출만 봤다 · HIGH · conf 96** — `(adapter.exec)()` · `(0, adapter.exec)()` ·
  `adapter['exec']()` · `deps['adapter'].exec()` · `adapter!.exec()` · `.call`/`.apply`/`.bind()()` · `const { exec } = adapter` ·
  `(createSsh2Adapter)()` · `core.createSsh2Adapter()` 가 `MISS`. → 꺼냄을 센다. 그리고 **`.adapter` 꺼냄을 따로**
  센다(`src` 에 한 곳뿐) — 머리말이 "알려진 한계" 로 적었던 별칭(`const a = deps.adapter; a.exec()`)까지 닫혔다.
  `createSsh2Adapter` 는 호출이 아니라 **식별자 쓰임**(정의 · 재수출 · import · 쓰임)을 센다.
- **G3 · 단언 대상의 최상위 노드만 봤다 · HIGH · conf 93** — `as (Vetted)` · `as V`(별칭 import) · `as vet.Vetted` ·
  `as import('…').Vetted` · `as Vetted & {…}` · `as Readonly<Vetted>` · `as [Vetted]` · `as (any)` · `as { v: any }` 가
  `NONE`. → 타입 **부분트리**의 이름(오른쪽 끝) · 타입 별칭/interface 의 닫힘 · 파일별 import 별칭.
  Grok 은 타입 검사기를 권했다 — **저자는 구문 쪽을 골랐다**: 검사기는 `mcp-server` 의 `@sentinel-ssh/core`
  해석(빌드된 `dist`)이 필요하고 시험이 무거워진다. 구문이 놓치는 것(`typeof v` · 제네릭 세탁)은 머리말 한계에 둔다.
- **G4 · 열거가 `.ts` 만 봤다 · HIGH · conf 94** — `include: ["src"]` 의 tsconfig 는 `.mts`·`.cts`·`.tsx` 를
  컴파일하는데 `tsFilesUnder` 는 `a.ts,e.d.ts` 만 냈다. `sftp.mts` 의 둘째 `adapter.exec` 가 초록. → `TS_SOURCE` 넷.
  **`resolver-singleton` 도 같은 헬퍼라 같이 눈멀어 있었다** — 같이 고쳐졌다.
- **G5 · 문자열 안전망이 형제 패키지를 안 봤다 · MEDIUM · conf 92** — `createRequire(…)('@sentinel-ssh/mcp-server')` ·
  `import.meta.resolve(…)` · `require.resolve(…)` · 상대 경로 문자열이 `NONE`. → core 제품 코드의 문자열 조각 전부에
  지정자 판정을 건다(템플릿의 머리·가운데·꼬리 포함).
- **FP1 · 내부 헬퍼가 자기 이름으로 기록됐다 · MEDIUM · conf 88** — `runPipeline` 안의 `const resolveHost = () => …`
  가 `resolveHost` 로 찍혀 오탐(닫힌 쪽 실패). → 감싼 함수 **체인 어디든** 허용 함수가 있으면 그 이름.

## 실측 — 반영 뒤 (커밋 `83da114` 위)

    실제 트리에 심은 우회 (mut-r99.mjs · 앞의 11 포함 23)
      R1 const { inventory } = deps; inventory.resolve  KILLED   R6 core.createSsh2Adapter()     KILLED
      R2 deps.inventory!.resolve                        KILLED   R7 op as Readonly<Vetted>        KILLED
      R3 deps.adapter!.exec()                           KILLED   R8 Vetted as Checked 별칭 import  KILLED
      R4 const a = deps.adapter; a.exec()               KILLED   R9 x as { v: any }               KILLED
      R5 const { exec } = adapter; exec()               KILLED   R10 '@sentinel-ssh/mcp-server'   KILLED (재실행)
      R10b r('../../mcp-server/src/server.js')          KILLED   G1~G10 · H1 (앞의 11)            전부 KILLED
    .mts 새 파일에 둘째 adapter.exec (손으로 — 러너는 새 파일을 못 만든다)
      × .adapter 를 꺼내는 자리는 … 정확히 하나다 · × 어댑터의 exec 를 꺼내는 자리는 … 정확히 하나다 → 지운 뒤 21 passed
    강화를 되돌린 mutant (mut-r99-defense.mjs · 탐지기 자체가 방어다)
      D1 열거 .ts 만 · D2 unwrap 이 ! 를 잊음 · D3 구조 분해 꺼냄 없음 · D4 최상위 타입만 · D5 가장 안쪽 이름만 ·
      D6 refersTo 가 안 벗김 · D7 import 별칭 없음 · D8 템플릿 조각 없음 · D9 식별자가 아니라 호출만   → 9/9 KILLED

전부 `restored=true` · 매 실행 뒤 `git status` 깨끗.

## 무너지지 않은 것 (Grok)

- **공허 방지** — 빈 파일 목록이면 `SRC.length > 20` · 개수 `=== 1` · 허용 집합 동등이 전부 빨갛다(`GOES_RED`).
  실물 `pipeline.ts`·`server.ts` 는 CRLF 인데 자리를 찾았다. 디렉터리 정션은 걸었다. 파일 심링크는 `EPERM` 으로
  **측정하지 못했고**, 리눅스 CI 실행도 측정하지 못했다(`path.posix` 모의로 상대 경로 판정은 맞았다).
- 옵셔널 체이닝 · `{ adapter }` 구조 분해 · `op! as Vetted` · `(op as Vetted)` · `export *` · `import = require` ·
  JSON `with` · 정적 상대 import. core 테스트의 문자열 `'@modelcontextprotocol/server'` 는 지정자가 아니라 통과,
  진짜 `import type` 은 금지. 셋째 `deps.inventory.resolve()` 는 **의도대로** 빨갛다 — 1-C 의 전송이 셋째를
  정당하게 더하면 허용 집합을 고치는 것이 그 PR 의 일이다(머리말에 적었다).
- 문서화된 한계는 그대로 지난다: 조립한 지정자 · `as T` 제네릭 세탁.

## 저자 사고

1. **mutant 11 사멸을 강도의 증거로 읽을 뻔했다.** 심은 형태가 전부 탐지기가 이미 아는 형태였다 — 오라클
   공모의 변이판이다. 같은 사람이 탐지기와 변이를 둘 다 쓰면 변이는 탐지기의 정의역 안에서만 나온다.
   **우회를 찾는 일은 탐지기를 쓰지 않은 쪽이 해야 했다** — 이 라운드가 그 역할을 했다.
2. **자기 검사 픽스처가 다른 식을 시험하고 있었다.** 가짜 소스를 `\n` 로 이었더니 `(deps.inventory).resolve(…)`
   줄이 앞줄 호출의 연장으로 파싱됐다(자동 세미콜론 삽입은 `(` 앞에 끼지 않는다). 강화 뒤 첫 실행에서 그 한
   줄만 빨개서 드러났다 — 탐지기 결함이 아니었다. 이제 `;\n` 로 잇고 그 이유를 픽스처 옆에 적었다.
3. **mutant 하나를 주석 안에 심었다.** `plant()` 가 코드를 JSDoc 첫 두 줄 **뒤에** 붙여 R10 이 주석 안에
   들어갔고 `SURVIVED` 가 났다 — 게이트는 옳게 주석을 무시했다. "적용됐다(대상 1회)" 와 "코드로 적용됐다" 는
   다르다. 머리 **앞에** 다시 심어 `KILLED` 를 봤다.
