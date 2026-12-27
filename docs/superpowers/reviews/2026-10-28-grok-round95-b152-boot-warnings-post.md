# 라운드95 — 부팅 경고 배선이 부팅을 깨거나 운영자를 잘못 이끄는가 (B-152 사후 · 1축)

- **날짜**: 2026-10-28
- **축**: 단 하나 — **"새로 배선한 상태 파일 점검과 위험 argv0 경고가, 어떤 입력이나 파일시스템
  상태에서 부팅을 깨거나(던짐 · 종료 · stdout) 운영자에게 틀린 것을 말하는가(가짜 경고 · 놓친 경고)"**
- **대상**: 커밋 1f48cbb · 29d8560 — `packages/mcp-server/src/state-permissions.ts`(새 파일) ·
  `server.ts` `main` · `cli.ts` `runTrust` · `packages/core/src/config/permissions.ts` ·
  시험 `state-permissions.test.ts` · `boot.test.ts` · `test/integration/cli-smoke.test.ts`
- **수단**: `grok_build_delegate` · `sandbox: read-only`
- **기준선**: 브랜치 `b152-boot-warnings` · `npm run check` 초록 (41 files · 1661 passed · 5 skipped)
- **왜 필수인가**: 상태 파일 표면이다(라운드94 Q2). 그리고 이 변경은 **모든 부팅**이 지나가는
  자리에 코드를 더했다 — 던지면 불변조건 9 와 무관한 이유로 서버가 안 뜬다.
- **세션**: `59d59210-c4ba-4dea-b203-a489ebb038a7` — "명령 ~20개 뒤 보고" 를 걸었는데도 900초에
  죽었고, 이어서 보고만 회수했다.
- **저자의 독립 판독(위임 중)**: 8.3 짧은 이름을 의심했지만 이 호스트의 홈(`C:\Users\<사용자>`)은
  짧은 이름이 따로 없어 재지 못했다. Grok 이 `C:\PROGRA~1` 로 쟀다(B152-1).

## 판정

> `VERDICT: the boot warnings are safe to ship — NO`

넷 다 **가짜 경고 · 놓친 경고 · 시험 공백**이고, 부팅을 깨는 것은 없었다(아래 「무너지지 않은 것」).
셋을 고쳤고 하나는 반박했다.

## 결과 — 재현함

### B152-1 · 8.3 짧은 이름이 같은 자리를 「프로필 밖」 으로 만든다 · MED · 재현됨 → 고침

    fs.realpathSync('C:\\PROGRA~1')          → C:\PROGRA~1
    fs.realpathSync.native('C:\\PROGRA~1')   → C:\Program Files
    checkStatePermissions(짧은 표기 파일, { home: 긴 표기 })   → OUTSIDE_HOME

JS 구현은 짧은 이름을 펼치지 않는다. 홈과 파일이 다른 표기로 오면(`TEMP` 가 짧은 이름인 러너는
흔하다) 같은 디렉터리를 밖이라고 오진한다. → `realpathSync.native`.

### B152-2 · `..` 로 시작하는 이름을 부모로 읽는다 · LOW · 재현됨 → 고침

    ..tools 는 이름이다(홈 아래)   rel="..tools\\state\\local.json"   → OUTSIDE_HOME   (수정 전)
    통제: 진짜 부모(홈 밖)         rel="..\\other\\state\\local.json" → OUTSIDE_HOME
    통제: 평범한 자식(홈 아래)     rel=".sentinel-ssh\\state\\…"      → quiet

판정 함수(`permissions.ts` 의 `isUnderWin32`)의 `rel.startsWith('..')` 다 — 이 함수는 시험되고
있었지만 **부팅에 배선된 뒤에야 실제로 닿게 됐다.** → 첫 세그먼트가 `..` 일 때만 밖. 같은 관용구가
`trust-store.ts:146` 에도 있지만 거기는 `tenantId` 문법(`^[a-z0-9]…`)이 `.` 으로 시작하는 이름을
막아 도달 불가다 — 손대지 않았다.

### B152-4 · `statMode` 의 catch 를 ENOENT 로 좁혀도 초록이다 · MED · 재현됨 → 고침

Grok: 정션 고리는 `fs.statSync` 가 ELOOP 를 던진다. 시험은 ENOENT · 실재 파일 · 가짜 StateFs 만
봐서, catch 를 좁힌 변이가 산다 — 그러면 고리 하나가 부팅을 종료시킨다(`reportBootFailure`).
→ 심링크 고리(root 로도 재현된다)에서 `statMode` · `resolve` · `stateFileWarnings` 가 던지지 않는 시험.

### B152-3 · 밖을 가리키는 **끊어진** 정션은 조용하다 · LOW · 반박

`state` 정션의 과녁이 없는 `C:\no-such-sentinel-outside` 면 `realpath` 가 실패해 링크 자리(프로필
안)로 판정된다(n=0). **반박한다** — 과녁이 없으면 그 경로로는 파일이 **만들어지지 않는다**(쓰기가
ENOENT 로 실패하고, 감사 기록은 그 실패로 fail-closed 다). 이 경고가 지키는 것은 "남이 읽을 수 있는
자리에 쌓인 상태" 인데 쌓일 수 없는 자리다. 과녁이 실재하는 정션은 잡힌다(`C:\Windows` → n=3, Grok).

## 반영 — TDD

    RED    permissions · state-permissions 2 failed — ..tools 가 OUTSIDE_HOME · PROGRA~1 이 안 펼쳐짐
    구현   isUnderWin32 의 첫 세그먼트 판정 · resolveExisting 이 realpathSync.native
    GREEN  36 passed | 3 skipped(POSIX 전용) · 전체 1663 passed | 6 skipped · exit 0

### mutation — 커밋 6a79a3a 위 (`restored=true`)

    R1 startsWith('..') 로 되돌린다          Windows KILLED · 리눅스 KILLED
    R2 JS realpath 로 되돌린다               Windows KILLED · 리눅스 SURVIVED(축이 없다 — 8.3 은 Windows 뿐)
    R3 statMode catch 를 ENOENT 로 좁힌다     Windows SURVIVED(심링크 시험 skip) · 리눅스 KILLED

리눅스는 `node:22` 컨테이너에 브랜치 HEAD 를 clone 해 **빌드 → 기준선(38 passed · 1 skipped) → 변이**
순으로 쟀다. ⚠ **CI 에는 Windows 잡이 없다** — R2 의 방어는 이 호스트의 `npm run check` 에서만
집행된다. 그 시험은 짧은 이름이 꺼진 볼륨에서는 `runIf` 로 건너뛴다(`C:\PROGRA~1` 이 있을 때만).

## 무너지지 않은 것 (Grok 확인)

- 기본 배치는 조용하다(`C:\Users\<사용자>\.sentinel-ssh\state\local.json` → n=0).
- 대소문자 차이 · 끝 구분자 · 슬래시 · 양쪽 `\\?\` 접두 · 홈에서 시작한 상대 `SENTINEL_SSH_CONFIG` → n=0.
  저장소 디렉터리에서 시작한 상대 경로는 경고했다 — 실제로 프로필 밖이다.
- **던지지도 멈추지도 않았다**: 긴 없는 경로 · 300단 깊이 · `Z:\` · NUL 바이트 · 디렉터리 자리의 파일 ·
  정션 고리 · `NUL` · 끊어진 정션. stdout 스파이 0 바이트 — `[경고]` 는 `io.stderr`·`bio.stderr` 로만.
- `SENTINEL_SSH_CONFIG` 의 개행은 메시지를 세 줄로 가르지만, 그 경로는 열리지 않아 `bootConfig` 가 경고
  앞에서 실패한다(Windows). 환경 변수는 운영자의 것이다.
