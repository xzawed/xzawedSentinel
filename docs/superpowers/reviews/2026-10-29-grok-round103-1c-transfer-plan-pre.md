# 라운드103 — 전송 실행계획 사전: 계획의 시험이 계약을 잠그는가 (1축)

- **날짜**: 2026-10-29
- **축**: 단 하나 — **"[전송 실행계획](../plans/2026-10-29-slice1c-transfer.md)의 시험을 전부 초록으로 두면서 설계 §3 의 순서 ·
  §12 착수 게이트 넷 · 천장 · 불변조건 1 · 8 을 어기는 구현이 있는가"** — 계획이 고른 오라클이 그 구현(mutant)을 죽이는가
- **대상**: 계획 초안(브랜치 `1c-transfer-plan` · 커밋 `ce8ae78`) · [전송 설계](../specs/2026-10-29-slice1c-transfer-design.md)(PR #114
  병합 = 소유자 승인) · 계획이 기대는 실물(`structure-gates.test.ts` 의 꺼냄 셈 · `ssh/tunnel-connect.ts` · `server.ts` 배선 ·
  ssh2 1.17.0 `lib/protocol/SFTP.js`)
- **수단**: `grok_build_delegate` · `sandbox: read-only` · 새 세션 `fc03fd81-de3c-44de-b5ec-addbb304e264` · Windows 호스트
- **기준선**: 라운드101(원격 순서와 기록) · 라운드102(로컬 경로와 천장)의 발견은 설계에 반영됐다 — 재보고 대상이 아니다

## 판정

> `VERDICT: plan tests lock the contract = NO; must-fix = F1, F2, F3, F4`

**첫 위임은 900초 타임아웃** — [B-86] 처방대로 같은 세션을 이어 "보고만" 회수했다(1턴 · 새 도구 호출 없음). Grok 은 프로브를
돌렸다고 적었지만 그 파일(`%TEMP%\slice1c-probe.mjs`)은 **호스트에 없다** — 샌드박스 안의 실행이었다. 그래서 F1 은 저자가
**다시 만들어 재현했고**, F2 · F3 · F4 는 계획 문장과 게이트 코드를 읽어 확인했다(셋 다 "어떤 시험이 그 자리를 안 본다" 는
주장이라 읽기로 판정된다). 넷 다 **성립한다** — 반박한 것은 없다.

## 발견 — 넷 다 계획에 반영했다

### F1 · CRITICAL · 루프백 시험이 TCP 를 ssh2 의 `'connection'` 으로 세면 선행 연결을 못 본다 (Task 7 · 설계 §12-1 · 불변조건 1)

- **위치**: 계획 Task 7 Step 1 의 `transfer-loopback.test.ts` — 초안은 "server `'connection'` → tcp" 로 셌다.
- **주장**: ssh2 `Server` 의 `'connection'` 은 상대의 **배너를 받은 뒤**에야 난다(`lib/server.js` 의 `onHeader`, 507행 근처).
  그래서 ① `client.connect()` 를 기다리지 않고 부른 뒤 append 가 **동기로** 던지는 구현은, 단언이 그 거부의 마이크로태스크에서
  돌 때 계수가 0 이다 ② 배너를 안 보내는 원시 `net.connect` 는 **영원히** 0 이다. 대조군(다운로드 `tcp>0` · `sftp===1` ·
  `REALPATH>0`)은 경주하는 연결을 비우지 않고, "확장 없는 서버 → `OPEN` 0" 은 `OPEN` 리스너를 안 단 시험에서도 참이다.
- **저자 재현**(Windows 11 · node v22.18.0 · ssh2 1.17.0 · 스크래치패드 `r103-f1-probe.mjs` — 자기 `net` 서버로 수락을 세고
  `injectSocket` 으로 ssh2 에 넘긴다 · 장벽은 연결 하나를 열고 그 수락을 기다린다):

      A at-assert (microtask) {"threw":true,"sshConnection":0,"rawAccept":0}
      A after barrier {"sshConnection":1,"rawAccept":2}
      A after 300ms {"sshConnection":1,"rawAccept":2}
      B raw no-banner (delta after 300ms) {"sshConnection":0,"rawAccept":1}

  A 의 첫 줄이 초안 단언이 보는 값이다(0). 장벽 뒤에는 원시 수락 2(변이 + 장벽)다. B 는 ssh2 계수로는 끝내 안 보인다.
- **반영**: 서버 헬퍼(`helpers/loopback-sshd.ts`)가 **자기 `net` 서버로 원시 수락**을 세고 공개 API `server.injectSocket(sock)`
  으로 넘긴다 · 0 을 단언하기 **전에** `barrier()` · 단언은 `accepts === 1`(장벽뿐) · 대조군은 `OPEN > 0` 까지 요구해 요청
  계수기가 배선됐음을 증명한다. 구조 게이트에 네트워크 모듈 지정자 줄을 더했다(원시 소켓은 이름으로도 센다 — 계획이 정한 것 15).

### F2 · HIGH · 없는 키 자리의 대소문자 접기를 아무 시험도 안 본다 (Task 3 · 설계 §4-4 · 계획이 정한 것 9)

- **위치**: Task 3 Step 1 의 천장 픽스처.
- **주장**: 계획은 "경로 규칙은 win32 에서 대소문자를 무시한다 — 없는 키 자리를 `ID_ED25519` 로 비켜 가지 못한다" 고 적었는데,
  픽스처는 한 가지 대소문자만 쓴다. 없는 `identityFile` 의 경로 규칙을 `'exact'` 나 `===` 로 짜도 Task 2 의 `isSameOrUnder`
  (fold) 시험은 그대로 초록이고, 있는 키는 `realpathSync.native` 뒤라 정확 비교로도 걸리며, 설정 디렉터리 아래는 접두로 걸린다.
  `platform: 'win32'` · 풀리지 않는 `C:\keys\id_ed25519` · 다운로드 `keys/ID_ED25519` 를 보내는 시험이 없다 — 그리고 생성 뒤
  스캔은 설정 트리만 걸으므로 그 새 inode 는 지워지지 않고 `write` 가 돈다.
- **확인**: 계획 Task 3 의 픽스처 목록을 읽어 확인 — 그 조합이 없다.
- **반영**: 페이크(`platform: 'win32'`)에 루트 `C:\work` · 없는 키 `C:\work\keys\id_ed25519` · 다운로드 `keys/ID_ED25519` →
  **계획 단계에서** `PATH_PROTECTED` · `open(wx)` 0 · `write` 0. 같은 대소문자도 거부하고, **옆 이름 `keys/other.txt` 는 통과**
  (키 디렉터리를 통째로 막는 구현이 초록이 되지 못하게).

### F3 · HIGH · 전송 곁에서 exec 이 돌아도 초록이다 (Task 7 · 8 · 10 · 설계 §5 · §12-13)

- **위치**: Task 7 루프백 대조군 · Task 8 의 문 목록 · Task 10 의 "exec 의미론을 타지 않는다" 시험.
- **주장**: ① 어댑터가 `sftp()` 뒤에 `if (typeof client.exec === 'function') client.exec('uname', …)` 를 해도 — 문 목록에 `exec`
  가 없고, `takes(f, 'adapter', 'exec')` 는 `client.exec` 를 **일부러** 안 센다(`structure-gates.test.ts` 자기 검사의
  `'client.exec(cmd, cb)'` 줄이 기대 줄 밖이다). 페이크에는 `exec` 가 없어 단위 시험은 건너뛴다. 대조군은 `sftp===1` 과
  `REALPATH>0` 만 보고 세션 수도 exec 사건도 안 본다. ② 핸들러가 `try { await ctx.runPipeline(…) } catch {}` 를 곁들이면 —
  계획은 "**던지는** 페이크로 두고 성공" 을 단언했는데, 삼킨 던짐은 성공을 막지 않는다.
- **확인**: 게이트 헬퍼(`takes` · 자기 검사 줄)와 계획 문장을 읽어 확인.
- **반영**: 대조군이 `sessions === 1` · `execs === 0` 을 단언 · 구조 게이트에 `.exec` 꺼냄 줄(클라이언트를 다루는 파일과
  `transfer/` 에서 `exec.ts` 하나 — 지금 실측도 그렇다) · Task 10 은 **세는** 페이크로 `pipelineCalls === 0` 과 grant 네 메서드 0.

### F4 · HIGH · 핸들러가 `runTransfer` 앞에서 다이얼해도 초록이다 (Task 10 · 설계 §3 단계 5 · §8 · 불변조건 1)

- **위치**: Task 10 `transfer-wiring.test.ts`.
- **주장**: `transfer` 분기가 호스트를 풀어 `net.connect` 하고 오류를 삼키고 `unref()` 한 뒤 `runTransfer` 를 불러도 — 배선 시험은
  결과 · 화면 1회 · `transfer.begin`/`end` 와 "던지는 페이크가 호출을 실패시키지 않았다" 만 보고 **서버를 열지 않는다.** 루프백
  시험은 `runTransfer` 만 부른다. `issueTicket` 은 나가지 않으므로 위조한 `upload` 는 `redeemTicket` 에서 소켓 전에 죽지만,
  원시 연결은 표가 필요 없다.
- **확인**: 계획 문장을 읽어 확인 — 핸들러를 서버에 대고 부르는 시험이 없다. 1-T 게이트 4 가 배운 형태다(부품 시험은 이음매를 못 본다).
- **반영**: 등록된 핸들러를 Task 7 의 루프백 서버로 향한 설정으로 부르고 `transfer.begin` 에서 던지게 둔다 → `barrier()` 뒤
  `accepts === 1` · `sessions`·`sftp`·`requests` 0. 헬퍼는 `packages/core/test/helpers/` 에 두고 MCP 시험이 상대 경로로 부른다
  (`tsconfig.test.json` 이 두 패키지 시험을 함께 본다).

## 무너지지 않은 것 (Grok 의 HELD — 각 줄은 계획의 어느 단언이 문다)

- **기다린** connect-before-append — 배너가 오면 ssh2 계수가 1 이 되어 0 단언이 죽인다(F1 프로브의 A 셋째 줄과 같다).
- sha256 재확인 제거 — Task 5 의 엇갈린 표 시험(`INTERNAL` · stage `rename` · `rename` 0 · `unlink` 1)이 죽인다.
- 승인자가 답한 뒤 다시 읽기 — `begin.sha256` · `sha256(writtenChunks)` · `CHANGED` 검사 셋이 다 실패한다.
- 계획 단계에 계산한 정체 집합을 캐시 — LC-2 의 새 inode 가 집합에 없어 `PATH_PROTECTED` 가 안 나온다 → 죽는다.
- 상한 `>` → `>=` — 4,096 통과 픽스처가 던진다. `Number(ino)` 는 bigint 쌍에서, 직속 항목 걷기는 `cfg/nested/x` ·
  `cfg/state/audit/archive/y` 에서 죽는다.
- `built.transferAdapter` 와 `const { transferAdapter }` 는 `reads()` 에 걸리고 `built.transfer` 는 안 걸린다 — 계획 Task 8 ⚠ 의
  주장이 맞다(Grok 프로브 `READS_TRANSFER_ADAPTER ["member:built.transferAdapter","binding"]` · 저자는 `member()`·`reads()`
  코드를 읽어 확인).
- ssh2 1.17.0 서버 모드의 `SERVER_VERSION_BUFFER` 는 `0,0,0,5, RESPONSE.VERSION, 0,0,0,3` — 확장 바이트가 없다(`SFTP.js`
  109~113행 · 저자가 같은 줄을 읽어 확인). 계획이 정한 것 13 이 맞다.
- 링크를 따라가는 천장 걷기 — 더 많이 담을 뿐이라 픽스처가 진짜 중첩 `(dev, ino)` 를 여전히 기록한다(과포함 — 구멍은 아니다).
- 천장보다 승인자를 먼저 부르기 · 얼리지 않은 인자 · 승인 중 epoch 변경 — 각각 계획에 단언이 있다.

## 저자가 라운드 중에 잰 것 — Grok 발견과 별개로 반영했다

Windows 11 · node v22.18.0. 프로브는 스크래치패드의 `plan-path-probe.mjs` · `plan-open-dir-probe.mjs`.

- **루트 `/` 아래의 임시 경로** — `posix.dirname('/a.txt')` 가 `'/'` 라서 `dirname + '/' + 이름` 은 `//.sentinel-…` 가 된다.
  → Task 5 를 `posix.join(posix.dirname(P'), tempNameOf(id))` 로 · 시험 한 줄.
- **win32 정규화는 셋을 못 막는다** — `path.win32.normalize` 는 `C:\a\`(끝 구분자) · `\\?\C:\a` · `\\.\C:\a`(장치 경로)를 항등으로
  두고 셋 다 `isAbsolute` 다. `/srv/x` 는 `\srv\x` 로 바뀌어 `isAbsolute` 가 참이다. → Task 2 의 win32 판정을 명시 순서로.
- **sftp 서브시스템 실효값** — `MSYS_NO_PATHCONV=1 docker run --rm sentinel-sshd:test sh -c 'ssh-keygen -A >/dev/null 2>&1;
  /usr/sbin/sshd -T | grep -i "^subsystem"'` → `subsystem sftp internal-sftp`. → Task 11 의 Dockerfile 검사 줄을 이 값으로 고정.
- **디렉터리는 `open(r)` 이 열린다** — `open(dir, r) => {"opened":true,"isFile":false,"isDirectory":true}`. → Task 3 에 "거부는
  `fstat` 의 `isFile` 이 한다" 와 시험 한 줄. bigint `fstat` 은 ino · dev · nlink · size 가 전부 bigint, 있는 이름의 `wx` 는 `EEXIST`.

## 저자 실수

- **TCP 를 ssh2 의 사건으로 셌다** — F1 의 뿌리다. 서버 쪽에서 센다는 설계 §12-1 의 문장을 옮기면서 "어느 층의 사건인가" 를 안
  물었다. 배너 뒤에만 나는 사건은 "연결이 있었다" 의 증거가 아니라 "SSH 대화가 시작됐다" 의 증거다.
- **던지는 페이크를 "안 불렸다" 의 증거로 썼다**(F3 ②) — 던짐은 삼켜질 수 있다. "불리지 않았다" 는 **세어서** 0 을 본다.
- **백로그 ID 를 B-162 로 적었다** — 마지막이 B-160 이고 B-161 을 쓰지 않기로 바꾼 뒤 번호를 안 당겼다. 결번 게이트가 물기
  전에 커밋 전에 잡았다(최종은 B-161).
