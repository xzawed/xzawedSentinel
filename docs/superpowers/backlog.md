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

### B-4 · Task 7 · 신뢰 저장소 원자 쓰기
`put` 이 전체 JSON 을 읽어 다시 쓴다. 쓰는 중 죽으면 **등록된 키가 통째로 사라진다.**
처리: tmp 파일 + `renameSync`(같은 디렉터리) + 생성 후 `chmodSync(0o600)`. 락은 넣지 않는다(CLI 단일 실행).
테스트: 쓰기 중 예외 주입 → 기존 파일이 온전한가.

### B-27 · Task 7 · Task 9 · 상태 파일 경로를 만드는 쪽도 방어
스키마가 `tenantId` 문법을 막지만 **스키마 하나에 기대지 않는다**(스펙 §6-3).
처리: `path.basename(tenantId)` + `path.relative` 로 디렉터리 포함 확인. 문자열 `startsWith` 는 형제 디렉터리에 뚫린다.
테스트: `../evil` · `foo/../../etc/passwd` 가 상태 디렉터리를 벗어나지 못한다.

### B-66 · Task 7 · Task 9 · `tenantId` 대소문자 폴딩이 상태 파일을 공유시킨다
`TENANT_ID` 는 `Acme` 와 `acme` 를 둘 다 받는데 대소문자 무시 파일시스템(Windows · 기본 macOS)에서
둘이 같은 `trust/*.json` · `audit/*.jsonl` 을 쓴다. 스키마 주석이 없애준다고 말하는 것은 NFC/NFD 충돌이지
대소문자가 아니다 — 주석은 정확하고, 이 축이 그냥 비어 있다.
처리: 상태 경로를 만드는 쪽에서 소문자 정규형을 쓰거나 스키마를 소문자로 좁힌다. B-27 과 같은 자리에서 함께 결정한다.
테스트: `Acme` 와 `acme` 가 서로의 신뢰 항목을 읽지 못한다.

### B-67 · Task 7 · README 두 벌이 "`fs` 호출 0" 을 주장한다
`README.md`("there is no `fs` call anywhere in the source") 와 `README.ko.md`("소스 전체에 `fs` 호출이
한 줄도 없다") 는 오늘 참이지만 `trust-store.ts` 가 착지하는 순간 **둘 다 거짓**이 된다.
`doc-integrity` 의 README 쌍 검사는 절 개수와 링크 과녁만 보므로 이 주장은 아무도 세지 않는다.
처리: Task 7 마감에 영문·한국어 두 벌 갱신을 넣는다.
테스트: 없다 — 이것이 B-75 가 여는 자리다.

---

## Task 8 — SSH exec 어댑터

### B-1 · Task 8 · 봉투 본문 UTF-8 경계 절단
바이트 `subarray` 가 멀티바이트 문자를 반으로 자르고 `toString('utf8')` 이 U+FFFD 를 만든다.
`bytesReturned` 숫자는 맞아서 길이만 보는 테스트는 못 잡는다.
처리: 절단된 경우에만 코드포인트 경계까지 후퇴. 버린 바이트는 `truncated: true` 에 이미 포함된다.
테스트: 3바이트 문자가 상한에 걸치게 하고 **U+FFFD 개수 0** 을 단언.

### B-45 · Task 8 · `maxOutputBytes` 가 스트림당 적용돼 총 예산이 2배
`new Cap(opts.maxBytes)` 를 stdout·stderr 에 하나씩 주면 설정 102,400 이 실제 204,800 이 된다.
처리: 두 `Cap` 이 하나의 `Budget` 을 나눠 쓴다.
테스트: 두 스트림 합 ≤ `maxBytes` **그리고** 160 이 아님(각 스트림만 보는 테스트는 초판도 초록).

### B-23 · Task 8 · lint 에 타입 인지 룰이 없다
`recommendedTypeChecked` 가 아니라 부동 프로미스를 못 잡는다. Task 8 이 전부 비동기 콜백이다.
처리: 착수 시 `recommendedTypeChecked` + `parserOptions.projectService` 로 올린다.

---

## Task 9 — 감사 해시 체인

### B-3 · Task 9 · read-all + append
매 이벤트마다 전체를 읽어 O(n²). `audit.begin` 은 **실행 전 경로**라 지연이 곧 거부로 증폭된다.
`appendFileSync` 의 `mode` 는 파일 생성 시에만 적용된다.
처리: tail 캐시(프로세스 1회 verify 후 `{hash,seq}` 유지) + 생성 시 명시적 `chmodSync`.
단일 writer 가정은 스펙 §9-15 에 기록됨. 다중 writer 는 1-C.

### B-47 · Task 9 · 손상된 한 줄이 전 이력을 지우고 체인을 조용히 리셋
`read()` 의 전방위 `catch { return [] }` → `prevHash = GENESIS` → 같은 파일에 새 체인을 이어붙인다.
`verifyChain` 은 깨지는데 서버는 "정상 감사 중" 으로 돈다 — **무결성 fail-open.**
처리: `ENOENT` 만 빈 체인. 손상·권한 오류는 `AUDIT_WRITE_FAILED` 로 **begin 을 거부**.

### B-46 · Task 9 · Task 12 · `verifyChain` 미호출 + 앵커 부재
제품 코드 호출 0건(전부 테스트). 그리고 연결만으로는 **꼬리 절단·파일 통째 삭제**를 못 잡는다 —
남은 것끼리는 완벽히 일관되기 때문이다.
처리: 부팅 시 1회 verify(tail 캐시가 겸함) + 마지막 `{seq,hash}` 를 체인 밖 앵커로 대조.

### B-33 · Task 9 · Task 11 · `env` 비밀이 평문으로 착지 — `OPEN`
`wire.text` 가 `PGPASSWORD='hunter2' …` 를 담고 **싱크가 셋**이다 — 감사(T9) · 승인 화면(T11) · taint(T11).
`redact()` 는 객체 키를 보므로 `wireText` 문자열 **안**에 닿지 못한다. `env` 는 모델이 채운다.
`taint.recent(3)` 이 다음 요청 화면에 다시 실어 **요청 경계를 넘어 지속**한다.
처리 방향: `argvCanonical` + `envKeys`(값 없이) + `wireHash`. 불변조건 8은 `wireHash` 로 유지.
테스트: `env` 에 넣은 값이 로그·화면 전체에 **0회**.

---

## Task 10 · Task 11 — 봉투 · 파이프라인

### B-2 · Task 10 · Task 11 · 봉투 nonce 고갈이 bare `Error` + execute 이후 감사 누락
코드 없는 예외는 `SentinelError` 매핑과 `securityEvent(e.code)` 를 깬다.
그리고 `adapter.exec` 이 던지면 감사에 `begin` 만 남는다 — 호스트키 미등록·연결 실패는 **기대 경로**다.
처리: `SentinelError('INTERNAL')`(유니온에 추가 필요) + 파이프라인 6~8 전체를 try 로 감싸 실패 경로에도 `end`.

### B-29 · Task 11 · 패키지 매니페스트가 없는 엔트리를 주장
`exports` 가 `./dist/index.js` 를 가리키는데 `src/index.ts` 가 없다 → `ERR_MODULE_NOT_FOUND`.
처리: `index.ts` 를 만들 때 스펙 §10-1 export 표면 규칙(`vet` 비export)도 함께 건다.

### B-35 · Task 11 · Task 12 · MCP 응답 변환 지점
`structuredContent`·`isError`·`outputSchema` 를 만드는 코드가 없다. 스펙도 §6-5 12필드 vs §7-1 5필드로 갈린다.
처리: `toMcpResult()`·`errorToMcpResult()`. `exit ≠ 0` 은 `isError:false`(정상 결과), `timedOut` 만 true.

### B-38 · Task 11 · `hosts.list()` 가 `identityFile` 을 반환
키 경로가 모델 컨텍스트로 나간다. 처리: `auth` 를 빼거나 `{kind:'key'}` 만 남긴다.

### B-39 · Task 11 · 승인 화면 위생 규칙 부재
원격 출력·모델 인자가 개행·ANSI·마크업으로 **마지막 게이트를 위조**할 수 있다.
처리: `forMessage` 와 `repo-hygiene` 의 C0 집합이 이미 같은 위협을 본다 — **정의를 세 군데로 갈라놓지 말 것.**
B-33 과 같은 자리다.

---

## Task 12 — MCP 서버 배선

### B-24 · Task 12 · `timeoutMs` 상한 없음
32비트를 넘기면 Node `setTimeout` 이 즉시 발화해 **모든 명령이 1ms 타임아웃**이 된다(정반대 동작).
처리: `.min(1_000).max(1_740_000)`. 상한은 클라이언트 idle − 60초.

### B-36 · Task 12 · `env` 접두가 원격 프로세스 목록에 노출
debian dash 에서 재현. bash 는 exec 최적화로 사라진다 — 셸 의존이다.
코드는 안 고친다(SSH `env` 채널은 `AcceptEnv` 의존이라 §4-3 이 기각). 처리: **툴 `description` 본문**에 경고.

### B-37 · Task 12 · 설정 오류 메시지가 값을 되싣고 길이 상한이 없다
제어열이 이스케이프 없이 통과하고 100,000자 `issue` 를 만들 수 있다.
처리: `forMessage`(코드포인트 절단 + `JSON.stringify`)를 설정 오류 경로에도 쓴다.

### B-7 · Task 12 · `register.ts` ↔ `tools/*` 순환 import
증상이 `undefined` 참조라 원인 추적이 어렵다. 처리: `ToolDef` 를 `tool-types.ts` 로 선제 분리.

### B-11 · Task 12 · 부팅 경로 스모크 테스트 없음
`riskyArgv0Warnings` 출력과 설정 실패 `exit(1)` 이 서술에만 있다. 둘 다 fail-closed 라 회귀하면 조용히 열린다.

### B-19 · Task 12 · stdout 룰이 일부만 막는다
`no-restricted-properties` 는 `fs.writeSync(1,…)`·동적 접근을 놓친다.
처리: 서버 stdout 을 캡처해 **프로토콜 프레임 외 0바이트**를 단언하는 스모크.

### B-41 · Task 12 · C1 구조 가드 열거 범위가 `packages/core` 고정
`packages/mcp-server/` 가 생기면 그 안의 제2 해석기가 **파일 열거 단계에서** 안 보인다.
처리: 워크스페이스 전체로 확장(전수 열거 원칙).

### B-68 · Task 12 · MCP SDK 패키지명이 실존하는지 확인된 적이 없다
스펙 확정 결정 D10 과 계획이 `@modelcontextprotocol/server@2.0.0` 을 못 박고 Step 2 가 그 이름으로
`npm install` 을 지시하는데, 그 이름이 실제 배포 패키지인지 잰 적이 없다.
처리: 착수 전에 실측한다. 다르면 스펙 §2 확정 결정표까지 정정이 올라간다.

### B-69 · Task 12 · CLI `bin` · 배포 형태 · CHANGELOG 가 미정
계획이 호스트키 등록의 **유일한** 경로로 `sentinel-ssh trust add` 를 못 박고 오류 메시지도 그 명령을
안내하는데, 그것을 실행 가능하게 만드는 `bin` 엔트리 명세가 어디에도 없다(루트·core 둘 다 `private`).
npm 배포인지 npx 인지 로컬 링크인지, 버전·태그·CHANGELOG 절차가 통째로 빈칸이다.
처리: Task 12 매니페스트를 쓸 때 함께 정한다.

### B-70 · Task 12 · 운영자 설치·설정 가이드가 없다
A1 이 손에 쥐는 것은 "Claude Code 에 붙여 `ssh_exec df -h` 가 돌아온다" 인데, `~/.sentinel-ssh/config.json`
예시 한 벌도, MCP 클라이언트 등록 방법도, `trust add` 로 첫 호스트를 등록하는 절차도 저장소에 없다.
스펙 §6-2 의 스키마는 설계 근거이지 운영자가 베낄 수 있는 문서가 아니다.

---

## Task 13 — Docker 통합 테스트

### B-18 · Task 13 · 유닛은 셸이 무엇을 복원하는지 증명하지 못한다
`shellSplit` 은 저자가 쓴 셸 모델이다. dash·bash·ash 가 다르면 전부 초록인 채로 틀린다.
**T1 이 닫는 유일한 항목**이며 반드시 포함할 것: `cwd` 부재 + 최상위 `||` 일 때 **본문 0회 실행** ·
원격 프로필에 `CDPATH` 가 설정된 상태의 상대 `cwd`.

### B-21 · Task 13 · `CDPATH` 매트릭스를 하네스에 넣는다
`CDPATH= ` 접두로 고쳤으나 **실제로 `CDPATH` 가 설정된 sshd** 에 대고 확인한 적이 없다.
확인할 것: 상대 `cwd` 가 새지 않는가 · `cd` 의 stdout 이 봉투 본문에 섞이지 않는가.

### B-8 · Task 13 · T5 에 "다른 키 타입 협상" 케이스 없음
판정은 옳지만 "키가 바뀜" 과 "타입이 다름" 이 같은 메시지로 나온다.

### B-9 · Task 13 · T1 코퍼스 공백
NFC/NFD 파일명 · 4096 경계(4095/4096/4097) · 빈 문자열 · `AcceptEnv` 유무 매트릭스.

### B-20 · Task 13 · `.dockerignore` 가 `packages/` 를 제외
sshd 픽스처엔 옳지만 나중에 앱 이미지를 같은 컨텍스트로 빌드하면 조용히 깨진다. 주석을 남긴다.

### B-22 · Task 13 · `tsconfig.test.json` 이 `test/` 를 안 덮는다
`include` 가 `packages/*/test/**` 뿐이라 `test/integration`·`test/docker` 가 어느 tsconfig 에도 없다.

### B-25 · Task 13 · 픽스처 개인키가 `.gitignore` 에 없다
착수 **전에** `test/docker/test_key` 를 넣는다. 커밋 명령이 전부 `git add -A` 다.

### B-56 · Task 13 · `engines.node` 가 실제 하한보다 낮다
루트가 `>=20` 이라고 적지만 vitest 가 끌어오는 **vite 8 이 `^20.19.0 || >=22.12.0`** 을
요구한다(실측). 20.0~20.18 로 클론하면 `npm run check` 가 지원 범위 밖에서 돌고,
`engine-strict` 가 없어 EXIT=0 이라 **조용히 통과한다.**
처리: `engines.node` 를 `>=20.19` 로 올린다. Node 버전 축을 다루는 하네스 태스크가 여기다.
테스트: Node 20.18 에서 EBADENGINE 이 뜨는가 — CI 매트릭스(B-30)와 같이 본다.

### B-71 · Task 13 · 픽스처 SSH 키쌍을 **누가 언제 만드는지**가 없다
Dockerfile 이 `COPY test_key.pub` 을 하고 하네스가 개인키로 로그인해야 하는데, 그 키쌍의 생성 단계가
계획·백로그 어디에도 없다. B-25 는 `test/docker/test_key` 를 `.gitignore` 에 넣으라고만 하므로
**새 클론과 CI 에는 키가 아예 없는 상태**가 되고 통합 테스트가 첫 실행부터 못 돈다.
처리: 하네스가 없으면 만들게 하거나(멱등) 별도 setup 스크립트를 둔다.
테스트: 키 파일을 지우고 `npm run test:integration` 이 도는가.

### B-72 · Task 11 · Task 12 · 계획의 File Structure 트리가 선언 산출물을 빠뜨린다
트리에 Task 11 이 `**Files:**` 로 선언한 `packages/core/src/index.ts`, Task 12 의
`packages/mcp-server/test/register.test.ts`, B-7 이 요구하는 `tool-types.ts` 가 없다.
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

### B-16 · 1-C · 백로그 기계 게이트
**부분 착지**: `doc-integrity.test.ts` 가 결번·중복과 소유↔포인터 양방향을 본다.
남은 것: "`PLANNED` 인데 소유 태스크가 이미 커밋됨" 판정. **자동으로 닫지 말고 사람에게 물어야** 한다(B-55).

### B-28 · 1-C · 리뷰 파일 존재 게이트
**부분 완화**: `/grok-round` §2 가 위임 **전에** 껍데기를 요구한다 — 파일명이 라운드 번호의 원본이 된다.
남은 것: 전수 검사(라운드 N 까지 갭 없음).

### B-55 · 1-C · 포인터가 틀린 태스크를 가리킴
그 태스크가 닫힐 때 항목도 닫힌 것처럼 보인다. **부분 착지**: `doc-integrity` 가 양방향 검사.

### B-30 · 1-C · CI 없음
`.github/` 부재. 모든 불변조건의 집행자가 `npm run check` 를 치는 사람이다.

### B-14 · `DEFERRED` · 1-C · 인시던트 런북 부재
호스트키 불일치 시 운영자가 무엇을 해야 하는지가 어디에도 없다.

### B-40 · C단계 전송 툴 · `transfer.remoteRoots` 가 부팅 게이트를 안 탄다
같은 문자열 `/srv/app/../..` 가 `pathUnder` 는 `CONFIG_INVALID`, `remoteRoots` 는 통과.
B-31 이 세운 "규칙과 인자가 같은 계약" 이 두 번째 표면에 적용되지 않았다.

### B-73 · 1-C · 커버리지를 한 번도 재지 않았다
`package.json` 에 coverage 스크립트도 `@vitest/coverage-*` 프로바이더도 없고 `vitest.config.ts` 에
coverage 설정이 없다. 3축 감사가 "커버리지 1회면 몇 초에 나왔을 `canonicalJson` 의 `.filter` 구멍을
mutant 45개로 찾았다" 고 적었는데 항목이 되지 못했다. Task 7~13 이 코드량을 3배로 만들기 전에 붙이는 것이 싸다.

### B-74 · 1-C · `npm audit` 과 의존 상향에 집행자가 없다
`HANDOFF` 가 "의존 상향은 별도 커밋으로만" · "vitest 를 내리면 critical 1건이 되살아난다" 고 적지만
둘 다 사람 기억으로 집행된다 — `npm run check` 에 audit 단계가 없고 dependabot/renovate 설정도 없다.
Task 8(ssh2) · Task 12(MCP SDK)가 의존을 둘 더 들이므로 그 전에 축을 세우는 것이 맞다.

### B-75 · 1-C · README 쌍의 **내용** 동기에 게이트가 없다
`doc-integrity` 의 README 쌍 검사는 `## ` 절 개수와 상대링크 과녁 집합만 본다. 두 벌의 **주장**이
갈리거나 한쪽만 갱신돼도 초록이다(B-67 이 그 첫 사례다). 번역 동기화는 지금 전적으로 판단이고,
그 사실이 `WORKFLOW` 집행 주체 표에도 적혀 있지 않다.

### B-76 · 1-C · 취약점 신고 경로가 없다
보안 도구인데 `SECURITY.md` 도 `.github/` 도 없고 README 문서 표에도 신고 경로 행이 없다.
불변조건을 열 개 세운 프로젝트가 "이걸 뚫었을 때 어디로 알리나" 에 답을 갖고 있지 않다.
B-14(인시던트 런북)는 운영자용이라 이 자리를 덮지 않는다.

### B-77 · 사용자결정 · LICENSE 가 없다 — 배지가 `license-none`
저장소 루트에 LICENSE 파일이 없고 README 배지가 그 사실을 광고한다. 의존(zod · ssh2 · MCP SDK)을 싣고
공개 저장소에 올라가 있는 상태라 라이선스 선택은 제품 결정권자 몫이다.

### B-78 · 사용자결정 · 착륙 분할 A0/A1/A2 가 기계 유도와 다른 다음 걸음을 지시한다
계획의 착륙 분할표는 A0 에 "1~6, 9(메모리 싱크), 11(가짜 어댑터)" 를 넣어 9·11 을 7 보다 먼저 요구하는데,
`wbs-status.test.ts` 의 유도는 "착지하지 않은 최소 번호" 라 7 을 가리킨다. **두 문서가 다음 걸음을 다르게
말한다.** 라운드19 PG-2 가 A0 의 의존 성립 불가를 이미 지적했다. 어느 쪽이 진실원인지 정해야 한다.
처리 후보: 분할표를 유도에 맞춰 고치거나, 유도기가 분할을 읽게 한다.

### B-79 · 차기 세션 · 리뷰 발견 ↔ 백로그 대조가 전수로 돌지 않았다
라운드19 RV-4 가 "교차검증 확정 32건 중 13건은 ID·본문·백로그 어디에도 없다" 고 판정했고, 라운드28이
그 중 넷(SEC-1 · SEC-4 · SEC-5 · SEC-8)을 실물에서 되찾았다. B-59 는 '문서 주장 ↔ 코드' 축이고 이것은
'리뷰 발견 ↔ 백로그' 축이라 **아무도 소유하지 않는다.**
처리: 라운드19 부록 62행 표를 전수로 대조해 미등재분에 ID 를 준다.
테스트: 대조에서 나온 갈림이 전부 백로그 ID 를 얻었는가(발견 증발 0).

### B-13 · GOVERNANCE · 치명 반박 절차가 약하다
Claude 가 자기 구현에 대한 치명 지적을 스스로 반박하고 스스로 닫는 것을 막지 못한다(4역 겸직).

### B-57 · 1-C · eslint 무시 목록과 `.gitignore` 가 손으로 따로 유지된다
`.gitignore` 는 `scratchpad/` 를 무시하는데 `eslint.config.js` 의 `ignores` 에는 없다.
**실측**: 그 디렉터리에 스크립트 2개가 생기자 `git status` 는 깨끗한 채 `npm run check` 가
102 errors 로 죽었다(라운드26). 방향은 fail-closed 라 위험하지는 않으나, 저장소의 **유일한
집행자**가 git 이 보지도 않는 파일에 걸린다.
처리: eslint 가 `.gitignore` 를 읽게 한다(`includeIgnoreFile`). 두 목록을 손으로 맞추지 않는다.
테스트: gitignore 된 디렉터리에 lint 위반 파일을 넣어도 `npm run check` 가 초록인가.

### B-58 · 1-C · 리뷰 파일명이 라운드 번호의 전수 집합을 만들지 못한다
파일명에서 번호가 뽑히는 것은 21개 중 9개(중복 포함, 고유 8개)다 — `rounds-8-13` ·
`multiagent-5axis` · `root-cause` 등 12개가 번호 없이 산다.
B-28 의 "라운드 N 까지 갭 없음" 은 과거분 별칭표 없이는 구현 불가이고 **그 별칭표가 손목록이다.**
처리: 명명 규약을 지금부터 잠그고 **신규분만** 전수 대상으로 삼는다. 과거분 별칭표는 만들지 않는다.
테스트: 규약 도입 시점 이후 생성된 리뷰 파일에서 번호 결번이 0인가.

### B-59 · 차기 세션 · 문서 주장 ↔ 코드베이스 전면 대조 미실시
기계가 보는 문서 축은 링크·ID·건수·날짜·포인터·WBS 상태뿐이다. **스펙 서술이 실제 시그니처·
상수와 맞는지**, 계획 스니펫이 착지 코드와 어디서 갈리는지는 아무도 보지 않는다 —
라운드24가 "의미 부식은 기계가 못 잡는다" 로 남긴 자리이고, 실제로 그 클래스를 잡은 것은
게이트가 아니라 사용자의 지적이었다.
처리: 문서별로 주장 → 실물 대조를 전수로 돌린다. **사용자가 이 세션 직후 작업으로 계획했다.**
테스트: 대조에서 나온 갈림이 전부 백로그 ID 를 얻었는가(발견 증발 0).

### B-60 · 1-C · `최종 갱신` 날짜 게이트가 커밋 전에는 반드시 빨강이다
게이트는 표기 날짜 = 그 파일의 마지막 커밋 날짜를 요구하는데, 커밋 전에는 마지막 커밋이
아직 어제다. 그 파일을 그날 처음 고치면 `npm run check` 가 **구조적으로** 빨강이 되고,
"check 없이 커밋하지 않는다" 와 정면으로 부딪친다(라운드26에서 GOVERNANCE 로 실측).
근본은 같은 클래스다 — **git 이 이미 아는 사실을 문서에 손으로 적고 있다.**
처리: 표기를 지우고 게이트를 `git log` 유도로 바꾼다. 단 지금 그 표기를 가진 살아 있는
문서가 GOVERNANCE 하나뿐이라, 지우면 게이트의 공허성 단언이 깨진다 — 둘을 같이 고친다.
테스트: 표기를 가진 문서가 0개여도 게이트가 공허하게 초록이 되지 않는가.

### B-61 · 1-C · 검증 단계에 집행자가 없다 — 리뷰 파일 존재 게이트 부재
`WORKFLOW` 단계표의 검증 행("보안 경계를 건드렸으면 그 대상의 라운드 파일이 있다")은
**문장만 있고 그것을 세는 코드가 없다.** 라운드27이 그 행에서 `기계(존재)` 라는
과잉주장을 잡았고, 지금은 `판단` 으로 정직하게 낮춰 적었다.
처리: 착지한 보안 경계 태스크에 대해 `reviews/` 에 대상 파일이 있는지 유도한다.
"어느 태스크가 보안 경계인가" 가 손목록이 되므로 **계획 쪽 표기에서 유도**해야 한다 —
그 표기가 아직 없다는 것이 이 항목의 실체다. B-28 · B-58 과 같은 자리.
테스트: 착지 보안 태스크의 리뷰 파일을 지우면 빨강인가.

---

## 착지 — 본문은 [아카이브](archive/backlog-2026-08-13-full.md)와 `reviews/` 에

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
