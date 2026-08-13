# 라운드 19 부록 — 발견 154건 전문

> [2026-08-12-round19-multiagent-full-audit.md](2026-08-12-round19-multiagent-full-audit.md) 의 증거 기록.
>
> **B-44 규칙의 실체다.** 그 항목은 "리뷰 파일이 발견 ID 만 남기고 본문을 잃었다" 였고, ACC-4 는
> 네 번 발견되고 세 번 증발했다. 그래서 이 부록은 154건 **전부**에 대해 위치·주장·실제·실측
> 근거·귀결·수정 여섯 필드를 남긴다. 반증을 거친 22건은 반증 결과도 함께 싣는다.
>
> 등급·영향 점수는 탐색 에이전트의 1차 판정이며, `→` 뒤는 적대적 반증 후 교정값이다.
> 반증을 거치지 않은 132건은 경미·저영향으로 자동 분류된 것이므로 **1차 판정 그대로이며
> 교차 확인되지 않았다** — 그 점을 감안해 읽어야 한다.

---

---

## 이 파일의 형태가 바뀌었다 (2026-08-13)

초판은 154건을 **전부 여섯 필드**로 실어 1,804행이었다. 그 형태에는 두 문제가 있었다.

1. **반증을 거친 22건과 1차 판정뿐인 132건이 같은 무게로 보인다.** 필드가 같으니
   인용 자격도 같아 보이는데, 실제로는 한쪽만 교차 확인됐다.
2. **reviews/ 의 27%** 를 차지해 매 세션 읽어야 할 것과 아카이브를 섞었다.

그래서 나눴다:

- **반증 통과 22건은 여섯 필드 그대로** 아래 §1에 남긴다.
- **미반증 132건은 한 줄 표**로 강등한다(§2). ID · 유닛 · 등급 · 영향 · 주장 · 위치 ·
  백로그. B-44가 금지하는 것은 *ID만 적는 것*이지 한 줄 본문이 아니다 —
  각 행이 "무엇을 어디서 주장했는가" 를 말한다.
- **초판 전문은 커밋 `4d16186` 에 그대로 있다.** 필요하면:

  ```bash
  git show 4d16186:docs/superpowers/reviews/2026-08-12-round19-findings-appendix.md
  ```

> **미반증 132건을 어떻게 읽을 것인가.** 이것들은 **한 에이전트의 1차 판정**이며
> 적대적 재현을 거치지 않았다. 라운드19에서 반증에 부친 22건 중 **14건이 등급 하향**
> 됐다는 사실이 이 목록의 신뢰도 상한을 말해 준다. 여기서 항목을 인용해 코드를 고치기
> 전에 **직접 재현하라.**

---

## 1. 반증 통과 22건 — 전문

### U05 — 계획 Task 1~4(구현 완료분) ↔ 실물 코드 동기화

**유닛 건강도 30/100.** 실물 코드 자체는 건강하다(`npm run check` 초록 · 359/359 · 게이트 강함). 그러나 이 유닛이 보는 대상은 **계획 문서와 실물의 동기화**이고 그쪽은 심하게 깨져 있다. 실측: 계획 Task 1~4 의 구현 코드 블록 9개 중 4개가 갈리고(errors.ts · load.ts · principal.ts · inventory/types.ts 만 바이트 동일), 테스트 블록 4개는 전부 갈린다. 갈린 4개 중 **경고가 붙은 것은 assemble.ts 하나뿐**이며, schema.ts(`pathUnderIssue` 부팅 게이트 누락)와 file-inventory.ts(동결·복사·메시지 위생 4건 누락)는 아무 표시 없이 "완료([x])" 로 서 있다. 두 블록 모두 계획 자신의 테스트 블록으로는 초록이 된다 — 실측으로 재현했다(replay/replay4). 게다가 유일한 "동기화됨" 보증(Task 2 Step 5 ⚠)이 사실이 아니며, 오라클 공모를 깨는 유일한 장치인 `shellSplit`/`CORPUS` 는 계획 4568행 어디에도 정의 블록이 없다. 5축감사 M-4 는 Task 2 하나만 고쳤고 같은 클래스가 Task 1·3·4 에 남아 있다. 점수는 "실물은 좋지만 계획을 재실행하면 이미 세 번 고친 결함이 되살아난다" 를 반영한다.

#### P1-01 · Task 4 Step 3 `file-inventory.ts` 블록이 라운드11·13 수정 4건을 통째로 되돌린다 — 경고가 하나도 없다

중대→**중대** · 영향 80→**72** · 반증판정 **CONFIRMED** · 백로그 `신규`

- **위치** docs/superpowers/plans/2026-08-10-sentinel-ssh-phase-a.md:1395-1429 (Task 4 Step 3) ↔ packages/core/src/inventory/file-inventory.ts
- **문서/코드의 주장** Step 3 은 `[x]` 로 완료 표시돼 있고, 블록 뒤의 "착수 후 보강 — 29 tests" 주석 (3)은 「`list()` 는 복사본을 준다 … `cfg.hosts` 로 되돌리면 1건 사멸」이라고 적는다. 즉 계획은 자기 블록이 실물이라고 암시한다.
- **실제** 블록 본문이 바로 `return principal.tenantId === cfg.tenantId ? cfg.hosts : []` 다 — 주석이 "되돌리면 사멸한다"고 지목한 mutant 를 코드 블록 자신이 들고 있다. 그 밖에 실물에만 있는 것: (a) `Object.freeze({...h, auth: Object.freeze({...h.auth})})` 복사본, (b) `Object.freeze` 된 resolve 반환 봉투, (c) `forMessage()` 메시지 위생, (d) `HostConfigLike` 타입. 주석 스트립 후 코드 차이만 33줄. Task 2 Step 4 와 달리 ⚠ 가 **하나도 없다**.
- **실측 근거** 주석 제거 후 diff: `strip(plan-file-inventory.ts)` vs `strip(src/inventory/file-inventory.ts)` → `+NAME_IN_MESSAGE_MAX/forMessage`, `-const byId = new Map(cfg.hosts.map(...))` / `+const hosts = cfg.hosts.map(h => Object.freeze(...))`, `-return {config: host, ...}` / `+return Object.freeze({config: host, ...})`, `-cfg.hosts : []` / `+[...hosts] : []`. 계획 블록을 그대로 파일로 만들고(replay4/) 계획의 9개 테스트 + 구멍 탐침 4개를 함께 돌림: `npx vitest run --root .../replay4` → `Test Files 2 passed (2) / Tests 13 passed (13)` — **계획 테스트 9개 전부 초록이면서 아래 4개 구멍이 전부 열린다**: · resolve 반환값으로 `identityFile` 영구 오염 → 재조회 시 `/tmp/attacker` · `inventoryEpoch` 를 `'FORGED'` 로 덮어쓰기 성공 · `list(p).length = 0` → 이후 `list(p)` 가 0건 (설정 배열 자체가 잘림) 실물 대조(dist 사용): 같은 조작 3건이 전부 `THROWS: TypeError`, `list()` 길이 1 유지.
- **귀결** 재실행 시 vet 시점에 본 호스트와 execute 시점에 연결하는 호스트가 갈릴 수 있는 경로가 다시 열린다 — 레퍼런스 C1 과 같은 클래스이고 Grok 라운드11 M1 · 라운드13 M3 가 두 커밋(d55813b, bdc4537)에 걸쳐 닫은 것이다. 특히 B-38(`hosts.list()` 가 `identityFile` 을 반환한다, PLANNED Task 11)의 자연스러운 수정이 반환 객체를 제자리에서 손보는 형태면, 동결되지 않은 이 블록에서는 **인벤토리 원본이 영구 훼손**된다. 계획 테스트는 끝까지 초록이라 아무도 모른다.
- **수정** 블록을 실물로 교체하거나, 최소한 Task 2 Step 4 와 동일 강도의 ⚠("이 블록은 실물과 동기화돼 있지 않다 · 실물이 진실원 · 라운드11 M1/라운드13 M3 부활 지점")을 붙인다. 후자만 할 경우 계획 테스트가 이 구멍을 잡지 못한다는 점(위 13/13 초록)을 함께 적어야 한다 — RED 안전망이 없는 자리이기 때문이다.
- **반증 결과** 반박에 실패했다. 네 갈래로 공격했고 넷 다 발견을 강화했다. (1) 계획 md 1396~1430 줄이 Task 4 Step 3 `file-inventory.ts` 블록이고 `- [x]` 완료 표시이며 본문 마지막 줄이 정확히 `return principal.tenantId === cfg.tenantId ? cfg.hosts : []` 다 — 같은 태스크의 「착수 후 보강」 주석 (3) 이 「`cfg.hosts` 로 되돌리면 1건 사멸」이라 적으므로 계획이 자기 블록을 mutant 로 지목하는 셈이다. (2) 주석 스트립 diff 로 주장한 4개 차이(요소 동결·봉투 동결·forMessage·HostConfigLike)가 전부 확인됐다. 단 규모는 33줄이 아니라 23줄(-6/+17)이다. (3) 계획 블록을 타입만 벗겨 JS 로 옮기고 계획 Step 1 의 9개 테스트를 재현하니 9/9 초록이면서 프로브 6개가 전부 열렸다. 실물 dist 대조에서는 같은 조작 4건이 TypeError 로 막히고 메시지도 이스케이프된다. 실물 테스트 packages/core/test/inventory.test.ts:333 이 스스로 「이 테스트가 없으면 return cfg.hosts 로 되돌려도 초록이다」라고 적어 계획 오라클의 무력함을 확인해 준다. (4) 중복 방어 탐색 실패 — types.ts 의 readonly 는 컴파일 타임뿐이고 계획 블록

#### P1-03 · Task 3 Step 4 `schema.ts` 블록에 `pathUnder` 부팅 게이트가 통째로 없다 — B-31 `DONE` 이 재실행으로 되살아난다

중대→**중대** · 영향 74→**52** · 반증판정 **PARTIAL** · 백로그 `B-31 (상태 서술이 실제와 어긋남 — 신규 지적)`

- **위치** docs/superpowers/plans/2026-08-10-sentinel-ssh-phase-a.md:1090-1174 (Task 3 Step 4) ↔ packages/core/src/config/schema.ts:1-53
- **문서/코드의 주장** 백로그 B-31 은 `DONE (부팅 게이트)` 이고 "계획 본문에 반영 완료" 라고 적는다. 계획 파일 트리(107행)도 `schema.ts zod 스키마 + pathUnderIssue 부팅 게이트` 라고 선언한다. Task 3 Step 4 는 `[x]`.
- **실제** Task 3 Step 4 의 코드 블록에는 `pathUnderIssue` 도 `import path` 도 `LONE_SURROGATE` 도 없다. `superRefine` 은 NFC 중복 + `argPattern` 컴파일 두 가지만 본다. `pathUnderIssue` 를 만드는 단계가 계획 어디에도 없다는 사실은 **Task 5 착수 체크리스트(1484행)** 에만 적혀 있다 — 즉 Task 3 을 실행하는 사람은 볼 수 없는 자리다. Task 3 에는 ⚠ 가 없고, Step 5 의 "착수 후 정정" 3개 항목도 이 건을 언급하지 않는다.
- **실측 근거** `grep -n pathUnderIssue docs/.../phase-a.md` → 107(파일트리) · 1484(Task 5 체크리스트) · 1894(Task 6 주석). **Task 3 본문 0회.** 계획 블록을 그대로 zod 로 재구성해 실행(planschema.mjs): ACCEPT "/" · ACCEPT "/srv/app/../.." · ACCEPT "/var/log/" · REJECT "var/log" 실물(dist/config/load.js): REJECT "/" (모든 절대 경로를 auto-allow …) · REJECT "/srv/app/../.." (정규형이 아니다: "/" 로 …) · REJECT "/var/log/" (끝에 "/" 를 …) · ACCEPT "/var/log" 계획 Task 3 Step 1 테스트 스니펫의 유일한 pathUnder 케이스는 `'var/log'`(상대 경로)이며 zod `.startsWith('/')` 가 잡으므로 **게이트가 없어도 초록**이다.
- **귀결** 재실행하면 부팅 게이트가 사라진다. 매칭 쪽(Task 5, 1888-1898행)이 `normalize(rule.pathUnder) !== rule.pathUnder → false` 와 `'/'`·trailing-slash 거부를 들고 있어 **allowlist 가 열리지는 않는다**(그래서 치명이 아니다). 대신 운영자가 쓴 `pathUnder: "/var/log/"` 나 `"/srv/app/../.."` 가 부팅 오류 없이 통과한 뒤 **영원히 매칭되지 않는 죽은 규칙**이 된다 — B-31 이 "조용히 죽은 규칙보다 부팅 오류가 낫다"고 명시적으로 배제한 상태. 동시에 이중 방어의 한 겹이 사라져, Task 5 매칭 쪽이 나중에 흔들리면 ACC-1(규칙 한 줄이 `/etc/shadow` 까지 auto-allow) 이 곧바로 부활한다.
- **수정** Task 3 Step 4 블록에 `pathUnderIssue` + `import path` + `LONE_SURROGATE` 를 넣고 `superRefine` 분기를 실물과 맞춘다. 블록을 못 고칠 사정이면 Task 3 Step 4 바로 위에 ⚠ 를 달고 B-31 의 "계획 본문에 반영 완료" 문구를 "Task 5 매칭 쪽만 반영, Task 3 블록은 미반영"으로 정정한다.
- **반증 결과** 반박에 실패했다 — 핵심 재현은 그대로 선다. 계획 Task 3 Step 4 의 schema.ts 블록을 zod 로 그대로 재구성해 돌리면 부팅 게이트가 잡아야 할 다섯 형태를 전부 통과시키고(ACCEPT "/" · "/srv/app/../.." · "/var/log/" · NUL · 고립 서로게이트), 실물 dist/config/load.js 는 전부 거부한다. 계획 전체에서 pathUnderIssue 는 파일트리(107) · Task 5 착수 체크리스트(1484) · Task 6 주석(1894) 세 곳뿐이고 Task 3 본문에는 0회다. Task 3 Step 1 의 유일한 pathUnder 케이스가 'var/log'(상대경로, zod .startsWith('/') 가 잡음)라 게이트 없이도 초록이라는 것도 재현된다. 게다가 발견자가 놓친 더 강한 증거가 있다: 백로그가 스스로 정한 역포인터 규칙(C1-07, backlog:30-37 — "A단계 태스크가 소유한 항목은 그 태스크의 `> **백로그**:` 줄에 반드시 링크가 있어야 한다")을 B-31 이 위반한다. 계획의 백로그 포인터 줄 12개 어디에도 B-31 이 없고(Task 3 은 B-12 만, Task 5 는 B-6·B-42·B-43·B-32·B-34 만), DONE 예외 화이트리스트(B-15·B-17·B-44)에도 없다. 즉 Task 3 을 여는 사람이 이 요구를 만날 통

### U06 — 계획 Task 5~8 (allowlist 엔진 · 정책엔진+Vetted · 신뢰저장소 · SSH exec 어댑터), 계획 1476~3036행

**유닛 건강도 42/100.** 치명 0. 그러나 이 유닛의 지배적 결함은 개별 버그가 아니라 **패턴**이다: Task 5~8 이 걸어 놓은 백로그 역포인터 8건(B-1·B-4·B-5·B-6·B-23·B-27·B-33·B-39) 중 **본문(Files·Interfaces·Step 스니펫·테스트)에 실제로 배선된 것이 0건**이다. B-42 가 등재한 것이 정확히 이 형태이고, 그 뒤 Task 5 에는 착수 체크리스트가 붙었지만 같은 태스크의 `Files` 가 체크리스트를 정면으로 반박한다(체크리스트: "B-6 완화를 Files 에 실제로 넣고" / Files: `rules.ts`·`allowlist.ts`·`allowlist.test.ts` 뿐). Task 6 에는 체크리스트조차 없다. 즉 B-42 는 절반만 처리됐고 나머지 절반은 **더 나빠졌다** — 역포인터가 늘어난 만큼 미배선도 늘었다. 반대로 Task 5 의 `compilePattern`/B-32 판별 테스트는 실측으로 재현했을 때 실제로 구현 A 를 죽이는 진짜 판별자였다(오라클 공모 아님) — 이 유닛에서 가장 잘 된 부분이다. 점수를 42 에 두는 이유: 경계를 여는 코드는 없지만, **이대로 구현되면 신뢰저장소(경로 탈출·전량 소실·verifier throw)와 어댑터(vet 기록 전면 폐기·클라이언트 누수)에서 실제 경계 결함이 태어난다.**

#### P2-01 · Task 8 어댑터가 `VetRecord` 를 **존재 확인만** 하고 hostId·tenantId·decision 을 전부 버린다 — Vetted 를 다른 호스트에 실행할 수 있다

중대→**경미** · 영향 74→**34** · 반증판정 **PARTIAL** · 백로그 `신규`

- **위치** docs/superpowers/plans/2026-08-10-sentinel-ssh-phase-a.md:2949 (Task 8 `exec.ts` 스니펫) · 대조: 같은 파일 1985행(`VetRecord` 정의) · 2933행(`exec(host, vetted, signal, opts)` 시그니처)
- **문서/코드의 주장** Task 8 커밋 메시지: "어댑터는 … 진입 시 WeakMap 토큰을 **한 번 더 확인**한다". Task 6 은 `VetRecord` 에 `hostId`·`tenantId`·`decision`·`policyEpoch`·`inventoryEpoch` 를 실어 보내며, Task 11 은 이것을 "실행 직전 재확인" 의 근거로 쓴다.
- **실제** 스니펫은 `vetRecordOf(vetted)` 를 **반환값 없이 한 줄로 호출**한다(2949행). 즉 검사하는 것은 "이 Operation 이 언젠가 vet 을 통과했다" 뿐이고, **어느 호스트·어느 테넌트·어떤 결정으로** 통과했는지는 읽지도 않는다. 반면 실행 대상 `host` 는 **별개 인자로** 받는다(2933행). 두 값이 같은지 아무도 보지 않는다. 더 나쁜 것은 신뢰저장소 조회에 쓰이는 테넌트가 `rec.tenantId` 가 아니라 어댑터 생성 시 고정된 `deps.tenantId` 라는 점이다(2952행 `makeHostVerifier(deps.store, deps.tenantId, host.config)`) — 기록이 말하는 테넌트와 호스트키를 검증하는 테넌트가 구조적으로 다른 값이다. `decision` 도 읽지 않으므로 `'allow'\|'approved'` 구분이 실행 경로에 도달하지 않는다.
- **실측 근거** 계획 2947-2953행 실인용: ``` async exec(host, vetted, signal, opts): Promise<RawResult> { // 런타임 토큰 확인. 타입 브랜드는 as 캐스트로 위조되므로 여기서 한 번 더 본다. vetRecordOf(vetted) ← 반환값 폐기 const verifier = makeHostVerifier(deps.store, deps.tenantId, host.config) ``` `$ grep -n "vetRecordOf" docs/superpowers/plans/2026-08-10-sentinel-ssh-phase-a.md` → `2949: vetRecordOf(vetted)` / `4097: const rec = vetRecordOf(vetted)` (Task 11) Task 11(4090-4101행)은 `rec.policyEpoch`/`rec.inventoryEpoch` 만 보고 **`rec.hostId` 는 보지 않는다** — 자기가 방금 채웠기 때문이다. 따라서 hostId/tenantId 대조는 계획 전체에서 **어느 계층도 하지 않는다.** Task 8 의 테스트 파일(`collect.test.ts`)은 `collectChannel` 만 다루며 어댑터 테스트가 0건이다 — 이 결함을 잡을 오라클이 존재하지 않는다.
- **귀결** A단계에서는 `runPipeline` 이 유일한 호출자이고 `vet` 의 `hostId` 를 자기가 넘긴 `host` 에서 채우므로 **우연히** 정합하다. 그러나 (1) `PipelineDeps.adapter` 는 주입 지점이고, (2) 계획 자신이 "우회를 막는 지점은 `Vetted` 값을 밖에서 만들 수 없게 하는 것"(4184행대)이라고 선언했으므로, `Vetted` 를 손에 넣은 코드 경로가 하나만 더 생기면 **web1 용 승인으로 db-prod 에 실행**이 성립한다. B단계 grant(승인 재사용)가 붙는 순간 이것은 재생 공격 표면 그 자체다. 멀티테넌트에서는 테넌트 X 의 vet 이 테넌트 Y 의 신뢰저장소로 호스트키를 검증하게 된다.
- **수정** `exec` 진입에서 `const rec = vetRecordOf(vetted)` 후 `rec.hostId !== host.config.id` · `rec.tenantId !== host.tenantId` · `rec.decision` 미지정 시 `SentinelError('NOT_VETTED', …)`. `makeHostVerifier` 의 테넌트는 `deps.tenantId` 가 아니라 `rec.tenantId` 를 쓴다(그러면 `deps.tenantId` 필드 자체가 불필요해진다). 그리고 Task 8 에 **어댑터 단위 테스트 1건**을 추가한다 — host A 로 vet 한 Vetted 를 host B 로 exec 하면 던진다.
- **반증 결과** 기전(機轉)은 전부 재현됐다. 계획 2949행은 `vetRecordOf(vetted)` 를 반환값 없이 호출하고, 그 아래 어떤 줄도 `rec.hostId`/`rec.tenantId` 를 실행 대상 `host` 와 대조하지 않는다. 계획 전체에서 `rec.principal`(0건)·`rec.tenantId`(0건) 는 프로덕션 소비자가 전무하고, `hostId` 3건은 모두 Task 6 자기 테스트(2051·2087·2088)다. 즉 VetRecord 의 범위 필드 3개는 설계상 죽은 필드다. Task 8 의 테스트도 collect.test.ts 뿐이라 이 결함을 잡을 오라클이 없다는 지적도 사실이다. 여기까지는 CONFIRMED. 그러나 "결과" 서술 3건이 실측과 어긋난다. (1) **"web1 승인으로 db-prod 실행" 이 권한 상승이 아니다.** 계획 2162행 정책 엔진은 `evaluate(_principal, _host, intent)` — host 를 언더스코어로 버리고, 판정은 전역 `cfg.policy.autoAllow` 만 본다(2163행). A단계에 호스트별 allowlist 가 존재하지 않으므로 web1 용 Vetted 가 갖는 권한과 db-prod 용 Vetted 가 갖는 권한은 **정의상 동일**하다. 교차 호스트 재사용으로 얻는 추가 권한이 0이다. 게다가 이 성질은 이미 백로그 **B-5(PLANNED

### U07 — 계획 Task 9~13(미착수) 정밀 검증 (docs/superpowers/plans/2026-08-10-sentinel-ssh-phase-a.md:3037-4568)

**유닛 건강도 32/100.** Task 9~13 은 이 계획에서 가장 검증이 얇은 구간이다. 해시 체인은 **실측으로 변조 탐지가 세 방향(파일 삭제·꼬리 절단·한 줄 손상)에서 거짓 음성**을 내고, 그중 두 방향은 스펙 §9 한계 목록에 없다 — §9-15 는 거짓 *양성*(정상 이중 기록이 broken 으로 보임)만 인정한다. 게다가 `verifyChain` 은 제품 경로 어디에서도 호출되지 않고 `index.ts` export 표면에도 없어 운영자가 실행할 수단 자체가 없는데, A단계 완료 게이트는 산출물을 "모든 실행이 변조 탐지 가능한 감사 체인에 남는다"로 설명한다. 백로그 반영률도 낮다: Task 9 헤더가 가리키는 B-3 의 처리 지침(tail 캐시·chmodSync)이 Step 3 스니펫에 0줄, B-33 은 Step 1 테스트가 RED 인 채로 Step 4 가 "15 tests PASS"를 주장하는 자기모순 게이트, Task 10/11 의 B-2 도 스니펫이 bare `Error` 를 그대로 유지한다. Task 11 은 예외 경로에서 `audit.end` 가 통째로 빠지는 자리가 두 곳(adapter.exec reject · makeEnvelope throw)이고 둘 다 테스트가 0건이다. 완료 게이트 8항목 중 기계 검증 가능한 것은 사실상 1개인데 그마저 `--passWithNoTests` 로 0건 통과가 실측된다. 감점을 완화한 요소: 계획이 자기 결함을 이례적으로 정직하게 주석으로 적어 두었고(B-33 박스, B-35 박스), Task 4 의 호스트명 정규화 테스트가 스펙 T3 의 상당 부분을 이미 덮고 있으며, 체인의 중간 변조·중간 삭제 탐지와 canonicalJson 재현성은 실측으로 정확히 동작한다.

#### P3-01 · 감사 파일에 손상된 줄이 하나 생기면 전 이력이 read() 에서 사라지고 체인이 조용히 리셋되며 verifyChain 은 초록을 낸다

치명→**중대** · 영향 92→**70** · 반증판정 **PARTIAL** · 백로그 `B-3`

- **위치** 계획 3398-3425행 (`createFileAuditSink` 의 `read` / `append`)
- **문서/코드의 주장** Task 9 는 '스펙의 보안 불변조건 1번이다 — audit.begin 기록 실패는 툴 거부다. 무감사 실행은 없다'(3041행)를 내걸고, 커밋 메시지는 '쓰기 실패는 던진다. 레퍼런스는 경로당 1회 경고 후 영구 침묵이라 감사 로그를 읽기전용으로 만들면 조용히 무감사로 계속 동작했다'(3455-3456행)고 적는다. 스펙 §9-9 는 '해시 체인은 변조 탐지를 제공한다'고 보증한다.
- **실제** `read()` 의 `try { ... } catch { return [] }` 가 **모든** 예외를 삼킨다 — EACCES 뿐 아니라 `JSON.parse` 실패도. JSONL 한 줄만 깨지면(공격자의 1바이트 append, 또는 append 도중 크래시로 생긴 부분 기록) ① 과거 전체가 `read()` 에서 0건으로 보이고 ② 다음 `append` 가 `rows.length+1 = 1`, `prevHash = GENESIS` 로 같은 파일에 체인을 다시 시작하며 ③ `verifyChain(read())` 는 빈 배열을 받아 `{ok:true}` 를 낸다. 레퍼런스가 '경고 후 영구 침묵'으로 무너졌다는 그 실패 모드가, 경고조차 없이 재현된다. B-3 이 '체인 분기'로 지목한 항목이 Step 3 스니펫에 0줄 반영돼 있다.
- **실측 근거** 계획 3395-3425행 스니펫을 그대로 JS 로 옮겨 실제 `canonicalJson` 과 함께 실행(scratchpad/t2.mjs): ``` $ node t2.mjs C. 손상 줄 추가 후 read() 길이: 0 C. 파일 줄 수: 4 C. 마지막 레코드 seq/prevHash: 1 00000000 C. read()로 본 체인: {"ok":true} n= 0 ``` 절차: `append`×2 → `fs.appendFileSync(file,'GARBAGE-NOT-JSON\n')` → `append`×1. 파일에는 4줄이 물리적으로 남아 있는데 `read()` 는 0건을 돌려주고, 마지막에 쓰인 레코드는 `seq=1 / prevHash=0000...` 로 제네시스에서 다시 시작했다. 그 상태의 `verifyChain` 은 `{ok:true}`.
- **귀결** 감사 로그의 '변조 탐지' 보증이 거짓 음성 방향으로 완전히 무너진다. 원격 명령 실행 이력 전체를 숨기는 비용이 '한 줄 쓰기'다. 크래시로도 자연 발생하므로 공격자를 가정하지 않아도 발현하며, 발생 사실을 알려 주는 신호가 아무 데도 없다(`read` 는 조용히 [], `append` 는 성공, `verifyChain` 은 ok).
- **수정** `read()` 의 catch 를 `ENOENT` 에만 한정하고 나머지는 `SentinelError('AUDIT_WRITE_FAILED')` 로 승격한다 — 파싱 실패는 특히 조용히 넘기면 안 된다(불변조건 1 상 begin 경로이므로 툴 거부로 귀결되는 것이 fail-closed 다). B-3 의 처리안대로 프로세스 시작 시 1회 전체 verify 후 tail hash/seq 를 메모리에 확정하고, 이후 append 는 파일을 다시 읽지 않는다. 테스트: 손상된 줄을 심은 뒤 `append` 가 던지는지, `read` 가 [] 대신 던지는지 단언한다(현재 Task 9 Step 1 에 이 축의 테스트가 0건이다).
- **반증 결과** 기전(mechanism)은 3개 항 전부 실측 재현됐다. 계획 3355-3433행 스니펫을 실제 `canonicalJson`(packages/core/src/config/load.ts:24-31)과 함께 그대로 실행한 결과: ① 정상 2건 뒤에 `x` **1바이트**를 append 하면 `read()` 가 2 → 0 으로 떨어지고 ② 다음 `append` 가 `seq=1 / prevHash=0000…`(GENESIS)로 같은 파일에서 체인을 재시작하며 ③ `verifyChain(read())` 가 `{"ok":true}` 를 낸다. 크래시로 잘린 부분 JSON(개행 없음)도 동일하게 `read()=0`. 그러므로 REFUTED 는 불가능하다. 다만 **결과 서술 3곳이 과장**이라 등급을 한 칸 내린다. (1) **불변조건 1은 깨지지 않는다.** `append` 는 계속 성공하고 실패 시 `AUDIT_WRITE_FAILED` 를 여전히 던진다. 레퍼런스의 실패 모드(감사 안 쓰면서 계속 실행)는 재현되지 않는다 — 여기서 무너지는 것은 **쓰기가 아니라 읽기·검증**이다. "레퍼런스의 영구 침묵이 경고조차 없이 재현된다"는 서술은 다른 클래스를 같은 것으로 부른 것이다. (2) **이력이 사라지지 않는다.** 실측에서 물리 4줄이 그대로 남고 `wireText` 의 `rm` 이 3회 잡힌다. `read()` 라는 자체 리더에서만 안

#### P3-02 · 체인에 앵커가 없어 감사 파일 통째 삭제와 꼬리 절단이 verifyChain 초록으로 통과한다 — 테스트 제목 '레코드를 삭제하면 탐지한다'가 중간 삭제 하나만 증명한다

치명→**중대** · 영향 88→**68** · 반증판정 **PARTIAL** · 백로그 `신규`

- **위치** 계획 3427-3438행 (`verifyChain`) · 3158-3165행 (테스트 '레코드를 삭제하면 탐지한다') · 3410-3422행 (`append` 의 `rows.length + 1`)
- **문서/코드의 주장** 테스트 제목이 '레코드를 삭제하면 탐지한다'로 일반 명제를 주장하고, 스펙 §9-9 가 '변조 탐지를 제공한다'를 보증한다. 스펙 §9-15 는 한계로 다중 writer 분기만 인정하는데, 그것도 '정상 이중 기록이 broken 으로 보인다'는 **거짓 양성** 방향뿐이다.
- **실제** `verifyChain` 은 접두사 일관성만 본다 — 마지막 레코드가 '최신'이라는 근거가 아무 데도 없다. 지속되는 앵커(head hash / seq high-water mark)가 없으므로 꼬리를 잘라도, 파일을 통째로 지워도 검증기가 초록을 낸다. 파일 삭제 후에는 `read()` 가 [] 를 주고 `append` 가 `seq=1/GENESIS` 로 새 체인을 시작해 '한 번도 쓴 적 없는 서버'와 구별되지 않는다. 그리고 체인에 비밀(HMAC 키·서명)이 없으므로 중간 레코드를 지우고 전체를 재계산하는 위조도 초록이다. 테스트가 고른 단 하나의 케이스(중간 삭제)만 seq 불일치로 잡히기 때문에 오라클이 일반 명제를 증명한 것처럼 보인다 — 전형적인 오라클 공모다.
- **실측 근거** ``` $ node t2.mjs A. 5개 온전: {"ok":true} A. 뒤 2개 삭제(꼬리 절단): {"ok":true} ← 무탐지 A. 앞 2개 삭제(머리 절단): {"ok":false,"brokenAt":1} B. 3건 기록 후 verify: {"ok":true} n= 3 B. 파일 삭제 후 append → verify: {"ok":true} n= 1 ← 무탐지 $ node t6.mjs 중간 변조 탐지: {"ok":false,"brokenAt":2} 중간 삭제 탐지: {"ok":false,"brokenAt":2} b 를 지우고 체인 재계산 → verify: {"ok":true} ← 무탐지 ```
- **귀결** 감사 이력의 마지막 N건(= 사고 직전의 실행 기록)을 지우는 것이 무탐지다. 사고 대응에서 가장 중요한 구간이 정확히 가장 지우기 쉬운 구간이 된다. §9-9 가 인정한 한계는 '규제 증거로 부족'(서명·TSA 부재)이지 '삭제 무탐지'가 아니므로, 현재 문서는 실제 보증보다 강하게 읽힌다.
- **수정** ① `<tenant>.head` 같은 별도 파일에 마지막 `seq`/`hash` 를 원자적으로(write temp + rename) 갱신하고 `verifyChain` 에 기대 head 를 인자로 받는다. 최소한 프로세스 메모리의 high-water seq 와 대조해 감소를 탐지한다. ② 테스트 제목을 실제 증명 범위로 좁히고(`중간 레코드를 삭제하면 탐지한다`) 꼬리 절단·파일 삭제 케이스를 명시적 RED 로 추가하거나, 못 막는다면 스펙 §9-9 에 '삭제·절단은 탐지하지 못한다'를 한 줄 추가한다 — 지금은 못 막는데 적혀 있지도 않다.
- **반증 결과** 기술적 주장은 전부 실측 재현됐고 반박에 실패했다. 계획 3320-3438행 스니펫을 그대로 옮겨 실행한 결과: (1) 꼬리 절단 — 5건 중 뒤 2건 삭제 → {"ok":true}, 1건만 남겨도 {"ok":true}. 머리 절단만 {"ok":false,brokenAt:1}. (2) 파일 통째 삭제 — read()가 [] 를 주고 verifyChain([])={"ok":true}, 이어진 append 가 seq=1/prevHash===GENESIS 로 새 체인을 시작해 '한 번도 안 쓴 서버'와 구별 불가. (3) 파일 꼬리 truncate 후 계속 append 하면 흉터 없이 n=3 {"ok":true} 로 이어진다. (4) 비밀 부재 — b 를 지우고 a,c 로 전체 재계산한 위조 체인이 {"ok":true}. (5) 앵커는 계획·스펙 어디에도 없다(grep 앵커/anchor/headHash/high-water → argPattern 정규식 앵커만 히트). (6) 백로그 미등재 → '신규' 맞다. (7) 오라클 공모도 사실이다: 테스트 '레코드를 삭제하면 탐지한다'(3158-3165)는 index 1 중간 삭제 하나만 보는데, 같은 파일 3179행에 '제목이 본문을 넘어서지 않게 한다'는 이 저장소 자신의 규율 주석이 달려 있다 — 자기 규율 위반이다. 스펙 §10-2 T6 도 '중간 레코드 변조'만 인수 기준으로 적는다. 그럼

#### P3-03 · verifyChain 이 제품 코드 어디에서도 호출되지 않고 index.ts export 표면에도 없다 — 완료 게이트가 약속하는 '변조 탐지 가능한 감사 체인'을 운영자가 실행할 수단이 없다

중대→**중대** · 영향 74→**70** · 반증판정 **CONFIRMED** · 백로그 `신규 (B-3 의 부팅 verify 지시와 인접)`

- **위치** 계획 4568행(A단계 산출물 설명) · 4178-4185행(index.ts export 표) · 4407-4413행(server.ts 가 하는 일 6단계) · 4395행(CLI 서브커맨드 목록)
- **문서/코드의 주장** A단계 완료 게이트의 산출물 설명: '모든 실행이 **변조 탐지 가능한** 감사 체인에 남고'. B-3 의 처리안도 '프로세스 시작 시 1회 전체 verify 후 확정'을 전제한다.
- **실제** `verifyChain` 은 계획 전체에서 정의 1회 + 테스트 8회로만 등장한다. `server.ts` 의 6단계(4407-4413)에 감사 체인 검증이 없고, CLI 는 `trust add\|list\|remove` 뿐이라 `audit verify` 서브커맨드가 없으며, `index.ts` export 표(4182행)의 export 목록에도 `verifyChain` 이 빠져 있다. 즉 A단계 산출물을 설치한 운영자는 체인을 검증할 API 도 명령도 갖지 못한다. B-3 이 지시한 부팅 시 1회 verify 도 없다.
- **실측 근거** ``` $ grep -n "verifyChain" docs/superpowers/plans/2026-08-10-sentinel-ssh-phase-a.md 3058: - `function verifyChain(...)` ← Interfaces 선언 3072,3143,3153,3164,3168,3244,3751,3813 ← 전부 테스트 파일 안 3427: export function verifyChain(...) ← 정의 $ sed -n '4182p' ... # index.ts export 목록 \| `runPipeline` · `createFileInventory` · ... · `SentinelError` \| export \| → verifyChain 없음 $ grep -n "sentinel-ssh audit" ... → 0건 ```
- **귀결** '변조 탐지'는 테스트 안에서만 참인 성질이 된다. P3-01/P3-02 와 겹치면 더 나쁘다 — 탐지 로직이 거짓 음성을 내는데 그 로직을 아무도 돌리지 않으므로 거짓 음성조차 관측되지 않는다. 완료 게이트의 '치명 0건' 판정이 실행되지 않는 코드 위에서 내려진다.
- **수정** ① `verifyChain` 을 `index.ts` export 목록에 넣는다(브랜드 생성자 `vet` 과 달리 이것을 감출 이유가 없다). ② `sentinel-ssh audit verify [--tenant]` CLI 서브커맨드를 Task 12 Step 3 의 cli.ts 서술에 추가한다. ③ B-3 의 처리안대로 서버 부팅 시 1회 전체 verify 를 돌리고 broken 이면 stderr 경보 + (정책 결정 후) 거부/계속을 명시한다. ④ 완료 게이트 문장을 실제 제공 범위에 맞춰 다시 쓴다.
- **반증 결과** 반박에 실패했다. 제시된 증거 4건이 전부 그대로 재현되고, 반박을 시도하는 과정에서 오히려 원래 발견보다 강한 증거가 나왔다. **재현 결과(전부 일치)** 1. `grep -n "verifyChain" docs/superpowers/plans/2026-08-10-sentinel-ssh-phase-a.md` → 10건. 3058(Interfaces 선언) · 3427(정의) · 나머지 8건은 전부 테스트(3072/3751 import, 3143·3153·3164·3168·3244·3813 단언). **제품 코드 호출 0건.** 2. server.ts 6단계(4407-4413)를 직접 읽었다 — 1) configPath/parseConfig 2) riskyArgv0Warnings 3) 6종 조립 4) localPrincipal 5) 툴 등록 6) serveStdio. **감사 체인 검증 단계 없음.** 3. `grep -n "sentinel-ssh "` → 계획·스펙 전부에서 `trust add\|list\|remove` 뿐. `audit` 서브커맨드 **0건**. 4. 4182행 export 표에 `verifyChain` **없음**. 5. `packages/core/src/audit/chain.ts`의 `createFileAuditSink`(3395-3424) 전문을 읽었다 — `verifyChain` 호출이 없다. B-3 처리안

#### P3-05 · B-33 이 Step 3 구현에 반영되지 않아 Step 1 의 B-33 테스트가 RED 인데 Step 4 는 '15 tests PASS' 를 기대값으로 적어 두었다 — 자기모순 게이트

중대→**중대** · 영향 76→**80** · 반증판정 **CONFIRMED** · 백로그 `B-33`

- **위치** 계획 3212-3231행(B-33 테스트) · 3320-3331행(`AuditEvent.begin` 이 여전히 `wireText: string` 필수) · 3290-3306행(`redact`) · 3441-3444행(Step 4 'Expected: 15 tests PASS')
- **문서/코드의 주장** 계획 3194행이 볼드로 못 박는다: '**이 태스크의 핵심 결함이다. 이 테스트가 RED 인 채로 태스크를 닫지 마라.**' 그리고 3443-3444행 Step 4 는 `Expected: 15 tests PASS`.
- **실제** Step 3 의 `chain.ts` 스니펫은 `begin` 이벤트 타입에 `readonly wireText: string` 를 그대로 남겼고 `redact` 도 그대로다. 즉 계획이 지시한 (a)/(b) 결정이 코드에 반영되지 않았으므로 B-33 테스트는 확정적으로 RED 다. 그런데 Step 4 는 전원 PASS 를 기대값으로 적는다. 구현자가 Step 3 을 그대로 옮기면 Step 4 의 기대값과 실제가 어긋나고, 그때 압력이 걸리는 방향은 '테스트를 고치는 것'이다 — 이 저장소가 두 번 겪었다는 '계획 스니펫이 결함을 고정한' 사건과 정확히 같은 구조다.
- **실측 근거** 계획 스니펫을 그대로 옮기고 실제 `assemble` 을 붙여 실행(scratchpad/t1.mjs): ``` $ node t1.mjs WIRE TEXT = "PGPASSWORD='hunter2' 'psql'" REDACT(wire) = {"wireText":"PGPASSWORD='hunter2' 'psql'"} RECORD JSON = {...,"wireText":"PGPASSWORD='hunter2' 'psql'",...} B-33 TEST(env 값 없음) PASS? = false ``` 계획 3226행의 `expect(JSON.stringify(r)).not.toContain('hunter2')` 가 실측으로 실패한다.
- **귀결** A단계에서는 `isAutoAllowed` 가 `intent.env !== undefined` 를 즉시 거부하므로(계획 1927행) 이 싱크가 실제로 도달 가능하지는 않다 — 그래서 치명이 아니다. 그러나 B단계에서 Approver 가 주입되는 순간, 모델이 채운 `env` 값이 append-only 감사 로그에 영구 착지한다. 감사 로그는 회수 경로가 없는 매체이므로 그때는 되돌릴 수 없다. 지금 잘못 닫히면 B단계에서 발견해도 이미 늦다.
- **수정** Task 9 착수 시 (a)/(b) 중 하나를 실제로 **코드에** 반영한다. 최소 변경은 (a): `AuditEvent.begin` 에서 `wireText` 를 제거하고 `argvCanonical: readonly string[]` + `envKeys: readonly string[]` + `wireHash` 를 받게 한다(불변조건 8 은 `wireHash` 로 유지). 그리고 Task 11 파이프라인 4071행(승인 화면)과 4110행(audit.begin) **두 싱크를 함께** 고친다 — 계획 4065-4067행 주석이 그렇게 경고하고 있다. Step 4 의 기대 테스트 수는 반영 후 다시 센다.
- **반증 결과** 반박에 실패했다. 세 갈래 모두 실측으로 재현되고, 오히려 원 발견보다 더 나쁘다. 【1. 핵심 재현 — 성공】 plan Step 3 의 `redact.ts`/`chain.ts` 스니펫을 그대로 옮기고 저장소의 실제 `assemble`(`packages/core/dist/wire/assemble.js`, `tsc -b` EXIT=0)을 붙여 Step 1 의 B-33 테스트를 실행했다. `B-33 TEST PASS? = false`. 계획 3226행의 `expect(JSON.stringify(r)).not.toContain('hunter2')` 가 확정적으로 RED 다. 원인은 코드로 확인된다 — `packages/core/src/wire/assemble.ts:124` 가 `${k}=${posixQuote(env[k])}` 를 `wire.text` 접두로 넣고(같은 파일 152행), 계획 3327행 `readonly wireText: string` 가 그것을 begin 이벤트 필수 필드로 유지하며, `redact` 의 `walk` 는 `typeof value !== 'object'` 에서 즉시 반환하므로 문자열 안쪽에 구조적으로 닿지 못한다. 【2. Step 4 자기모순 — 확인, 그리고 "stale" 임이 증명됨】 3444행 `Expected: 15 tests PASS`. 그런데 Step 1 테스트 파일의 실제 `it()` 블록은 *

#### P3-06 · Task 11 은 execute 이후 구간을 try 로 감싸지 않아 audit.end 가 빠지는 자리가 둘 있다 — makeEnvelope 는 bare Error 를 던지고, adapter.exec 의 reject 는 securityEvent 조차 남기지 않는다

중대→**경미** · 영향 78→**30** · 반증판정 **PARTIAL** · 백로그 `B-2`

- **위치** 계획 4122행(`await deps.adapter.exec`) · 4127-4137행(`Buffer.concat` → `taint.next` → `makeEnvelope`) · 4139-4156행(try 가 `audit.end` 한 줄만 감싼다) · 3671-3673행(`throw new Error(...)`)
- **문서/코드의 주장** 백로그 B-2 처리안: '(1) `SentinelError('INTERNAL', ...)` 로 교체. (2) **Task 11 파이프라인에서 execute 이후 구간 전체를 `try` 로 감싸** 예외 시 `audit.end` 를 `auditIncomplete: true` 로 best-effort 기록한 뒤 재던진다. 테스트: nonce 소스를 8회 고정 충돌시켜 감사에 end 레코드가 남는지 단언.' Task 10·11 헤더 모두 B-2 를 가리킨다.
- **실제** 두 태스크 스니펫 모두 B-2 를 반영하지 않았다. `makeEnvelope` 는 여전히 bare `new Error(...)` 를 던지고(3672행), Task 11 의 `try` 는 `deps.audit.append({type:'end'})` **한 줄만** 감싼다(4141행). 그래서 audit.end 가 통째로 빠지는 경로가 최소 둘이다: ① `deps.adapter.exec` reject — `HOST_KEY_UNKNOWN`/`HOST_KEY_MISMATCH`/`SSH_CONNECT_FAILED`/AbortError 가 여기서 나오는데 `fail()` 을 타지 않으므로 `securityEvent` 도 없다. ② `makeEnvelope` throw(4129행) — 원격은 이미 실행된 뒤다. 두 경로 모두 Task 11 Step 1 테스트 12개 중 단언이 0건이다. 덧붙여 B-2 가 지시한 대체 코드 `'INTERNAL'` 은 `packages/core/src/errors.ts` 의 `SentinelErrorCode` 폐쇄 유니온에 **없다** — 지시대로 고치면 타입 에러다.
- **실측 근거** ``` $ node t5.mjs 1) nonce 고갈 예외 class = Error \| instanceof SentinelError = false \| e.code = undefined 2) 남은 감사 레코드 종류 = [ 'begin' ] ← 계획 스니펫 순서 그대로 재현 $ grep -rn "INTERNAL" packages/core/src docs/superpowers/specs docs/superpowers/backlog.md docs/superpowers/backlog.md:86:**처리** (1) `SentinelError('INTERNAL', ...)`로 교체. ← 유일한 등장 $ cat packages/core/src/errors.ts # 18개 코드, 'INTERNAL' 없음 ```
- **귀결** 감사 체인에 begin 만 있고 end 가 없는 고아 레코드가 남는다. 사후에 그 레코드를 읽는 사람은 '실행됐는데 end 를 못 남긴 것'과 '연결 실패로 아예 실행되지 않은 것'을 구별할 수 없다 — 호스트키 불일치(실행 0회)와 makeEnvelope 실패(실행 1회)가 감사에서 동일하게 보인다. 그리고 bare `Error` 는 `fail()`/`securityEvent(e.code)` 매핑을 깨고 MCP 응답 변환기(P3-08 에서 별도 지적)에도 코드 없이 도달한다.
- **수정** ① `makeEnvelope` 의 예외를 `SentinelError` 로 바꾸되 **`SentinelErrorCode` 에 새 코드를 먼저 추가**한다(`ENVELOPE_FAILED` 등). `'INTERNAL'` 은 유니온에 없으므로 백로그 B-2 의 문구도 함께 정정해야 한다. ② `deps.adapter.exec` 부터 반환 직전까지를 하나의 `try` 로 감싸고 catch 에서 `audit.end`(`auditIncomplete: true` 상당) 를 best-effort 기록 후 재던진다. ③ Task 11 Step 1 에 두 테스트를 추가한다: adapter 가 reject 하도록 만들고 `rows.map(r=>r.type)` 이 `['begin','end']` 인지, nonce 소스를 8회 충돌시켜 같은 것을 단언. 지금은 이 두 축의 오라클이 없어 어떤 mutant 도 죽지 않는다.
- **반증 결과** 기계적 사실 두 개는 실측 재현됐다. (1) 계획 스니펫의 `runPipeline` 은 `await deps.adapter.exec`(4122) 와 `Buffer.concat`→`taint.next`→`makeEnvelope`(4127-4137) 를 try 밖에 두고, try 는 `deps.audit.append({type:'end'})` 한 블록만 감싼다(4141-4156). 두 지점에서 예외가 나면 감사에 `begin` 만 남는다 — 내가 스니펫을 그대로 옮겨 돌려 `["begin"]` 을 얻었다. (2) `'INTERNAL'` 은 `packages/core/src/errors.ts` 의 18개 폐쇄 유니온에 없다. 그러나 결론과 등급은 과장이다. **① AbortError 경로는 존재하지 않는다 (사실오류).** 계획의 `collectChannel`(2820행)은 `new Promise<RawResult>((resolve) => …)` 로 **reject 파라미터 자체를 받지 않는다**. 해당 블록(2790-2925) 내 `reject` 등장 0회. 타임아웃도 abort 도 `closeThenFinish()` → `finishNow()` → `resolve({… timedOut})` 로 **정상 resolve** 한다. 발견이 열거한 네 원인 중 AbortError 는 틀렸다. **② `securityEvent` 부재는 스펙 위

#### P3-07 · timeoutMs 에 상한이 어디에도 없고(B-24), 32비트를 넘으면 Node setTimeout 이 즉시 발화해 모든 명령이 1ms 만에 timedOut 으로 끝난다

중대→**중대** · 영향 72→**62** · 반증판정 **CONFIRMED** · 백로그 `B-24`

- **위치** 계획 4370행(`z.number().int().positive().optional()`) · 4116-4122행(파이프라인이 클램프 없이 전달) · 2852-2855행(`later(..., opts.timeoutMs)`) · 2999-3000행(어댑터가 그대로 전달)
- **문서/코드의 주장** Task 11 4116행 주석: '실행 상한은 어댑터가 읽는 시점에 적용한다.' 스펙 §6-5 상수표: '`defaultTimeoutMs` 상한 **1,740,000 (29분)** — 클라이언트 idle(30분) **미만**. 여유 60초는 서버가 먼저 타임아웃해 제대로 된 오류를 돌려주기 위한 것이다 — **클라이언트가 먼저 포기하면 감사에 결말이 남지 않는다**.' B-24 는 Task 12 소유로 등재돼 있다.
- **실제** 상한을 적용하는 자리가 실제로 하나도 없다. ① Task 12 의 zod 스키마에 `.max()` 가 없다. ② Task 11 은 `intent.timeoutMs ?? host.config.defaultTimeoutMs` 로 그대로 넘긴다 — 클램프가 없다. ③ Task 8 의 어댑터는 `opts.timeoutMs` 를 `collectChannel` 로, `collectChannel` 은 `setTimeout` 으로 그대로 넘긴다. 주석이 말한 '어댑터가 적용한다'는 타이밍 이야기지 **값의 상한**이 아니다. 설정 파일 경로(`defaultTimeoutMs`)만 스키마에서 `.max(MAX_TIMEOUT_MS)` 로 닫혀 있고, **모델이 채우는 툴 인자 경로는 완전히 열려 있다.** 게다가 2^31 이상이면 Node 가 delay 를 1ms 로 강등한다.
- **실측 근거** ``` $ node t3.mjs zod accepts 2147483648 => true zod accepts 1000000000000000 => true zod accepts 9007199254740991 => true (node:41280) TimeoutOverflowWarning: 2147483648 does not fit into a 32-bit signed integer. Timeout duration was set to 1. timer fired after 11 ms (요청: 2147483648) $ grep -n "defaultTimeoutMs" packages/core/src/config/schema.ts 90: defaultTimeoutMs: z.number().int().min(1_000).max(MAX_TIMEOUT_MS).default(120_000), ```
- **귀결** 두 방향으로 깨진다. ① `timeoutMs: 1_700_000_000`(2^31 미만) → 서버가 스펙이 정한 29분 상한을 훨씬 넘겨 채널을 붙들고, 클라이언트 idle 이 먼저 끊어져 스펙이 명시적으로 피하려던 '감사에 결말이 안 남는' 상태가 된다(P3-06 의 고아 begin 과 결합). ② `timeoutMs: 2147483648` 이상 → 타이머가 1ms 로 강등돼 모든 명령이 즉시 `timedOut:true` + 빈 출력으로 끝난다. 원격 명령은 이미 dispatch 된 뒤이므로 '실행됐지만 결과를 못 본' 상태가 되고, 모델이 이 값을 고르는 데 아무 제약이 없다.
- **수정** `packages/core/src/config/schema.ts` 의 `MAX_TIMEOUT_MS` 를 core 에서 export 하고 세 곳에 걸어라: ① Task 12 zod 를 `z.number().int().positive().max(MAX_TIMEOUT_MS)` 로. ② Task 11 에서 `Math.min(intent.timeoutMs ?? host.config.defaultTimeoutMs, MAX_TIMEOUT_MS)` 로 방어적 클램프(스키마 하나에 기대지 않는다 — B-27 이 같은 원칙을 말한다). ③ `collectChannel` 진입 시 상한을 재확인. 4116행 주석의 '어댑터가 적용한다'를 정정한다. 테스트: `timeoutMs: 2**31` 이 스키마에서 거부되는지, 파이프라인이 상한으로 클램프하는지 단언.
- **반증 결과** 반박 실패. 4개 축으로 깨보려 했으나 모두 무너졌다. ① **증거 재현 — 성공(동일 출력).** 저장소 zod 로 실측: ``` $ node --input-type=module -e "import {z} from 'zod'; const s=z.number().int().positive().optional(); ..." zod accepts 2147483648 => true zod accepts 1700000000 => true zod accepts 1000000000000000 => true zod accepts 9007199254740991 => true (node:52160) TimeoutOverflowWarning: 2147483648 does not fit into a 32-bit signed integer. Timeout duration was set to 1. timer fired after 2 ms (요청: 2147483648) ``` Node v24.14.1 에서 2^31 이상 delay 는 1ms 로 강등된다. 계획 2855행 `later(() => { timedOut = true; closeThenFinish() }, opts.timeoutMs)` 가 정확히 이 `setTimeout` 이다. ② **클램프 지점이 계획 전체에 0개 — 전수 확인.** `grep -n "timeoutMs" plans/…phase-a

### U09 — docs/superpowers/reviews/ 13개 파일 전수 + B-44 클래스 재발 검사

**유닛 건강도 46/100.** 치명 0. 코드 경계를 여는 것은 이 유닛에 없다. 그러나 이 저장소가 자기 최대 손실로 지목한 결함 클래스(추적 증발 / B-44)가 **그것을 닫은 커밋 안에서 세 가지 형태로 살아 있다**: (a) B-44 가 지목한 파일 자체가 지금도 안 고쳐졌고, (b) 재발 방지 게이트 명세가 자기 사례를 구조적으로 못 잡는 형태로 적혔으며, (c) 같은 커밋의 리뷰 파일이 본문 없는 ID 를 새로 만들었다(HID-6). 여기에 B-28 의 위반(라운드 15·16 리뷰 파일 부재)이 B-28 등재 이후 재발했고, 라운드 간 모순 2건(라운드7 의 "첫 치명" 거짓 · 라운드2 C-R2-1 처방의 무성명 역전)이 정정되지 않았다. 반대편에서 리뷰 코퍼스의 방법론 자체는 강하다 — 라운드1·라운드3 착지 검증표가 항목 단위로 존재하고, 리뷰가 적은 실측 5종을 내가 재현했더니 바이트 단위로 일치했으며, 역포인터 화이트리스트 9건이 실측과 정확히 맞고, 359 tests 도 리뷰의 서술과 일치한다. 문서 규율의 상층부는 건강하고 **추적 계층만 반복해서 무너진다** — 그래서 중간값이 아니라 46.

#### RV-1 · B-44 가 `DONE` 인데 그것이 지목한 리뷰 파일은 지금도 고쳐지지 않았다

중대→**경미** · 영향 72→**30** · 반증판정 **PARTIAL** · 백로그 `B-44`

- **위치** docs/superpowers/backlog.md:703 (B-44 `DONE`) ↔ docs/superpowers/reviews/2026-08-12-3axis-exhaustive-audit.md:172
- **문서/코드의 주장** B-44 는 `DONE (복원)` 이고, 교차검증 §5 는 "이번에 닫은 것" 에 이를 포함한다. 처리 이력에도 `2026-08-12 \| B-44 \| 리뷰 파일이 ID 만 남기고 잃은 발견 5건 복원 후 등재, DONE` 이 적혀 있다.
- **실제** 복원된 본문은 **백로그(B-32·B-34·B-42·B-43)와 새 리뷰 파일**에만 들어갔다. 결함을 가진 원본 파일 `2026-08-12-3axis-exhaustive-audit.md` 는 한 글자도 수정되지 않았다 — line 172 는 여전히 `\| 워크플로 채점 \| 차단 7건 (ACC-1·4·7 · VAL-1·5·6·9) \|` 이고, 그 파일 안에 B-32/B-34/B-42/B-43 으로 가는 포인터가 0개다. 그 파일을 여는 사람은 B-44 이전과 정확히 같은 것을 읽는다.
- **실측 근거** $ git log --oneline -- docs/superpowers/reviews/2026-08-12-3axis-exhaustive-audit.md 5035c58 test(core): 3축 전수 검증 — 생존 mutant 4종 + 오라클 공모 1건 수정 (→ B-44 를 닫은 커밋 a94b7e2 은 이 파일을 건드리지 않았다. a94b7e2 --stat 의 10개 파일 목록에 없음) $ grep -n 'B-2[0-9]\\|B-3[0-9]\\|B-4[0-9]' docs/superpowers/reviews/2026-08-12-3axis-exhaustive-audit.md 106:...ACC-2 timeoutMs 무상한 — 이미 B-24... 118:...B-24 · B-29... 120:...B-29... 171:...B-26... 179:...B-26... 183:...B-30... → B-32·B-34·B-42·B-43 히트 0건 $ sed -n '172p' .../2026-08-12-3axis-exhaustive-audit.md \| 워크플로 채점 \| 차단 7건 (ACC-1·4·7 · VAL-1·5·6·9) \|
- **귀결** GOVERNANCE §2 는 리뷰 파일을 "그 라운드의 스냅샷" 으로 규정한다. 스냅샷이 여전히 손상된 채 `DONE` 이 붙어 있으므로, B-44 의 상태는 백로그가 자기 진실원 자격을 잃은 형태의 거짓 `DONE` 이다 — 교차검증 §3 HID-2 가 `quote.ts` 에서 지적한 "거짓 DONE" 과 정확히 같은 클래스를, 그 지적을 담은 커밋이 저질렀다.
- **수정** 3axis 파일 line 172 옆에 다섯 ID → B-32/B-34/B-42/B-43 매핑 표를 넣거나, 최소한 `> 이 다섯 건의 본문은 B-44 로 복원됐다 (backlog B-32·B-34·B-42·B-43)` 한 줄을 박는다. 그 전까지 B-44 는 `DONE` 이 아니라 `PARTIAL`.
- **반증 결과** 사실 관계는 3/3 재현됐다. (a) `git show --stat a94b7e2` 의 10개 파일 목록에 `docs/superpowers/reviews/2026-08-12-3axis-exhaustive-audit.md` 가 없다 — 그 파일의 마지막 커밋은 여전히 5035c58. (b) `sed -n '172p'` 는 여전히 `\| 워크플로 채점 \| 차단 7건 (ACC-1·4·7 · VAL-1·5·6·9) \|`. (c) 그 파일 안의 백로그 참조는 B-24·B-26·B-29·B-30 뿐이고 B-32/B-34/B-42/B-43 히트 0건. 그러므로 REFUTED 는 불가하다. 그러나 **결과 서술(중대 / 영향 72)은 세 지점에서 과장이다.** 1. **GOVERNANCE §2 를 반대로 인용했다.** 40–42행 원문은 "리뷰 파일은 그 라운드의 스냅샷이라 시간이 지나면 아무도 다시 열지 않는다 — 거기 적힌 미처리 항목은 그대로 증발한다. **백로그는 살아 있는 목록**이고…" 다. 이 문장은 리뷰 파일이 자족적이어야 한다는 *요구*가 아니라, 리뷰 파일이 썩는다는 *기술(descriptive)*이며 바로 그것이 백로그를 진실원으로 두는 근거다. 즉 "리뷰 파일에 남은 미처리 항목은 백로그로 옮긴다" 가 거버넌스가 지정한 처치이고, B-44 는 정확히 그 처치를 했다. 과거 라운드 스냅샷을 소급 편집하는 것은 오히려 "그 라

#### RV-2 · B-44 의 재발 방지 게이트 명세가 자기 사례를 구조적으로 못 잡는다 — 압축 표기 사각

중대→**중대** · 영향 78→**80** · 반증판정 **CONFIRMED** · 백로그 `B-44 / B-28 (등재는 돼 있으나 명세가 결함)`

- **위치** docs/superpowers/backlog.md:720-721 (B-44 가 B-28 에 추가한 게이트 문구)
- **문서/코드의 주장** B-44 는 재발 방지책으로 `B-28 의 기계 게이트에 한 줄 더: **리뷰 파일에 등장하는 발견 ID 중 본문 설명이 없는 것이 있으면 실패.** ID 를 인용할 자격은 그 자리에 본문이 있을 때만 생긴다` 를 명시하고, 근거로 "ACC-4 · ACC-7 · VAL-5 · VAL-6 · VAL-9 는 **그 표 칸이 유일한 출현**" 이라고 적었다.
- **실제** 그 다섯 ID 는 3axis 파일에 **리터럴 토큰으로 단 한 번도 등장하지 않는다.** 표기가 `ACC-1·4·7 · VAL-1·5·6·9` 라는 접두사 압축이기 때문이다. 즉 (a) B-44 본문의 "그 표 칸이 유일한 출현" 자체가 사실과 다르고(0회이지 1회가 아니다), (b) 명세대로 "리뷰 파일에 등장하는 발견 ID" 를 토큰 매칭으로 구현하면 **B-44 의 원본 사례가 그대로 통과한다.** 같은 사각에 HID-6 도 들어 있다(`HID-1/2/3/5/6`).
- **실측 근거** $ cd repo && for id in ACC-4 ACC-7 VAL-5 VAL-6 VAL-9; do echo -n "$id="; grep -c "$id" docs/superpowers/reviews/2026-08-12-3axis-exhaustive-audit.md; done ACC-4=0 ACC-7=0 VAL-5=0 VAL-6=0 VAL-9=0 (내가 짠 토큰 기반 census 스크립트도 정확히 같은 이유로 이 다섯을 못 봤다 — 86개 ID 를 뽑았는데 3axis 파일에서는 ACC-1·ACC-2·VAL-1·WIRE-11 만 나왔다. 게이트 구현자가 겪을 실패를 내가 먼저 겪었다.)
- **귀결** 1-C `test:meta` 착수자가 이 문구를 그대로 옮기면 **초록인데 아무것도 안 막는 게이트**가 생긴다. 이 저장소가 다섯 번 당한 "오라클 공모" 의 문서판 — 게이트와 그 게이트가 막아야 할 사례가 같은 오해(ID 는 항상 완전 토큰으로 적힌다)를 공유한다. 미구현 계획 스니펫이 결함을 고정하는 이 저장소의 확인된 실패 모드(5축 M-4, 라운드7)와 동형.
- **수정** 게이트 명세를 토큰이 아니라 **접두사 + 압축 표기**로 정의한다: `(?<prefix>[A-Z][A-Z0-9]{1,7})-(?<n>\d+)(?:[·,/](?<m>\d+))*` 를 전개해 `prefix-m` 을 전부 ID 로 센다. 그리고 B-44 본문의 "그 표 칸이 유일한 출현" 을 "압축 표기 안에만 있어 토큰 검색으로는 0회" 로 정정한다 — 그 한 문장이 게이트 설계를 잘못된 방향으로 고정하고 있다.
- **반증 결과** 반박에 실패했다. 핵심 주장(b)은 재현될 뿐 아니라 원 발견보다 강하다. 1. 증거 재현 — 성공. `for id in ACC-4 ACC-7 VAL-5 VAL-6 VAL-9 HID-6; do grep -c "$id" docs/superpowers/reviews/2026-08-12-3axis-exhaustive-audit.md; done` → 전부 0. 유일한 인용은 3axis:172 `\| 워크플로 채점 \| 차단 7건 (ACC-1·4·7 · VAL-1·5·6·9) \|` 의 접두사 압축이다. 2. 중복 방어 없음 — `grep -rn "test:meta" package.json packages/*/package.json` → 히트 0(exit 1). B-28(:468)·B-16(:483) 둘 다 `PLANNED`. GOVERNANCE.md 에 ID 표기 규칙 0건(`grep -rn "발견 ID\|ID 표기\|압축" GOVERNANCE.md` → 무출력). 게이트는 미구현이고, 압축 표기를 금지하거나 전개를 요구하는 상위 규율도 없다. 즉 B-44 의 한 줄이 이 자리의 유일한 명세다. 3. 압축 표기는 우발적 오타가 아니라 하우스 스타일 — 정규식 `\b[A-Z][A-Z0-9]{1,6}-[0-9]+(·[0-9]+)+` 가 4개 파일 8곳(backlog:707, 3axis:172, crosscheck:107, grok-plan-fu

### U10 — 구현된 코드의 보안 불변조건 실효성 (packages/core/src/**/*.ts, 570행)

**유닛 건강도 72/100.** 이 유닛의 핵심 경계(posixQuote/quoteArgv/assemble 조립)는 **실제 dash 로 차등 검증했을 때 뚫리지 않았다** — 150/250건 랜덤 적대 argv + 고정 코퍼스 + 유니코드 이형태 24종 전부 argv 를 바이트 동일하게 보존했고, 인용된 argv[0]='A=1' 이 대입어가 아니라 명령명으로 파싱되는 것(rc=127)까지 확인했다. 부팅 게이트(pathUnder 5조건 · tenantId 경로탈출 · env 키)도 26종 우회 시도를 전부 막았다. 점수를 100 에서 크게 깎는 것은 세 가지다: (1) 인벤토리의 **테넌트 판정이 변경 가능한 원본 cfg 를 매 호출 라이브로 읽는다** — 저장소가 hosts 에 대해서는 이미 닫았다고 선언한 결함 클래스(라운드11 M1)가 더 중요한 필드에 그대로 남아 있고, 실측으로 테넌트 격리가 뒤집혔다. (2) B-26 이 `DONE` 으로 못박은 계약("cwd 경로 판정은 normalizeCwd 결과를 쓰라")의 그 함수가 **정규형을 만들지 않는다** — B-31 이 pathUnder 에 세운 "규칙과 인자가 같은 계약" 원칙이 cwd 축에서 깨진 채로 고정돼 있다. (3) tenantId 스키마 주석이 "파일명 충돌도 없앤다" 고 단언하는데 실측상 대소문자 폴딩 충돌이 남는다 — 게이트에 대한 **틀린 주장**이며 이 저장소가 반복해서 잡는 형태 그 자체다. 나머지(ReDoS·forMessage 위생·switch default)는 등재됐거나 도달성이 낮다.

#### SEC-1 · 인벤토리의 테넌트 격리 판정이 변경 가능한 원본 cfg 를 매 호출 라이브로 읽는다 — 구성 후 cfg.tenantId 한 줄로 격리가 뒤집힌다

중대→**중대** · 영향 72→**55** · 반증판정 **PARTIAL** · 백로그 `신규`

- **위치** packages/core/src/inventory/file-inventory.ts:50-91 (resolve 는 75행 `principal.tenantId !== cfg.tenantId`, list 는 90행 `principal.tenantId === cfg.tenantId`)
- **문서/코드의 주장** 파일 주석(53-63행)이 선언한다: 원래 `cfg.hosts` 객체를 그대로 넘겨 호출자가 인벤토리를 영구 오염시킬 수 있었고(Grok 라운드11 M1), 그래서 **동결한 복사본**을 만들며 봉투까지 동결한다(라운드13 M3). 테스트 3건이 봉투의 `tenantId`·`inventoryEpoch`·`config` 를 바꿀 수 없음을 단언한다.
- **실제** 복사·동결된 것은 `hosts` 와 반환 봉투뿐이다. **테넌트 격리 술어인 `cfg.tenantId` 는 클로저가 원본 config 객체를 붙잡고 매 `resolve`/`list` 호출마다 라이브로 역참조한다.** `epoch` 만 `const` 로 캡처됐다. `parseConfig` 가 돌려주는 zod 출력은 동결돼 있지 않다(실측 `Object.isFrozen(cfg) === false`). 즉 라운드11 M1 이 닫았다고 선언한 "호출자가 필드 하나 바꿔 인벤토리를 오염시킨다" 클래스가, 더 중요한 필드(호스트 설정이 아니라 **누가 볼 수 있는가**)에 그대로 남아 있다.
- **실측 근거** node 실측(dist, HEAD 동등 빌드). `const cfg = parseConfig({tenantId:'acme', hosts:[web1, db1], ...}); const inv = createFileInventory(cfg)` ``` === baseline === acme -> web1 RESOLVED -> web1 w1.internal evil -> web1 DENY HOST_NOT_FOUND list(evil).length = 0 === cfg.tenantId = 'evil' (구성 이후) === cfg frozen? false \| hosts[0] frozen? false evil -> web1 RESOLVED -> web1 w1.internal ← 격리 뒤집힘 acme -> web1 DENY HOST_NOT_FOUND ← 정당 테넌트 축출 list(evil).length = 2 ← identityFile 포함 전체 목록 노출 ``` 대조군: 반환 봉투 변조는 실제로 막힌다(`config frozen: true`, 변조 시 TypeError). grep 확인 — `packages/core/test/inventory.test.ts` 의 동결 테스트 3건은 전부 **반환 봉투**만 건드리고, 원본 cfg 를 구성 후 변조하는 테스트는 0건이다.
- **귀결** 단일 테넌트 슬라이스 1 에서는 모델이 직접 도달할 수 없다(서버가 cfg 를 만들고 노출하지 않는다). 그러나 (a) 계획 Task 12 의 server.ts 는 같은 `cfg` 객체를 inventory·policy·trust·audit 다섯 소비자에게 함께 넘기므로 그중 하나가 `cfg` 를 재사용·정규화·병합하는 순간 테넌트 게이트가 조용히 이동하고, (b) B단계 다중 테넌트에서 이것은 격리 우회 그 자체가 된다. 무엇보다 이 저장소는 **동일 결함 클래스를 이미 한 번 잡고 "닫았다"고 기록했다** — 절반만 닫혔다.
- **수정** 생성자에서 `const tenantId = cfg.tenantId` 로 캡처하고 `resolve`/`list` 가 그 지역 상수만 비교하게 한다(`epoch` 와 같은 취급). 한 줄이다. 테스트는 "구성 후 원본 cfg.tenantId 를 바꿔도 판정이 변하지 않는다" 를 추가한다 — 지금 테스트 3건은 반환값 축만 보므로 이 mutant 를 잡지 못한다.
- **반증 결과** 기전(mechanism)은 실측으로 정확히 재현됐다 — 제시된 출력 한 줄 한 줄이 그대로 나온다. 반박 실패. 그러나 영향 서술 세 군데가 사실과 다르거나 과장이다. [재현 — 반박 실패] 작업 트리에 나와 무관한 미커밋 수정(schema.ts 의 argPattern `new RegExp(a.argPattern,'u')` → `new RegExp(a.argPattern)`, 다른 유닛의 mutation 테스트로 보임)이 있어, 파일을 건드리지 않기 위해 `git archive HEAD` 로 순정 트리를 스크래치패드에 풀어 별도 빌드해 측정했다. 결과는 주장과 완전 일치: - `cfg frozen? false \| cfg.hosts frozen? false \| hosts[0] frozen? false` - 구성 후 `cfg.tenantId='evil'` → `evil -> web1 RESOLVED`, `acme -> web1 DENY HOST_NOT_FOUND`, `list(evil).length = 2`(identityFile 포함), `list(acme).length = 0` - 대조군도 일치: 봉투는 `envelope frozen? true`, 변조 시 TypeError. 원본 `cfg.hosts[0].hostname='attacker.example'` 은 인벤토리에 반영 안 됨(`inventory sees: w1.intern

### U11 — packages/core/test/**/*.ts 359건의 오라클 공모·공허성 검사 (mutation 43종 실행)

**유닛 건강도 58/100.** 43종 mutation 을 실제로 적용·실행했다(전부 git checkout 으로 원복, 최종 git status 깨끗 · 359 passed 복구 확인). 와이어 경계(quote.ts·assemble.ts)는 강하다 — 인용 이스케이프 제거, normalizeCwd 항등, `\|\| exit $?`→`&&`, CDPATH 가드 제거, 해시 구분자 변경, env 정렬 제거, NUL·서로게이트 검사 제거, 빈 argv/cwd/env 거부 제거, shellFamily 게이트 제거 등 16종이 전부 KILLED. 인벤토리도 NFC 정규화 제거·Map→객체·테넌트 검사 제거·봉투 동결 제거·list 복사 제거가 전부 KILLED. 그러나 **설정 게이트(schema.ts)는 구멍이 크다**: 13종 중 10종 생존. 특히 B-32 가 "순서가 계약이다"라고 못 박은 `argPattern` 부팅 컴파일을 **금지된 감싸기-우선 순서로 바꿔도 359건 전부 초록**이다(X01). 저장소가 자기 서술로 방어한다고 주장하는 지점 중 테스트가 실제로 무는 것과 안 무는 것이 갈리며, 그 갈림을 아무도 측정한 적이 없다(커버리지 프로바이더 부재 — B-30 확인). 회귀 가드로 쓰인 테스트 중 하나(forMessage 절단, it.each 4케이스)는 4건 중 3건이 절단 분기에 아예 도달하지 않는 **공허한 가드**임을 실측했다. 코어 보안 경계가 살아 있어 치명은 없으나, "359 tests passed" 가 증명하는 범위가 저장소 서술보다 좁다.

#### TO-1 · B-32 가 "순서가 계약이다"라고 못 박은 argPattern 부팅 컴파일을 금지된 순서로 바꿔도 359건 전부 초록

중대→**경미** · 영향 90→**32** · 반증판정 **PARTIAL** · 백로그 `B-32 (상태 `DONE (계약 확정)` — 계약의 핵심 절이 테스트로 잠겨 있지 않음을 이 발견이 반증)`

- **위치** packages/core/src/config/schema.ts:141 (`new RegExp(a.argPattern, 'u')`) · 이를 잠그는 테스트: packages/core/test/config.test.ts:180-188 (`'(unclosed'` 1건뿐)
- **문서/코드의 주장** 백로그 B-32 는 `DONE (계약 확정)` 이고 계약 본문은 「① 원본 패턴을 그대로 컴파일해 검증한 뒤 ② `^(?:p)$` 로 감싼다. **①을 빼면 안 되는 이유 — 실측. `(?:)` 로 감싸는 것 자체는 그룹 탈출을 막지 못한다.** 순서가 계약이다」라고 적혀 있다. schema.ts 의 superRefine 이 그 ① 을 부팅에서 수행한다.
- **실제** ①을 ②로 갈아치우는 mutation(부팅에서 `new RegExp(`^(?:${a.argPattern})$`, 'u')` 로 검증)을 적용하고 유닛 전체를 돌렸더니 **359건 전부 통과**했다. 즉 B-32 가 치명이라고 판정하고 계약으로 확정한 그 순서가 테스트로 전혀 고정돼 있지 않다. 현행 유일한 테스트 입력 `'(unclosed'` 은 감싸든 안 감싸든 THROW 라 두 순서를 구분하지 못한다 — B-32 가 계획 Task 5 에 대해 지적한 "판별 테스트가 없었다"는 지적이 **부팅 게이트 자신에게 그대로 남아 있다**.
- **실측 근거** $ node scratchpad/apply3.mjs packages/core/src/config/schema.ts X01 # "new RegExp(a.argPattern, 'u')" -> "new RegExp(`^(?:${a.argPattern})$`, 'u')" $ npx vitest run --project unit Test Files 9 passed (9) / Tests 359 passed (359) X01 :: *** SURVIVED *** $ node -e "..." "x)\|(.*)\|(?:y" 현행 게이트 new RegExp(p,u) -> THROWS: Invalid regular expression: /x)\|(.*)\|(?: X01 mutant new RegExp(^(?:p)$,u) -> COMPILES X01 mutant 가 임의 인자에 매칭: true <-- .test('rm -rf /') === true ")(" 현행 THROWS / mutant COMPILES "a)\|(b" 현행 THROWS / mutant COMPILES
- **귀결** 오늘 경계가 열려 있지는 않다(부팅에서 컴파일한 정규식을 아무도 보관·사용하지 않는다 — B-43). 그러나 이 게이트는 B-32 가 지정한 **그룹 탈출을 막는 유일한 자리**이고, Task 5 가 `compilePattern` 을 넣을 때 ①을 빠뜨리거나 순서를 뒤집는 변경이 들어와도 게이트가 울지 않는다. 그러면 `argPattern: "x)\|(.*)\|(?:y"` 한 줄이 해당 argv0 의 모든 인자를 auto-allow 로 만든다. 이 저장소가 두 번 겪은 "계획 스니펫이 치명 버그를 고정한 사건"과 동일한 배치다.
- **수정** config.test.ts 에 B-32 본문의 판별 3건을 부팅 거부 케이스로 박는다: `x)\|(.*)\|(?:y` · `)(` · `a)\|(b` 이 `parseConfig` 에서 CONFIG_INVALID 로 거부되는지. 이 3건은 ①(bare 컴파일)에서만 거부되고 ②-only 에서는 통과하므로 순서를 판별한다. 나아가 `compilePattern` 을 schema.ts 에서 export 해 Task 5 와 부팅이 같은 함수를 부르게 하고(B-26 이 normalizeCwd 에 한 것과 같은 단일 정의 계약), 그 함수의 반환 `source` 가 `^(?:…)$` 임을 단언한다.
- **반증 결과** 측정 부분은 전부 재현됐다. X01 mutation(부팅 게이트를 `new RegExp('^(?:'+a.argPattern+')$','u')` 로 교체)을 실제로 적용해 `npx vitest run --project unit` 을 돌린 결과 359/359 통과 + `tsc -b` 통과 + `eslint --max-warnings 0` 통과 — **SURVIVED 확정**. 부팅 게이트의 유일한 argPattern 입력은 `'(unclosed'` 이고(grep 결과 test/ 전체에서 argPattern 등장 5곳, 그중 컴파일 거부 테스트는 1건), 계획이 추가하려는 `'\p{Nope}'` 도 bare/wrap 양쪽에서 THROW 라 두 순서를 구분하지 못한다. 즉 "schema.ts 의 부팅 게이트 형태는 어떤 테스트로도 잠겨 있지 않다"는 관찰은 CONFIRMED 다. 그러나 **결과 서술과 백로그 반증 주장이 둘 다 과장이다.** (1) 핵심 반증 — 발견은 "Task 5 가 compilePattern 을 넣을 때 ①을 빠뜨리거나 순서를 뒤집어도 게이트가 울지 않는다 → `argPattern: \"x)\|(.*)\|(?:y\"` 한 줄이 모든 인자를 auto-allow" 라고 주장한다. 계획 파일에 **이미 그 판별 테스트가 문자 그대로 박혀 있다.** `docs/superpowers/plans/2026-08-10-sentine

#### TO-2 · argPattern 컴파일의 `u` 플래그가 테스트로 고정돼 있지 않다 — 부팅과 매칭이 다른 정의역을 갖게 된다

중대→**경미** · 영향 74→**34** · 반증판정 **PARTIAL** · 백로그 `B-32`

- **위치** packages/core/src/config/schema.ts:141 · packages/core/test/config.test.ts:180-188
- **문서/코드의 주장** 스펙 §6-2 와 B-32 는 `argPattern` 을 "자동 `^…$` 앵커 정규식(`u` 플래그)" 으로 정의하고, 계약 코드 스니펫도 두 곳 모두 `'u'` 를 명시한다.
- **실제** `new RegExp(a.argPattern, 'u')` 에서 `'u'` 만 지우는 mutation 이 **359건을 전부 통과**한다. 부팅 검증과 (Task 5 가 만들) 매칭 컴파일이 서로 다른 플래그를 쓰게 되어도 게이트가 울지 않는다.
- **실측 근거** $ node scratchpad/mutate.mjs packages/core/src/config/schema.ts "new RegExp(a.argPattern, 'u')" "new RegExp(a.argPattern)" $ npx vitest run --project unit M01 argPattern u플래그 제거 :: *** SURVIVED *** Tests 359 passed $ node -e "const t=(p,f)=>{try{new RegExp(p,f);return 'OK'}catch(e){return 'THROW'}}; ..." "a{" no-flag=OK u=THROW "\\p{L}" no-flag=OK u=THROW "[" no-flag=THROW u=THROW semantic: /^.$/u.test('😀')=true /^.$/.test('😀')=false
- **귀결** 부팅이 `'u'` 없이 검증하고 매칭이 `'u'` 로 컴파일하면 `a{`·`\p{L}` 같은 패턴이 부팅을 통과한 뒤 **요청 경로에서 SyntaxError** 를 던진다 — Grok 라운드4 치명 2(툴이 감사도 없이 터짐)의 정확한 재현이며, 부팅 컴파일을 도입한 이유 자체가 무효화된다. 반대 방향(부팅 u / 매칭 no-u)이면 astral 코드포인트에서 `.` 의 의미가 갈려 정책이 본 매칭과 실제 매칭이 달라진다.
- **수정** config.test.ts 에 플래그 판별 케이스를 추가: `argPattern: 'a{'` 과 `argPattern: '\\p{L}'` 가 부팅에서 CONFIG_INVALID 로 거부되는지 단언한다(두 패턴은 `'u'` 있을 때만 THROW 한다). 이것이 플래그를 계약으로 고정하는 최소 판별 오라클이다.
- **반증 결과** 핵심 실측은 재현됐다. `packages/core/src/config/schema.ts:138` 의 `new RegExp(a.argPattern, 'u')` 에서 `'u'` 만 지운 mutant 는 `npm run check`(typecheck + lint + 359 unit test) 전체를 통과한다 — 오늘 이 저장소에서 `u` 플래그를 고정하는 것은 아무것도 없다. `.flags` 를 단언하는 테스트는 src·test 통틀어 0건이고, eslint 설정에 `require-unicode-regexp` 도 없다(tseslint recommended 는 이 규칙을 포함하지 않는다). 그러나 발견의 서술은 두 군데에서 틀렸거나 과장됐다. (1) **증거의 사실 오류** — `\p{L}` 은 `u` 에서 THROW 하지 않는다. 정상적인 유니코드 속성 이스케이프라 양쪽 다 컴파일된다(실측 noflag=OK / u=OK). 실제 THROW 갈림은 `a{`·`a}`·`\-`·`\p{Nope}`·`\u{110000}` 이다. 아이러니하게 `\p{L}` 은 발견이 적은 것보다 나쁜 케이스다 — 둘 다 컴파일되지만 의미가 정반대다(u 는 임의의 글자, no-u 는 리터럴 문자열 "p{L}"). (2) **부팅 측 사각은 이미 계획에 못이 박혀 있다** — 계획 Task 5 Step 1 의 `describe('패턴 프리컴파일 (Grok 4라운드 치

### U13 — 삼각 추적성 (backlog.md ↔ 계획 역포인터 ↔ reviews/)

**유닛 건강도 37/100.** 양방향 대조의 "형식" 은 이 저장소에서 가장 잘 정비된 축이다 — 계획이 참조하는 B-n 32개가 전부 백로그에 실재하고(고아 0), DONE 5건(B-10·B-12·B-17·B-26·B-31)은 전부 코드에서 실물을 확인했으며, B-16 이 금지한 "PLANNED 인데 소유 태스크가 이미 커밋됨" 조합은 현재 0건이다. 그러나 **내용의 추적성은 형식보다 훨씬 나쁘다.** (1) 라운드 15·16 은 판정이 보안 통제(부팅 게이트 5조건)와 설계 기각을 낳았는데 reviews/ 파일이 없다 — 8~13 을 소급 기록한 커밋 045a145 **직후 두세 커밋 만에** 같은 §7-2 위반이 재발했다. (2) B-42 가 "역포인터만 있고 본문 배선 없음 2건" 이라 등재했지만 실측 24건이고, 그중 4건(B-1·B-2·B-4·B-24)은 계획 스니펫이 결함을 **문자 그대로 구현하고 있다** — 이 저장소가 두 번 당했다고 스스로 적은 실패 모드가 지금 네 자리에 있다. (3) 역포인터 예외 화이트리스트 9건은 작성된 그 순간 이미 실제 12건과 어긋나 있었고, B-16 게이트를 스펙대로 구현하면 즉시 3건에서 실패한다. (4) B-44 가 만든 "리뷰 ID 에 본문 없으면 실패" 규칙을 그 규칙을 담은 파일 자신이 HID-6 으로 위반했고, B-44 가 `DONE` 으로 닫은 3축 파일은 그 커밋 이후 한 글자도 고쳐지지 않았다. 증발은 멈추지 않았다 — 관측 가능해졌을 뿐이라는 백로그 서문의 자기 평가가 실측으로 재확인된다.

#### TR-1 · 라운드 15·16 의 reviews/ 파일이 없다 — 8~13 소급 기록 직후 §7-2 위반이 재발했다

중대→**경미** · 영향 82→**32** · 반증판정 **PARTIAL** · 백로그 `B-28`

- **위치** docs/superpowers/reviews/ (부재) · 커밋 f386628 · 914b110 (라운드15) · 2df8ecb (라운드16)
- **문서/코드의 주장** B-28 과 045a145("docs: 라운드 8~13 검증 기록 — GOVERNANCE §7-2 위반 시정")가 "커밋 메시지에만 남기는 것" 을 구멍으로 규정하고 메웠으므로, 이후 라운드는 reviews/ 에 남는다.
- **실제** 라운드 15·16 은 커밋 메시지 본문에만 존재한다. reviews/ 13개 파일 어디에도 없다. 그리고 두 라운드는 잡담이 아니라 **판정이 산출물을 바꾼 라운드**다 — 라운드15 A′안이 pathUnder 부팅 게이트 다섯 조건(CONFIG_INVALID → 프로세스 종료, 테스트 18건)을 확정했고, 라운드16 은 저자의 `WireCommand.cwdCanonical` 안을 기각했다. 무엇을 공격했고 무엇이 반박됐는지는 그 커밋을 찾아내야만 읽힌다.
- **실측 근거** $ grep -rn '라운드1[4-9]\\|라운드 1[4-9]' docs/superpowers/reviews/ → 14(3axis 4회) · 17·18·19(crosscheck 12회)만 히트. **15·16 히트 0건.** $ git log --format='%h\|%s' --grep='라운드1[56]\\|라운드 1[56]' → 2df8ecb, 914b110, f386628 커밋 2df8ecb 본문: "Grok 라운드16 검토. **내 안이 기각됐고 그 편이 옳다.**" 커밋 f386628 본문: "결정 (Grok 라운드15 A' 안): 부팅 게이트에서 다섯 조건을 요구한다 …" 커밋 순서(신→구): a94b7e2, 2df8ecb(R16), 914b110(R15), f386628(R15), 5035c58(R14→3axis 파일 있음), **045a145(8~13 소급 기록)**. 즉 규율을 복구한 커밋 바로 다음 라운드 두 개가 다시 새어 나갔다. GOVERNANCE:220 "산출물은 docs/superpowers/reviews/YYYY-MM-DD-<대상>.md."
- **귀결** reviews/ 는 "그 라운드가 무엇을 반박했는가" 의 유일한 보관소인데, 지금 A단계에서 가장 중요한 보안 결정 두 개(부팅 게이트의 다섯 조건이 왜 그 다섯인가 / cwdCanonical 을 왜 안 넣었는가)가 커밋 메시지에만 있다. 나중에 누가 "cwdCanonical 을 넣자" 고 다시 제안하면 기각 근거를 아무도 못 찾고 같은 논쟁을 반복한다 — GOVERNANCE §1 이 PM 책임 (a) 로 못 박은 바로 그것의 실패다. 더 나쁜 것은 이 위반이 **시정 커밋 직후에** 났다는 사실이다: 사람 규율로는 이 클래스가 안 막힌다는 증거가 하나 더 쌓였다.
- **수정** reviews/2026-08-12-grok-rounds-14-16.md 를 지금 작성한다(라운드14 는 3축 파일로 커버되므로 15·16 만이라도). 내용은 커밋 f386628·914b110·2df8ecb 본문에 이미 있으므로 옮기면 된다. 그리고 B-28 의 게이트 문구를 "커밋 메시지에 라운드 N 이 등장하면 그 N 을 다루는 reviews/ 파일이 있어야 한다" 로 이미 적어 뒀으므로, 1-C 를 기다리지 말고 이 한 줄짜리 검사를 지금 `test:meta` 없이 shell 스크립트로라도 `npm run check` 에 붙인다 — 이 항목의 재발 주기가 2커밋이다.
- **반증 결과** 사실 핵심은 재현됐고, 결과 서술의 절반은 실측으로 반박됐다. **재현된 것 (CONFIRMED).** 커밋 메시지에 등장하는 라운드 번호 17개를 전수로 돌려 reviews/ 커버리지를 대조했더니 **정확히 R15·R16 두 개만 비어 있다.** R1·4~14·17~19 는 전부 reviews/ 안에 있다. GOVERNANCE:220 이 "산출물은 docs/superpowers/reviews/YYYY-MM-DD-<대상>.md" 라고 못 박았으므로 §7-2 위반이 맞고, 045a145(8~13 소급 시정) 바로 다음 두 라운드에서 났다는 시간 순서도 맞다. 여기까지는 반박 실패다. **반박된 것 1 — "커밋 메시지 본문에만 존재한다" 는 거짓.** 제시된 grep 이 `docs/superpowers/reviews/` 로만 스코프돼 있었다. 저장소 전체로 넓히면 라운드 귀속이 붙은 히트가 backlog.md 3곳(:350 "결정 (Grok 라운드16)", :400 "결정: Grok 라운드15 의 A′ 안", :761 처리이력) + plan:1480("Grok 라운드15·16에서 확정") 에 있다. `grep -rn '라운드1[56]' docs/` 한 줄로 즉시 나온다. reviews/ 부재를 "기록 부재"로 확대한 것이 이 발견의 과장이다. **반박된 것 2 — "다섯 조건이 왜 그 다섯인가를 커밋을 찾아야만 읽힌다" 는 거짓.** 

#### TR-2 · 역포인터가 있는데 본문 배선이 없는 항목이 24건 — B-42 는 그것을 "2건" 으로 등재했다

중대→**중대** · 영향 88→**64** · 반증판정 **PARTIAL** · 백로그 `B-42`

- **위치** docs/superpowers/backlog.md:682 (B-42) · plan Task 7:2462 · Task 8:2793 · Task 10:3672 · Task 12:4370
- **문서/코드의 주장** B-42 "계획의 백로그 역포인터 2건이 본문 배선 없이 걸려 있다 — PLANNED · Task 5 · Task 6". 대상은 B-5(Task 6)·B-6(Task 5)이고 "둘 다 A단계에서 도달 불가라 경미".
- **실제** 기계 대조 결과 **24건**이다(미해결 기준). 그리고 등재된 2건 중 B-6 은 이미 배선됐고(plan:1500), 미배선 24건 중 최소 4건은 B-42 가 "경미" 라고 부른 것과 성격이 다르다 — **계획 스니펫이 백로그가 지적한 결함을 문자 그대로 구현하고 있다.** B-42 의 자체 진단("역포인터가 있는데 본문이 없는 것은 백로그가 막겠다던 형태 그 자체")은 옳은데, 그 형태의 개체 수를 24분의 2 만 세었다.
- **실측 근거** 계획을 태스크 구간으로 쪼개, 각 B-n 이 소유 태스크의 `백로그` 줄 **밖**에서 언급되는지 전수 대조(node): 미배선(미해결): B-1,2,3,4,5,7,8,9,11,19,20,21,22,23,24,25,27,29,33(Task6쪽),37,38,39,41,42(Task6쪽) = **24건**. 배선됨: B-6, B-32, B-34, B-35, B-36, B-43, B-33(Task9), B-12(Task3). 스니펫이 결함을 고정하고 있는 4건 — 실측: $ sed -n '2200,2566p' plan \| grep -n 'rename\\|tmp\\|원자' → 히트는 역포인터 줄 1개뿐. Task 7 본문: `fs.writeFileSync(file(t), …, { mode: 0o600 })` (B-4 가 요구한 tmp+rename 없음) $ sed -n '2567,3036p' plan → `const slice = buf.length <= room ? buf : buf.subarray(0, room)` (B-1 이 요구한 코드포인트 경계 후퇴 없음) $ sed -n '3463,3705p' plan → `throw new Error(\`봉투 nonce 를 ${MAX_NONCE_TRIES}회 시도했으나…\`)` (B-2 가 지적한 bare Error 그대로) $ sed -n '4220,4435p' plan → `timeoutMs: z.number().int().positive().optional()` (B-24 가 요구한 상한 없음 — 3축 감사 ACC-2 의 "계획 전체에 클램프 지점이 0개" 가 지금도 참)
- **귀결** 태스크를 여는 사람은 역포인터 줄을 읽고 Step 1~6 을 따라간다. Step 들이 결함을 그대로 구현하고 있으면, 성실한 구현자일수록 결함을 정확히 재현한다 — 이 저장소가 5축감사 M-4 와 라운드7 에서 두 번 겪은 사건과 같은 형태다. 그리고 이번에는 신뢰 저장소 원자성(B-4, 키 유실) · 봉투 절단(B-1) · 감사 레코드 미완결(B-2) · timeoutMs 무상한(B-24, grant 재생) 네 자리가 동시에 그 상태다. B-42 를 "경미 2건" 으로 읽고 닫으면 나머지 22건은 이 백로그 항목이 **닫힌 뒤에** 증발한다.
- **수정** B-42 의 제목·본문을 실측 수치로 갱신하고(2건 → 24건), 소유를 Task 5·6 에서 "각 소유 태스크" 로 분산한다. 최소한 스니펫이 결함을 구현 중인 4건(B-1·B-2·B-4·B-24)은 지금 계획 스니펫을 고쳐라 — 역포인터는 지시가 아니라 각주이고, 각주는 Step 을 이기지 못한다. 그리고 B-16 게이트 명세에 한 줄 더: "역포인터가 걸린 항목은 그 태스크 본문에서 B-n 이 한 번 이상 인용되어야 한다" (이미 24건이 실패하므로 게이트는 즉시 유효하다).
- **반증 결과** 기계 대조는 **정확히** 재현됐고, 발견이 세지 못한 5번째 사례까지 있었다. 그러나 발견의 등급을 떠받치는 두 개의 서술("B-6 은 이미 배선됐다", "나머지 22건은 증발한다")은 반박된다. 【재현된 것 — 숫자가 정확히 일치】 계획을 `^## (Task \d+):` 로 13구간 분할하고, 각 구간의 `> **백로그**:` 줄에 있는 B-n 이 **그 줄 밖**에서 언급되는지 전수 대조(스크립트: 스크래치패드 `xc2.js`, 정규식 `B\-n(?!\d)`). 포인터 쌍 37 · 배선 9 · 미배선 28 · 미해결(status!=DONE) 미배선 26쌍 / **고유 24건** ids: B-1,2,3,4,5,7,8,9,11,19,20,21,22,23,24,25,27,29,33,37,38,39,41,42 발견이 제시한 24건 목록과 **한 건도 어긋나지 않는다.** (주의: 내 첫 시도는 heredoc 이 `\\d` 를 먹어 `(?!d)` 가 되는 바람에 B-3 이 "B-33" 에 오탐 매칭돼 25/23 이 나왔다. 파일로 다시 써서 교정한 값이 위 숫자다.) 【스니펫이 결함을 고정하고 있는 자리 — 4건 주장, 실측 5건】 - plan:2462 `fs.writeFileSync(file(t), …, { mode: 0o600 })` — Task 7 전체에 `rename`/`tmp`/`원자` 히트는 역포인터 줄 1개뿐 (B-4) - 

#### TR-3 · B-18 이 역포인터 없이 증발 중 — 소유 태스크 Task 13 에 링크도, 그 항목이 요구한 체크박스 2건도 없다

중대→**중대** · 영향 76→**62** · 반증판정 **CONFIRMED** · 백로그 `B-18`

- **위치** docs/superpowers/backlog.md:266 (B-18) · plan:4438 (Task 13 백로그 줄) · plan:515 (Task 1 안의 유일한 언급)
- **문서/코드의 주장** 백로그 서문의 역포인터 규칙: "A단계 태스크가 소유한 항목은 그 태스크의 `> **백로그**:` 줄에 반드시 링크가 있어야 한다. 한때 13건이 빠져 있었다" — 교차검증 C1-07 로 복구 완료.
- **실제** B-18(`PLANNED` · Task 13 (T1))은 Task 13 의 역포인터 줄에 없다. 그 줄은 B-8·B-9·B-20·B-21·B-22·B-25 여섯 건만 싣는다. B-18 은 계획 전체에서 plan:515 — 즉 **발견한 태스크(Task 1)** 안의 각주 한 줄로만 존재한다. 더구나 B-18 이 명시적으로 "Task 13에서 다음을 반드시 포함할 것" 이라며 건 체크박스 2건 중 첫째(존재하지 않는 cwd + 최상위 `\|\|` → 본문 0회 실행)는 Task 13 본문 Step 1~6 어디에도 없다. Step 2 의 필수 코퍼스 목록에도 없다.
- **실측 근거** $ grep -n '백로그\*\*:' plan \| sed -n '11p' → Task 13 줄: B-8·B-9·B-20·B-21·B-22·B-25 (B-18 없음) $ grep -n 'B-18' plan → `515:> 유닛으로는 증명할 수 없다 — [B-18](../backlog.md)로 추적한다.` (Task 1 구간 162~529 내부) — 유일한 히트 $ sed -n '4470,4545p' plan → Step 2 코퍼스: "a'b'c", "'", "''", "$(id)", … "-rf", "" — `cd` 실패 / `\|\|` 결합 케이스 0건. CDPATH(B-21)도 본문에 0건. 백로그:279 "- [ ] `cwd` 가 존재하지 않는 디렉터리 + `script` 가 최상위 `\|\|` 를 가질 때 **본문 0회 실행**"
- **귀결** B-18 의 첫 체크박스는 **라운드7 치명 1** (`cd … && script` 의 최상위 `\|\|` 결합으로 chdir 실패해도 본문이 실행됨)의 유일한 통합 회귀 가드다. 백로그가 직접 "shellSplit 은 `&&` 를 평범한 단어로 취급해 이 결함을 구조적으로 잡을 수 없었고, 실제 `sh` 에 먹여 보고서야 확인됐다" 고 적었다. Task 13 을 여는 사람은 역포인터 줄과 Step 만 읽으므로 이 케이스를 넣지 않고 닫는다 — 그러면 이 프로젝트의 첫 치명에 대한 통합 회귀 가드가 A단계에 존재하지 않은 채 완료 게이트를 통과한다.
- **수정** Task 13 의 `> **백로그**:` 줄에 B-18 을 추가하고, Step 2 코퍼스 아래에 별도 항목으로 두 케이스를 명시한다(`cwd=/no/such/dir` + `script='false \|\| echo RAN'` → stdout 에 RAN 부재 · CDPATH 설정 상태의 상대 cwd). B-21 도 역포인터만 있고 본문이 없으므로 같은 자리에서 함께 배선한다(TR-2 와 동일 클래스).
- **반증 결과** 반박 3회 시도, 전부 실패. 증거는 그대로 재현된다. (1) 사실관계 재현 — 전부 일치. - plan:4438 (Task 13 역포인터 줄) 은 B-8·B-9·B-20·B-21·B-22·B-25 여섯 건만 싣는다. B-18 없음. - 저장소 전체에서 계획 안의 B-18 히트는 plan:515 단 하나이며, `## Task 1`(162) ~ `## Task 2`(530) 구간 내부 = 발견 태스크 각주. Task 1 Step 6 은 이미 `[x]` 로 닫혀 있어 아무도 다시 읽지 않는다. - Task 13 본문(4436~4560) Step 1~6 에 `CDPATH` 0회, chdir 실패 / 최상위 `\|\|` 결합 케이스 0회. Step 2 필수 코퍼스는 인용 경계 문자열만 열거하고 `cd` 실패 축이 없다. (2) "정당한 예외 아닌가" — 실패. backlog.md:30~36 의 역포인터 규칙은 예외를 9건으로 명시 화이트리스트한다(B-13·B-14·B-16·B-28·B-30·B-40·B-15·B-17·B-44). B-18 은 없고, 소유자는 `PLANNED · Task 13 (T1)` 로 명백한 A단계다. (3) "다른 항목이 대신 커버하지 않나" — 실패. 44개 항목 전수 스크립트로 확인한 결과, 소유 태스크 줄에 링크가 없는 A단계 PLANNED/OPEN 은 B-18 이 유일하다(B-36 은 헤더 소유자 라벨 `Task

#### TR-5 · HID-6 — 본문 없는 발견 ID 가, 그 금지 규칙을 만든 리뷰 파일 안에 있다

중대→**경미** · 영향 72→**34** · 반증판정 **PARTIAL** · 백로그 `신규`

- **위치** docs/superpowers/reviews/2026-08-12-crosscheck-consistency-leak-concealment.md:220
- **문서/코드의 주장** B-44(HID-1)가 확립한 규칙: "**리뷰 파일에 등장하는 발견 ID 중 본문 설명이 없는 것이 있으면 실패.** ID 를 인용할 자격은 그 자리에 본문이 있을 때만 생긴다." 그리고 crosscheck 파일 §10 은 "자기 수정이 같은 클래스를 재도입" 을 5회로 집계하며 이번에 다 잡았다고 적는다.
- **실제** 바로 그 파일 §7 이 "HID-1/2/3/5/**6** 은 판정자가 직접 재확인했지만 심각도는 단일 관찰자 산정이다" 라고 쓴다. **HID-6 은 저장소 전체에서 이 한 번만 등장한다** — 본문도, 백로그 항목도, 다른 리뷰의 인용도 없다. HID-1 이 진단한 형태("저자만 아는 발견") 그대로이며, 진단문과 같은 파일 안에 있다. §10 의 재도입 집계는 5회가 아니라 6회여야 한다.
- **실측 근거** $ node — 저장소 전 .md/.ts/.json 에서 /\b(ACC\|VAL\|C1\|HID\|LEAK\|WIRE\|HARN)-\d+\b/ 전수 스캔: HID-1 total=4 · HID-2 total=3 · HID-3 total=4 · HID-4 total=3 · HID-5 total=3 · **HID-6 → 정규식 미검출**(`HID-1/2/3/5/6` 표기라 토큰이 안 잡힌다) $ grep -rn 'HID-' crosscheck.md → 9개 줄. HID-6 을 설명하는 절 없음(§3 은 HID-3·HID-2·HID-1 세 절뿐, §5 표는 HID-3·HID-2·HID-5). $ grep -rn 'HID-6' docs/ packages/ → 히트 0건 (슬래시 표기 때문에 문자열로도 안 잡힌다 = 검색으로 영원히 못 찾는다)
- **귀결** HID-6 이 무엇인지는 저자만 안다. 은닉성 축은 이 파일 스스로 "반박 패스를 못 받았다" 고 적은 유일한 축이므로, 미검증 발견이 이름만 남고 사라진 것이다. 표기가 `HID-1/2/3/5/6` 이라 grep 으로도 안 잡히므로 B-28/B-44 가 계획한 기계 게이트(ID 정규식 스캔)조차 이것을 못 본다 — 게이트를 만들어도 이 개체는 통과한다.
- **수정** HID-6 의 본문을 복원해 그 파일 §3 에 넣거나, 복원 불가면 "HID-6: 본문 소실, 재검증 필요" 를 명시하고 백로그 항목으로 승격한다. 그리고 B-28 게이트의 ID 스캔 정규식을 `(HID\|ACC\|VAL\|C1\|LEAK\|WIRE\|HARN)-\d+` 뿐 아니라 `HID-\d+(?:/\d+)*` 같은 축약 나열 표기까지 잡도록 명세에 적어라 — 이 저장소는 이미 축약 표기로 한 건을 숨겼다.
- **반증 결과** 기계적 사실은 전부 재현됐다. `docs/superpowers/reviews/2026-08-12-crosscheck-consistency-leak-concealment.md:220` 은 `HID-1/2/3/5/6` 이라 쓰고, `grep -rn 'HID-6'` 는 저장소 전체 히트 0건이며(슬래시 압축 표기라 문자열로도 안 잡힌다), 그 파일의 정규식 가시 ID 토큰 집합에도 HID-6 은 없다(HID-1:3·HID-2:2·HID-3:2·HID-4:2·HID-5:2 만 존재). B-44 가 세운 규칙("리뷰 파일에 등장하는 발견 ID 중 본문 설명이 없는 것이 있으면 실패", backlog.md:720)의 문자 그대로의 위반이 그 규칙을 만든 파일 안에 있다는 것도 사실이다. 그러나 **핵심 서술("미검증 발견이 이름만 남고 사라졌다", "HID-6 이 무엇인지는 저자만 안다")은 반박된다.** HID-6 이라는 발견은 애초에 존재한 적이 없다 — 잃어버린 본문이 아니라 열거 오타다. 세 겹의 독립 증거가 은닉성 축 발견 수를 정확히 5로 고정한다: (1) §1 표 "은닉성 … 확정 5건(중대 3)", (2) 축별 합 17+10+5=32 = §0 "치명 0·중대 10·경미 22" 이고 중대 5+2+3=10 으로 완벽히 맞는다, (3) 커밋 a94b7e2 메시지가 독립적으로 "교차검증 32건 … 치명 0 · 중대 10 · 경미 22" 

### U14 — 누수·은닉·위생 축 (문서 규칙 vs 코드 실태)

**유닛 건강도 49/100.** 구현된 626줄 코드에는 실제로 열린 비밀 누수 경로가 없다 — forMessage 위생, 동결 인벤토리, tenantId 스키마, pathUnder 부팅 게이트는 전부 실측으로 제대로 작동한다. 점수를 끌어내린 것은 세 가지다. (1) **은닉 게이트가 클래스가 아니라 사례 하나만 막는다.** repo-hygiene.test.ts 는 NUL 만 보는데, `.gitattributes` 한 줄(`-diff`)로 NUL 없이 완전히 동일한 결과(디프 `Binary files … differ`, numstat `- -`)를 실측 재현했고, 그 파일은 확장자가 없어 스캐너의 열거 대상조차 아니다. (2) **그 게이트를 도입한 커밋 자신이 리뷰 불가능했다** — a94b7e2 의 config.test.ts 는 `git show` 로 `- -`, `--text` 로 358줄 통째 재작성이며 3중 플래그를 써야 실제 1줄이 보인다. 이 사실은 커밋 메시지·HID-3 기록 어디에도 없다. (3) **B-33 이 고른 처리 방향이 그 자체로 누수다** — `argvCanonical + envKeys + wireHash` 는 무염 오프라인 확인 오라클이고, 사전 15만 건으로 673ms 만에 비밀을 복원했다. 그리고 그것을 잠근다는 Task 9 RED 테스트는 그 안을 그대로 구현해도 초록이다(오라클 공모). 저장소의 규율(불변조건·역포인터·메타테스트)은 강하지만, 그 규율이 겨눈 클래스의 **나머지 절반**이 매번 열려 있다.

#### LK-1 · `.gitattributes` 한 줄이면 NUL 없이 HID-3 와 동일한 디프 실명을 만든다 — 위생 게이트가 사례만 막고 클래스를 안 막는다

중대→**중대** · 영향 78→**74** · 반증판정 **CONFIRMED** · 백로그 `신규`

- **위치** packages/core/test/repo-hygiene.test.ts:33-45 (SKIP_DIRS·TEXT_EXT·walk), 저장소 루트 (.gitattributes 부재)
- **문서/코드의 주장** repo-hygiene.test.ts 의 JSDoc 은 이 테스트의 목적을 "NUL 이 한 바이트라도 들어간 파일은 **적대적 디프 검토(GOVERNANCE §7)와 grep 게이트 양쪽의 사각지대**가 된다" 를 막는 것이라고 규정한다. 교차검증 문서도 HID-3 의 처리를 "repo-hygiene.test.ts 신설(전 저장소 텍스트 파일 스캔 + 공허성 전제 + 탐지기 자기검사 3건)" 이라 적어 클래스가 닫힌 것처럼 기록했다.
- **실제** 막힌 것은 "NUL 로 바이너리 판정을 유발하는 경로" 하나뿐이다. git 은 `.gitattributes` 의 `-diff` 속성으로도 정확히 같은 결과를 낸다 — NUL 0바이트로. 게다가 `.gitattributes` 는 확장자가 없어 `TEXT_EXT` 필터에 걸리지 않으므로 **스캐너가 그 파일을 읽지조차 않는다**. 현재 저장소에 `.gitattributes` 가 없는데, 그 부재를 확인하는 테스트도 없다. 즉 공격자(또는 미래의 자신)가 한 줄을 추가하면 HID-3 가 그대로 부활하고 359개 테스트는 전부 초록이다.
- **실측 근거** 임시 저장소에서 실측 재현 (스크래치패드/gtest): $ git init -q . && printf 'export const SECRET = 1\n' > a.ts && git add -A && git commit -qm init $ printf 'a.ts -diff\n' > .gitattributes && git add -A && git commit -qm attrs $ printf 'export const BACKDOOR = 999\n' >> a.ts $ git diff diff --git a/a.ts b/a.ts index 796e08f..bd5c8d8 100644 Binary files a/a.ts and b/a.ts differ ← 백도어 추가가 안 보인다 $ git diff --numstat - - a.ts ← HID-3 와 글자 그대로 동일한 출력 스캐너 열거 범위 실측 (walk() 로직 재현): $ node -e "...walk('.')..." walk() scans: 46 files tracked count: 48 tracked but NOT scanned: [ '.dockerignore', '.gitignore' ] ← 확장자 없음 → .gitattributes 도 동일 현재 부재 확인: $ ls -la .gitattributes ls: cannot access '.gitattributes': No such file or directory $ git ls-files --eol \| head -1 i/lf w/crlf attr/ .dockerignore ← attr/ 칸이 비어 있음 = 속성 미적용
- **귀결** GOVERNANCE §7 의 적대적 디프 검토가 이 저장소의 유일한 코드 승인 게이트인데, 그것을 우회하는 방법이 두 번째로 열려 있다. 첫 번째(NUL)는 실제로 발동해 **부팅 게이트 pathUnderIssue 를 잠그는 테스트 파일**을 통째로 숨겼다. `-diff` 는 그보다 우회가 쉽다 — 리터럴 NUL 은 편집 도구가 우연히 만들지만 `.gitattributes` 는 "줄바꿈 정규화하려고 추가했다" 는 완벽하게 정당한 커버스토리를 갖는다. 실제로 이 저장소는 작업 트리 CRLF/LF 혼재 때문에 누군가 `.gitattributes` 를 추가할 동기가 이미 있다.
- **수정** repo-hygiene.test.ts 에 두 검사를 더한다. (1) **열거를 확장자가 아니라 `git ls-files` 로 바꾼다** — 그러면 `.gitignore`·`.dockerignore`·`.gitattributes`·미래의 Dockerfile 이 자동으로 들어오고, "텍스트 확장자만 본다" 는 예외 목록을 유지할 필요가 없어진다. (2) **`git check-attr -a --cached $(git ls-files)` 로 어떤 추적 파일에도 `diff: unset`·`binary`·`filter` 가 걸려 있지 않음을 단언한다.** 속성 파일 자체를 금지하는 것보다 이쪽이 낫다 — `.gitattributes` 는 `eol=lf` 같은 정당한 용도가 있고, 막아야 할 것은 **디프를 지우는 속성**이다. 겸사겸사 `text=auto eol=lf` 를 명시해 두면 LK-2 의 재발 조건도 함께 없어진다.
- **반증 결과** 반박에 실패했다. 핵심 메커니즘은 스크래치 저장소에서 글자 그대로 재현됐고, 이를 막는 기존 방어가 저장소 어디에도 없다. [1] 재현 (scratchpad/gtest2, git init → a.ts 커밋 → `.gitattributes`에 `a.ts -diff` 커밋 → 백도어 추가): $ git diff diff --git a/a.ts b/a.ts index 796e08f..bd5c8d8 100644 Binary files a/a.ts and b/a.ts differ $ git diff --numstat - - a.ts $ git commit -qm sneaky && git show --stat HEAD a.ts \| Bin 24 -> 52 bytes 1 file changed, 0 insertions(+), 0 deletions(-) → HID-3(`git show --numstat 914b110 → - -`)와 출력이 동일. NUL 0바이트. [2] 스캐너 사각 재현 (walk() 로직을 저장소 루트에서 그대로 실행): walk scans: 46 / tracked: 48 / tracked but NOT scanned: [ '.dockerignore', '.gitignore' ] path.extname('.gitattributes') === "" → TEXT_EXT 필터 불통과. 주장대로 열거조차 안 된다. [3] 현재 부재 및

#### LK-2 · HID-3 를 고친 커밋 a94b7e2 자신의 디프가 리뷰 불가능하다 — 게이트 도입 커밋이 게이트를 통과 못 했고 아무도 기록하지 않았다

중대→**중대** · 영향 72→**68** · 반증판정 **CONFIRMED** · 백로그 `신규`

- **위치** 커밋 a94b7e2 → packages/core/test/config.test.ts, docs/superpowers/reviews/2026-08-12-crosscheck-consistency-leak-concealment.md:76-93 (HID-3 절)
- **문서/코드의 주장** a94b7e2 커밋 메시지: "config.test.ts 150행의 리터럴 NUL 제거 — git 이 파일을 바이너리로 판정해 커밋 914b110(부팅 게이트 pathUnderIssue 를 잠그는 테스트)의 디프가 통째로 안 보였다." HID-3 기록도 **914b110 의 디프가 안 보였다**는 과거형으로만 적고, 처리를 "이스케이프로 교체 + repo-hygiene.test.ts 신설" 로 닫는다. 두 문서 모두 이 문제가 914b110 에 국한된 것처럼 서술한다.
- **실제** **제거 커밋 자신의 디프도 안 보인다.** git 은 사전상(pre-image)이 바이너리면 디프 전체를 바이너리로 렌더하므로 `git show --numstat a94b7e2` 는 config.test.ts 를 여전히 `- -` 로 찍는다. 더 나쁜 것은 그 다음이다 — NUL 이 사라지자 git 이 파일을 텍스트로 재판정하면서 `core.autocrlf=true` 가 되살아나 blob 이 CRLF→LF 로 정규화됐고, 그래서 `--text` 를 강제해도 **358줄 삭제 + 358줄 추가**(파일 전체 재작성)로 나온다. 실제 변경 1줄을 보려면 `--text --ignore-cr-at-eol` 3중 플래그를 알고 있어야 한다. 즉 "NUL 사각지대를 닫는다" 는 커밋에서 **부팅 게이트를 잠그는 테스트 파일에 무엇이 들어갔는지 아무도 검토할 수 없었다.** 이 사실이 커밋 메시지·HID-3 기록·백로그 어디에도 없다.
- **실측 근거** $ git show --numstat --format='' a94b7e2 \| grep config.test - - packages/core/test/config.test.ts ← 제거 커밋도 여전히 바이너리 $ git diff --text 914b110 a94b7e2 -- packages/core/test/config.test.ts \| head -6 @@ -1,358 +1,358 @@ -import { describe, expect, it } from 'vitest'^M ← 사전상은 CRLF blob -import { canonicalJson, configPath, epochOf, parseConfig } ...^M (358줄 전부 - , 358줄 전부 +) $ git diff --text --ignore-cr-at-eol --numstat 914b110 a94b7e2 -- .../config.test.ts - - packages/core/test/config.test.ts ← numstat 은 3중 플래그로도 바이너리 $ git diff --text --ignore-cr-at-eol 914b110 a94b7e2 -- .../config.test.ts @@ -147,7 +147,7 @@ - expect(() => withPathUnder('/var/log^@x')).toThrow(SentinelError)^M + expect(() => withPathUnder('/var/log`U+0000`x')).toThrow(SentinelError) ← 실제 변경은 이 1줄뿐 인과 확인 (NUL 이 autocrlf 를 무력화했다): $ git config core.autocrlf → true $ git ls-files --eol \| grep -c 'i/lf' → 48 (현재는 전부 LF blob) 91
- **귀결** 이 저장소의 승인 모델은 GOVERNANCE §7 적대적 디프 검토 하나에 걸려 있다. 그 게이트가 **가장 필요한 순간**(사각지대를 고치는 커밋, 그것도 보안 부팅 게이트 테스트 파일)에 작동하지 않았고, 저장소는 그것을 모른 채 HID-3 를 닫았다. 실질 피해는 지금은 없다(강제 디프로 확인했을 때 실제 변경은 1줄이 맞다 — 커밋 메시지는 정직했다). 문제는 **그것을 확인한 사람이 이번 검증 전까지 없었다**는 것이고, 같은 상황이 재발하면(LK-1 의 `-diff` 경로 포함) 똑같이 통과한다. 그리고 이 패턴은 일반적이다: 바이너리→텍스트 전이는 항상 전체 재작성 디프를 만들므로, **NUL 을 넣었다가 빼는 것 자체가 임의 변경을 숨기는 2단계 기법**이다.
- **수정** HID-3 기록과 a94b7e2 의 후속 노트에 "제거 커밋의 디프도 검토 불가였으며, 실제 변경이 1줄임은 `git diff --text --ignore-cr-at-eol` 로 사후 확인했다" 를 적는다 — 이 저장소가 반복해서 하는 "닫았다고 적었지만 절반만 닫힘" 을 막는 유일한 수단이 그 기록이다. 구조적으로는 LK-1 의 수정(열거를 `git ls-files` 로, `check-attr` 단언 추가)에 **`.gitattributes` 에 `* text=auto eol=lf` 를 명시**하는 것을 붙인다. blob 이 항상 LF 로 고정되면 텍스트↔바이너리 전이가 전체 재작성 디프를 만드는 경로가 사라진다. 그리고 GOVERNANCE §7 에 "numstat 이 `- -` 인 파일이 하나라도 있으면 그 커밋은 검토된 것이 아니다" 를 한 줄 넣는다.
- **반증 결과** 반박에 실패했다. 제시된 세 증거 블록이 모두 그대로 재현됐고, 핵심 주장은 오히려 **과소 서술**돼 있었다. [1] 재현 (전부 일치) - `git show --numstat --format='' a94b7e2 \| grep config.test` → `- - packages/core/test/config.test.ts`. 제거 커밋 자신이 여전히 바이너리로 렌더된다. - 발견이 놓친 더 나쁜 사실: `git show a94b7e2 -- packages/core/test/config.test.ts` 의 **전체 출력이 3줄**이고 그 마지막 줄이 `Binary files a/... and b/... differ` 다. numstat 뿐 아니라 **기본 디프 뷰 자체가 내용 0줄**이다. 적대적 디프 검토자가 표준 명령으로 보는 것은 "숫자가 안 나온다"가 아니라 "아무것도 안 나온다"이다. - `git diff --text 914b110 a94b7e2` → `@@ -1,358 +1,358 @@` 전체 재작성 (721줄 출력). - `git diff --text --ignore-cr-at-eol` → 13줄, 실제 변경은 147행 1줄뿐. 커밋 메시지는 정직했다. - `--text --ignore-cr-at-eol --numstat` → 여전히 `- -`. 3중 플래그로도 numstat 은 바이너리. [2] 인과(NUL 이 auto

#### LK-3 · B-33 이 고른 처리 방향(`argvCanonical + envKeys + wireHash`)이 그 자체로 비밀 확인 오라클이다 — 673ms 에 사전공격 복원 성공

중대→**경미** · 영향 85→**38** · 반증판정 **PARTIAL** · 백로그 `B-33 (등재돼 있으나 처방이 결함 — 등재 내용 정정 필요)`

- **위치** docs/superpowers/backlog.md:596-601 (B-33 처리 방향), docs/superpowers/plans/2026-08-10-sentinel-ssh-phase-a.md:3206-3231 (수정 방향 + RED 테스트), packages/core/src/wire/assemble.ts:8-10,134 (sha256 정의)
- **문서/코드의 주장** B-33 은 처리 방향을 "감사·승인이 `wire.text` 원문 대신 **`argvCanonical` + `envKeys`(값 없이 키만) + `wireHash`** 를 받게 한다" 로 잡고, **"불변조건 8(정책·감사·grant 가 본 것 = ssh2.exec 로 가는 것)은 `wireHash` 로 유지된다"** 고 단언한다. 계획 3210행도 "어느 쪽이든 불변조건 8은 `wireHash` 로 유지된다" 로 같은 말을 반복한다. 비용은 어디에도 적혀 있지 않다.
- **실제** `wireHash = sha256("exec\0" + wire.text)` 이고 **염(salt)도 키도 없다.** 제안된 레코드는 `argvCanonical` 과 `envKeys` 를 그대로 실어 주므로, 감사 로그를 읽는 사람은 wire.text 의 **템플릿 전체를 알고 미지수는 env 값 하나뿐**이 된다. `assemble` 은 결정적이고 공개 소스이므로 후보를 재조립해 해시만 대조하면 된다. 실측으로 복원했다. 즉 이 안은 평문을 **오프라인 확인 오라클로 바꿀 뿐**이고, 비밀이 사람이 고른 저엔트로피 값(비밀번호·토큰 접두)이면 사실상 평문과 같다. 그리고 `wireHash` 는 감사 로그에만 있는 것이 아니다 — 스펙 §6-5 `structuredContent` 12필드와 §7-3 출력 봉투 `cmd="sha256:…"` 로 **모델 컨텍스트까지 매 호출 나간다.**
- **실측 근거** $ node --input-type=module -e "import { assemble } from './packages/core/dist/wire/assemble.js'; ..." wire.text = PGPASSWORD='hunter2' 'psql' '-c' 'select 1' op.hash = sha256:466a0c7f3df3014b5d191b15c4c5d6f5b97de42142998669651897174a192a8d 제안된 레코드 = {"argvCanonical":["psql","-c","select 1"], "envKeys":["PGPASSWORD"], "wireHash":"sha256:466a0c7f…"} 평문 잔존? false ← B-33 의 RED 테스트는 여기서 초록이 된다 공격 (레코드만 입력, 후보 재조립 후 해시 대조): 사전공격 복원 = hunter2 시도수까지 소요 ms = 673 ← 150,001 후보 / 673ms ≈ 223k/s, 단일 코어 모델 컨텍스트 노출 확인: $ sed -n '/6-5/,/6-6/p' docs/.../slice1-design.md \| grep wireHash wireHash: string ← structuredContent 전 원격 툴 공통 필드 $ grep -n 'cmd=' docs/.../phase-a.md 3676: `<untrusted-output host="${opts.hostId}" cmd="${opts.wireHash}" taint="${opts.taintId}" `
- **귀결** 감사 로그의 존재 이유는 "**무엇이 실행됐는지**를 비밀을 보지 않고 검토할 수 있게 하는 것" 이다 — B-33 이 레퍼런스 결함 M3 를 인용하며 세운 목표가 정확히 그것이다. 제안된 안은 검토자에게 **비밀의 검증기**를 쥐어 준다. append-only 영구 매체이므로 회수 경로가 없고(B-33 자신이 지적한 성질), 오라클은 로그가 사는 한 유효하다. 그리고 이것은 "구현하면 결함" 이 아니라 **"백로그가 이미 결함을 처방으로 고정해 두었다"** 는 더 나쁜 형태다 — 이 저장소가 5축감사 M-4 와 라운드7 에서 두 번 겪은 사건과 같은 클래스다.
- **수정** 두 가지를 백로그 B-33 본문에 못 박는다. (1) **감사·승인·봉투에 나가는 식별자는 `wire.text` 가 아니라 `env` 값을 제외한 것에서 파생시킨다** — 예: `sha256(sourceKind \0 cdPrefix + quoteArgv(argv))` 를 공개 식별자로 쓰고, `env` 값을 포함한 전체 해시는 grant 바인딩 전용으로 **메모리에만** 둔다(Grant HMAC 키가 이미 메모리 전용·프로세스 랜덤이라 같은 등급이다). 이러면 불변조건 8 은 grant 쪽에서 유지되고 로그는 오라클이 되지 않는다. (2) 그래도 전체 해시를 남겨야 한다면 **프로세스 랜덤 키의 HMAC** 으로 바꾼다 — 재시작 시 과거 로그의 오라클성이 소멸한다. 그리고 계획 3210행의 "어느 쪽이든 불변조건 8은 wireHash 로 유지된다" 는 **비용 없이 유지된다는 뜻으로 읽히므로 삭제하거나 단서를 단다.**
- **반증 결과** 기술적 재현은 정확하다 — 654ms 에 hunter2 복원, 제안 레코드에 평문 0회. 그리고 salt/keyed 논의가 스펙·계획·백로그 어디에도 0회라는 점(실측)은 실재하는 미기록 갭이다. 그러나 발견의 **표적과 서술 세 가지가 틀렸다.** (1) "백로그가 결함을 처방으로 고정해 두었다"는 문면상 반증된다. backlog.md:596 은 "**처리 방향(Task 9 착수 시 결정할 것, 지금 고정하지 않는다)**" 로 명시적으로 고정을 거부하고, 계획 3206-3209 는 "(a)/(b) **둘 중 하나를 고르고**" 로 열어 둔다. 계획 스니펫이 치명 버그를 고정했던 5축감사 M-4·라운드7 과 **같은 클래스가 아니다** — 고정된 것이 없다. (2) **표적 오지정.** 오라클은 `argvCanonical + envKeys` 라는 *선택*의 성질이 아니라 **염 없는 `wireHash` 자체**의 성질이다. `assemble.ts:134` 의 `sha256("exec\0"+text)` 는 **이미 출하된 코드**이고, 대안 (b)(`redactedText` + `wireHash`)도 동일한 오라클을 갖는다 — `redactedText` 는 `argvCanonical` 보다 템플릿을 **더 정확히** 준다. 즉 (a) 를 결함으로 지목하는 것은 잘못이며, (a) 를 (b) 로 바꿔도 아무것도 해결되지 않는다. (3) "

#### LK-4 · B-33 의 RED 테스트가 오라클 공모다 — 처방안 (a)·(b)를 그대로 구현해도, 심지어 아무 싱크도 안 고쳐도 초록이 될 수 있다

중대→**중대** · 영향 74→**68** · 반증판정 **PARTIAL** · 백로그 `B-33 (소유 태스크 집합 불완전 + 검증 테스트 계층 오류)`

- **위치** docs/superpowers/plans/2026-08-10-sentinel-ssh-phase-a.md:3213-3238 (B-33 RED 테스트), :3708 (Task 11 백로그 포인터), :4066-4073·4104-4110·4128 (실제 세 호출 지점)
- **문서/코드의 주장** 계획은 이 테스트를 "**이 태스크의 핵심 결함이다. 이 테스트가 RED 인 채로 태스크를 닫지 마라**" 로 규정하고, B-33 체크박스 두 개(Task 6 승인화면 · Task 9 감사레코드)로 완료를 판정한다. 백로그는 검증 문구를 "테스트: `env` 에 넣은 값이 로그 전체에 0회" 로 적었다.
- **실제** 테스트는 **`sink.append()` 에 레코드를 직접 만들어 넣고** `JSON.stringify(r)).not.toContain('hunter2')` 만 본다. 즉 검사 대상이 **싱크(Task 9)** 인데 처방 (a)·(b)는 둘 다 **호출자(pipeline.ts, Task 11)** 를 고치는 안이다. 세 결과가 전부 초록이다: ① (a) 를 구현 → 초록이지만 LK-3 오라클이 남는다, ② 싱크 안에서 `wireText` 키를 통째로 지우는 3안 → 초록이지만 승인 화면·taint 는 그대로 열려 있다, ③ 아무것도 안 고치고 `redact` 를 문자열 인지로 바꿔 `PGPASSWORD='…'` 패턴만 마스킹 → 초록. 결정적으로 **Task 11 의 `> **백로그**:` 줄(3708)에는 B-33 이 없다** — B-2·B-35·B-29·B-38 뿐이다. 그런데 세 싱크의 호출 지점은 전부 Task 11 의 `pipeline.ts` 다. 이 저장소 자신의 역포인터 규칙 — "태스크를 여는 사람은 백로그를 읽지 않으므로, 링크가 없으면 그 항목은 존재하지 않는 것과 같다" — 이 B-33 에 대해 깨져 있다.
- **실측 근거** $ grep -n '^> \*\*백로그\*\*' docs/.../phase-a.md 1965: Task 6 → B-5 · B-39 · **B-33** · B-42 3039: Task 9 → B-3 · **B-33** · B-27 3708: Task 11 → B-2 · B-35 · B-29 · B-38 ← B-33 없음 $ grep -n 'op.wire.text' docs/.../phase-a.md (전부 Task 11 pipeline.ts 안) 4072: wireText: op.wire.text, ← approver.request (⚠ B-33 주석 있음) 4110: wireText: op.wire.text, ← audit.begin (⚠ B-33 주석 있음) 4128: const taintRef = deps.taint.next(`${host.config.id}$ ${op.wire.text}`) ← taint source (**B-33 주석 없음**) 계획 4126-4128 의 실제 주석 전문: // 7. taint — 잘린 바이트에 대해 발급한다. // provenance source 는 **실행한 명령**이다. 어떤 파일이 읽혔는지는 서버가 알 수 없다 같은 파일 4066·4104 행에는 "⚠ B-33 싱크 ①/②" 경고가 있는데 4128 행에만 없다. 테스트 본문 (3230-3231): expect(JSON.stringify(r)).not.toContain('hunter2') → sink 내부만 검사. pipeline 이 무엇을 넘기는지는 이 테스트의 관측 밖.
- **귀결** B-33 은 이 저장소가 "레퍼런스 결함 M3 와 같은 클래스" 라 부르고 Grok 라운드17 이 최우선으로 지목한 항목이다. 그것을 잠근다는 유일한 테스트가 **잘못된 계층에 있어서**, Task 6·9 를 성실히 닫고 체크박스 두 개를 모두 체크해도 Task 11 의 4128행은 손대지 않은 채 남는다. 그리고 Task 11 을 여는 사람은 포인터가 없어 B-33 의 존재를 모른다. 이 저장소가 문서화한 증발 경로("리뷰 파일에 적어 둔 것과 같은 증발 경로")를 **가장 중요한 항목이 그대로 타고 있다.**
- **수정** 세 가지. (1) **Task 11 의 백로그 포인터 줄에 B-33 을 추가한다** — 실제 소유자가 거기다. B-33 의 헤더도 `Task 6 · Task 9` → `Task 6 · Task 9 · Task 11` 로 고친다. (2) **RED 테스트를 pipeline 계층으로 옮긴다** — `runPipeline` 을 페이크 approver·감사싱크·taint 로 돌린 뒤 **세 수집물 전체**(approver 가 받은 인자 + 감사 JSONL 전문 + `taint.recent(3)` 결과)를 이어 붙여 `not.toContain('hunter2')` 를 건다. 그래야 "로그 전체에 0회" 라는 백로그 문구가 실제로 검사되는 명제가 된다. (3) 4128행에 나머지 두 곳과 같은 `⚠ B-33 싱크 ③` 주석을 넣는다 — 주석이 두 곳에만 있는 현 상태가 "두 곳만 고치면 된다" 는 오독을 적극적으로 유도한다.
- **반증 결과** 핵심 주장은 실측으로 살아남았고, 오히려 제시된 것보다 강한 증거를 찾았다. 반면 열거된 "세 결과가 전부 초록" 중 ①은 실측 결과 빨강이다. **살아남은 것 (반박 실패).** (1) 세 증거 grep 전부 축자 재현. 3708행 Task 11 백로그 포인터에 B-33 없음(B-2·B-35·B-29·B-38뿐), 4065·4103행에 ⚠ B-33 주석 있고 4128행에는 없음. (2) **오라클 공모 실측 확인.** 계획 3290-3306의 `redact`, 3355-3364의 `build()`(`...redact(event)` 스프레드), 3213-3226의 테스트를 그대로 재구성해 돌렸다. 호출자를 **한 줄도 안 고치고** 싱크만 손대는 두 경로가 GREEN이다: ② `REDACT_KEYS`에 `'wiretext'` 한 단어 추가(테스트와 **같은 파일**의 1줄 변경), ③ `redact`를 문자열 인지 패턴 마스킹으로 변경. 둘 다 approver 페이로드·taint source는 평문 그대로다. (3) **계획 전체에서 비밀 픽스처를 쓰는 테스트는 이 하나뿐이다.** `grep -n 'hunter2\\|PGPASSWORD\\|AKIAfake'` → 3188·3190(detail 마스킹)·3200-3226(B-33) 외 0건. 승인 화면·taint를 비밀로 찌르는 테스트는 계획 어디에도 없다. B-33 체크박스 2개 중

---

## 2. 미반증 132건 — 요약표

> 아래는 **교차 확인되지 않은 1차 판정**이다. 등급·영향은 탐색 에이전트가 매긴 값이며
> 반증 단계를 거치지 않았다.

| ID | 유닛 | 등급 | 영향 | 주장 | 위치 | 백로그 |
|---|---|:--:|---:|---|---|---|
| G-1 | U01 | 중대 | 62 | §6 품질 게이트 4계층 전체에 집행자가 0이다 — 절 제목이 "자동 게이트 (CI)" 인데 자동인 것이 없다 | docs/superpowers/GOVERNANCE.md:135-160 (§6 표 · §6-1), :311 ( | B-30 (등재 정확 · 명시된 즉시 시정분 미이행) |
| G-2 | U01 | 중대 | 58 | §7-2 리뷰 산출물 규정이 B-28 진단 이후 재발했다 — 라운드 15·16 의 판정이 reviews/ 에 없다 | docs/superpowers/GOVERNANCE.md:211-220 (§7-2) · docs/superpo | B-28 (등재 정확 · 진단 후 재발 — 등재만으로 막히지 않음이 실증 |
| G-3 | U01 | 중대 | 55 | 백로그가 스스로 세운 역포인터 규칙을 지금 3건 위반한다 — 그중 B-18 은 라운드7 치명의 회귀 가드를 들고 있다 | docs/superpowers/backlog.md:30-36 (역포인터 규칙) · :266-283 (B-18 | 신규 (B-16 이 명세한 게이트의 입력 데이터가 이미 오염된 상태 ·  |
| G-4 | U01 | 경미 | 38 | §11 "측정" 절의 지표 4종 전부에 계산 기제가 없다 — 절 제목이 "측정 가능한 것만" 인데 측정된 것이 0이다 | docs/superpowers/GOVERNANCE.md:320-332 (§11 지표 표) | 신규 |
| G-5 | U01 | 경미 | 42 | §11 필수 코퍼스(분모 26칸)가 어떤 기계 산출물과도 묶여 있지 않고, 유일한 코퍼스 잠금 테스트는 자기 보증을 과장한다 | docs/superpowers/GOVERNANCE.md:334-343 (§11 필수 코퍼스) · packag | 신규 |
| G-6 | U01 | 경미 | 34 | §7-4 의 "3라운드 넘기면 재탕" 조항이 이 저장소 자신의 기록으로 반증된다 — 따랐다면 실제 결함 4건을 놓쳤다 | docs/superpowers/GOVERNANCE.md:237-244 (§7-4) | 신규 |
| G-7 | U01 | 경미 | 40 | §3 RED 규율이 "태스크" 에만 걸려 있어 적대 라운드의 치명 수정 커밋이 조항 밖이다 — 실측 6/14 | docs/superpowers/GOVERNANCE.md:49-64 (§3) · :107-114 (§5-2 D | 신규 |
| G-8 | U01 | 경미 | 33 | §6-1 이 CI 게이트로 나열한 test:integration 이 --passWithNoTests 로 공허 통과한다 — 저장소가 다른 곳에서는 금지하는 형태다 | docs/superpowers/GOVERNANCE.md:144-152 (§6-1) · :120 (§5-3)  | 신규 (B-22 와 인접하나 별개 — B-22 는 tsconfig 범위, |
| G-10 | U01 | 경미 | 32 | 치명 반박 통제가 §7-3 과 R15 로 이원화돼 있고, 집행 지점인 §7-3 쪽이 비어 있다 (B-13 재확인) | docs/superpowers/GOVERNANCE.md:222-236 (§7-3) · :237-241 (§7 | B-13 (등재 정확 · 미이행 · 다만 R15 에 통제 중복이 있다는  |
| G-9 | U01 | 경미 | 22 | 단일 진실원 문서가 자기 상태를 잘못 주장한다 — 헤더 갱신일과 §9 로드맵이 스테일 | docs/superpowers/GOVERNANCE.md:6 (헤더) · :282 (§9 로드맵 1-A 행) | 신규 |
| G-11 | U01 | 경미 | 28 | HID-3 가 소스에서 닫은 NUL 사각지대가 테스트 출력에는 그대로 남아 있다 — 이 감사 중에 실제로 걸렸다 | packages/core/test/inventory.test.ts:105 · packages/core/tes | 신규 |
| BL-01 | U02 | 중대 | 68 | B-18 이 소유 태스크(Task 13)의 역포인터 줄에 없다 — 예외 목록에도 없는 살아 있는 PLANNED 항목 | docs/superpowers/backlog.md:266 (B-18) · docs/superpowers/pl | 신규 (B-18 자체는 등재돼 있으나 역포인터 누락은 미등재) |
| BL-02 | U02 | 중대 | 62 | 역포인터 예외 목록 "9건" 이 부정확 — 실제로는 12건이 포인터가 없고 3건이 정당화되지 않았다 | docs/superpowers/backlog.md:34-36 | 신규 |
| BL-03 | U02 | 중대 | 58 | B-36 은 소유 태스크와 상태가 둘 다 틀렸다 — 처리의 절반이 등재한 그 커밋에서 이미 착지했다 | docs/superpowers/backlog.md:624-635 (B-36) · plans/…phase-a. | 신규 |
| BL-04 | U02 | 중대 | 55 | B-16 게이트 명세가 잔여 작업을 진 `DONE` 3건과 전제조건을 진 `DEFERRED` 1건을 구조적으로 못 본다 | docs/superpowers/backlog.md:482-488 (B-16) · :142-168 (B-6)  | B-16 (등재 내용이 불완전 — 명세 자체의 결함) |
| BL-05 | U02 | 경미 | 30 | DONE 8건 중 7건이 범례가 요구하는 커밋 해시를 기록하지 않았다 | docs/superpowers/backlog.md:52 (범례) · :190 :201 :248 :348 :3 | 신규 |
| BL-06 | U02 | 경미 | 38 | B-35 의 판별 근거 "계획 전체에 세 식별자가 0회" 가 거짓이 됐고, 그 문장이 계획 본문 안에서 자기부정하고 있다 | docs/superpowers/backlog.md:615-622 (B-35) · plans/…phase-a. | B-35 (등재 내용이 실제 상태와 불일치) |
| BL-07 | U02 | 경미 | 26 | B-43 의 사실 주장 절반이 stale — "인터페이스 선언은 2인자다" 는 이미 3인자로 고쳐졌다 | docs/superpowers/backlog.md:695-701 (B-43) · plans/…phase-a. | B-43 (등재 내용 일부가 실제 상태와 불일치) |
| BL-08 | U02 | 경미 | 22 | B-34 가 `OPEN` 인데 범례 정의상 `PLANNED` 다 — 처리 방법과 소유 태스크가 이미 계획에 배선돼 있다 | docs/superpowers/backlog.md:49-50 (범례) · :603-613 (B-34) · p | B-34 (상태 등급 오류) |
| BL-09 | U02 | 경미 | 18 | B-13 이 두 곳에서 GOVERNANCE 섹션을 오참조한다 — 반박 처리 규칙은 §7-4 가 아니라 §7-3 이다 | docs/superpowers/backlog.md:226 · :479 · GOVERNANCE.md:222 ( | B-13 (등재 내용의 참조 오류) |
| BL-10 | U02 | 정보 | 20 | A단계 완료 게이트에 백로그 상태 확인 줄이 없고, "완료 게이트 전" 을 기한으로 선언한 B-13 이 그 게이트에 없다 | plans/…phase-a.md:4555-4568 (A단계 완료 게이트) · backlog.md:226 (B | 신규 |
| BL-11 | U02 | 정보 | 10 | 항목 배열 순서가 뒤섞이고 취소선 중복 헤딩 2개가 남아 있다 — 사람 탐색과 기계 파싱 양쪽의 함정 | docs/superpowers/backlog.md:386-498 (순서) · :367 :418 (취소선 헤딩 | 신규 |
| SP-01 | U03 | 중대 | 68 | §8 은 오류 코드를 하나도 담고 있지 않다 — `SentinelErrorCode` 18건 중 15건이 스펙 전문에 미등장 | 스펙 §8 (862-876행) ↔ packages/core/src/errors.ts:1-19 | 신규 |
| SP-02 | U03 | 중대 | 64 | §4-3 이 `env` 대입 접두의 키 순서를 규정하지 않는다 — 같은 Intent 가 구현마다 다른 `wireHash` 를 갖는다 | 스펙 §4-3 인코딩 표 228행 ↔ packages/core/src/wire/assemble.ts:113 | 신규 |
| SP-03 | U03 | 경미 | 46 | §6-5 가 epoch 공식에서 `canonicalJson` 을 정의 없이 호출한다 — 재현성이 계약인데 정의가 코드에만 있다 | 스펙 §6-5 746-747행 · §4-2 179행 ↔ packages/core/src/config/load | 신규 |
| SP-04 | U03 | 경미 | 44 | §6-5 의 nonce 폭(48비트)과 §7-3 예시(24비트)가 어긋난다 — 예시를 베끼면 엔트로피가 절반 | 스펙 §6-5 749행 ↔ §7-3 839, 841행 | 신규 |
| SP-05 | U03 | 경미 | 42 | §7-1 4단계의 `policyEpoch:3` 이 §6-5 의 sha256 정의와 타입부터 어긋난다 | 스펙 §7-1 791행 ↔ §6-5 746행 · §7-1 782행 | 신규 |
| SP-06 | U03 | 중대 | 58 | §6-5 상수표가 코드에 실재하는 경계 4종을 담지 않는다 — 그중 `argPattern` 200자는 운영자 규칙을 부팅에서 죽인다 | 스펙 §6-5 736-750행 · §6-2 스키마 504-533행 ↔ packages/core/src/con | 신규 |
| SP-07 | U03 | 경미 | 48 | 보안 상수 "4096바이트"의 측정 단위가 스펙 어디에도 없다 — `arg.length` 로 구현하면 ReDoS 유계화의 밑변이 3배 | 스펙 §6-2 가드2 624행 · §6-5 748행 · §8 867행 · §9-14 916행 · §10-1  | B-34 (같은 상수의 등급 갈림. 단위 미정의는 미등재 — 신규) |
| SP-08 | U03 | 경미 | 30 | D7 "코어 6툴" vs §3-1 "슬라이스 1 툴 (5개)" — 폐기된 `ssh_approve_host_key` 의 잔재 | 스펙 §2 D7 (57행) ↔ §3-1 (69-78행) · §5-3 (424-430행) | 신규 |
| SP-09 | U03 | 경미 | 45 | §7-2 의 grant 재생 방지 보증에 `timeoutMs` 제외가 명시돼 있지 않다 — `timeoutMs` 는 스펙 전체에 정의역이 없다 | 스펙 §7-2 831-833행 · §4-2 159-160행 · §6-5 736-750행 | B-24 (등재 내용 정확 — 다만 소유가 Task 12 스키마로 잡혀  |
| SP-10 | U03 | 경미 | 38 | B-32 의 착지(`argPattern` 조립 순서 계약)가 무관한 전역 가드 1(`..` 세그먼트)의 하위 항목으로 매몰돼 있다 | 스펙 §6-2 564-623행 (가드 1 항목 내부, 3칸 들여쓰기) | B-32 (계약은 |
| SP-11 | U03 | 경미 | 34 | §3-2 "지금 없는 능력" 목록의 sudo 가 §6-2 에서는 경고만 받는 auto-allow 가능 argv0 로 등재돼 있다 | 스펙 §3-2 (109-111행) ↔ §6-2 부팅 경고 목록 (640행) | 신규 |
| SP-12 | U03 | 정보 | 24 | §5-3 "착수 지도"에 `index.ts` 가 없는데 §10-1 은 `exports` 를 `"."` 하나로 봉인하라고 요구한다 | 스펙 §5-3 (409-434행) ↔ §10-1 (1026행) · packages/core/package.j | B-29 (매니페스트↔파일 부재는 등재됨. **§5-3 지도 누락은 미언 |
| SC-1 | U04 | 중대 | 62 | `Operation`·`WireCommand` 가 런타임 동결되지 않는다 — vet 이후 실행 바이트 교체가 Vetted 멤버십을 유지한 채 가능하다 | packages/core/src/wire/assemble.ts:127-135 (`function wire`) | 신규 |
| SC-2 | U04 | 중대 | 45 | 스펙 §5-5·§8 이 `resolve` 의 `shellFamily` 거부를 "이중 방어로 남긴다" 고 단언하지만 그 분기는 코드에 존재한 적이 없다 — 그 문장 | docs/superpowers/specs/2026-08-10-sentinel-ssh-slice1-design | 신규 |
| SC-3 | U04 | 중대 | 38 | B-34 등재 내용이 실제 상태와 어긋난다 — 지적한 §8 은 같은 커밋에서 이미 고쳐졌고, 실제로 남은 잔재(§10-1)는 아무도 가리키지 않는다 | docs/superpowers/backlog.md:603-614 (B-34, `OPEN`·Task 5) vs | B-34 |
| SC-4 | U04 | 경미 | 26 | 조용히 죽은 allowlist 규칙을 부팅에서 잡는 원칙이 `pathUnder` 한 종류에만 적용됐다 — `arg`·`argPattern`·`argv0` 은 NU | packages/core/src/config/schema.ts:27-42 (`pathUnderIssue`)  | 신규 |
| SC-5 | U04 | 경미 | 30 | B-12 가 `DONE`(배선은 Task 12)이라 단언하지만 Task 12 본문에 `checkStatePermissions` 가 0회 등장하고, 함수 자체도 ` | docs/superpowers/backlog.md:201 (B-12 `DONE`) · docs/superpo | B-12 (관련 B-11 · B-42) |
| SC-6 | U04 | 경미 | 14 | `checkStatePermissions` 가 `filePath` 를 이스케이프 없이 경고 메시지에 싣는다 — `forMessage` 위생 규칙의 세 번째 사이트 | packages/core/src/config/permissions.ts:41-44 · :55-59 | 신규 (관련 B-37 · B-39) |
| SC-7 | U04 | 정보 | 8 | 스키마가 스펙 §6-5 상수표에 없는 상한 세 개를 도입했다 — fail-closed 방향이지만 규범이 코드에만 있다 | packages/core/src/config/schema.ts:114 (`argPattern` max 200 | 신규 (관련 B-6 · B-42) |
| P1-02 | U05 | 중대 | 70 | 같은 블록의 `HOST_NOT_FOUND` 메시지가 모델 제어 문자열을 원문 그대로 싣는다 — 감사·stderr 위조가 되살아난다 | docs/superpowers/plans/2026-08-10-sentinel-ssh-phase-a.md:14 | 신규 |
| P1-04 | U05 | 중대 | 66 | Task 1 `quote.ts` 블록이 `assertWireEncodable` 를 만들지 않는데 Task 2 블록이 그것을 부른다 — 가장 자연스러운 수정이 sh | docs/superpowers/plans/2026-08-10-sentinel-ssh-phase-a.md:45 | 신규 |
| P1-05 | U05 | 중대 | 70 | 실물 테스트 파일 5개가 어느 태스크의 `Files:` 에도 없다 — 재실행하면 독립 오라클·C1 구조 가드·NUL 위생·오류코드 계약이 전부 증발한다 | docs/superpowers/plans/2026-08-10-sentinel-ssh-phase-a.md:17 | 신규 |
| P1-06 | U05 | 중대 | 58 | Task 2 의 두 ⚠ 중 하나는 불완전하고 하나는 사실이 아니다 — 경고의 존재가 나머지 블록을 "동기화됨"으로 오독하게 만든다 | docs/superpowers/plans/2026-08-10-sentinel-ssh-phase-a.md:75 | 신규 (5축감사 M-4 · 교차검증 C1-01 의 후속) |
| P1-07 | U05 | 경미 | 36 | Task 2 Step 3 `types.ts` 블록이 철회된 해시 계약(`sha256(wire.text)`)을 아직 서술한다 — M-4 의 잔여물 | docs/superpowers/plans/2026-08-10-sentinel-ssh-phase-a.md:73 | 신규 (M-4 잔여) |
| P1-08 | U05 | 경미 | 32 | 계획이 선언한 테스트 개수 9개 중 6개가 틀렸다 — 세는 단위도 태스크마다 다르다 | docs/superpowers/plans/2026-08-10-sentinel-ssh-phase-a.md:50 | 신규 |
| P1-09 | U05 | 경미 | 34 | Task 3 Step 1 테스트 블록이 이 프로젝트의 개발 플랫폼(Windows)에서 실제로 FAIL 한다 — 정정 주석이 알고도 블록을 안 고쳤다 | docs/superpowers/plans/2026-08-10-sentinel-ssh-phase-a.md:95 | 신규 |
| P1-10 | U05 | 경미 | 24 | Task 3 Step 4 블록이 `MAX_TIMEOUT_MS` 를 정의 없이 참조하고 `tenantId` 오류 메시지가 `'…'` 다 | docs/superpowers/plans/2026-08-10-sentinel-ssh-phase-a.md:10 | 신규 |
| P1-11 | U05 | 경미 | 26 | Task 1 Step 1 `package.json` 블록의 lint 스크립트가 `--max-warnings 0` 을 빠뜨려 "경고는 에러다" 전역 제약을 강제하지 | docs/superpowers/plans/2026-08-10-sentinel-ssh-phase-a.md:18 | 신규 |
| P1-12 | U05 | 정보 | 20 | 감사 도중 다른 유닛이 공유 워킹트리를 뮤테이트했다 — 이 저장소의 3축 검증 방법론 자체가 측정 오염 경로를 갖는다 | F:/DEVELOPMENT/SOURCE/CLAUDE/xzawedSentinel (working tree) · | 신규 |
| P2-02 | U06 | 중대 | 70 | Task 5 의 B-6 완화 두 가지가 본문에 **전혀** 없고, 그 자리에 사실과 다른 안심 주석이 들어간다 — 31바이트 인자로 정규식이 9초 걸린다(실측) | docs/superpowers/plans/2026-08-10-sentinel-ssh-phase-a.md:18 | B-6 · B-42 |
| P2-03 | U06 | 중대 | 66 | Task 7 신뢰저장소에 B-4(원자 교체)가 스니펫에 없고, `read()` 의 전방위 catch 가 `put()` 을 **전량 소실 연산**으로 만든다 | docs/superpowers/plans/2026-08-10-sentinel-ssh-phase-a.md:24 | B-4 (상태 |
| P2-04 | U06 | 중대 | 60 | Task 7·9 의 B-27(상태 파일 경로 방어)이 스니펫에 없다 — `tenantId` 로 신뢰저장소 디렉터리 밖에 파일이 실제로 만들어진다 | docs/superpowers/plans/2026-08-10-sentinel-ssh-phase-a.md:24 | B-27 (상태 |
| P2-05 | U06 | 중대 | 58 | 파일 신뢰저장소의 `get()` 이 던진다 — `hostVerifier` 의 "절대 던지지 않는다" 보증이 **운영 저장소에서만** 깨지고, 테스트는 메모리 저장 | docs/superpowers/plans/2026-08-10-sentinel-ssh-phase-a.md:24 | 신규 |
| P2-06 | U06 | 중대 | 56 | Task 6 의 백로그 역포인터 3건(B-5·B-33·B-39)이 **한 줄의 링크 외에 본문 배선이 0** — B-42 가 등재한 형태가 그대로 남아 있고 Ta | docs/superpowers/plans/2026-08-10-sentinel-ssh-phase-a.md:19 | B-42 ( |
| P2-07 | U06 | 중대 | 52 | Task 8 의 B-1(UTF-8 경계 절단)이 역포인터만 있고 처리가 없다 — 계획의 `Cap` 을 그대로 돌리면 U+FFFD 가 실제로 나온다 | docs/superpowers/plans/2026-08-10-sentinel-ssh-phase-a.md:25 | B-1 ( |
| P2-08 | U06 | 중대 | 48 | Task 8 `exec.ts` — 연결 실패 경로에서 `ssh2.Client` 가 절대 정리되지 않는다. 호스트키 미등록/불일치는 **기대되는** 실패 경로이므로 | docs/superpowers/plans/2026-08-10-sentinel-ssh-phase-a.md:29 | B-23 ( |
| P2-09 | U06 | 경미 | 42 | Task 5 `pathUnder` — 인자 쪽은 끝 슬래시를 허용해서 `/var/log/` 가 auto-allow 된다. 계획 자신의 테스트가 못 박은 계약("접 | docs/superpowers/plans/2026-08-10-sentinel-ssh-phase-a.md:18 | 신규 (B-31 이 세운 대칭 원칙의 미적용면) |
| P2-10 | U06 | 경미 | 38 | Task 5 B-43 이 이 태스크의 `Files` 로는 구조적으로 닫을 수 없다 — 체크리스트가 지시한 두 선택지 중 (a)는 범위 밖이고, Step 3 스니펫 | docs/superpowers/plans/2026-08-10-sentinel-ssh-phase-a.md:15 | B-43 ( |
| P2-11 | U06 | 경미 | 28 | Task 8 `collectChannel` — 타임아웃을 포함한 **모든** 타이머가 `unref()` 되어 있어, 행 방지 보증이 "다른 ref 된 핸들이 존재 | docs/superpowers/plans/2026-08-10-sentinel-ssh-phase-a.md:28 | 신규 |
| P2-12 | U06 | 정보 | 30 | Task 6 `PolicyEngine.epoch` 의 유일한 소비자(Task 11 의 실행 직전 TOCTOU 재확인)가 **구조적으로 발화 불가능**하다 — 안전 | docs/superpowers/plans/2026-08-10-sentinel-ssh-phase-a.md:21 | 신규 |
| P3-04 | U07 | 중대 | 70 | B-3 의 처리 지침(tail 캐시 · 명시적 chmod)이 Task 9 스니펫에 0줄 반영 — 실행 전 경로인 audit.begin 이 O(n²) 로 느려지는  | 계획 3039행(백로그 포인터) · 3398-3422행(`read` 를 매 `append` 마다 호출) ·  | B-3 |
| P3-08 | U07 | 중대 | 66 | B-35 의 MCP 응답 변환기는 여전히 산문에만 있다 — Task 12 의 ToolDef 스니펫에서 outputSchema·handler 가 사라졌고 regis | 계획 4232-4237행(Produces 선언) · 4344-4351행(Step 3 의 실제 `ToolDef | B-35 |
| P3-09 | U07 | 중대 | 62 | begin 과 end 를 잇는 상관키가 없어 'begin 은 있는데 end 가 없다'를 기계적으로 탐지할 수 없다 — 불변조건 1 의 사후 검증이 불가능하다 | 계획 3320-3349행(`AuditEvent` 세 변종) · 계획 4104-4114행(begin) · 41 | 신규 |
| P3-10 | U07 | 중대 | 68 | A단계 완료 게이트 8항목 중 기계 검증 가능한 것은 사실상 하나인데, 그 하나가 --passWithNoTests 로 0건 통과하는 것을 실측했다 | 계획 4555-4568행(A단계 완료 게이트) · package.json `test:integration`  | B-22 (일부) · 나머지 신규 |
| P3-11 | U07 | 중대 | 60 | 스펙 §10 핵심 4종 중 T3(정책 우회 퍼즈)가 계획 전체에 0회 등장하고, 스펙 §8 이 요구한 audit.end 실패 시 '재시도 큐'도 0회다 | 계획 4436행(Task 13 제목이 T1·T1b·T2·T5 만 열거) · 스펙 §10-1 T3 · 스펙 § | 신규 |
| P3-12 | U07 | 경미 | 42 | 백로그 역포인터 규칙 위반 — B-36 의 소유 태스크(9)에 포인터가 없고, 산문이 지시한 툴 description 의 env 경고가 Task 12 스니펫에 반 | 계획 3039행(Task 9 백로그 줄) · 4222행(Task 12 백로그 줄) · 4239-4241행(e | B-36 · B-8 |
| P3-13 | U07 | 경미 | 40 | Task 9 의 테스트 스니펫이 컴파일되지 않는다 — assemble 미import, policyEpoch 타입 불일치, 그리고 세 태스크의 기대 테스트 수가 모 | 계획 3064-3075행(import 목록) · 3214행(`assemble(...)` 호출) · 3223행 | 신규 |
| P3-14 | U07 | 경미 | 46 | Task 11 이 새로 여는 거부 경로 5종에 오류 코드 단언이 0건이고, 도달 불가능한 보안 분기 2개가 테스트 없이 들어간다 — 저장소가 방금 세운 error | 계획 4030-4034행(`SHELL_FAMILY_UNSUPPORTED` 분기) · 4097-4100행(`E | 신규 |
| P3-15 | U07 | 경미 | 34 | redact 가 plain object 가 아닌 값을 뭉갠다 — Buffer 는 인덱스 객체로, Date·Map 은 {} 로 변형되어 감사 레코드에 착지한다. B | 계획 3294-3306행(`walk`) · 3346-3348행(`detail?: Record<string,  | B-27 |
| P3-16 | U07 | 정보 | 28 | Task 13 픽스처 SSH 개인키가 여전히 .gitignore 에 없다 — B-25 는 헤더 링크만 있고 Step 본문에 생성·제외 절차가 없다 | 계획 4438행(백로그 줄의 B-25) · 4452-4463행(Dockerfile.sshd, `COPY te | B-25 |
| PG-1 | U08 | 중대 | 62 | `npm run test:integration` 이 `--passWithNoTests` 로 fail-open — A단계 완료 게이트 체크박스가 테스트 0건으로도  | package.json:15 (scripts.test:integration) ↔ 계획 197행 스크립트 블록 | 신규 |
| PG-2 | U08 | 중대 | 55 | A0 착륙 분할이 의존 관계상 성립하지 않는다 — Task 11(pipeline)을 Task 10·8 없이 배정했다 | 계획 64~65행 (착륙 분할표 A0/A1) ↔ 계획 3713~3716행 (Task 11 Files/Cons | 신규 |
| PG-3 | U08 | 중대 | 45 | File Structure 트리가 계획 자신의 태스크가 만드는 파일 5개를 빠뜨렸다 — 정책 엔진과 패키지 엔트리 포함 | 계획 89~158행 (File Structure 트리) ↔ Task 1 169행 · Task 6 1970행  | 신규 |
| PG-4 | U08 | 중대 | 40 | "stdout 오염 금지" 룰이 `import { stdout } from 'node:process'` 형태를 통과시킨다 — B-19 등재가 실제 구멍을 과소 기 | eslint.config.js:9~12 (no-restricted-properties) ↔ 계획 76행 (G | B-19 (등재는 존재하나 구멍의 범위를 과소 기술 — 본문 보정 필요) |
| PG-5 | U08 | 경미 | 20 | package.json 스크립트 3개가 계획 197행 정본 블록과 다른데, 정정 주석은 typecheck 하나에만 달려 있다 | package.json:12~17 ↔ 계획 191~204행 (Task 1 Step 1 스크립트 블록) + 2 | 신규 |
| PG-6 | U08 | 경미 | 16 | `npm run typecheck` 는 `tsc --noEmit` 가 아니라 emit 하는 `tsc -b` 인데, 계획과 GOVERNANCE 둘 다 `--noEm | 계획 78행 (Global Constraints) · GOVERNANCE.md:147 (§6-1 자동 게이트 | 신규 |
| PG-7 | U08 | 정보 | 9 | Global Constraints 상수표가 A단계에 존재하지 않는 "풀 idle TTL 60000" 을 A단계 제약으로 열거한다 | 계획 84행 ↔ 계획 60~66행 (커넥션 풀 절단 문단) | 신규 |
| PG-8 | U08 | 정보 | 6 | 커밋 prefix 규약이 실제 사용과 어긋난다 — 규약에 없는 prefix 가 전체 커밋의 절반 이상 | 계획 85행 (Global Constraints) ↔ git log 전체 | 신규 |
| RV-3 | U09 | 중대 | 70 | HID-6 은 저장소 어디에도 본문이 없다 — B-44 와 같은 클래스가 B-44 를 닫은 커밋 안에서 새로 생겼다 | docs/superpowers/reviews/2026-08-12-crosscheck-consistency-l | 신규 |
| RV-4 | U09 | 중대 | 68 | 교차검증 확정 32건 중 13건은 ID·본문·백로그 어디에도 없고, 4건은 리뷰 파일이 아니라 백로그에만 있다 | docs/superpowers/reviews/2026-08-12-crosscheck-consistency-l | 신규 (B-44 · B-16 게이트 요구와 인접) |
| RV-5 | U09 | 중대 | 62 | 백로그가 존재하지 않는 발견 ID 를 출처로 단다 — HARN-6 · L1 · WIRE-11 | docs/superpowers/backlog.md:450 (B-29 출처) · :562 (B-33 출처) · | 신규 |
| RV-6 | U09 | 중대 | 66 | Grok 라운드 15·16 의 리뷰 파일이 없다 — B-28 의 위반이 B-28 등재 이후 재발했고 B-28 의 게이트는 이를 못 잡는다 | docs/superpowers/reviews/ (부재) ↔ docs/superpowers/backlog.md | B-28 (등재돼 있으나 게이트 명세가 이 사례를 못 잡고, 위반이 시정 |
| RV-7 | U09 | 경미 | 44 | 라운드7 리뷰의 "이 프로젝트 첫 치명 · 라운드 1~6은 전부 치명 0" 이 거짓이고 정정되지 않았다 | docs/superpowers/reviews/2026-08-11-grok-round7-task2-assemb | 신규 |
| RV-8 | U09 | 중대 | 58 | 라운드2 치명 C-R2-1 의 처방이 B-31 에서 정면으로 뒤집혔는데 어느 문서도 서로를 가리키지 않는다 — 그리고 라운드2 는 착지 검증표를 못 받은 유일한  | docs/superpowers/reviews/2026-08-10-grok-spec-review.md:172  | 신규 (B-31 · ACC-1 계보와 연결) |
| RV-9 | U09 | 경미 | 32 | 5축 감사 파일이 지금도 "치명 1건 확정(미수정) · 치명 1건 열림" 으로 남아 있고 닫힘 포인터가 그 파일에 없다 | docs/superpowers/reviews/2026-08-11-multiagent-5axis-audit.m | 신규 |
| RV-10 | U09 | 정보 | 18 | reviews/ 에 검증 산출물이 아닌 문서 2건이 섞여 있다 | docs/superpowers/reviews/2026-08-10-reference-research.md (5 | 신규 |
| SEC-2 | U10 | 중대 | 68 | B-26 이 `DONE` 으로 못박은 cwd 계약의 그 함수(normalizeCwd)가 정규형을 만들지 않는다 — B-31 이 세운 "규칙과 인자가 같은 계약"  | packages/core/src/wire/assemble.ts:65-68 (normalizeCwd) · 계약 | B-26 ( |
| SEC-3 | U10 | 중대 | 58 | argPattern 부팅 게이트(길이 200 + 컴파일 성공)는 백트래킹을 전혀 유계화하지 않는다 — 16자 패턴 + 29자 인자로 3.1초, 지수 증가 | packages/core/src/config/schema.ts:97 (`z.string().min(1).ma | B-6 ( |
| SEC-4 | U10 | 중대 | 55 | tenantId 스키마 주석의 "파일명 충돌도 없앤다" 는 틀렸다 — 대소문자 폴딩 충돌이 남아 서로 다른 두 테넌트가 같은 상태 파일을 공유한다(Windows· | packages/core/src/config/schema.ts:47-65 (`TENANT_ID = /^[A- | 신규 (B-27 인접 — B-27 의 두 체크 항목으로는 잡히지 않는다) |
| SEC-5 | U10 | 경미 | 34 | forMessage 가 BiDi 오버라이드·C1 제어·zero-width 를 이스케이프하지 않는다 — 그리고 B-39 가 이 함수를 승인 화면 위생의 본으로 지정 | packages/core/src/inventory/file-inventory.ts:25-48 (forMess | 신규 (B-39 가 이 함수를 본으로 지정하므로 B-39 의 전제) |
| SEC-6 | U10 | 경미 | 26 | assemble 의 switch 에 default 가 없어 런타임에서 알 수 없는 kind 에 undefined 를 반환한다 — "유일한 진실"인 함수가 fail | packages/core/src/wire/assemble.ts:141-162 (switch 에 default | 신규 |
| SEC-7 | U10 | 경미 | 22 | checkStatePermissions 의 두 플랫폼 분기가 서로소인 성질만 본다 — POSIX 는 위치를 전혀 안 보고 win32 는 모드를 전혀 안 봐서, 세 | packages/core/src/config/permissions.ts:32-59 (win32 분기 36-4 | 신규 (B-12 는 |
| SEC-8 | U10 | 정보 | 14 | ENV_KEY 가 `__proto__` 를 통과시킨다 — 같은 저장소가 인벤토리에서는 바로 그 키 때문에 평범한 객체를 금지했는데 envPrefix 는 평범한 객 | packages/core/src/wire/assemble.ts:6 (`ENV_KEY`) · 108-125 ( | 신규 |
| TO-3 | U11 | 중대 | 68 | 설정 스키마의 정량 경계 10종이 테스트로 전혀 고정돼 있지 않다 (schema mutation 13종 중 10종 생존) | packages/core/src/config/schema.ts:96-120 (HostSchema · ArgR | 신규 (일부는 B-40 과 접점) |
| TO-4 | U11 | 중대 | 66 | forMessage 절단 회귀 가드가 공허하다 — it.each 4케이스 중 3건이 절단 분기에 도달조차 하지 않는다 | packages/core/test/inventory.test.ts:255-267 (`%s 를 잘라도 문자 한 | 신규 |
| TO-5 | U11 | 중대 | 62 | permissions.test.ts 가 "도는 플랫폼과 무관하다"고 선언하지만 win32 판정 mutant 가 이 저장소의 개발 플랫폼에서 생존한다 | packages/core/test/permissions.test.ts:4-7 (파일 머리 주석) · pack | B-30 (CI 부재) · B-12 (Windows 권한 경고, |
| TO-6 | U11 | 중대 | 70 | C1 구조 가드는 "해석기는 하나뿐이다"를 증명하지 않는다 — NFC 를 안 하는 바이트 정확 일치 제2 해석기를 4개 정규식이 전부 놓친다 | packages/core/test/resolver-singleton.test.ts:104-140 (descr | B-41 (열거 범위 축) — 본 발견은 같은 파일의 **탐지력** 축으 |
| TO-7 | U11 | 경미 | 45 | 독립 오라클 shellSplit 이 모델링하지 않는 셸 규칙 5종을 실측 — 그리고 "이빨이 있다" 테스트는 그 미모델링에 의존한다 | packages/core/test/helpers/shell-split.ts:16-63 · packages/c | B-18 (내용 확장 필요) |
| TO-8 | U11 | 경미 | 35 | "입력 cfg 를 건드리지 않는다"는 file-inventory 의 명시적 계약이 테스트 0건 — 원본을 그 자리에서 동결·변조해도 초록 | packages/core/src/inventory/file-inventory.ts:61-64 · packag | 신규 |
| TO-9 | U11 | 경미 | 40 | inventoryEpoch 이 무엇의 변화에 반응해야 하는지가 미고정 — epochOf(cfg.hosts) → epochOf(cfg) 로 바꿔도 초록 | packages/core/src/inventory/file-inventory.ts:51 (`const epo | 신규 |
| TO-10 | U11 | 경미 | 30 | Operation.wire.argvCanonical 이 호출자의 입력 배열과 별칭이어도 초록 | packages/core/src/wire/assemble.ts:159 (`return wire('exec', | 신규 |
| TO-11 | U11 | 정보 | 25 | 커버리지는 여전히 한 번도 측정되지 않았다 — 프로바이더 부재를 실측 확인 (B-30 기재 내용은 정확) | repo root · package.json devDependencies · vitest.config.ts | B-30 (내용 정확 — 상태 |
| TO-12 | U11 | 정보 | 20 | 359건의 구성 실측 — 52%가 it.each 표 확장, toThrow 56건 중 코드를 보는 것은 15건, toBe(리터럴) 80건 | packages/core/test/*.test.ts (9 파일 · 46 suite · 359 test) | 신규 (정보 — B-30 커버리지 측정과 함께 다루면 자연스럽다) |
| FC-1 | U12 | 중대 | 55 | "어느 셸로 쟀는지 함께 적는다" 규칙이 그 규칙을 선언한 커밋 안에서 이미 3곳 위반이고, GOVERNANCE 에는 0회 등장하는데 처리이력은 `DONE` 이다 | docs/superpowers/specs/2026-08-10-sentinel-ssh-slice1-design | 신규 (backlog.md:750 의 |
| FC-2 | U12 | 중대 | 50 | B-35 의 근거 사실 "계획 전체에 이 세 식별자가 0회 등장한다" 가 **그 항목을 만든 커밋에서 이미 거짓**이었다 — 같은 커밋이 8줄을 심었다 | docs/superpowers/backlog.md:617-619 (B-35 본문) · 반증 지점 docs/s | B-35 |
| FC-3 | U12 | 중대 | 45 | 스펙 §6-3 의 "`path.basename` 호출은 저장소 전체에 0건이다" 가 거짓 — 작성 시점 이전부터 실호출 2곳이 있다 | docs/superpowers/specs/2026-08-10-sentinel-ssh-slice1-design | 신규 (B-27 의 근거절) |
| FC-4 | U12 | 중대 | 48 | 교차검증이 신설한 역포인터 규칙이 신설 커밋에서 3건 미충족 — "13건 복구" 는 남은 것을 세지 않았다 | docs/superpowers/backlog.md:30-38 (규칙 + 예외 9건 화이트리스트) · docs | 신규 (backlog.md:30 역포인터 규칙 · B-16 게이트 · B |
| FC-5 | U12 | 경미 | 25 | backlog B-26 의 "계획 1842행" 행 번호 참조가 **그것을 쓴 커밋에서 이미** 다른 줄을 가리켰다 (현재는 1927행) | docs/superpowers/backlog.md:355 · 실제 지점 docs/superpowers/pla | B-26 |
| FC-6 | U12 | 경미 | 22 | 3축 감사의 뮤테이션 산술이 닫히지 않는다 — "41/45 사멸"의 생존 4건과 "생존 mutant 4종" 표가 같은 집합이 아니다 | docs/superpowers/reviews/2026-08-12-3axis-exhaustive-audit.m | 신규 (B-30 커버리지 부재와 짝) |
| FC-7 | U12 | 경미 | 18 | 라운드7 리뷰의 "왜 22개 테스트가 통과했는가" 가 어떤 실측치와도 맞지 않는다 (대상 커밋 실측: 58 / 30 / 111) | docs/superpowers/reviews/2026-08-11-grok-round7-task2-assemb | 신규 |
| FC-8 | U12 | 경미 | 12 | 교차검증 요약의 "처리 이력 13행" 이 실제 추가분 12행과 어긋난다 | docs/superpowers/reviews/2026-08-12-crosscheck-consistency-l | 신규 (B-16 게이트 대상) |
| FC-9 | U12 | 정보 | 10 | 입력을 안 적은 수치 실측이 있다 — "어느 셸로" 와 같은 클래스의 "어느 입력으로" 가 규칙에 없다 | docs/superpowers/backlog.md:608 (B-34 "wire 길이 5008") · docs | 신규 (B-34 · B-37 · FC-1 규칙 확장) |
| FC-10 | U12 | 정보 | 15 | 5축의 "Docker 3셸 매트릭스 실측" 은 저장소에 재현 흔적이 0건 — 하네스가 Task 13 이라 저장소 자신이 그것을 부정한다 | docs/superpowers/reviews/2026-08-11-multiagent-5axis-audit.m | 신규 (B-21 · B-18 과 직결) |
| TR-4 | U13 | 중대 | 70 | 역포인터 예외 화이트리스트 9건이 작성 시점부터 틀렸다 — 실제 12건이고 B-16 게이트는 즉시 3건에서 실패한다 | docs/superpowers/backlog.md:33-36 (역포인터 규칙의 예외 목록) | 신규 |
| TR-6 | U13 | 중대 | 68 | B-44 `DONE` 이 절반만 참 — 지목된 3축 리뷰 파일은 그 이후 한 글자도 수정되지 않았다 | docs/superpowers/backlog.md:703 (B-44) · docs/superpowers/re | B-44 |
| TR-7 | U13 | 경미 | 48 | 백로그·리뷰가 출처로 인용하는 ID 3개(L1 · HARN-6 · WIRE-11)가 어느 리뷰 파일에도 없다 — 역방향 증발 | docs/superpowers/backlog.md:562 (B-33 출처 L1) · :450 (B-30 출처 | 신규 |
| TR-8 | U13 | 경미 | 44 | WIRE-11 (소문자 드라이브에서 테스트 스위트가 통째로 안 도는 결정적 재현)이 어디에도 착지하지 않았다 | docs/superpowers/reviews/2026-08-12-3axis-exhaustive-audit.m | B-30 |
| TR-9 | U13 | 경미 | 38 | B-36 의 소유 태스크가 백로그(Task 9)와 계획(Task 12)에서 갈린다 — 양방향 대조가 불일치 | docs/superpowers/backlog.md:624 (B-36 헤더) · plan:4222 (Task  | B-36 |
| TR-10 | U13 | 정보 | 30 | 교차검증 정합성 확정 17건 중 ID 가 존재하는 것은 5개뿐 — 재발견 대조가 구조적으로 불가능한 구간이 남았다 | docs/superpowers/reviews/2026-08-12-crosscheck-consistency-l | 신규 |
| LK-5 | U14 | 중대 | 70 | taint 를 통해 비밀이 요청 경계를 넘어 지속한다 — 요청 N 의 env 값이 N+1..N+3 의 승인 화면과 감사 레코드에 다시 착지한다 | docs/superpowers/plans/2026-08-10-sentinel-ssh-phase-a.md:36 | B-33 (싱크 열거 불완전) · 스펙§7-2↔계획 불일치는 신규 |
| LK-6 | U14 | 경미 | 38 | inventory.test.ts 에 리터럴 ZWSP·BOM — 저장소 자신의 이스케이프 관행이 이 파일에서만 갈렸다 | packages/core/test/inventory.test.ts:86-87 | 신규 |
| LK-7 | U14 | 경미 | 42 | repo-hygiene 의 열거가 추적 파일을 다 덮지 않는다(46/48) — 커밋 메시지가 스캔 수를 추적 수로 오인해 보고했다 | packages/core/test/repo-hygiene.test.ts:33-45 (SKIP_DIRS·TEX | 신규 |
| LK-8 | U14 | 경미 | 52 | 개인키 자료가 추적되는 것을 막는 게이트가 0개 — NUL 은 메타테스트로 막고 키는 안 막는 비대칭 | .gitignore:1-5 (전문), docs/superpowers/plans/2026-08-10-senti | B-25 (범위가 파일명 1개로 좁음 — 클래스로 확장 필요) |
| LK-9 | U14 | 경미 | 30 | 출력 봉투가 속성을 이스케이프 없이 보간한다 — 모델 컨텍스트용 위생 규칙이 없다(B-39 는 승인 화면만 덮는다) | docs/superpowers/plans/2026-08-10-sentinel-ssh-phase-a.md:36 | B-39 (범위가 승인 화면으로 좁음) · host.id 제약 부재는 신 |
| LK-10 | U14 | 경미 | 34 | 오류를 MCP 응답으로 바꿀 때 무엇을 빼는가가 저장소 전체에 0회 등장 — `Error.stack` 과 `SentinelError.detail` 의 처리가 미정 | packages/core/src/errors.ts:21-30 (detail?: Record<string, u | 신규 (B-35·B-37·B-38 인접이나 셋 중 어느 것도 이 규칙을  |
| LK-11 | U14 | 정보 | 14 | B-20 은 `PLANNED` 인데 그 조치는 최초 커밋에 이미 들어 있다 — 백로그 상태와 실제 상태 불일치 | docs/superpowers/backlog.md:294-298 (B-20), .dockerignore:1- | B-20 (상태 부정확) |
| CMP-01 | U15 | 중대 | 78 | 저장소가 유일한 반(反)오라클공모 장치로 선언한 shellSplit 이 확장 클래스에 대해 판별력 0 이다 — 인용을 통째로 없앤 mutant 에도 코퍼스 왕복  | packages/core/test/helpers/shell-split.ts:19-70 (shellSplit) | 신규 |
| CMP-02 | U15 | 경미 | 34 | 설계가 "fail-closed 라고 약속한 유일한 지점"인 ConfigSchema.strict() 가 __proto__ 키 하나를 모든 계층에서 통과시킨다 — 계 | packages/core/src/config/schema.ts:117-125 (ConfigSchema .st | 신규 |
| CMP-03 | U15 | 경미 | 30 | 요청 입력 크기에 상한이 어디에도 없다 — 출력·설정·타임아웃은 전부 유계인데 argv·env·script만 무제한이고, assemble 이 정책보다 먼저 돈다 | docs/superpowers/plans/2026-08-10-sentinel-ssh-phase-a.md:43 | 신규 |
| CMP-04 | U15 | 정보 | 22 | 세 상태 파일 형식(config·trust·audit) 어디에도 버전 필드가 없다 — 롤백/마이그레이션 축을 문서도 백로그도 어떤 유닛도 다루지 않았다 | docs/superpowers/specs/2026-08-10-sentinel-ssh-slice1-design | 신규 |
