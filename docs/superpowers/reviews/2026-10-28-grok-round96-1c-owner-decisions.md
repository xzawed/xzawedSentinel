# 라운드96 — 1-C 착수 전 소유자 결정 목록 (1축)

- **날짜**: 2026-10-28
- **축**: 단 하나 — **"1-C(전송 · 커넥션 풀 · 메타테스트)를 착수하기 전에 소유자가 정해야 하는 것은
  무엇인가 — 각 결정의 선택지 · 권고 · 근거 실측"**
- **대상**: `GOVERNANCE.md` §2 · §2-1 · §5 · 스펙 §3-1 · §4-2 · §5-1~5-3 · §6-2 「전송 경로 정책」 ·
  §6-5 · §7-1 · §7-3 · §9 · §10 · `ssh/exec.ts` · `ssh/tunnel-connect.ts` · `types.ts` ·
  `config/schema.ts`(`TransferSchema`) · `tool-types.ts` · 백로그의 1-C 표기 열린 항목
- **수단**: `grok_build_delegate` · `sandbox: read-only` · `timeout_ms: 900000`
- **기준선**: `main` `b64d345` · 브랜치 `1c-owner-decisions`
- **동기**: `CLAUDE.md` — 다음 한 걸음을 혼자 고르지 않는다. 라운드94 판정이 "then 1-C plan" 이고,
  1-T 는 결정 메모([slice1t-owner-decisions](../specs/2026-09-11-slice1t-owner-decisions.md))가 설계보다 먼저였다.

## 저자 실측 — Grok 위임과 병행 (Grok 샌드박스는 sshd 를 못 띄운다)

환경: Windows 호스트 · node v22.18.0 · ssh2 1.17.0 · Docker 29.9.2 · `sentinel-sshd:test`(alpine:3 ·
OpenSSH · `Subsystem sftp internal-sftp`). 프로브는 스크래치패드의 `sftp-probe.mjs` ·
`pool-cost-probe.mjs` — 컨테이너를 띄우고 `finally` 에서 지운다. **Grok 에게는 이 결과를 주지 않았다**
(가설을 건네면 확인만 돌아온다).

### S1 · SFTP `realpath` 와 쓰기의 심링크 의미론

    "/srv/root/sub/nonexistent.txt" -> "/srv/root/sub/nonexistent.txt"   없는 마지막 조각은 받는다
    "/srv/root/nodir/x.txt"         -> "ERR 2 No such file"              없는 중간 디렉터리는 실패
    "/srv/root/escape/passwd"       -> "/etc/passwd"                     디렉터리 링크를 푼다
    "/srv/root/victim-link"         -> "/home/tester/victim"             파일 링크를 푼다
    "/srv/root/sub/../../../etc"    -> "/etc"                            .. 를 접는다
    "relative.txt"                  -> "/home/tester/relative.txt"       상대 경로는 홈 기준
    writeFile('/srv/root/victim-link') → victim now: "OVERWRITTEN-VIA-LINK\n"   쓰기는 링크를 따라간다

### S2 · 배타 생성(`wx` = CREAT|EXCL)이 막는 것과 못 막는 것

    wx existing link     ERR code=4 Failure     victim2 still "v2\n"
    wx dangling link     ERR code=4 Failure     nowhere created? false
    wx existing file     ERR code=4 Failure
    wx new file          OPENED
    wx via linked parent OPENED                 planted outside? true

마지막 조각의 링크는 `wx` 가 막는다. **중간 디렉터리의 링크는 못 막는다** — 미리 깔린 것은 `realpath`
검사가 잡지만, 검사와 `open` 사이의 바꿔치기는 SFTP v3 에 `O_NOFOLLOW` 가 없어 닫을 수 없다. 서버 확장
목록: `posix-rename · statvfs · fstatvfs · hardlink · fsync · lsetstat · limits · expand-path · copy-data ·
home-directory · users-groups-by-id`. 거부 사유는 셋 다 **같은 `code=4 Failure`** 다 — "이미 있다" 와 다른
실패를 상태 코드로 가르지 못한다. 그리고 `/tmp` 는 `drwxrwxrwt` 다 — 스펙 §6-2 예시의 `/tmp/sentinel` 은
누구나 쓰는 디렉터리 아래에 루트를 둔다.

### S3 · 커넥션 풀의 값과 동시성 (루프백 — 실망의 왕복은 더 붙으므로 **하한**)

    per-call connect+exec  median 296.2 ms  (n=20)
    reused   exec only     median 88.0 ms  (n=20)
    12 concurrent channels on one connection: 9 ok, 3 rejected — first: (SSH) Channel open failure: open failed
    sshd -T maxsessions: maxsessions 10

T7 의 "동일 호스트 동시 호출 시 인스턴스 1개" 를 그대로 만들면 **동시 호출 열 개 근처에서 지금은 없는
실패가 생긴다**(지금은 호출마다 연결이라 `MaxSessions` 에 안 걸린다).

## 판정

> `VERDICT: owner decisions = 3; start with meta-tests; blocked until decided = D1 D2 D3`

세션 `99f4349c-dfb0-431a-ad75-eab5024f9c1a` · 35턴 · 타임아웃 없음. 셋 다 **호스트에서 재현했다**(아래 각 항목의
「재현」). Grok 이 고른 모양은 1-T 의 `hostId:remotePort` 와 같다 — **스펙 문장 자체가 구멍**이고, 글자 그대로
만들면 T8 의 자연스러운 시험(이미 밖을 가리키는 링크는 거부)은 **초록인 채** 둘 다 뚫린다.

## 결과

### D1 · `realpath` 가 감사보다 먼저 원격에 닿는다 — 불변조건 1 이 SFTP 를 말하지 않는다 · conf 93

- **위치**: 스펙 §5-1(`slice1-design.md:426-430`) — 순서는 `assemble → vet → approve → audit.begin → execute`
  이고 `assemble` 이 SFTP `realpath` 를 한다. `GOVERNANCE.md:35-39` 의 불변조건 1 은 `execute` 와 터널 open 만 적는다.
- **주장**: 글자 그대로 만들면 **감사 `begin` 전에** 인증된 SFTP 채널을 열고 요청을 보낸다
  (`ssh2/lib/protocol/SFTP.js:1276` `realpath`). `begin` 이 던질 때 `adapter.exec` 가 안 불렸는지 보는 시험은
  초록이다 — 탐침은 exec 가 아니다. 문면상 위반도 아니다.
- **선택지**: 가) 불변조건 1 에 SFTP 문장을 더하고 `realpath` 를 전용 append 뒤로 옮긴다(대가: 사람은
  모델이 적은 경로를 승인한다) · 나) 감사 전 탐침을 위협 모델 밖으로 선언(대가: 기록 없는 존재 오라클) ·
  다) `audit.begin` 을 `sourceKind:'exec'` 로 재사용(대가: 기록이 exec 라고 거짓말하고 `pipeline.ts:495-518`
  의 exec 세션 grant 를 탄다 — 그 범위에는 경로도 `wireHash` 도 없다). **Grok 권고: 가.**
- **재현**: 스펙 두 자리를 읽어 확인했다. 오라클은 저자 S1 이 이미 잰다 — 없는 중간 디렉터리는
  `ERR 2 No such file`, 있는 것은 경로를 돌려준다. 그 차이가 모델에게 돌아가면 **승인·감사 없는 존재 탐침**이다.

### D2 · `realpath` 문자열은 바이트를 받는 파일이 아니다 · conf 94

- **위치**: 스펙 §4-2 `remotePathAbsolute`("SFTP realpath 결과") · §10-2 T8(`:1212`). ssh2 는 그 문자열을
  다시 연다(`SFTP.js:2281`, 플래그 `w`). `OPEN_MODE`(`SFTP.js:93-100`)에 `NOFOLLOW` 가 없다.
- **주장**: 검사한 순간의 경로와 쓰는 순간의 경로가 같은 이름의 다른 파일일 수 있다. **풀이 없어도 된다** —
  원격 계정이 SSH 사용자 자신이라, 같은 호스트에 대한 `ssh_exec` 하나가 바꿔치기를 할 수 있다.
- **선택지**: 가) 창을 선언한다(§9-2 와 같은 부류) — "유일한 진실" 을 보장으로 쓰지 않는다 · 나) `O_NOFOLLOW`·
  전용 연결·잠금으로 닫겠다고 약속(대가: ssh2 가 표현 못 하고, 두 번째 TCP 연결은 inode 를 고정하지 못한다) ·
  다) SFTP 를 버리고 승인된 exec 로 전송(대가: §3-2 가 뺀 셸 경로, §9-17 그대로). **Grok 권고: 가 —
  `sftp.ts` 보다 이 문장을 먼저 고친다.**
- **재현**(`d2-race-probe.mjs`, 실 sshd — 검사 뒤 바꿔치기를 손으로 끼웠다):

      [w]  realpath /home/tester/jail/file -> /home/tester/jail/file  underJail=true
      [w]  write same string -> WROTE         secret now: "PWNED-VIA-FROZEN-PATH(w)\n"
      [wx] realpath /home/tester/jail/file2 -> /home/tester/jail/file2  underJail=true
      [wx] write same string -> ERR code=4 Failure      (secret 그대로)
      중간 디렉터리 바꿔치기 (wx) -> WROTE    planted outside: "PLANTED-VIA-PARENT\n"

  **Grok 이 안 본 축 하나**: 배타 생성(`wx`)은 마지막 조각의 바꿔치기를 **닫는다.** 중간 디렉터리는 못 닫는다.

### D3 · `localRoot` 는 `remoteRoots` 의 계약을 받지 않는다 · conf 91

- **위치**: 스펙 §6-2:734 와 T8 은 원격 쪽만 `realpath` 한다. `localRoot` 는 `z.string().min(1)`
  (`schema.ts:398-400`)이고 부팅 refine 은 `remoteRoots` 만 돈다.
- **주장**: 루트 자체가 검증되지 않아 정규화하는 `..` 가드가 **루트를 다른 곳으로 겨눈다**
  (`path.win32.normalize('C:/w/../.sentinel-ssh/state')` → `C:\.sentinel-ssh\state`). 로컬 쪽은 ssh2 가
  `fs.open` 으로 열어(`SFTP.js:2254` · `:2281`) 링크를 따라간다. 그리고 상태 디렉터리가 `localRoot` 아래면
  **승인 한 번으로 신뢰 저장소를 덮는다** — [B-131] 은 그 디렉터리를 쓸 수 있는 OS 사용자를 범위 밖으로 둔 것이지
  **모델이 이 프로세스를 그리로 겨누는 것**을 덮지 않는다.
- **선택지**: 가) 플랫폼별 절대·정규 술어로 부팅 검사(`canonicalAbsPathIssue` 는 POSIX 라 `C:/w` 를 거부한다 —
  부르지 않는다) + 전송 시점 `realpath` 후 링크 거부 + 상태 디렉터리 **하드 거부**(`allowOpen` 같은 천장) ·
  나) §6-2 의 문자열 접두 + `..` 가드만 두고 로컬 링크를 범위 밖으로 선언 · 다) `canonicalAbsPathIssue` 재사용
  (Windows 루트를 거부). **Grok 권고: 가.**
- **재현**(`d3-local-probe.mjs`, Windows 호스트 · 관리자 권한 없음):

      control (no transfer)                  ACCEPTED
      remoteRoots ['/srv/app/../..']         REJECTED CONFIG_INVALID
      localRoot "C:/w/../.sentinel-ssh/state" ACCEPTED   "./out" ACCEPTED   "relative" ACCEPTED
      localRoot "C:\\Users\\x\\.sentinel-ssh" ACCEPTED   "/" ACCEPTED
      junction created true · string-under-root true · read through junction OUTSIDE-SECRET
      write through junction PLANTED · realpathSync.native → …\outside\secret.txt · file symlink EPERM

  **Grok 의 관측보다 나쁘다** — Grok 은 Windows 에서 `symlinkSync` 가 `EPERM` 인 것을 보고 컨테이너로 갔지만,
  **디렉터리 정션은 권한 없이 선다.** 미리 깔린 정션은 `realpathSync.native` 가 드러내므로 검사가 잡는다.

## Part B — Grok 이 빌더 몫으로 분류한 것

- 풀 조회 키는 **연결 전에** 설정의 인증 재료를 해시한 것 — agent 는 `USERAUTH` 안에서만 키를 고른다
  (`client.js:418-449`). 저자 S4 와 같은 결론이다.
- T7 의 abort 는 **채널**을 닫는다 — `client.end()` 는 같은 `Client` 의 형제 채널을 전부 죽인다.
- 포함 판정은 `root + 구분자` — `allowlist.test.ts` 에 이미 있는 형제 접두 사례를 옮긴다.
- 전송은 **새 감사 이벤트**다 — `begin.sourceKind` 를 넓히지 않고 exec 범위로 `grant.find` 하지 않는다.
- `dependency-cruiser` 는 들이지 않는다 — `resolver-singleton.test.ts` 가 `packages/` 를 걷는 방식으로 import 를 걷는다.
- §8 재시도 큐는 만들지 않는다 · idle TTL 60초 유지 · 전송은 항상 승인 · 터널은 자기 `Client` 를 유지한다.

## Part C — 1-C 표기 열린 백로그

B-133 · B-141 · B-16 · B-61 · B-14 **전부 1-C 슬라이스 밖**이라고 판정했다 — 각각 운영 지표 채널이 먼저 ·
append-only 체인에 정직한 재시도가 없다 · 남은 게이트에 입력 토큰이 없다 · 리뷰 파일 검사는 전송을 바꾸지
않는다 · 런북(호스트키 불일치는 이미 가이드에 있다).

## 무너지지 않은 것

- **T8 의 자연스러운 시험은 맞다** — 이미 밖을 가리키는 링크는 `realpath` 검사가 거부한다(Grok · 저자 S1 둘 다).
  결함은 그 시험이 **틀린 것**이 아니라 **보지 못하는 것**(검사 뒤 바꿔치기 · 로컬 쪽 · 루트 자체)에 있다.
- 스펙 §6-2 의 "전송은 항상 승인" 과 불변조건 4 의 exec 한정 세션 grant 는 서로 어긋나지 않는다 — 전송은
  세션 창 안에서도 매번 묻는다. 위험은 빌더가 exec 의 `begin`·grant 를 재사용할 때만 생긴다(D1 다).
- 풀의 idle TTL 상수 60초와 터널의 독립 `Client` 는 Grok 이 손댈 이유를 찾지 않았다.

## 저자 사고

**첫 D3 프로브가 전부 무효였다.** `parseConfig` 에 JSON **문자열**을 넘겨 대조군(전송 절 없는 설정)까지
`REJECTED` 가 났다 — 사유는 `expected object, received string`. 대조군을 같이 찍지 않았다면 "`localRoot`
변종이 전부 거부된다" 로 읽혔을 것이고, **Grok 의 D3 를 반박했다고 적었을 것이다.** 객체로 고쳐 대조군
`ACCEPTED` 를 본 뒤에야 판정을 읽었다.

**브리핑의 「이미 알려진 것」에 거짓이 하나 있었다**(메타테스트 착수 중 발견, 2026-10-29). Grok 에게
"`resolve()` 단일 호출 = `resolver-singleton.test.ts`" 라고 주고 재보고하지 말라고 했다. 그 파일은 해석기
**구현**이 하나인지를 볼 뿐 **호출 사이트**를 세지 않고, `src` 에는 호출이 **둘**이다(`pipeline.ts:377` ·
`server.ts:339` 터널 열기). 확인하지 않은 전제를 "알려진 것" 으로 건네면 **Grok 이 그 자리를 아예 보지
않는다** — 이 라운드의 T4 공백 수가 셋으로 나온 것은 그 때문이다(실제는 넷 — [B-157]).

### S4 · agent 인증은 "선택된 키" 를 연결 **뒤에야** 안다

`node_modules/ssh2/lib/client.js:364-370` — `USERAUTH_SUCCESS` 는 `this.emit('ready')` 만 하고 어떤 키가
통했는지 싣지 않는다(`curAuth` 는 클로저 지역). 스펙 §7-3 의 `credFingerprint` 는 agent 면 "선택된
공개키의 SHA-256 지문" 인데, **풀 조회는 연결 전에** 키가 있어야 한다. 그 정의 그대로는 조회 키가 될 수 없다.
