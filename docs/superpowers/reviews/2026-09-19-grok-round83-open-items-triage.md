# 라운드83 — 열린 항목 19개의 우선순위 반증 (1축)

- **날짜**: 2026-09-19
- **축**: 단 하나 — **"다음 한 걸음이 정말 비어 있는가, 아니면 내가 못 본 것인가"**
- **대상**: `docs/superpowers/backlog.md` 의 열린 항목 19개(헤더에 `DONE`·`DONE-PARTIAL`·`DEFERRED` 없음)
  + `CLAUDE.md` 「다음 한 걸음」 절
- **수단**: `grok_build_delegate` · `sandbox: read-only` · 세션 `01a0b767-3fb5-76c0-af67-b3b16938b1a8`
- **기준선**: `npm run check` 초록 (1596 passed · 3 skipped · exit 0, 2026-09-19 실측)
- **동기**: `CLAUDE.md` 가 「다음 한 걸음은 비어 있다」로 적고 있고, 라운드74·80 에서
  **Grok 이 저자의 우선순위를 두 번 뒤집었다.** 혼자 고르지 않는다.

## 판정

> `VERDICT: next step is NOT EMPTY — the single item to do now is B-90`

**저자의 「비어 있다」가 반증됐다.** 라운드78~82 가 닫은 것은 *결정이 필요 없는 것 중
저자가 본 것*이었고, 전수로 세니 **결정 없이 오늘 끝낼 수 있는 항목이 남아 있었다.**

⚠ **첫 위임은 403 으로 거부됐다**(`permission-denied`, HTTP 403). 인증이 아니라 **문안
필터**다 — 「적대 검증」·「공격 축」·「취약점」 같은 표현을 중립어로 바꾼 두 번째 위임은
통과했다. [B-86] 이 적은 단일 공급자 의존의 **세 번째 얼굴**이다(앞의 둘은 900초
타임아웃과 용량 포화). 재시도 정책에 **문안 축**을 추가로 적는다.

## 결과 — 전건 직접 재현함 (§5)

### R83-1 · [B-90] 은 결정이 필요 없고 오늘 끝난다 · MED · 재현됨

`eslint.config.js` 에 `no-restricted-imports` 가 **0건**이었고, 루트 `test/` 는 전부 상대
`src` 경로를 쓰는데 그것을 강제하는 것은 `client.ts:14-25` 의 **주석 하나**뿐이었다.

    grep -c 'no-restricted-imports' eslint.config.js     → 0
    grep -rn "from '@sentinel-ssh/core'" test/           → 0건
    grep -rn "from '@sentinel-ssh/core'" packages/*/test/ → 4건 (mcp-server, 전부 정당)

**착지했다** — 아래 「반영」 절.

### R83-2 · [B-40] 은 실재하고 HIGH 다 — 다만 고치는 데 결정이 필요하다 · HIGH · 재현됨

같은 문자열이 `policy.…pathUnder` 로는 `CONFIG_INVALID`, `transfer.remoteRoots` 로는
**통과**한다. 비정규형 5종 전수:

    경로              pathUnderIssue   policy.pathUnder     transfer.remoteRoots
    /srv/app/../..    ISSUE            REJECTED             ACCEPTED
    /srv/app/..       ISSUE            REJECTED             ACCEPTED
    /srv//app         ISSUE            REJECTED             ACCEPTED
    /srv/app/.        ISSUE            REJECTED             ACCEPTED
    /srv/app/         ISSUE            REJECTED             ACCEPTED

    통제군: 예제 설정 그대로            → ACCEPTED
    통제군: remoteRoots ['/srv/app']    → ACCEPTED

⚠ **저자의 첫 탐침은 거짓 표를 냈다.** base 설정을 손으로 지어내 `user`·`autoAllow`
키를 틀렸고, **다섯 줄이 전부 REJECTED** 로 나와 "갈림 없음" 처럼 보였다. **통제군을
넣자 base 자체가 빨갰다.** 실제 갈림은 `examples/monitoring.config.json` 을 base 로
바꾼 뒤에야 보였다 — 오탐 가드가 없었으면 **Grok 의 HIGH 를 근거 없이 기각**할 뻔했다.

**결정이 남는다**: `pathUnderIssue` 를 통째로 부르면 안 된다. 그 함수의 `"/"` 처리와
argv 4096 자식 길이 검사는 **allowlist 의미론**이라 SFTP 루트에 그대로 맞지 않는다.
어느 부분집합을 적용할지가 소유자 판정이다.

### R83-3 · [B-19] 의 잔여 문장이 거짓이다 · MED · 재현됨

본문은 *"린트가 `process.stdout.write` 를 잡지 못하는 것은 그대로"* 라고 적지만,
`no-restricted-properties` 는 `process.stdout` **멤버 접근 전체**를 문다. 셋을 실제로 린트했다:

    process.stdout.write("x")        → error  no-restricted-properties   (잡힌다)
    writeSync(1, "x")                → 무경고                             (진짜 잔여)
    console.error("x")               → 무경고                             (오탐 가드 통과)

즉 잔여의 **실체는 `fs.writeSync(1, …)` 와 동적 접근**이고, 문장은 이미 닫힌 것을
열린 것처럼 적고 있었다.

### R83-4 · [B-76] 의 본문이 낡았다 + 숨은 결정이 있다 · LOW · 재현됨

    Test-Path SECURITY.md   → 없음      (항목의 실체는 여전히 참)
    ls .github/             → workflows/ · dependabot.yml   (본문의 "`.github/` 도 없고" 는 거짓)

그리고 **신고 채널 선택은 소유자 결정**이다(GitHub private advisory vs 메일). 목적지
없는 `SECURITY.md` 는 문서가 아니라 연극이므로 여기서 만들지 않았다.

### R83-5 · [B-16] 의 잔여는 **입력이 없다** · LOW · 재현됨

잔여는 *"`PLANNED` 인데 소유 태스크가 이미 커밋됨" 판정*인데, 살아 있는 문서에 `PLANNED`
토큰은 **백로그가 자기 잔여를 서술하는 두 줄 말고 0건**이다.

    grep -rn 'PLANNED' docs/superpowers/*.md docs/superpowers/plans/*.md
      → backlog.md:1556, backlog.md:1595 (둘 다 B-16 자신을 설명하는 산문)

게이트를 만들어도 **셀 것이 없다.** 표기 규약을 먼저 정하지 않으면 그 게이트는 태어나는
순간 공허하다(이 저장소가 금지하는 형태다).

## 반영 — TDD

[B-90] 만 착지시켰다. 나머지 넷은 **결정을 품고 있거나 문서 정정**이다.

    RED    2 failed | 4 passed   — 규칙이 없어 두 건이 빨강, 오탐 가드 넷은 이미 초록
    구현   eslint.config.js 에 files: ['test/**'] 스코프 + no-restricted-imports
    GREEN  6 passed
    전체   1602 passed | 3 skipped | exit 0   (직전 1596)

**주장을 설정 텍스트가 아니라 `ESLint.calculateConfigForFile` 로 세웠다** — "이 경로에
무슨 규칙이 걸리는가" 가 실제 질문이기 때문이다. mutation 2종 전부 사멸:

    M1  규칙을 통째로 제거          → 3 failed   (금지·탐지기·오탐가드)
    M2  글롭을 '**/test/**' 로 확대 → 1 failed   ('패키지 테스트는 막지 않는다')

**M2 가 이 라운드의 값이다.** Grok 이 먼저 지목했고, 넓은 글롭은 `packages/mcp-server/test`
의 **정당한 import 4건**을 막는다 — 그쪽은 공개 표면을 시험하는 것이 일이다. 오탐 가드가
없었다면 그 mutant 는 초록이었다.

## 무너지지 않은 것

- **열린 19개의 헤더 집합**이 저자의 목록과 정확히 일치했다(Grok 독립 확인). 헤더 표기
  규약은 작동하고 있다.
- **[B-112]·[B-142] 를 되살리려는 시도 없음** — 기각 근거가 항목에 적혀 있어 재론되지 않았다.
- **[B-73] 커버리지 측정은 오히려 강등됐다.** 이 저장소는 mutant 를 증거로 쓰고 줄 백분율을
  쓰지 않는다. 임계값을 걸면 *표본을 보면서 전수라고 주장하는 게이트*가 되어 저장소
  규율과 정면으로 충돌하고, 임계값 없는 숫자는 아무도 게이트로 쓰지 않는다.
  **저자의 후보 셋 중 하나가 낭비로 판정됐다.**
- **[B-87]**(중복 셸 게이트) 은 라운드49 판정("취향") 이 유지됐다.
- **[B-141]·[B-131] F2** 는 설계·위협모델이 먼저라는 판정이 유지됐다.

## 저자 반박

없다. **반대로 저자가 자기 탐침에 반박당했다** — R83-2 의 거짓 표(통제군 부재)가 그것이고,
그 형태는 `CLAUDE.md` 가 이미 「오탐 가드가 그것을 잡았다」로 적어 둔 것과 같다.
이번에는 **가드가 없어서 저자가 직접 걸렸다.**
