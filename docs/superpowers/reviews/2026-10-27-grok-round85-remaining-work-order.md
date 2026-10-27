# 라운드85 — 잔여 작업의 착수 권장 순서 (1축)

- **날짜**: 2026-10-27
- **축**: 단 하나 — **"남은 것을 어떤 순서로 착수하는가, 그리고 무엇이 결정 없이 끝나는가"**
- **대상**: `docs/superpowers/backlog.md` 의 `### B-` 헤더 중 `DONE` 이 아닌 22개
  (열림 14 · `DONE-PARTIAL` 7 · `DEFERRED` 1) + `GOVERNANCE.md` §5 로드맵의 슬라이스 1-C
- **수단**: `grok_build_delegate` · `sandbox: read-only` · 세션 `23cc48a6-1dd3-43a0-8926-08aa5579905f`
  (첫 위임 + 같은 세션 `resume` 한 번)
- **기준선**: `npm run check` 초록 (40 files · 1632 passed · 3 skipped · exit 0, 2026-10-27 실측)
- **동기**: 소유자가 "Grok 과 논의하여 권장 순서를 결정한 뒤 수행" 을 요청했다(2026-10-27).
  `CLAUDE.md` — 다음 한 걸음을 혼자 고르지 않는다(라운드74·80·83 에서 저자의 순위가 반증됐다).

## 판정

> 1차: `VERDICT: start with B-57; then B-58, B-75`
>
> 2차(resume — 저자의 새 발견 R85-6 을 실어): `VERDICT: start with B-75; then B-57, B-58`

**순서는 2차를 따랐다.** README 가 외부 표면에서 착지한 기능을 없다고 말하고 있었고
(R85-6), Grok 이 그것을 보고 B-75 를 첫째로 올렸다. 1차 위임은 그것을 못 봤다 — 저자도
첫 분류에서 못 봤다. **B-75 를 재다가** 나왔다.

## 결과 — 전건 직접 재현함 (§5)

### R85-1 · [B-133] 은 오늘 착지할 수 없다 · 저자 분류 반증 · 재현됨

저자는 "경고에 「죽은 규칙일 수 있다」 한 줄 추가" 를 결정 없는 일로 분류했다. Grok:
그 경고는 `argPattern` 규칙 수 > 0 이면 뜨므로 **살아 있는 `a+` 에도 붙고**, 항목의 테스트
줄이 요구하는 오탐 조건(살아 있는 패턴에 경고가 붙지 않는다)을 정면으로 어긴다.

    parseConfig (통제군 = examples/monitoring.config.json 그대로)
      통제군        ACCEPTED
      a+           ACCEPTED
      (a|aa)+      ACCEPTED
      (a+)+        REJECTED (CONFIG_INVALID)

`boot.test.ts` 의 §9-14 시험은 `a+`·`b+` 규칙에 경고를 기대한다 — 재현됨. **가장 값진
정정이었다.** 남은 길(규칙별 매칭 카운터)은 운영 지표 채널이 먼저다.

### R85-2 · [B-57] 은 결정 없이 끝난다 — 다만 수단이 처리 줄과 다르다 · 재현됨

    node -e "require('eslint/package.json').version"        → 9.39.5
    Object.keys(await import('eslint/config'))               → default | defineConfig | globalIgnores
    ls node_modules/@eslint/compat                           → 없음
    git check-ignore -v test/docker/.keys/probe.ts           → .gitignore:10:test/docker/.keys/
    git ls-files -ic --exclude-standard                      → (빈 문자열)

처리 줄의 `includeIgnoreFile` 은 이 설치에 없다. 1차에서 Grok 은 루트 `.gitignore` 를
컴파일해 넣자고 했고, 저자가 **`git ls-files --others --ignored --exclude-standard
--directory -z`** 를 제안했다 — 패턴 컴파일은 gitignore 의 **두 번째 해석기**다. 2차에서
Grok 이 합의했다(중첩 `.gitignore` · 추적 파일 불가침 · 비 ASCII 안전).

### R85-3 · [B-58]·[B-28] 은 한 diff 로 닫히고, 하한은 75 다 · 재현됨

    ls reviews/ | grep -oE 'round[0-9]+'  →  … 73 75 76 … 85   (74 없음)
    grep -n '라운드74' …round73-who-sees-what.md  →  47: ## ⚠ 정정 (2026-09-13, 라운드74)
    75~85 의 첫 줄                          →  전부 "# 라운드N — …" (파일명 번호와 일치)

하한을 48 로 두면 74 때문에 첫날부터 빨강이다. **본문 완성 조건은 넣지 않는다** — 라운드85
자신이 껍데기 상태로 위임됐다(`/grok-round` §2 의 정상 상태).

### R85-4 · [B-75] 의 첫 수정은 WORKFLOW 표 **밖**의 한 줄이다 · 재현됨

`wbs-status.test.ts` 가 `/^\|\s*[1-9]\s*\|/` 행을 세어 단계 5 · 순수 판단 3 을 고정한다 —
`| 6 |` 행을 더하면 그 게이트가 깨진다. 표 아래 문단으로 넣었다.

### R85-5 · [B-105] 는 등급 문장(A)과 30분 값(B)으로 갈린다 · 재현됨

스펙 §9-13 은 `#44006` 을 이미 「중간 신뢰도 · 재현한 적 없다」로 적는다. §6-5 의
`클라이언트 idle(30분)` 에는 등급이 없었다. 원천 조사(`reference-research.md`)는 타임아웃을
**공식 문서**, 취소 버그를 중간 신뢰도로 나눈다. `schema.ts` — `CLIENT_IDLE_MS = 1_800_000`,
`MAX_TIMEOUT_MS = CLIENT_IDLE_MS - 60_000`.

### R85-6 · README 두 벌이 착지한 승인·터널·부팅 검증을 없다고 적었다 · HIGH · 저자 발견 → [B-146]

B-75 를 재면서 README 의 코드 스팬 집합을 비교하다 나왔다. 두 벌 모두:

    README.md   "Status — it runs; approval does not exist yet"
                "registering `ssh_exec` and `ssh_list_hosts`"
                "nothing verifies the whole chain at boot" · "There is no approver"
                "frozen three levels deep — … the `argvCanonical` array"
                "(It does not yet say *which* rule was bad …)"
                "This README and its badges are the only English surface"

    실물        name: 'ssh_…' 6개 (tools/exec.ts · exec-shell.ts · list-hosts.ts · tunnel.ts ×3)
                approver/elicit.ts (createElicitApprover) · server.ts B-83 부팅 전수 검증
                wire/assemble.ts:181-184 2단 동결 · types.ts "argvCanonical 은 여기 없다"
                server.ts bootFailureDetail → stderr · SECURITY.md 는 영문·한국어 한 파일

⚠ **두 벌이 서로는 일치했다** — 쌍 검사(절 개수 · 링크 과녁)는 볼 수 없었고, 존재 부정
탐지기는 경로가 아닌 토큰을 오탐 가드로 일부러 통과시킨다. [B-102] 와 같은 형태의 재발이다.

### R85-7 · 기각된 `trust remove` 를 두 자리가 미결로 적었다 · LOW · 저자 발견 → [B-147]

위임 전 사전 점검에서 나왔다 — 스펙 파일 트리의 `trust add|list|remove` 와 `cli.ts` 머리
주석의 "remove 는 아직 없다 — 별도 판단이 필요하다". [B-112] 는 2026-09-15 에 기각으로 닫혔다.

## 반영 — TDD

    커밋      항목              RED (눈으로 봄)                             GREEN · 전체
    1136de2  B-146 · B-75     두 벌 모두 툴 넷 누락 (2 failed)             1636 passed
    de8a423  B-57             헬퍼 부재 TypeError · 중첩 프로브 exit 3      1639 passed
    85fc91d  B-57 (보강)       N5 SURVIVED (아래) → 필터를 시험 가능하게    1639 passed
    30012f5  B-58 · B-28      실데이터 탐침 R6(하한 48 → 74 결번)           1642 passed

B-57 실측(호스트, 커밋 de8a423 위):

    test/docker/.keys/probe-b57.ts (린트 위반 2건)
      npx eslint . --max-warnings 0                       → EXIT=0
      npx eslint --no-warn-ignored --max-warnings 0 <probe> → EXIT=0

**리눅스에서도 쟀다** — `node:22` 컨테이너에 브랜치 HEAD(85fc91d)를 clone,
`npm ci --ignore-scripts`:

    B-57 블록 기준선            3 passed (POSIX 전용 역슬래시 픽스처 포함)
    N5c (역슬래시 제외 삭제)     1 failed — 임시 저장소 시험   N5C_EXIT=1

### mutation — 전부 원본을 메모리에서 되쓰고 바이트 대조 (`restored=true`)

    툴 집합 동치 (doc-integrity 6절)
      M1  추출기가 상수를 돌려준다                KILLED
      M2  동치 → 포함 (extra 를 버린다)           KILLED
      M3  토큰이 첫 마디에서 멈춘다               KILLED
      M4  한국어판에서만 툴 한 줄이 빠진다         KILLED
      M5  영문판에 아직 없는 툴(ssh_upload)       KILLED

    gitIgnoredGlobs (repo-hygiene B-57)
      N1  실제 설정에 배선하지 않는다             KILLED   (새 프로세스 시험)
      N2  특수문자를 이스케이프하지 않는다        KILLED
      N3  --others → --cached                    KILLED
      N4  무시 경로의 최상위를 통째로 뺀다        KILLED   (추적 소스 전수 가드 8건)
      N5  맨 앞 !·# · 역슬래시 필터 삭제          SURVIVED → 85fc91d 에서 대체
      N5a `!` 를 감싸지 않는다                   KILLED
      N5b `#` 를 감싸지 않는다                   KILLED
      N5c 역슬래시 제외 삭제                     Windows SURVIVED(픽스처 불가) · 리눅스 KILLED

    리뷰 파일명 규약 (doc-integrity 7절)
      R1 결번 · R2 중복 · R3 제목 · R4 신규 잠금 · R5 하한 아래 번호 · R7 과거분까지 잠금
                                                 전부 KILLED
      R6  하한 48 (실데이터 탐침)                 KILLED — 74 결번이 보인다

**N5 가 이 라운드의 값이다.** 저자가 첫 커밋에 넣은 "맨 앞 `!`·`#` 와 역슬래시 경로는
넣지 않는다" 필터는 지워도 42개 시험이 전부 초록이었다 — 방어가 아니었다. 실측으로 각
문자의 의미를 재고(ESLint: 맨 앞 `#` 는 **주석**이라 아무것도 안 물고, 맨 앞 `!` 는 **앞선
무시를 되살린다** — `['gen/**','!gen/**']` 에서 `gen/x.ts` 가 린트 대상으로 돌아온다 ·
`[#]`·`[!]` 로 감싸면 글자다), `!`·`#` 는 감싸기로, 역슬래시만 제외로 남기고 셋 다 죽는
픽스처를 붙였다.

## 소유자 결정이 필요한 것 — Grok 권고

- **[B-86]** 재시도 정책을 스킬에 적을까, 다른 공급자를 둘까? → 권고: 스킬에 적는다(기본
  모델 2회 실패 → 다른 모델 · HTTP 403 → 중립 문안으로 1회 재위임).
- **[B-13]** 치명 반박을 저자가 혼자 닫지 못하게 할까? → 권고: 문장 하나만 — 새 단계 없이,
  치명 반박은 소유자가 받아들일 때까지 열린다.
- **[B-6]** 교대 중복 거부 · RE2 · 시간 예산? → 권고: 부팅 경고 유지(정적 거부는
  `(abc|def)+` 까지 막는다).
- **[B-69]** 배포 형태와 CHANGELOG 를 지금 정할까? → 권고: 비공개 워크스페이스 + 기존 `bin`
  유지, 이력의 원천은 `reviews/`.
- **[B-105] ②** 30분을 재거나 설정으로 뺄까? → 권고: `1_740_000` 상수 유지.
- **[B-73]** (저자 추가) 라운드83 의 강등을 기각으로 확정할까?

## 무너지지 않은 것

- **열린 헤더 집합**이 저자의 유도와 Grok 의 독립 계수에서 같았다 —
  OPEN 14 · DONE-PARTIAL 7 · DEFERRED 1 · DONE 123(게이트와 같은 파서로 셈).
- **[B-87]**(취향) · **[B-141]**(설계 먼저) · **[B-16]**(입력 0건) · **[B-73]**(강등) —
  라운드83 판정이 유지됐다.
- **[B-26]·[B-115]** 의 잔여는 사건 조건(cwd 값 판정 · 설정 리로드)이 없어 도달 불가 — 유지.
- **1-C** 는 계획 문서가 먼저다 — `plans/` 에 1-C 가 없고 `pool.ts`·`sftp.ts`·
  `upload.ts`·`download.ts` 도 없다. 스펙이 풀 키 · idle 60초 · T7/T8 을 이미 적는다.
- **[B-112]·[B-142]** 를 되살리려는 시도 없음.

## 저자 반박

- **B-75 의 문장 잠금 테스트**(Grok: "그 문장을 지우면 WORKFLOW 를 읽는 단언이 죽는다")는
  두지 않았다. "WORKFLOW 에 그 문장이 있다" 는 지워도 거짓이 되는 성질이 없다 — 문장을
  지킬 뿐 성질을 지키지 않는다. 기계가 셀 수 있는 축(툴 이름 집합)은 [B-146] 이 잠갔다.

## 저자 사고 — 여섯

1. **탐침이 `parseConfig` 에 문자열을 넘겼다** — 다섯 줄이 전부 REJECTED 로 나와 "갈림
   없음" 처럼 보였다. **통제군이 잡았다**(라운드83 과 같은 얼굴).
2. **heredoc 이 백슬래시를 한 겹 삼켰다 — 두 번.** 변이 명세의 `\\b` 가 JSON 에서
   **백스페이스(U+0008)** 가 됐고, 러너 패치의 `/^\\//` 가 `/^//` 가 됐다. 첫째는 러너의
   "대상이 정확히 1회가 아니면 실패" 가 잡았다 — **안 물은 변이를 사멸로 오독하지 않았다.**
   이후 명세는 `String.fromCharCode` 로 조립하고 Write 도구로 썼다(`CLAUDE.md` 환경 절의 그 함정).
3. **공모 오라클을 한 번 썼다** — `.toBe(false === globs.includes('!gen/**'))`. 기대값이
   구현 출력에 따라 바뀌므로 mutant 가 통과한다. 쓰고 바로 상수 `true` 로 고쳤다.
4. **죽일 수 없는 필터를 커밋했다**(N5) — 위 mutation 절.
5. **`isPathIgnored` 의 의미를 오해했다** — `calculateConfigForFile(…) === undefined` 라
   **설정이 안 걸린 파일도 참**이다(`eslint/lib/eslint/eslint.js`). 임시 저장소 시험이 그
   이유로 빨갰다 — 구현이 아니라 시험의 결함이었고 `files` 를 같이 줘서 고쳤다.
6. **`cli.ts` 주석에 새 거짓을 썼다** — "`trust add --replace` 가 두 지문을 한 화면에서
   비교한다". 나란히 보여 주는 것은 `--replace` **없는** 실행이다(`trust-cli.ts` 가 보여 주고
   exit 2). 「일하는 방식」 5 가 그 자리에서 잡았다.
