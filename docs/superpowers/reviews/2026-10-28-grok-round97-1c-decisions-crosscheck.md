# 라운드97 — 1-C 결정 목록 교차 확인: 저자 목록 대 라운드96 (1축)

- **날짜**: 2026-10-28
- **축**: 단 하나 — **"라운드96 이 세지 않았고 저자만 센 결정 후보 여덟은 소유자 결정인가, 빌더 몫인가,
  실재하지 않는가"** — 그리고 라운드96 D1 처방에 대한 저자 대안 하나를 공격한다
- **대상**: [라운드96](2026-10-28-grok-round96-1c-owner-decisions.md) 의 D1~D3 · Part B 와 같은 범위
- **수단**: `grok_build_delegate` · `sandbox: read-only` · 라운드96 세션 `99f4349c-dfb0-431a-ad75-eab5024f9c1a`
  을 이어서(같은 범위를 이미 읽은 세션이다)
- **기준선**: `main` `b64d345` · 브랜치 `1c-owner-decisions`
- **왜 따로 세는가**: `doc-discipline` — 1차 판정과 교차 확인을 섞지 않는다. 라운드96 은 저자 실측을 **받지 않고**
  독립적으로 목록을 냈고, 이 라운드가 처음으로 두 목록을 맞댄다.

## 판정

> `VERDICT: owner decisions = 3 (A1, A3, A6); merged = A3->D2, A6->D3; dropped = A8`

7턴 · 타임아웃 없음. 라운드96 의 셋(D1~D3)에 **A1 하나가 새 소유자 결정으로 붙는다** — 합치면 넷이다.
A3·A6 은 새 결정이 아니라 D2·D3 의 일부이고, A8 은 저자가 과장한 주장이 반박됐다.

## 결과 — 후보별

### A1 · 업로드 바이트가 승인에 묶이지 않는다 · OWNER · conf 84

승인 화면은 **명령**을 그린다 — `elicit.ts:70-75` 가 `wireHash` · 호스트 · argv · cwd · env · taint **건수**를 싣고
(저자 확인), 스펙 §4-2 의 SFTP `hash` 는 경로 직렬화만 받는다. 불변조건 8 은 `ssh2.exec` 를 이름으로 부른다.
Grok 의 정정 하나: `approver.request` 를 기다리는 동안 모델은 **그 툴 호출 안에** 있으므로 순차 Write 는 그 틈에
못 끼운다 — 그러나 Claude Code 는 툴을 **병렬로** 부르고, 순차여도 화면은 바이트를 한 번도 보여 주지 않는다.
처방은 한 번 읽은 크기·sha256 을 화면과 감사에 싣고 **그 버퍼를** 올리는 것(상한 필수), 아니면 GOVERNANCE 에
"전송 바이트는 불변조건 8 밖" 을 터널 페이로드처럼 적는 것. **소유자 결정이다.**

### A2 · 다운로드와 봉투 · BUILDER · conf 88

스펙 §5-1(`:438`)이 SFTP taint 를 no-op 으로, §6-5 가 `taintId: null` 로 이미 정했다. 나중의 Read 는 클라이언트
자기 툴이라 봉투가 그 바이트를 못 본다. `recentTaints` 는 승인 화면에만 그려지고(`elicit.ts:75`), allow 분기는
승인자를 부르지 않으며(`pipeline.ts:475-476`), 세션 grant 는 그 경고가 꺼진다고 사람에게 말한다(`elicit.ts:7-8`) —
저자가 셋 다 확인했다. **Grok 권고: `ssh_download` 를 두고 §9 에 한 문장.**

⚠ **저자 이견(미반증)**: taintId 가 바이트를 봉인하지 못한다는 것은 맞지만, 그 반박은 exec 출력의 taint 에도 똑같이
성립한다 — exec 도 봉인은 모델 준수에 기대고(§9-11) 출처 표시는 승인 화면뿐이다. 다운로드를 taint 집합에 넣으면
§1-1 의 **출처 표시**가 다운로드에도 선다(화면의 "N건" 에 포함). 비용은 §9-12 의 노이즈뿐이다. 이 이견은 Grok 에게
다시 묻지 않았다 — 설계 사전 라운드의 대상으로 넘긴다.

### A3 · 덮어쓰기 · OWNER · conf 90 → D2 에 합침

Grok 의 로컬 실측(이 라운드): 정션을 거친 `fs.openSync(…, 'wx')` 가 루트 밖에 `PLANTED` · 있는 이름에 `wx` 는
`EEXIST` · `w` 는 `OVER`. 결론: `wx` 는 **마지막 조각 방어일 뿐**이고 재해석 창을 닫지 못한다. 스펙 §6-2 의 예시
루트 `/srv/app/releases` 는 **사람이 갈아끼우는 트리**이므로 **Grok 권고: 덮어쓰기를 허용한다.**

**저자 실측(Grok 이후 — Grok 미검증)**: 그 절충을 없애는 형태가 있다. 임시 이름에 `wx` 로 쓰고
`posix-rename@openssh.com` 으로 덮는다(`a3-rename-probe.mjs`, 실 sshd):

    plain  tmp=WROTE rename=RENAMED -> target is file; content="NEW(plain)"; secret="SECRET"; tmp left=no
    flink  tmp=WROTE rename=RENAMED -> target is file; content="NEW(flink)"; secret="SECRET"; tmp left=no
    adir   tmp=WROTE rename=ERR code=4 Failure -> target is dir; content="(not a file)"; secret="SECRET"; tmp left=yes
    dlink  tmp=WROTE rename=RENAMED -> target is file; content="NEW(dlink)"; secret="SECRET"; tmp left=no
    sdir contents after dlink case: ""
    standard SSH_FXP_RENAME over an existing file: ERR code=4 Failure ; std-target = "old"

`rename` 은 대상 **링크를 따라가지 않고 링크 자체를 바꾼다** — 덮어쓰기와 마지막 조각 안전이 같이 선다. 남는
것은 중간 디렉터리 창(D2)뿐이다. 대가: `posix-rename` 확장이 필수(표준 rename 은 있는 대상을 못 덮는다) ·
디렉터리 대상은 거부되고 임시 파일이 남으므로 치워야 한다 · 원래 파일의 모드·소유자를 잃는다.

### A4 · 전송 크기 상한 · BUILDER · conf 80

§6-5 가 `maxOutputBytes` 와 idle TTL 을 상수로 고정한 것과 같은 꼴 — fail-closed 상수 하나. 호스트별 노브는 새
설정 표면이다. **A1 의 한 번 읽기가 이 상수를 하중을 받는 값으로 만든다.** 숫자는 구현에서 정한다.

### A5 · 풀을 1-C 에서 만들 것인가 · BUILDER · conf 76

이득(296 → 88 ms)과 `MaxSessions 10` 실패는 실재하지만 로드맵 줄을 다시 열 근거는 아니다. `store.get` 은
`verify` 안에서 돌고(`host-verifier.ts:96` — 저자 확인) ssh2 는 그것을 KEX(재키잉 포함)에서만 부른다 — 풀의
`Client` 는 exec 마다 부르지 않는다. 처방: **꺼낼 때 신뢰 blob 을 다시 읽어 다르면 엔트리를 버린다**(그래야
`trust add --replace` 가 보인다) · 나이 상한은 **연결 시점부터 60초**(사용이 연장하지 못하게) · 채널 상한 10 미만 ·
재시도 없음은 §8(`:960` "재시도 없음 (멱등 보장 불가)")이 이미 말한다. agent 키 제거 뒤에도 기존 세션이 사는 것은
보통의 SSH 이고 나이 상한이 묶는다.

### A6 · 로컬 천장을 D3 보다 넓힌다 · OWNER · conf 92 → D3 에 합침

`stateDirOf` 는 `dirname(configPath)/state`(`state-permissions.ts:55-56`)라 상태 디렉터리만 막으면 **부모의
`config.json` 이 남는다.** 호스트의 `parseConfig` 가 `localRoot: C:\Users\x\.sentinel-ssh` 를 받으므로 승인된
다운로드 한 번이 `config.json` 을 바꾸고 **다음 부팅이 새 `autoAllow` 를 싣는다**(핫리로드가 없어 그 자리에서는
안 보인다). 그리고 설정된 모든 `identityFile` 을 `realpath` 뒤 하드 거부해야 한다 — 아니면 그 경로의 업로드가
**개인키 반출**이다. 승인은 두 천장 어느 것도 들지 못한다.

### A7 · 예시 루트 `/tmp/sentinel` · BUILDER · conf 86

Grok 실측(샌드박스 — **저자 미재현**, 빌더 몫이라 결정에 걸리지 않는다): SSH 사용자가 이미 소유한 디렉터리는
sticky `/tmp` 아래에서 남이 못 바꾼다(`other` 의 `mv` → `Operation not permitted`, `ln` → `Permission denied`).
남이 먼저 `/tmp/sentinel -> /etc` 를 만들어 두면 `tester` 의 `mkdir` 은 `File exists` 이고, 검사는
`realpath(file)` 대 루트 **문자열**이라 `/etc/passwd` 가 그 아래로 떨어지지 않는다. **예시만 고친다.** 부팅 금지는
두지 않는다. 남는 위험(남이 소유한 루트)은 D2 의 선언이 덮는다.

### A8 · `transfer.resolve` 기록을 먼저 · NOT-REAL · conf 93

저자 주장은 "감사 없는 원격 접촉이 없고 **화면 = 쓰일 곳**" 이었다. 뒤 절반이 반박됐다 — 사람이 기다리는 동안이
정확히 D2 의 창이고, `realpath` 는 핸들이 아니라 문자열이며, 승인을 건너 `OPEN` 을 쥐면 사람이 답하기 **전에** 파일이
생기거나 잘린다. 직전 재`realpath` 도 그것과 `OPEN` 사이의 창을 잃는다. 업로드라면 해석된 원격 경로는 로컬 바이트가
아니다(A1). **저자가 과장했다 — 반박을 받아들인다.**

반박되지 **않은** 나머지는 저자 판단으로 남긴다(교차 확인 없음): 감사된 resolve 뒤에 묻는 형태는 (1) 화면이
모델이 적은 경로가 아니라 **해석된 경로**를 보이고(배포의 `current -> v42` 같은 링크에서 사람이 실제 목적지를 본다)
(2) 포함 검사를 **묻기 전에** 해서 어차피 거부될 전송을 사람에게 올리지 않는다. 둘 다 D2 의 창 안에서의 주장이다.
불변조건 1 문장(D1)이 정해진 뒤 설계에서 고른다 — 어느 기록 이름을 쓰느냐는 문장이 아니라 설계다.

## 무너지지 않은 것

- **D1~D3 그 자체** — 이 라운드는 셋을 다시 공격하지 않았고 합치기만 했다.
- **"전송은 항상 승인"**(§6-2) — 다섯 후보 어디서도 그 줄을 열 근거가 나오지 않았다.
- **터널의 독립 `Client` · idle TTL 60초 · §8 재시도 없음** — A5 가 셋을 그대로 둔 채 처방을 붙였다.

## 결말

라운드96·97 의 소유자 결정 넷(D1 · D2+A3 · D3+A6 · A1)을 권고와 함께 올렸고 **소유자가 넷 다 권고안을
골랐다**(2026-10-29). 착지한 곳과 근거는 [1-C 결정 메모](../specs/2026-10-29-slice1c-owner-decisions.md) 가
갖는다 — D2 의 덮어쓰기는 Grok 원안(그대로 덮어쓰기)이 아니라 위 A3 의 저자 실측안(임시 이름 +
`posix-rename`)이다. 새 항목은 [B-153] ~ [B-159].
