# 라운드102 — 전송 설계 사전: 로컬 경로와 천장 (1축)

- **날짜**: 2026-10-29
- **축**: 단 하나 — **"설계 §4(로컬 입력 규칙 · `localRoot` 부팅 판정 · 천장의 경로 규칙과 정체 규칙)와 §3-4(다운로드는
  새 파일만)가 승인 accept 에도 천장을 닫는가 — 미리 깔린 링크와 **경주** 둘 다에 — 그리고 §4-5 의 「일반 범위의 경주는
  이식 가능한 Node 로 닫을 수 없다」 가 맞는가"**
- **대상**: 설계 초안(브랜치 `1c-transfer-design` · 커밋 `250f83b`) §3-2 · §3-4 · §4 · 결정 메모 결정 3 · `config/load.ts`
  `configPath` · `state-permissions.ts` `stateDirOf` · `server.ts` 감사 경로 · `ssh/exec.ts` `resolveAuth`
- **수단**: `grok_build_delegate` · `sandbox: read-only` · 새 세션 `c1c13de4-5de6-457c-b1b4-c5ab4d8232ca` · Windows 호스트
- **기준선**: 라운드101(원격 순서와 기록)과 독립이다

## 판정

> `VERDICT: local ceiling holds under links and races = NO; must-fix = LC-1, LC-2; section 4-5 closable with portable Node = NO`

**첫 위임은 900초 타임아웃** — [B-86] 처방대로 같은 세션을 이어 "보고만" 회수했다(1턴). Grok 은 경주 프로브를
**써 놓고 실행하지 못했다**(`%TEMP%\sentinel-lc-probe\probe.cjs` 가 미실행으로 남았다고 스스로 밝혔다). 그래서 아래
두 발견은 **실행 증거가 아니라 설계 문장에서 나온 것**이다 — 저자가 문장을 다시 읽어 확인했다(정체 집합이 문장 그대로
직속 항목뿐이었다). 래퍼가 "이 위임이 커밋을 만들었다" 고 경고했는데 HEAD 를 움직인 것은 라운드 도중 저자가 만든
`250f83b` 하나였다(`git log fc4db77..HEAD` 로 확인 — 되돌리지 않았다).

## 결과 — 둘 다 반영

### LC-1 · 중첩된 천장 파일이 정체 집합 밖에 있다 · HIGH · conf 68 — 반영

- **위치**: 설계 §4-4 — 천장은 설정 디렉터리 **트리 전체** + `identityFile` 인데, 업로드 정체 규칙은 `nlink === 1` +
  `(dev, ino)` 가 설정 · 상태 · `state/audit` 의 **직속 항목**과 `identityFile` 에 없을 것이었다. 같은 절이 "재귀로 걷지
  않는다 · 더 깊은 곳은 경로 접두가 덮는다" 고 적었다.
- **주장 vs 실제**: `config/nested/secret` · `state/extra/x` · `state/audit/archive/old.jsonl` 은 천장 안인데 집합에 없다.
  접두 판정은 `open` 전의 `realpath` 에 걸리고(§3-2), §4-5 가 정션 바꿔치기를 바로 그 사이에 둔다. 정션은 `nlink` 를
  올리지 않는다 — §4-4 의 모든 검사가 통과하고 그 inode 가 읽힌다. §4-5 의 "천장도 경주에 닫힌다" 는 그 문장 그대로
  거짓이었다.
- **재현**: 실행 안 함(Grok). 저자가 설계 문장으로 확인했다.
- **반영**: 정체 집합 = 설정 디렉터리 **트리의 모든 파일**(링크를 따르지 않는 `lstat` 순회) + `identityFile`. 항목
  **4,096** 을 넘으면 그 전송을 거부한다(부팅이 아니라 전송 — 새 부팅 실패를 만들지 않는다). §4-4 · §4-5 · §10 · §12 의 3.

### LC-2 · 다운로드 스캔도 직속 항목만 본다 · HIGH · conf 66 — 반영

- **위치**: 설계 §3-4 · §4-4 — `wx` 로 만든 뒤 세 디렉터리의 직속 항목에서 자기 inode 를 찾는다.
- **주장 vs 실제**: 부모가 설정 트리의 **중첩 디렉터리**인 새 파일은 직속 항목이 아니라 스캔이 못 보고, 쓰기가
  진행된다. 로컬 디렉터리 판정은 승인 **전**이고 `wx` 는 승인 **뒤**라 사람을 기다리는 시간이 통째로 그 창 안이다.
  덧붙여 §3-4 가 "덮어쓰지 않는" 이유로 든 "rename 이 대상을 다시 해석해 임시 파일을 설정 디렉터리 안으로 옮긴다" 는
  **재지 않은 주장**이라고 짚었다 — `wx` 는 그것이 재어질 때까지 유지하라.
- **반영**: 다운로드 스캔도 트리 전체(LC-1 과 같은 순회 · 같은 상한). §3-4 의 rename 문장은 "두 번째 해석이 판정과
  다른 디렉터리를 가리킬 수 있는지는 OS 내부 순서에 달렸고 **재지 않았다** — `wx` 는 두 번째 해석이 없다" 로 고쳤다.
  `wx` 형태는 그 주장이 참인지에 기대지 않는다.

## 실행하지 못한 것 — 저자가 쟀다

Grok 의 (3)(입력 규칙 · 부팅 판정)과 (4)(이식 가능한 닫힘)는 "not run" 이었다. 짧고 결정적인 측정이라 저자가 쟀다 —
`scratchpad/r102-local-input-probe.mjs`(저장소 밖) · Windows 11 · node v22.18.0:

    realRoot = C:\Users\<사용자>\AppData\Local\Temp\r102-Bb6fRe\TransferRoot
    [8.3] short name = "AVERYV~1"
    [8.3] realpath(short/Report.txt) = …\TransferRoot\averyveryverylongdirectoryname\Report.txt
    [case]  realpath(lower) = …\TransferRoot\averyveryverylongdirectoryname\Report.txt
    [dot]   realpath("Report.txt.") = ERR ENOENT
    [space] realpath("Report.txt ") = ERR ENOENT
    [ads]   realpath("Report.txt:s") = ERR ENOENT
    [dev]   realpath(root/CON) = ERR ENOENT
    [dev]   realpath(root/nul.txt) = ERR ENOENT
    [4] fs.constants.O_NOFOLLOW = undefined

- 8.3 짧은 이름과 대소문자 별칭은 `realpathSync.native` 가 실제 이름으로 푼다 — 포함 판정이 풀린 값끼리 비교하므로
  별칭이 경계를 넘지 못한다. 끝 점 · 끝 공백 · 스트림 · 장치 이름은 `ENOENT` 다(닫힌 쪽 · 입력 규칙도 따로 거부한다).
- **Windows 에는 `O_NOFOLLOW` 가 없다.** 같은 프로브의 `/proc/self/fd exists = true` 는 **procfs 가 아니었다** — Windows
  node 에서 `/proc/self/fd` 는 `D:\proc\self\fd` 로 풀리고, 그 자리에 다른 프로젝트의 Maven 출력이 남긴 파일(`1`)이
  있었다(저장소에는 `/proc/self` 참조가 없다 — 건드리지 않았다). 그래서 그 줄은 증거로 쓰지 않는다. 리눅스의
  `/proc/self/fd/<fd>` 는 연 파일의 실제 경로를 주지만 **이 호스트에서 재지 않았다** — 설계 §4-5 는 그것을 소유자
  질문의 선택지로만 둔다.
- **경주 계수(정체 규칙이 경주에서 천장 inode 를 0 건 통과시키는가)는 아무도 재지 않았다.** 정체 규칙은 fd 의
  inode 를 보므로 구성상 참이지만, "구성상 참" 은 이 저장소에서 증거가 아니다 — 구현의 착수 게이트 3 이 주입 fs 로
  그 자리를 시험한다(설계 §12 의 3).

## 무너지지 않은 것 (Grok · 읽기)

- 설계대로면 설정 · 상태 · 감사 디렉터리의 직속 항목과 각 `identityFile` 은 정체 집합에 든다(경주는 미실행).
- 로컬 부팅 판정은 `canonicalAbsPathIssue` 를 부르지 않게 적혀 있다 · `PATH_PROTECTED` 는 승인 화면 **앞**이다 — 승인이
  천장을 여는 길은 없다. 다만 LC-1 의 경로는 그 검사들을 **통과하는** 경로라 화면이 그 바이트에 대해 뜰 수 있었다.
- 알려진 것(재시험 안 함): bigint `ino` · 권한 없는 정션·하드 링크 · 하드 링크를 통한 `w` · 있는 정션·하드 링크 이름의
  `wx` `EEXIST`.

## 저자 사고

1. **빌더의 비용 질문을 받으며 보증을 줄였는데 보증의 문장은 그대로 두었다.** 빌더 점검 5(홈을 걷는다)에 답하려고
   정체 집합을 직속 항목으로 줄였고, 그러면서 §4-5 의 "천장도 경주에 닫힌다" 를 고치지 않았다. 비용을 줄이는 수정은
   **그 수정이 깎은 주장**을 같이 찾아야 한다 — 이 저장소의 「주석이 주장하는 성질은 그 자리에서 참인가」와 같은
   질문이 설계 문장에도 선다. 상한(크게 실패)이 비용 문제의 올바른 답이었다.
2. **이유 하나를 재지 않고 썼다.** "rename 이 대상을 다시 해석해 옮긴다" 는 그럴듯한 OS 서술이었고 측정이 없었다.
   결론(`wx`)은 그 이유 없이도 서므로 이유를 "재지 않았다" 로 낮췄다.
3. **프로브 한 줄을 증거로 읽을 뻔했다.** `/proc/self/fd exists = true` 는 Windows 에서 다른 것이었다 — 경로 문자열이
   플랫폼마다 다른 곳을 가리킨다는 것이 바로 이 설계가 다루는 문제다.
