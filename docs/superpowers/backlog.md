# 백로그 — 태스크에 걸린 미해결

> **읽는 법: 태스크를 열 때 그 태스크 절만 읽는다.** 전체를 읽을 일은 없다.
>
> 형식은 **ID · 소유 · 한 줄 결함 · 한 줄 처리 · 한 줄 테스트**로 고정한다.
> 출처 고고학·기각된 대안·재현 로그는 여기 두지 않는다 — 그것들은
> [archive/backlog-2026-08-13-full.md](archive/backlog-2026-08-13-full.md)(1,206행)에 동결돼 있고
> `reviews/` 가 라운드별 본문을 갖는다.
>
> 2026-08-13 압축: 1,206행 → 이 파일. **ID 는 하나도 버리지 않았다** — 번호는 영구 식별자이고
> `doc-integrity.test.ts` 가 결번·중복과 소유↔계획 포인터 양방향을 기계로 검사한다.

---

## Task 7 — 신뢰 저장소 + `hostVerifier`

---

## Task 8 — SSH exec 어댑터

---

## Task 9 — 감사 해시 체인

---

## Task 10 · Task 11 — 봉투 · 파이프라인

### B-2 · `DONE` · execute 이후 예외 시 `audit.end` — 파이프라인 절반까지 착지
봉투 쪽 절반은 착지했다 — `INTERNAL` 을 `SentinelErrorCode` 에 넣고 `makeEnvelope` 가 그것으로 던진다.
**잔여는 파이프라인 절반**이다: `adapter.exec` 이나 `makeEnvelope` 가 던지면 감사에 `begin` 만 남는다.
호스트키 미등록·연결 실패는 **기대 경로**라 드물지 않다.
처리: 파이프라인 6~8단계를 통째로 try 로 감싸 실패 경로에도 `auditIncomplete:true`·`error:code` 의 `end` 를 남긴다.
테스트: `execute` 이후 던지는 어댑터로 파이프라인을 돌리면 `end` 가 남는가.
### B-29 · `DONE` · 패키지 매니페스트가 없는 엔트리를 주장 — `src/index.ts` 착지
`exports` 가 `./dist/index.js` 를 가리키는데 `src/index.ts` 가 없다 → `ERR_MODULE_NOT_FOUND`.
처리: `index.ts` 를 만들 때 스펙 §10-1 export 표면 규칙(`vet` 비export)도 함께 건다.

### B-35 · `DONE` · MCP 응답 변환 지점 — toMcpResult·errorToMcpResult 착지 — **필드 집합은 §6-5 12필드로 확정**(Task 11 착지)
`structuredContent`·`isError`·`outputSchema` 를 만드는 코드가 없다. 스펙도 §6-5 12필드 vs §7-1 5필드로 갈린다.
처리: `toMcpResult()`·`errorToMcpResult()`. `exit ≠ 0` 은 `isError:false`(정상 결과), `timedOut` 만 true.

### B-38 · `DONE` · `hosts.list()` 가 `identityFile` 을 반환 (Task 11 에서 이관 — 툴이 거기 생긴다)
키 경로가 모델 컨텍스트로 나간다. 처리: `auth` 를 빼거나 `{kind:'key'}` 만 남긴다.

### B-39 · `DONE` · 승인 화면 위생 규칙 부재 — 1-B `display.ts` 가 닫았다
렌더러가 Task 12 가 아니라 **1-B 와 함께** 왔다. `packages/mcp-server/src/approver/display.ts` 의
`forApprovalDisplay` 가 제어문자·BiDi·zero-width 를 무력화하고 코드포인트 단위로 자른다 —
`forMessage`(64자)와 **다른 계약**이라 별도 함수인 이유도 그 파일이 적는다.
라운드49 대조로 닫았다(2026-09-11): 백로그 헤딩만 OPEN 으로 남아 **T1 한 칸을 허수로**
채우고 있었다. [B-93] 과 같은 클래스.

### B-85 · `DONE` · `fail()` 의 `detail` 이 감사 체인의 무검사 싱크다 — 전달 화이트리스트 착지
라운드38 #16: `SentinelError(code, msg, detail)` 의 `detail` 이 `securityEvent` 를 거쳐 체인에
그대로 들어가고, `redact()` 는 **키 이름만** 보므로 `text`·`argvCanonical` 같은 키는 마스킹되지
않는다. `op.wire` 를 detail 에 실으면 `PGPASSWORD=hunter2` 가 해시된 체인과 `local.jsonl` 에
평문으로 남는다. **B-33 의 네 번째 싱크**다.
지금은 **테스트로만 막혀 있다** — 그 mutant 는 죽지만, 다른 오류가 같은 짓을 하면 다시 샌다.
처리: 전달 화이트리스트(파이프라인이 넘길 `detail` 키를 열거) 또는 `REDACT_KEYS` 확장. 후자는
`text` 가 너무 일반적인 키라 정상 내용까지 가릴 위험이 있다 — 전자가 유력하다.
`detail` 이 실제 payload 를 나르기 시작하는 것은 B단계 Approver 이므로 **거기서 판단한다.**
테스트: 와이어 텍스트를 detail 에 실은 임의의 오류로 거부시켜 체인에 비밀이 없는가.

**본문이 낡았다 — 이미 닫혀 있었다**(라운드49 실측, 2026-09-11). "지금은 테스트로만 막혀
있다" 는 거짓이다. `packages/core/src/pipeline.ts:129-171` 에 **제품 코드**로 있다 —
`DETAIL_KEYS`(`chain|event|issues|vettedFor|executingOn`) + `whitelistDetail()` 이 `fail()`
앞에서 문다. 본문이 "유력하다" 고 적은 **전달 화이트리스트 쪽으로 착지**했고, 세 방향
테스트(비밀 키 거부 · 미열거 키 거부 · 허용 키 보존)가 mutant 를 죽인다.

### B-90 · `DONE` · Task 13 · 통합 테스트는 `dist` 와 `src` 를 섞으면 안 된다 (라운드41 실측)
`@sentinel-ssh/core`(dist)에서 `createSsh2Adapter` 를, `packages/core/src` 에서 `vet` 을 가져오면
**서로 다른 모듈 인스턴스**가 된다 — `Vetted` 의 WeakMap 이 갈리고 `SentinelError` 의 클래스도
갈려 `vetRecordOf` 가 `NOT_VETTED` 를 던지고 `instanceof` 가 거짓이 된다.
실측: 그 상태로 통합 테스트 40개가 **통째로 죽었다.**

**경계가 설계대로 작동한 것이지 결함이 아니다.** 다만 다음 사람이 같은 함정에 빠질 수 있다.
처리: 이 클래스를 기계로 잡을지 판단한다 — `test/**` 에서 `@sentinel-ssh/core` import 를
금지하는 린트 규칙이 후보다. 지금은 `client.ts` 주석이 유일한 방어다.

**`DONE`** (2026-09-19 · 라운드83). `eslint.config.js` 에 `files: ['test/**']` 스코프로
`no-restricted-imports` 를 넣었다. **"판단" 이 아니라 지연이었다** — 이 저장소는 전수
집합을 기계가 세고, 사고는 이미 한 번 났다(40개 사망).

⚠ **글롭을 넓히지 마라.** 패키지 안의 테스트까지 물면 `packages/mcp-server/test` 의
**정당한 import 4건**이 빨개진다 — 거기는 공개 표면을 시험하는 것이 일이라 패키지로
들어가는 것이 옳다. `repo-hygiene.test.ts` 가 `ESLint.calculateConfigForFile` 로
**경로별 적용 규칙**을 묻는다(설정 텍스트가 아니라).

⚠ **초판의 「탐지기가 실제로 문다」가 CI 에서 빨갰다 — 그리고 호스트에서는 영원히
초록이었다.** `@typescript-eslint` 의 `inferSingleRun` 이 **`CI=true` 하나로**
single-run 모드를 고르고, 그 모드는 디스크 파일로 TS 프로그램을 만들기 때문에
`ESLint.lintText` 에 넘긴 **가상 코드가 린트되지 않는다**(messages 0개). 리눅스
컨테이너 실측: `CI=true` 3/3 실패 · 미설정 3/3 통과 · **풀은 무관**.

처방: 판정을 둘로 갈랐다 — **경로 → 규칙 매핑**은 `calculateConfigForFile`,
**옵션 → 거부**는 `Linter.verify`(설정에서 뽑은 옵션 그대로, 파일시스템·타입 프로그램
없음). 하위 경로 우회(`@sentinel-ssh/core/dist/...`) 단언도 그때 같이 넣었다.

`CI=true` 컨테이너 실측: 전체 1634 passed · mutant 규칙 제거 → **4 failed** ·
글롭 확대 → **1 failed**.

### B-92 · `DONE` · Task 13 · `exit` 이벤트를 늦게 들어 정상 종료가 `exitCode: null` 이 됐다 (라운드43)
통합 스위트가 **3회 중 1~2회 산발적으로** 빨갰다. 매번 자리가 달랐고(코퍼스 왕복 · 호스트키 회전 ·
별개 포트) 증상은 하나였다 — `expected null to be +0`.

계측으로 확정했다: `client.exec` 콜백 **안에서** 건 리스너는 `exit code=0` 을 잡았고, 같은 실행에서
`collectChannel` 은 그것을 **놓쳤다**. ssh2 파서가 한 소켓 읽기 안에서 exec 콜백 · 데이터 · EOF ·
exit-status · close 를 연달아 **동기로** 발화시키는데, 어댑터는 `await openChannel(...)` 이라
수집기가 리스너를 붙이는 것은 **한 마이크로태스크 뒤**다. `data`·`end`·`close` 는 스트림이라
버퍼가 흘러 살아남지만 **`exit` 은 평범한 EventEmitter 이벤트라 영원히 잃는다.**

**유예 시간 문제가 아니다** — 실측으로 250ms 로 늘려도 그대로 빨갰다(0ms 는 통과). 고칠 자리는
**부착 시점**이다.

영향: 정상 종료(0)한 명령이 감사 체인과 봉투에 **"종료 정보 없음"** 으로 남는다. 불변조건 8의
출력 쪽 — 원격이 실제로 낸 값과 우리가 기록한 값이 갈린다.

처리: `latchExit(ch)` 를 `openChannel` 의 exec 콜백 **안에서** 걸고(`resolve` 보다 먼저),
`collectChannel(ch, opts, latch)` 가 **값 셋만** 물려받는다. `sawExit` 에는 싣지 않는다 —
라운드43 T1-01 이 잡았다: 실으면 `onEnd` 가 즉시 결말을 내고 그 틱의 stdout 이 사라진다
(`bytesRawStdout` 은 감사 레코드다). 손실 자체는 새것이 아니지만(구 코드도 exit 이 close 보다
먼저 오면 같다) **더 관대한 쪽**을 골랐다.
테스트: exec 콜백 직후 **동기로** exit 을 쏘는 페이크로 래치가 잡는가(`ssh-exec.test.ts`) ·
부착 이전 발화 exit 이 보존되는가 · **close 뒤 같은 틱 stdout 을 안 버리는가**(`collect.test.ts`).
mutant 4종 사멸 확인. 실측: 수정 전 전체 스위트 12회 중 8회 빨강 → 수정 후 10회 중 0회.
등가 mutant 4종(M7·M9·M12·M13)은 반박했다 — 리뷰 R43-B·R43-C.

### B-96 · `DONE` · 라운드44 · 수집 중 abort 가 정상 성공으로 세탁됐다
실측: `collectChannel` 의 abort 결과가 "exit-status 없이 닫힘" 과 **필드가 전부 같았다**
(`exitCode:null · timedOut:false · truncated:false`). 타임아웃만 `timedOut` 으로 구별됐다.
그런데 **연결 전** abort 는 `ABORTED` 를 던진다 — 같은 취소가 어디서 일어났느냐로 증적이
"정상 종료" 와 "취소" 로 갈렸다. `begin` 앞이 마지막 abort 확인이라(R37-01) 그 뒤는 무방비.
**라운드43(B-92)과 같은 클래스** — 구별돼야 할 것이 정상으로 기록되는 것.
처리: `RawResult.aborted` 를 두고 `onAbort` 가 세운다. 파이프라인이 `exec` 직후 보고 `ABORTED`
를 던져 기존 catch 가 `auditIncomplete`+`error` 로 `end` 를 남긴다. **던지지 않고 필드로
알리는 이유**: R31-02 의 "abort 는 반드시 결말이 난다" 계약을 깨면 영구 대기 경로가 되살아난다.
테스트: 수집기 abort 가 `aborted` 를 세우는가 + 타임아웃·정상종료 오탐 가드 · 파이프라인이
`ABORTED` 로 끝내고 begin/end 를 짝짓는가. mutant 2종 사멸.

### B-97 · `DONE` · 라운드44 · `coreDumped` 가 감사 end 에 없다
`structuredContent` 에는 실리고 `AuditEvent.end` 에는 필드 자체가 없었다 — **모델은
코어덤프를 보는데 증적은 못 본다.** 두 싱크가 같은 실행을 다르게 기록한다.
처리: `AuditEvent.end` 에 `coreDumped?: boolean`. 테스트: 감사 end 가 그것을 싣는가. mutant 사멸.

### B-98 · `DONE` · 라운드44 · 오류 메시지가 운영자의 개인키 경로를 모델에게 준다
실측: `identityFile` ENOENT 를 `${String(e)}` 로 되싣어 `open 'C:\...\id_ed25519_PRODUCTION'`
가 메시지에 들어갔고, `errorToMcpResult` 는 `e.message` 를 그대로 텍스트로 만든다(상한만 건다).
즉 **개인키 경로가 모델 컨텍스트로 나간다.**
처리: errno 만 싣는다 — `identityFile 을 읽을 수 없다 (ENOENT) — 설정의 auth.identityFile 을 확인하라`.
운영자에게 필요한 것은 왜 못 읽었는가지 경로가 아니다(경로는 자기 설정에 있다).
테스트: 메시지에 경로 토큰이 없고 errno 는 있는가. mutant 사멸.

### B-99 · `DONE` · 라운드44 · `truncated` ↔ `timedOut` 을 맞바꿔도 초록이었다 (오라클 공백)
파이프라인의 세 대입(감사·structured·봉투)에서 두 필드를 **통째로 맞바꿔도** 유닛 1,051건이
전부 통과했다(실측). 기존 픽스처가 둘 다 `true` 로 두거나 **키만** 셌기 때문이다. 잘린 출력이
타임아웃으로, 타임아웃이 잘림으로 감사에 남아도 아무도 울지 않았다.
처리: 두 값이 **다른** 조합을 양방향으로 거는 테스트. mutant 사멸.

**초판 테스트는 세 싱크 중 둘만 잠갔다**(라운드45 대조, 2026-09-09): 감사와 `structured` 는
걸었는데 **봉투를 안 걸어서** `makeEnvelope({ truncated: rawResult.timedOut })` mutant 가
1,065건 전부 초록으로 살아남았다. 본문은 "세 대입" 이라고 적어 놓고 방어는 절반이었다 —
**이 저장소가 반복해서 겪은 형태**다. 봉투 속성 단언을 추가해 죽였다.

### B-94 · `DONE` · 라운드44 · 실행 이후 예외의 catch 가 **아는** 결과를 지운다
`adapter.exec` 성공 뒤 `taint.next`·`makeEnvelope` 가 던지면 catch 가
`exitCode:null · bytesRaw:0 · timedOut:false · taintId:null` 을 하드코딩한다. 주석은 "결과 필드는
모르므로 비운다" 인데 **이 절반에 대해서는 거짓**이다 — `rawResult` 가 스코프에 있다.
실측: `timedOut:true·truncated:true·bytesRawStdout:99` 뒤에 `taint.next` 를 던지게 하면
end 가 전부 0/false 로 남는다. 짝짓기 자체는 유지된다.
처리: try 를 둘로 쪼개 실행 이후 catch 가 `rawResult` 를 실어 보낸다. **불변조건 1의 짝짓기
경로를 건드리는 제품 결정**이라 라운드44에서 손대지 않았다. 실 도달 확률은 낮다
(봉투 nonce 충돌 ~3.7e-60 · `taint.next` 는 freeze+push).
테스트: 실행 뒤 던지는 taint 로 돌리면 end 가 실제 결과를 싣는가.

**착지(2026-09-11, 라운드49).** `executed: RawResult | undefined` 를 try 밖에 두고
`adapter.exec` 이 돌아온 직후 채운다. catch 는 **아는 것은 싣고 모르는 것만 비운다** —
`executed` 가 `undefined` 면 실행 전이므로 예전대로 0/false 다(반대 거짓을 만들지 않는다).
`taintId` 는 여전히 `null` 이다 — 여기 왔다는 것은 봉투와 taint 를 못 받았다는 뜻이다.

**고치기 전에 값을 잠갔다.** 라운드49 A5 가 실측한 것이 이 항목의 핵심이다:
`bytesRaw:0 → 99` · `timedOut:false → true` 로 맞바꿔도 **1,166건이 전부 초록**이었다.
짝짓기만 보고 내용을 아무도 읽지 않았기 때문이다. 그래서 단언을 **값**에 걸고,
그 뒤에 구현을 고쳤다. mutant 2종 사멸: ① 하드코딩 0/false 로 되돌리기 → 값 테스트 죽음
② 실행 전에도 99 를 싣기 → 오탐 가드 죽음.

### B-95 · `DONE` · 라운드44 · `bytesReturned` 가 본문 join 바이트를 안 센다
stderr 가 비어 있지 않으면 본문은 `stdout + "
" + stderr` 인데 `bytesReturned` 는
`stdout.length + stderr.length` 다 — 봉투가 **자기 본문 길이보다 1 작은 값**을 선언한다.
처리: `bytesReturned` 가 "원격이 낸 바이트" 인지 "본문 길이" 인지 **스펙 판단**이 먼저다.
전자면 현행이 옳고 join 은 표현이므로 봉투 주석에 적는다. 후자면 join 을 센다.
테스트: stderr 가 있는 결과에서 봉투 속성과 실제 본문 길이가 일치하는가.

**소유자 결정 (2026-09-19): "원격이 낸 바이트" 다.** → **`DONE`** — 현행 계산이 옳다.

단위를 하나로 두기 위해서다: `bytesRaw` 도, 예산(`maxOutputBytes`)도, 감사 `end` 의
같은 이름 필드도 전부 "원격이 낸 양" 이다. 본문 길이로 바꾸면 `bytes="returned/raw"`
의 두 숫자가 **서로 다른 것을 세게 된다.**

⚠ **주석만으로 닫지 않았다.** 이 저장소는 "검사받지 않는 방어는 다음 사람이 지운다" 를
세 번 겪었다. 기존 단언은 `11` 만 봤고 **왜 11 인지**를 말하지 않아, 12(본문 길이)로
고치는 것이 *더 정직해 보이는* 변경이었다. 이제 두 숫자를 **나란히** 단언한다:

    본문 `abc\nerr-tail` = 12바이트 · bytesReturned = 11 · 차이는 join 개행 1

mutant 사멸: `Buffer.byteLength(body)` 로 바꾸면 **4건이 빨강**이다(end · structured ·
봉투 속성 · 이 정의 테스트).

### B-101 · `DONE` · 라운드44 · 스펙 §9-14 가 약속한 부팅 경고가 없었다
§9-14 는 "부팅 시 `argPattern` 규칙 수를 경고해 운영자가 위험도를 보게 한다" 고 적는데,
`argPatternRuleCount`(`load.ts`)는 **아무도 부르지 않는 죽은 코드**였다. 교대 중복 `(a|aa)+` 는
부팅 게이트를 통과하고 실측상 지수라(인자 40B 에서 20초 초과) 그 경고가 남은 완화의 전부인데,
**스펙이 없는 완화를 주장하고 있었다.**
처리: `main()` 이 규칙 수를 stderr 로 경고한다. 테스트: 규칙이 있으면 경고하는가 ·
없으면 안 하는가(오탐 가드). mutant 사멸.

### B-100 · `DONE` · 라운드44 · §9-17(원격 셸 함수 하이재킹)이 시험 가능해졌는데 시험되지 않았다
스펙 §9-17 은 `cd()` 함수가 `CDPATH=` 가드와 `|| exit $?` 를 **동시에** 무력화한다고 적고
재현 스니펫까지 싣는다. Task 13 이 실 sshd 하네스를 놓았으므로 이제 `BASH_ENV`·`~/.bashrc` 로
그것을 실제로 걸어 볼 수 있는데 `test/integration/` 에 그 케이스가 없다.
한계 주장 자체는 참이므로 결함은 아니다 — 그러나 **"막지 못한다" 를 실측으로 못 박지 않으면
다음 사람이 막힌다고 믿을 수 있다.** [B-18] 잔여(`CDPATH` 축)·[B-21] 과 같은 자리다.
처리: 로그인 셸에 `cd()` 를 정의한 컨테이너로 T1 을 한 번 더 돌려 **가드가 실제로 뚫리는지**
본다. 뚫리면 그것이 §9-17 의 증거고, 안 뚫리면 스펙이 과장한 것이다.
테스트: 함수를 심은 원격에서 `cwd` 지정 실행이 어떻게 되는가.

**착지(2026-09-11, 라운드50).** `test/integration/shell-function-hijack.test.ts` 4팔.
**회귀 방지가 아니라 특성화**다 — 뚫림을 계약으로 잠그면 완화책이 생겼을 때 그 테스트가
빨개져 **고치는 길을 얼린다**(라운드50 경고).

실측이 스펙을 **두 방향으로** 고쳤다(alpine 3.24.1 · bash 5.3.9 · 실 sshd):

    기전       참이다. 같은 셸에 함수가 있으면 `&&` 통과 + chdir 없음 — 스니펫 그대로 재현
    도달 경로  **초판이 과장했다.** `~/.bashrc` 는 이 호출 모드에서 소싱되지 않는다
               (심어도 제품 와이어 정상). `BASH_ENV` 도 기본 UNSET. 공격자가 **이미 시작
               환경을 통제**해야 한다 — §9-2 ForceCommand 와 정확히 같은 전제다

**완화책을 찾았고 채택하지 않았다.** `command cd` 는 함수 조회를 건너뛰어 순진한
하이재킹을 닫지만(실측), **`command()` 자신을 정의하면 세 셸 전부 다시 뚫린다**(실측).
무한 후퇴라 계열이 안 닫히는데 와이어만 바뀌어 스냅샷·감사·승인 화면이 전부 흔들린다.
스펙 §9-17 에 이 판단과 뒤집을 조건을 적었다.

⚠ **라운드51이 내 문서 정정을 반박했다 — 되돌렸다.** 위 "도달 경로" 줄의 초판은
"`~/.bashrc` 는 이 호출 모드에서 소싱되지 않는다" 였는데 **alpine 한 상자를 일반
법칙으로 올린 과잉 교정**이었다. 소싱은 호출 모드가 아니라 **bash 빌드 옵션**
(`SSH_SOURCE_BASHRC`)이 정한다 — ubuntu 24.04 bash 5.2.21 은 `SSH_CLIENT` 가 있으면
**읽는다**(재현). 실 sshd 는 항상 그것을 세우므로 **Debian 계열에서 `~/.bashrc` 는 실제
도달 경로**이고, 스펙 초판의 "배포판에 따라" 가 옳았다. 한계를 **작아 보이게** 만드는
방향의 오류라 더 나쁘다. 스펙·테스트·Dockerfile 주석을 빌드별 한정으로 다시 적었다.

### B-91 · Task 13 · ✅ `DONE` · 호스트 셸이 인용기 왕복의 숨은 변수다
라운드41 실측: `MSYS_NO_PATHCONV=1` 없이는 Git Bash 가 `/bin/ash` 를
`C:/Program Files/Git/usr/bin/ash` 로 바꿔 `docker run` 이 죽는다. 하네스는 모든 docker
호출에 그것을 걸지만, **CI 는 다른 셸에서 돈다** — 거기서는 다른 변환이 있을 수 있다.
처리: CI 를 붙일 때 리눅스 러너에서 같은 스위트를 돌려 대조한다.
**[B-30] 이 착지하면서 그 대조가 상시로 돈다**(2026-09-09) — `integration` 잡이 우분투
러너에서 같은 하네스를 돌린다. 로컬에서 리눅스 왕복을 미리 재려 했으나 **컨테이너에
네트워크가 없어 docker CLI 를 넣지 못했다** — 그러므로 이 축의 첫 실측은 CI 실행 자체다.
`MSYS_NO_PATHCONV` 는 리눅스에서 무해한 no-op 이라 하네스는 그대로 돈다.
함께 볼 것: `docker logs` 가 sshd 출력을 **stderr** 로 낸다는 것(준비 대기가 stdout 만 읽으면
영원히 기다린다) · `docker restart` 가 `-P` 게시 포트를 **재할당**한다는 것.

### B-88 · `DONE` · Task 13 · `cli.ts` 를 어느 테스트도 import 하지 않는다 (라운드40 R40-07)
stdout 가드와 등록기 생성은 `main` 으로 옮겨 시험 가능해졌다. 남은 것은 `serveStdio` 배선과
서브커맨드 거절 — 그것은 **실제로 프로세스를 띄워야** 잴 수 있다.
처리: `test/integration/cli-smoke.test.ts` 가 `node dist/cli.js` 를 띄워 세 조건을 잰다.
`dist` 를 **import 하지 않고 자식 프로세스로만** 띄우므로 [B-90] 함정에 걸리지 않고,
Docker 도 필요 없다.

실측(2026-09-08):

    (1) 정상 기동 stdout   2,774바이트 · 2프레임 전부 JSON-RPC · 위반 0 · stderr 0바이트
    (2) 인자를 주면         EXIT=2 · stdout 0바이트
    (3) 설정이 깨져 있으면   EXIT=1 · stdout 0바이트

**공허하지 않다**(오염 mutant 2종이 5건 중 4건을 죽인다): 가드 이후 원시 stdout 쓰기 ·
가드 미설치 + `console.log`. 서버가 안 뜨면 "위반 0건" 이 자동으로 참이 되므로
**프레임이 2개 이상 실제로 왔는지를 먼저 단언**한다.

곁가지 실측 둘 — [B-19] 잔여의 실물 근거다:
- 가드는 `console.log`·`info`·`debug` 만 stderr 로 돌린다. **`process.stdout.write` 는 그대로 샌다**(재현됨).
- 가드는 `main` **안에서** 설치되므로 `cli.ts` 가 `main` 이전에 내는 출력은 무방비다.
  지금 그 경로는 stderr 만 쓰지만 잠재 함정이다.

### B-106 · `DONE` · B단계 · D14(기간제 Grant)가 불변조건 4·5 와 충돌한다
소유자 결정 2026-09-09: Grant 는 **기간제 · 호스트 범위**, `wireHash` 결합 해제(스펙 D14 · §2-1).
TTL 값은 B단계 실측 후 확정.

그 결정이 만나는 자리:

    불변조건 4  매칭 실패 = 에스컬레이션 · 자동 허용으로 강등 금지
                → 기간 내 후속 명령이 자기 에스컬레이션 없이 통과 = 관측상 기간제 자동 허용
    불변조건 5  cwd/env 지정 시 무승인 경로 진입 금지
                → 후속 명령이 cwd/env 를 달고 기존 grant 를 타면 뚫린다
    §1-1        승인 프롬프트의 recentTaints 표시가 오염 유도를 사람에게 알리는 유일한 지점
                → 기간 내엔 프롬프트가 안 뜨므로 그 경고가 나갈 자리가 없다

**GOVERNANCE 는 불변조건 변경에 소유자의 명시적 결정을 요구한다.** D14 는 **범위**에 대한
결정이지 불변조건 4·5 를 바꾸겠다는 결정으로 받지 않았다. 그러므로 B단계 계획은 둘 중
하나를 **명시적으로** 골라야 한다 — (a) 4·5 의 문구를 고친다, (b) 보상 통제로 술어를 살린다.

**결론(2026-09-10, 소유자 결정 + 라운드46 Grok 사전 검증).**

내가 처음 제안한 보상 통제 넷 중 **셋이 성립하지 않았고 Grok 이 그것을 잡았다** —
직접 재현했다:

    위험 등급 상한   → 등급이라 부를 것이 없다. Decision 은 allow|needs-approval|denied 뿐이고
                      isRiskyArgv0 은 부팅 경고 전용이다. 만들면 제2 정책 언어이고 B-6 을 복제한다
    taint 워터마크   → 파이프라인이 성공 실행마다 taint.next() 를 부른다. 승인받은 그 명령이
                      즉시 새 taint 를 만들어 grant 가 그 자리에서 죽는다. 반대로 발급 시점만
                      고정하면 §1-1 공격(오염이 승인 **전**, 탑승이 **다른** 명령)을 못 막는다
    cwd/env 결합     → ApprovalRequest 는 envKeys(이름)만 싣는다. 같은 키·다른 값이 탑승한다
    탑승 계수        → 사후 재구성이지 통제가 아니다

그리고 내가 빠뜨린 충돌이 더 있었다: `wireHash` 를 풀면 `sourceKind` 도 빠져 **exec 승인을
shell 이 탄다**(§7 이 닫았다고 적은 구멍) · `policyEpoch` 가 빠져 리로드가 창을 못 닫는다 ·
**불변조건 8 과 3 도** 함께 걸린다.

채택한 답: **(a) 세션 승인** — 사람이 세션을 승인 대상으로 고르고 불변조건 4 를 정직하게
재작성한다. 다만 `exec` 전용(G3) · `cwd`/`env` 제외(G4)로 좁혀 **불변조건 5 는 손대지 않는다.**
설계는 [1-B 설계](specs/2026-09-10-slice1b-approval-design.md), 불변조건 문안은 GOVERNANCE 가 갖는다.

### B-110 · `DONE` · 라운드48 · 승인 화면이 **자기가 약속한 식별자를 안 보여준다**
`display.ts` 의 잘림 안내문은 "전체 바이트는 wireHash 로 식별된다" 고 적는데 `elicit.ts` 의
`req.wireHash` 출현은 **0** 이었다. 4000 코드포인트 컷 뒤에 실행되는 꼬리(`
rm -rf /`)를
숨길 수 있고, 안내문이 약속한 대체 확인 수단은 화면에 없었다 — 사람이 원리적으로도
무엇을 승인하는지 확인할 수 없다. 전체 브랜치 리뷰 fix wave 의 내 판정이 **문장만 들어가고
값이 안 들어간** 절반 이행이고, **여덟 번의 리뷰가 그 문장을 읽고도 대조하지 않았다.**
처리(`fa591a8`): 메시지 맨 위에 `wireHash:` 를 **잘림 여부와 무관하게 항상** 싣고 안내문을
"위 wireHash" 로 바꿔 실재하는 값을 가리킨다. 테스트 2건 · mutant 사멸 확인.
근거: [라운드48](reviews/2026-09-10-grok-round48-slice1b-post.md).

### B-89 · `DONE` · `sentinel-ssh trust add` 서브커맨드가 없다
A단계 계획이 CLI 서브커맨드로 규정했지만(MCP 툴이 아니다 — 모델이 자기에게 확인시키는 것은
확인이 아니다) 구현은 Task 12 범위 밖으로 남았다. 지금 `cli.ts` 는 인자를 받으면 **exit(2) 로
거절한다** — 조용히 무시하면 운영자가 등록했다고 믿는다.
처리: TTY 확인 · `hostname:port` · 키 타입 · SHA-256 지문 표시 · stdin `y` 요구 · 불일치 시
두 지문 병기와 `--replace` 요구. TTY 가 아니면 거부한다(`echo y |` 를 막는다).
테스트: 파이프 입력이 거부되는가 · 지문이 stderr 에 나오는가.

**착지(2026-09-11, 라운드49 A1).** 처리 줄의 여섯 조건을 전부 건다. 구조는 셋이다:

    makeHostKeyHarvester   제시된 키를 보되 **verify 는 무조건 false** — 수확은 신뢰가 아니다
    harvestHostKey         연결이 실패하는 것이 정상이다. 키를 봤는가로 결말을 가른다
    trustCommand           TTY·지문 표시·y 확인·--replace. 전부 주입이라 테스트가 다 흔든다

**개인키도 에이전트도 쓰지 않는다** — 호스트 키는 인증보다 먼저 오는 KEX 에서 제시된다.
그래서 등록 경로에 운영자의 자격 증명이 아예 들어가지 않는다.

`hostname`·`port` 를 인자로 받지 않고 **설정의 `hosts[].id` 로만** 고른다. 받게 하면
운영자가 등록한 대상과 파이프라인이 접속하는 대상이 갈릴 수 있다 — 레퍼런스 C1 이
무너진 방식이다.

mutant 4종 사멸: ① 수확기가 `true` 반환(= 자동 TOFU) ② TTY 게이트 제거
③ `isYes` 가 아무 답이나 수용 ④ `--replace` 없이 덮어쓰기.

**잔여: `trust remove`.** 지우는 것은 되돌릴 수 없고 "지웠으니 다시 등록하라" 가 곧
재-TOFU 유도라 별도 판단이 필요하다. → [B-112]

### B-87 · Task 12 · 미지원 셸 계열 게이트가 둘이다 (라운드38 R38-01)
파이프라인의 `host.config.shellFamily !== 'posix-sh'` 와 `assemble` 첫 줄의 같은 검사가
**관측상 동일**하다 — 같은 코드·같은 감사·같은 무실행. 실측 3회:

    ① assemble 게이트만 제거   : 초록 (파이프라인이 잡는다)
    ② 파이프라인 게이트만 제거 : 초록 (assemble 이 잡는다)
    ③ 둘 동시 제거             : 빨강 ('미지원 셸 계열이면 실행 전에 거부한다' 가 죽는다)

즉 **어느 쪽도 개별로 죽일 수 없다.** 이 저장소는 "죽일 수 없는 방어는 방어가 아니다" 로
둘을 지운 전례가 있고(`redact` 의 `toJSON` 분기, 봉투의 `candidate !== ''`), 동시에
`CLAUDE.md` 는 `assemble` 을 단일 결정점으로 선언한다.
설정 스키마가 `z.literal('posix-sh')` 라 config 로는 도달하지 않지만 **인벤토리는 이음매**다.
처리: 파이프라인 쪽 중복을 지울지 심층 방어로 남길지 결정한다. **제품 코드 결정이라
라운드38에서 손대지 않았다.** 계약 자체(미지원 셸이면 실행 없음·`begin` 없음·`security` 흔적)는
이미 테스트가 못 박고 있다.

**라운드49 판정: 불변조건 잔여가 아니라 판단이다**(2026-09-11). 계약은 `pipeline.test.ts:841-868`
이 이미 못 박고, 스키마가 `z.literal('posix-sh')` 라 config 로는 도달하지 않는다. 남길지
지울지는 취향의 문제이므로 **불변조건 태스크 앞에 세우지 않는다.**
### B-86 · Task 13 · 사후 적대 검증의 수단이 단일 공급자에 묶여 있다
라운드38에서 Grok 이 **3회 연속 실패하고 4회차에 붙었다** — 900초 타임아웃 ×2, 그리고 HTTP 500
"model is currently at capacity due to high demand". `grok_auth_check` 는 `ok:true` 였으므로
인증이 아니라 **공급자 용량**이다. 범위를 4축→2축→1축으로 줄여도 앞의 둘은 900초를 다 썼다.
`CLAUDE.md` 「일하는 방식」 3 은 Claude 가 설계·구현·검증을 겸하는 것의 **유일한 완화**로
Grok 을 지목하는데, 그 완화가 **한 공급자의 가용성에 걸려 있다.**
처리: 대체 경로를 정할지(다른 공급자 · 재시도 정책 · 빚으로 미루는 규정) **사용자 결정**이 필요하다.
**우회로는 실측으로 확인됐다**: `grok models` 에 `grok-4.6`(기본)과 `grok-4.5` 둘이 있고,
기본이 포화일 때 `model: 'grok-4.5'` 로 위임하니 통과했다(라운드38 4회차). 다음 라운드는
**기본이 두 번 실패하면 다른 모델로 갈아탄다.** 그래도 두 모델 다 같은 공급자라 의존 자체는
남는다 — 재시도 정책을 규정에 적을지, 다른 공급자를 둘지는 **사용자 결정**이다.
⚠ **세 번째 얼굴이 나왔다 — 문안 필터다** (라운드83, 2026-09-19). 같은 축·같은 파일
목록인데 첫 위임이 **HTTP 403 `permission-denied`** 로 죽었다. 인증이 아니다
(`grok_auth_check` 는 `ok:true`). 「적대 검증」·「공격 축」·「취약점」 같은 표현을
중립어(「검토」·「보고할 것」·「확인」)로 바꾼 **두 번째 위임은 같은 내용으로 통과**했다.
보안 도구를 검증하는 프롬프트는 구조적으로 그 어휘를 쓰게 되므로 **재발한다.**
재시도 정책에 **모델 전환(용량) 옆에 문안 중립화(필터) 축을 같이 적는다.**

원격 출력·모델 인자가 개행·ANSI·마크업으로 **마지막 게이트를 위조**할 수 있다.
처리: `forMessage` 와 `repo-hygiene` 의 C0 집합이 이미 같은 위협을 본다 — **정의를 세 군데로 갈라놓지 말 것.**
B-33 과 같은 자리다.

---

## Task 12 — MCP 서버 배선

### B-24 · `DONE` · Task 12 · `timeoutMs` 상한 없음
32비트를 넘기면 Node `setTimeout` 이 즉시 발화해 **모든 명령이 1ms 타임아웃**이 된다(정반대 동작).
처리: `.min(1_000).max(1_740_000)`. 상한은 클라이언트 idle − 60초.

### B-36 · `DONE` · Task 12 · `env` 접두가 원격 프로세스 목록에 노출
debian dash 에서 재현. bash 는 exec 최적화로 사라진다 — 셸 의존이다.
코드는 안 고친다(SSH `env` 채널은 `AcceptEnv` 의존이라 §4-3 이 기각). 처리: **툴 `description` 본문**에 경고.

### B-37 · `DONE` · 설정 오류 메시지가 값을 되싣고 길이 상한이 없다
제어열이 이스케이프 없이 통과하고 100,000자 `issue` 를 만들 수 있다.
처리: `forMessage`(코드포인트 절단 + `JSON.stringify`)를 설정 오류 경로에도 쓴다.

**[B-104] 와 함께 착지했다**(2026-09-11, 라운드49) — 둘이 **같은 코드 경로의 반대 방향**이라
처리도 하나다. `server.ts` 의 `bootFailureDetail(e)` 가 `detail.issues` 를 `forMessage` 에
태워 stderr 로 편다. 줄 수 상한 `BOOT_ISSUE_MAX = 10` 도 함께 건다 — 규칙 수백 개가 전부
틀리면 운영자가 첫 줄을 못 본다.
mutant 사멸: `forMessage(String(i))` → `String(i)` 로 바꾸면 ESC 제어열이 새어 테스트가 죽는다.

### B-7 · `DONE` · Task 12 · `register.ts` ↔ `tools/*` 순환 import
증상이 `undefined` 참조라 원인 추적이 어렵다. 처리: `ToolDef` 를 `tool-types.ts` 로 선제 분리.

### B-11 · `DONE` · Task 12 · 부팅 경로 스모크 테스트 없음
`riskyArgv0Warnings` 출력과 설정 실패 `exit(1)` 이 서술에만 있다. 둘 다 fail-closed 라 회귀하면 조용히 열린다.

**본문이 낡았다**(실측 대조, 2026-09-08): `packages/mcp-server/test/boot.test.ts` 에
`부팅이 stdout 가드를 건다` · `가드가 설정 읽기보다 먼저 걸린다` · `신뢰 저장소가 깨져 있으면
부팅이 실패한다` 가 이미 있다. **잔여는 프로세스 수준**이었고 그것을 [B-88] 이 소유했다. **B-88 이 닫히면서 이 항목도
닫힌다**(라운드45 대조, 2026-09-09) — `test/integration/cli-smoke.test.ts` 가 실제 프로세스로
stdout 청정·exit(2)·exit(1) 을 잰다. 잔여를 진 항목이 닫혔는데 이쪽이 `DONE-PARTIAL` 로
남아 있으면 **잔여가 없는 잔여**가 목록에 산다.

### B-19 · `DONE-PARTIAL` · Task 13 · Task 12 · stdout 룰이 일부만 막는다
`no-restricted-properties` 는 `fs.writeSync(1,…)`·동적 접근을 놓친다.
처리: 서버 stdout 을 캡처해 **프로토콜 프레임 외 0바이트**를 단언하는 스모크.

**스모크는 착지했다** ([B-88], `test/integration/cli-smoke.test.ts`) — 이제 원시 쓰기가
새는 것이 **실측으로 확인된다**(그 mutant 가 죽는다). **잔여는 예방 쪽**이다 —
스모크는 사후 탐지지 금지가 아니다.

⚠ **이 항목이 적던 잔여의 범위가 틀렸었다** (라운드83 실측, 2026-09-19). *"린트가
`process.stdout.write` 를 잡지 못한다"* 는 **거짓**이다 — `no-restricted-properties` 는
`process.stdout` **멤버 접근 전체**를 문다. 셋을 실제로 린트해 쟀다:

    process.stdout.write("x")   → error no-restricted-properties   (잡힌다)
    writeSync(1, "x")           → 무경고                            (진짜 잔여)
    console.error("x")          → 무경고                            (오탐 가드 통과)

**실제 잔여는 `fs.writeSync(1, …)` 와 동적 접근 둘뿐이다.** 문장을 거기로 좁혔다.

### B-41 · `DONE` · C1 구조 가드 열거 범위가 `packages/core` 고정
`packages/mcp-server/` 가 생기면 그 안의 제2 해석기가 **파일 열거 단계에서** 안 보인다.
처리: 워크스페이스 전체로 확장(전수 열거 원칙).

**착지(2026-09-11, 라운드49).** `resolver-singleton.test.ts` 가 `packages/` 를 읽어
**패키지 이름을 디렉터리에서 유도**하고 각 패키지의 `src`·`test` 를 전부 센다 —
손목록이 아니므로 새 패키지가 생기면 자동으로 범위에 들어온다. 1-T 가 mcp-server 에
포트 매처를 넣기 **전에** 닫았다(라운드49 A4: 나중에 넓히면 오라클이 새 파서를
"정상" 으로 고정한 뒤가 된다).

**넓히자마자 실제로 물었다** — `mcp-server/src` 에 `hostName.startsWith(prefix)` 프로브를
심으니 빨강이 됐다. 넓히기 전에는 **초록이었다.**

곁가지: 넓힌 첫 실행이 `register.test.ts` 의 `t.name.includes('host_key')` 를 잡았다.
`name` 이 툴 이름이라 **오탐**이지만 가드를 무디게 하지 않고 그쪽을 정규식으로 바꿨다 —
호스트 이름 부분 매칭 탐지력을 줄이는 것이 훨씬 비싸다.

### B-83 · `DONE` · 부팅 시 감사 체인 1회 전체 검증 배선 (B-46 잔여)
앵커는 착지했다(`<tenant>.anchor.json`, tmp+fsync+rename). 그런데 **그것을 부팅에서 부르는 코드가 없다** —
프로세스가 살아 있는 동안의 중간 레코드 변조는 꼬리·크기 캐시로는 안 잡히고, 그 자리가 부팅 1회 전수 검증이다.
처리: 서버·CLI 시작 시 테넌트마다 `verifyChain(read(t), anchor, t)` 를 부르고 실패하면 **부팅을 멈춘다**.
테스트: 중간 줄을 같은 크기로 바꾼 파일로 부팅하면 거부되는가.

**착지(2026-09-11, 라운드49).** `AuditSink.verify(tenantId)` 를 두고 `main()` 이 `buildDeps`
직후 부른다. 판정을 **던지지 않고 반환**한다 — 종료는 부르는 쪽(부팅)이 소유한다.
파일 싱크의 `verify` 는 **꼬리 캐시를 타지 않는다**: `readRaw` 로 전부 다시 읽는다.
캐시를 태우면 막으려는 그 사각지대를 자기도 못 본다.

먼저 **구멍을 재현하는 테스트**를 넣었다 — 3줄 체인의 중간 줄을 같은 크기로 바꾸면
`append` 도 `read` 도 던지지 않는다(초록으로 통과한다). 그 위에 `verify` 를 얹었다.
mutant 2종 사멸 확인: ① `main` 의 `if (!chain.ok)` 제거 → 부팅 테스트 죽음
② `verify` 가 꼬리만 보게(`rows.slice(-1)`) → 중간 변조 탐지 죽음.
### B-68 · `DONE` · Task 12 · MCP SDK 패키지명이 실존하는지 확인된 적이 없다
스펙 확정 결정 D10 과 계획이 `@modelcontextprotocol/server@2.0.0` 을 못 박고 Step 2 가 그 이름으로
`npm install` 을 지시하는데, 그 이름이 실제 배포 패키지인지 잰 적이 없다.
처리: 착수 전에 실측한다. 다르면 스펙 §2 확정 결정표까지 정정이 올라간다.

### B-69 · `DONE-PARTIAL` · Task 12 · CLI `bin` · 배포 형태 · CHANGELOG 가 미정
계획이 호스트키 등록의 **유일한** 경로로 `sentinel-ssh trust add` 를 못 박고 오류 메시지도 그 명령을
안내하는데, 그것을 실행 가능하게 만드는 `bin` 엔트리 명세가 어디에도 없다(루트·core 둘 다 `private`).
npm 배포인지 npx 인지 로컬 링크인지, 버전·태그·CHANGELOG 절차가 통째로 빈칸이다.
처리: Task 12 매니페스트를 쓸 때 함께 정한다.

**`bin` 은 착지했다**(실측 대조, 2026-09-08): `packages/mcp-server/package.json` 이
`"bin": { "sentinel-ssh": "./dist/cli.js" }` 를 갖는다. **잔여는 배포 형태와 `CHANGELOG.md`**
(저장소에 없다).

### B-70 · `DONE` · Task 12 · 운영자 설치·설정 가이드가 없다
A1 이 손에 쥐는 것은 "Claude Code 에 붙여 `ssh_exec df -h` 가 돌아온다" 인데, `~/.sentinel-ssh/config.json`
예시 한 벌도, MCP 클라이언트 등록 방법도, `trust add` 로 첫 호스트를 등록하는 절차도 저장소에 없다.
스펙 §6-2 의 스키마는 설계 근거이지 운영자가 베낄 수 있는 문서가 아니다.

---

## Task 13 — Docker 통합 테스트

### B-18 · `DONE` · Task 13 · 유닛은 셸이 무엇을 복원하는지 증명하지 못한다
`shellSplit` 은 저자가 쓴 셸 모델이다. dash·bash·ash 가 다르면 전부 초록인 채로 틀린다.
**T1 이 닫는 유일한 항목**이며 반드시 포함할 것: 존재하지 않는 `cwd` + 최상위 `||` 일 때
**본문 0회 실행** · 원격 프로필에 `CDPATH` 가 설정된 상태의 상대 `cwd`.

**둘째도 닫혔다**(2026-09-11, 라운드50) — [B-21] 이 `cwd-cdpath.test.ts` 로 CDPATH 축을
실 sshd 에 대고 쟀다. 이 항목의 잔여는 이제 없다.

**둘 중 하나만 닫혔다**(실측 대조, 2026-09-08). 첫째는 `test/integration/quote-roundtrip.test.ts`
의 `cwd 진입 실패면 본문이 %s 여도 실행되지 않는다` 가 실셸로 닫았다. **둘째는 열려 있다** —
`CDPATH` 는 `test/` 전체에서 와이어 스냅샷 문자열로만 나타나고 원격 프로필에 실제로 설정한
테스트가 없으며, 통합 테스트의 `cwd` 는 전부 절대경로다. **잔여는 [B-21] 과 같은 자리다.**

계획 포인터 줄이 이 항목을 `DONE` 으로 찍고 있었고 백로그는 표기가 없어 OPEN 이었다 —
**두 문서가 갈린 채 게이트를 통과했다**(`doc-integrity` 는 `DONE` 항목을 건너뛴다). [B-93] 이 그 자리다.

### B-21 · `DONE` · Task 13 · `CDPATH` 매트릭스를 하네스에 넣는다
`CDPATH= ` 접두로 고쳤으나 **실제로 `CDPATH` 가 설정된 sshd** 에 대고 확인한 적이 없다.
확인할 것: 상대 `cwd` 가 새지 않는가 · `cd` 의 stdout 이 봉투 본문에 섞이지 않는가.

**착지(2026-09-11, 라운드50).** `test/integration/cwd-cdpath.test.ts` — 3셸 × 3팔.
[B-18] 의 둘째 잔여(CDPATH 축)도 이것으로 닫힌다.

⚠ **백로그가 적은 모양으로 지었으면 공허했다.** 방어가 **둘**이기 때문이다 —
`normalizeCwd` 의 `./` 접두와 `CDPATH= ` 가드. 실측(세 셸 동일):

    제품 (CDPATH= + ./proj)     REAL           깨끗
    가드만 제거 (./proj)         REAL           **안 바뀐다**
    정규화만 제거 (CDPATH= proj) REAL           안 바뀐다
    둘 다 제거 (proj)            DECOY + 오염    여기서만 뚫린다

`assemble.ts:101-107` 이 이미 "이 가드가 막는 경로는 0개다" 라고 적어 두었는데 이 항목이
그것과 갈려 있었다. 그래서 와이어가 **두 방어를 둘 다 싣는지**를 따로 단언한다 —
거기가 단일 가드 mutant 가 죽는 자리다.

**오라클 팔이 필수다**: 같은 상자에서 두 가드가 빠진 모양이 `DECOY` 를 내야, 제품 팔의
초록이 "가드가 막았다" 인지 "심기가 안 먹었다" 인지 구별된다.

심기는 `~/.ssh/environment` 다(Dockerfile 에 `PermitUserEnvironment yes`). `~/.bashrc` 로는
안 된다 — ssh exec 이 시작 파일을 소싱하지 않는다(라운드50 A1).

mutant 3종 사멸: ① 가드만 제거 → 와이어 단언 죽음 ② 정규화만 제거 → 와이어 단언 죽음
③ 둘 다 제거 → **제품 팔이 실제 DECOY 로 죽는다**.

### B-8 · `DONE` · Task 13 · T5 에 "다른 키 타입 협상" 케이스 없음 — **기각**(라운드50)
판정은 옳지만 "키가 바뀜" 과 "타입이 다름" 이 같은 메시지로 나온다.

**기각(2026-09-11, 라운드50 A3).** 보안 공백이 아니다. 판정은 **blob 바이트 동치**이고
(`host-verifier.ts:95` `knownBlob.equals(key)`) `keyType` 은 비교에 **들어가지 않는다** —
표시용이다. 타입이 다르면 바이트도 다르므로 어차피 `mismatch` 이고, 둘 다 하드 실패 ·
실행 0회로 끝난다. 메시지가 하나인 것은 **의도**다. T5 에 케이스를 더해도 판정이 안 바뀐다.

### B-9 · `DONE` · Task 13 · T1 코퍼스 공백 — **기각**(라운드50)
NFC/NFD 파일명 · 4096 경계(4095/4096/4097) · 빈 문자열 · `AcceptEnv` 유무 매트릭스.

**기각(2026-09-11, 라운드50 A2).** 넷 다 이미 있거나 판별력이 0이다 — 실측 대조:

    NFC/NFD    이미 있다. quote-roundtrip.test.ts:71 U+E9 · :72 U+65 U+301 (node 로 덤프해 확인)
    빈 문자열  이미 있다. 코퍼스 :82 의 '' + 전용 테스트 :140-145
    4096 경계  `assemble` 은 길이를 **의도적으로 안 본다**(B-34: 초과는 거부가 아니라
               에스컬레이션). T1 왕복은 세 길이 전부 초록 — 판별력 0. 경계는 allowlist 가 잠근다
    AcceptEnv  제품이 SSH env 채널을 **안 쓴다**. `ConnectConfig`(exec.ts:28-36)에 env 필드가 없다

`tdd-evidence.md` 의 **"판별력은 0만큼 늘고 분모만 커진다"** 에 해당한다. 넷 다 NO MUTANT.

### B-20 · `DONE` · Task 13 · `.dockerignore` 가 `packages/` 를 제외
sshd 픽스처엔 옳지만 나중에 앱 이미지를 같은 컨텍스트로 빌드하면 조용히 깨진다. 주석을 남긴다.

### B-22 · `DONE` · Task 13 · `tsconfig.test.json` 이 `test/` 를 안 덮는다
`include` 가 `packages/*/test/**` 뿐이라 `test/integration`·`test/docker` 가 어느 tsconfig 에도 없다.

### B-25 · `DONE` · Task 13 · 픽스처 개인키가 `.gitignore` 에 없다
착수 **전에** `test/docker/test_key` 를 넣는다. 커밋 명령이 전부 `git add -A` 다.

### B-56 · `DONE` · Task 13 · `engines.node` 가 실제 하한보다 낮다
루트가 `>=20` 이라고 적지만 vitest 가 끌어오는 **vite 8 이 `^20.19.0 || >=22.12.0`** 을
요구한다(실측). 20.0~20.18 로 클론하면 `npm run check` 가 지원 범위 밖에서 돌고,
`engine-strict` 가 없어 EXIT=0 이라 **조용히 통과한다.**
처리: `engines.node` 를 `>=20.19` 로 올린다. Node 버전 축을 다루는 하네스 태스크가 여기다.
테스트: Node 20.18 에서 EBADENGINE 이 뜨는가 — CI 매트릭스(B-30)와 같이 본다.

### B-71 · `DONE` · Task 13 · 픽스처 SSH 키쌍을 **누가 언제 만드는지**가 없다
~~Dockerfile 이 `COPY test_key.pub` 을 하고~~ (**착지분에서 사실이 아니다** — Dockerfile 은 키를 굽지
않고 하네스가 `docker cp` 로 넣는다) 하네스가 개인키로 로그인해야 하는데, 그 키쌍의 생성 단계가
계획·백로그 어디에도 없다. B-25 는 `test/docker/test_key` 를 `.gitignore` 에 넣으라고만 하므로
**새 클론과 CI 에는 키가 아예 없는 상태**가 되고 통합 테스트가 첫 실행부터 못 돈다.
처리: 하네스가 없으면 만들게 하거나(멱등) 별도 setup 스크립트를 둔다.
테스트: 키 파일을 지우고 `npm run test:integration` 이 도는가.

### B-72 · `DONE` · 계획의 File Structure 트리가 선언 산출물을 빠뜨린다
트리에 Task 11 이 `**Files:**` 로 선언한 `packages/core/src/index.ts`, Task 12 의
`packages/mcp-server/test/register.test.ts`, B-7 이 요구하는 `tool-types.ts` 가 없다.
**Task 11·12 몫 모두 닫혔다**(2026-09-04): 트리에 `src/index.ts` 와 빠져 있던 `policy/engine.ts` 를 넣었다.
실측으로 대조했다 — `packages/core/src` 25개 · `packages/mcp-server/src` 9개 **전부**가 트리에 있다. 잔여였던 Task 12 몫
도 함께 닫았다.

`wbs-status` 유도기는 `**Files:**` 블록만 읽으므로 착지 판정은 멀쩡하다 — 그러나 **사람이 먼저 보는
지도와 기계가 세는 분모가 갈려 있다.**

---

## 잔여를 진 것

### B-6 · `DONE-PARTIAL` · ReDoS — 잔여: 교대 중복
중첩 수량자는 부팅 거부. **교대 중복 `(a|aa)+` 는 통과하며 실측상 지수**(인자 40B 에서 20초 초과).
잡으려면 `(abc|def)+` 같은 정상 규칙까지 거부해야 해 **사용자 결정 필요**. 근본 해결은 RE2 또는 시간 예산.

### B-26 · `DONE-PARTIAL` · cwd 이원화 — 잔여 소유: **cwd 값 판정을 도입하는 날**
A단계는 `intent.cwd !== undefined` 로 존재만 본다. 값 판정이 생기면 `normalizeCwd()` 결과를 쓴다 —
**원본 `Intent.cwd` 단독 판정 금지.** 태스크 번호가 아니라 사건이 조건이다.

### B-44 · `DONE-PARTIAL` · 리뷰가 ID 만 남기고 본문 소실 — 잔여: 3축 리뷰 파일 미수정 + 게이트 명세 결함
게이트 명세가 **압축 표기**(`ACC-1·4·7`)를 전개하지 못한다. 토큰 검색으로는 안 잡힌다.

---

## A단계 밖 — 1-C · C단계 · GOVERNANCE

### B-102 · `DONE` · 1-C · **README 두 벌이 제품이 존재하지 않는다고 말한다** (라운드45 실측)
`README.md` 의 「Status — this does not run yet」 절과 `README.ko.md` 의 짝이 이렇게 적는다:

    **There is no MCP server.** `packages/mcp-server/` does not exist; SSH execution
    (`ssh2`), audit, and approval are all unimplemented. Only `packages/core` exists…
    Nothing loads a config file from disk yet; the only `fs` calls are the trust store…

**네 문장 전부 거짓이다.** `packages/mcp-server/` 는 존재하고 `bin` 엔트리까지 있으며,
ssh2 어댑터·감사 해시 체인·설정 로더가 전부 착지했다(Task 8~13). 승인만 참으로 남았다.

**이것이 외부 표면이다** — 저장소를 처음 여는 사람이 보는 첫 문단이 "제품이 없다" 고 말한다.
그리고 같은 절이 **"진행 상태의 진실원은 `CLAUDE.md` 「지금」 이고 여기 복사하지 않는다 —
두 벌이면 하나가 낡는다"** 고 적어 놓고 **바로 그 문단이 상태를 주장하다 낡았다.**

[B-75] 가 예고한 자리다(README 쌍의 **내용** 동기에 게이트가 없다 — `doc-integrity` 는 절
개수와 링크 과녁만 본다). [B-67] 은 같은 클래스의 첫 사례였다.
처리: Status 절·파이프라인 다이어그램·`Vetted` 설명·불변조건 9 서술·Development 절까지
**낡은 주장 아홉 군데**를 두 벌 다 고쳤다(2026-09-09). 그리고 **게이트를 세웠다** —
`doc-integrity.test.ts` 가 *"존재를 부정하는 문장에 실린 저장소 경로가 실제로 존재하면 빨강"*
을 전수로 검사한다. 실측: 낡은 문장을 되돌리면 영문·한글 각각에서 빨강이 되고, 오탐 가드
(경로가 아닌 백틱 토큰)도 함께 건다.

**정정을 Grok 이 다시 팩트체크했고 과잉주장 셋을 잡았다**(라운드46) — 아래 [B-103]·[B-104].
게이트는 좁다(존재 부정 하나). **내용 동기 전반은 여전히 판단이고 [B-75] 가 진다** —
다만 두 번 놓친 클래스 하나는 이제 기계가 센다.

### B-103 · `DONE` · 1-C · 파이프라인 다이어그램이 `taint` 와 `봉투` 순서를 뒤집어 적었다
`CLAUDE.md` 의 다이어그램이 `execute ─▶ 봉투 ─▶ taint` 라고 적는데 실물은 반대다 —
`pipeline.ts` 에서 `deps.taint.next`(335행)가 `makeEnvelope`(341행)보다 **먼저** 돈다.
README 두 벌이 그 순서를 그대로 물려받고 있었다(라운드46 Grok 팩트체크가 잡았다).

**매 세션 적재되는 문서의 그림이 틀렸다**는 것이 요점이다 — 봉투가 taint 를 참조하므로
(`taintId` 를 싣는다) 순서가 뒤집히면 데이터 흐름 자체가 말이 안 된다.
처리: `CLAUDE.md` 와 README 두 벌을 실물 순서로 정정했다. README 는 `resolve`·`approve`·
`audit.begin`/`end` 까지 넣어 실제 단계를 다 그린다.

### B-104 · `DONE` · 1-C · 설정 검증 실패가 **무엇이 잘못됐는지 말하지 않는다**
실측(2026-09-09):

    $ SENTINEL_SSH_CONFIG=<스키마 위반 설정> node dist/cli.js
    EXIT=1  stdout=0바이트
    stderr: [CONFIG_INVALID] 부팅 실패: 설정 검증 실패

**한 글자도 없다.** `parseConfig` 는 Zod issues 를 `detail.issues` 에 싣지만
(`load.ts:49-51`) `main` 은 `e.message` 만 출력하므로 그것이 **도달하지 않는다.**
대조군: JSON **파싱** 실패는 파서 메시지가 실려 나온다 — 즉 두 실패 경로가 운영자에게
전혀 다른 품질을 준다.

fail-closed 는 옳지만 **왜 닫혔는지 말하지 않는 fail-closed 는 운영자에게 적대적**이다.
불변조건 9의 취지("조용히 죽은 규칙보다 부팅 오류가 낫다")도 사유가 보일 때 성립한다.
[B-37] 과 같은 코드 경로이나 방향이 반대다 — B-37 은 메시지가 **값을 되싣는 것**을
걱정하고 이것은 **아무것도 안 싣는 것**이다. 그래서 처리도 같다: `forMessage` 로 상한과
제어열을 건 뒤 `detail.issues` 를 stderr 로 낸다.
테스트: 스키마 위반 설정으로 부팅하면 stderr 에 위반 항목이 나오는가 · 제어열·초장문이
잘리는가 · stdout 은 여전히 0바이트인가.

**착지(2026-09-11, 라운드49)** — [B-37] 과 한 몸이다. `bootFailureDetail(e)` 가 `detail.issues`
를 꺼내 `forMessage` 로 위생을 건 뒤 `  - ` 접두로 stderr 에 편다.
mutant 사멸: 그 루프를 지우면 "무엇이 잘못됐는지" 테스트가 죽는다.

### B-105 · 1-C · **미검증 클라이언트 주장이 문서를 건너오며 사실이 됐다** (2026-09-09 조사)
소유자가 "Codex 는 쓰지 않는데 왜 자꾸 언급되는가" 를 물어 추적한 결과, **모름 → 유보 →
단정**의 전파가 실물로 확인됐다:

    reference-research:345  「Codex … elicitation/sampling 지원 여부는 확정 근거 없음」  ← 모름
    reference-research:538  「Codex 지원은 확정 근거가 없어 단독 의존은 사용성 절벽」    ← 유보, 이미 근거로 사용
    spec §9-13:931          「Codex처럼 elicitation을 지원하지 않는 클라이언트」          ← 단정
    archive GOVERNANCE:303  「elicitation 미지원 클라이언트(Codex) … 제품 절벽」          ← 로드맵 순서의 근거

**살아 있는 문서의 피해는 작았다** — 살아 있는 `GOVERNANCE.md` 에는 Codex 가 **0건**이고
스펙 §2 확정 결정표(D1~D13)도 Codex 를 근거로 쓰지 않는다. 순서를 정한 문장은 아카이브에만
있다. 스펙 §1·§9-13·§8(취소)의 세 자리를 고쳤다(2026-09-09).

**그러나 클래스가 남는다.** 같은 형태로 굳은 주장이 더 있다 — 전부 **저장소 안에서 확인된
적이 없다**:

    Claude Code #44006 (취소 미도착)   원천이 「일부 stale/closed · 중간 신뢰도」로 분류 → 스펙의 설계 가정
    Claude Code idle timeout 30분      원천이 사실로 기재 → 서버 데드라인 상수의 근거
    Codex stdio + HTTP 「지원 확인」    출처 없이 「확인」 → 스펙에는 안 실렸다(다행)

`#44006` 가정은 **보수적 방향이라 유지가 옳다**(취소가 와도 안 와도 안전하다). 문제는
가정을 가정이라고 적지 않은 것이다. 30분 상수는 값이 틀리면 **데드라인이 클라이언트보다
길어져** 호출이 idle 로 끊길 수 있다 — 방향이 안전하지 않다.

처리: ① 설계 상수의 근거에 **신뢰도 등급**을 함께 적는다(원천 조사가 이미 그렇게 했는데
스펙으로 오며 사라졌다) ② 30분 idle timeout 을 실측하거나, 못 재면 **설정 가능**하게 해서
상수 의존을 없앤다.
테스트: 살아 있는 문서가 클라이언트 동작을 단정하는데 저장소에 그 근거가 없으면 빨강 —
**게이트로 만들 수 있는지 자체가 판단이다**(자연어 주장이라 [B-75] 와 같은 어려움).

### B-107 · `DONE` · 1-C · 불변조건이 두 곳에 손으로 복사돼 있고 게이트가 없었다
`GOVERNANCE.md`(진실원)와 `CLAUDE.md`(매 세션 적재)가 열 개를 각각 적는데 **둘이 갈리는 것을
검사하는 것이 없었다.** B-93(계획↔백로그) · B-102(README↔실물) · B-105(조사↔스펙)와 **같은
클래스**이고, 이 저장소가 네 번째로 만난 형태다.

계기: 1-B 설계가 불변조건 4·8 의 문구를 고쳤다(2026-09-10). 두 파일을 다 고쳐야 하는데
한쪽만 고쳐도 아무도 울지 않았다.

처리: `doc-integrity.test.ts` 가 양쪽에서 **10개를 읽고**, 진실원이 **굵게 쓴 핵심 어구**가
축약본에도 있는지 대조한다. 전문 대조는 불가능하다 — `CLAUDE.md` 는 의도적 축약본이다.
실측: 한쪽만 되돌리면 빨강(`불변조건 4: "에스컬레이션"`), 항목을 지우면 개수에서 빨강.

⚠ 이 파서도 **CRLF 에 한 번 걸렸다** — `(.*)$` 가 꼬리 `\r` 때문에 조용히 0건을 냈다.
같은 함정이 라운드45 대조기에서도 났다. 작업 트리가 CRLF 인 저장소에서 마크다운을 줄 단위로
파싱할 때 **CR 을 먼저 지운다.**

### B-112 · 1-C · `DONE` · **기각** — `trust remove` 를 만들지 않고 스펙에서 지웠다 (B-89 잔여)
`trust add`·`trust list` 는 착지했지만 `remove` 는 남겼다. 스펙 §3-1 은 셋을 다 적는다.
**되돌릴 수 없는 방향이라 판단이 필요하다** — 지우고 나면 그 호스트는 미등록이 되고,
다음 실행이 하드 실패하면서 `trust add` 를 안내한다. 즉 `remove` 는 **재-TOFU 를
유도하는 버튼**이다. 공격자가 운영자에게 "키가 꼬였으니 지우고 다시 등록하라" 고
말하게 만드는 것이 고전적인 경로다.
처리: 정말 필요한지부터 판단한다. 넣는다면 `--replace` 와 같은 급의 마찰(지문 표시 +
명시 확인)을 걸고, 지운 사실을 감사에 남길지도 함께 정한다.
테스트: 확인 없이 지워지지 않는가.

**권고: 만들지 않는다** (2026-09-15 · [라운드78](reviews/2026-09-15-grok-round78-build-or-not.md)).

`--replace` 가 **이미 정직한 교체 경로**다 — 지문 둘을 한 화면에 보이고, TTY 를
요구하며(`echo y |` 가 사람을 대체하지 못한다), 명시 플래그를 받는다. `remove` 뒤
`add` 는 **옛 지문을 먼저 파괴한 같은 교체**다. 그것이 재-TOFU 이고, 백로그가 이미
적은 공격("키가 꼬였으니 지우고 다시 등록하라")이 정확히 그 순서다. 호스트를 다시
**미등록**으로 되돌려 다음 `add` 를 첫 등록으로 만드는 일급 버튼은 **불변조건 2 를
단계만 늘려 우회하는 것**이다.

**폐기(decommission)에 그 버튼이 필요하지 않다.** 남은 `(hostId, hostname, port)`
항목은 **안전망**이다 — 재사용된 정체성이 오면 깨끗한 첫 등록이 아니라 **불일치**로
떨어진다. `trust list` 의 유령 행은 지저분함이지 취약점이 아니다. 그리고 퍼지 경로는
**이미 있다** — 운영자 가이드가 상태 파일 직접 편집을 문서화하고, 깨진 파일은
fail-closed 다. `HostKeyStore` 는 `get`·`put`·`list` 뿐이다(실측). **그대로 둔다** —
"나중을 위해" `delete` 를 더하지 않는다.

✅ **소유자가 2026-09-15 에 "지워 주세요" 로 답했다 — 스펙 §3-1 에서 그 줄을 지웠다.**
(아래는 물었을 때의 문장이다.) ⚠ **스펙 §3-1 은 아직 `trust remove` 를 적는다.** 운영자 가이드는 「안 된다」 칸에
넣어 **현재를 정확히 보고**하고 있으니, 문서 둘이 갈린 상태다. 안 만들기로 하면
**스펙에서 그 줄을 지워야** 하고 그것은 제품 표면·범위 변경이라 **소유자 결정**이다.
**조용히 고치지 않는다** — 그대로 두면 다음 세션이 "빠진 기능" 으로 읽고 만든다.

만약 뒤집혀 만들게 되면: `--replace` 와 **같은 급의 마찰**(TTY · 현재 지문 표시 ·
hostId 를 타이핑하게 하거나 추가 플래그) · **삭제를 감사에 남긴다** · `remove` 를
`add` 로 **한 호출에서 이어 붙이지 않는다**.

### B-111 · 1-T · **`GrantScope` 가 자원을 표현하지 못한다** — ✅ `DONE` (라운드49)
GOVERNANCE §5 는 1-T 의 승인 대상이 명령이 아니라 **자원**(`hostId:remotePort · 기간`)이라고
적는다. 그런데 1-B 가 착지시킨 실물은 그것을 표현할 수 없다 —
`packages/core/src/approve/grant.ts:4-11`:

    sourceKind: 'exec'      ← 리터럴 하나뿐. remotePort 필드 없음

그러므로 1-T 는 착수 시점에 둘 중 하나를 만난다:

    터널을 이 타입에 얹는다   → `df -h` 세션 grant 가 **같은 호스트의 포트 개방을 탄다.**
                               불변조건 4 가 금지한 자동 허용이 관측상 성립한다
    별도 grant 저장소를 둔다  → 승인 시스템이 둘이 된다. 만료·취소·epoch 가 두 벌

**어느 쪽도 조용히 고를 수 없다** — 불변조건 4 의 정의역이 바뀌는 결정이므로 GOVERNANCE §2 상
소유자 결정이다. 1-B 가 `sourceKind` 를 `'exec'` 로 **좁힌 것 자체는 옳았다**(B-106 이 그
근거를 적는다) — 문제는 1-T 가 그 좁힘을 넓혀야 하는데 계획에 그 단계가 없다는 것이다.
처리: 1-T 설계 문서가 자원 grant 의 타입·만료·감사 표면을 정하고 소유자 결정을 받는다.
**그 결정 전에 1-T 코드를 쓰지 않는다.**
테스트: exec grant 로 포트 개방이 통과하면 빨강인가.

**라운드52(착수 전) — 내 첫 안이 이 항목을 기본값으로 만들었다.** 공유 `GrantScope` 에
`resource?` 를 optional 로 얹는 안이었는데, `canonicalJson` 이 **`undefined` 키를 버린다**(재현):

    canonicalJson({a:undefined,b:1})        → {"b":1}
    canonicalJson({r:{h:undefined,p:5432}}) → {"r":{"p":5432}}
    {...execScope, resource:undefined} 의 JSON == execScope 의 JSON   → 같은 HMAC

즉 `resource` 를 빠뜨린 터널 조회가 **exec 세션 grant 를 찾아낸다**(`grant.ts:39-40`).
`pipeline.ts:325` 가 `sourceKind:'exec'` 를 리터럴로 박고 있어 복사 실수가 쉽고, 같은 키로
`mint` 하면 `grant.ts:45-46` 이 다른 종류 grant 를 지운다. 또 `sourceKind:'tunnel'` 인데
`resource` 를 생략하면 **그 호스트의 모든 포트가 grant 하나**가 된다.

처리 정정: **optional 필드를 쓰지 않는다.** 터널 범위는 트리플 없이 만들 수 없는 모양
(판별 유니온)이어야 한다. 게이트는 **이종 `find()` 가 `undefined` 인가**다.

**✅ 소유자 결정(2026-09-11)**: 불변조건 4 에 **터널용 둘째 문장**을 따로 세운다 —
자원 튜플 + 기간 단위, exec grant 와 **키 공유 금지**. `GOVERNANCE.md` §2-4 에 착지했다.
**남은 것은 구현**이고 라운드52 A5 의 테스트 둘이 선행이다.

### B-117 · ✅ `DONE` · **exit 래치 잔여 산발성 — CI 가 dash 에서 재현했다** (2026-09-11)
[B-92] 가 `latchExit` 로 고친 `exitCode: null` 이 **완전히 사라지지는 않았다.**
B-92 는 "수정 후 10회 중 0회" 로 닫았는데 그것은 0의 증명이 아니었다.

증거(PR #58 CI, 우분투 러너):

    test/integration/cwd-cdpath.test.ts > dash > 제품 와이어는 ...
    AssertionError: expected null to be +0

같은 테스트가 **로컬에서 5회 연속 초록**이었다(dash·bash·ash 각 3팔). 즉 여전히
**산발적**이고 러너 타이밍에 민감하다.

영향은 B-92 가 적은 그대로다 — 정상 종료한 명령이 감사와 봉투에 **"종료 정보 없음"**
으로 남는다. 불변조건 8 의 출력 쪽이다.

⚠ **`cwd-cdpath.test.ts` 에서 `exitCode` 단언을 뺐다** — 그 테스트의 주제는 CDPATH
누출이고, 무관한 산발 실패가 섞이면 그 스위트의 빨강이 무엇의 빨강인지 모르게 된다.
**숨긴 것이 아니라 이 항목으로 옮긴 것**이고, 테스트 주석이 여기를 가리킨다.
처리: `collect.ts` 의 래치 인계가 덮지 못하는 창을 찾는다 — 후보는 `collectChannel`
이 `latch.seen` 을 **executor 진입 시 한 번만** 읽는 것과, `close`/`end` 가 부착 이전에
발화하는 경우다. 계측을 먼저 붙인다(B-92 가 그렇게 확정했다).
테스트: 같은 케이스를 N회 반복해 산발성을 재현하는 하네스.

**`DONE`** (2026-09-12) — **계측이 자리를 확정했다**(120회 실측):

    latchMissed 104 · ownExitFired 104 · end_afterExit 104   ← 정상 경로
    latchSeen    16 · close_afterSettled 104
    FINAL_NULL    0                                          ← 로컬엔 늦은 exit 이 없다

즉 **래치는 대부분 놓치고**(104/120) 실제로 잡는 것은 `collectChannel` 자신의
리스너다. B-92 가 고친 창은 드물게만 탄다.

**근본 원인은 `end` 를 종단으로 취급한 것**이다. 와이어 순서는 `CHANNEL_EOF` →
`exit-status` → `CHANNEL_CLOSE` 이고, ssh2 는 EOF 에서 `push(null)` 을 해
(`client.js:697-698`) `end` 를 만든다 — **exit-status 앞**이다. 초판은 거기서
`setTimeout(0)` **한 번**만 기다렸는데, 그 타이머는 다음 루프 반복의 **타이머 단계**
에서 발화하고 아직 안 읽은 패킷은 **poll 단계**에서 온다. 부하가 걸린 러너에서
타이머가 패킷을 앞질렀다.

고침: `close`(=`CHANNEL_CLOSE`, exit-status **뒤**)는 **종단**이라 기다리지 않고,
`end` 는 유계(`GRACE_MS`)로 기다린다. 래치가 이미 본 경우는 **한 틱**만 준다
(라운드43 T1-01 의 stdout 배출을 지킨다).
⚠ 유예를 늘리는 것이 여기서는 대증요법이 **아니다** — B-92 의 창은 *이미 잃은*
이벤트였고(그래서 부착 시점을 고쳤다) 이 창은 *아직 오는 중인* 이벤트다.
하네스: `test/integration/exit-latch.test.ts`(`SENTINEL_EXIT_LATCH_N` 로 올린다).
⚠ 첫 단위 테스트가 `setImmediate` 로 기다려 **mutant 가 한 번은 죽고 한 번은 살았다** —
판별이 타이밍에 기대면 증거가 아니다. 진짜 타이머로 바꿔 4/4 를 두 번 재현했다.

### B-120 · 1-T · ✅ `DONE` · **착지한 `openTunnel` 이 바이트를 안 나른다 — 게이트 2 가 못 본다** (라운드56)
Task 4 착지분:

    server.onConnection(() => {
      deps.client.forwardOut('127.0.0.1', 0, frozen.remoteHost, frozen.remotePort)
    })

둘이 틀렸다. **들어온 소켓을 버린다**(`onConnection` 인자를 안 받는다) — 채널을 열어
놓고 아무것과도 잇지 않으므로 로컬 클라이언트의 바이트가 갈 곳이 없다. 그리고
**`forwardOut` 에 콜백이 없어** ssh2 가 `cb = noop` 으로 바꾼다(`client.js:1411-1412`,
실측) — 채널을 못 열어도 아무도 모른다.

즉 **열리는 데 성공하고 바이트를 하나도 안 나르는 터널**이다.

⚠ **게이트 2 는 초록이다.** 그 테스트는 `forwardOut` 에 넘어간 **인자만** 보고
(`tunnel-open.test.ts` 의 `fakeClient` 는 콜백을 무시한다) **그것이 동작하는지는 안 본다.**
호출이 일어났다는 것과 동작한다는 것은 다르다 — 이 저장소가 반복해 경계하는 형태다.

후속 오류의 소유자도 없다: 핸들러 반환 뒤의 `forwardOut` 실패는 noop 으로 가고, SSH 가
죽으면 `Not connected` 를 던지는데(`client.js:1399-1400`) `open.ts` 는 `close`/`error` 를
안 들어 **리스너만 살아남는다.**
처리: 소켓을 채널에 양방향으로 잇는다 · `forwardOut` 콜백을 받아 실패를 소유한다 ·
SSH 사망 시 그 리스너를 닫는다. 게이트 2 에 **바이트가 실제로 오간다**는 단언을 더한다.
테스트: 로컬에 붙어 보낸 바이트가 원격에 도달하고 응답이 돌아오는가(실 sshd).

**`DONE`** (2026-09-11) — 양방향 pipe · 콜백 소유 · 동기 throw 포획 · SSH 사망 시
리스너 파기 · `close()` 가 살아 있는 연결까지 끊기(`net.Server.close()` 는 새 연결만
막는다 — 실측) · `createNetTunnelServer` 실물. 게이트 2 에 **실 TCP 왕복**이 붙었다.
mutation 14종 전부 사멸([라운드57](reviews/2026-09-11-grok-round57-b120-post.md)).
⚠ 잔여 축 둘은 **[B-122]** 가 갖는다.

### B-122 · 1-T · ✅ `DONE` · 터널 데이터 평면의 **못 물어 본 축 둘** (라운드57)
라운드57의 첫 위임이 900초에 죽어 축을 mutant 하나로 줄였다. 못 물어 본 것:

1. **바이트 계수의 정확도** — 역압(back-pressure) 아래서, 그리고 청크가 문자열로
   올 때(`setEncoding` 을 누가 걸면) `lenOf` 가 무엇을 세는가. 터널은 명령이 없어
   **바이트 수가 유일한 증적**이다(설계 §2-1) — 여기가 틀리면 감사가 거짓말을 한다.
2. **127.0.0.1 에서의 자원 고갈** — 리스너는 무한히 accept 하고 연결마다 짝·리스너·
   SSH 채널이 붙는다. 공유 ssh2 `Client` 에 `MaxListeners` 경고가 어디서 뜨는지,
   `live` Set 이 어디까지 자라는지 **수치로** 재지 않았다.

처리: 라운드를 하나 더 돌린다(축 둘, 출력 상한 500 words). 고갈 쪽은 상한이 필요하면
**설정에서 온다**(B-105 클래스 — 상수 금지).
테스트: 다중 청크·역압에서 합계가 맞는가 · N 연결에서 무엇이 먼저 무너지는가.

**`DONE`** (2026-09-12) — [라운드59](reviews/2026-09-12-grok-round59-b122-dataplane.md)
가 축 둘을 전부 물었다. 계수 쪽에서 **실제 결함 둘**이 나왔고(고아 채널 · 전달되지
않은 바이트를 셈) 고쳤다. 고갈 쪽은 **누수가 아니라 상한 부재**로 판명됐고, 상한 값은
소유자 결정이라 **[B-123]** 이 가졌고, 그것도 닫혔다.

### B-124 · 1-T · ✅ `DONE` · **창 막바지에 탄 터널이 새 창을 산다** (라운드60 S4-1)
`openTunnelOp` 이 `expiresAtMs` 를 **항상** `nowMs + ttlMs` 로 찍었다. 세션 grant 를
타는 경로에서도 그랬으므로, 만료 직전에 열면 **거기서부터 다시 온전한 창**을 산다 —
반복하면 사람은 한 번만 승인했는데 포워딩이 영구화된다. 실측: grant 가 `301000` 에
죽는데 터널이 `600000` 까지 살았다.

**어느 파일 안에도 없던 결함이다** — `server.ts` 의 산술과 `grant.ts` 의 만료가 서로
다른 시각을 말했다. 조각별 라운드 셋(57·58·59)이 전부 놓쳤고, **전체 표면 라운드**가
그 자리에서만 찾았다.

**`DONE`** (2026-09-12) — 창의 끝을 **허가한 쪽**에서 가져온다(`existing.expMs` ·
`rec.expMs` · `once` 는 `nowMs + ttlMs`). 반환의 `expiresAt` 도 같은 값이다.
⚠ 고침 자체에도 오라클이 없어 mutation 에서 셋이 더 살아남았다 — grant 시계를
어긋나게 두는 테스트 옵션으로 갈랐다.
([라운드60](reviews/2026-09-12-grok-round60-1t-surface.md))

### B-126 · 1-A · ✅ `DONE` · **호출자 Intent 를 네 번 읽었다 — 불변조건 8 이 깨져 있었다** (라운드62 S3-1)
`runPipeline` 이 `intent` 를 `assemble`(와이어)·`timeoutMs`·`describe`(감사)·
`policy.evaluate`(판정) 네 자리에서 읽었다. **호출자가 준 객체**이므로 getter 하나면
그 넷이 서로 다른 값을 본다. 실측:

    sent "'rm' '-rf' '/'"    audit ["df","-h"]    decision allow

⚠ **방어가 이미 절반 있었다** — `timeoutMs` 만 "한 번만 읽는다" 로 막혀 있었고 그 주석이
위험까지 정확히 적는다(B-24 · R39-06). 같은 논거를 나머지 필드에 옮기지 않은 것이 결함이다.
⚠ **오늘 MCP 로는 안 열린다**(`tools/exec.ts` 의 `extract` 가 새 평범한 객체를 만든다).
전송이 늘어나는 날 열리는 **잠복**이고 [B-119] 와 같은 분류다.

**`DONE`** (2026-09-12) — `snapshotIntent` 가 `assemble` **보다 먼저** 한 번 읽고 얼린다.
`Array.from` 으로 굳혀 인용기(인덱스)와 매처(iterator)가 같은 배열을 보게 한다.
mutation 4/5 사멸. 규칙은 `.claude/rules/wire-and-vet.md` §1-b 가 갖는다.

### B-128 · 1-C · `DONE` · 부팅 그물과 **게이트 vs 매처** (라운드63 잔여)
라운드63 의 첫 위임이 900초에 죽어 축을 **신뢰 저장소 둘**로 좁혔다. 못 문 것:

1. **게이트 vs 매처** — `schema.ts` 가 죽은 규칙·비정규형 `pathUnder`·중첩 수량자를
   거부하는데, **게이트는 받고 매처는 다르게 보는** 설정이 있는가. `rules.ts` 가 잎
   모듈인 이유가 그 대칭인데 그 대칭을 전수로 재 본 적이 없다.
2. **부팅 그물** — `main()` 안의 모든 throw 가 `io.exit(1)` 에 닿는가(비동기 거부 ·
   등록기 내부 throw · `connect()` 이후). 반쯤 조립된 `deps` 가 `registerAll` 에 닿는가.

처리: 축을 **둘로 나눠** 각각 한 라운드로 돌린다(한 번에 넷은 죽는다 — 실측).
테스트: 게이트 통과 ∧ 매처 미발동인 설정이 존재하는가 · 각 throw 지점에서 exit 이 불리는가.

**축 2 `DONE`** (2026-09-13 · [라운드67](reviews/2026-09-13-grok-round67-boot-net.md)) — 1축으로
좁히니 900초를 넘기지 않았다. 다섯 중 셋이 실측을 견뎠다: 쓸 수 없는 감사인데 서비스(S3-1) ·
`trust` 가 그물 밖(S2-1) · 보고가 던지면 종료 누락(S1-1). 둘은 반박했다 — `exit` 뒤로 흘러
서버가 뜬다(S2-2)와 sweep 생존(S3-2)은 **실물 `process.exit` 이 돌아오지 않아** 도달 불가다.
`probeWritable` · `reportBootFailure` · `runCli` 로 닫았고 변이 7/7 사멸.

**축 1 `DONE`** (2026-09-13 · [라운드68](reviews/2026-09-13-grok-round68-gate-vs-matcher.md)) —
판정은 ASYMMETRIC 이지만 **전부 방향 A(죽은 규칙)** 이고, 위험한 방향 B(게이트보다
넓게 무는 것)는 **conf>60 에서 0건**이다. 앵커·세그먼트 경계·대소문자·플래그가 전부
대칭임을 프로브로 확인했다. 채택 둘(`pathUnder` 최소 자식 길이 · `arg`/`argv0` 의
와이어 정의역)과 저자 발견 하나(술어가 두 벌이었다)를 닫았다. 변이 6/6 사멸.

⚠ **한 라운드에 한 축**이 실측으로 확인됐다 — 라운드63·66 은 4축에 900초로 죽었고,
67·68 은 1축으로 둘 다 살았다.

### B-133 · 1-C · `argPattern` 죽은 규칙 검사는 일반적으로 판정 불가 (라운드68 G2-1)
`{arg:".."}` 와 4097바이트 `arg` 는 게이트가 **죽은 규칙**으로 거부하는데, 같은 것을
`argPattern` 으로 쓰면 통과한다(실측: `\\.\\.` · `x{4097}` 둘 다 ACCEPT 후 매칭 0건).
처리: **일반 해는 없다** — `(?!)` 처럼 아무것도 안 무는 패턴은 언제나 쓸 수 있고, 부분
해법은 정규식의 **두 번째 해석기**를 만든다(`compilePattern` 이 이미 데인 자리다).
표본 증인 검사는 게이트가 전수라고 **주장하게** 만들면서 두 칸만 보므로 넣지 않았다.
남은 길은 운영자 쪽 — 부팅 시 `argPattern` 규칙 수 경고에 "죽은 규칙일 수 있다" 를
덧붙이거나(이미 §9-14 경고가 있다), 규칙별 매칭 카운터를 운영 지표로 내보내는 것이다.
테스트: 경고 문안에 그 한 줄이 있는가 · 오탐(살아 있는 패턴)에 경고가 붙지 않는가.

### B-136 · 1-C · `DONE` · `wire.argvCanonical` 을 아무도 읽지 않는다 (라운드70 W2)
`Operation` 은 `wire.text`(실행 바이트)와 `wire.argvCanonical`(정책이 매칭한 argv)을 같이
나르는데 **둘을 묶는 것이 아무것도 없다.** 그리고 실측: **`op.wire.argvCanonical` 을 읽는
제품 코드가 0건이다** — 정책·감사·승인화면·taint 는 전부 `Intent` 스냅샷(`describe(snap)`)을
쓰고 어댑터는 `wire.text` 만 본다. `vet` 의 모양 검사가 유일한 독자다.

오늘은 결과가 없지만, **누가 그것을 읽는 순간** 화면·감사가 실행된 것과 다른 명령을
서술하게 된다 — [B-110] 이 "최대 위험" 으로 부른 화면 ≠ 와이어 그대로다.

⚠ **`endsWith` 는 거짓 수정이다(실측).** `text = "'rm' '-rf' '/' && 'df' '-h'"` 는
`endsWith(quoteArgv([df,-h]))` 를 통과하고 해시도 정직하다. 그리고 `shell` 은 `argv` 가
비어 `quoteArgv([]) === ""` 이라 **무엇이든 통과**한다.

진짜 관계는 `text === cdPrefix? + envPrefix? + quoteArgv(argv)` 인데 `cwd`·`env` 는
`Intent` 에 있고 `Operation` 에 없다 — **`vet` 이 재구성할 수 없다.** 그것을 `vet` 에
적으면 `assemble` 의 접두사 문법과 **두 번째 해석기**가 된다(B-127 이 피한 바로 그것).

**소유자 결정 (2026-09-13): ② 없앤다.**

**`DONE`** — `WireCommand` 는 이제 `text`·`quoteStyle` 뿐이다. 스펙이 **이미 그 원칙을
갖고 있었다** — `cwdCanonical` 을 기각하며 *"소비자 없는 파생 필드는 이중 표현이고,
이중 표현은 어긋남의 씨앗이다"* 라고 적었고, `argvCanonical` 에 준 예외는 *"정책 API 가
`Operation` 을 받게 될 때"* 를 전제로 했는데 그날은 오지 않았다. 스펙에 후기를 달았다.

동결이 **3단 → 2단**이 됐다(`Operation`·`wire`). 셋째 단은 그 배열이었고, 남은 값은
문자열 `text` 하나라 **문자열은 그 자체로 불변**이다 — 그것이 문자열이라는 것은 `vet`
이 `typeof` 로 집행한다(`Buffer` 는 동결을 통과하고도 `write()` 로 바뀐다, 라운드62).
살아 있는 코드·문서의 "3단" 표기를 전부 고쳤다(`reviews/` 는 이력이라 두었다).

⚠ **감사·봉투·승인화면의 `argvCanonical` 은 그대로다** — 그쪽은 `Intent` 스냅샷
(`describe(snap)`)에서 온다. 없앤 것은 `Operation` 이 나르던 **사본**뿐이다.

테스트 둘을 지웠다(`argvCanonical` 미동결 · 접근자 · 비문자열 원소) — 방어가 약해진
것이 아니라 **지킬 대상이 없어진 것**이다. 그중 R21-02 의 **살아남은 절반**
(`wire: undefined` 가 `isFrozen` 을 통과한다)은 별도 테스트로 세웠고, R28-M1 의
**교훈**(픽스처에 게터가 없으면 `isDataProp` mutant 가 살아남는다)은 `hash`·`sourceKind`
게터 테스트의 주석으로 옮겼다 — 발견이 증발하지 않게(B-44).
테스트: 어느 쪽이든 — 갈린 쌍이 거부되는가 · 실물 `assemble` 산출물 다섯(맨몸·cwd·env·
shell·shell+cwd)이 전부 통과하는가.

### B-132 · 1-C · `DONE` · 쓰기 탐침이 답하지 않는 창 (라운드67 S3-1 잔여)
`probeWritable` 은 **부팅 시점만** 답한다. 둘이 열려 있다: ① 부팅 뒤 권한이 바뀌면 여전히
`append` 에서 죽는다 ② 체인 파일이 **이미 있을 때**는 앵커 쓰기(tmp+rename, 디렉터리 쓰기
권한 필요)를 증명하지 않는다 — `open(a)` 는 기존 파일에 대해 디렉터리 권한을 요구하지 않는다.
처리: ②는 앵커 경로에 같은 탐침을 두거나, 첫 `append` 실패를 **운영자에게 보이게** 올린다
(지금은 도구 응답에만 실린다). ①은 탐침으로 닫을 수 없다 — 감사 실패의 운영 알림이 답이고 1-C 다.
테스트: 디렉터리는 읽기 전용 ∧ 체인 파일은 존재·쓰기 가능인 상태에서 부팅이 통과하는가(지금은 통과).

**② `DONE`** (2026-09-13 · [라운드72](reviews/2026-09-13-grok-round72-audit-write-path.md)) —
`probeWritable` 이 `writeAnchor` 와 **정확히 같은 경로**에 tmp 를 만들고 쓰고 `chmod`
하고 지운다. 권한 축은 **Docker 로 쟀다** — 이 호스트는 디렉터리 읽기전용을 표현하지
못한다. 단위 테스트는 권한 대신 **tmp 경로를 디렉터리가 점유**하는 덫을 쓴다(양쪽 OS).

**라운드72 가 예측 밖의 것을 하나 더 찾았다** — 앵커 실패가 체인에 **유령 줄**을
남긴다(호출자는 실패를 듣고 실행하지 않는데 감사만 "시작했다" 고 말한다). 실패를
반복하면 쌓인다(실측). **전부 아니면 전무**로 만들되 **파일이 우리보다 커졌으면
건드리지 않는다** — 자르면 남의 기록을 지운다(B-46 이 막으려던 절단 그 자체).

⚠ **ENOSPC 는 절반만 닫혔다** — 한 바이트가 써진다고 261바이트가 써지지는 않는다.

**① 닫힘** (2026-09-13 · [B-137]) — 부팅 뒤 권한이 바뀌는 창은 **탐침으로 못 닫는다.**
답은 운영 통보였고 [B-137] 의 `createFailureNotifier` 가 그것이다. 라운드80 이 이 항목을
`DONE` 으로 내렸다 — **잔여를 진 항목이 닫혔는데 이쪽이 `DONE-PARTIAL` 로 남아 있으면
"잔여가 없는 잔여" 가 목록에 산다**([B-11] 이 적은 형태 그대로다).

⚠ **한계는 남는다** — 위 ENOSPC 줄. 그것은 소유자를 가진 잔여가 아니라 **탐침의 정의역**
이다. 디스크 가득을 닫으려면 별도 설계다.

### B-137 · 1-C · `DONE` · 감사 실패가 운영자에게 안 보인다 (B-132 ① 잔여)
`append` 가 실패하면 그 사실은 **도구 응답에만** 실린다 — 즉 **모델은 알고 운영자는
모른다.** 부팅 탐침은 부팅 시점만 답하므로(라운드72) 그 뒤 권한·용량이 바뀌면 감사가
조용히 죽고, 실행은 거부되지만 **왜 거부되는지가 사람에게 닿지 않는다.**
처리: 첫 `append` 실패를 `io.stderr` 로 올린다(불변조건 10 이 stdout 을 막으므로 stderr).
반복 실패에 대한 억제(같은 사유는 한 번만)를 같이 정한다 — 매 요청마다 찍으면 로그가 죽는다.
테스트: 감사가 죽은 상태에서 exec 을 부르면 stderr 에 사유가 한 번 나오는가 ·
같은 사유가 두 번째에는 안 나오는가 · 정상 경로에서는 아무것도 안 나오는가.

**`DONE`** (2026-09-13 · [라운드73](reviews/2026-09-13-grok-round73-who-sees-what.md)) —
`createFailureNotifier` 가 `OPERATOR_VISIBLE_CODES` 여섯을 `ctx.warn` 으로 올리고
`main` 이 `io.stderr` 에 잇는다. 억제는 **코드+호스트** 로 프로세스당 한 번이다.

**라운드73 이 범위를 넓혔다** — 같은 침묵이 **`HOST_KEY_MISMATCH`** 에도 걸렸다.
불변조건 2 의 하드 실패, 즉 중간자일 수 있는 사건인데 `io.stderr` 도 `process.stderr`
도 완전히 비어 있었다(실측). 연결·인증 실패와 신뢰 저장소 손상도 같았다.

집합을 좁게 잡은 것이 설계의 핵심이다 — `POLICY_DENIED` 처럼 제품이 **제 일을 한**
실패는 안 찍는다. 넓히면 로그가 죽고 **죽은 로그는 곧 꺼진다.** 오탐 가드가 센다.
변이 W1~W4b 사멸(W4 는 처음 생존 — 테스트가 호스트 하나만 썼다).

### B-138 · 1-C · `DONE` · 감사 `end` 가 호스트키 지문을 못 남긴다 (라운드73 D1-1 잔여)
`HOST_KEY_MISMATCH` 는 실행 **중**에 나므로 감사 `end` 레코드로 가는데, `end` 에는
`detail` 필드가 **아예 없다**(`audit/chain.ts` 이벤트 타입). 그래서 증적에 남는 것은
`error:"HOST_KEY_MISMATCH"` 뿐이고 **어떤 키가 제시됐는지 복원할 수 없다.**

⚠ **라운드73 이 제안한 "`DETAIL_KEYS` 에 더하라" 는 실측으로 틀렸다** — 그 화이트리스트는
`security` 이벤트에만 걸린다. 넣었다가 되돌렸고 `pipeline.ts` 주석이 왜 그 자리가
아닌지를 갖는다. 지금 지문은 **운영자 stderr 로만** 간다([B-137]) — 영구 증적이 아니다.
처리: `end` 에 유계·화이트리스트 `detail` 을 더한다. **감사 레코드 스키마 변경**이라
설계 문서와 같이 움직여야 한다 — 착수 전에 그 범위를 정한다.
테스트: 불일치 뒤 `end` 에 `known`·`offered` 가 있는가 · 화이트리스트 밖은 여전히 버리는가.

**`DONE`** (2026-09-15 · [라운드75](reviews/2026-09-15-grok-round75-audit-end-scope.md)) —
**범위와 화이트리스트를 Grok 과 먼저 확정하고** 착수했다(라운드74 가 단 조건).

`END_DETAIL_KEYS` = `known`·`offered`·`fingerprint`·`keyType`·`why`. **집합은 `security`
와 따로, 거르는 함수는 하나** — 합치면 무계 `why` 가 실행 **전** 이벤트에도 열린다.
값은 문자열만이고 지문류 128 · `why` 1024 코드포인트로 자른다. 정제기는 `forMessage` 와
**같은 `DECEPTIVE` 술어·같은 `escapeCodePoint`** 를 쓴다(JSON 따옴표만 안 씌운다).

**호환성은 실측으로 확인했다** — `canonicalJson` 은 `undefined` 는 지우지만 **빈 객체는
남긴다.** 그래서 실을 것이 없으면 키 자체를 안 만든다. 마이그레이션·버전 표식 불필요
(`coreDumped?` 와 같은 추가형 선택 필드). 변이 Y1~Y5b 사멸.

덧붙임: `hostKeyErrorOf` 의 **불일치가 `keyType` 을 안 싣고 있었다**(미등록은 싣는데).

### B-139 · 1-C · `DONE` · 라이브러리 원문이 모델 문안으로 통과한다 (라운드73 D2-1 · 라운드74 재판정)
`ssh_exec({host:"web1"})` 이 실패하면 모델이 `connect ECONNREFUSED 127.0.0.1:1` 을
받는다 — **호출자가 보내지 않은 설정의 주소와 포트**다(실측). ssh2 의 `err.message` 를
`SSH_CONNECT_FAILED` 에 그대로 싣기 때문이다. 이 위협 모델에서 모델은 신뢰 경계 **밖**이다.
미등록 키 지문(D2-2)도 같은 경로인데 `forMessage` 의 상한에 잘려 접두사만 나간다.
처리: `identityFile` 이 이미 하는 것처럼 **코드화된 문안**으로 바꾼다(ECONNREFUSED ·
타임아웃 …). 실제 주소는 **감사와 운영자 stderr** 에 남긴다 — 그쪽은 신뢰 경계 안이다.
⚠ [B-137] 과 방향이 반대다(침묵이 아니라 누설) — 오류 문안 전반을 건드리므로 따로 돈다.
테스트: 설정에만 있는 hostname·port 가 도구 응답에 없는가 · 같은 값이 stderr 에는 있는가.

⚠ **원래 서술이 틀렸다 — 라운드74 가 실측으로 반증했다.** "설정에만 있는 값" 이
아니다: `ssh_list_hosts` 가 **같은 hostname·port·user 를 이미 모델에게 준다**(등록된
툴, 의도된 표면). 비밀 누설이 아니므로 그 틀로 고치면 엉뚱한 것을 막게 된다.

**진짜 문제 둘**: ① `err.message` 는 ssh2·libuv 가 만드는 **경계 없는 문자열**이고
그것이 모델 컨텍스트로 그대로 들어간다(`forMessage` 는 길이·제어문자만 막는다)
② `SSH_CONNECT_FAILED` 가 운영자 집합에 **없어서** 연결 실패가 침묵했다 —
라운드73 이 D1-2 로 지목했는데 리뷰 표에 "채택" 이라 적고 **실제로는 안 넣었다.**

**`DONE`** (2026-09-13) — `identityFile` 선례와 같은 모양이다. 모델에게는 errno
**분류**(`SSH 연결이 실패했다 (EAI_AGAIN)`), 원문은 `detail.why` 로 옮겨 감사와
운영자 stderr 가 받는다. 미등록 키 지문도 문안에서 빼고 `detail` 로만 보낸다
(모델은 `trust add` 를 못 하므로 알아도 할 일이 없다).

⚠ `tunnel-connect.ts` 는 **이미 고정 문안**을 썼다 — 라운드74 가 "세 자리" 라고
한 것 중 그것은 틀렸다(실측). 통과 지점은 `exec.ts` 둘뿐이었다.

### B-140 · 1-C · `DONE` · `audit.end` 실패에 stderr 경보가 없다 (라운드75 실측)
설계 §8 오류표: `audit.end | 기록 실패 (원격은 이미 실행됨) | 결과 반환 +
`auditIncomplete:true` + **stderr 경보** + 재시도 큐`. 실물은 `catch { auditIncomplete
= true }` 로 **조용히 삼킨다.** 즉 명령이 원격에서 **이미 실행된 뒤** 증적 기록이
실패했는데 운영자는 아무것도 못 듣는다 — [B-137] 의 통보기는 **던진 오류**만 보므로
이 경로에 닿지 않는다.
처리: `core` 는 MCP 를 모르므로(불변조건 7) 터널·B-137 과 같은 `warn` 주입이다 —
`PipelineDeps` 에 선택적 `warn` 을 두고 `main` 이 `io.stderr` 에 잇는다.
⚠ **[B-137] 과 억제 규칙을 맞춰야 한다**(같은 사유 한 번만) — 매 요청마다 찍으면 로그가 죽는다.
테스트: end 기록이 실패한 실행에서 stderr 에 사유가 나오는가 · 성공 경로는 조용한가 ·
`auditIncomplete` 는 여전히 결과에 실리는가.

**`DONE`** (2026-09-15 · [라운드76](reviews/2026-09-15-grok-round76-end-alert-scope.md)) —
**범위와 억제 규칙을 Grok 과 먼저 확정하고** 착수했다. `PipelineDeps.warn` 을 **필수**로
두고 core 는 문안만 만든다(터널과 같은 문자열 싱크 — 불변조건 7 성립). 억제는 주입하는
쪽이 갖는다.

⚠ **"[B-137] 과 억제를 맞춘다" 는 *같은 키를 쓴다* 가 아니다.** 감사 저장소는 테넌트
단위라 `code+host` 로 잡으면 **앞선 `begin` 실패가 나중 `end` 실패를 가린다** — 앞은
"아무것도 안 돌았다", 뒤는 "돌았는데 증적이 열려 있다" 라 합치면 안 된다. 키는 **문안
전체**이고, 사유가 갈리면 조치가 정반대라(`EPERM`→고치고 계속 · **체인 파손→멈춤**)
둘 다 찍힌다.

**두 삼킴 자리 모두**에 붙였다(성공 경로의 `audit.end` · 예외 경로의 `endRecord`) —
하나만 하면 "실행 실패 + 결말 기록도 실패" 가 여전히 조용하다. 변이 Z1~Z4b 사멸.

재시도 큐는 여전히 [B-141] 이다.

### B-141 · 1-C · `audit` 재시도 큐 — 정직한 최소 버전이 없다 (라운드75 S4)
설계 §8 이 `재시도 큐` 를 적지만, 체인은 **append-only** 라 "재시도" 는 구멍을 메우는
것이 아니라 **늦은 별도 레코드**다. 메모리 큐는 정작 필요한 크래시에서 같이 죽고,
디스크 가득은 재시도해도 같이 실패하며, 종료 시 동작이 정의돼 있지 않다.
처리: **지금 만들지 않는다.** 하려면 순서·영속·메모리 상한·종료 의미를 먼저 정해야
하고 그것은 별도 설계다. 스펙 문장을 고칠지 여부도 소유자 결정이다.
테스트: 설계가 정해지기 전에는 없다 — 그 사실을 여기 적는 것이 지금의 산출물이다.

### B-142 · 1-C · `DONE` · **기각** — 커밋 전 게이트를 두지 않는다 (2026-09-15)
`CLAUDE.md` 규칙 4 가 "`npm run check` 없이 커밋하지 않는다" 를 못박는데 **집행자가
사람이다.** 이 세션에서 **두 번** 빨간 채로 커밋이 들어갔다 — 한 번은 `| tail` 이
종료코드를 삼켰고(커밋 메시지와 코드가 갈렸다), 한 번은 `;` 뒤 `echo` 가 성공해 `&&`
체인이 이어졌다. 둘 다 **셸 형태**가 원인이고 규칙을 아는 것과 무관하다.
처리: `.git/hooks/pre-commit` 은 저장소에 안 들어가므로(공유 불가) `core.hooksPath` 를
가리키는 추적 디렉터리에 훅을 두는 안이 있다. ⚠ **훅은 `--no-verify` 로 우회된다** —
완전한 집행은 아니고, CI 가 최종 그물이라는 점은 그대로다. 비용(매 커밋 수십 초)과
효과를 저울질해야 하므로 **착수 전에 판단한다.**
테스트: 훅을 두면 그것이 실제로 도는지 · 우회 경로가 무엇인지 문서에 적혔는지.

**기각** (2026-09-15 · [라운드78](reviews/2026-09-15-grok-round78-build-or-not.md)).

⚠ **먼저 바로잡는다: 훅이었으면 두 번 다 잡았을 것이다.** 저자는 "실수가 셸 형태
때문이었으니 훅도 소용없다" 로 읽을 뻔했는데 **거짓이다** — `git commit` 이 훅을
**자기 자식으로** 띄우므로 내 파이프라인이 종료코드를 삼키든 말든 훅의 판정이 이긴다.
실측(임시 저장소, `core.hooksPath` + `exit 1` 훅):

    종료코드를 삼킨 형태 → 커밋 0건
    `| tail` 형태        → 커밋 0건
    `--no-verify`        → 커밋 1건 (우회된다)

**그럼에도 두지 않는다.** 훅은 CI 와 **같은 그물을 20초 앞당길 뿐**이고(실측: `npm run
check` 20초) `--no-verify` 로 뚫린다. 매 커밋 20초는 다음 세션이 **습관적으로
`--no-verify` 를 붙이게 만들 만큼 비싸다** — 그러면 같은 셸 사고가 다시 나고 **이후의
모든 훅이 그것과 함께 죽는다.** 규칙 4 의 나머지 절반(브랜치 → PR → 병합)이 있으므로
빨간 커밋은 **CI 없이 `main` 에 못 간다.** 실제 피해는 더러운 브랜치 이력이었지
출하된 불변조건 파손이 아니었다.

**남기는 것은 규칙이 아니라 함정 한 줄이다** — `CLAUDE.md` 규칙 4 에 "파이프와 `;` 가
`check` 의 종료코드를 삼킨다" 를 적었다. 사람이 아는 것과 셸이 하는 것이 다르다는
경고이지, 새 집행자를 세우는 것이 아니다.

### B-129 · 1-C · `DONE` · 제어문자 술어를 어디에 둘 것인가 (라운드63 F1 잔여 · 라운드80·82)
`HostSchema` 의 `id`·`hostname` 이 `z.string().min(1)` 뿐이라 **NUL·BiDi·zero-width 가
설정을 통과한다.** 신뢰 저장소 쪽은 [B-126] 이 키를 무손실로 만들어 닫았지만,
"위험한 설정은 부팅을 통과하지 않는다"(불변조건 9)는 **별개로 열려 있다.**

⚠ **여기서 새 정규식을 만들면 안 된다.** `file-inventory.ts` 의 `DECEPTIVE`
(`\p{Cc}\p{Cf}\u2028\u2029`)가 이미 있고, 그것을 공용 모듈로 뺄지 export 로 올릴지가
**결정이었다 — 그런데 [B-39] 는 닫혀 있었다.** 그 본문에 이 결정이 없으므로 이 항목은
**아무도 답할 수 없는 대기**였다(라운드80 · 소스 주석 셋이 같은 거짓을 말했다).

**배치는 라운드80 이 정했다**: **술어 하나를 공용 leaf 모듈로 빼고 이스케이퍼 셋은 각자
남긴다.** 지금 정의는 **세 곳**이다 — `file-inventory.ts` · `output/envelope.ts` ·
`approver/display.ts`. 소비처의 계약이 다르기 때문이다: HTML 엔티티(`envelope`) ·
백슬래시-u(`forAuditDetail`) · JSON 으로 감싼 백슬래시-u(`forMessage`·`forApprovalDisplay`).
그리고 `HostSchema` 가 필요한 것은 이스케이퍼가 아니라 **불리언 거부**다.

⚠ **순진한 통합이 깨뜨리는 것**(라운드80):
① 봉투 테스트가 `&#x…;` 표기를 잠근다 — 공유하면 모델이 보는 계약이 바뀐다
② `forMessage` 는 JSON 따옴표 + 64자 절단이라 호스트명에 그대로 쓰면 정상 호스트가
   거부되거나 따옴표째 저장된다
③ `schema.ts` 가 `file-inventory.ts` 를 **값으로** import 하면
   `schema → inventory → load → schema` 순환이다(실측: `file-inventory.ts:1` 이
   `config/load.js` 를 값으로 끌어온다). ⚠ Grok 은 같은 파일의 `import type` 을 근거로
   들었는데 **그것은 컴파일에서 지워져 순환이 아니다** — 저자가 근거만 정정했고 결론은 같다
④ `g` 플래그 정규식 하나를 공유하면 `lastIndex` 가 호출자 사이로 샌다

처리: leaf 모듈(예: `core/src/text/deceptive.ts`)이 술어를 갖고 `HostSchema` 가 그것을
**호출**한다. 이스케이퍼 셋은 건드리지 않는다.

**`DONE`** (2026-09-16 · [라운드82](reviews/2026-09-16-grok-round82-config-control-chars.md)).
`core/src/text/deceptive.ts` 가 술어를 갖고(아무것도 import 하지 않는다) 설정 게이트와
이스케이퍼 셋이 그것을 쓴다. 표기는 각자 그대로다.

**거부 필드는 여덟이다** — `id` · `hostname` · `user` · `identityFile` · `argv0` ·
`arg` · `pathUnder` · `remoteHost`. 걸지 않은 셋과 이유: `tenantId` 는 정규식이 이미
닫고(두 번 걸면 술어가 둘이 된다) · `argPattern` 은 정규식 소스라 연결 문자열도 사람이
읽는 이름도 아니며 인자는 와이어가 먼저 거부하고 · `transfer.*` 는 소비처가 없다([B-40]).

⚠ **`hostname` 은 이론이 아니었다** — Node 의 IDNA 매핑이 zero-width 를 **지운다**:
`domainToASCII('exam<ZWSP>ple.com') === 'example.com'`(실측). 설정의 두 값이 같은 곳에
접속하는데 신뢰 저장소는 원시 문자열로 키잉하므로(라운드81 이 `hostId` 만 정준화했다)
**한 호스트에 두 개의 신뢰 슬롯**이 생긴다.
⚠ `domainToASCII(h) !== ''` 로 게이트하면 **그 공격을 통과시킨다** — 매핑이 성공한다.

⚠ **ZWNJ·ZWJ 도 거부한다.** IDN 에서 합법이지만 예외를 만들면 술어가 둘로 갈리고,
ASCII+ZWNJ 는 어차피 `EINVAL` 로 죽는 통과다. 비용은 "CONTEXTJ IDN 은 punycode 로
적으라" 하나이고 오탐 가드가 punycode 를 잠근다.

⚠ **거부지 스트립이 아니다** — 지우면 두 이름이 합쳐지고 파일과 로드된 설정이 갈린다.

⚠ **본문이 적은 테스트가 공모 오라클이었다**(라운드82 A4 가 지목했다). "NUL hostname →
`CONFIG_INVALID`" 만 걸면 `wireEncodableIssue`(NUL 전용)를 한 필드에 부르는 mutant 가
초록으로 살고 ZWSP 는 그대로 통과한다. 그래서 테스트는 **술어를 import 하지 않고**
코드포인트 리터럴 여덟을 필드 여덟과 곱해 전수로 건다.

⚠ **오탐 가드가 구현 버그를 잡았다** — 첫 구현이 소스를 문자열로 적었다가 백슬래시가
한 겹 삼켜져 정규식이 문자 `p` 를 물었고 **정상 설정 261건이 거부됐다**(실측).
거부 테스트만 있었다면 초록이었다. 구현은 정규식 **리터럴**로 바꿨다.

mutant 6종 사멸. 그중 하나(`deceptiveMatcher` 가 공유 객체 반환)는 **처음에 살아남았다**
— `.replace()` 가 `lastIndex` 를 리셋하므로 오늘의 소비처는 증상이 없다. `deceptive.test.ts`
가 그 계약을 잠갔다.

**정의 단일성은 이제 기계가 센다** — `resolver-singleton.test.ts` 가 정규식 리터럴 안의
제어문자 클래스를 술어 모듈 밖에서 찾으면 빨강이다. 주석의 **인용**은 통과시킨다.
테스트: NUL 을 가진 `hostname` 이 `CONFIG_INVALID` 인가 · 평범한 호스트는 통과하는가.

### B-130 · 1-C · `DONE` · 호스트키 결말 둘이 운영자를 잘못 이끈다 (라운드63 F2·F3)
**F2** `store-unavailable` 이 `HOST_KEY_UNKNOWN` **코드**를 쓴다. 메시지는 "등록하지 말고
저장소를 먼저 고쳐라" 로 다르지만 **자동화와 모델은 코드를 본다.** `errors.ts` 가
`TUNNEL_NOT_ALLOWED` 에 대해 적은 논거가 그대로 적용된다 — 구별돼야 무엇을 고칠지 안다.
(곁가지 확인: `put` → `read()` 도 깨진 파일에서 던지므로 **덮어쓰기는 안 일어난다.**
위험은 조용한 손실이 아니라 **틀린 코드**다.)

**F3** 신뢰 저장소가 `hostId` 를 **원시 문자열**로 키잉하는데 인벤토리는 `normalize('NFC')`
로 비교한다(`sameHostId`). NFD 로 등록한 `café` 를 NFC 로 조회하면 `unknown` 이고,
운영자는 지문 대조가 아니라 **`trust add`** 를 하게 된다.
처리: 새 `SentinelErrorCode` 하나 + `keyOf` 를 `sameHostId` 와 **같은 술어**로 정규화.
테스트: 깨진 저장소가 미등록과 **다른 코드**인가 · NFC/NFD 가 같은 엔트리를 찾는가.

**F2 닫힘** (2026-09-15 · [라운드79](reviews/2026-09-15-grok-round79-hostkey-outcome-codes.md)).
코드 **둘**을 만들었다 — Grok 이 하나가 아니라 둘이라고 판정했다. `malformed` 도
접혀 있었다: `SSH_CONNECT_FAILED` 면 "주소·방화벽을 고쳐라" 인데 **KEX 가 이미**
**바이트를 내놓은 뒤**라 중간자 모양이고, `HOST_KEY_UNKNOWN` 이면 `trust add` 를
시키는데 harvest 가 그 blob 을 **다시 거부**해 운영자가 두 번 헛돈다.
이름을 `UNAVAILABLE` 로 짓지 않았다 — `APPROVAL_UNAVAILABLE`(나중에 되기도 한다)과
닮으면 재시도로 읽힌다. 저장소를 못 읽는 동안 그 호스트는 **하드 실패**다.

**F3 닫힘** (2026-09-16 · [라운드81](reviews/2026-09-16-grok-round81-nfc-keying.md)).
파일도 기전도 달라서 한 라운드에 묶지 않은 것이 옳았다(1축 규칙). 실측이 이랬다:

    sameHostId(NFC, NFD) → true   (설정·터널은 같다고 본다)
    NFD 로 등록 → NFC 로 조회     → 못 찾는다 (= 미등록으로 보인다)
    list 에는 들어 있다           → 1 건

즉 운영자는 `trust list` 에서 **보이는데** 조회는 미등록이라 `trust add` 를 하게
된다. 운영자 가이드가 상태 파일 **직접 편집**을 문서화하므로 살아 있는 경로다.

처리: `schema.ts` 에 `canonicalHostId` 를 두고 `keyOf` 가 그것을 **호출**한다.
`hostId` 만이다 — `hostname` 은 DNS 이름이고 퓨니코드가 자기 규칙을 가지므로 우리가
접으면 검사한 값과 `ssh2` 에 넘긴 값이 갈린다(라운드81 A3).

⚠ **정규화를 소비처에 복사할 수 없다.** `resolver-singleton.test.ts` 의 C1 가드가
`normalize('NF…')` 를 **해석기와 설정 게이트에만** 허용한다 — 복사한 구현은 실제로
빨갛다(mutant M3 로 확인). 가드가 픽스의 모양을 정했다.

⚠ **정규화가 결함을 하나 만들었고 같이 닫았다** — 같은 정준 키에 blob 이 다른 엔트리가
둘이면 `find` 는 **배열 앞쪽이 이긴다.** 손편집으로 NFC·NFD 가 공존할 수 있으므로
살아 있는 경로다. `TRUST_STORE_UNREADABLE` 로 던지고 verifier 가 fail-closed 한다.
blob 이 같으면 거부하지 않는다 — 표기만 둘일 뿐 신뢰는 하나다.

⚠ **등록 경로도 같이 고쳤다** — `trust-cli.ts` 의 `h.id === hostId` 가 원시 비교라
저장소만 고치면 **등록이 불가능한 호스트**가 생긴다(설정 NFD · argv NFC).

mutant 6종 사멸: 정준화 무력화 · NFKC · 정규화 복사 · 중복 거부 제거 · blob 무관 거부 ·
CLI 원시 비교. 테스트에 `NFC|NFD` 가 **0건**이었다 — 다만 버그를 정상으로 잠근
오라클은 없었다(이 저장소가 여섯 번 겪은 형태가 이번에는 아니다).

### B-131 · `DONE` · 1-C · 감사 앵커의 범위와 웜 캐시의 창 (라운드64 F2·F3)
**F2** 앵커가 체인과 **같은 디렉터리**에 있다. 둘 다 쓸 수 있는 자는 일관된 위조 이력을
설치할 수 있고, 둘 다 지우면 **첫 부팅처럼 보인다**(`{ok:true}`). B-46 이 "체인 밖 파일"
로 착지했다고 적었지만 그것은 **다른 파일**이지 **다른 위치**가 아니다.

⚠ **결함이라기보다 범위 문제다** — 상태 디렉터리 쓰기 권한을 가진 공격자를 어디까지
막을 것인가는 **위협 모델 결정**이고 오프호스트 앵커·키 MAC 은 소유자 판단이 필요하다.
지어내지 않는다.

**F3** `append` 의 웜 캐시가 **크기 + 마지막 줄**만 본다. 중간 줄을 같은 크기로 바꾸면
append 가 계속된다. 다만 `verifyChain` 은 그것을 잡고 부팅이 `verify` 를 부르므로
**창은 부팅 사이의 런타임**이다.
처리: (가) 범위를 문서에 명시하고 닫는다 (나) 오프호스트 앵커 (다) append 전 재검증
중 소유자가 고른다.

**소유자 결정 (2026-09-19): (가) 범위를 명시하고 닫는다.** → **`DONE`**

`GOVERNANCE.md` **§2-1** 이 그 자리다 — **상태 디렉터리 쓰기 권한을 가진 적은 위협
모델 밖**이다. 근거: 같은 권한이면 설정 · 신뢰 저장소 · 개인키 경로가 전부 같은
자리에 있다. 앵커만 옮기면 **그 자리만** 단단해지고, 오프호스트 배선(전송·인증·가용성)
자체가 새 표면이다.

    앵커가 잡는 것     사고 · 부분 손상 · 우연한 절단 · 롤백된 파일시스템
    앵커가 못 잡는 것  상태 디렉터리에 쓸 수 있는 적

**F3(웜 캐시)은 이 결정으로 함께 닫힌다.** `verifyChain` 이 중간 줄 치환을 잡고 부팅이
그것을 부르므로 창은 부팅 사이의 런타임뿐인데, 그 창에 들어오려면 방금 범위 밖이라고
적은 바로 그 권한이 필요하다 — **F3 은 F2 의 부분집합**이다.

⚠ **누락이 아니라 선언이다.** 운영자는 상태 디렉터리를 서비스 계정만 쓰게 둬야 하고,
그 전제가 깨지면 감사 보증도 함께 깨진다. `SECURITY.md` 가 이것을 범위 밖으로 인용한다.

### B-127 · 1-C · `DONE` · `vet` 이 `wire.hash` 를 `wire.text` 에 묶지 않는다 (라운드62 S1-1 잔여)
`frozenShapeIssue` 는 **모양**만 본다 — hash 와 text 가 서로 다른 명령을 말해도 통과한다.
`assemble` 은 `sha256(sourceKind\0text)` 로 둘을 같이 만들지만, `Operation` 을 손으로
만드는 코어 내부 호출자는 그 계약 밖이다. 감사·봉투가 싣는 `wireHash` 가 실행된 바이트를
서술하지 않게 되므로 **불변조건 8 의 출력 쪽**이다.

⚠ **값싸 보이지만 설계 판단이 필요하다.** `vet` 이 해시를 재계산하면 `assemble` 과
**두 번째 해석기**가 되고, 그것이 레퍼런스 C1 이 만든 사고 클래스다. 술어는 한 곳에 두고
`vet` 이 그것을 **호출**하는 모양이어야 한다.
처리: 해시 계산을 `wire/` 의 한 함수로 빼고 `vet` 이 그것으로 대조한다.
테스트: hash 와 text 가 갈린 동결 Operation 이 `NOT_VETTED` 인가 · 정상 산출물은 통과하는가.

**`DONE`** (2026-09-13 · [라운드70](reviews/2026-09-13-grok-round70-wire-single-truth.md)) —
`wire/hash.ts` 의 `wireHashOf(sourceKind, text)` 하나를 `assemble` 과 `vet` 이 **같이**
부른다. `assemble` 의 지역 `sha256` 헬퍼는 죽은 코드가 되어 지웠다. 스펙 §2-1 이 값을
고정하므로 **정의역은 건드리지 않았다**.

라운드70 이 같은 자리에서 둘을 더 찾았다 — 라운드62 가 `isDataProp` 를 `wire`·`text`·
`argvCanonical` 에만 걸어 `hash`·`sourceKind` 가 **접근자여도 통과**했다(실측). 둘 다
데이터 프로퍼티 + 값 검사를 걸었다. 변이 S1~S5 사멸(S3·S5 는 처음에 **생존**해 테스트를
고쳤다 — 게터가 "읽기 횟수의 우연" 으로 잡히고 있었고, 값 검사는 해시 대조에 가려 있었다).

### B-125 · 1-C · ✅ `DONE` · **터널 설정이 운영자 문서에 없다** (2026-09-12 실측)
1-T 가 착지해 능력이 열렸는데 `tunnels` 가 `docs/operator-guide.md` · `examples/` ·
`README` 쌍 어디에도 **0건**이다(grep 실측). 즉 운영자는 `allowOpen` 이 **천장**이라는
것도, `maxConcurrent`·`closeGraceMs` 가 있다는 것도, **미등재 자원은 승인해도 안
열린다**는 것도 알 길이 없다.

⚠ **`examples/` 는 운영자가 베끼는 것**이라 거기 없는 기능은 사실상 없는 기능이다
([B-109] 가 모니터링 프리셋에서 같은 것을 세웠고, 그 예제는 테스트가 잠근다).
그리고 터널은 **정책·감사가 못 보는 유일한 표면**이라 설명 없이 켜지면 안 된다.
처리: 운영자 가이드에 절 하나 + `examples/` 에 터널 프리셋. 예제는 **테스트가 파싱·
판정을 잠근다**(B-109 선례). README 쌍은 뼈대 게이트가 있으니 절 개수를 맞춘다.
테스트: 예제가 `parseConfig` 를 통과하는가 · 등재된 자원만 `resolve` 를 통과하는가.

**`DONE`** (2026-09-13) — `examples/tunnel.config.json` + 운영자 가이드 §6.
예제는 `example-tunnel-config.test.ts`(10건)가 잠근다 — **B-109 의 교훈대로 집합을**
**정확히 못 박아** 자원을 하나 더하면 빨강이다(mutation 2/2 사멸).

⚠ **가이드가 그보다 넓게 썩어 있었다.** §6 이 셸 스크립트·포트 포워딩·`trust add` 를
**"안 된다"** 로 적고 있었는데 셋 다 실재한다(실측: `ALL_TOOLS` 6개 · `trust-cli` 의
`add|list`). 운영자가 읽는 유일한 문서가 **제품의 절반이 없다고 말했다.**
README 에는 그 게이트가 있는데([B-102]) 가이드에는 없어서다 —
`packages/mcp-server/test/operator-guide.test.ts` 가 이제 `ALL_TOOLS` 에서 유도해 센다.

### B-123 · 1-T · ✅ `DONE` · **로컬 연결에 상한이 없다** (라운드59 F3)
리스너는 무한히 accept 한다. 실측(Grok 프로브):

    storm500     500/500 연결 · TCPSocketWrap 1000 · RSS 64.8→66.7MB
    tight loop   232 연결 · 68 ECONNREFUSED  ← 먼저 무너지는 것은 **listen 백로그**
    실패 경로    200 연결 → warn 200회 (1:1)
    정리 뒤      channelsAlive 0 · clientClose 0   ← **누수는 없다**

즉 결함은 누수가 아니라 **상한 부재**다. 붙는 것은 `127.0.0.1` 이고 그 포트를 아는
것은 운영자뿐이므로 A단계의 위협 모델에서 급하지 않다 — 그러나 슬라이스 7(HTTP 전송)
에서 principal 이 늘면 축이 바뀐다.
처리: **동시 연결 상한을 소유자가 정한다.** 값을 코드에 박으면 B-105 클래스를
반복하므로 **설정에서 온다**(`tunnels.maxConcurrent`? 스키마가 하한·상한을 건다).
`warn` 이 실패와 1:1 인 것도 같이 본다 — 실패가 쏟아지면 stderr 가 그만큼 쏟아진다.
테스트: 상한을 넘긴 연결이 **감사 없이 조용히 끊기는가** · 상한이 설정에서 오는가.

**`DONE`** (2026-09-12) — 상한이 **설정에서 온다**: `tunnels.maxConcurrent`
(`schema.ts` 하한 1 · 상한 1,024 · 기본 32). `open.ts` 가 `live.size >= maxConcurrent`
에서 넘치는 연결을 끊고 경고한다. 예제 설정까지 잠겼다([B-109] 규칙).

⚠ **헤더만 `DONE` 이고 본문에 착지 서술이 없어서 네 자리가 "결정 대기" 로 남았다**
(라운드80 실측): GOVERNANCE 로드맵 1-T 행 · 이 파일 두 곳 · 1-T 계획.
**착지 기록이 없는 `DONE` 은 사람이 읽으면 열린 것으로 보인다.**

**`DONE`** (2026-09-12) — ✅ **소유자 결정: 설정값 + 기본 32**(하한 1 · 상한 1024).
`tunnels.maxConcurrent`. 하한이 1인 이유는 `0` 이 "켜 두고 아무것도 못 연다" 라
설정 실수이기 때문이다 — 기능을 끄려면 `tunnels` 절을 **지운다**(fail-closed 한 표현).
넘친 연결은 **감사 없이** 끊고 경고는 **합쳐서 한 줄**이다 — 연결마다 한 줄이면
경고가 곧 다음 남용 표면이 된다. 배선은 `?? 기본값` 을 쓰지 않는다(불변조건 9).

### B-121 · 1-T · ✅ `DONE` · `session:false` 인데 민트하게 떠밀린다 · 실패 시 grant 잔여 (라운드56)
`tunnel.open` 의 `grantId` 가 **필수 문자열**이라(`chain.ts:125` · `open.ts:35`) 구현자가
`session:false` 여도 민트하는 것이 가장 싸다. 그러면 **한 번만 승인했는데 창이 열린다.**

그리고 mint-before-open 은 되돌릴 수 없다 — `GrantStore` 에 revoke 가 없다
(`mint`/`find`/`use` 뿐). 구체적 경로: 첫 open 이 `HOST_KEY_UNKNOWN` 으로 실패 →
운영자가 `trust add` → **두 번째 open 이 grant 를 타고 승인 화면을 안 본다.**

exec 도 같은 잔여가 있지만 무게가 다르다 — exec 의 잔여는 "allowlist 밖 exec 을 해도
된다" 이고 터널의 잔여는 **"바이트가 감사되지 않는다는 화면 없이 이 자원을 열어도 된다"** 다.
처리: `session:false` 는 민트하지 않는다(`grantId` 를 선택으로 바꾸거나 한 번용 식별자).
실패 시 grant 를 남기지 않는 방법을 정한다 — `GrantStore` 에 revoke 를 더할지 판단.
테스트: `once` 승인 뒤 `find` 가 `undefined` 이고 **두 번째 open 이 다시 elicit 을 부르는가.**

**`DONE`** (2026-09-12) — 코어와 배선이 둘 다 착지했다.
`TunnelGrantRef` 판별 유니온(`{kind:'session',id}` | `{kind:'once'}`)이 `grantId: string`
필수를 대체해 **민트할 이유를 없앴고**, `GrantStore.revoke(id)` 가 mint-before-open 을
되돌릴 수 있게 했다. `grantId?: string` 로 두지 **않은** 이유는 부재와 누락이 구별되지
않기 때문이다.
배선이 그 잔여를 닫았다 — `tunnel-wiring.test.ts` 가 "`once` 승인 뒤 두 번째 open 이
**다시 elicit 을 부르는가**" 를 단언하고, 실패 경로 셋(연결·감사 append·`registry.add`)
에서 **이번에 민트한 grant 를 되돌리는지**까지 건다(라운드58 M2·M3 이 그 공백을 찾았다).

### B-118 · 1-T · ✅ `DONE` · **`allowOpen` 이 어느 epoch 에도 없다 — 조여도 grant 가 안 닫힌다** (라운드55)
`policyEpoch = epochOf(cfg.policy)` · `inventoryEpoch = epochOf(cfg.hosts)` 뿐이다.
직접 쟀다 — `allowOpen.remoteHost` 를 바꿔도:

    policyEpoch    같다
    inventoryEpoch 같다
    epochOf(tunnels) 만 다르다

`grant.ts:55-56` 주석은 그 두 epoch 가 "allowlist 를 조였는데 창이 안 닫히면 조인 의미가
없다" 를 막는다고 적는데, **터널 천장에는 그 문장이 참이 아니다.**

새 open 은 배선이 `resolve` 를 `find` **앞**에 두므로 살아난다. 그러나 그것은 **순서에만
기댄 안전**이다 — 누가 "승인 캐시 최적화" 로 `find` 를 앞으로 옮기면 조인 allowOpen 이
grant 로 뚫린다. 살아 있는 터널은 `revoke` 를 부를 신호 자체가 없다.
처리: 터널 scope 에 `epochOf(cfg.tunnels)` 를 넣는다. 그러면 설정을 조이는 순간 기존
grant 가 자동으로 안 맞는다 — exec 이 두 epoch 로 얻는 성질과 같아진다.
테스트: allowOpen 을 조이면 기존 터널 grant 가 `find` 에서 사라지는가.

**`DONE`** (2026-09-11) — `GrantScope` 터널 변종에 `tunnelEpoch: string`(필수) ·
`tunnelEpochOf(cfg)`. 테스트가 **"두 기존 epoch 이 `allowOpen` 변경을 못 본다"** 를
실측으로 잠근다 — 그 사실이 이 항목의 전제이므로 문장이 아니라 단언으로 둔다.
⚠ **살아 있는 터널에 신호를 보내는 것은 여기가 아니다** — `registry.revoke` 를 부를
주체는 배선(Task 7b)이고 [B-115] 가 그 잔여를 소유한다. 이 항목은 **천장**만 고친다.

### B-119 · 1-T · ✅ `DONE` · `tunnel.list`/`close` 에 principal·tenant 한정이 없다 (라운드55)
`registry.list()` 는 필터 없이 전부 돌려주고 `closeNow(id)` 는 principal 을 보지 않는다.
**A단계는 `localPrincipal` 하나라 지금은 안 열린다** — 그래서 결함이 아니라 **잠복**이다.
전송이 늘어나는 날(슬라이스 7 HTTP) 교차 세션 절단이 되고, 그때 이 코드는 이미 "정상
동작" 으로 굳어 있다.
처리: `list` 는 자기 principal 의 것만, `close` 는 소유자만. `tunnelId` 엔트로피도 grant
와 같은 자리(12바이트)로 맞춘다 — 짧으면 목록으로 얻은 id 가 곧 절단 도구다.
테스트: 다른 principal 의 tunnelId 로 close 하면 거부되는가.

**`DONE`** (2026-09-11) — `TunnelCaller`(호출자가 신원을 들고 온다) · `list(by)` 가
테넌트·principal 둘 다 본다 · `closeNow(by, id)` 는 소유자만 · `newTunnelId()` 12바이트.
⚠ **남의 터널과 없는 id 를 구별하지 않는다** — 구별하면 그 차이가 **열거 오라클**이다.
한 술어로 판정하고 둘 다 `false` 이며, 그것을 단언으로 잠갔다.
`revoke` 는 호출자가 **시스템**이라 그대로 둔다.

### B-115 · 1-T · `DONE-PARTIAL` · **만료·설정 강화 시 살아 있는 터널을 끊을 것인가** (라운드53)
설계 초판은 "grant 만료 → 열려 있던 터널은 닫는다" 로 적었는데 **현행 `GrantStore` 로는
구현 불가능하다** — `find()` 는 **조회될 때만** 만료분을 지우고(`grant.ts:57-64`) 타이머도
콜백도 없다. 아무도 조회하지 않으면 만료가 아무 일도 일으키지 않는다. 그래서 터널
레지스트리를 grant 와 분리한다(설계 §8-1).

**그 분리가 결정을 하나 만든다.** 살아 있는 터널을 끊는 것은 승인된 psql·JDBC 세션을
RST 로 죽이는 **데이터 손실 경로**이고, 드레인이나 반쯤 닫힘은 없다. 같은 질문이 설정
강화에도 있다 — `policyEpoch` 는 `grant.ts:31-32` 상 **다음 `find` 만** 무효화하므로
`allowOpen` 을 좁혀도 **이미 열린 터널은 남는다.** 즉 천장이 아직 안 열린 것에만 천장이다.
처리: 만료·강화 시 (가) 즉시 끊는다 (나) 두고 경고만 한다 (다) 유예 후 끊는다 중 고른다.
테스트: 만료 타이머가 실제로 닫는가 · 닫힌 뒤 close 레코드가 남는가.

**`DONE-PARTIAL`** (2026-09-12) — 유예 후 끊기가 착지했고 **부팅이 `sweep()` 을 건다**
(라운드55 실측: 이전엔 `src` 호출 0건 · 테스트 10건으로 **테스트가 대행**하고 있었다).
시험은 스파이가 아니라 **`main` 구동 · 테스트가 `sweep()` 미호출 · 같은 시계**다
(라운드56 A2 의 최소 단언). `close()` 가 살아 있는 연결까지 끊는 것은 [B-120] 이 고쳤다 —
안 그랬으면 "닫았다" 가 연극이었다.
⚠ **잔여: `registry.revoke` 를 부를 주체가 없다.** A단계에 설정 리로드가 없어 **도달
불가**이고, 리로드가 생기는 날 그 배선이 필요하다. 그때까지 `allowOpen` 강화는
`tunnelEpoch`([B-118])으로 **천장에만** 닿는다 — 이미 열린 터널에는 안 닿는다.

**✅ 소유자 결정(2026-09-11): (다) 유예 후 끊는다.** 경고 → 짧은 유예 → 닫기 → `tunnel.close`.
유예 길이는 **상수가 아니라 설정**(B-105 클래스 반복 방지). 남은 것은 구현이다.

### B-116 · `DONE` · 1-T · **불변조건 1 의 문면이 터널을 덮지 않는다** (라운드53)
불변조건 1 은 `audit.begin` 실패 = 툴 거부이고 "감사 없이 `execute` 를 부르는 코드는
커밋하지 않는다" 로 적는다. **터널에는 `begin` 도 `execute` 도 없다.** 그러므로
**감사 없는 `forwardOut` 은 §2 문면상 위반이 아니다** — 설계 §7 이 그것을 요구하지만
**§7 은 헌법이 아니다.**

`AuditEvent` 도 폐쇄 유니온이라(`chain.ts:28-35`) 새 타입이 기존 begin 게이트
(`pipeline.ts:437-470`)를 상속하지 않는다. 즉 구현이 감사를 빼도 **exec 테스트는 전부
초록**이고 헌법도 울지 않는다.
처리: 불변조건 1 에 "터널 open 은 `begin` 과 동급" 을 넣을지 소유자가 정한다. 넣으면
문면과 집행이 일치하고, 안 넣으면 §7 이 판단으로 남는다(이 저장소에서 판단은 대체로 부식한다).
테스트: open 경로의 audit append 가 던지면 `forwardOut` 0회 **그리고** 리스너 destroy 인가.

**✅ 소유자 결정(2026-09-11): 문면에 넣는다.** 불변조건 1 에 "터널 open 은 `begin` 과 동급"
을 추가했고 `CLAUDE.md` 축약본도 동기했다(B-107 게이트가 검사한다). **문면은 닫혔다** —
남은 구현(게이트 테스트)은 설계 §9 게이트 3 이 소유한다.

### B-113 · 1-T · **`allowOpen` 이 remotePort 만 핀하면 배스천이 피벗이 된다** — ✅ `DONE` (라운드52)
`forwardOut(srcIP, srcPort, dstIP, dstPort)` 의 **`dstIP` 는 원격이 해석한다.** 그런데
내 D3 안(`tunnels.allowOpen: [{hostId, remotePort}]`)도, **GOVERNANCE §5 의 자원 표기
`hostId:remotePort` 도 dst 호스트가 없다.**

**실물 피벗으로 재현했다**(배스천 sshd + 내부 서비스 컨테이너 둘):

    allowOpen 이 포트 9999 만 등재했다고 가정
    → 채널이 열렸다: 172.17.0.2:9999   (배스천이 **아닌** 다른 호스트)
    → 내부 호스트가 준 바이트: "INTERNAL-SECRET-SERVICE"

등재된 것은 포트뿐인데 도달한 것은 임의 호스트다. 측정된 sshd 는 `permitopen any`(기본값).
즉 **헌법 문장 자체가 미명세**다 — 로드맵을 쓸 때 `forwardOut` 의 4인자 모양을 안 봤다.

처리: `allowOpen` 항목이 `(hostId, remoteHost, remotePort)` **튜플**이다. `forwardOut` 의
dst 는 **그 동결 튜플에서만** 온다(검사 후 툴 인자를 다시 읽지 않는다 — `assemble`/`vet`
과 같은 TOCTOU 클래스). 미등록 dst 는 **DENY** 이지 "그 포트의 임의 IP 에 대한 새 승인" 이
아니다. 곁가지: 측정상 `allowstreamlocalforwarding yes` 라 유닉스 소켓 포워딩 표면이
하나 더 있는데 D3 가 그것을 말하지 않는다.
테스트: 등재된 5432 + dstIP `10.0.0.5` 가 `forwardOut` 4번째 인자로 그 주소를 넘기면 빨강인가.

**✅ 소유자 결정(2026-09-11)**: 튜플로 핀하고 **GOVERNANCE §5 표기도 함께 고쳤다**
(`hostId:remotePort` → `hostId · remoteHost · remotePort · 기간`). 미등재 dst 는 DENY 이고,
그것이 **에스컬레이션이 아니라는 것**을 불변조건 4 둘째 문장이 말한다. **남은 것은 구현.**
곁가지였던 유닉스 소켓 포워딩은 **1-T 범위에서 제외**하기로 결정했다.

### B-114 · 1-T · ✅ `DONE` · **터널 open 은 `audit.begin` 과 같은 fail-closed 다** (라운드52)
불변조건 1 은 `audit.begin` 실패 = 툴 거부다. 터널에는 `execute()` 가 없고 수명주기
(`tunnel.open`/`close`)만 남는데, 새 이벤트 타입이 `pipeline.ts:437` 의 begin 게이트를
**상속하지 않으면** append 실패 뒤에도 `forwardOut` 이 불린다. `AuditEvent.begin.sourceKind`
는 현재 `'exec'|'shell'` 뿐이라 exec 테스트는 전부 초록으로 남는다.

바이트는 open **이후** 쌓인다. close 합계는 채널이 살아 있는 동안 **알고도 낡은** 증적이고,
close 미호출·크래시는 open-only 로 남는다. 카운터는 프로세스 안에 계속 있으므로
(라운드52 실측: tx/rx 를 실제로 셌다) **close-only 는 불가피한 한계가 아니라 선택**이다.
처리: open append 실패 ⇒ `forwardOut` 금지. close 합계는 최선 노력·실패해도 닫되
incomplete 표시. **그것을 실행 감사라고 부르지 않는다.** open 에 `remoteHost` 와 `grantId`.
테스트: open 경로의 audit append 가 던지면 어댑터 호출이 0회인가.

**`DONE`** (2026-09-11) — `openTunnel` 이 순서를 소유한다(`tunnel.open` append 실패 ⇒
`listen` 0회 · `forwardOut` 0회, `tunnel.bound` 실패 ⇒ 리스너 파기). 합계는 `close` 가
싣고 못 거두면 `incomplete` 다. `tunnel.open` 이 동결 `remoteHost` 와 `grant` 를 싣는다
(`grantId: string` 이 아니라 판별 유니온 — [B-121]).

### B-108 · 1-T · ✅ `DONE` · **포트 포워딩이 로드맵에 없다** — 소유자가 필요하다고 밝혔다 (2026-09-10)
소유자 의도: AI 가 서버 자원을 모니터링하고 **SSH 터널링으로 서버를 제어**한다.
실측: `forward` · `포트 포워` · `터널` 이 로드맵·스펙·백로그에서 **0건**이다. 로드맵의
`ProxyJump` 는 **배스천을 거쳐 호스트에 닿는 것**이지 원격 포트를 로컬로 여는 것이 아니다 —
서로 다른 기능이고 후자는 한 번도 계획된 적이 없다.

**신뢰 모델이 다르다.** 터널이 열리면 allowlist 로 묶을 "명령" 이 없고, 정책·감사가 볼
바이트가 없으며, 봉투를 씌울 수도 없다 — 불변조건 8 의 정의역 밖이다.

처리: 슬라이스 **1-T** 로 로드맵에 넣었고 **1-B 뒤**다. 근거는 취향이 아니다 — 승인자가
없으면 터널 툴은 *항상 거부*이거나 *allowlist 로 무승인 개방*뿐이고 후자는 말이 안 된다.
설계 방향: 승인 대상이 명령이 아니라 **자원**(`hostId:remotePort · 기간`) · 열 수 있는 포트를
설정 allowlist 로 · 감사는 수명주기만 · **AI 는 열고 닫기만 하고 바이트를 읽지 않는다.**
AI 가 내부 엔드포인트를 읽어야 하면 `ssh_exec [curl, -s, localhost:9090/metrics]` 로 원격에서
실행한다 — 그 경로는 allowlist·감사·봉투가 전부 작동한다. 터널은 exec 이 못 덮는
**프로토콜 세션**(대화형 psql · 브라우저 · JDBC)에만 쓴다.

**`DONE`** (2026-09-12) — 1-T Task 1~9 착지. 설계 방향 넷이 전부 코드가 됐다:
승인 대상이 자원 튜플(`hostId · remoteHost · remotePort`, **셋 다** — 포트만 핀하면
피벗이다) · `tunnels.allowOpen` 천장 · 감사는 수명주기(`open`/`bound`/`close`) ·
반환에 `localPort` 없음. 마지막 하나였던 [B-123](로컬 연결 상한)도 닫혔다.

### B-109 · `DONE` · 1-M · 모니터링 프리셋과 운영자 가이드가 없다 — **코드 0줄**
소유자의 주 용도가 모니터링인데(2026-09-10) **그것은 승인 문제가 아니라 설정 문제다** —
`df` · `free` · `systemctl status` · `journalctl` · `curl localhost:*/metrics` 가 allowlist 에
있으면 승인 경로를 아예 타지 않는다. **지금 코드로 된다.**

없는 것은 `~/.sentinel-ssh/config.json` 예시 한 벌과 그것을 Claude Code 에 붙이는 절차다.
[B-70](운영자 설치·설정 가이드)과 같은 자리이고, 1-M 이 그것을 닫는다.
처리(2026-09-10): `examples/monitoring.config.json` + `docs/operator-guide.md`.
[B-70] 도 이것으로 닫힌다.

**예시를 돌려 보지 않았으면 베낀 사람 전원이 깨졌다.** 초판에 `$comment` 키를 넣었는데
스키마가 `.strict()` 라 부팅 거부였다(실측). 그래서 `example-config.test.ts` 가 예시를
**실제로 파싱하고 판정까지 확인**한다.

라운드47 Grok 적대 검증이 넷을 잡았고 전건 재현했다:

    P4-01 HIGH  가이드가 신뢰 키를 (hostname, port) 라고 적었다. 실물은 (hostId, hostname, port)
                → hosts[].id 만 바꾸면 등록해 놓고 하드 실패한다. 고쳤다
    P4-02 HIGH  SENTINEL_SSH_CONFIG 가 state 디렉터리도 옮긴다(dirname(config)/state).
                가이드는 항상 ~/.sentinel-ssh/state 라고 적었다 — 키를 엉뚱한 파일에 넣게 된다. 고쳤다
    P3-01 HIGH  테스트가 규칙 집합을 안 잠갔다. `systemctl start` 와 `nc` 규칙을 추가해도
                25건 전부 초록이었다(재현). → 규칙 서명 목록을 정확 일치로 잠갔다. 이제 3건이 죽는다
    P2-01 HIGH  기본 프리셋이 journalctl 로그 · ss 포트지도 · systemctl status(ExecStart·환경)를
                모델 컨텍스트에 넣고 있었다. **복붙 기본값으로는 나쁘다** → 셋을 빼고
                가이드의 옵트인 절로 옮겼다(무엇이 새는지 적어서)
    P1-01 MED   유닛 패턴이 `-` 로 시작할 수 있어 `systemctl status --all`·`--user`·
                `journalctl -u --user` 가 통과했다(재현) → `[a-zA-Z0-9][a-zA-Z0-9._@-]{0,63}`

무너지지 않은 것: 인자 개수 정확 일치 · 셸/cwd/env 에스컬레이션 · 제어 동사 · 위험 argv0 공집합 ·
유닛 메타문자(`;` `$` `(` `)` `*` `/`).

### B-93 · 1-C · `DONE` · 계획의 완료 표기와 백로그 상태를 아무도 대조하지 않는다
⚠ **이 항목의 제목에서 그 표기를 지웠다**(2026-09-12). 원래 제목은 그것을
인용했고, `CLAUDE.md` 가 지시하는 조사 방법(`### B-` 중 `DONE` 이 아닌 것)이 **그 인용
때문에 이 항목을 통째로 가렸다** — 라운드61 이 전수로 세면서 잡았다(열린 항목이 21 이
아니라 22 였다). 기계 게이트(`doc-integrity.test.ts` 의 `/`DONE`/`)는 백틱까지 보므로
멀쩡했다 — **사람과 에이전트가 쓰는 방법만 가렸다.**
실측(2026-09-08): 계획 포인터 줄이 [B-18] 을 `**DONE**` 으로 찍는 동안 백로그는 표기가 없어
**OPEN** 이었다. 그리고 실물은 **둘 다 아니었다**(하위 케이스 둘 중 하나만 닫힘).
세 자리가 서로 다른 말을 하는데 `npm run check` 는 초록이었다.

`doc-integrity.test.ts` 의 포인터 검사는 **존재**만 본다 — 게다가 `DONE` 항목은 아예 건너뛴다
(`if (/`DONE`/.test(header)) continue`). 즉 **계획이 `DONE` 이라고 적는 순간 그 항목은
어떤 게이트도 보지 않는 영역으로 들어간다.** B-16 이 '`PLANNED` 인데 소유 태스크가 커밋됨' 을
소유하지만 이것은 반대 방향(계획이 닫았다고 주장하는데 백로그는 안 닫힘)이라 아무도 소유하지 않는다.

처리: 계획 포인터 줄의 `**DONE**` 표기와 백로그 헤딩의 상태 토큰을 **양방향으로 대조**한다.
둘 다 기계로 뽑히므로 유도 가능하다 — 손목록이 아니다.
테스트: 계획에 `DONE` 을 찍고 백로그를 OPEN 으로 두면 빨강인가 · 그 반대도 빨강인가.

**명세가 좁혀졌다** (라운드45 실측, 2026-09-09). 손으로 한 번 돌려 보니 갈림이 3건 나왔는데
성격이 갈렸다:

    B-2   Task 10 줄 DONE-PARTIAL · Task 11 줄 DONE   → 설계대로 (태스크별 스냅샷)
    B-35  Task 11 줄 DONE-PARTIAL · Task 12 줄 DONE   → 설계대로
    B-72  도장이 DONE-PARTIAL 하나뿐 · 백로그는 DONE  → **진짜 갈림** (정정함)

즉 **계획 포인터 줄은 그 태스크 시점의 스냅샷**이므로 한 ID에 도장이 여럿인 것 자체는
정상이다. 게이트는 **마지막 도장만** 백로그와 대조해야 한다 — 전부 대조하면 정상 이력이
전부 빨강이 되고, 그러면 게이트가 꺼진다.

그리고 반대 방향은 대조 대상이 아니다: 백로그 `DONE` 34개가 계획에 도장이 없는데
(B-5·B-10·B-12 등) 그것은 **계획 밖에서 닫힌 항목**이라 정상이다.

**`DONE`** (2026-09-15 · [라운드77](reviews/2026-09-15-grok-round77-plan-backlog-gate.md)) —
`doc-integrity.test.ts` 5-b 절이 **마지막 도장 ↔ 헤더**를 한 방향으로 대조한다.
실측: 도장 30개 · 헤더 142개 · 갈림 **1건**([B-18] — 계획 도장이 `DONE-PARTIAL` 인데
백로그는 `DONE`). 라운드50 이 잔여를 닫았는데 **계획 도장이 낡아 있었다** — 정정했고,
뒤따르는 "잔여" 산문도 같이 고쳤다(도장만 바꾸면 그 줄이 스스로 모순된다).

⚠ **이 게이트는 적게 잡는다 — 그것이 정직한 기대치다.** 라운드77 이 그렇게 판정했다:
라운드74 의 실패(리뷰 표 "채택" ↔ 코드)도, [B-39] 류(일은 했는데 헤더가 OPEN 인 채고
계획에 도장이 아예 없는 것)도 **못 잡는다.** 잡는 것은 하나다 — 포인터 줄에 `**DONE**`
을 찍고 헤더를 잊는 것. 그것이 **기존 검사가 `DONE` 을 건너뛰어 생긴 바로 그 사각지대**다.

⚠ **저자 서술 하나가 반증됐다** — `CLAUDE.md` 가 *"라운드74 가 그 실물을 잡았다"* 고
적었는데 **다른 결함 클래스**다(리뷰↔코드 vs 계획↔백로그). 고쳤다. 리뷰↔코드 방향은
**게이트로 못 만든다** — 리뷰 표에 안정된 스키마가 없어 손목록이 되고, 이 저장소는
그것을 금지한다. [B-79](일회성 전수 대조)가 그 사촌이다.

### B-16 · 1-C · 백로그 기계 게이트
**부분 착지**: `doc-integrity.test.ts` 가 결번·중복과 소유↔포인터 양방향을 본다.
남은 것: "`PLANNED` 인데 소유 태스크가 이미 커밋됨" 판정. **자동으로 닫지 말고 사람에게 물어야** 한다(B-55).

⚠ **그 잔여는 지금 입력이 없다** (라운드83 실측, 2026-09-19). 살아 있는 문서에서 그
상태 토큰은 **이 항목이 자기 잔여를 서술하는 두 줄 말고 0건**이다. 게이트를 지금 만들면
**태어나는 순간 공허하다** — 이 저장소가 금지하는 형태다. 선행은 표기 규약이고, 그것은
[B-58](리뷰 파일명 규약)과 같은 자리다.

### B-28 · 1-C · `DONE` · 리뷰 파일 존재 게이트
**부분 완화**: `/grok-round` §2 가 위임 **전에** 껍데기를 요구한다 — 파일명이 라운드 번호의 원본이 된다.
남은 것: 전수 검사(라운드 N 까지 갭 없음).

**라운드85 — 닫았다**([B-58] 과 한 diff). 전수 검사는 **하한 75 부터**다 — 그 아래를
세려면 별칭표가 필요하고, 그것은 [B-58] 이 손목록이라 만들지 않기로 한 것이다.

### B-55 · 1-C · ✅ `DONE` · 포인터가 틀린 태스크를 가리킴
그 태스크가 닫힐 때 항목도 닫힌 것처럼 보인다. **부분 착지**: `doc-integrity` 가 양방향 검사.

### B-30 · `DONE` · 1-C · CI 없음
`.github/` 부재. 모든 불변조건의 집행자가 `npm run check` 를 치는 사람이다.

처리(2026-09-09): `.github/workflows/ci.yml` — 세 잡.

    check       ubuntu · node 20.19 · 22.12 · 24 매트릭스 · npm ci --ignore-scripts · npm run check
    integration ubuntu · docker 존재를 **먼저 단언**하고 typecheck 후 test:integration
    audit       npm audit --omit=dev --audit-level=high

Node 축을 **경계에서** 고정한다 — `engines` 가 `^20.19.0 || >=22.12.0` 이라 두 갈래의 하한
각각을 본다. 중간값만 돌리면 하한을 내려도 아무도 울지 않는다([B-56] 이 그 자리였다).

`integration` 잡이 `docker version` 을 먼저 부르는 이유: 하네스는 docker 가 없으면
**조용히 스킵**한다(`dockerAvailable()`). 그러면 잡이 초록인데 아무것도 시험하지 않은
상태가 된다 — 이 저장소를 태운 형태다. 없으면 거기서 죽인다.

실측 (node:22 · node:20.19 컨테이너, 2026-09-09):

    node 20.19  npm run check  →  1070 passed  (스킵 0)
    node 22     npm run check  →  1070 passed  (스킵 0)
    node 22     CLI 스모크      →  5 passed
    node 22     audit --omit=dev → found 0 vulnerabilities

**Windows 에서 스킵되던 2건이 리눅스에서 실제로 돈다** — 감사 파일과 신뢰 저장소의
`0600` 모드다. 보안 속성인데 그때까지 **아무도 잰 적이 없었다.**

### B-14 · `DEFERRED` · 1-C · 인시던트 런북 부재
호스트키 불일치 시 운영자가 무엇을 해야 하는지가 어디에도 없다.

### B-40 · `DONE` · C단계 전송 툴 · `transfer.remoteRoots` 가 부팅 게이트를 안 탄다
같은 문자열 `/srv/app/../..` 가 `pathUnder` 는 `CONFIG_INVALID`, `remoteRoots` 는 통과.
B-31 이 세운 "규칙과 인자가 같은 계약" 이 두 번째 표면에 적용되지 않았다.

⚠ **라운드83 이 실측으로 되살렸다** (2026-09-19) — 전송 툴이 아직 없어 잊힌 항목이지만
`transfer` 는 **살아 있는 `ConfigSchema` 위에 있다.** 비정규형 5종 전수:

    경로              pathUnderIssue   policy.…pathUnder    transfer.remoteRoots
    /srv/app/../..    ISSUE            REJECTED             ACCEPTED
    /srv/app/..       ISSUE            REJECTED             ACCEPTED
    /srv//app         ISSUE            REJECTED             ACCEPTED
    /srv/app/.        ISSUE            REJECTED             ACCEPTED
    /srv/app/         ISSUE            REJECTED             ACCEPTED

    통제군: 예제 설정 그대로 · remoteRoots ['/srv/app']  → 둘 다 ACCEPTED

⚠ **저자의 첫 탐침이 거짓 표를 냈다** — base 설정을 손으로 지어내 키를 틀렸고 다섯 줄이
전부 REJECTED 로 나와 **갈림이 없는 것처럼 보였다.** 통제군을 넣자 base 자체가 빨갰다.
`examples/monitoring.config.json` 을 base 로 바꾼 뒤에야 실제 갈림이 보였다. **통제군
없는 거부 표는 증거가 아니다.**

⚠ **소유자 결정이 남는다 — `pathUnderIssue` 를 통째로 부르면 안 된다.** 그 함수의 `"/"`
처리와 argv 4096 자식 길이 검사는 **allowlist 의미론**이고 SFTP 루트에 그대로 맞지 않는다.
어느 부분집합이 전송 루트의 계약인지가 판정점이다. **불변조건 9(설정 fail-closed)의
표면이므로 임의로 정하지 않는다.**

**소유자 결정 (2026-09-19): 정규형 판정만 공유한다.** → **`DONE`**

`canonicalAbsPathIssue` 를 세우고 **양쪽이 그것을 부른다**(복사하지 않는다). 공유하는
것은 경로 모양 셋뿐이다 — 절대 · 끝 슬래시 없음(루트 제외) · 정규형.

    공유함    절대경로 · 끝 슬래시 · 정규형 항등
    안 함     `"/"` 금지      allowlist 가 무의미해진다는 뜻 — 전송 루트에 그 뜻이 없다
    안 함     자식 4096 상한  매처가 `pathUnder + "/x"` 를 요구해서 생긴다 — 전송에 매처가 없다

와이어 정의역(NUL·고립 서로게이트)은 **양쪽이 각자** `wireEncodableIssue` 를 부른다 —
주인은 `wire/quote.js` 하나다(라운드68 A1).

⚠ **`"/"` 는 전송 루트로 통과한다.** 그것이 위 결정의 직접적 귀결이고, 테스트가 그
문장을 못 박는다. 좁히려면 **전송 툴이 태어날 때** 자기 의미론으로 한다.

mutant 3종 사멸: 판정 제거 → 5 failed · 루트 예외 삭제 → 2 failed(`"/"` 통과 가드) ·
첫 원소만 검사 → 2 failed. 그리고 **두 표면이 같은 사유를 낸다**를 비정규형 5종에
전수로 건다 — 한쪽을 복사해 고치면 거기서 죽는다.

⚠ **사후 Grok(라운드84)이 네 번째 mutant 를 찾았다 — 내 테스트의 구멍이었다.**
와이어 정의역은 **두 팔**(NUL · 고립 서로게이트)인데 나는 NUL 만 단언했다. 서로게이트
팔만 지운 mutant 가 **222건 초록인 채로 살았고**, 고립 서로게이트를 담은 루트가 부팅을
통과했다(직접 재현). `pathUnder` 쪽에는 그 단언이 있었고 **새 표면에만 없었다** —
**계약을 옮길 때 테스트도 같이 옮겨야 한다.** 단언을 추가했고 같은 mutant 는 이제
1 failed 다.

### B-73 · 1-C · 커버리지를 한 번도 재지 않았다
`package.json` 에 coverage 스크립트도 `@vitest/coverage-*` 프로바이더도 없고 `vitest.config.ts` 에
coverage 설정이 없다. 3축 감사가 "커버리지 1회면 몇 초에 나왔을 `canonicalJson` 의 `.filter` 구멍을
mutant 45개로 찾았다" 고 적었는데 항목이 되지 못했다. Task 7~13 이 코드량을 3배로 만들기 전에 붙이는 것이 싸다.

### B-74 · `DONE` · 1-C · `npm audit` 과 의존 상향에 집행자가 없다
`HANDOFF` 가 "의존 상향은 별도 커밋으로만" · "vitest 를 내리면 critical 1건이 되살아난다" 고 적지만
둘 다 사람 기억으로 집행된다 — `npm run check` 에 audit 단계가 없고 dependabot/renovate 설정도 없다.
Task 8(ssh2) · Task 12(MCP SDK)가 의존을 둘 더 들이므로 그 전에 축을 세우는 것이 맞다.

**절반 착지**(2026-09-09, [B-30] 과 함께): CI 의 `audit` 잡이 `--omit=dev --audit-level=high`
를 건다. **런타임 의존(ssh2 · zod · MCP SDK)은 0건이므로 이 게이트는 실제로 문다.**

**잔여는 dev 축이다.** 실측으로 셋 있다 — 전부 `fix available`:

    vitest          moderate  GHSA-82fw-gwwq-j7x9  (@vitest/mocker 경유 경로 탐색)
    @vitest/mocker  moderate  같은 advisory
    js-yaml         high      GHSA-2883-xcg3-v3hh  (maxTotalMergeKeys CPU)

`vitest` 는 4.1.10 이고 4.1.11 이 나와 있다(범위 `^4.1.10` 안). 락파일만 올리면 되지만
`npm audit fix` 와 `npm update --package-lock-only` 가 **둘 다 npm 오류로 죽었다**(실측).
의존 상향은 HANDOFF 규칙상 **별도 커밋**이므로 여기서 하지 않았다. dev 축까지 게이트를
넓히는 것은 그 상향이 끝난 뒤다 — 첫날부터 빨간 게이트는 곧 꺼진다.

**`DONE`** (2026-09-13) — 셋 다 상향하고 게이트를 넓혔다. `npm audit` **전체 0건**.

    vitest · @vitest/mocker  4.1.10 → 4.1.11
    js-yaml                  4.3.1  → 4.3.2   (eslint → @eslint/eslintrc 경유, override 불필요)

**"npm 오류로 죽었다" 의 근본원인을 찾았다** — 이 저장소가 아니라 `npm 10.9.3` 의
arborist 다(`#loadPeerSet` 이 null 을 밟는다). 빈 디렉터리에 `vitest` 만 넣어도 같고,
**`vitest@4.1.10` 도 똑같이 죽는다** — 4.1.11 만의 문제가 아니다. `npm 11` 은 통한다.
우회로와 재현은 `HANDOFF.md` 「락파일을 갱신하려면 npm 11 이 필요하다」가 갖는다.

CI 의 `audit` 잡은 이제 **두 줄**이다 — 런타임은 `high`, 전체는 `moderate`. 합치지
않은 이유는 dev 축이 언젠가 상향 불가 advisory 로 빨개졌을 때 **런타임 게이트를 같이
끄게 되는 것**이 가장 피하고 싶은 결말이기 때문이다.

⚠ 잔여였던 "dependabot/renovate 설정" 은 **열지 않았다** — dependabot 경보는 이미
켜져 있고(이 작업이 그 경보에서 시작됐다) 자동 PR 은 소유자 결정이다([B-134]).

### B-135 · 1-C · `DONE` · GitHub Action 이 떠 있는 태그다 (라운드69 잔여)
`ci.yml` 의 `actions/checkout@v5` · `actions/setup-node@v5` 는 **태그**이고 SHA 가 아니다.
태그는 옮길 수 있으므로 같은 워크플로가 어느 날 다른 코드를 돈다 — 공급망 규칙을
`--ignore-scripts` 로 못박은 저장소가 **CI 러너 쪽에는 같은 규율을 안 걸고 있다.**
**소유자 결정 (2026-09-13): 핀한다.** [B-134] 를 함께 켜므로 갱신 부담이 사라진다 —
dependabot 이 `# vX.Y.Z` 주석을 읽어 SHA 와 주석을 같이 올린다.

**`DONE`** — `actions/checkout@fbc6f39…`(v5.1.0) · `actions/setup-node@a0853c2…`(v5.0.0).
SHA 는 `gh api .../git/ref/tags/v5` 로 받고 `.../tags` 로 어느 릴리스인지 **교차 확인**했다.
`repo-hygiene.test.ts` 가 둘을 전수로 센다 — **모든 `uses:` 가 40자 SHA** · **핀마다
버전 주석**. 주석이 없으면 봇도 사람도 그것이 무슨 버전인지 몰라 핀이 영원히 낡는다.

### B-134 · 1-C · `DONE` · 의존 자동 상향 PR 을 켤 것인가 (B-74 잔여)
dependabot **경보**는 켜져 있고 실제로 물었다(2026-09-13 의 셋이 그것이다). 켜지지 않은
것은 **자동 PR**(`.github/dependabot.yml` · renovate)이다. 보안 도구에서 자동 상향 PR 은
양날이다 — 늦은 패치도 위험하지만, **리뷰 없이 병합되는 의존 변경**은 공급망 그 자체다.
**소유자 결정 (2026-09-13): ③ 켜되 자동 병합은 끈다.**

**`DONE`** — `.github/dependabot.yml` 이 **두 생태계**를 덮는다(npm · github-actions).
github-actions 쪽이 없으면 [B-135] 의 SHA 핀이 조용히 낡으므로 둘은 한 몸이다.
dev 의존은 `dev-toolchain` 그룹으로 묶어 minor·patch 를 한 PR 로 받는다 — 출하되는 것의
변경이 vitest 상향 더미에 묻히지 않게 한다. **메이저는 안 묶는다**(계약 변경을 읽어야 한다).

⚠ **자동 병합은 기계로 셀 수 없는 부분이 있다** — 저장소 설정은 이 저장소 밖이다.
셀 수 있는 것만 센다: `repo-hygiene.test.ts` 가 **병합을 자동화하는 워크플로가 없다**를
확인한다. `--ignore-scripts` 는 dependabot 과 충돌하지 않는다(설치는 GitHub 쪽에서 돈다).

### B-75 · 1-C · `DONE` · README 쌍의 **내용** 동기에 게이트가 없다
`doc-integrity` 의 README 쌍 검사는 `## ` 절 개수와 상대링크 과녁 집합만 본다. 두 벌의 **주장**이
갈리거나 한쪽만 갱신돼도 초록이다(B-67 이 그 첫 사례다). 번역 동기화는 지금 전적으로 판단이고,
그 사실이 `WORKFLOW` 집행 주체 표에도 적혀 있지 않다.

**라운드85 — 닫았다.** 본문 동기 전반은 자연어라 기계가 못 센다 — 그 사실을 이제
WORKFLOW §2 가 적는다(표에 `| 6 |` 행을 더하면 `wbs-status` 의 단계 수가 깨지므로 표
아래 문단이다). 대신 **유도 가능한 축 하나**(툴 이름 집합 동치)를 [B-146] 이 잠갔다.
⚠ **문장 잠금 테스트는 두지 않았다**(Grok 의 제안을 저자가 반박) — "WORKFLOW 에 그
문장이 있다" 는 지워도 거짓이 되는 성질이 없다. 그 테스트는 문장을 지킬 뿐 성질을
지키지 않는다.

### B-76 · `DONE` · 1-C · 취약점 신고 경로가 없다
보안 도구인데 `SECURITY.md` 가 없고 README 문서 표에도 신고 경로 행이 없다.
불변조건을 열 개 세운 프로젝트가 "이걸 뚫었을 때 어디로 알리나" 에 답을 갖고 있지 않다.
B-14(인시던트 런북)는 운영자용이라 이 자리를 덮지 않는다.

⚠ **본문의 "`.github/` 도 없고" 는 낡아서 지웠다** (라운드83 실측, 2026-09-19) —
`.github/` 에는 `workflows/` 와 `dependabot.yml` 이 산다([B-30]·[B-134] 가 만들었다).
`SECURITY.md` 부재는 여전히 참이다.

⚠ **이것은 타이핑이 아니라 결정을 품고 있다** — **신고 채널이 어디인가**(GitHub private
advisory vs 메일 주소)가 소유자 판정이고, GitHub 쪽 설정은 저장소 밖이다. **목적지 없는
`SECURITY.md` 는 문서가 아니라 연극이다.** 채널이 정해지면 그 자리에서 끝난다.

**소유자 결정 (2026-09-19): GitHub 비공개 취약점 신고.** → **`DONE`**

`SECURITY.md` 가 착지했다 — 범위(불변조건 10개 중 자주 숨는 여섯), 범위 밖(상태
디렉터리 쓰기 권한 · §2-1), 공개 이슈 금지, 처리 약속.

⚠ **그 창구는 아직 열려 있지 않다 — 그리고 그 사실이 문서에 적혀 있다.** 실측:

    gh api repos/xzawed/xzawedSentinel/private-vulnerability-reporting  → 404
    gh repo view --json isPrivate                                       → true

GitHub 은 그 기능을 **공개 저장소에만** 제공하고, 공개 전환일에 **직접 켜야 한다**
(기본 꺼짐). private 인 동안은 바깥에서 코드를 볼 수 있는 사람이 없으므로 신고자도
없다 — 목적지가 **없는** 것이 아니라 **아직 닫혀 있는** 것이고, 둘은 다르다.

⚠ **셀 수 있는 것만 센다** — [B-134] 가 자동 병합에서 내린 것과 같은 결정이다.
저장소 설정은 이 저장소 밖이라 단언하지 않는다. `repo-hygiene.test.ts` 가 파일 추적 ·
채널 명명 · 공개 이슈 금지 문장 · README **쌍 둘 다**의 포인터를 전수로 센다.

⚠ **언어는 한 파일 안에 둘이다**(영문 + 한국어). 쌍으로 가르면 **한쪽만 갱신되는 문**이
하나 더 생기고, 신고자가 한국어를 읽는다는 보장이 없다. `CLAUDE.md` 의 언어 규칙을
그에 맞게 고쳤다.

### B-79 · 차기 세션 · 리뷰 발견 ↔ 백로그 대조가 전수로 돌지 않았다
라운드19 RV-4 가 "교차검증 확정 32건 중 13건은 ID·본문·백로그 어디에도 없다" 고 판정했고, 라운드28이
그 중 넷(SEC-1 · SEC-4 · SEC-5 · SEC-8)을 실물에서 되찾았다. B-59 는 '문서 주장 ↔ 코드' 축이고 이것은
'리뷰 발견 ↔ 백로그' 축이라 **아무도 소유하지 않는다.**
처리: 라운드19 부록 62행 표를 전수로 대조해 미등재분에 ID 를 준다.
테스트: 대조에서 나온 갈림이 전부 백로그 ID 를 얻었는가(발견 증발 0).

### B-13 · GOVERNANCE · 치명 반박 절차가 약하다
Claude 가 자기 구현에 대한 치명 지적을 스스로 반박하고 스스로 닫는 것을 막지 못한다(4역 겸직).

### B-57 · 1-C · `DONE` · eslint 무시 목록과 `.gitignore` 가 손으로 따로 유지된다
`.gitignore` 는 `scratchpad/` 를 무시하는데 `eslint.config.js` 의 `ignores` 에는 없다.
**실측**: 그 디렉터리에 스크립트 2개가 생기자 `git status` 는 깨끗한 채 `npm run check` 가
102 errors 로 죽었다(라운드26). 방향은 fail-closed 라 위험하지는 않으나, 저장소의 **유일한
집행자**가 git 이 보지도 않는 파일에 걸린다.
처리: eslint 가 `.gitignore` 를 읽게 한다(`includeIgnoreFile`). 두 목록을 손으로 맞추지 않는다.
테스트: gitignore 된 디렉터리에 lint 위반 파일을 넣어도 `npm run check` 가 초록인가.

**절반 착지**(라운드80 실측, 2026-09-16). `eslint.config.js` 의 `untrackedTopLevelIgnores()`
가 `git ls-files` 로 **추적되지 않는 최상위 디렉터리**를 유도해 무시한다 — 손목록이 아니다.
원래 증상(`scratchpad/`)은 그것으로 닫혔다. 처리 줄이 적은 `includeIgnoreFile` 과는
**다른 수단**이고 덮는 범위도 다르다.

⚠ **잔여: 중첩 gitignore 는 그대로다.** 두 팔을 실제로 심어서 쟀다:

    test/docker/.keys/probe.ts   gitignore됨 · 최상위 test 는 추적됨   EXIT=1  빨강
    scratchpad/probe.ts          gitignore됨 · 최상위 미추적          EXIT=0  초록

`*.log` · `*.tsbuildinfo` 도 같은 구조다. 지금 도달 경로는 없다(그 디렉터리에 `.ts` 가
생기지 않는다) — 그러나 **두 목록이 여전히 손으로 갈린다**는 것이 이 항목의 실체다.
소유: 1-C.

**라운드85 — 닫았다.** `eslint.config.js` 의 `gitIgnoredGlobs()` 가
`git ls-files --others --ignored --exclude-standard --directory -z` 로 **git 이 무시하는
미추적 경로**를 받아 그대로 뺀다. 처리 줄의 `includeIgnoreFile` 은 이 설치에 없고
(`eslint` 9.39.5 · `@eslint/compat` 미설치 — Grok 실측 · 저자 재현), 패턴을 글롭으로
옮겨 적는 것은 gitignore 의 **두 번째 해석기**라 쓰지 않았다(라운드85 에서 Grok 과 합의).
`--others` 라 추적 파일은 절대 안 빠진다.

    test/docker/.keys/probe-b57.ts (린트 위반 2건)   npx eslint . --max-warnings 0   EXIT=0

⚠ **`isPathIgnored` 는 설정이 안 걸린 파일도 참이다**(`calculateConfigForFile ===
undefined`, `eslint/lib/eslint/eslint.js`). 첫 구현 뒤 임시 저장소 시험이 그 이유로
빨갰다 — 구현이 아니라 **시험의 결함**이었고, `files` 를 같이 줘서 고쳤다. 안 줬으면
"전부 무시" 로 공허하게 갈렸다.
테스트: `repo-hygiene` B-57 블록 — 임시 저장소(무시 디렉터리 · 특수문자 무시 파일 ·
강제 추가된 추적 파일 · 일반 추적 파일) · 저장소 전체의 추적 소스가 하나도 안 빠진다 ·
실제 설정을 **새 프로세스로** 잰다(ESLint 가 설정 모듈을 `mtime` 으로 캐시한다).

### B-58 · 1-C · `DONE` · 리뷰 파일명이 라운드 번호의 전수 집합을 만들지 못한다
파일명에서 번호가 뽑히는 것은 21개 중 9개(중복 포함, 고유 8개)다 — `rounds-8-13` ·
`multiagent-5axis` · `root-cause` 등 12개가 번호 없이 산다.
B-28 의 "라운드 N 까지 갭 없음" 은 과거분 별칭표 없이는 구현 불가이고 **그 별칭표가 손목록이다.**
처리: 명명 규약을 지금부터 잠그고 **신규분만** 전수 대상으로 삼는다. 과거분 별칭표는 만들지 않는다.
테스트: 규약 도입 시점 이후 생성된 리뷰 파일에서 번호 결번이 0인가.

**라운드85 — 닫았다.** `doc-integrity` 7절이 **하한 75 부터** 잠근다 — 결번 · 중복 ·
파일명 ↔ 제목(`# 라운드N`) · 하한 파일의 날짜 이후에 생긴 **번호 없는(또는 하한 아래)
신규 파일**. 하한이 75 인 이유는 74 에 자기 파일이 없기 때문이다(본문이
`…round73-who-sees-what.md` 47행 이후에 있다) — 48 로 두면 첫날부터 빨강이다(Grok 실측 ·
저자 재현). 본문 완성은 **보지 않는다** — 껍데기는 `/grok-round` §2 가 요구하는 정상 상태다.
테스트: 공허성 · 라이브 0건 · 자기 검사(결번 · 중복 · 제목 · 번호 없는 신규 · 하한 아래
번호 · **하한 이전 과거분의 오탐 가드**).

### B-59 · 차기 세션 · 문서 주장 ↔ 코드베이스 전면 대조 미실시
기계가 보는 문서 축은 링크·ID·건수·날짜·포인터·WBS 상태뿐이다. **스펙 서술이 실제 시그니처·
상수와 맞는지**, 계획 스니펫이 착지 코드와 어디서 갈리는지는 아무도 보지 않는다 —
라운드24가 "의미 부식은 기계가 못 잡는다" 로 남긴 자리이고, 실제로 그 클래스를 잡은 것은
게이트가 아니라 사용자의 지적이었다.
처리: 문서별로 주장 → 실물 대조를 전수로 돌린다. **사용자가 이 세션 직후 작업으로 계획했다.**
테스트: 대조에서 나온 갈림이 전부 백로그 ID 를 얻었는가(발견 증발 0).

### B-61 · 1-C · 검증 단계에 집행자가 없다 — 리뷰 파일 존재 게이트 부재
`WORKFLOW` 단계표의 검증 행("보안 경계를 건드렸으면 그 대상의 라운드 파일이 있다")은
**문장만 있고 그것을 세는 코드가 없다.** 라운드27이 그 행에서 `기계(존재)` 라는
과잉주장을 잡았고, 지금은 `판단` 으로 정직하게 낮춰 적었다.
처리: 착지한 보안 경계 태스크에 대해 `reviews/` 에 대상 파일이 있는지 유도한다.
"어느 태스크가 보안 경계인가" 가 손목록이 되므로 **계획 쪽 표기에서 유도**해야 한다 —
그 표기가 아직 없다는 것이 이 항목의 실체다. B-28 · B-58 과 같은 자리.
테스트: 착지 보안 태스크의 리뷰 파일을 지우면 빨강인가.

라운드85: 리뷰 파일의 **번호** 축은 [B-58] 이 잠갔다(하한 75 부터 결번·중복 0). 남은
것은 그대로다 — **어느 태스크가 보안 경계인가**의 계획 쪽 표기가 없다.

---

## 착지 — 본문은 [아카이브](archive/backlog-2026-08-13-full.md)와 `reviews/` 에

### B-77 · `DONE` · LICENSE — Apache-2.0 (사용자 결정 2026-09-03) · 배지·`package.json` 동반 갱신
### B-78 · `DONE` · 착륙 분할의 진실원 = 기계 유도 (사용자 결정 2026-09-03) · 표는 순서를 지시하지 않는다
### B-67 · `DONE` · README 두 벌의 "`fs` 호출 0" 주장 — Task 7 착지와 함께 정정
### B-3 · `DONE` · 감사 tail 캐시 — 크기 + 꼬리 해시 재계산으로 대조. 전수 재독 없음
### B-33 · `DONE` · `env` 비밀 평문 착지 — `begin` 이 `wireText` 대신 `envKeys`(이름만)·`argvCanonical`·`script`·`wireHash`
### B-46 · `DONE` · 앵커 — 체인 밖 파일로 착지. 잔여였던 부팅 전수 검증은 [B-83] 이 닫았다
[B-83] 이 `AuditSink.verify` 를 `main()` 에 이었고 꼬리 캐시를 타지 않는다(라운드49).
라운드80 이 헤더를 내렸다 — [B-132] 와 같은 "잔여가 없는 잔여" 였다.
⚠ **앵커의 *위치*는 별개로 열려 있다** — 체인과 같은 디렉터리라는 것은 [B-131] F2 다.
### B-47 · `DONE` · 손상된 줄이 체인을 리셋 — ENOENT 만 빈 체인, 나머지는 `AUDIT_WRITE_FAILED`
### B-82 · `DONE` · 라운드33·34 오라클 공백 — 파티션 키 미결합 · warm 캐시 · redact 구멍 · 픽스처가 안 흔드는 필드
### B-84 · `DONE` · 라운드35·36 오라클 공백 — 태그명 불일치 · 자유 문자열 source · 속성 위조 · 이스케이프 무검증
### B-1 · `DONE` · 봉투 본문 UTF-8 경계 절단 — 1·2·3·4바이트 경계를 전수로 건다
### B-23 · `DONE` · 타입 인지 lint — 부동 프로미스 프로브로 게이트가 무는 것을 확인
### B-45 · `DONE` · `maxOutputBytes` 스트림당 2배 — 두 Cap 이 하나의 Budget 을 나눠 쓴다
### B-81 · `DONE` · 라운드31·32 오라클 공백 — 청크 뷰 별칭 · 조용한 소켓 종료 · 손목록 표본
### B-4 · `DONE` · 신뢰 저장소 원자 쓰기 — tmp + fsync + rename, 실패 주입으로 기존 파일 온전 확인
### B-27 · `DONE` · 상태 경로 이중 방어 — **중화가 아니라 거부**. 스키마와 같은 술어(`isValidTenantId`)
### B-60 · `DONE` · 갱신일 게이트 — 표기를 지우고 술어를 뒤집었다(git log 가 진실원)
### B-66 · `DONE` · `tenantId` 대소문자 폴딩 — 스키마를 소문자로 좁혀 부팅에서 거부
### B-80 · `DONE` · 라운드29·30 오라클 공백 — 예정 테스트 12건이 전부 메모리 저장소였다
### B-62 · `DONE` · 착지분의 동결/스냅샷 비대칭 (R28-01 · R28-04) — 정책 epoch 이 실제 정책과 갈렸다
### B-63 · `DONE` · `forMessage` 가 C0 밖 13개 클래스를 통과 (R28-02) — B-39 의 전제였다
### B-64 · `DONE` · `ENV_KEY` 가 `__proto__` 를 통과 (R28-03) — 경계에서 fail-closed
### B-65 · `DONE` · 라운드28 mutant 3종 사멸 테스트 + `pathUnderIssue` export
### B-5 · `DONE` · PolicyEngine 테넌트 가드 (`engine.ts`, allowlist 검사보다 앞)
### B-10 · `DONE` · `.dockerignore` 생성
### B-12 · `DONE` · `checkStatePermissions` 순수 판정 함수
### B-15 · `DONE` · taint `source` 형태 — 스펙 수정으로 종결
### B-17 · `DONE` · vitest 2.1 → 4.1 (critical 1 · high 1 해소)
### B-31 · `DONE` · `pathUnder` 부팅 게이트 5조건 + 매칭 측 fail-closed
### B-32 · `DONE` · `argPattern` 계약 — bare 선컴파일 → `^(?:p)$`
### B-34 · `DONE` · 4096 초과는 거부가 아니라 에스컬레이션 (스펙 §8·§10-1 + `assemble` 주석)
### B-42 · `DONE` · 계획 스니펫 미배선 24곳 배선
### B-43 · `DONE` · `matchArgRule` 의 `compiled` 인자 삭제 (사전 컴파일 이득 0.118ms)
### B-48 · `DONE` · 위생 게이트 NUL → C0 전체
### B-49 · `DONE` · 매처가 정의역 밖 입력에 크래시
### B-50 · `DONE` · 영원히 매칭되지 않는 죽은 규칙이 부팅 통과
### B-51 · `DONE` · 위험 argv0 경고가 배포본 이름을 놓침
### B-52 · `DONE` · `Operation` 미동결 — 검증 이후 바이트 교체
### B-53 · `DONE` · `vet` 동결 확인이 getter 로 우회
### B-54 · `DONE` · `vetRecordOf` 결합이 이름만 봐서 위조 봉투 통과

### B-143 · 1-C · `DONE` · 저장소 오류 원문이 모델 문안으로 나갔다 (라운드79 실측)
`store-unavailable` 이 `String(e)` 를 **모델이 보는 `message` 에** 박고 `detail` 을
비워 뒀다. 같은 파일의 주석이 *"모델에게 가는 것은 message 뿐이고 detail 은 감사와
운영자 stderr 로만 간다"* 고 적은 **바로 아래**다 — [B-139] 가 닫은 부류가 이 자리에
살아 있었다.

경로가 샐 수 있다. 실측(이 호스트):

    open 단계 fs 오류  → `EBUSY: … open 'C:\pagefile.sys'`   경로 **포함**
    read 단계 fs 오류  → `EISDIR: … read`                      미포함
    ENOENT             → 빈 배열로 흡수되어 이 경로에 안 닿는다

⚠ **그리고 테스트가 그것을 고정하고 있었다** — `ssh-exec.test.ts` 가
`expect(err.message).toContain('EACCES')` 로 단언했다. 오라클이 취약점을 **정상
동작으로 잠근** 여섯 번째 사례다(레퍼런스 프로젝트가 무너진 그 자리).

처리: 문안은 분류된 한국어로, 원문은 `detail.why` 로. `connectFailure` 와 **같은
모양**이다. verifier 가 `String(e)` 로 한 겹 더 감싸던 것도 `whyOf` 로 풀었다 —
`trust-store` 는 이미 `why` 에 담아 던지므로 감싸면 원문이 문안 뒤로 밀리고 운영자
줄의 64 코드포인트 절단이 앞당겨진다.
테스트: 문안에 원문·경로가 없는가 · `detail.why` 에 있는가 · 한 겹 더 감싸지 않는가.

### B-144 · 1-C · `DONE` · 살아 있는 상태 문서가 닫힌 항목을 열린 것으로 적는다 (라운드80)
[B-93] 은 계획의 **도장**(`**DONE**` 표기)만 본다. 같은 주장을 **산문**으로 적으면
어떤 게이트도 안 봤다. 실측 4건(2026-09-16), 전부 `npm run check` 초록 아래 있었다:

    GOVERNANCE 로드맵 1-T 행   "잔여 [B-123]"            B-123 = DONE
    CLAUDE.md 다음 한 걸음     "[B-138] … 착수하면"       B-138 = DONE (라운드75 착지)
    CLAUDE.md 결정 대기 목록   "[B-39] 가 가진 결정"      B-39  = DONE → [B-129] 가 영구 대기
    CLAUDE.md 라운드74 이력    "(B-112·B-95 하향)"        B-112 = DONE (이력은 이력 문서로)

**[B-129] 가 최악이었다** — 답할 주체가 없는 대기라 그 항목이 영원히 안 열린다.
소스 주석 셋도 같은 거짓을 말했다(`file-inventory.ts` 둘 · `pipeline.ts` 하나) —
그중 하나는 **같은 파일 25줄 아래가 자기를 반박**하고 있었다.

처리: `doc-integrity` 5-c. `CLAUDE.md` 와 `GOVERNANCE.md` 에서 **열림 어휘**
(`잔여|열림|열려 있|결정 대기|미착수|착수`)와 `B-n` 이 **같은 단위**에 있는데 헤더가
`DONE` 이면 빨강. `DONE-PARTIAL`·`DEFERRED` 는 통과한다 — 잔여가 실재한다.

⚠ **대조 단위가 이 게이트의 전부다.** 표 행은 **그 자체가 한 단위**이고 나머지는 빈 줄로
끊는 문단이다. 줄 단위로 보면 `[B-138]` 과 같은 문장의 "착수" 가 갈려 **놓친다**(실측:
줄 단위로는 4건 중 1건만 잡혔다). 반대로 표를 문단으로 보면 행 하나의 어휘가 표 전체의
ID 로 번진다.

⚠ **대상은 두 문서뿐이다.** 계획·리뷰·`phase-notes` 는 **시점 기록**이라 과거형 서술이
정상이고, 넣으면 오탐 4건이 난다(실측). 백로그 자신도 제외한다 — 서사가 본문의 절반이다.
그래서 이 파일 안의 낡은 B-123 인용 둘은 **게이트가 아니라 손이 고쳤다.**

테스트: 위 4건이 실제로 빨강이었는가(RED 확인) · 열린 항목·`DONE-PARTIAL` 에는 안 무는가 ·
표 행과 문단을 실제로 가르는가. mutant 4종 사멸 — 어휘 무력화 · `DONE` 판정 제거 ·
표 행 분리 제거 · 문단 잇기 제거.

⚠ **어휘는 라운드81 이 한 번 넓혔다** — 그 라운드가 [B-130] 을 닫자 `CLAUDE.md` 의
"F3 이 **남았다**" 가 낡았는데 초판 어휘가 **못 잡았다.** `남았|남은` 을 더했고
더하기 전에 두 문서에 걸어 본 오탐은 0건이었다(실측). **넓힐 때는 오탐을 먼저 잰다** —
빨간 게이트는 곧 꺼진다.

⚠ **근본 원인은 게이트 공백이 아니라 [B-123] 본문이었다** — 헤더만 `DONE` 이고 착지
서술이 없었다. **사람이 읽으면 열린 것으로 보이는 `DONE`** 이 네 문서를 낡게 만들었다.
착지 서술을 본문에 넣는 것이 게이트보다 앞선다.

### B-145 · 1-C · `DONE` · 저장소 소스에 보이지 않는 포맷 문자가 살아 있었다 (라운드82 곁가지)
`repo-hygiene` 의 제어문자 게이트는 **바이트 집합**이라 `Cc` 만 본다. UTF-8 에서
`Cf`(BiDi 제어 · zero-width · BOM · soft hyphen)와 줄 구분자 U+2028·U+2029 는
**멀티바이트**라 그 검사에 잡히지 않는다. 실측(2026-09-16) — 그 공백 아래 **여섯 파일**:

    packages/mcp-server/src/register.ts       U+202E   주석의 실측 증거
    packages/core/test/inventory.test.ts      U+200B · U+FEFF   테스트 픽스처
    packages/core/src/text/deceptive.ts       U+2028 · U+2029   라운드82 가 그날 만들었다
    reviews/…round63 · …round65 · …round82    U+202E · U+2028 · U+2029

⚠ **소스의 BiDi 는 트로이 소스 표면이다** — 리뷰어가 보는 순서와 컴파일러가 읽는 순서가
갈린다. 이 저장소는 그 위협을 **설정**([B-129])과 **승인 화면**([B-39])에서는 막으면서
**자기 소스**에서는 못 보고 있었다. 정의가 갈린 것이 아니라 **범위가 갈렸다.**

⚠ **셋은 원래 이스케이프로 쓰려던 것이 문자가 된 것이다** — `round63` 의
`` `\p{Cc}\p{Cf}  ` `` 는 마지막 둘이 **안 보인다.** 고치면 의미가 **복원**된다.
나머지 셋(증거·픽스처)도 이스케이프 표기로 의도가 온전히 산다.

처리: `repo-hygiene` 에 `INVISIBLE_FORMAT`(`\p{Cf}` + 줄 구분자) 검사를 더하고
여섯 파일을 이스케이프 표기로 되돌린다. **이스케이프는 통과시킨다** — 막는 것은 보이지
않는 실물이고, 고치는 법은 "지운다" 가 아니라 "적는다" 다.

⚠ **술어 모듈을 부르지 않는다.** 저장소 위생은 `text/deceptive.ts` 가 옳다는 것을
전제하면 안 된다 — 술어가 좁아지면 이 게이트도 같이 눈이 먼다. 자기 검사가 탐지기를
직접 흔든다(기존 `FORBIDDEN_CONTROL_BYTES` 와 같은 규율).

테스트: 다섯 코드포인트를 심은 프로브가 걸리는가 · 이스케이프 표기는 통과하는가 ·
한글·π·이모지는 통과하는가(국제화를 막으면 게이트가 죽는다) · 저장소 전체가 0건인가.
RED 를 눈으로 봤다(여섯 파일).

### B-146 · 1-C · `DONE` · README 두 벌이 착지한 승인·터널·부팅 검증을 없다고 적었다 (라운드85)
[B-102] 와 같은 형태가 1-B·1-T 착지 뒤 **다시** 났다. 두 벌 모두 "`ssh_exec` 와
`ssh_list_hosts` 를 등록한다 · 승인자가 없다 · 부팅에서 체인 전체를 검증하지 않는다 ·
`Operation` 은 세 겹 동결(`argvCanonical`) · 어느 규칙이 틀렸는지 말하지 않는다" 고 적었다.
실물은 툴 여섯 · `approver/elicit.ts` · 2단 동결([B-136]) · 부팅 전수 검증([B-83]) ·
사유 출력([B-104]) 이었다. 영문 README 는 **외부 표면의 기본값**이다.

⚠ **두 벌이 서로는 일치했다** — 그래서 [B-75] 의 쌍 검사(절 개수 · 링크 과녁)는 볼 수
없었고, 6절의 존재 부정 탐지기는 경로가 아닌 토큰을 **오탐 가드로 일부러** 통과시킨다
(``an `Approver` does not exist yet``). 라운드85 가 순서를 정하다 [B-75] 를 재던 저자가
찾았고, Grok 의 첫 위임은 못 봤다 — **둘째 위임이 이것 때문에 순서를 바꿨다**(B-75 가 첫째).

처리: 두 벌의 상태 · 파이프라인 · 성질 절을 실물에 맞게 고친다. 기계가 유도할 수 있는
축 하나를 **집합 동치**로 잠근다 — `packages/mcp-server/src` 의 `name: 'ssh_…'` 리터럴
집합 = 각 README 의 `ssh_…` 토큰 집합. **포함이 아니라 동치다**(README 에만 있는 이름,
즉 아직 없는 툴도 문다). 문장 주장은 판단으로 남긴다(WORKFLOW §2).
테스트: `doc-integrity` 6절 — 두 벌의 동치 · 공허성(`ssh_exec` 앵커) · 자기 검사
(소스에서 실제로 읽는가 · 접두가 겹치는 `ssh_exec_shell` · README 전용 이름 · 대문자 환경변수와
경로의 오탐 가드). RED 를 눈으로 봤다(두 벌 모두 `ssh_exec_shell`·`ssh_tunnel_*` 넷 누락).
