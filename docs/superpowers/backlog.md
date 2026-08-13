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

### B-13 · GOVERNANCE · 치명 반박 절차가 약하다
Claude 가 자기 구현에 대한 치명 지적을 스스로 반박하고 스스로 닫는 것을 막지 못한다(4역 겸직).

---

## 착지 — 본문은 [아카이브](archive/backlog-2026-08-13-full.md)와 `reviews/` 에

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
