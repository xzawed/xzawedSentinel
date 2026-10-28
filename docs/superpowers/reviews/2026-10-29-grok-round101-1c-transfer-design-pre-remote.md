# 라운드101 — 전송 설계 사전: 원격 순서와 기록 (1축)

- **날짜**: 2026-10-29
- **축**: 단 하나 — **"설계(`specs/2026-10-29-slice1c-transfer-design.md`)를 글자 그대로 구현하면 (a) `transfer.begin`
  append 전에 SSH·SFTP 바이트가 나가거나 (b) exec 의 `begin`·grant·승인 의미론을 타거나 (c) rename 성공을 "승인된 바이트가
  그 경로에 있다" 로 기록·보고하거나 (d) 확장한 구조 게이트(§11)가 못 세는 자리에서 SFTP 를 여는 길이 있는가 — 그리고
  [B-159](다운로드 taint)는 채택이 맞는가"**
- **대상**: 설계 초안(브랜치 `1c-transfer-design`) · 결정 메모 · `GOVERNANCE.md` §2 · §2-2 · `ssh/exec.ts` · `tunnel/open.ts` ·
  `server.ts` `openTunnelOp` · `audit/chain.ts` 이벤트 유니온 · `structure-gates.test.ts` · `ssh2` `lib/protocol/SFTP.js`
- **수단**: `grok_build_delegate` · `sandbox: read-only` · 새 세션(저자 설계에 끌려가지 않게) · 세션
  `87edc688-8ce3-4bae-ba35-78a194bab5e8` · 32턴 · 타임아웃 없음
- **기준선**: `main` = `fc4db77`(#112 · #113 병합). 로컬 쪽(§4 · §4-5)은 라운드102 의 축이다

## 판정

> `VERDICT: remote order and records hold = NO; must-fix = R1, R2; B-159 = reject`

Grok 은 같은 프로세스 안에 **루프백 ssh2 서버**를 세워 클라이언트가 실제로 보내는 패킷 순서를 쟀다. 설계 §3 의
순서를 글자 그대로 따르면 TCP · KEX · 인증 · 서브시스템 · INIT · `realpath` 가 전부 append 뒤에 선다 — 깨진 것은 순서가
아니라 **결과의 말**(R1)과 **게이트의 셈**(R2)이다.

## 결과

### R1 · 툴 결과와 화면이 rename 성공을 "그 바이트가 그 경로에" 로 말한다 · HIGH · conf 90 — 반영

- **위치**: 설계 §5 출력 `{ remotePath, bytes, sha256 }`(`outcome` 없음) · §6 "원격에 같은 이름이 있으면 바꿔 놓는다" ·
  §7 은 `transfer.end` 에만 `outcome: 'renamed'`.
- **주장 vs 실제**: GOVERNANCE §2-2 ② 와 착수 게이트 문장은 rename 성공을 "승인된 바이트가 그 경로에 있다" 로 **기록하지도
  보고하지도** 말라고 한다. 설계대로 만들면 감사만 `renamed` 라고 적고, 모델과 사람은 요청 경로 + 승인 sha256 이 실린
  **완료된 put** 을 본다 — ② 의 임시 이름 바꿔치기가 일어나도 성공 응답이다.
- **재현**: 실행 안 함(전송 코드가 없다). 설계의 모든 문장과 §12 를 만족하는 모양 — `approve → append → ticket → sftp() →
  realpath → wx temp → write → rehash → posix-rename` 뒤 `return { remotePath, bytes, sha256 }`.
- **반영**: §5 출력에 `outcome`(`'renamed'` · `'created'` — `transfer.end` 와 같은 말) · 본문 "posix-rename 이 성공했다 —
  그 이름 뒤의 바이트는 확인하지 않았다"(§3-3) · §6 업로드 문장을 rename 의 서술로 · §12 의 2 가 **툴 결과**에 그런
  필드·문장이 없음을 단언.

### R2 · 게이트와 행동 시험이 `.sftp()` 를 셀 뿐 서브시스템을 세지 않는다 · HIGH · conf 92 — 반영

- **위치**: 설계 §11 "`.sftp` 꺼내는 자리 정확히 하나" · §12 의 1 "페이크의 `sftp()` 0회" · ssh2 `Client.subsys`.
- **주장 vs 실제**: 불변조건 1 은 서브시스템을 여는 것 자체를 append 뒤로 둔다. ssh2 는 `subsys('sftp')` 로도 같은
  `CHANNEL_REQUEST subsystem:sftp` 를 보내고, 받은 `Channel` 위에 SFTP 를 날 바이트로 말할 수 있다. `sftp(c){ c.sftp() }`
  같은 헬퍼 · `client['sft'+'p']` · `fastPut`(로컬 파일을 **경로로 다시 읽는다** — 불변조건 8) · `createWriteStream` 도 그
  셈에 0 으로 잡힌다. 공유 연결 배선(§8) 안에서 `subsys` 로 열면 페이크의 `sftp()` 는 0 인 채로 append 앞에 원격이 열린다.
- **재현(Grok)**: 루프백 서버 로그 `SFTP_SUBSYSTEM_OPENED via session.sftp event (client used subsys, not Client.sftp)` ·
  `SFTP_REALPATH {"path":"/srv/app/secret"}`. Grok 의 프로브 파일은 호스트에 남지 않아 **저자가 다시 만들어 쟀다**(아래 실측).
- **반영**: §11 — ssh2 를 가리키는 src 파일을 **정해진 집합**으로 가두고, 다른 문(`subsys` · `shell` · `forwardIn` ·
  `openssh_*StreamLocal` · `fastPut` · `fastGet` · `createReadStream` · `createWriteStream` · `appendFile`)은 src 전체 0,
  `writeFile` · `readFile` 은 ssh2 를 가리키는 파일과 `transfer/` 에서 0(`server.ts` 의 `io.readFile` 은 SFTP 가 아니다 —
  실측으로 확인한 오탐 자리). §12 의 1 — 클라이언트 메서드가 아니라 **루프백 서버가 받은 것**(TCP 연결 · 서브시스템 ·
  SFTP 패킷 0)을 단언. §8 — 공유 배선은 연결과 `ready` 까지만, 채널을 열지 않는다.

### R3 · §3-1 이 거짓 제약으로 더 나은 화면을 버렸다 · MEDIUM · conf 84 — **소유자 결정으로**

- **위치**: 설계 §3-1 이유 1~4 · 결정 메모 결정 1 의 "설계에 남긴 것".
- **주장**: 결정 1 은 "append 뒤 `realpath`" 이고 탐침 안(감사된 탐침 → `realpath` → 풀린 경로를 화면에 → `begin`)도 그것을
  지킨다. 이유 3("승인 중 세션을 쥐어야 한다")은 틀렸다 — 탐침 연결은 화면 전에 끊으면 된다(루프백에서 연결 ~8 ms).
  이유 4("기록이 둘")도 — 터널이 이미 `open`·`bound` 둘이다. 승인 뒤의 실패 사유(중간 디렉터리 없음 / 루트 밖 / 성공)도
  오라클이고 클릭 한 번 값일 뿐이다. 배포 트리(`current → v42`)에서 사람은 `v42` 를 못 본다.
- **저자 판정**: 이유 3·4 의 반박은 **맞다 — 지웠다.** 남은 두 이유는 유지한다 — ① 승인 앞의 탐침은 **클릭 없이 도는**
  오라클이고 운영자가 allowlist 에 넣은 적이 없는 원격 요청이다(승인 뒤의 오라클은 요청마다 사람이 본다) ② 풀린 경로를
  화면에 올리고도 정직하려면 `begin` 뒤에 다시 푼 값이 다를 때 멈춰야 하고, 그것이 실패 상태를 하나 더 만든다 — 이
  저장소의 최대 위험이 화면 ≠ 실제다([B-110]). **저자와 Grok 이 갈렸으므로 소유자에게 간다**(설계 §14 질문 2).

### R4 · [B-159] 채택안이 `TaintSource` 에 맞지 않는다 · MEDIUM · conf 86 — 반영(기각)

- **위치**: 설계 §14 ③ `taint.next({ hostId, sourceKind: 'download', remotePath })` · `taint/session.ts` 의
  `sourceKind: 'exec' | 'shell'` + 필수 `argvCanonical` · `elicit.ts` 의 "신뢰 불가 **출력**을 N건".
- **주장 vs 실제**: 그 호출은 타입 검사를 통과하지 않는다. `remotePath` 를 `script`·`argvCanonical` 에 밀어 넣으면 R35 가
  막은 모양이 다시 열린다. exec 문장을 재사용하면 "출력" 이 거짓이다. 봉투는 어차피 다운로드 바이트를 못 본다. 비용은
  유니온 · `frozenSource` · 봉투 픽스처 · 승인 문안 · 결과의 `taintId` — 대략 다섯 파일이다.
- **판정**: 기각. 출처는 결과의 `{ transferId, remotePath, sha256 }` 가 이미 준다. 나중에 넣는다면 `TaintSource` 를 넓히지
  말고 별 타입과 별 문장으로. → [B-159] `DONE-PARTIAL`(잔여: 스펙 §9 의 문장 하나 — 전송 착지 PR).

## 실측 — R2 저자 재현

`scratchpad/r101-subsys-probe.mjs`(저장소 밖) · node v22.18.0 · ssh2 1.17.0 · Windows 11. 같은 프로세스에 ssh2 `Server` 를
루프백으로 세우고(일회용 ed25519 호스트키 · 모든 인증 수락 — 프로브 전용 서버다), 클라이언트는 `.sftp(` 를 **한 번도
부르지 않고** `subsys('sftp')` 로 받은 `Channel` 에 `SSH_FXP_INIT`(v3) 과 `SSH_FXP_REALPATH` 를 날 바이트로 쓴다:

    node v22.18.0 ssh2 1.17.0
    [srv] SFTP subsystem opened (session "sftp" event)
    [cli] subsys callback — channel ctor = Channel · has realpath = undefined
    [cli] got SSH_FXP_VERSION 3 — sending raw REALPATH
    [srv] REALPATH "/srv/app/secret"
    [cli] got SSH_FXP_NAME — realpath answered without Client.sftp()
    EXIT=0

게이트 범위를 정하려고 함께 잰 것: 지금 src 에서 ssh2 를 가리키는 파일은 `core/src/ssh/exec.ts` · `core/src/ssh/tunnel-connect.ts`
· `mcp-server/src/cli.ts` 셋이다. 금지 후보 이름이 src 에 쓰인 곳은 `server.ts:557` 의 `io.readFile(p)` 하나다(SFTP 가 아니다).

## 무너지지 않은 것 (Grok)

- **(a) 글자 그대로의 §3 순서** — 루프백 실측: append → `connect()` → TCP → 인증 → `sftp()`(서브시스템 + INIT 이 JS 콜백
  전에 나간다) → `realpath` → `lstat` → `open(wx, pflags 58)`. append 앞에는 아무것도 없다.
- **(b) exec 의미론** — 설계 문장이 `begin`·`end` · `grant.find`·`mint` · exec 화면 · `runPipeline` 을 전부 금지한다.
  **다만 §12 는 `grant.find` 가 안 불린다는 것을 단언하지 않았다** — 빈칸이다(→ 설계 §12 의 13 으로 반영).
- 포함 판정 뒤 `P'` 로의 posix-rename 은 마지막 조각의 **이름**을 바꾼다 · 루트 밖을 가리키게 미리 깐 심볼릭 링크는
  포함 판정에서 죽는다.
- `_extensions` 는 VERSION 전까지 비어 있다(루프백 `extensionsKeys: []`) — 확장 판정이 `sftp()` 뒤, 즉 append 뒤에 선다.
- 어댑터 안에서 표 확인이 연결보다 앞이면 불변조건 1 과 맞는다 — 공유 배선이 **연결 + ready 까지만** 할 때.

## 같은 날 빌더 점검이 더한 것

라운드와 같은 시각에 브레인스토밍 절차의 빌더 점검(새 서브에이전트, 문서만 보고 계획을 세울 수 있는가)이 질문 다섯을
냈다. 설계 문서가 각각을 받았다: **1** 다운로드의 마지막 조각 바꿔치기가 §2-2 에 없다 → ① 의 문장 범위를 넓혔다(결정은
그대로) · **2** 모델이 루트를 어떻게 아는가 → 소유자 질문 3 · **3** 다운로드가 만든 뒤 실패하면 → 이름으로 지우지 않고 fd 로
0 바이트(`localLeft`) · **4** 연결 배선의 둘째 사본(`tunnel-connect.ts`) → 터널 쪽을 꺼내 같이 쓰고 exec 쪽은 [B-160] ·
**5** 천장 정체 판정이 설정 디렉터리를 재귀로 걷는다 → 세 디렉터리의 직속 항목만(→ **라운드102 LC-1 이 그것을
깼다** — 천장이 트리 전체인데 집합이 직속 항목뿐이면 중첩 파일이 경주에 열린다. 트리 전체 + 4,096 항목 상한으로
바꿨다).

## 저자 사고

1. **게이트의 첫 판을 메서드 이름으로 썼다.** "`.sftp` 꺼냄 하나" 는 라운드99 가 깬 것과 같은 모양이다 — 그때는 직접
   호출만 셌고, 이번에는 **문 하나만** 셌다. ssh2 에는 채널을 여는 문이 여럿이고 그중 하나가 날 바이트다. 이름이 아니라
   **무엇을 쓸 수 있는 파일인가**를 먼저 가두는 쪽이 맞다.
2. **결과의 말을 감사에만 맞췄다.** 결정 문장은 "기록하지 **않고**" 였는데 착수 게이트가 "보고" 를 같이 말한다는 것을
   §7 에서만 받았다. 모델이 보는 것도 기록이다 — 1-B 의 화면 ≠ 실제와 같은 클래스다.
3. **이유 넷 중 둘이 사실이 아니었다**(R3). 결론을 받치는 이유를 늘리면 결론이 단단해 보이지만, 틀린 이유는 맞는
   이유까지 약하게 만든다. 지웠다.
