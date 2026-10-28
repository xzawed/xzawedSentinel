# 라운드89 — #106·#107 착지 뒤 후속 작업의 착수 순서 (1축)

- **날짜**: 2026-10-28
- **축**: 단 하나 — **"남은 것을 어떤 순서로 착수하는가, 그리고 무엇이 결정 없이 끝나는가"**
- **대상**: `docs/superpowers/backlog.md` 의 `### B-` 헤더 중 `DONE` 이 아닌 12개
  (열림 7 · `DONE-PARTIAL` 4 · `DEFERRED` 1) + `GOVERNANCE.md` §5 로드맵의 슬라이스 1-C
  + 라운드88 이 시험 없이 남긴 동작 변화 둘(Z1 · M1) + 저자의 위임 전 점검 발견 하나
- **수단**: `grok_build_delegate` · `sandbox: read-only`
- **기준선**: `npm run check` 초록 (40 files · 1642 passed · 3 skipped · exit 0, `main` d1b57e5,
  2026-10-28 실측)
- **동기**: 소유자가 "후속 작업을 Grok 과 상세히 논의하여 진행" 을 요청했다(2026-10-28).
  `CLAUDE.md` — 다음 한 걸음을 혼자 고르지 않는다(라운드74·80·83·85 에서 저자의 순위가 반증됐다).
- **세션**: `702d671e-bc7d-4728-94a8-f194980b551e` (첫 위임 + 같은 세션 `resume` 한 번)

## 판정

> 1차: `VERDICT: start with N3; then N1, N4`
>
> 2차(resume — 저자가 1차 동안 운영자 가이드에서 찾은 G1·G2 를 실어):
> `VERDICT: start with N3; then operator-guide pass, N1`

**순서는 2차를 따른다** — ① N3 단독(호스트키 신뢰 화면이라 사후 라운드를 따로 붙인다)
② 운영자 가이드 전수 대조([B-59] 의 첫 조각 · G1·G2·N4 포함) ③ N1 ④ 1-C 계획.
2차가 바꾼 것은 N3 뒤다 — 가이드에 거짓 셋이 이미 있고 1-C 계획이 다음 운영자 문장을 거기
더할 것이므로 **계획보다 가이드 대조가 먼저**다(R4).

## 결과 — 전건 직접 재현함 (§5)

### R89-0 · 열린 헤더 집합 · 재현됨

게이트와 같은 파서(`doc-integrity.test.ts` `headerState`)로 저자와 Grok 이 따로 셌다:

    headers=147   OPEN 7 · PARTIAL 4 · DEFERRED 1 · DONE 135
    OPEN     B-87 B-133 B-141 B-16 B-79 B-59 B-61
    PARTIAL  B-19 B-26 B-44 B-115
    DEFERRED B-14

라운드85(14 · 7 · 1 · 123) 이후 열 개가 닫혔고 [B-146]·[B-147] 은 `DONE` 으로 태어났다.

### N3 · `--replace` 의 확인 화면에 등록된 지문이 없다 · HIGH · 저자 발견 → [B-148]

위임 전 사전 점검에서 나왔다. 문서 셋이 "`--replace` 가 지문 둘을 한 화면에" 라고 적는다:

    스펙 slice1-design.md:131    키 교체는 `--replace` 가 지문 둘을 한 화면에 보이면서 한다
    operator-guide.md:302        키 교체는 `trust add --replace` 로 하고, 두 지문을 한 화면에서 비교한다
    backlog.md:769 ([B-112])     `--replace` 가 이미 정직한 교체 경로다 — 지문 둘을 한 화면에 보이고

    trust-cli.ts:125-137   --replace 없음 + 키 다름 → 등록된 키·제시된 키 나란히 → exit 2
    trust-cli.ts:139-142   --replace 의 y 화면 → 제시된 키 하나 + "↑ 기존 등록을 이 키로 교체한다"

Grok 이 **스펙 §6-4(809-812)** 를 짚었다 — "`--replace` 를 명시해야 하며, 이때 화면은 기존
지문과 새 지문을 나란히 보여준다". 저자는 이것을 (a) 화면을 고칠지 (b) 문서 셋을 고칠지의
결정으로 올렸는데, Grok 판정은 **(a) 이고 새 소유자 결정이 아니다** — 스펙이 이미 요구한
것의 미구현이다. 재현했다(스펙 원문 확인). 현재 시험이 (a) 를 막는가: `--replace` 시험 둘
(`trust-cli.test.ts` 142-154)은 종료 코드와 저장소만 본다 — 막지 않는다.

### N1 · strict 스키마가 자기 소유 `__proto__` 를 거부한다 — 잠그는 시험이 없다 · MED · 재현됨

    parseConfig(예제 설정 그대로)                     ACCEPTED   (통제군)
    JSON.parse 로 own __proto__ 를 넣은 예제 설정      REJECTED CONFIG_INVALID [": Unrecognized key: \"__proto__\""]
    (곁가지) 객체 리터럴 __proto__: {polluted}         REJECTED [": Unrecognized key: \"polluted\""]

`ConfigSchema`(`schema.ts:502`) · `TrustEntrySchema`(`trust-store.ts:134`) 둘 다 `.strict()`.
`config.test.ts:127`·`:590` 의 여분 키 시험은 펼침(`...`)으로 만든 `extra` 만 본다. 라운드88 Z1 이
기록한 조여짐을 **zod 4.4.3 으로 되돌려도 지금 시험은 전부 초록**이다(Grok 이 지목한 mutant).
곁가지: 상속된 열거 가능 키도 zod 가 모르는 키로 센다 — 결함이 아니라 관찰이다.

### N4 · [B-14] 의 "어디에도 없다" 는 낡았다 · LOW · 재현됨

`operator-guide.md:131-132` 가 불일치 시 동작(나란히 보이고 거절 · `--replace` 는 사람이
명시)을 적는다. Grok: 문장만 §3 포인터로 바꾸고 **`DEFERRED` 는 둔다** — 제목이 일반
인시던트 런북이고 §3 은 호스트키 하나만 덮는다. 가이드 대조 PR 에 싣는다.

### G1 · 가이드가 "툴 둘이 보인다" 고 적는다 · MED · 저자 발견(1차 위임 중) · 재현됨

`operator-guide.md:192` — "붙으면 툴 둘이 보인다: `ssh_exec` · `ssh_list_hosts`". 툴은 여섯이다.
[B-146] 과 같은 형태인데 툴 집합 동치 게이트는 `it.each([EN, KO])` 라 가이드가 범위 밖이었다.
Grok 이 같은 추출기로 잰 갈림:

    declared  = ssh_exec, ssh_exec_shell, ssh_list_hosts, ssh_tunnel_close, ssh_tunnel_list, ssh_tunnel_open
    mentioned = ssh_exec, ssh_exec_shell, ssh_list_hosts, ssh_tunnel_open
    missing   = ssh_tunnel_close, ssh_tunnel_list        (300행이 `close`·`list` 로 줄여 썼다)

처방: 동치(포함 아님)를 가이드로 넓힌다. 1-C 가 `ssh_upload`·`ssh_download` 를 더하면 가이드가
그 이름을 적을 때까지 빨강이다 — **그것이 잠금이다.** 단, 집합 게이트는 "툴 **둘이**" 라는
문장을 잠그지 않는다(여섯 이름이 어디든 있으면 초록) — 문장은 판단이다.

### G2 · 가이드가 닫힌 [B-104] 를 "아직" 으로 적는다 · MED · 저자 발견(1차 위임 중) · 재현됨

`operator-guide.md:322` — "`CONFIG_INVALID` … 어느 규칙인지는 아직 안 알려준다([B-104])".
실물 CLI 를 나쁜 설정으로 띄웠다:

    SENTINEL_SSH_CONFIG=<bad.json> node packages/mcp-server/dist/cli.js < /dev/null
    [CONFIG_INVALID] 부팅 실패: 설정 검증 실패
      - "policy.autoAllow.0: Unrecognized key: \"argPattern\""
      - ": Unrecognized key: \"bogusTopKey\""
    EXIT=1

5-c 는 `CLAUDE.md`·`GOVERNANCE` 만 보고 `OPEN_CLAIM` 에 `아직` 이 없다 — **범위로도 어휘로도**
못 잡았다. 같은 `claimUnits`·`staleIn` 로직으로 따로 쟀다 — 저자는 여섯 문서(CLAUDE ·
GOVERNANCE · 가이드 · README 두 벌 · SECURITY), Grok 은 앞의 셋:

    어휘 그대로     무는 단위 0   (저자 6문서 · Grok 3문서 같음)
    어휘 + 아직     무는 단위 1   → operator-guide.md:322  B-104=DONE   (둘 다 같음)
    `아직` 을 담은 단위   가이드 3 · README.ko 2 · SECURITY 1 · CLAUDE·GOVERNANCE 0
                          — 나머지는 B-ID 가 없어 안 문다(가이드 6행 배포 · 312행 exec 대 터널)

오탐 0. 처방: 둘 다(범위 + 어휘) — 어느 하나만으로는 이 행을 못 잡는다.

### R1 · N3 는 혼자 간다 · Grok

N3 는 호스트키 신뢰 화면(불변조건 2 의 유일한 복구 경로)이고 G1·G2 는 산문이다. 한 PR 에
묶으면 확인 화면의 diff 가 문서 리뷰 밑에 깔린다. 화면을 먼저 고치면 가이드 302행은 그것으로
참이 된다.

## 반영 — N3 (TDD)

    RED    trust-cli 1 failed | 17 passed   `expected [] to have a length of 1 but got +0`
           (--replace 확인 화면에 등록된 지문이 아예 없다)
    구현   showBoth 헬퍼 — 거절 화면과 교체 확인 화면이 같은 두 줄을 그린다
    GREEN  trust-cli 18 passed · 전체 1644 passed | 3 skipped · exit 0 (직전 1642)

**저자가 그 과정에서 더 큰 공백을 찾았다** — 하네스가 실행이 끝난 뒤의 stderr 전체를 봤고,
등록 뒤 「등록했다: … 지문」 이 지문을 다시 찍는다. 수정 **전** 코드에서 잰 기준선:

    E1  첫 등록의 확인 화면에서 지문을 지운다(키 타입은 남긴다)   SURVIVED  16 passed  restored=true

그래서 시험은 `readLine` 이 불리는 **순간의 화면**을 잡는다(첫 등록 · `--replace` 둘 다).

### mutation — 원본을 메모리에서 되쓰고 바이트 대조 (`restored=true`), 커밋 a8bc3c3 위

    E1  첫 등록 확인 화면에서 지문을 지운다          KILLED  (수정 전 SURVIVED 16/16)
    M1  --replace 화면을 초판으로 — 제시된 키 하나만   KILLED
    M2  이름표는 두고 두 값을 맞바꾼다               KILLED  (--replace 시험만 잡았다 ↓)
    M3  등록된 쪽의 키 타입을 지운다                 KILLED
    M5  거절 화면만 헬퍼 밖으로 풀어 값을 맞바꾼다    HEAD 시험 SURVIVED 18/18 → 줄 단언 추가 뒤 KILLED

**M5 가 이 라운드 반영분의 값이다.** M2 를 잡은 것은 새 `--replace` 시험 하나였다 — 두 화면이
`showBoth` 를 공유하므로 한 시험이 둘을 덮는다. 그러나 그것은 **지금의 구조**에 기대는 것이고,
거절 화면을 다시 풀어 쓰는 순간 그 화면은 아무 시험도 안 받는다. HEAD 판 시험을 gitignore 된
자리에 복사해 같은 mutant 를 걸어 공백을 눈으로 봤고, 거절 화면 시험에 "이름표와 값이 같은
줄" 을 붙였다.

## 무너지지 않은 것

- **열린 헤더 집합**이 저자와 Grok 의 독립 계수에서 같았다(위 R89-0).
- **N2 는 할 일이 없다** — 저자 반박을 Grok 이 받아들였다(아래).
- 가이드에서 저자가 대조해 **참이었던 것**: 58-59(교대 중복은 통과 · 경고는 `server.ts` 799-811) ·
  219(상태 파일 `0o600` — `chain.ts`) · 247(`maxConcurrent` 하한 1 — `schema.ts:486`) ·
  179-182(`trust: ok` 는 항목 존재만 — `list-hosts.ts`) · 15(`typecheck` = `tsc -b`).
- `cli.ts` 머리 주석(20-23)은 N3 뒤에도 참이다 — 맨 `trust add` 가 나란히 보이고 거절한다.
- **[B-87]**(취향) · **[B-141]**(설계 먼저) · **[B-16]**(입력 0) · **[B-26]·[B-115]**(사건 조건 없음) ·
  **[B-133]**(지표 채널 먼저) — 라운드83·85 판정 유지. **[B-112]·[B-142]** 재론 없음.
- **1-C 계획은 새 소유자 결정 없이 쓸 수 있다**(Grok) — 스펙이 풀 키 `(tenantId, hostId,
  credFingerprint)`(461 · 935-939) · idle 60초(822) · T7/T8(1196-1199) · 전송 fail-closed(734-736)를
  이미 적는다. [B-61] 의 계획 쪽 표기(`경계` 토큰)를 그 계획이 처음 들일 수 있다 — 단 표기된
  태스크가 생기기 전에 게이트를 켜면 [B-16] 처럼 공허하다.
- **[B-19]** 잔여 중 리터럴 `writeSync(1, …)` 는 린트로 잡을 수 있다(Grok) — 계산된 `fs[name](1, …)`
  은 건전한 규칙이 없어 `DONE-PARTIAL` 은 남는다. 첫 셋에는 안 든다.

## 저자 반박

- **N2(stdin EOF 중 elicitation)를 (A) 로 둔 1차 판정** — 그 리스너는 SDK 코드
  (`stdio.mjs:75-76`)이고, 우리 쪽 거부 매핑은 이미 시험이 죽인다(`approver.test.ts:112` ·
  `tunnel-approver.test.ts:136`). 리스너가 없어도 60초 요청 타임아웃이 `elicitInput` 을 거부시키고
  그 거부는 여전히 DENY 다 — 허용 경로가 열리지 않는다. 시험은 `node_modules` 를 고정할 뿐
  경계 귀결이 없다. **2차에서 Grok 이 받아들였다.**

## 저자 사고

1. **변이 러너가 첫 시도에서 대상을 못 찾았다** — `trust-cli.ts` 는 CRLF 인데 대상을 LF 로
   적었고, 대상 줄이 4칸 들여쓴 121행의 부분 문자열이기도 했다. 러너의 「정확히 1회가 아니면
   실패」 가 `TARGET COUNT 0` 으로 멈췄다 — **안 물은 변이를 사멸로 오독하지 않았다.** 이후 러너는
   명세를 LF 로 받아 파일의 줄 끝으로 맞추고, 대상은 바로 윗줄(「가 제시한 호스트 키:」)까지 넣어
   유일하게 만들었다. 역슬래시는 `String.fromCharCode(92)` 로 조립했다.
2. **Grok 실행이 저장소에 `bash.exe.stackdump` 를 또 남겼다**(`filesChanged`) — 지웠고 커밋하지 않았다.
