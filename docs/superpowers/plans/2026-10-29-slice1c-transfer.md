# 1-C 전송(SFTP) 실행계획

> ⚠ **전부 착지했다 — 실물이 진실원이다.** 빈 체크박스는 미착수가 아니다. 계획이 적은 이웃 코드의 모습도 그때의 것이다 —
> 승인 화면은 이제 요청의 값을 자르지 않고, 다 실리지 않으면 묻지 않는다(`approver/display.ts` 의 `fitsScreen`).

> **에이전트 작업자에게:** 필수 하위 스킬 — `superpowers:subagent-driven-development`(권장) 또는
> `superpowers:executing-plans` 로 태스크 단위로 구현한다. 단계는 체크박스(`- [ ]`)다.

**목표** `ssh_upload` · `ssh_download` 로 파일 **하나**를 `transfer.localRoot` 와 `transfer.remoteRoots` 사이에서
옮긴다 — 항상 사람 승인 · `transfer.begin` 뒤에만 원격 · 설정 디렉터리와 `identityFile` 은 승인으로도 못 여는 천장.

**아키텍처** `core` 에 전송 전용 경로를 둔다. 순서를 소유하는 `runTransfer`(`transfer/run.ts`), 로컬 판정과
한 번 읽기·새 파일 만들기(`transfer/local.ts` — 파일시스템 주입), append 뒤에만 발급하는 일회용 표
(`transfer/ticket.ts`), 원격만 하는 SFTP 어댑터(`ssh/sftp.ts`). 연결은 터널 커넥터에서 꺼낸 `connectReady`
(`ssh/connect.ts`)를 터널과 같이 쓴다. MCP 쪽은 새 `PolicyMeta` 모드 `transfer` 와 전용 승인 화면을 붙인다.
`pipeline` · `Intent` · `Operation` · grant 는 건드리지 않는다(설계 §5).

**기술** TypeScript · Node `^20.19.0 || >=22.12.0` · `ssh2` `^1.17.0` · zod · vitest(`unit` · `integration`).
**새 의존성은 없다** — 네이티브 애드온 안은 소유자 결정으로 기각됐다(설계 §4-5).

**스펙** [전송 설계](../specs/2026-10-29-slice1c-transfer-design.md) — 이 계획은 그 문서를 논거로 삼는다. 실행자는
**둘 다** 읽는다. 결정 근거는 [결정 메모](../specs/2026-10-29-slice1c-owner-decisions.md), 불변조건 문안은
[GOVERNANCE](../GOVERNANCE.md) §2 · §2-2, 공격 기록은
[라운드101](../reviews/2026-10-29-grok-round101-1c-transfer-design-pre-remote.md) ·
[라운드102](../reviews/2026-10-29-grok-round102-1c-transfer-design-pre-local.md) · 이 계획을 공격한
[라운드103](../reviews/2026-10-29-grok-round103-1c-transfer-plan-pre.md).

## 전역 제약

- **불변조건 10개**는 GOVERNANCE 가 진실원이다. 1 · 8 의 1-C 문장 — "SFTP 는 감사 append 뒤에만 연다(`realpath` 도
  원격 요청이다)" · "업로드는 한 번 읽은 버퍼를 올린다" — 이 이 계획의 계약이다. **더 손대지 않는다.**
- **소유자 결정 일곱**(2026-10-29 — 결정 메모 넷 · 설계 §14 셋)과 [후속 계획](2026-12-26-audit-followup.md)의 결정 6 · 7(링크 이름 ·
  모드)은 "고칠 것" 이 아니라 결정이다. 되돌리려면 다시 묻는다.
- **클라이언트는 `createClient` 만 만든다** — 채널 방어가 거기 있다([B-165]). `new Client()` 를 쓰면 `ssh-client.test.ts` 가 문다.
- `packages/core` 는 MCP 를 import 하지 않는다(불변조건 7 — `structure-gates.test.ts`). stdout 금지(불변조건 10) —
  운영자에게 가는 것은 `warn`(stderr)뿐이다. 비밀번호 인증은 **시험 서버에도** 없다(불변조건 6).
- **상수는 설계 §10 그대로다.** 전송 크기 상한 `67_108_864`(64 MiB · 설정이 아니다) · 임시 이름
  `.sentinel-<transferId>.tmp` · `transferId` = `randomBytes(16)` 의 hex 32자(인자 없는 `randomBytes()` 는 던진다) ·
  천장 트리 항목 상한 `4_096`(넘으면 **그 전송**을 `PATH_PROTECTED` — 부팅 실패가 아니다) · 시간 상한은 호스트
  `defaultTimeoutMs` 하나가 연결 → rename 전체를 덮는다 · 재시도 없음 · 조각 260,096 · 정리 5초(취소된 뒤에는 1초) · 동시 전송 2.
- **`(dev, ino)` 는 bigint 로만 비교한다**(`{ bigint: true }`) — number 는 Windows 에서 정밀도를 잃는다(설계 §4-4 실측).
  `realpath` 는 **`fs.realpathSync.native`** 다 — JS 구현은 8.3 짧은 이름을 펼치지 않는다(라운드95 B152-1).
- 로컬 파일시스템 호출은 전부 주입된 `LocalFs` 를 지난다. `transfer/` 와 ssh2 를 가리키는 파일에 `readFile` ·
  `writeFile` 은 0 이다(설계 §11 — 경로로 다시 읽는 길을 처음부터 없앤다).
- 시험에 가짜 절대 경로(`/home/...`)를 쓰지 않는다 — `mkdtempSync(path.join(tmpdir(), …))`. **실 파일시스템 시험의
  `localRoot` 는 `realpathSync.native` 로 푼 값이다** — 8.3 이름이면 루트 판정(`CONFIG_INVALID`)이 막는다.
  보이지 않는 문자는 소스에 실물로 쓰지 않고 `String.fromCharCode` 로 만든다.
- **새로 던지는 오류 코드는 그 태스크가 표에 올린다** — core 는 `packages/core/test/error-codes.test.ts` 의 `CASES`
  (그 코드를 **실제로 내는** 한 줄), MCP 층은 `packages/mcp-server/test/error-codes.test.ts` 의 `KNOWN`. 표는 `src` 에서
  유도되므로 빠지면 빨갛다.
- **커밋**: `npm run check && git add <파일> && git commit` — 파이프·`;` 금지. 커밋 메시지는 한국어 한 줄 + 근거 +
  `npm run check: EXIT=0 (…)` + 저장소의 attribution 두 줄. 보안 경계를 건드리므로 **PR 전에 `npm run test:integration`**
  (Docker · 하네스가 `MSYS_NO_PATHCONV=1` 을 건다).
- `main` 직접 커밋 금지 — 브랜치 → PR → **CI 초록을 눈으로 본다**(`gh pr checks <n> --watch`) → **소유자가** 병합한다.
- **TDD**: 실패 시험 → **실패를 눈으로 확인** → 최소 구현 → 통과. 새 방어는 **커밋 뒤** 그것을 지운 mutant 가 죽는지
  본다 — 변이 전후로 `git status --short` 가 비어 있어야 하고, 치환기는 대상 문자열이 없으면 **실패로 끝나야** 한다
  (`tdd-evidence.md`). `dist` 를 태우는 시험이 있으면 원복 뒤 `npx tsc -b`.
- 문서 파일을 파이썬으로 쓰지 않는다(CRLF — PR #57).

## 계획이 정한 것 — 설계가 빌더에게 남긴 자리

소유자는 계획을 읽으면서 **이것만** 확인하면 된다. 나머지는 설계 문장 그대로다.

1. **`ssh/connect.ts` 와 `ssh/sftp.ts` 는 ssh2 를 가리키지 않는다.** 클라이언트는 `createClient` 가 만들고 둘은 받는다. 그래서
   구조 게이트의 ssh2 파일 집합은 전송이 들어와도 지금 그대로다(설계 §11).
2. **`localRoot` 가 없거나 링크를 거치면 `CONFIG_INVALID`** — 모델이 고칠 수 없는 운영자 설정이고, 그 코드는 이미 운영자
   stderr 통보 집합(`OPERATOR_VISIBLE_CODES`)에 있다. 문안에 경로를 싣지 않는다.
3. **경로 길이 상한 1,024**(UTF-16 코드 유닛) — `MAX_TRANSFER_PATH_CHARS` 하나를 툴 스키마(`.max`)와 core 가 같이
   쓴다(`MAX_TIMEOUT_MS` 와 같은 이유 — 리터럴을 두 군데 적으면 하나만 고쳐진다). 승인 화면의 `forApprovalDisplay` 는
   4,000 코드포인트에서 자르고 그 안내문이 "위 wireHash" 를 가리키는데 **전송 화면에는 `wireHash` 가 없다.**
   잘린 경로를 승인하게 하지 않는다.
4. **기만 코드포인트는 원격 경로와 두 루트에서도 거부한다.** `remotePathIssue = canonicalAbsPathIssue ?? wireEncodableIssue
   ?? (hasDeceptive → 사유)` 를 `remoteRoots` 부팅 판정과 모델의 `remotePath` 가 **같이 부른다**(설계 §4-1 의 "같은 술어"
   그대로 — 술어에 한 절이 는다). `localRootIssue` 도 같은 절을 갖는다. [B-129] 가 사람이 읽는 표면으로 가는 설정에 세운
   원칙이고, 전송 루트는 이제 승인 화면에 간다. 로컬 조각 규칙의 "제어문자" 도 `hasDeceptive` 를 부른다 — 제어문자
   클래스는 `text/deceptive.ts` 에만 둔다(`resolver-singleton` 게이트가 사본을 문다).
5. **`localRoot` 부팅 판정은 `parseConfig(raw, platform = HOST_PLATFORM)` 이 한다** — zod 스키마 뒤, 동결 전. 술어가
   플랫폼을 인자로 받아야 두 분기가 양쪽 호스트에서 시험되고(설계 §4-3), `examples/` 는 한 플랫폼의 경로만 담을 수 있다.
6. **실패 코드 셋** — 원격 부모를 풀 수 없다 → `TRANSFER_FAILED`(stage `realpath` 나 `open` · 두 자리가 같은 문장 — 까닭은
   설계 §4-1. 루트 밖이라고 말하지 않는다. 그 문장은 원격이 상태 2 로 답했을 때만이다 — 끊김이나 권한 거부를 "폴더가 없다" 로
   적으면 모델이 멀쩡한 경로를 고친다) · 다운로드할 로컬 디렉터리가 없다 → `PATH_INVALID`(디렉터리는 만들지 않는다) · 원격 대상이 디렉터리 ·
   링크 · 장치 → `TRANSFER_SOURCE_INVALID`(stage `open`).
7. **표 위반(없음 · 재사용 · 호스트 불일치)은 `INTERNAL`** — 새 코드를 만들지 않는다. rename 직전 sha256 재확인 실패와 같은
   지위다(우리 불변식이 깨졌다). 호스트가 다르면 **표를 소비한 뒤** 거부한다(재시도로 맞는 호스트를 찾지 못한다).
8. **인자는 한 번 읽어 얼린다**(파이프라인 `snapshotIntent` 와 같은 이유 — 승인 화면과 원격에 간 경로가 갈리지 않게) ·
   **승인 뒤 `transfer.begin` 직전에 `inventoryEpoch` 를 다시 본다**(파이프라인 선례 — 승인이 `await` 를 끼운다).
9. **다운로드 생성 뒤 정체 스캔은 설정 디렉터리 트리를 걷는다**(설계 §4-4). 없는 `identityFile` 은 트리에 없으므로 걷지
   않고 **그 자리들을 `lstat` 한다** — 만든 정체가 보이면 쓰지도 지우지도 않고 `PATH_PROTECTED`(1-C 최종 검토 I1 · 컨트롤러
   판정). 처음 판은 이 경우를 §4-5 의 일반 범위 선언에 넣었는데 그 선언은 천장 **밖**의 것이라 맞지 않았고, 실 fs 경주로
   키 자리에 받은 바이트가 쓰였다. 경로 규칙은 키 자리에서 **모든 플랫폼에서** 대소문자를 접는다(macOS 기본 볼륨 — Task 3
   검토 IMPORTANT 2) — 없는 키 자리를 `ID_ED25519` 로 비켜 가지 못한다.
10. **`transfer.end` 가 exec `end` 와 같은 `detail` 을 싣는다** — 호스트키 지문 · 라이브러리 원문(`known` · `offered` ·
    `fingerprint` · `keyType` · `why`). 설계 §7 에 없던 선택 필드다. 전송 연결도 중간자를 만날 수 있는데 코드만
    남기면 [B-138] 이 exec 에서 닫은 구멍이 전송에 다시 열린다. 화이트리스트는 `pipeline.ts` 에서 `audit/detail.ts` 로
    **옮겨** 둘이 부른다(사본 금지). 설계 §7 은 Task 12 가 고친다.
11. **`SFTP_UNSUPPORTED` 를 운영자 통보 집합에 더한다** — 서버를 고쳐야 풀린다. SFTP 자체를 열어 주지 않는 서버도 이 코드다. `PATH_PROTECTED` · `TRANSFER_*` 는
    더하지 않는다 — 제품이 제 일을 한 것이다(그 집합을 좁게 잡는 이유가 `register.ts` 주석에 있다).
12. **터널 승인 화면의 taint 건수**([B-161])는 이 계획 밖에서 착지했다 — `openTunnelOp` 가 진실원이다.
13. **루프백 ssh2 서버는 SFTP 확장을 광고하지 않는다** — `lib/protocol/SFTP.js` 의 `SERVER_VERSION_BUFFER` 가 확장 없는
    고정 버퍼다(실측). 그래서 업로드 시험은 클라이언트 쪽 `_extensions` 를 채우고(`advertised`), 채우지 않은 같은 서버가
    "`posix-rename` 없는 서버 → `OPEN` 0" 을 **서버 쪽에서** 잰다. 광고된 진짜 확장은 Task 11 이 본다.
14. Windows 장치 이름은 설계 목록(CON PRN AUX NUL COM1-9 LPT1-9)에 Windows 문서의 `COM0` · `LPT0` · 위첨자
    `¹²³`(`\u00b9` · `\u00b2` · `\u00b3`)까지 넣는다. 더 막는 쪽이다.
15. **구조 게이트에 설계 §11 에 없던 두 줄** — `.exec` 꺼냄(클라이언트를 다루는 파일과 `transfer/` 에서 `exec.ts` 하나) ·
    네트워크 모듈 지정자(`net`·`tls`·`dgram`·`http`·`https`·`http2` — 지금의 여섯 파일만). [라운드103](../reviews/2026-10-29-grok-round103-1c-transfer-plan-pre.md)
    F1 · F3 · F4 가 보인 우회(배너 없는 원시 소켓 · `sftp()` 옆의 exec 채널 · 핸들러의 선행 다이얼)를 이름으로도 센다.
    진짜 경계는 행동 시험(루프백 서버의 원시 수락 · `execs`)이고 이름 셈은 마찰이다.
16. **새 파일의 기본 모드는 빈 파일로 잰다** · **특수 비트는 옮기지 않는다** — 까닭과 대가는 설계 §3-3.
17. **조각은 등록부가 적은 261,120 이 아니라 260,096 이다.** 앞의 값은 `limits@openssh.com` 을 광고하는 서버에서만 한 요청이고,
    광고하지 않는 OpenSSH 에서는 둘로 나뉘어 64 MiB 가 259번이 아니라 515번 간다(설계 §10).
18. **동시 전송 상한은 `runTransfer` 가 센다** — 자리가 없으면 읽기도 묻기도 전에 `TOO_MANY_IN_FLIGHT` 다. 셈과 코드는 명령 ·
    터널이 쓰는 `in-flight.ts` 의 `createSlots` 다([B-182]) — 새로 만들지 않는다. 명령 · 터널과 자리를 나눠 쓰지는 않는다.
19. **운영자만 고칠 수 있는 `PATH_PROTECTED` 는 `detail.operator` 를 싣는다**(짧은 이름 하나 — Task 10). 문장을 비교해 가르지 않는다.

## 검토 초점

설계가 함의하지만 어느 시험도 아직 겨누지 않은, 쓰는 사람을 가장 먼저 물 다섯. 각 줄의 시험은 그 코드를 가진
태스크에 들어 있다.

1. **빈 파일을 올린다**(0바이트) — 된다고 기대한다. `write` 를 한 번도 부르지 않고 임시 이름을 만들어 rename 하며
   sha256 은 `e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855`. → Task 3 · Task 5.
2. **이름에 공백 · 한글이 있다**(`reports/보고서 2026.pdf` · `/srv/app/보고서 2026.pdf`) — 거부되면 안 된다(오탐 가드). → Task 2.
3. **다운로드할 로컬 디렉터리가 없다** — 만들어 주리라 기대할 수 있다. 만들지 않고 문장이 그것을 말한다. → Task 3.
4. **원격 대상의 부모 디렉터리가 없다** — "루트 밖" 이 아니라 부모를 풀 수 없다는 문장으로 끝나야 고칠 곳을 안다. → Task 5.
5. **모델이 절대 경로나 `\` 를 준다**(`C:\work\a.txt` · `/home/u/a.txt` · `sub\a.txt`) — `PATH_INVALID` 의 문장이
   "`transfer.localRoot` 기준 상대 경로를 `/` 로" 를 말해야 모델이 다시 고른다. → Task 2.

## 파일 구조

| 파일 | 책임 | 태스크 |
|---|---|---|
| `packages/core/src/transfer/limits.ts` | **신규.** 상수 넷 · `tempNameOf` | 1 |
| `packages/core/src/transfer/ticket.ts` | **신규.** 일회용 표 — 모듈 private `WeakMap` | 1 |
| `packages/core/src/audit/chain.ts` | 수정. `transfer.begin` · `transfer.end` · `TransferStage` | 1 |
| `packages/core/src/errors.ts` | 수정. 코드 일곱 | 1 |
| `packages/core/src/config/schema.ts` · `load.ts` | 수정. `remotePathIssue` · `localRootIssue` · `parseConfig(raw, platform)` | 2 |
| `packages/core/src/transfer/paths.ts` | **신규.** 로컬 조각 규칙 · 원격 어휘 포함 · 플랫폼별 포함 · 부팅 판정 | 2 |
| `packages/core/src/transfer/local.ts` | **신규.** 루트 · 천장 걷기 · 업로드 한 번 읽기 · 다운로드 계획과 생성 | 3 |
| `packages/core/src/ssh/client.ts` | 수정. SFTP 채널의 가짜 `stderr` 를 감싸지 않는다 | 4 |
| `packages/core/src/ssh/connect.ts` | **신규.** `connectReady` — 연결과 `ready` 까지만 | 4 |
| `packages/core/src/ssh/tunnel-connect.ts` | 수정. `connectReady` 를 부른다 | 4 |
| `packages/core/src/ssh/sftp.ts` | **신규.** `createSsh2TransferAdapter` — 원격만 | 5 · 6 |
| `packages/core/test/helpers/loopback-sshd.ts` | **신규.** 메모리 파일을 가진 진짜 ssh2 서버 — 어댑터 · 순서 · 핸들러 시험이 같이 쓴다 | 5 |
| `packages/core/src/audit/detail.ts` | **신규.** `pipeline.ts` 에서 옮긴 `end` 화이트리스트 | 7 |
| `packages/core/src/transfer/run.ts` | **신규.** `runTransfer` — §3 의 순서를 소유한다 | 7 |
| `packages/core/src/index.ts` | 수정. 공개 표면(`issueTicket` 은 **나가지 않는다**) | 7 |
| `packages/mcp-server/src/approver/transfer-elicit.ts` | **신규.** 전송 전용 승인 화면 | 9 |
| `packages/mcp-server/src/tools/upload.ts` · `download.ts` | **신규.** 툴 둘 | 10 |
| `packages/mcp-server/src/tool-types.ts` · `register.ts` · `server.ts` · `state-permissions.ts` · `tools/list-hosts.ts` | 수정. 모드 · 결과 변환 · 배선 · `configDirOf` · `transfer` 절 | 10 |
| `test/integration/transfer.test.ts` · `test/docker/Dockerfile.sshd` | 실 sshd · sftp 서브시스템 실효값 검사 | 11 |
| `examples/transfer.config.json` | **신규.** 운영자가 베끼는 것 | 12 |

## PR 경계 · 사후 라운드

PR 마다 CI 초록 → 소유자 병합. 각 PR 이 보안 경계를 건드리므로 병합 전에 Grok 사후 라운드를 **한 축으로** 붙인다
(`/grok-round` — 리뷰 파일 껍데기를 위임 **전에** 만든다).

| PR | 태스크 | 사후 라운드의 축 |
|---|---|---|
| A | 1 · 2 · 3 | 로컬 천장 — 정체 판정이 경주에도 닫히는가(라운드102 가 설계에서 돌리지 못한 실측) |
| B | 4 · 5 · 6 | 연결 이음매 — 꺼낸 `connectReady` 와 어댑터의 정리 대칭(설계 §8 이 요구한 라운드) |
| C | 7 · 8 | 순서 — append 앞 원격 0 · 승인 → `begin` → 표 → 어댑터(불변조건 1 · 8) |
| D | 9 · 10 · 11 · 12 | **전체 표면** — 설정 → 화면 → 핸들러 → 어댑터 → 감사. 조각별 라운드 뒤의 이음매 라운드(`/grok-round` 「전체 표면」) |

---

## Task 1: 전송 감사 이벤트 · 일회용 표 · 오류 코드 · 상수

append 뒤에만 원격을 여는 **증명**을 먼저 세운다. 어댑터는 이 표가 없으면 연결하지 않는다(Task 5).

**Files:**
- Modify: `packages/core/src/errors.ts`
- Modify: `packages/core/src/audit/chain.ts`
- Create: `packages/core/src/transfer/limits.ts`
- Create: `packages/core/src/transfer/ticket.ts`
- Test: `packages/core/test/audit.test.ts`
- Test: `packages/core/test/transfer-ticket.test.ts`

> **백로그**: [B-153](../backlog.md) 전송 기록 append 뒤에만 원격 — 이 태스크가 그 증명(표)을 만든다 · [B-156](../backlog.md) 업로드 바이트가 표에 실린다

**Interfaces:**
- Produces:

```ts
// errors.ts — SentinelErrorCode 에 일곱. 각 줄에 "무엇이 · 누가 고치나" 주석(기존 관례)
| 'PATH_INVALID' | 'PATH_PROTECTED' | 'TRANSFER_TOO_LARGE' | 'TRANSFER_TARGET_EXISTS'
| 'TRANSFER_SOURCE_INVALID' | 'SFTP_UNSUPPORTED' | 'TRANSFER_FAILED'

// audit/chain.ts
export type TransferStage = 'connect' | 'sftp' | 'realpath' | 'contain' | 'open' | 'write' | 'rename' | 'local'
// AuditEvent 에 둘 — 필드는 설계 §7 그대로. `transfer.begin` 에 decision 이 없다.
// `transfer.end` 에 `detail?: Record<string, string>` 하나를 더한다(계획이 정한 것 10).

// transfer/limits.ts
export const MAX_TRANSFER_BYTES = 67_108_864
export const CEILING_MAX_ENTRIES = 4_096
export const MAX_TRANSFER_PATH_CHARS = 1_024
export const TRANSFER_ID_BYTES = 16
export function tempNameOf(transferId: string): string        // `.sentinel-${transferId}.tmp`

// transfer/ticket.ts
export type TicketGrant = {
  readonly transferId: string; readonly beginSeq: number; readonly hostId: string
  readonly direction: 'upload' | 'download'
  readonly remotePath: string; readonly remoteRoot: string
  readonly data?: Buffer; readonly sha256?: string            // 업로드만 — 화면 · begin 과 같은 값
}
export type TransferTicket                                    // 브랜드 타입. 값은 issueTicket 만 만든다
export function issueTicket(grant: TicketGrant): TransferTicket
export function redeemTicket(ticket: TransferTicket, host: ResolvedHost): TicketGrant
```

- [ ] **Step 1: 실패 시험을 쓴다** — `audit.test.ts` 에 `describe('전송 이벤트')`:
  업로드 `transfer.begin`(bytes · sha256 포함) · 다운로드 `transfer.begin`(둘 없음) · `transfer.end` 셋(`renamed` ·
  `created` · `failed` + `stage` · `error` · `tempLeft` · `localLeft`)을 메모리 싱크와 파일 싱크에 append 하고
  `verifyChain(rows, undefined, 'local')` 이 `{ ok: true }` · 기존 이벤트만 담은 체인의 해시가 그대로(새 타입이 옛
  레코드를 바꾸지 않는다) · `'decision' in begin === false` · `begin` 리터럴에 `decision` 을 넣은 줄은
  `// @ts-expect-error` 로 컴파일이 막힌다.
  `transfer-ticket.test.ts`:

```ts
it('발급한 표는 한 번만 바꿀 수 있다', () => {
  const t = issueTicket(GRANT)
  expect(redeemTicket(t, HOST)).toEqual(GRANT)
  expect(codeOf(() => redeemTicket(t, HOST))).toBe('INTERNAL')
})
it('모양만 같은 표는 거부한다 — 브랜드는 마찰이고 WeakMap 이 증명이다', () => {
  const forged = Object.freeze({ transferId: GRANT.transferId }) as unknown as TransferTicket
  expect(codeOf(() => redeemTicket(forged, HOST))).toBe('INTERNAL')
})
it('다른 호스트로 바꾸면 거부하고 표는 소비된다', () => {
  const t = issueTicket(GRANT)
  expect(codeOf(() => redeemTicket(t, OTHER_HOST))).toBe('INTERNAL')
  expect(codeOf(() => redeemTicket(t, HOST))).toBe('INTERNAL')
})
it('tempNameOf 는 설계 §10 의 이름이다', () => {
  expect(tempNameOf('0'.repeat(32))).toBe(`.sentinel-${'0'.repeat(32)}.tmp`)
})
```

- [ ] **Step 2: 실패를 본다** — `npx vitest run --project unit packages/core/test/transfer-ticket.test.ts packages/core/test/audit.test.ts`
  → FAIL(`transfer/ticket.js` 없음 · `transfer.begin` 이 `AuditEvent` 에 없다는 타입 오류).
- [ ] **Step 3: 구현한다** — 이벤트 둘은 설계 §7 의 필드를 그대로 `readonly` 로. 표는 `issueTicket` 이 동결한
  `{ transferId }` 를 키로 모듈 private `WeakMap<TransferTicket, TicketGrant>` 에 넣고, `redeemTicket` 은 **먼저
  지우고**(`get` → `delete`) 그다음 `host.config.id === grant.hostId` 를 본다. `limits.ts` 의 각 상수에 근거 한 줄.
- [ ] **Step 4: 통과를 본다** — 같은 명령 → PASS.
- [ ] **Step 5: 커밋** — `npm run check && git add packages/core/src/errors.ts packages/core/src/audit/chain.ts packages/core/src/transfer packages/core/test/audit.test.ts packages/core/test/transfer-ticket.test.ts && git commit -m "feat(1-C): 전송 감사 이벤트 둘 · append 뒤에만 발급하는 일회용 표"`
- [ ] **Step 6: mutant(커밋 뒤)** — `redeemTicket` 이 지우지 않는다(재사용 시험) · `WeakMap` 대신 `transferId` 문자열 키
  `Map`(위조 시험) · 호스트 비교 제거(호스트 시험) · 호스트 불일치 때 지우기 전에 던진다(소비 시험).

### ⚠ 착지했다 — **실물이 진실원이다**

위 스니펫은 착지 이후 수정을 담고 있지 않다. 실물은 `packages/core/src/transfer/ticket.ts` · `limits.ts` ·
`audit/chain.ts` · `errors.ts` 와 `transfer-ticket.test.ts` · `audit.test.ts` 다. 스니펫과 다른 둘: 위조 시험은 **같은
`transferId` 로 진짜 표를 먼저 발급한 뒤** 모양만 같은 표를 낸다(먼저 발급하지 않으면 문자열 키 `Map` mutant 가 산다) ·
`issueTicket` 은 호출자의 객체가 아니라 **얼린 사본**(`Object.freeze({ ...grant })` — 버퍼는 참조 그대로)을 담는다 — 발급 뒤
호출자가 `hostId` 를 바꿔도 표는 다른 호스트로 열리지 않는다.

## Task 2: 경로 술어 — 로컬 조각 규칙 · 원격 어휘 포함 · `localRoot` 부팅 판정

**Files:**
- Modify: `packages/core/src/config/schema.ts`
- Modify: `packages/core/src/config/load.ts`
- Create: `packages/core/src/transfer/paths.ts`
- Test: `packages/core/test/transfer-paths.test.ts`
- Test: `packages/core/test/config.test.ts`

> **백로그**: [B-155](../backlog.md) `localRoot` 부팅 판정(플랫폼별 정규 절대 경로 · `canonicalAbsPathIssue` 를 부르지 않는다) · [B-40](../backlog.md) 넓이는 판정하지 않는다 — `/` 도 `C:\` 도 통과

**Interfaces:**
- Consumes: `MAX_TRANSFER_PATH_CHARS`(Task 1) · `canonicalAbsPathIssue` · `wireEncodableIssue` · `hasDeceptive`
- Produces:

```ts
// config/schema.ts
export type PathPlatform = 'posix' | 'win32'
export const HOST_PLATFORM: PathPlatform                 // process.platform === 'win32' ? 'win32' : 'posix'
export function remotePathIssue(p: string): string | undefined   // remoteRoots 부팅 판정이 부른다(계획이 정한 것 4)
export function localRootIssue(p: string, platform: PathPlatform): string | undefined
// config/load.ts — 스키마 통과 뒤 · 동결 전에 transfer.localRoot 를 판정한다(CONFIG_INVALID, issues 에 'transfer.localRoot: …')
export function parseConfig(raw: unknown, platform: PathPlatform = HOST_PLATFORM): SentinelConfig
// transfer/paths.ts
export function localPathIssue(rel: string): string | undefined
export function requestedRemoteIssue(p: string): string | undefined  // 길이 ≤ MAX_TRANSFER_PATH_CHARS · 그다음 remotePathIssue
export function remoteUnder(p: string, root: string): boolean         // root === '/' ? p !== '/' : p.startsWith(root + '/')
export function containingRemoteRoot(p: string, roots: readonly string[]): string | undefined   // 가장 긴 루트
export function isSameOrUnder(child: string, parent: string, platform: PathPlatform, how: 'exact' | 'fold'): boolean
export function localRootBootIssue(localRoot: string, configDir: string, platform: PathPlatform): string | undefined
```

`isSameOrUnder` 의 `how`: 루트 포함(통과시키는 판정)은 `'exact'`, 천장 · 부팅 판정(거부하는 판정)은 `'fold'` —
win32 에서 `'fold'` 만 대소문자를 무시한다. 두 쪽 다 win32 는 구분자를 `\` 로 맞춘 뒤 본다. **거부 쪽만 접는다** —
통과 쪽을 접으면 대소문자를 가르는 NTFS 디렉터리에서 다른 디렉터리를 루트 안으로 읽는다.

- [ ] **Step 1: 실패 시험을 쓴다** — `transfer-paths.test.ts` 에 표 넷(`it.each`).
  `localPathIssue` 거부: `''` · `'/a'` · `'a//b'` · `'a/'` · `'./a'` · `'a/../b'` · `'..'` · `'a\\b'` · `'C:x'` · `'a:b'` ·
  `` `a${String.fromCharCode(0x0a)}b` `` · `` `a${String.fromCharCode(0x202e)}b` `` · `'a.'` · `'a '` · `'CON'` · `'con.txt'` ·
  `'sub/nul.txt'` · `'COM1'` · `'COM0'` · `'LPT9.log'` · `` `COM${String.fromCharCode(0xb9)}` `` · `'a'.repeat(1025)`.
  통과(오탐 가드 — 검토 초점 2): `'a.txt'` · `'reports/보고서 2026.pdf'` · `'.env'` · `'a.b.c'` · `'COM10'` · `'CONSOLE.txt'` ·
  `'a'.repeat(1024)`. 그리고 검토 초점 5:

```ts
it.each(['C:\\work\\a.txt', '/home/u/a.txt', 'sub\\a.txt'])('%s — 문장이 고칠 형태를 말한다', (p) => {
  const why = localPathIssue(p) ?? ''
  expect(why).toContain('transfer.localRoot 기준 상대 경로')
  expect(why).toContain('"/"')
})
```

  `containingRemoteRoot`: 루트 `['/srv/app', '/srv/app/releases']` 에서 `/srv/app/releases/x` → `'/srv/app/releases'`(가장 긴 것) ·
  `/srv/application/x` → `undefined`(형제 접두 — `allowlist.test.ts` 의 사례를 옮긴다) · `/srv/app` → `undefined`(루트 자체) ·
  루트 `['/']` 에서 `/etc/x` → `'/'` · `/` → `undefined`. `requestedRemoteIssue`: `config.test.ts` 의 `SHAPE_BAD` 다섯
  (`/srv/app/../..` · `/srv/app/..` · `/srv//app` · `/srv/app/.` · `/srv/app/`)이 **`canonicalAbsPathIssue` 와 같은 문장** ·
  상대 경로 거부 · `/srv/app/보고서 2026.pdf` 통과 · 1,025자 거부 · BiDi 거부.
  `localRootIssue`(두 플랫폼을 어느 호스트에서나): posix 거부 `rel` · `/a/../b` · `/a/` · `//a` / 통과 `/srv/x` · `/` ·
  win32 거부 `rel` · `C:` · `C:x` · `C:\\a\\..\\b` · `C:\\a\\` · `\\\\server\\share` · `\\\\?\\C:\\a` · `\\\\.\\C:\\a` · `/srv/x` /
  통과 `C:\\w` · `C:/w` · `C:\\` · `D:/` · 둘 다 BiDi 거부.
  `isSameOrUnder`: posix `('/a/b','/a')` · `('/a','/a')` · `('/x','/')` 참 / `('/ab','/a')` 거짓 · win32 exact
  `('C:\\a\\b','C:\\a')` 참 · `('C:\\A\\b','C:\\a')` **거짓** · 같은 쌍 fold 참 · `('C:/a/b','C:\\a')` 참 · `('C:\\a','C:\\')` 참.
  `localRootBootIssue`: `('/cfg/out','/cfg','posix')` · `('/cfg','/cfg','posix')` → 사유 · `('/out','/cfg','posix')` → `undefined` ·
  `('C:\\CFG\\x','c:\\cfg','win32')` → 사유.
  `config.test.ts`: `parseConfig(raw, 'posix')` 가 `localRoot: 'rel/x'` 를 `CONFIG_INVALID`(issues 에 `transfer.localRoot`) ·
  `'win32'` 도 · `remoteRoots` 의 BiDi 를 `CONFIG_INVALID`. **기존 세 곳을 고친다** — `localRoot: 'C:/w'`(`'transfer 가 있으면
  그대로 보존한다'`)는 `parseConfig(…, 'win32')` 로, `'./out'` 두 곳(B-40 의 `withRoots` 헬퍼 · 배열 전체를 도는 시험)은
  `'/out'` + `'posix'` 로. 안 고치면 `./out` 은 양쪽에서, `C:/w` 는 리눅스 CI 에서 거부된다.
- [ ] **Step 2: 실패를 본다** — `npx vitest run --project unit packages/core/test/transfer-paths.test.ts packages/core/test/config.test.ts`
  → FAIL(`transfer/paths.js` 없음 · `parseConfig` 가 `rel/x` 를 받는다).
- [ ] **Step 3: 구현한다** — `paths.ts` 는 `node:path` 의 `posix`/`win32` 를 **플랫폼 인자로 고른다**(`path` 기본값을 쓰지 않는다 —
  호스트가 시험의 분기를 정하면 리눅스 CI 가 win32 분기를 못 본다). 장치 이름은 `/^(con|prn|aux|nul|com[0-9\u00b9\u00b2\u00b3]|lpt[0-9\u00b9\u00b2\u00b3])(\..*)?$/i`
  를 정규식 **리터럴**로(문자열로 적지 않는다 — CLAUDE.md 의 백슬래시 함정). `TransferSchema.remoteRoots` 의 판정은
  `superRefine` 의 기존 자리에서 `remotePathIssue` 로 바꾼다.
  ⚠ **win32 분기는 정규화에 기대지 않는다** — 저자 실측(node v22.18.0 · 스크래치패드 `plan-path-probe.mjs`):
  `path.win32.normalize` 는 끝 구분자 `C:\a\` 와 장치 경로 `\\?\C:\a` · `\\.\C:\a` 를 **항등**으로 두고(셋 다 `isAbsolute`),
  `/srv/x` 는 `\srv\x` 로 바뀌어 `isAbsolute` 가 참이다(루트 `\`). 그래서 순서는 **`\\` 로 시작하면 거부 → 드라이브 절대
  `/^[A-Za-z]:[\\/]/` 가 아니면 거부 → 끝 구분자(드라이브 루트 제외) 거부 → 구분자를 `\` 로 바꾼 값의 정규화 항등**이다.
- [ ] **Step 4: 통과를 본다** — 같은 명령 → PASS.
- [ ] **Step 5: 커밋** — `npm run check && git add … && git commit -m "feat(1-C): 전송 경로 술어 — 로컬 조각 규칙 · 원격 어휘 포함 · localRoot 부팅 판정 (B-155)"`
- [ ] **Step 6: mutant** — `remoteUnder` 에서 `+ '/'` 제거(형제 접두) · `p !== root` 제거(루트 자체) · 가장 긴 루트 → 첫 루트 ·
  win32 분기를 `path.posix.normalize` 로(`C:/w`) · 장치 정규식의 `(\..*)?` 제거(`con.txt`) · exact 에서도 접는다(`C:\\A\\b`) ·
  `hasDeceptive` 절 제거(BiDi) · `parseConfig` 의 `localRoot` 판정 제거(`rel/x`).

### ⚠ 착지했다 — **실물이 진실원이다**

실물은 `packages/core/src/config/schema.ts` · `load.ts` · `transfer/paths.ts` · `transfer/win32-names.ts` 와
`transfer-paths.test.ts` · `config.test.ts` 다. 스니펫 너머의 셋: 고립 서로게이트를 `localPathIssue` 와 `localRootIssue` 가
`wireEncodableIssue` 를 불러 거부한다(화면에 보인 이름과 만들어지는 이름이 U+FFFD 로 갈린다) · win32 `localRootIssue` 가
드라이브 뒤의 **조각마다** 끝 점·공백 · `:` · 장치 이름을 거부한다(영원히 자기 자신으로 풀리지 않는 죽은 설정 — 1-C 최종
검토 m4. 끝 점·공백과 장치 정규식은 잎 모듈 `win32-names.ts` 로 옮겨 `paths.ts` 와 `schema.ts` 가 같이 부른다 — 위 Step 3 은
장치 정규식을 `paths.ts` 의 일로 적었다) · 조각 규칙의 거부 표는 조각 **위치마다**(첫 · 가운데 · 마지막) 줄을 둔다(마지막
조각에만 거는 mutant 가 산다).

## Task 3: 로컬 — 천장 · 정체 · 한 번 읽기 · 새 파일 만들기

**Files:**
- Create: `packages/core/src/transfer/local.ts`
- Create: `packages/core/test/helpers/fake-local-fs.ts`
- Test: `packages/core/test/transfer-local.test.ts`
- Test: `packages/core/test/error-codes.test.ts`

> **백로그**: [B-155](../backlog.md) 천장(설정 디렉터리 전체 · 모든 `identityFile`)은 승인과 무관하다 — 정체 판정은 트리 전체(라운드102 LC-1 · LC-2) · [B-156](../backlog.md) 한 번 읽은 버퍼 · 상한 초과는 읽기 전에 거부

**Interfaces:**
- Consumes: Task 1 의 상수 · Task 2 의 `localPathIssue` · `isSameOrUnder`
- Produces:

```ts
export type LocalStat = {
  readonly isFile: boolean; readonly isDirectory: boolean; readonly isSymbolicLink: boolean
  readonly nlink: bigint; readonly size: bigint; readonly dev: bigint; readonly ino: bigint
}
export type LocalFs = {
  readonly platform: PathPlatform
  realpath(p: string): string                                  // fs.realpathSync.native
  lstat(p: string): LocalStat                                  // fs.lstatSync(p, { bigint: true })
  readdir(p: string): readonly string[]
  open(p: string, flags: 'r' | 'wx'): number
  fstat(fd: number): LocalStat                                 // fs.fstatSync(fd, { bigint: true })
  read(fd: number, buf: Buffer, offset: number, length: number): number    // position null — 이어 읽기
  write(fd: number, buf: Buffer, offset: number, length: number): number
  ftruncate(fd: number, len: number): void
  close(fd: number): void
  unlink(p: string): void                                      // 천장 안에서 **읽어 찾은** 이름에만 쓴다
}
export const realLocalFs: LocalFs
export type Ceiling = { readonly configDir: string; readonly identityFiles: readonly string[] }
export function ceilingOf(config: SentinelConfig, configDir: string): Ceiling      // auth.kind === 'key' 의 identityFile 전부
export function resolveLocalRoot(fs: LocalFs, localRoot: string): string           // 없거나 링크를 거치면 CONFIG_INVALID
export function walkCeiling(fs: LocalFs, configDirReal: string): ReadonlyMap<string, string>   // `${dev}:${ino}` → 경로
export function readUploadSource(fs: LocalFs, rootReal: string, rel: string, ceiling: Ceiling):
  { readonly localResolved: string; readonly data: Buffer; readonly sha256: string }
export function planDownloadTarget(fs: LocalFs, rootReal: string, rel: string, ceiling: Ceiling):
  { readonly localResolved: string }
export function writeDownloadTarget(fs: LocalFs, localResolved: string, data: Buffer, ceiling: Ceiling): void
```

판정 순서(코드가 이 순서를 지킨다):

```
업로드    localPathIssue → realpath(root/rel) → 루트 포함(exact · 루트 자체는 아님) → 천장 경로(fold)
          → walkCeiling(상한) + identityFile 정체 → open(r) — 실패는 TRANSFER_SOURCE_INVALID(errno 분류)
          → fstat: 일반 파일 · nlink 1 · 정체 밖 · size ≤ 상한
          → 같은 fd 로 EOF 까지(상한 + 1 에서 멈춤) → sha256 → close
다운로드  계획: localPathIssue → realpath(부모) · 디렉터리 → 루트 포함 → 천장 경로(fold) → walkCeiling(상한 — 승인 전에 실패)
              → lstat(대상) 이 있으면 TRANSFER_TARGET_EXISTS
          쓰기: open(wx) → fstat → walkCeiling 에서 그 inode 를 찾으면 **찾은 경로**를 unlink 하고 PATH_PROTECTED
              → write 전부 → close · 만든 뒤 실패는 ftruncate(fd, 0) · close · detail { stage:'local', localLeft }
```

`identityFile` 을 풀 수 없으면(없다) `path.resolve` 한 쓴 그대로를 경로 규칙에 둔다 — 없는 개인키 자리에 다운로드가 새 파일을
만드는 길을 막는다(계획이 정한 것 9).

⚠ **디렉터리 거부는 `open` 오류가 아니라 `fstat` 의 `isFile` 이 한다** — 디렉터리를 `open(r)` 하면 Windows 에서도 **열린다**
(저자 실측 · node v22.18.0 · `plan-open-dir-probe.mjs`: `open(dir, r) => {"opened":true,"isFile":false,"isDirectory":true}`).
`EISDIR` 를 기다리는 구현은 디렉터리 핸들로 읽기를 시작한다.

- [ ] **Step 1: 실패 시험을 쓴다** — `fake-local-fs.ts` 는 inode(bigint dev · ino) · nlink · 하드 링크(한 inode 에 이름 여럿) ·
  심볼릭 링크(`realpath` 가 따른다) · **호출 사이 훅**(`onOpen(p)` 으로 경로 판정 뒤 바꿔치기)을 가진 메모리 트리다.
  `transfer-local.test.ts`(설계 §12-3 · 9 · 8 과 검토 초점 1 · 3):
  - 정션 · 심볼릭(실 fs): 루트 아래 `link` → 루트 밖(win32 `symlinkSync(t, p, 'junction')` · posix `symlinkSync`) —
    업로드 `link/a.txt` · 다운로드 `link/new.txt` 가 `PATH_OUTSIDE_ROOT`.
  - 하드 링크(실 fs · `linkSync`): `TRANSFER_SOURCE_INVALID` · 문장에 `nlink`.
  - 천장 경로(실 fs): 설정 디렉터리를 루트 안에 둔다(정상 구성 — 설계 §4-3) → `cfg/config.json` 업로드 ·
    루트 안의 `identityFile` 업로드 · 없는 상태 파일 `cfg/state/local.json` 다운로드가 전부 `PATH_PROTECTED`.
  - 업로드 경주(페이크): 경로는 `root/a.txt` 인데 `open` 이 `identityFile` 의 inode 를 연다 → `PATH_PROTECTED` · `read` 0회.
  - **중첩**(페이크): 같은 경주로 `cfg/nested/x` · `cfg/state/audit/archive/y` 의 inode → 둘 다 `PATH_PROTECTED`
    (직속 항목만 보는 mutant 가 여기서 죽는다 — LC-1).
  - 다운로드 경주(페이크): `wx` 로 만든 inode 가 `cfg/state/audit/archive/new` 에서 보인다 → `unlink` 가 **그 경로로 정확히
    한 번**, 대상 경로로는 0번 · `write` 0회 · `PATH_PROTECTED`(LC-2).
  - 상한(페이크): 4,097 항목 → 업로드와 **다운로드 계획** 모두 `PATH_PROTECTED` · 4,096 → 통과(경계).
  - bigint(페이크):

```ts
const a = 9_007_199_254_740_992n, b = 9_007_199_254_740_993n
expect(Number(a)).toBe(Number(b))                    // 전제: number 로는 같다
// 천장 파일 ino = a, 올릴 파일 ino = b (같은 dev) → 통과해야 한다
expect(() => readUploadSource(fakeFs, ROOT, 'ok.txt', CEILING)).not.toThrow()
```

  - 크기(페이크): `fstat.size = 67_108_865n` → `TRANSFER_TOO_LARGE` · `read` 0회 / `size = 10n` 인데 `read` 가 상한 + 1 까지
    준다(자란 파일) → `TRANSFER_TOO_LARGE`.
  - 루트(페이크): `realpath(localRoot) !== localRoot` → `CONFIG_INVALID` · 없음 → `CONFIG_INVALID` · win32 설정 `C:/w` 에
    `realpath` 가 `C:\w` · `C:\W` → 통과 · `D:\w` → `CONFIG_INVALID`.
  - 다운로드: 있는 이름(파일 · 정션 · 하드 링크 — 실 fs) → `TRANSFER_TARGET_EXISTS` · **부모 디렉터리 없음 → `PATH_INVALID`,
    문장에 "디렉터리는 만들지 않는다"**(검토 초점 3) · 만든 뒤 `write` 실패(페이크) → `ftruncate(fd, 0)` · `close` ·
    `e.detail.localLeft === 대상` · `unlink(대상)` 0회.
  - **빈 파일 업로드**(실 fs) → `data.length === 0` · sha256 `e3b0c442…b855`(검토 초점 1).
  - **대소문자만 다른 없는 키 자리**(페이크 · `platform: 'win32'` — 라운드103 F2): 루트 `C:\work` · `identityFile`
    `C:\work\keys\id_ed25519`(없음) · 다운로드 `keys/ID_ED25519` → **계획 단계에서** `PATH_PROTECTED` · `open(wx)` 0회 ·
    `write` 0회. 같은 대소문자 `keys/id_ed25519` 도 거부 · **옆 이름 `keys/other.txt` 는 통과**(오탐 가드 — "키 디렉터리를
    통째로 막는" 구현이 초록이 되지 못하게). 생성 뒤 스캔은 설정 트리만 걸으므로 이 자리는 경로 규칙(fold)만 막는다.
  - 디렉터리 업로드(실 fs) — `open(r)` 이 성공해도 `TRANSFER_SOURCE_INVALID` · `read` 0회.
  - `realLocalFs.fstat(fd).ino` 의 `typeof` 가 `'bigint'`.
  `error-codes.test.ts` `CASES` 에 이 태스크가 처음 던지는 코드마다 한 줄(페이크 · 임시 디렉터리로 낸다):
  `PATH_INVALID` · `PATH_OUTSIDE_ROOT` · `PATH_PROTECTED` · `TRANSFER_SOURCE_INVALID` · `TRANSFER_TOO_LARGE` ·
  `TRANSFER_TARGET_EXISTS` · `TRANSFER_FAILED`.
- [ ] **Step 2: 실패를 본다** — `npx vitest run --project unit packages/core/test/transfer-local.test.ts` → FAIL(모듈 없음).
- [ ] **Step 3: 구현한다** — 위 순서. `walkCeiling` 은 반복 스택 · `lstat` 만 · 디렉터리이고 링크가 아닐 때만 내려간다 ·
  항목 수가 `CEILING_MAX_ENTRIES` 를 **넘는 순간** 던진다(문장이 운영자에게 "설정 파일을 전용 디렉터리에 두라" 를 말한다).
  읽기 조각은 64 KiB.
- [ ] **Step 4: 통과를 본다** — 같은 명령 → PASS. `npx vitest run --project unit packages/core/test/error-codes.test.ts` → PASS.
- [ ] **Step 5: 커밋** — `npm run check && git add … && git commit -m "feat(1-C): 로컬 천장 — 경로와 열린 파일의 정체 · 한 번 읽기 · 새 파일만 (B-155 · B-156)"`
- [ ] **Step 6: mutant** — 직속 항목만 걷는다(중첩) · `lstat` → `realpath`/`stat`(링크를 따라감) · `Number(ino)` 비교(bigint) ·
  `nlink` 판정 제거(하드 링크) · 실패 때 대상 경로 unlink(다운로드 쓰기 실패) · 생성 뒤 스캔 생략(다운로드 경주) ·
  상한 `>` → `>=`(경계) · 루트 동일성 판정 생략(루트 링크) · 다운로드 계획의 `walkCeiling` 생략(승인 전 상한).

### ⚠ 착지했다 — **실물이 진실원이다**

실물은 `packages/core/src/transfer/local.ts` · `test/helpers/fake-local-fs.ts` · `transfer-local.test.ts` 다. 위 판정 순서와
인터페이스는 착지 뒤 여러 번 바뀌었다 — **지금의 순서는 `local.ts` 머리의 표다.** 스니펫 너머(또는 반대로):
- `LocalFs` 에 `rmdir` 이 있다 — 생성 뒤 스캔이 찾은 것이 디렉터리면(매달린 정션의 `wx` 가 만든 것) 그것으로 지운다.
- 업로드는 열기 **전에** `lstat` 으로 특수 파일(FIFO 등)을 거부하고, POSIX 의 읽기 열기는 `O_NONBLOCK` 이다(`openFlagsFor`) —
  막히는 `open` 이 서버 전체를 멈춘다.
- 키 자리는 **모든 플랫폼에서** 대소문자를 접고(위 시험 줄은 win32 페이크만 적었다 — macOS 기본 볼륨도 가리지 않는다), 없는
  키는 **가장 가까운 조상을 푼 자리**도 막는다(`~/.ssh` 가 링크일 때).
- 정체 집합에 디렉터리도 들고, 만든 것이 일반 파일이 아니면 쓰지 않는다.
- 생성 뒤 스캔은 찾은 이름이 **하나뿐**이고 정체 · 종류 · 빈 것을 이름으로 확인한 뒤에만 지운다 — 아니면 아무것도 지우지
  않고 "판정할 수 없다"(1-C 최종 검토 C1). 그래서 `walkCeiling` 은 정체마다 이름 **전부**를 돌려준다
  (`ReadonlyMap<string, readonly string[]>` — 위 서명은 낡았다).
- 다운로드 쓰기는 천장을 만들기 **전에** 풀고, 만든 뒤 없는 키 자리를 `lstat` 해 만든 정체면 쓰지도 지우지도 않는다
  (1-C 최종 검토 I1 — 위 "생성 뒤 스캔은 설정 트리만 걸으므로 이 자리는 경로 규칙만 막는다" 는 낡았다). `identityFile` 의
  `realpath` 실패는 ENOENT · ENOTDIR 만 "없는 키" 다.
- 업로드 버퍼는 제 크기로 새로 잡는다(`Buffer.concat` 은 작은 결과를 공유 풀에서 잘라 준다).

## Task 4: 연결 배선 꺼내기 — `connectReady`

터널 커넥터의 "준비될 때까지" 배선을 그대로 옮긴다. **채널을 열지 않는다**(라운드101 R2). exec 의 `openChannel` 은
건드리지 않는다 — [B-160]. 그 앞에 `createClient` 의 결함 하나를 먼저 고친다 — SFTP 가 처음으로 그것을 밟는다.

**Files:**
- Create: `packages/core/src/ssh/connect.ts`
- Modify: `packages/core/src/ssh/client.ts`
- Modify: `packages/core/src/ssh/tunnel-connect.ts`
- Test: `packages/core/test/connect.test.ts`
- Test: `packages/core/test/ssh-client.test.ts`

> **백로그**: [B-160](../backlog.md) 공유 배선의 이름은 `connectReady` 다 — exec 쪽 사본은 이 계획 밖이다 · [B-199](../backlog.md) `createClient` 가 SFTP 채널에서 ssh2 의 전역 객체를 거듭 감싼다 · 클라이언트는 `createClient` 만 만든다 · [B-177](../backlog.md) 연결 실패의 까닭(F95)

**Interfaces:**
- Consumes: `createClient` · `endClient` · `ALGORITHMS`(`client.ts`) · `connectReason` · `makeHostVerifier` · `hostKeyErrorOf` · `resolveAuth`
- Produces: `connectReady` · `Ready` · `ReadyClientLike` — 아래 코드의 서명

`createClient` 의 채널 방어는 `[channel, channel.stderr]` 를 감싸는데, SFTP 채널의 `stderr` 는 ssh2 모듈에 **하나뿐인** 평범한
객체다. 열 때마다 한 겹씩 쌓이고 끝난 연결을 붙든다. `client.ts` 의 그 반복문을 이렇게 바꾼다:

```ts
      // SFTP 채널의 `stderr` 는 ssh2 모듈에 하나뿐인 가짜다. 감싸면 여는 만큼 겹겹이 쌓이고 닫힌 연결까지 붙든다.
      const streams = channel.stderr instanceof EventEmitter ? [channel, channel.stderr] : [channel]
      for (const stream of streams) {
```

`connect.ts` 전문 — ssh2 를 가리키지 않는다(계획이 정한 것 1):

```ts
import { SentinelError } from '../errors.js'
import type { ResolvedHost } from '../inventory/types.js'
import { ALGORITHMS } from './client.js'
import { connectReason } from './connect-reason.js'
import { resolveAuth, type ConnectConfig } from './exec.js'
import { hostKeyErrorOf, makeHostVerifier } from './host-verifier.js'
import type { HostKeyStore } from './trust-store.js'

export type ReadyClientLike = {
  on(event: string, cb: (...args: never[]) => void): unknown
  connect(cfg: ConnectConfig): unknown
  destroy(): void
  end(): void
}

export type Ready<C> = {
  readonly client: C
  /** 선 뒤의 키 재협상에서 호스트키가 거절됐으면 그 오류다. 그냥 끊긴 것과 가르는 유일한 자리다(불변조건 2). */
  readonly hostKeyRefusal: () => SentinelError | undefined
}

/** 연결해 `ready` 까지만 간다. **채널을 열지 않는다** — 무엇을 여는지는 부르는 쪽의 게이트가 센다. */
export function connectReady<C extends ReadyClientLike>(
  makeClient: () => C,
  host: ResolvedHost,
  deps: { readonly store: HostKeyStore; readonly tenantId: string },
  opts: { readonly signal: AbortSignal; readonly timeoutMs: number },
): Promise<Ready<C>> {
  // 연결마다 새로 만든다. 재사용하면 앞 연결의 `outcome()` 을 뒤가 읽는다.
  const verifier = makeHostVerifier(deps.store, deps.tenantId, host.config)
  // 자원을 잡기 전에 실패시킨다.
  const auth = resolveAuth(host.config)
  const client = makeClient()

  return new Promise<Ready<C>>((resolve, reject) => {
    let settled = false
    const stop = (e: SentinelError): void => {
      if (settled) return
      settled = true
      opts.signal.removeEventListener('abort', onAbort)
      try {
        client.destroy()
      } catch {
        // 이미 죽은 소켓을 destroy 하는 것은 무해하다. 원래 오류를 가리지 않는다.
      }
      reject(e)
    }
    const fail = (err?: Error): void =>
      stop(hostKeyErrorOf(verifier.outcome(), connectReason(err), err && { why: err.message }))
    const onAbort = (): void => stop(new SentinelError('ABORTED', '연결 중 취소됐다'))

    if (opts.signal.aborted) {
      queueMicrotask(onAbort)
      return
    }
    opts.signal.addEventListener('abort', onAbort, { once: true })

    client.on('ready', () => {
      if (settled) return
      settled = true
      opts.signal.removeEventListener('abort', onAbort)
      resolve({
        client,
        hostKeyRefusal: () => {
          const last = verifier.outcome()
          return last === undefined || last.kind === 'ok' ? undefined : hostKeyErrorOf(last, '')
        },
      })
    })
    // `ready` 뒤에도 남아 있어야 한다 — 듣는 이 없는 `'error'` 는 프로세스를 죽인다. 원격이 TCP 를 안 놓아도 우리가 끊는다(B-169).
    client.on('error', (err?: Error) => {
      if (settled) client.destroy()
      else fail(err)
    })
    // 이 둘이 없으면 조용히 닫힌 소켓에서 영원히 기다린다(R31-03).
    client.on('close', () => fail())
    client.on('end', () => fail())

    try {
      client.connect({
        host: host.config.hostname,
        port: host.config.port,
        username: host.config.user,
        // hostHash 를 설정하지 않는다 — 그래야 key 가 원본 blob Buffer 다.
        hostVerifier: (key: Buffer) => verifier.verify(key),
        readyTimeout: opts.timeoutMs,
        algorithms: ALGORITHMS,
        ...auth,
      })
    } catch (e) {
      // 설정 오류는 이벤트가 아니라 여기로 온다. 놓치면 취소 리스너와 소켓이 남는다.
      if (e instanceof SentinelError) stop(e)
      else fail(e as Error)
    }
  })
}
```

터널 커넥터의 본문은 이것만 남는다:

```ts
    async connect(host, opts) {
      const { client, hostKeyRefusal } = await connectReady<TunnelClientLike>(deps.makeClient ?? createClient, host, deps, opts)
      return { client, uplink: uplinkOf(client), hostKeyRefusal, end: () => endClient(client) }
    },
```

- [ ] **Step 1: 실패 시험을 쓴다**
  - `ssh-client.test.ts` — 같은 프로세스에서 진짜 ssh2 서버에 SFTP 를 **세 번** 연다. 매번 `sftp.stderr.push` 가 같은 함수다
    (감싼 깊이 0 · B-199). 지금 코드에서는 서로 다른 함수 셋이다.
  - `connect.test.ts`(`tunnel-connect.test.ts` 의 페이크 모양을 따른다) — `hostVerifier` 가 실린다 · `algorithms` 가
    `ALGORITHMS` 다 · `readyTimeout === opts.timeoutMs` · 미등록 키 → `HOST_KEY_UNKNOWN` · `destroy` · `ready` 전 `close` 와 `end`
    각각 → 거부(매달리지 않는다 — 시험에 짧은 제한 시간) · 이미 취소된 시그널 → `ABORTED` · `connect` 0회 · `SSH_AUTH_SOCK`
    없는 agent 호스트 → `SSH_CONNECT_FAILED` · **`makeClient` 0회** · `connect` 가 **동기로 던진다** → 거부 · `destroy` 1회 ·
    취소 리스너가 남지 않는다 · 연결마다 다른 verifier · `ready` 뒤의 `error` 는 던지지 않고 `destroy` 한다 · `ready` 뒤
    verifier 가 다른 키를 거절하면 `hostKeyRefusal()` 이 `HOST_KEY_MISMATCH` 다.
  - 연결 실패의 까닭(F95) — `error` 로 `ECONNREFUSED` 를 주면 문장은 `connectReason` 의 것이고 원문은 `detail.why` 에 있다.
- [ ] **Step 2: 실패를 본다** — `npx vitest run --project unit packages/core/test/connect.test.ts packages/core/test/ssh-client.test.ts`
  → FAIL(모듈 없음 · 감싼 함수 셋).
- [ ] **Step 3: 구현한다** — 위 코드 셋. 동작을 바꾸지 않는다 — 바뀌는 것은 취소 문장 하나다(「터널 연결 중」 → 「연결 중」).
- [ ] **Step 4: 통과를 본다** — `npx vitest run --project unit packages/core/test/connect.test.ts packages/core/test/ssh-client.test.ts packages/core/test/tunnel-connect.test.ts packages/core/test/ssh-adapter.test.ts packages/mcp-server/test/tunnel-wiring.test.ts`
  → 전부 PASS. **뒤의 셋은 한 줄도 고치지 않는다** — 게이트 4 가 그대로 초록이어야 한다(설계 §8).
- [ ] **Step 5: 커밋** — `npm run check && git add … && git commit -m "refactor(1-C): 터널 커넥터의 연결 배선을 connectReady 로 꺼낸다 — 전송이 같이 부른다 (B-199)"`
- [ ] **Step 6: mutant** — `EventEmitter` 거르기 제거 · `close` 리스너 제거 · verifier 재사용(모듈 수준 하나) · `readyTimeout`
  미전달 · `algorithms` 미전달 · `resolveAuth` 를 `makeClient` 뒤로 · `connect` 의 `try` 제거 · `why` 제거 — 각각 위 시험 하나가
  죽인다. 같은 mutant 를 걸었을 때 `tunnel-connect.test.ts` 도 같이 죽는지 본다(한 배선).

### ⚠ 착지했다 — **실물이 진실원이다**

실물은 `packages/core/src/ssh/connect.ts` · `client.ts` · `tunnel-connect.ts` 와 `connect.test.ts` · `ssh-client.test.ts` 다. 위
Step 3 은 바뀌는 동작이 취소 문장 하나라고 적었는데 하나 더 있다 — ssh2 의 `connect` 가 동기로 던지면 이제 까닭을 단
거부이고 연결과 취소 리스너를 정리한다. 전에는 코드 없는 예외가 그대로 나갔다.

## Task 5: SFTP 어댑터 — 연결 · 확장 · 풀어 본 포함 · 업로드

**Files:**
- Create: `packages/core/src/ssh/sftp.ts`
- Create: `packages/core/test/helpers/loopback-sshd.ts`
- Modify: `packages/core/src/transfer/limits.ts`
- Modify: `packages/core/src/audit/chain.ts`
- Modify: `packages/core/src/errors.ts`
- Test: `packages/core/test/sftp-adapter.test.ts`
- Test: `packages/core/test/error-codes.test.ts`

> **백로그**: [B-154](../backlog.md) 모든 업로드는 임시 이름(`wx`) + `posix-rename` · 확장이 없으면 보내기 전에 던진다 · 남는 임시 파일을 치운다 · rename 성공을 "승인된 바이트가 그 경로에 있다" 로 기록하지 않는다 · [B-156](../backlog.md) rename 직전 sha256 재확인이 런타임 집행자다 · [B-177](../backlog.md) 정리 · 링크 이름 · 모드 · 조각 · 답 없는 rename · [B-199](../backlog.md) `realpath` 답의 정제

**Interfaces:**
- Consumes: `redeemTicket` · `tempNameOf`(Task 1) · `remoteUnder`(Task 2) · `connectReady`(Task 4) · `canonicalAbsPathIssue`
- Produces: 아래 코드의 `export` 전부

**실패 계약**: 어댑터는 `SentinelError` 로만 거부하고, 그 `detail` 은 `stage`(`TransferStage`) · `remoteResolved`(얻었을 때) ·
`tempLeft`(못 지웠을 때) · `placed: 'unknown'`(rename 의 답을 못 받았을 때) · `why`(원문) · 연결 실패면 `connectReady` 가 준
`known`/`offered`/`fingerprint`/`keyType` 만 갖는다. **`message` 에 풀린 경로를 싣지 않는다**(설계 §3-1).

순서 · 모드 · 정리의 까닭은 설계 §3-3 이 갖는다. `limits.ts` 에 상수 둘:

```ts
/** 한 요청에 싣는 바이트. ssh2 가 OpenSSH 로 보는 서버에서 둘로 나뉘지 않는 가장 큰 값이다(설계 §10). */
export const SFTP_CHUNK_BYTES = 260_096
/** 실패한 뒤 임시 파일을 지우는 데 쓰는 시간. 전송의 시한과 별개다 — 시한이 끝난 뒤에 도는 일이다. */
export const TRANSFER_CLEANUP_MS = 5_000
```

`chain.ts` 는 `transfer.end.outcome` 에 `'unknown'` 을 더한다(설계 §7). `errors.ts` 의 `SFTP_UNSUPPORTED` 주석은 "지금은 확장 없음이다" 를
"SFTP 서브시스템이 없거나 확장이 없다" 로 고친다. `sftp.ts` 전문(다운로드는 Task 6 이 더한다) — ssh2 를
가리키지 않는다:

```ts
import { createHash } from 'node:crypto'
import { posix } from 'node:path'
import { canonicalAbsPathIssue } from '../config/schema.js'
import { SentinelError } from '../errors.js'
import type { ResolvedHost } from '../inventory/types.js'
import type { TransferStage } from '../audit/chain.js'
import { SFTP_CHUNK_BYTES, TRANSFER_CLEANUP_MS, tempNameOf } from '../transfer/limits.js'
import { remoteUnder } from '../transfer/paths.js'
import { redeemTicket, type TicketGrant, type TransferTicket } from '../transfer/ticket.js'
import { createClient, endClient } from './client.js'
import { connectReady, type Ready, type ReadyClientLike } from './connect.js'
import type { HostKeyStore } from './trust-store.js'

export type SftpStatsLike = {
  isFile(): boolean
  isSymbolicLink(): boolean
  readonly mode?: number
  readonly size?: number
}
type Done = (err?: Error) => void
type Got<T> = (err: Error | undefined, value: T) => void
/** ssh2 `SFTPWrapper` 중 우리가 부르는 것만. **일반 `rename` 을 두지 않는다.** */
export type SftpWrapperLike = {
  readonly _extensions?: Readonly<Record<string, string>>
  on(event: string, cb: (...args: never[]) => void): unknown
  realpath(p: string, cb: Got<string>): void
  lstat(p: string, cb: Got<SftpStatsLike>): void
  open(p: string, flags: 'wx' | 'r', attrs: { readonly mode?: number }, cb: Got<Buffer>): void
  write(h: Buffer, buf: Buffer, off: number, len: number, pos: number, cb: Done): void
  read(h: Buffer, buf: Buffer, off: number, len: number, pos: number, cb: Got<number>): void
  fstat(h: Buffer, cb: Got<SftpStatsLike>): void
  fsetstat(h: Buffer, attrs: { readonly mode: number }, cb: Done): void
  close(h: Buffer, cb: Done): void
  unlink(p: string, cb: Done): void
  ext_openssh_rename(from: string, to: string, cb: Done): void
  end(): void
}
export type SftpClientLike = ReadyClientLike & { sftp(cb: Got<SftpWrapperLike>): unknown }

/** 시험 전용. 제품 배선은 넘기지 않는다. */
export type StageHooks = {
  readonly afterContain?: () => Promise<void>
  readonly beforeRename?: () => Promise<void>
}
export type TransferOpts = { readonly timeoutMs: number; readonly hooks?: StageHooks }
export type UploadDone = { readonly remoteResolved: string; readonly bytes: number; readonly sha256: string }
export type TransferAdapter = {
  upload(host: ResolvedHost, ticket: TransferTicket, signal: AbortSignal, opts: TransferOpts): Promise<UploadDone>
}

const POSIX_RENAME = 'posix-rename@openssh.com'
const NO_SUCH_FILE = 2
/** 원격이 답한 오류에만 있는 상태 번호. 없으면 답을 **못 받은** 것이다. */
const statusOf = (e: unknown): number | undefined => {
  const code = (e as { readonly code?: unknown } | undefined)?.code
  return typeof code === 'number' ? code : undefined
}

const UNRESOLVED =
  '원격 경로를 풀 수 없다 — 파일(업로드면 부모 폴더)이 없거나, 폴더 자리에 파일이 있거나, 링크가 끊겼거나 돈다. 폴더는 만들지 않는다'
const NOT_A_FILE = '원격 대상이 일반 파일이 아니다 — 폴더 · 장치 · FIFO 는 전송하지 않는다'
const NO_SFTP = '서버가 SFTP 를 열어 주지 않는다 — sftp 서브시스템이 켜져 있는지 운영자가 확인해야 한다'
const IS_LINK = '그 원격 이름은 심볼릭 링크다 — 링크가 가리키는 다른 파일이 바뀌므로 올리지 않는다. 실제 파일의 경로로 다시 부르라'
const MAYBE_PLACED = '이름이 이미 바뀌었을 수 있다 — 원격 파일을 확인하기 전에 다시 올리지 마라'
/** 답은 왔는데 있어야 할 것이 없다. 짐작해 이어 가지 않는다. */
const malformed = (missing: string): SentinelError => new SentinelError('TRANSFER_FAILED', `원격의 답에 ${missing} 없다 — 전송을 멈췄다`)

/** 지금 어디인가. 실패하면 이것이 그대로 `detail` 이 된다. */
type Progress = {
  stage: TransferStage
  remoteResolved?: string
  /** 원격에 있을 수 있는 임시 이름. **보낼 때** 적는다 — 답을 못 받아도 파일은 생겼을 수 있고, 안 보냈으면 없다. */
  temp?: string
  handle?: Buffer
  /** rename 을 보냈고 아직 답을 모른다. */
  renaming?: boolean
}

type Ask = <T>(send: (cb: (err: Error | undefined, value?: T) => void) => void) => Promise<T>

/**
 * **답이 안 올 수 있는 요청을 약속으로 바꾼다.** ssh2 는 채널이 닫힐 때 기다리던 콜백은 불러 주지만, 닫힌 채널에
 * 보낸 요청은 조용히 버리고 콜백도 부르지 않는다. 그래서 끝을 직접 듣고 그 뒤로는 보내지 않는다.
 */
function askerOf(): {
  readonly gone: () => boolean
  readonly watch: (sftp: SftpWrapperLike) => void
  readonly until: (halt: AbortSignal) => Ask
} {
  let gone = false
  return {
    gone: () => gone,
    watch: (sftp) => {
      for (const event of ['error', 'end', 'close']) sftp.on(event, () => void (gone = true))
    },
    until: (halt) => (send) =>
      new Promise((resolve, reject) => {
        if (gone || halt.aborted) return reject(new Error('보내지 않았다'))
        const onHalt = (): void => reject(new Error('기다리기를 멈췄다'))
        halt.addEventListener('abort', onHalt, { once: true })
        try {
          send((err, value) => {
            halt.removeEventListener('abort', onHalt)
            if (err) reject(err)
            else resolve(value as never)
          })
        } catch (e) {
          halt.removeEventListener('abort', onHalt)
          reject(e instanceof Error ? e : new Error(String(e)))
        }
      }),
  }
}

/** `remote` 를 `sftp` 라고 부르지 않는다 — 채널을 여는 `client.sftp` 하나만 세는 구조 게이트가 흐려진다. */
type Session = { readonly remote: SftpWrapperLike; readonly ask: Ask; readonly at: Progress; readonly hooks: StageHooks }

/** `realpath` 의 답은 원격이 고른 글자다. 정규형 절대 경로가 아니면 포함 판정에 넣지 않는다. */
async function resolved(s: Session, p: string): Promise<string> {
  const answer = await s.ask<unknown>((cb) => s.remote.realpath(p, cb))
  if (typeof answer !== 'string' || canonicalAbsPathIssue(answer) !== undefined) {
    throw malformed('정규형 절대 경로가')
  }
  return answer
}

/** 성공이라면서 속성이 없는 답을 "그런 파일이 없다" 로 읽지 않는다 — 그러면 링크를 못 보고 그 위에 올린다. */
async function statted(s: Session, send: (cb: Got<SftpStatsLike>) => void): Promise<SftpStatsLike & { readonly mode: number }> {
  const st = await s.ask<SftpStatsLike | undefined>(send)
  if (typeof st?.mode !== 'number') throw malformed('파일의 종류와 모드가')
  return st as SftpStatsLike & { readonly mode: number }
}

async function contained(s: Session, target: string, rootReal: string): Promise<void> {
  s.at.stage = 'contain'
  s.at.remoteResolved = target
  if (!remoteUnder(target, rootReal)) {
    throw new SentinelError('PATH_OUTSIDE_ROOT', '원격 경로를 풀면 transfer.remoteRoots 아래가 아니다')
  }
  await s.hooks.afterContain?.()
  s.at.stage = 'open'
}

async function opened(s: Session, p: string, flags: 'wx' | 'r', attrs: { readonly mode?: number }): Promise<Buffer> {
  try {
    const handle = await s.ask<unknown>((cb) => {
      if (flags === 'wx') s.at.temp = p
      s.remote.open(p, flags, attrs, cb)
    })
    if (!Buffer.isBuffer(handle)) throw malformed('파일 핸들이')
    s.at.handle = handle
    return handle
  } catch (e) {
    // 원격이 안 된다고 **답했으면** 만들어지지 않았다. 답을 못 받았으면 만들어졌을 수 있다.
    if (statusOf(e) !== undefined) delete s.at.temp
    throw e
  }
}

async function closed(s: Session, handle: Buffer): Promise<void> {
  await s.ask((cb) => s.remote.close(handle, cb))
  delete s.at.handle
}

/** `rwx` 아홉 비트. 특수 비트는 옮기지 않는다(설계 §3-3). */
const permissionsOf = (st: { readonly mode: number }): number => st.mode & 0o777

/** **이 폴더에서 새 파일이 받는 모드.** umask 를 묻는 요청은 없으므로 모드 없이 빈 파일을 만들어 읽고 지운다. */
async function defaultMode(s: Session, temp: string): Promise<number> {
  const probe = await opened(s, temp, 'wx', {})
  const mode = permissionsOf(await statted(s, (cb) => s.remote.fstat(probe, cb)))
  await closed(s, probe)
  await s.ask((cb) => s.remote.unlink(temp, cb))
  delete s.at.temp
  return mode
}

async function uploadIn(s: Session, grant: TicketGrant & { readonly data: Buffer }): Promise<UploadDone> {
  s.at.stage = 'sftp'
  if (s.remote._extensions?.[POSIX_RENAME] !== '1') {
    throw new SentinelError('SFTP_UNSUPPORTED', `서버가 ${POSIX_RENAME} 확장을 광고하지 않는다 — 아무것도 만들지 않았다`)
  }
  s.at.stage = 'realpath'
  const rootReal = await resolved(s, grant.remoteRoot)
  // **마지막 이름은 풀지 않는다** — 풀면 그것이 링크여도 가리키는 파일만 보인다(후속 계획 결정 6).
  const dirReal = await resolved(s, posix.dirname(grant.remotePath))
  const target = posix.join(dirReal, posix.basename(grant.remotePath))
  await contained(s, target, rootReal)

  const before = await statted(s, (cb) => s.remote.lstat(target, cb)).catch((e: unknown) => {
    if (statusOf(e) === NO_SUCH_FILE) return undefined
    throw e
  })
  if (before?.isSymbolicLink()) throw new SentinelError('TRANSFER_SOURCE_INVALID', IS_LINK)
  if (before && !before.isFile()) throw new SentinelError('TRANSFER_SOURCE_INVALID', NOT_A_FILE)

  const temp = posix.join(dirReal, tempNameOf(grant.transferId))
  const mode = before === undefined ? await defaultMode(s, temp) : permissionsOf(before)
  const handle = await opened(s, temp, 'wx', { mode: 0o600 })
  s.at.stage = 'write'
  const sent = createHash('sha256')
  for (let pos = 0; pos < grant.data.length; pos += SFTP_CHUNK_BYTES) {
    const chunk = grant.data.subarray(pos, pos + SFTP_CHUNK_BYTES)
    await s.ask((cb) => s.remote.write(handle, chunk, 0, chunk.length, pos, cb))
    sent.update(chunk)
  }
  // 바이트를 다 쓴 뒤 · 이름을 놓기 전이다. 앞이면 쓰는 동안 남이 읽고, 뒤면 0600 인 파일이 잠깐 서비스된다.
  await s.ask((cb) => s.remote.fsetstat(handle, { mode }, cb))
  await closed(s, handle)

  s.at.stage = 'rename'
  const sha256 = sent.digest('hex')
  if (sha256 !== grant.sha256) throw new SentinelError('INTERNAL', '올린 바이트가 승인된 바이트와 다르다 — 이름을 놓지 않았다')
  await s.hooks.beforeRename?.()
  await s.ask((cb) => {
    s.at.renaming = true
    s.remote.ext_openssh_rename(temp, target, cb)
  })
  return { remoteResolved: target, bytes: grant.data.length, sha256 }
}

/** 표가 이 방향의 것이고 재료를 갖췄는가. **연결 전에** 본다 — 표는 호스트만 묶는다. */
function checkGrant(grant: TicketGrant, direction: 'upload' | 'download'): void {
  if (grant.direction !== direction) throw new SentinelError('INTERNAL', '전송 표의 방향이 부른 것과 다르다')
  if (!/^[0-9a-f]{32}$/.test(grant.transferId)) throw new SentinelError('INTERNAL', '전송 id 가 32자 hex 가 아니다')
  if (direction === 'upload' && (grant.data === undefined || grant.sha256 === undefined)) {
    throw new SentinelError('INTERNAL', '업로드 표에 바이트나 sha256 이 없다')
  }
}

const sentenceOf = (at: Progress, e: unknown): string => {
  const status = statusOf(e)
  if (status === NO_SUCH_FILE && (at.stage === 'realpath' || at.stage === 'open')) return UNRESOLVED
  return `원격 전송이 ${at.stage} 단계에서 실패했다 (${status === undefined ? '연결이 끊겼거나 답이 없다' : `상태 ${String(status)}`})`
}

export function createSsh2TransferAdapter(deps: {
  readonly store: HostKeyStore
  readonly tenantId: string
  readonly makeClient?: () => SftpClientLike
}): TransferAdapter {
  const makeClient = deps.makeClient ?? ((): SftpClientLike => createClient() as unknown as SftpClientLike)

  const run = async <T>(
    host: ResolvedHost,
    grant: TicketGrant,
    signal: AbortSignal,
    opts: TransferOpts,
    body: (s: Session) => Promise<T>,
  ): Promise<T> => {
    const at: Progress = { stage: 'connect' }
    const halt = new AbortController()
    let stopped: 'TIMEOUT' | 'ABORTED' | undefined
    const stop = (why: 'TIMEOUT' | 'ABORTED'): void => {
      stopped ??= why
      halt.abort()
    }
    const onAbort = (): void => stop('ABORTED')
    // 시한은 연결부터 rename 까지 하나다. ssh2 의 `readyTimeout` 보다 먼저 건다 — 같은 때에 울리면 앞선 것이 이긴다.
    const timer = setTimeout(() => stop('TIMEOUT'), opts.timeoutMs)
    if (signal.aborted) onAbort()
    else signal.addEventListener('abort', onAbort, { once: true })

    let ready: Ready<SftpClientLike> | undefined
    let asker: ReturnType<typeof askerOf> | undefined
    let sftp: SftpWrapperLike | undefined
    try {
      ready = await connectReady(makeClient, host, deps, { signal: halt.signal, timeoutMs: opts.timeoutMs })
      const { client } = ready
      at.stage = 'sftp'
      asker = askerOf()
      const ask = asker.until(halt.signal)
      const { watch } = asker
      let cut = false
      for (const event of ['error', 'end', 'close']) client.on(event, () => void (cut = true))
      const channel = await ask<SftpWrapperLike>((cb) =>
        client.sftp((err, opened) => {
          // 콜백 **안에서** 듣는다. 약속이 풀린 뒤에 들으면 그 사이의 끝을 놓치고 다음 요청이 매달린다.
          if (err === undefined) watch(opened)
          // ssh2 는 거절에도 끊김에도 번호 없는 오류를 준다. 연결이 살아 있으면 서버가 안 된다고 한 것이다.
          cb(err === undefined || cut ? err : new SentinelError('SFTP_UNSUPPORTED', NO_SFTP, { why: err.message }), opened)
        }),
      )
      sftp = channel
      const result = await body({ remote: channel, ask, at, hooks: opts.hooks ?? {} })
      channel.end()
      endClient(client)
      return result
    } catch (e) {
      // 정리하는 동안 울린 시한이 진짜 원인을 덮지 않게 먼저 적는다.
      const ended = stopped
      // 정리는 끊기 **전에** 한다 — 끊은 뒤의 unlink 는 나가지 않는다.
      const swept = await sweep(at, sftp, asker)
      ready?.client.destroy()
      // 원격이 rename 에 답했으면 결말을 안다. 못 받았어도 임시 이름을 지웠으면 rename 은 없었다.
      const maybePlaced = at.renaming === true && statusOf(e) === undefined && swept !== 'removed'
      const why = e instanceof Error ? e.message : String(e)
      const known =
        ended === 'TIMEOUT'
          ? new SentinelError('TIMEOUT', `시한 안에 전송을 마치지 못했다 (${at.stage})`)
          : ended === 'ABORTED'
            ? new SentinelError('ABORTED', '전송이 취소됐다')
            : (ready?.hostKeyRefusal() ??
              (e instanceof SentinelError ? e : new SentinelError('TRANSFER_FAILED', sentenceOf(at, e), { why })))
      throw new SentinelError(known.code, maybePlaced ? `${known.message}. ${MAYBE_PLACED}` : known.message, {
        ...known.detail,
        stage: at.stage,
        ...(at.remoteResolved === undefined ? {} : { remoteResolved: at.remoteResolved }),
        ...(maybePlaced ? { placed: 'unknown' } : {}),
        ...(at.temp !== undefined && swept === 'left' ? { tempLeft: at.temp } : {}),
      })
    } finally {
      clearTimeout(timer)
      signal.removeEventListener('abort', onAbort)
    }
  }

  return Object.freeze({
    async upload(host: ResolvedHost, ticket: TransferTicket, signal: AbortSignal, opts: TransferOpts) {
      const grant = redeemTicket(ticket, host)
      checkGrant(grant, 'upload')
      return run(host, grant, signal, opts, (s) => uploadIn(s, grant as TicketGrant & { readonly data: Buffer }))
    },
  })
}

/**
 * **임시 파일을 치운다.** 채널이 살아 있을 때만 되므로 `destroy` 앞이고, 답하지 않는 원격을 끝없이 기다리지 않는다.
 *
 *   removed  지웠다            absent  그런 이름이 없다(만들지 않았거나 rename 이 가져갔다)
 *   left     남았거나 모른다
 */
async function sweep(
  at: Progress,
  sftp: SftpWrapperLike | undefined,
  asker: ReturnType<typeof askerOf> | undefined,
): Promise<'removed' | 'absent' | 'left'> {
  const { temp, handle } = at
  if (temp === undefined) return 'absent'
  if (sftp === undefined || asker === undefined || asker.gone()) return 'left'
  const late = new AbortController()
  const timer = setTimeout(() => late.abort(), TRANSFER_CLEANUP_MS)
  const ask = asker.until(late.signal)
  try {
    if (handle !== undefined) void ask((cb) => sftp.close(handle, cb)).catch(() => undefined)
    await ask((cb) => sftp.unlink(temp, cb))
    return 'removed'
  } catch (e) {
    return statusOf(e) === NO_SUCH_FILE ? 'absent' : 'left'
  } finally {
    clearTimeout(timer)
  }
}
```

시험 서버 `helpers/loopback-sshd.ts` 전문 — Task 7 · 10 도 이것을 쓴다. Task 4 ~ 6 의 코드는 이 문서에서 뽑은 그대로 형 검사와
lint 를 지났고, Step 1 의 목록을 이 서버에 돌려 봤다(2026-12-27 · Windows · ssh2 1.17.0). 진짜 `sftp-server` 는 Task 11 이 본다:

```ts
import { once } from 'node:events'
import { connect, createServer, type AddressInfo } from 'node:net'
import { posix } from 'node:path'
import ssh2, { type Attributes, type Connection, type SFTPWrapper } from 'ssh2'

/**
 * **메모리 파일시스템을 가진 진짜 ssh2 서버.** 프로토콜 왕복은 진짜고 파일만 가짜다.
 *
 * OpenSSH `sftp-server` 에서 옮긴 성질 — `realpath` 는 마지막 이름이 없어도 답한다 · 모드 없는 `open` 은
 * `0666 & ~umask` · 모드 있는 `open` 은 `mode & ~umask` · `fsetstat` 은 umask 를 안 탄다. 진짜와 같은지는
 * 실 sshd 통합 시험이 본다.
 *
 * ⚠ ssh2 서버는 확장을 광고하지 못한다. `posix-rename` 광고는 클라이언트 쪽에서 넣는다(`advertised`).
 * ⚠ 연결은 ssh2 의 `'connection'` 으로 세지 않는다 — 상대 배너를 받은 뒤에야 난다. 원시 수락을 세고, 0 을 단언하기
 * 전에 `barrier()` 를 기다린다. 같은 리스너의 수락은 차례대로라 먼저 시작된 연결은 먼저 보인다.
 */
const { STATUS_CODE, OPEN_MODE } = ssh2.utils.sftp
const TYPE = { file: 0o100000, dir: 0o040000, link: 0o120000, fifo: 0o010000 } as const

export type Node = { kind: keyof typeof TYPE; mode: number; data: Buffer; target?: string }
export type LoopbackSshd = {
  port: number
  readonly nodes: Map<string, Node>
  /** 서버가 받은 요청. `OPEN /srv/a wx 600` 처럼 적는다. */
  readonly ops: string[]
  /** 이 요청에는 답하지 않는다. */
  readonly mute: Set<string>
  /** 요청이 처리되기 직전에 부른다. `true` 를 돌려주면 처리하지 않는다. */
  before: (op: string, sftp: SFTPWrapper, id: number) => boolean | undefined
  umask: number
  /** 원시 TCP 수락. 장벽도 하나로 센다. */
  accepts: number
  sessions: number
  execs: number
  closed: number
  conn: Connection | undefined
  /** 자기 연결이 수락될 때까지 기다린다. */
  barrier(): Promise<void>
  close(): void
}

class Status extends Error {
  constructor(readonly status: number) {
    super(`status ${String(status)}`)
  }
}

export const file = (text = '', mode = 0o644): Node => ({ kind: 'file', mode, data: Buffer.from(text) })
export const dir = (): Node => ({ kind: 'dir', mode: 0o755, data: Buffer.alloc(0) })
export const link = (target: string): Node => ({ kind: 'link', mode: 0o777, data: Buffer.alloc(0), target })
export const fifo = (): Node => ({ kind: 'fifo', mode: 0o644, data: Buffer.alloc(0) })

export async function startLoopbackSshd(hostKey: string, tree: Record<string, Node>, ident = 'OpenSSH_9.6'): Promise<LoopbackSshd> {
  const nodes = new Map<string, Node>([['/', dir()], ...Object.entries(tree)])
  const real = (p: string, lastMayMiss: boolean, hops = 0): string => {
    if (hops > 20) throw new Status(STATUS_CODE.NO_SUCH_FILE)
    let at = '/'
    const parts = p.split('/').filter((x) => x !== '')
    for (const [i, part] of parts.entries()) {
      if (nodes.get(at)?.kind !== 'dir') throw new Status(STATUS_CODE.NO_SUCH_FILE)
      const next = posix.join(at, part)
      const node = nodes.get(next)
      if (node?.kind === 'link') return real(posix.join(posix.resolve(at, node.target ?? ''), ...parts.slice(i + 1)), lastMayMiss, hops + 1)
      if (node === undefined && !(lastMayMiss && i === parts.length - 1)) throw new Status(STATUS_CODE.NO_SUCH_FILE)
      at = next
    }
    return at
  }
  /** 마지막 이름만 안 푼 경로 — `lstat` · `rename` · `unlink` 가 쓰는 자리다. */
  const named = (p: string): string => {
    const parent = real(posix.dirname(p), false)
    if (nodes.get(parent)?.kind !== 'dir') throw new Status(STATUS_CODE.NO_SUCH_FILE)
    return posix.join(parent, posix.basename(p))
  }
  const get = (p: string): Node => {
    const node = nodes.get(p)
    if (node === undefined) throw new Status(STATUS_CODE.NO_SUCH_FILE)
    return node
  }
  const attrsOf = (n: Node): Attributes => ({ mode: TYPE[n.kind] | n.mode, size: n.data.length, uid: 0, gid: 0, atime: 0, mtime: 0 })

  const fs: LoopbackSshd = {
    port: 0, nodes, ops: [], mute: new Set(), before: () => undefined, umask: 0o022,
    accepts: 0, sessions: 0, execs: 0, closed: 0, conn: undefined,
    barrier: async () => {
      const sock = connect(fs.port, '127.0.0.1')
      await once(sock, 'connect')
      while (!accepted.has(sock.localPort)) await new Promise((r) => setImmediate(r))
      sock.destroy()
    },
    close: () => void tcp.close(),
  }
  const serve = (sftp: SFTPWrapper): void => {
    const handles = new Map<number, Node>()
    let nextHandle = 0
    const held = (h: Buffer): Node => {
      const node = handles.get(h.readUInt32BE(0))
      if (node === undefined) throw new Status(STATUS_CODE.FAILURE)
      return node
    }
    const on = (name: string, label: (...a: never[]) => string, run: (id: number, ...a: never[]) => void): void => {
      sftp.on(name as 'OPEN', ((id: number, ...args: never[]) => {
        const op = `${name} ${label(...args)}`.trimEnd()
        fs.ops.push(op)
        if (fs.before(op, sftp, id) === true || fs.mute.has(name)) return
        try {
          run(id, ...args)
        } catch (e) {
          if (!(e instanceof Status)) throw e
          sftp.status(id, e.status)
        }
      }) as never)
    }
    const ok = (id: number): void => sftp.status(id, STATUS_CODE.OK)
    const same = (p: string): string => p

    on('REALPATH', same, (id, p: string) => sftp.name(id, [{ filename: real(p, true), longname: '', attrs: {} as Attributes }]))
    on('LSTAT', same, (id, p: string) => sftp.attrs(id, attrsOf(get(named(p)))))
    on('OPEN', (p: string, flags: number, attrs: Partial<Attributes>) =>
      `${p} ${(flags & OPEN_MODE.EXCL) === 0 ? 'r' : 'wx'} ${attrs.mode === undefined ? '-' : (attrs.mode & 0o7777).toString(8)}`,
    (id, p: string, flags: number, attrs: Partial<Attributes>) => {
      let node: Node
      if ((flags & OPEN_MODE.EXCL) === 0) node = get(real(p, false))
      else {
        const at = named(p)
        if (nodes.has(at)) throw new Status(STATUS_CODE.FAILURE)
        node = file('', (attrs.mode ?? 0o666) & 0o777 & ~fs.umask)
        nodes.set(at, node)
      }
      const h = Buffer.alloc(4)
      h.writeUInt32BE((nextHandle += 1), 0)
      handles.set(nextHandle, node)
      sftp.handle(id, h)
    })
    on('FSTAT', () => '', (id, h: Buffer) => sftp.attrs(id, attrsOf(held(h))))
    on('FSETSTAT', (_h: Buffer, a: Attributes) => (a.mode & 0o7777).toString(8), (id, h: Buffer, a: Attributes) => {
      held(h).mode = a.mode & 0o7777
      ok(id)
    })
    on('WRITE', (_h: Buffer, at: number, d: Buffer) => `${String(at)}+${String(d.length)}`, (id, h: Buffer, at: number, d: Buffer) => {
      const node = held(h)
      node.data = Buffer.concat([node.data.subarray(0, at), d])
      ok(id)
    })
    on('READ', (_h: Buffer, at: number, len: number) => `${String(at)}+${String(len)}`, (id, h: Buffer, at: number, len: number) => {
      const part = held(h).data.subarray(at, at + len)
      if (part.length === 0) throw new Status(STATUS_CODE.EOF)
      sftp.data(id, part)
    })
    on('CLOSE', () => '', (id, h: Buffer) => {
      held(h)
      handles.delete(h.readUInt32BE(0))
      ok(id)
    })
    on('REMOVE', same, (id, p: string) => {
      get(named(p))
      nodes.delete(named(p))
      ok(id)
    })
    on('EXTENDED', same, (id, _name: string, raw: Buffer) => {
      const len = raw.readUInt32BE(0)
      const [from, to] = [raw.toString('utf8', 4, 4 + len), raw.toString('utf8', 8 + len)].map(named) as [string, string]
      nodes.set(to, get(from))
      nodes.delete(from)
      ok(id)
    })
  }
  const server = new ssh2.Server({ hostKeys: [hostKey], ident }, (c) => {
    fs.conn = c
    c.on('error', () => undefined)
    c.on('close', () => void (fs.closed += 1))
    // 비밀번호는 시험 서버에서도 받지 않는다(불변조건 6).
    c.on('authentication', (a) => (a.method === 'publickey' ? a.accept() : a.reject(['publickey'])))
    c.on('session', (accept) => {
      fs.sessions += 1
      const session = accept()
      session.on('exec', () => void (fs.execs += 1))
      session.on('sftp', (ok) => {
        const sftp = ok()
        if (fs.before('SFTP', sftp, 0) !== true) serve(sftp)
      })
    })
  })
  const accepted = new Set<number | undefined>()
  const tcp = createServer((sock) => {
    fs.accepts += 1
    accepted.add(sock.remotePort)
    sock.on('error', () => undefined)
    server.injectSocket(sock)
  })
  await new Promise<void>((r) => tcp.listen(0, '127.0.0.1', () => r()))
  return Object.assign(fs, { port: (tcp.address() as AddressInfo).port })
}

/** 서버가 확장을 광고한 것처럼 만든다. 실제 rename 요청은 그대로 서버에 간다. */
export function advertised<C extends { sftp: unknown }>(client: C, value = '1'): C {
  const open = (client.sftp as (cb: (e: Error | undefined, s: { _extensions: object }) => void) => unknown).bind(client)
  client.sftp = (cb: (e: Error | undefined, s: { _extensions: object }) => void) =>
    open((e, s) => {
      if (e === undefined) s._extensions = { 'posix-rename@openssh.com': value }
      cb(e, s)
    })
  return client
}
```

- [ ] **Step 1: 실패 시험을 쓴다** — `sftp-adapter.test.ts` 는 페이크 클라이언트가 아니라 위 서버에 **진짜 어댑터**를 붙인다
  (`makeClient: () => advertised(createClient())`). 단언은 서버의 `ops` 와 `nodes` 로 한다.
  - 표 없음 · 위조 · 재사용 · 방향이 다른 표 · `data` 나 `sha256` 이 없는 업로드 표 · `transferId` 가 32 hex 가 아닌 표(`'../x'` ·
    대문자 hex) → `INTERNAL` · `barrier()` 뒤 `accepts === 1`(장벽뿐).
  - **확장 없음**(광고하지 않음 · 값이 `'2'`) → `SFTP_UNSUPPORTED` · `stage: 'sftp'` · `ops` 가 빈 배열(설계 §12-6).
  - **SFTP 를 열어 주지 않는 서버** — 세션은 받고 `sftp` 요청을 거절한다 → `SFTP_UNSUPPORTED` · `stage: 'sftp'` · 까닭은 `detail.why`. 채널
    자체를 거절해도 같다.
  - 다른 호스트키 → `HOST_KEY_MISMATCH` · `ops` 가 빈 배열. **전송 중 키 재협상**에서 거절(`WRITE` 를 받은 서버가 `rekey()` ·
    저장소의 키는 그 앞에 바뀐다) → `TRANSFER_FAILED` 가 아니라 `HOST_KEY_MISMATCH`.
  - **링크 이름**(F351 · 결정 6) — 루트 안의 `ln → real` 로 올린다 → `TRANSFER_SOURCE_INVALID` · `OPEN` 0회 · `real` 의 바이트와
    링크가 그대로다. 판정 **뒤에** 깔린 링크(`beforeRename`)는 이름만 바뀌고 밖의 파일은 그대로다.
  - 중간 디렉터리 링크 — 루트 안이면 따라가고(`remoteResolved` 가 풀린 자리) 밖이면 `PATH_OUTSIDE_ROOT` · `message` 에 풀린 경로가
    없다. 루트 자체가 링크(`/srv/app → /data/app`)여도 통과한다.
  - 대상이 디렉터리 · FIFO → `TRANSFER_SOURCE_INVALID` · `stage: 'open'` · `OPEN` 0회(설계 §12-7).
  - **덮어쓰기의 모드**(F98 · F356 · 결정 7) — `600` · `755` · `664` 가 그대로 남고 임시는 언제나 `OPEN … wx 600` 이다. `4755` 는
    `755` 가 된다.
  - **새 파일의 모드**(결정 7) — umask `022` · `027` · `077` · `002` → `644` · `640` · `600` · `664`. 요청 순서가 정확히 `OPEN · FSTAT ·
    CLOSE · REMOVE · OPEN · WRITE · FSETSTAT · CLOSE · EXTENDED` 이고 `WRITE` 앞의 `OPEN` 이 `600` 이다.
  - **조각**(F354 · F97) — `SFTP_CHUNK_BYTES * 2 + 1` 바이트 → 서버가 받은 `WRITE` 가 정확히 셋이다.
  - **`realpath` 의 답**(B-199 · F355) — 빈 문자열 · `srv/app` · `/srv/app/../x` · `/srv/app/` → `TRANSFER_FAILED` ·
    `stage: 'realpath'` · `LSTAT` 0회.
  - **모양이 틀린 답** — 대상이 링크인데 `LSTAT` 에 속성 없이 상태 `OK` 로, 또는 모드 없는 속성으로 답한다 → `TRANSFER_FAILED` · `OPEN` 0회 ·
    링크가 그대로다. 새 파일의 모드를 재는 `FSTAT` 이나 `OPEN` 에 `OK` 로만 답해도 `TRANSFER_FAILED` 다.
  - **부모를 풀 수 없다**(F355 · 검토 초점 4) — 없는 폴더 · 두 겹 없는 폴더 · 폴더 자리의 파일 · 끊긴 링크 · 도는 링크 다섯 모두
    같은 문장(`부모 폴더`)이고 `tempLeft` 가 없다. **다른 까닭은 그 문장이 아니다** — `REALPATH` 를 받고 끊는다 → "연결이 끊겼거나" ·
    `REALPATH` 에 상태 3 → `상태 3`.
  - **sha256 재확인** — `OPEN` 을 받은 순간 표의 버퍼 한 바이트를 바꾼다 → `INTERNAL` · 대상 그대로 · 임시 없음.
  - **빈 파일** → `WRITE` 0회 · sha256 `e3b0c442…b855`(검토 초점 1).
  - **답이 없는 원격**(F94) — `WRITE` · `FSETSTAT` 각각에 답하지 않는다 → `TIMEOUT` · 임시 없음 · 대상 그대로 · 연결이 닫힌다.
    `unlink` 에도 답하지 않으면 → 정리 상한 안에 끝나고 `tempLeft` 가 임시 이름이다. `OPEN` 을 처리하고 답만 안 해도 임시가 없다.
  - **정리가 원인을 덮지 않는다** — `FSETSTAT` 이 거절되고 정리 중에 시한이 울린다 → `TRANSFER_FAILED` 다(`TIMEOUT` 이 아니다).
  - **끊긴 채널**(F353) — `WRITE` 중에 연결이 끊긴다 · `WRITE` 에 답하면서 채널에 EOF / CLOSE 를 보낸다 · 연결을 끝낸다 · SFTP 를 여는
    중에 끊긴다(`SFTP_UNSUPPORTED` 가 아니다) · 깨진 SFTP 패킷을 보낸다 → 전부 2초 안에 `TRANSFER_FAILED` · 시한까지 매달리지 않는다.
  - **답 없는 rename**(F99) — 처리하고 끊는다 · 처리하고 답하지 않는다 → `placed: 'unknown'` · 문장에 "이미 바뀌었을 수 있다". 처리하지
    않고 답하지 않는다 → 임시를 지웠으므로 `placed` 가 없다.
  - **보내지 않은 요청은 일어났을 수 있다고 적지 않는다** — `CLOSE` 에 답하면서 채널을 끝낸다 → `EXTENDED` 0회 · `placed` 없음 ·
    `tempLeft` 는 있다. `LSTAT` 에 답하면서 끝낸다 → `OPEN` 0회 · `tempLeft` 없음.
  - 취소(쓰는 중 `abort`) → `ABORTED` · 임시 없음 · 연결 중의 시한 → `TIMEOUT`(`ABORTED` 가 아니다).
  - **루트 `/` 바로 아래** — `/a.txt` 의 임시 이름이 `/.sentinel-<id>.tmp` 다(`//` 가 아니다). `/` 는 정당한 전송 루트다([B-40]).
  `error-codes.test.ts` `CASES` 에 `SFTP_UNSUPPORTED` · `TIMEOUT` 한 줄씩.
- [ ] **Step 2: 실패를 본다** — `npx vitest run --project unit packages/core/test/sftp-adapter.test.ts` → FAIL(모듈 없음).
- [ ] **Step 3: 구현한다** — 위 코드.
- [ ] **Step 4: 통과를 본다** — 같은 명령 → PASS.
- [ ] **Step 5: 커밋** — `npm run check && git add … && git commit -m "feat(1-C): SFTP 어댑터 업로드 — 링크 이름 거부 · 모드 보존 · 임시 이름 + posix-rename · 끊기 전 정리 (B-154 · B-156 · B-177)"`
- [ ] **Step 6: mutant** — 대상 전체를 `realpath` 로 푼다 · 링크 판정 제거 · 일반 파일 판정 제거 · 정규형 판정 제거 · 포함 판정
  제거 · 모드를 `0600` 으로 · 새 파일을 `0644` 로 고정 · 특수 비트까지 보존 · 임시를 모드 없이 연다 · `fsetstat` 제거 · 조각을
  `261_120` 으로 · sha256 재확인 제거 · 확장 판정 제거 · `checkGrant` 제거 · `halt` 를 듣지 않는다 · 채널의 끝을 듣지 않는다 ·
  정리 상한 제거 · 정리를 `destroy` 뒤로 · 실패 뒤 `destroy` 제거 · 임시 이름을 연 뒤에 적는다 · 임시 이름과 `renaming` 을 각각 보내기
  전에 적는다 · `statted` 의 판정과 핸들 판정을 각각 제거 · `UNRESOLVED` 의 상태 판정 제거 · `cut` 을 보지 않는다 · 거절을 `SFTP_UNSUPPORTED` 로 바꾸지 않는다 · `placed` 제거 · 지웠는데도
  `placed` · 원인을 정리 뒤에 읽는다 · `hostKeyRefusal` 을 묻지 않는다.

### ⚠ 착지했다 — **실물이 진실원이다**

실물은 `packages/core/src/ssh/sftp.ts` · `transfer/limits.ts` · `audit/chain.ts` · `errors.ts` 와 `sftp-adapter.test.ts` ·
`test/helpers/loopback-sshd.ts` 다. 스니펫과 다른 셋:

- 실패 뒤 `destroy` 에 **`endClient` 를 잇는다**(B-169 와 같은 자리). 원격이 FIN 만 보내고 읽지 않으면 ssh2 의 `destroy` 가 듣지
  않아, 못 보낸 바이트를 쥔 소켓이 끝없이 남았다.
- **채널의 끝이 기다리던 요청도 끝낸다.** 스니펫의 `askerOf` 는 다음 요청만 막았다 — ssh2 는 몸이 깨진 답에는 콜백을 부르지 않으므로
  시한까지 매달렸다. Step 1 의 "깨진 SFTP 패킷" 은 길이 0 뿐이라 이것을 못 봤다.
- 실패 문장이 "답이 없거나 **틀렸다**" 까지 말하고, 잇는 문장의 마침표가 겹치지 않는다.

Task 7 과 함께 더한 것: **취소된 뒤의 정리는 1초다.** 멈추는 서버는 1.5초 뒤에 끝나므로, 5초를 기다리면 답 없는 원격의 업로드가
`transfer.end` 도 `tempLeft` 도 없이 사라졌다.

시험 목록 너머의 넷: 같은 임시 이름이 **이미 있으면** 그 파일을 지우지 않는다 · 안 된다고 답한 rename 은 임시 파일을 못 지웠어도
`placed` 가 아니다 · rename 직전의 취소는 rename 을 보내지 않는다 · 끝난 뒤에 타이머와 취소 리스너가 남지 않는다.

## Task 6: SFTP 어댑터 — 다운로드

**Files:**
- Modify: `packages/core/src/ssh/sftp.ts`
- Modify: `packages/core/src/transfer/local.ts`
- Test: `packages/core/test/sftp-adapter.test.ts`
- Test: `packages/core/test/transfer-local.test.ts`

> **백로그**: [B-154](../backlog.md) 다운로드에는 임시 이름이 없다 — 마지막 조각의 창은 선언된 한계다(Task 11 이 실증한다) · [B-177](../backlog.md) 원격 FIFO(F352) · [B-199](../backlog.md) 내려받은 파일은 `0600`

**Interfaces:**
- Consumes: Task 5 의 타입 전부
- Produces: `TransferAdapter.download` · `DownloadDone`. **확장 판정을 하지 않는다** — 다운로드는 원격에 쓰지 않는다. 링크 이름은
  업로드와 달리 풀어서 따라간다 — 풀린 자리가 루트 안이어야 하고, 바뀌는 파일이 없다.

`sftp.ts` 에 더한다 — `MAX_TRANSFER_BYTES` 를 `limits.js` 에서 가져온다. `beforeOpen` 은 종류를 본 뒤에 남는 창을 시험이 밟는 자리다
(Task 11 의 7):

```ts
export type DownloadDone = { readonly remoteResolved: string; readonly data: Buffer; readonly sha256: string }
// StageHooks 에
  readonly beforeOpen?: () => Promise<void>
// TransferAdapter 에
  download(host: ResolvedHost, ticket: TransferTicket, signal: AbortSignal, opts: TransferOpts): Promise<DownloadDone>

async function downloadIn(s: Session, grant: TicketGrant): Promise<DownloadDone> {
  s.at.stage = 'realpath'
  const rootReal = await resolved(s, grant.remoteRoot)
  const target = await resolved(s, grant.remotePath)
  await contained(s, target, rootReal)

  // FIFO 를 열면 원격 sftp-server 가 멈추고 연결을 끊어도 남는다. 그래서 열기 전에 본다. 이 뒤에 FIFO 로 바뀐 것은 못 막는다(설계 §3-4).
  const before = await statted(s, (cb) => s.remote.lstat(target, cb))
  if (!before.isFile()) throw new SentinelError('TRANSFER_SOURCE_INVALID', NOT_A_FILE)
  await s.hooks.beforeOpen?.()
  const handle = await opened(s, target, 'r', {})
  const st = await statted(s, (cb) => s.remote.fstat(handle, cb))
  if (!st.isFile()) throw new SentinelError('TRANSFER_SOURCE_INVALID', NOT_A_FILE)
  const tooLarge = (): SentinelError =>
    new SentinelError('TRANSFER_TOO_LARGE', `원격 파일이 전송 상한(${String(MAX_TRANSFER_BYTES)} 바이트)을 넘는다`)
  if ((st.size ?? 0) > MAX_TRANSFER_BYTES) throw tooLarge()

  const chunks: Buffer[] = []
  let total = 0
  for (;;) {
    const buf = Buffer.allocUnsafe(Math.min(SFTP_CHUNK_BYTES, MAX_TRANSFER_BYTES + 1 - total))
    const n = await s.ask<number>((cb) => s.remote.read(handle, buf, 0, buf.length, total, cb))
    if (n === 0) break
    total += n
    if (total > MAX_TRANSFER_BYTES) throw tooLarge()
    chunks.push(buf.subarray(0, n))
  }
  await closed(s, handle)
  const data = Buffer.concat(chunks, total)
  return { remoteResolved: target, data, sha256: createHash('sha256').update(data).digest('hex') }
}

// createSsh2TransferAdapter 가 돌려주는 객체에
    async download(host: ResolvedHost, ticket: TransferTicket, signal: AbortSignal, opts: TransferOpts) {
      const grant = redeemTicket(ticket, host)
      checkGrant(grant, 'download')
      return run(host, grant, signal, opts, (s) => downloadIn(s, grant))
    },
```

`local.ts` 의 `realLocalFs.open` 은 모드를 준다 — `'r'` 은 이 값을 쓰지 않는다:

```ts
  open: (p: string, flags: 'r' | 'wx'): number => nodeFs.openSync(p, openFlagsFor(flags, HOST_PLATFORM), 0o600),
```

- [ ] **Step 1: 실패 시험을 쓴다**
  - 링크를 풀어 끝까지 읽는다(`SFTP_CHUNK_BYTES + 3` 바이트 · `remoteResolved` 가 풀린 이름) · 0바이트 파일 · **확장 없는
    서버에서도 된다**(오탐 가드) · 밖 → `PATH_OUTSIDE_ROOT` · 없는 이름 → `TRANSFER_FAILED`.
  - **FIFO · 디렉터리**(F352) → `TRANSFER_SOURCE_INVALID` · **`OPEN` 0회**. `beforeOpen` 에서 디렉터리로 바꾼 것은 `fstat` 이 거부한다.
  - **마지막 이름을 밖의 파일로 가는 링크로 바꾼다** — `afterContain` 에서면 `TRANSFER_SOURCE_INVALID` · `OPEN` 0회, `beforeOpen` 에서면 밖의
    바이트를 받는다(선언된 창 — GOVERNANCE §2-2).
  - `fstat` 의 크기가 상한 + 1 → `TRANSFER_TOO_LARGE` · `READ` 0회. 크기를 속이고 끝없이 보내는 서버 → `TRANSFER_TOO_LARGE` ·
    `READ` 가 정확히 `ceil((상한 + 1) / 조각)` 회.
  - `transfer-local.test.ts` — `realLocalFs.open(p, 'wx')` 로 만든 파일의 `mode & 0o777` 이 `0o600` 이다. POSIX 에서만 돈다(CI 우분투) —
    Windows 는 모드 비트를 흉내 낼 뿐이다.
- [ ] **Step 2: 실패를 본다** — `npx vitest run --project unit packages/core/test/sftp-adapter.test.ts` → FAIL(`download` 없음).
- [ ] **Step 3: 구현한다** — 위 코드.
- [ ] **Step 4: 통과를 본다** — 같은 명령에 `packages/core/test/transfer-local.test.ts` 를 더해 → PASS.
- [ ] **Step 5: 커밋** — `npm run check && git add … && git commit -m "feat(1-C): SFTP 어댑터 다운로드 — 열기 전에 종류를 본다 · 상한은 fstat 과 읽은 바이트 둘로 · 로컬은 0600 (B-177 · B-199)"`
- [ ] **Step 6: mutant** — `lstat` 판정 제거 · `beforeOpen` 을 `lstat` 앞으로 · `fstat` 종류 판정 제거 · `fstat` 크기 판정 제거 · 읽기 상한 제거 · 다운로드에 확장 판정을 넣는다(오탐 가드가
  문다) · `0o600` 제거(우분투에서 죽는다).

### ⚠ 착지했다 — **실물이 진실원이다**

실물은 `packages/core/src/ssh/sftp.ts` · `transfer/local.ts` 와 `sftp-adapter.test.ts` · `transfer-local.test.ts` 다. 스니펫과
다른 하나: 0 바이트를 곧 파일의 끝으로 읽지 않고 **원격이 EOF 라고 말했는지** 한 번 더 묻는다(`atEnd`) — ssh2 는 바이트 없이 성공이라고만 한
답도 0 바이트로 준다. 시험 목록 너머의 넷: 나눈 읽기의 경계에서 끝나는 파일 · 요청보다 짧게 답하는 서버 · 크기가 상한과 **같은** 파일(경계) · `0600` 은 넘긴 값으로도 봐서
Windows 에서도 mutant 가 죽는다.

## Task 7: `runTransfer` — 순서를 소유한다

**Files:**
- Create: `packages/core/src/transfer/run.ts`
- Create: `packages/core/src/audit/detail.ts`
- Modify: `packages/core/src/pipeline.ts`(화이트리스트를 `audit/detail.ts` 에서 import — 동작 변화 없음)
- Modify: `packages/core/src/index.ts`
- Modify: `packages/core/test/structure-gates.test.ts`(`resolve()` 허용 집합 — 한 줄)
- Modify: `packages/core/test/helpers/fake-local-fs.ts`(`open` 실패 훅 — Task 3 검토 M3)
- Modify: `packages/core/src/transfer/limits.ts`
- Test: `packages/core/test/transfer-run.test.ts`
- Test: `packages/core/test/transfer-loopback.test.ts`
- Test: `packages/core/test/error-codes.test.ts`

> **백로그**: [B-153](../backlog.md) append 실패 → 원격 0 을 **서버가 받은 것**으로 센다 · [B-156](../backlog.md) 승인 대기 중 바뀐 파일 · [B-138](../backlog.md) `end` 의 유계 `detail` 을 전송도 싣는다 · [B-159](../backlog.md) 다운로드는 taint 집합에 넣지 않는다 · [B-177](../backlog.md) 동시 전송(F96) · 꺼냄 한 번(F101) · `unknown`(F99)

**Interfaces:**
- Consumes: Task 1 · 2 · 3 · 5 · 6 의 전부
- Produces:

```ts
export type TransferApprovalRequest = {
  readonly principal: Principal
  readonly direction: 'upload' | 'download'
  readonly hostId: string
  readonly localResolved: string                 // 풀어 본 실제 로컬 경로
  readonly remotePath: string                    // 요청한 그대로
  readonly remoteRoot: string                    // 그것을 담는 설정 루트
  readonly bytes?: number; readonly sha256?: string   // 업로드만
  readonly maxBytes: number                      // MAX_TRANSFER_BYTES
  readonly recentTaints: readonly TaintRef[]     // deps.taint.recent(3)
}
export type TransferApprovalAnswer =
  | { readonly kind: 'accept' }
  | { readonly kind: 'decline' }
  | { readonly kind: 'unavailable'; readonly why?: 'form' }   // 문장은 exec · 터널과 같은 unavailableMessage
export type TransferApprover = { request(req: TransferApprovalRequest): Promise<TransferApprovalAnswer> }
export type TransferArgs = { readonly host: string; readonly localPath: string; readonly remotePath: string }
export type TransferDeps = {
  readonly config: SentinelConfig
  readonly inventory: HostInventory
  readonly audit: AuditSink
  readonly taint: TaintSession
  readonly approver: TransferApprover
  /** 거부가 그 호스트의 exec 창을 닫는다. 창을 찾거나 열 수는 없게 이것만 받는다. */
  readonly grants: Pick<GrantStore, 'decline'> | undefined
  readonly transferAdapter: TransferAdapter
  readonly slots: Slots                          // in-flight.ts — 부팅이 하나 만들어 준다(Task 10)
  readonly local: LocalFs
  readonly configPath: string                    // ceilingOf 의 재료 둘 — 부팅이 준다(Task 10)
  readonly stateDir: string
  readonly warn: (message: string) => void
  readonly newTransferId?: () => string          // 시험 주입. 기본 randomBytes(TRANSFER_ID_BYTES).toString('hex')
  readonly stageHooks?: StageHooks               // 시험 전용 — 어댑터로 그대로 넘긴다. 제품 배선은 넘기지 않는다
}
export type TransferResult = {
  readonly transferId: string; readonly hostId: string; readonly direction: 'upload' | 'download'
  readonly outcome: 'renamed' | 'created'        // transfer.end 와 같은 말
  readonly remotePath: string; readonly localPath: string   // 요청한 그대로
  readonly localResolved: string
  readonly bytes: number; readonly sha256: string
  readonly auditIncomplete: boolean
}
export async function runTransfer(
  deps: TransferDeps, principal: Principal, direction: 'upload' | 'download', args: TransferArgs, signal: AbortSignal,
): Promise<TransferResult>
// limits.ts
/** 프로세스 전체에서 동시에 도는 전송 수. 업로드는 승인을 기다리는 동안에도 버퍼를 쥔다. */
export const MAX_CONCURRENT_TRANSFERS = 2
// audit/detail.ts — pipeline.ts 에서 옮긴다(이름 · 서명 그대로). security 쪽 DETAIL_KEYS 는 pipeline.ts 에 남는다
export function whitelistDetail(
  detail: Record<string, unknown> | undefined, keys: ReadonlySet<string>, bound?: (k: string, v: string) => string,
): Record<string, unknown> | undefined
export const END_DETAIL_KEYS: ReadonlySet<string>          // HOST_KEY_EVIDENCE_KEYS(tunnel/refusal.ts) + why — 다시 적지 않는다
export const endDetailBound: (k: string, v: string) => string
```

순서(설계 §3 · 단계 사이마다 취소 확인):

```
0  config.transfer 없음 → TRANSFER_DISABLED · 인자를 한 번 읽어 얼린다
1  inventory.resolve → HOST_NOT_FOUND
2  requestedRemoteIssue → PATH_INVALID · containingRemoteRoot 없음 → PATH_OUTSIDE_ROOT (천장 — 화면 없음)
   · release = deps.slots.take() → 차 있으면 TOO_MANY_IN_FLIGHT — 3~8 을 try 로 감싸고 finally 에서 놓는다
3  resolveLocalRoot · ceilingOf(config, { configPath, stateDir }) · readUploadSource | planDownloadTarget
4  approver.request → accept 아니면 APPROVAL_DENIED(`approve/denial.ts` 의 deniedByHuman — request 는 주지 않는다 · hostId 는 host.config.id) · unavailable 은 APPROVAL_UNAVAILABLE(unavailableMessage)
   · reject 는 SentinelError 면 그 코드, 아니면 INTERNAL · 모르는 kind 는 APPROVAL_DENIED
   → 거부가 아닌데 signal.aborted 면 ABORTED(거부는 바로 뒤따른 취소에 지워지지 않는다) → inventory.epoch !== host.inventoryEpoch 면 EPOCH_MISMATCH
5  audit.append(transfer.begin) — 던지면 그대로 나간다(원격 0) → issueTicket({ …, beginSeq: began.seq })
6–7 const { transferAdapter } = deps — 한 번 꺼내고 upload 와 download 를 각각 한 자리에서만 부른다(Task 8 이 센다 · F101)
   transferAdapter.upload | download(host, ticket, signal, { timeoutMs: host.config.defaultTimeoutMs, hooks })
   다운로드면 writeDownloadTarget
8  audit.append(transfer.end) — 던지면 auditIncomplete: true + warn (결과는 그대로)
```

`runTransfer` 가 `issueTicket` 의 **유일한** 호출자다 — `ticket.ts` 의 "한 `transfer.begin` 에 원격 전송은 하나" 가 이 자리
하나에 기댄다(Task 8 의 쓰임 셈이 잠근다). 표의 `hostId` 와 어댑터에 넘기는 `host` 는 1 단계에서 푼 **같은** `ResolvedHost`
하나에서 온다 — 다시 풀지 않는다(Task 1 검토 M2 · M5).

0~4 의 거부는 `security` 레코드(`code` 와, 거부가 닫은 창이 있으면 `detail.windowsClosed`)를 best-effort 로 남기고 던진다 — 파이프라인 `securityEvent` 와 같은 지위다.
⚠ `requestedRemoteIssue` 의 사유 문장은 `SentinelError` 의 문장으로만 나간다(MCP 경계의 `forMessage` 가 위생한다) — 감사
`detail` 에 싣지 않는다. 비정규형 경로의 사유는 `JSON.stringify(normalize(p))` 를 담아 BiDi 원문을 되풀이한다(Task 2 검토
M2) — 사유를 감사에 실어야 한다면 먼저 `remotePathIssue` 의 순서를 와이어 → 기만 → 모양으로 바꾼다.
5 뒤의 실패는 `transfer.end`(`failed` — 어댑터가 `placed: 'unknown'` 을 줬으면 `unknown` · `stage` · `error` · `remoteResolved?` · `tempLeft?` · `localLeft?` · `detail?`)를
best-effort 로 남기고(실패하면 `warn`) 던진다. `stage` 는 여덟 값 중 하나일 때만 싣고, 경로 셋은 `forAuditDetail(v, 1024)` 로
묶는다 — 원격이 고른 `realpath` 결과가 무한정 들어가면 꼬리 캐시 창(64 KiB)을 넘긴다. `detail` 의 값은 `endDetailBound` 가 묶는다.
⚠ 다운로드 쓰기(`writeDownloadTarget`)가 천장을 못 풀거나 매달린 키 링크를 보면 **아무것도 만들지 않고** `PATH_PROTECTED`
(`stage: 'local'` · `localLeft` 없음)다 — 예전의 "빈 파일을 만든 뒤 `TRANSFER_FAILED`" 가 아니다(1-C 최종 검토 뒤 · 라운드104).
`transfer.end` 의 대응이 그것을 받는다.

- [ ] **Step 1: 실패 시험을 쓴다** — `transfer-run.test.ts`(페이크 어댑터 · 임시 디렉터리 실 fs · 메모리 싱크):
  - 순서 로그: 업로드 `['resolve', 'local', 'approve', 'append transfer.begin', 'adapter upload', 'append transfer.end']` ·
    다운로드 `[… 'adapter download', 'local write', 'append transfer.end']`.
  - **천장은 승인자를 부르지 않는다**(설계 §12-3): 승인자가 `accept` 를 주도록 짜 두고도 `request` 0회 · `PATH_PROTECTED` ·
    `security` 레코드 · 어댑터 0. `TRANSFER_DISABLED` · `HOST_NOT_FOUND` · `PATH_INVALID` · 어휘 `PATH_OUTSIDE_ROOT` 도 같다.
  - 비정규형 + BiDi `remotePath`(`/srv/app/../a` 에 U+202E 를 `String.fromCharCode` 로) → `PATH_INVALID` · `security` 레코드
    어디에도 사유 문장이 없다(Task 2 검토 M2).
  - **`open` 실패 훅**(`fake-local-fs.ts` 의 `FakeOp` 에 `'open'`) — 그것이 내는 코드를 `transfer.end` 까지 적는다: 업로드
    `open(r)` 실패 → `TRANSFER_SOURCE_INVALID` · 다운로드 `wx` 의 EEXIST 아닌 실패 → `TRANSFER_FAILED`(아무것도 만들지 않았다) ·
    만든 뒤의 판정 실패(트리 상한 · 판정 불능)는 `abandonCreated` 가 `TRANSFER_FAILED` 로 바꾼다 — 그 운영자 문장이 사라지는
    것을 Task 10 과 맞춘다(Task 3 검토 M3).
  - 승인: `decline` → `APPROVAL_DENIED` · `unavailable` → `APPROVAL_UNAVAILABLE` · `reject(new Error())` → `INTERNAL` ·
    `{ kind: 'session' }`(모르는 값) → `APPROVAL_DENIED` · 거부는 그 호스트의 exec 창을 닫고 `windowsClosed` 를 남긴다(다른
    호스트의 창 · 터널 창은 그대로 · `unavailable` 과 천장 거부는 닫지 않는다 · 거부 바로 뒤의 취소도 닫는다) — 전부 `transfer.begin` 0. `unavailable` 의 문장은 `why: 'form'` 에서 다르다.
  - **동시 전송**(F96) — `slots: createSlots(2, …)` · 승인자가 답하지 않는 업로드 둘 → 셋째는 `TOO_MANY_IN_FLIGHT` · 로컬 `open` 0회 · 승인자 0회 · `security` 레코드.
    하나가 끝나면(성공 · 거부 · 어댑터 실패 · `begin` 실패 각각) 다음 것이 된다 — 자리가 새지 않는다.
  - 승인 요청: 업로드 `sha256` = 읽은 바이트의 sha256 · `bytes` · `localResolved` = 실제 경로 · `remotePath` = 요청 그대로 ·
    `remoteRoot` · `recentTaints` = `taint.recent(3)` · 다운로드는 `bytes`·`sha256` 없음 · `maxBytes === 67_108_864`.
  - **승인 대기 중 바뀐 파일**(설계 §12-4) — 실 fs + **실 어댑터** + Task 5 의 서버(`box`):

```ts
const approver = { request: async (req) => {
  screenSha = req.sha256
  writeFileSync(path.join(root, 'a.txt'), 'CHANGED-WHILE-WAITING')   // 사람이 답하기 전에 바뀐다
  return { kind: 'accept' } } }
const r = await runTransfer({ ...deps, approver }, P, 'upload', ARGS, signal)
expect(r.outcome).toBe('renamed')
expect(beginOf(audit).sha256).toBe(screenSha)
const placed = box.nodes.get('/srv/app/a.txt')?.data ?? Buffer.alloc(0)
expect(sha256(placed)).toBe(screenSha)
expect(placed.toString()).not.toContain('CHANGED')
```

  - `transfer.begin` append 실패 → `AUDIT_WRITE_FAILED` · 어댑터 0회.
  - `transfer.begin` 필드: 업로드는 `bytes` · `sha256` 포함 · 다운로드는 없음 · `'decision' in begin === false` ·
    `localPath` = 실제 경로 · `remotePath` = 요청 · `remoteRoot` · `inventoryEpoch`.
  - `transfer.end`: 업로드 성공 `renamed` + `remoteResolved` · `bytes` · `sha256` · 다운로드 성공 `created` · 어댑터 실패
    `failed` + `stage` + `error` + (`tempLeft` · `remoteResolved` · `detail.fingerprint` — 어댑터가 줬을 때만) · 다운로드 로컬
    쓰기 실패 → `stage: 'local'` · `localLeft` · 생성 뒤 정체 스캔 → `error: 'PATH_PROTECTED'` · 성공 경로에는 `detail` 이 없다
    (빈 객체는 해시를 이유 없이 바꾼다 — [B-138] 실측) · 어댑터가 `placed: 'unknown'` 을 준 실패 → `outcome: 'unknown'` ·
    `stage: 'rename'` · 오류 문장이 그대로 나간다(F99).
  - `transfer.end` append 실패 → 결과 `auditIncomplete: true` · `warn` 1회 · 나머지 결과 필드는 그대로.
  - 다운로드에서 어댑터가 `TRANSFER_TOO_LARGE`(읽는 중 상한을 넘었다) → **로컬 파일이 생기지 않는다**(`open` `wx` 0회 ·
    대상 이름 없음 — 설계 §12-8 의 다운로드 절반).
  - 결과: 키가 정확히 열 개 · `outcome` 이 `transfer.end.outcome` 과 같다 · `localPath`·`remotePath` 는 요청 그대로 ·
    `localResolved` 는 `realpathSync.native` 가 푼 값(업로드는 원본 · 다운로드는 만든 파일 — 설계 §12-14).
  - **감사 조각이 링크일 때**([B-199] 의 남은 것) — 회전한 조각(`auditSegmentsIn` 이 찾는 이름) 하나가 루트 안의 파일을 가리키는 링크면
    그 실물의 업로드는 `PATH_PROTECTED` 다. `ceilingOf` 는 이름을 설정에서만 얻으므로 조각의 이름은 천장을 풀 때 감사 디렉터리에서 읽는다.
  - 인자 한 번 읽기: 두 번째 읽기부터 다른 `remotePath` 를 주는 getter 인자 → `begin.remotePath` 와 어댑터가 받은 표의
    `remotePath` 가 **첫 값**.
  - epoch: 승인 중 `inventory.epoch` 가 바뀐다 → `EPOCH_MISMATCH` · `transfer.begin` 0.
  - 취소: 승인 뒤 `abort` → `ABORTED` · `transfer.begin` 0 · `begin` 뒤 `abort`(어댑터가 `ABORTED`) → `transfer.end` `failed` · `error: 'ABORTED'`.
  `transfer-loopback.test.ts` — **착수 게이트 1**(설계 §12-1). Task 5 의 `startLoopbackSshd` 를 쓴다(Task 10 의 핸들러 시험도
  부른다). 클라이언트는 키 인증만 하고(불변조건 6) · 호스트키는 메모리 신뢰 저장소에 등록 · `identityFile` 은 `mkdtempSync` 아래
  생성한 ed25519 개인키.
  ⚠ **TCP 는 ssh2 의 `'connection'` 으로 세지 않는다**(라운드103 F1 · 저자 재현). 그 이벤트는 상대 배너를 받은 **뒤**
  (`lib/server.js` 의 `onHeader`)에야 나서, 기다리지 않은 `connect()` 뒤 동기 throw 는 단언 시점에 0 이고 배너 없는 원시
  `net.connect` 는 **영원히** 0 이다. 헬퍼가 자기 `net` 서버로 **수락**을 세고 공개 API `server.injectSocket(sock)` 으로 넘긴다.
  그리고 0 을 단언하기 **전에** 장벽 연결 하나가 수락될 때까지 기다린다 — 같은 리스너의 수락은 FIFO 라 앞서 시작된 연결은
  먼저 보인다. 재현(node v22.18.0 · ssh2 1.17.0 · 스크래치패드 `r103-f1-probe.mjs`):

      A at-assert (microtask) {"threw":true,"sshConnection":0,"rawAccept":0}
      A after barrier {"sshConnection":1,"rawAccept":2}
      B raw no-banner (delta after 300ms) {"sshConnection":0,"rawAccept":1}

```ts
const box = await startLoopbackSshd(HOST_KEY.private, { '/srv': dir(), '/srv/app': dir(), '/srv/app/a.txt': file('old') })
it.each(['upload', 'download'] as const)('%s — transfer.begin 이 던지면 서버는 아무것도 받지 않는다', async (dir) => {
  await expect(runTransfer({ ...deps, audit: throwingOn('transfer.begin') }, P, dir, ARGS[dir], signal))
    .rejects.toMatchObject({ code: 'AUDIT_WRITE_FAILED' })
  await box.barrier()                                  // 장벽 자신이 수락 하나다
  expect({ accepts: box.accepts, sessions: box.sessions, ops: box.ops }).toEqual({ accepts: 1, sessions: 0, ops: [] })
})
it('대조군 — append 가 되면 같은 배선이 서버에 닿는다(다운로드)', …)
// sessions === 1 · execs === 0 · ops 에 REALPATH 와 OPEN 이 있다
// — OPEN 이 있다는 것이 요청 기록이 실제로 배선됐다는 증거다. 그것 없이 아래의 "OPEN 0" 은 공허하다(F1)
it('posix-rename 을 광고하지 않는 서버 — 업로드는 OPEN 을 하나도 보내지 않는다', …)
// SFTP_UNSUPPORTED · sessions === 1 · execs === 0 · ops 가 빈 배열 (계획이 정한 것 13)
```

  확장 판정을 지운 mutant 는 `OPEN` 까지 가서 잡힌다. `execs === 0` 은 전송 경로가
  exec 채널을 곁들이는 mutant 를 문다(라운드103 F3 — 구조 게이트가 같은 자리를 이름으로도 센다, Task 8).
  `error-codes.test.ts` `CASES` 에 `TRANSFER_DISABLED`(`transfer` 절 없는 설정으로 `runTransfer`) 한 줄.
- [ ] **Step 2: 실패를 본다** — `npx vitest run --project unit packages/core/test/transfer-run.test.ts packages/core/test/transfer-loopback.test.ts`
  → FAIL(모듈 없음).
- [ ] **Step 3: 구현한다** — 위 순서. 화이트리스트 셋을 `audit/detail.ts` 로 옮기고 `pipeline.ts` 는 import 만 바꾼다
  (`pipeline.test.ts` 가 그대로 초록). `index.ts` 는 `runTransfer` · 위 타입 전부 · `realLocalFs` · `createSsh2TransferAdapter` ·
  `MAX_TRANSFER_BYTES` · `MAX_TRANSFER_PATH_CHARS` · `MAX_CONCURRENT_TRANSFERS` · `localRootBootIssue` · `HOST_PLATFORM` · `PathPlatform` 을 내보내고 **
  `issueTicket`·`redeemTicket` 은 내보내지 않는다**(`vet` 과 같은 이유 — 값 생성 경로는 나가지 않는다).
  `structure-gates.test.ts` 의 `resolve()` 허용 집합에 `'core/src/transfer/run.ts runTransfer'` 를 더한다 — 그 파일 주석이
  "1-C 의 전송이 셋째를 정당하게 더하면 이 집합을 고치는 것이 그 PR 의 일" 이라고 적었다. 제목의 "두 자리" 도 "세 자리" 로.
- [ ] **Step 4: 통과를 본다** — 같은 명령 → PASS. `npx vitest run --project unit packages/core/test/pipeline.test.ts packages/core/test/structure-gates.test.ts` → PASS.
- [ ] **Step 5: 커밋** — `npm run check && git add … && git commit -m "feat(1-C): runTransfer — 판정 → 승인 → transfer.begin → 표 → 원격 · append 실패면 서버가 받은 것 0 (B-153 · B-156)"`
- [ ] **Step 6: mutant** — `transfer.begin` 을 어댑터 뒤로(루프백 `accepts` 가 문다) · **`begin` 앞에서 기다리지 않은
  `connect()`**(장벽 뒤 `accepts` 2) · **배너 없는 원시 `net.connect`**(`accepts` 2 — ssh2 계수만으로는 못 본다) ·
  어댑터가 `sftp()` 뒤 `client.exec(…)`(대조군 `execs`) · 승인 생략(순서 로그) · 승인 뒤 파일을 다시
  읽는다(바뀐 파일 시험 — 셋 중 하나가 문다: 화면 sha · `begin` sha · 쓴 조각 sha) · 결과에 `remoteResolved` 를 싣는다(키 열 개) ·
  `auditIncomplete` 고정 `false` · 동시 수 판정 제거 · `finally` 의 반납 제거 · 자리를 읽은 뒤에 잡는다 · `unknown` 을 `failed` 로 · 표를 `begin` 전에 발급(Task 8 의 쓰임 셈과 순서 로그) · 천장에서 승인자를 먼저 부른다.

### ⚠ 착지했다 — **실물이 진실원이다**

실물은 `packages/core/src/transfer/run.ts` · `audit/detail.ts` · `transfer/local.ts` 와 `transfer-run.test.ts` ·
`transfer-loopback.test.ts` 다. 위와 다른 셋: 업로드 원본의 `open` 실패는 `transfer.begin` 보다 앞이라 `transfer.end` 가 아니라
`security` 에 남는다 · 다 받은 뒤 로컬에서 실패한 다운로드는 `transfer.end` 에 받은 바이트 수와 sha256 도 싣는다 · 만든 뒤 설정 트리가
상한을 넘은 것은 `PATH_PROTECTED` 가 아니라 `TRANSFER_FAILED` 다(만든 것을 비우고 남기는 쪽이 이긴다). 못 물은 까닭(`why`)은
`approve/types.ts` 의 형을 그대로 쓴다 — `'form'` 하나가 아니다. 취소와 `inventoryEpoch` 는 `transfer.begin` 과 **같은 동기 구간**에서
본다 — 승인 함수 안에서 보면 돌아오는 한 턴 사이의 변화를 놓친다.

## Task 8: 구조 게이트 — 설계 §11

Task 4 ~ 7 의 코드가 이미 규칙을 지키므로 RED 는 **위반을 심는 mutant** 로 본다([B-157] 이 세운 방식).

**Files:**
- Modify: `packages/core/test/structure-gates.test.ts`

> **백로그**: [B-157](../backlog.md) 셈법(꺼냄 · 식별자 쓰임 · 함수 단위 · 지정자 일곱 형태)은 그대로다 — 줄만 는다

**Interfaces:**
- Consumes: 같은 파일의 `moduleSpecifiers` · `reads` · `takes` · `identifierUses` · `siteOf`

더하는 줄(각각 `describe` 하나 · 자기 검사 하나):

```
ssh2 를 가리키는 src 파일     정확히 {core/src/ssh/client.ts · core/src/ssh/exec.ts · mcp-server/src/cli.ts} —
                              지정자 'ssh2' · 'ssh2/…' 의 모든 형태(import type 포함)
.sftp 꺼냄                    정확히 하나 — core/src/ssh/sftp.ts
다른 문 (src 전체 0)           subsys · shell · forwardIn · openssh_forwardInStreamLocal · openssh_forwardOutStreamLocal ·
                              fastPut · fastGet · createReadStream · createWriteStream · appendFile
readFile · writeFile          ssh2 를 가리키는 파일 · core/src/ssh/connect.ts · sftp.ts 와 core/src/transfer/ 에서 0
createSsh2TransferAdapter     정확히 ['core/src/index.ts export', 'core/src/ssh/sftp.ts def'] — Task 10 이 server.ts 둘을 더한다
.transferAdapter 꺼냄          정확히 하나 — core/src/transfer/run.ts runTransfer (siteOf)
transferAdapter 의 upload ·    각각 정확히 하나 — core/src/transfer/run.ts runTransfer
  download 꺼냄
issueTicket 쓰임               정확히 ['core/src/transfer/run.ts import', 'core/src/transfer/run.ts use', 'core/src/transfer/ticket.ts def']
.exec 꺼냄                     클라이언트를 다루는 파일(ssh2 집합 ∪ connect.ts · sftp.ts · tunnel-connect.ts)과 core/src/transfer/ 에서 정확히 하나 —
                              core/src/ssh/exec.ts(openChannel 의 client.exec). 정규식은 .test 로 쓴다 (라운드103 F3)
네트워크 모듈 지정자            net · tls · dgram · http · https · http2 (node: 접두 포함)를 가리키는 src 파일이 정확히
                              {core/src/config/schema.ts · core/src/ssh/client.ts · core/src/ssh/tunnel-connect.ts ·
                              core/src/tunnel/net-server.ts · core/src/tunnel/open.ts · mcp-server/src/trust-cli.ts} —
                              import type 도 센다(ssh2 줄과 같은 셈). 전송 파일은 하나도 없다 (라운드103 F1·F4 — 원시 소켓)
```

뒤의 두 줄은 설계 §11 에 없던 것이다(라운드103). 기존 `takes(f, 'adapter', 'exec')` 는 `client.exec` 를 **일부러** 안 세고
(자기 검사의 `'client.exec(cmd, cb)'` 줄), 문 목록에는 `exec` 가 없어서 전송 어댑터가 `sftp()` 옆에 exec 채널을 여는 형태가
이름으로는 아무 데도 안 걸렸다. 지금 `src` 의 실측: ssh 파일의 `.exec` 꺼냄은 `exec.ts` 하나(`collect.ts` 의 것은 주석이다) ·
`node:net` 은 여섯이다 — `createServer`(`net-server.ts`) · `Socket` 값(`tunnel/open.ts`) · `Socket` 형만(`client.ts` · `tunnel-connect.ts`) ·
`isIPv6`(`schema.ts` · `trust-cli.ts`). 이 줄은 그 여섯 **안에서** 소켓을 더 여는 것은 못 본다. 행동 쪽 짝은 Task 7 의 `accepts` · `execs` 다.

⚠ **`server.ts` 는 `.transferAdapter` 를 꺼내지 않는다** — 부팅은 `defaultBuildDeps` 가 조립한 전송 런타임을 통째로 넘긴다
(Task 10). `built.transferAdapter` 한 줄이면 둘째 꺼냄이 생겨 이 게이트가 빨갛다 — exec 어댑터가 `built.deps` 로만 건너가는
것과 같은 모양이다.

- [ ] **Step 1: 시험을 쓴다** — 위 줄과 자기 검사: 가짜 소스에서 `import { Client } from 'ssh2'` · `import type { SFTPWrapper } from 'ssh2'` ·
  `require('ssh2/lib/protocol/SFTP.js')` 를 다 읽는다 · `client.subsys('sftp', cb)` · `c['fastPut'](a, b, cb)` ·
  `const { fastGet } = sftp` · `sftp.readFile(p, cb)` · `const { writeFile } = sftp` · `c.exec('id', cb)` · `import('node:net')` ·
  `require('tls')` 를 문다 · `fs.appendFileSync(…)` · `io.readFile(p)`(ssh2 파일 밖) · `'node:path'` 는 안 문다(오탐 가드).
- [ ] **Step 2: 초록을 본다** — `npx vitest run --project unit packages/core/test/structure-gates.test.ts` → PASS.
- [ ] **Step 3: 커밋** — `npm run check && git add packages/core/test/structure-gates.test.ts && git commit -m "test(structure): 전송 게이트 — ssh2 파일 집합 · .sftp 하나 · 다른 문 0 · 표와 어댑터 꺼냄 (설계 §11)"`
- [ ] **Step 4: RED 를 mutant 로 본다(커밋 위 · 실제 트리에 심는다)** — `connect.ts` 에 `import 'ssh2'` · `sftp.ts` 에
  `client.subsys('sftp', cb)` · `sftp.fastPut(…)` · `sftp.writeFile(…)` · `server.ts` 에 `built.transferAdapter` ·
  `sftp.ts` 에서 `issueTicket(…)` · `sftp.ts` 에서 `inventory.resolve(…)` · `index.ts` 가 `issueTicket` 재수출 ·
  `sftp.ts` 에 `client.exec('uname', cb)` · `run.ts` 에 `import net from 'node:net'` · `connect.ts` 에 `require('node:tls')` —
  전부 `KILLED` · 원복 뒤 `git status --short` 가 빈 것.

### ⚠ 착지했다 — **실물이 진실원이다**

실물은 `packages/core/test/structure-gates.test.ts` 의 「전송은 정해진 문으로만 원격에 닿는다」 다. 위에 없던 줄 하나: `src` 에 `export *` 가
없다 — 이름을 적지 않는 재수출은 `issueTicket` 의 셈을 비켜 간다.

그 밖에 더한 셋: 전송에서 `fs` 를 가리키는 파일은 `local.ts` 하나이고 그 안에서도 `readFileSync` 같은 이름은 0 이다(위의 두 이름만으로는
동기 함수가 지나간다) · `redeemTicket` 의 쓰임 · 취소된 전송의 정리 상한이 `cli.ts` 의 `SHUTDOWN_MS` 안에 든다.

## Task 9: 전송 전용 승인 화면

**Files:**
- Create: `packages/mcp-server/src/approver/transfer-elicit.ts`
- Test: `packages/mcp-server/test/transfer-approver.test.ts`

> **백로그**: [B-156](../backlog.md) 업로드의 크기와 sha256 **전체**가 화면에 있다

**Interfaces:**
- Consumes: `TransferApprover` · `TransferApprovalRequest` · `TransferApprovalAnswer` · `MAX_TRANSFER_BYTES`(core) · `forApprovalDisplay`
- Produces: `export function createTransferApprover(ctx: HandlerCtx): TransferApprover`

화면이 반드시 싣는 문장(설계 §6 · 시험이 글자 그대로 잠근다 — 값은 전부 `forApprovalDisplay` 를 거친다):

```
<업로드|다운로드>: <hostId>
로컬: <localResolved>
원격: <remotePath>  (루트 <remoteRoot>)
업로드  크기 <bytes> 바이트 · sha256 <64 hex>
        승인하면 이 바이트를 임시 이름으로 쓴 뒤 이 이름으로 바꿔 놓는다(posix-rename) — 같은 이름이 있으면 대체된다.
        권한 비트(rwx)는 지키고 소유자·그룹은 SSH 사용자의 것이 된다. 새 파일의 권한은 서버 기본값이다
        이 이름이 심볼릭 링크면 거부한다. 바꿔 놓은 뒤 그 이름의 바이트는 다시 확인하지 않는다
다운로드  상한 67,108,864 바이트(64 MiB) · 로컬에 같은 이름이 있으면 거부한다
공통    원격 경로는 승인 뒤에 원격에서 풀어 루트 안인지 다시 본다 — 밖이면 보내지 않는다
taint   ⚠ 직전에 신뢰 불가 출력을 N건 읽었습니다          (exec 화면 elicit.ts 와 같은 문장)
```

`requestedSchema` 는 `{ type: 'object', properties: {} }` — **세션 선택지가 없다.** `accept` → `{ kind: 'accept' }` ·
그 밖의 `action` → `{ kind: 'decline' }` · `elicitInput` 이 던지면 → `approver/unavailable.ts` 의 `unavailable(e)`.
`elicitInput` 에는 터널 화면처럼 `{ signal }` 을 넘기고, 기다리는 시간과 잘린 화면의 거부는 exec · 터널이 쓰는 것을 부른다
([B-170] — 후속 계획 결정 4 · 5). 그것이 아직 없으면 이 태스크를 시작하지 않는다.

- [ ] **Step 1: 실패 시험을 쓴다** — 위 문장 전부(업로드 · 다운로드 각각) · sha256 64자가 잘리지 않고 그대로 ·
  `localResolved` 에 `String.fromCharCode(0x202e)` 를 넣으면 화면에는 이스케이프(`\u202e` 여섯 글자)로 · 화면에 `session` ·
  `세션` · `allowlist 밖` · `터널` 이 없다 · `requestedSchema.properties` 가 빈 객체 · `decline`·`cancel`·`'other'` → `decline` ·
  던지는 `elicitInput` → `unavailable` · 요청의 시그널이 `elicitInput` 에 간다 · 시한이 지나면 `unavailable`(`decline` 이 아니다) ·
  `recentTaints` 0건이면 taint 줄이 없다.
- [ ] **Step 2: 실패를 본다** — `npx vitest run --project unit packages/mcp-server/test/transfer-approver.test.ts` → FAIL(모듈 없음).
- [ ] **Step 3: 구현한다** — `tunnel-elicit.ts` 의 모양(문안 조립 → `elicitInput` → 답 해석)을 따르되 문안을 공유하지 않는다
  (라운드53 A3 — 공유하면 한쪽을 고칠 때 다른 쪽이 조용히 틀린다).
- [ ] **Step 4: 통과를 본다** — 같은 명령 → PASS.
- [ ] **Step 5: 커밋** — `npm run check && git add … && git commit -m "feat(1-C): 전송 전용 승인 화면 — 세션 선택지 없음 · 크기와 sha256 전체 · rename 문장"`
- [ ] **Step 6: mutant** — exec 화면 재사용 · sha256 생략 · `properties` 에 `grant` enum · `cancel` → `accept` · `forApprovalDisplay` 우회 ·
  시그널을 넘기지 않는다 · 권한 문장 제거.

### ⚠ 착지했다 — **실물이 진실원이다**

실물은 `packages/mcp-server/src/approver/transfer-elicit.ts` 와 `transfer-approver.test.ts` 다. 위와 다른 넷: 다운로드 화면의 끝은 "밖이면
**받지** 않는다" 다(보내는 것이 없다) · 거부가 그 호스트의 exec 창을 닫는다는 줄이 두 화면에 다 있다(불변조건 4) · taint 는 건수가 아니라
exec 화면과 같은 줄들이다(`taintLines`) · 크기나 sha256 이 없는 업로드는 묻지 않고 `INTERNAL` 이다. exec 화면의 닫힘 문장과 너무 긴 화면의
안내문도 전송을 말하게 고쳤다.

더한 둘: 경로에 오른쪽에서 왼쪽으로 쓰는 글자가 있으면 **저장된 순서**를 한 줄 더 적는다 — 클라이언트가 조각의 순서를 바꿔 그리는데 이
화면에는 `wireHash` 가 없다 · 승인을 묻지 못한 까닭이 exec 처럼 운영자 stderr 에 한 줄 나간다.

## Task 10: MCP 표면 — 툴 둘 · `transfer` 모드 · 배선 · `ssh_list_hosts` 의 `transfer` 절

**Files:**
- Create: `packages/mcp-server/src/tools/upload.ts`
- Create: `packages/mcp-server/src/tools/download.ts`
- Modify: `packages/mcp-server/src/tool-types.ts`
- Modify: `packages/mcp-server/src/register.ts`
- Modify: `packages/mcp-server/src/server.ts`
- Modify: `packages/mcp-server/src/state-permissions.ts`
- Modify: `packages/mcp-server/src/tools/list-hosts.ts`
- Modify: `packages/core/src/transfer/local.ts`
- Modify: `packages/core/test/structure-gates.test.ts`
- Test: `packages/core/test/transfer-local.test.ts`
- Test: `packages/mcp-server/test/register.test.ts`
- Test: `packages/mcp-server/test/transfer-wiring.test.ts`
- Test: `packages/mcp-server/test/boot.test.ts`
- Test: `packages/mcp-server/test/error-codes.test.ts`

> **백로그**: [B-38](../backlog.md) 호스트별 여섯 필드 화이트리스트는 그대로 — `transfer` 는 최상위 절이다 · [B-137](../backlog.md) 운영자 통보 집합에 `SFTP_UNSUPPORTED` · [B-177](../backlog.md) 운영자만 고칠 수 있는 `PATH_PROTECTED`(F100) · 툴 수를 적은 문장(F103)

**Interfaces:**
- Consumes: `runTransfer` 와 그 타입(Task 7) · `createTransferApprover`(Task 9) · `createSsh2TransferAdapter` · `realLocalFs`
- Produces:

```ts
// tool-types.ts
| { readonly mode: 'transfer'; readonly direction: 'upload' | 'download' }
// tools/upload.ts · download.ts — inputSchema 는 z.object(...).strict(), 경로 둘은 .min(1).max(MAX_TRANSFER_PATH_CHARS)
export const uploadTool: ToolDef     // name 'ssh_upload'   · { host, localPath, remotePath } · { mode:'transfer', direction:'upload' }
export const downloadTool: ToolDef   // name 'ssh_download' · { host, remotePath, localPath } · { mode:'transfer', direction:'download' }
// state-permissions.ts — stateDirOf 가 이것을 부른다(같은 함수 — 설계 §4-4)
export const configDirOf = (env: NodeJS.ProcessEnv, home: string): string => path.dirname(configPath(env, home))
// server.ts
export type TransferRuntime = Omit<TransferDeps, 'approver'>
// RegisterContext += { readonly transfer: TransferRuntime; readonly runTransfer: typeof runTransfer }   — 둘 다 필수
// BootHooks.buildDeps 의 반환 += { transfer: TransferRuntime }                                          — 필수
// register.ts
export function toTransferResult(r: TransferResult): McpToolResult
// tools/list-hosts.ts
export type PublicTransferView = { readonly localRoot: string; readonly remoteRoots: readonly string[] }
export function publicTransferView(t: TransferConfig | undefined): PublicTransferView | null
```

배선의 모양:
- `registerAll` 의 `transfer` 분기 — 요청마다 `{ ...ctx.transfer, approver: createTransferApprover(c) }` 를 만들어
  `ctx.runTransfer(deps, ctx.principal, policy.direction, args as TransferArgs, c.mcpReq.signal)` 를 부르고
  `toTransferResult` · 실패는 `notify` + `errorToMcpResult`. 핸들러는 어댑터를 보지 않는다.
- `defaultBuildDeps` 가 전송 런타임을 **조립해 돌려준다** — `config` · `inventory`·`audit`·`taint` 는 **`deps` 와 같은 객체**
  (한 디렉터리에 싱크 둘이면 체인이 갈린다 — R33-02) · `transferAdapter: createSsh2TransferAdapter({ store, tenantId })`
  (같은 신뢰 저장소) · `local: realLocalFs` · `configPath: configPath(io.env, io.homedir())` · `stateDir: stateDirOf(…)`(감사 · 신뢰
  저장소가 쓰는 그 값 — 천장이 다른 디렉터리를 지키지 않게) · `warn: deps.warn` ·
  `slots: createSlots(MAX_CONCURRENT_TRANSFERS, …)`(문장은 옆의 명령 자리처럼 — 무엇이 찼고 언제 다시 보내는지. `boot.test.ts` 의
  자리 시험에 전송 한 줄을 더한다).
  `main` 은 `transfer: built.transfer` 로 넘긴다(Task 8 ⚠).
- `main` 은 `bootConfig` 바로 뒤에, `transfer` 절이 있으면 `localRootBootIssue(cfg.transfer.localRoot, configDirOf(…),
  HOST_PLATFORM)` → 사유가 있으면 `CONFIG_INVALID`(부팅 그물이 종료한다 — 불변조건 9).
- `local-only` 핸들러의 결과가 `{ hosts, transfer: publicTransferView(ctx.config.transfer) }` 가 된다.
- `toTransferResult`: `structuredContent` 는 결과 열 필드 그대로 · 텍스트 첫 줄은 업로드 `posix-rename 이 성공했다 — 그 이름
  뒤의 바이트는 확인하지 않았다` / 다운로드 `로컬에 새 파일을 만들었다 — 원격에서 온 바이트이고 봉투가 보지 않았다` + 결과
  JSON · `isError = auditIncomplete` · 그때 `toMcpResult` 와 같은 `[불완전]` 줄.
- `OPERATOR_VISIBLE_CODES` 에 `'SFTP_UNSUPPORTED'` 와 주석 표 한 줄(계획이 정한 것 11 — 표와 집합을 **같이** 고친다).
- **천장을 판정할 수 없는 `PATH_PROTECTED` 는 운영자에게 보인다**(stderr — 1-C 최종 검토 Declined 12). 트리 상한 초과 · 설정
  디렉터리나 `identityFile` 을 풀거나 읽지 못함 · 설정한 `identityFile` 이 매달린 링크이거나 그 이름을 볼 수 없어 다운로드를
  거부함(라운드104) · 만든 것이 만든 그것인지 확인할 수 없음 · 만든 것이 없는 키 자리에 있음은 운영자만 고친다(`errors.ts` 의
  `PATH_PROTECTED` 주석). `PATH_PROTECTED` 를 집합에 통째로 넣지는 않는다 — 보통의 천장 거부
  (제품이 제 일을 한 것)까지 경보가 된다(계획이 정한 것 11). 둘을 가르는 것은 `detail.operator` 다 — `local.ts` 가 위 자리마다
  짧은 이름을 싣는다: `tree-limit` · `unreadable` · `dangling-key` · `identity-broken` · `created-unjudged` · `created-at-key`.
  통보기는 `code === 'PATH_PROTECTED' && typeof detail.operator === 'string'` 도 보이고, 억제 키에 그 이름을 더하고(한 까닭이 다른
  까닭을 가리지 않게), 문장과 `operator` · `localLeft` 를 찍는다. 모델에게 가는 응답에는 `detail` 이 없다 — 그대로다.

- [ ] **Step 1: 실패 시험을 쓴다**
  - `register.test.ts`: 툴 표면이 정확히 여덟(`ssh_download` · `ssh_upload` 포함 — 테스트 제목의 "여섯" 도 고친다) · 모드 목록에
    `transfer` · 두 툴의 `policy` · `VALID_ARGS` 두 줄(`__proto__` 표) · 경로 1,025자 거부와 1,024자 통과(상수를 import 해서 —
    리터럴을 다시 적지 않는다) · 설명의 극성(업로드: `항상 사람 승인이 필요하다` · `소유자는 유지되지 않는다` ·
    `심볼릭 링크 이름은 거부한다` · `ssh_exec` 를 권한다 / 다운로드: `덮어쓰지 않는다` · `봉투`) · `toTransferResult` 의 키 열 개 · 업로드 문장 ·
    `auditIncomplete` 면 `isError` · 결과 어디에도 `verified` · `present` · `written` 키가 없다(설계 §12-2) ·
    `createFailureNotifier` 가 `SFTP_UNSUPPORTED` 를 운영자에게 찍는다 · 트리 상한 초과와 판정 불능 `PATH_PROTECTED` 는
    stderr 에 한 줄씩 · 경로가 천장에 닿은 보통 `PATH_PROTECTED` 는 0줄. `operator` 이름 여섯마다 **무엇을 하라는지가 잘리지 않고**
    나온다(문장의 마지막 글자까지 — F100) · 같은 호스트에서 이름이 다르면 두 줄, 같으면 한 줄 · `localLeft` 가 있으면 그 이름이 나온다.
  - `transfer-local.test.ts`: `local.ts` 의 `PATH_PROTECTED` 자리마다 — 운영자만 고칠 수 있으면 그 `operator` 이름이 있고, 모델이 다른
    파일을 고르면 되는 자리(`touchesCeiling` · 정체 일치 · 만든 것을 지운 경우)에는 없다.
  - `transfer-wiring.test.ts`(신규 — `tunnel-wiring.test.ts` 의 가짜 등록기 모양): 업로드 핸들러 → `structuredContent.outcome
    === 'renamed'` · 화면 1회 · 감사에 `transfer.begin`/`end` · **exec 의미론을 타지 않는다**(설계 §12-13) — `ctx.runPipeline` 과
    `ctx.deps.grants` 의 `find`·`mint`·`use`·`revoke` 를 **세는** 페이크로 두고 업로드·다운로드 뒤 `pipelineCalls === 0` ·
    네 메서드 호출 수 전부 0(`decline` 은 거부할 때만 한 번 — 런타임의 `grants` 가 exec 의 것과 `toBe`) · 화면에 exec 세션 문장 없음. ⚠ **던지는 페이크만으로는 증거가 아니다** — 핸들러가 `try { … }
    catch {}` 로 삼키면 전송은 성공하고 시험도 초록이다(라운드103 F3). 세고, 0 을 단언한다.
    `transfer` 절 없는 설정 → 코드 `TRANSFER_DISABLED` · 화면 0 · 천장 거부가 `PATH_PROTECTED` 코드로 나간다.
  - **핸들러가 `runTransfer` 앞에서 다이얼하지 않는다**(라운드103 F4): 등록된 `ssh_upload`·`ssh_download` 핸들러를 Task 7 의
    `startLoopbackSshd()`(`../../core/test/helpers/loopback-sshd.js` — 두 패키지 시험을 `tsconfig.test.json` 이 함께 본다)를
    향한 설정으로 부르고 감사는 `transfer.begin` 에서 던지게 둔다 → `AUDIT_WRITE_FAILED` · `barrier()` 뒤 `accepts === 1`(장벽뿐) ·
    `sessions` 0 · `ops` 가 빈 배열. 코어 루프백 시험은 `runTransfer` 만 부르므로 **이음매(핸들러)** 의 선행 연결을 못 본다 —
    1-T 게이트 4 가 배운 것이다.
  - `boot.test.ts`: `transfer.localRoot` 가 설정 디렉터리 안 → `exit(1)` · stderr `[CONFIG_INVALID]` · `ssh_list_hosts` 의
    `structuredContent.transfer` 가 키 정확히 둘(`localRoot` · `remoteRoots`) · 절이 없으면 `null` · 호스트 항목 키 여섯 그대로 ·
    `defaultBuildDeps` 의 `transfer.audit`·`inventory`·`taint` 가 `deps` 의 것과 `toBe` · `transfer.configPath`·`stateDir` 이 부팅이
    쓴 그 값 · `buildDeps` 스텁 전부에
    `transfer: FAKE_TRANSFER`(`FAKE_CONNECTOR` 옆에 하나).
  - `error-codes.test.ts`(MCP): `KNOWN` 에 `CONFIG_INVALID`(부팅 — `localRoot` 가 설정 디렉터리 안).
  - `structure-gates.test.ts`: `createSsh2TransferAdapter` 기대값에 `'mcp-server/src/server.ts import'` · `'mcp-server/src/server.ts use'`.
- [ ] **Step 2: 실패를 본다** — `npx vitest run --project unit packages/mcp-server/test/register.test.ts packages/mcp-server/test/transfer-wiring.test.ts packages/mcp-server/test/boot.test.ts`
  → FAIL(툴 여섯 · 모듈 없음 · `transfer` 절 없음).
- [ ] **Step 3: 구현한다** — 위 모양. `RegisterContext` 를 만드는 시험 픽스처 전부에 `transfer` · `runTransfer` 를 더한다 —
  선택 필드로 두지 않는다(`TunnelRuntime` 선례: 선택이면 잊고, 잊으면 런타임에야 깨진다). **같은 커밋에서 외부 표면을
  맞춘다** — `doc-integrity` 의 툴 집합 동치 게이트가 `README.md` · `README.ko.md` · `docs/operator-guide.md` 를 등록된 툴
  집합과 대조한다: README 두 벌의 툴 표에 두 줄씩(영문 · 한국어 — 절 개수는 바꾸지 않는다), 운영자 가이드 「지금 할 수 있는
  것과 없는 것」 의 **된다** 에 `ssh_upload` · `ssh_download` 행, **안 된다** 에서 "파일 전송(SFTP)" 을 뺀다. **툴 수를 적은 문장도
  고친다**(F103) — 게이트는 이름만 센다: `git grep -nE "툴 여섯|six tools" -- README.md README.ko.md docs/operator-guide.md` 이 0줄이
  될 때까지. 가이드의 전송 절 본문은 Task 12 다.
- [ ] **Step 4: 통과를 본다** — 같은 명령 + `packages/core/test/transfer-local.test.ts packages/mcp-server/test/error-codes.test.ts packages/core/test/structure-gates.test.ts packages/core/test/doc-integrity.test.ts` → PASS.
- [ ] **Step 5: 커밋** — `npm run check && git add … && git commit -m "feat(1-C): ssh_upload · ssh_download — transfer 모드 · 전용 화면 · ssh_list_hosts 의 transfer 절 (B-177)"`
- [ ] **Step 6: mutant** — `transfer` 분기에서 `createElicitApprover` 를 쓴다 · 분기가 `try { await ctx.runPipeline(…) } catch {}`
  를 곁들인다(호출 수가 문다) · 분기가 `runTransfer` 앞에서 호스트로 `net.connect`(핸들러 루프백의 `accepts`) ·
  전송 런타임의 `audit` 를 새 싱크로 ·
  `list-hosts` 의 `transfer` 에 세 번째 키 · 부팅 `localRootBootIssue` 생략 · `operator` 를 억제 키에서 뺀다 ·
  통보기가 `operator` 없는 `PATH_PROTECTED` 도 찍는다 · `stateDir` 을 설정 디렉터리로 바꿔 넘긴다 ·
  `OPERATOR_VISIBLE_CODES` 에서 `SFTP_UNSUPPORTED` 제거.

### ⚠ 착지했다 — **실물이 진실원이다**

실물은 `server.ts` 의 `transfer` 분기와 `defaultBuildDeps` · `tools/upload.ts` · `tools/download.ts` 이고, 이음매는
`transfer-wiring.test.ts` 가 잰다. 위와 다른 넷: `operator` 이름이 일곱이다(`created-left` — 천장 안에 만든 것을 지우지 못했다.
치울 사람은 운영자다) · 통보기는 코드가 아니라 `operator` 를 본다 — 만든 **뒤에** 천장을 판정하지 못하면 코드가 `TRANSFER_FAILED`
인데 그것도 운영자의 일이다 · 그때의 문장은 까닭의 문장까지 싣는다 · 판정 불능 문장들이 운영자가 고칠 것을 말한다. 억제 키에는
`operator` 와 함께 `localLeft` 도 든다 — 까닭이 같아도 치울 파일은 다르다. 멈추라는 신호가 답 없는 원격의 업로드 중에 와도
`transfer.end` 가 남는지는 `process-survival.test.ts` 가 실물 프로세스로 잰다.

## Task 11: 실 sshd — 바꿔치기 · 선언된 한계의 회귀 증빙 · 확장 잠금

**Files:**
- Create: `test/integration/transfer.test.ts`
- Modify: `test/docker/Dockerfile.sshd`

> **백로그**: [B-154](../backlog.md) 마지막 조각 바꿔치기(심볼릭 · 하드)에도 밖 파일이 그대로 · 「못 막는 것」은 **뚫린다는 것을 실증**한다 · [B-177](../backlog.md) 링크 이름 · 모드 · FIFO 를 진짜 `sftp-server` 로

**Interfaces:**
- Consumes: `runTransfer`(실 `createSsh2TransferAdapter` · `realLocalFs` · 메모리 싱크 · `accept` 승인자 · `stageHooks` ·
  고정 `newTransferId`) · `startSshd` · `inContainer`

`Dockerfile.sshd` 에는 `AllowTcpForwarding` 줄과 같은 모양의 실효값 검사를 하나 더한다 —
`&& /usr/sbin/sshd -T | grep -qix 'subsystem sftp internal-sftp'`. 빌드 때 죽은 설정이 초록으로 지나가지 않게(터널 주석의 교훈).
저자 실측(2026-10-29 · 이미지 `sentinel-sshd:test`):

    $ MSYS_NO_PATHCONV=1 docker run --rm sentinel-sshd:test sh -c 'ssh-keygen -A >/dev/null 2>&1; /usr/sbin/sshd -T | grep -i "^subsystem"'
    subsystem sftp internal-sftp

- [ ] **Step 1: 시험을 쓴다** — 원격 루트 `/srv/root`(tester 소유) · 밖 `/home/tester/outside` · `victim`:
  1. 업로드 성공 — `outcome: 'renamed'` · 원격 `sha256sum` = 로컬. **확장이 있는 실 서버에서 rename 까지 간다** — ssh2 의
     private `_extensions` 판정이 움직이면 여기서 죽는다(설계 §3-3).
  2. 모드(결정 7) — `600` · `755` 를 덮어써도 그대로다 · `4755` 는 `755` 가 된다 · 새 파일은 `touch` 로 만든 파일과 모드가 같다.
     sshd 의 umask 를 `027` 로 바꾸고 다시(`Subsystem sftp internal-sftp -u 0027`) · 부모에 기본 ACL 이 있을 때도 같은지는
     `setfacl` 이 이미지에 있을 때만 본다. 끝난 디렉터리마다 `.sentinel-*` 가 없다.
  2-1. **링크 이름**(결정 6) — `ln -s real ln` 뒤 `ln` 으로 올린다 → `TRANSFER_SOURCE_INVALID` · `real` 의 sha256 과 링크가 그대로다.
  2-2. **FIFO**(F352) — `mkfifo` 한 이름을 내려받는다 → `TRANSFER_SOURCE_INVALID` · 연결을 닫은 뒤 그 세션의 `sshd` 자식이 남지 않는다
     (`ps` 를 유계로 폴링).
  2-3. **없는 부모**(F355) — 한 겹 · 두 겹 없는 폴더가 같은 문장이다. 어느 stage 인지는 단언하지 않는다 — 서버가 정한다.
  3. `beforeRename` 에서 대상 이름을 `victim` 을 가리키는 **심볼릭 링크**로 → `victim` 바이트 그대로 · 대상은 우리 바이트의 일반 파일.
  4. 같은 자리 **하드 링크**(`ln -f victim 대상`) → `victim` 바이트 그대로.
  5. 디렉터리 대상 → `TRANSFER_SOURCE_INVALID` · 그 디렉터리에 `.sentinel-*.tmp` 가 없다(설계 §12-7 실물 절반).
  6. 미리 깐 `escape → /etc` 아래 → `PATH_OUTSIDE_ROOT` · `transfer.end.remoteResolved` 는 `/etc/…` · 결과 객체에는 없다.
  7. **선언된 한계 — 열려 있음을 단언한다**(차단이 아니라 회귀 증빙 · GOVERNANCE §2-2):
     a. 중간 디렉터리 — `afterContain` 에서 `/srv/root/sub` 를 `outside` 로 가는 링크로 → 파일이 **`outside` 에 생긴다**.
     b. 다운로드 마지막 조각 — `beforeOpen` 에서 대상을 `victim` 링크로 → 받은 sha256 = `victim` 의 sha256. 같은 바꿔치기를
        `afterContain` 에서 하면 `lstat` 이 보고 `TRANSFER_SOURCE_INVALID` 다(이쪽은 막는 것이다).
     c. rename 전 임시 이름 — `beforeRename` 에서 `tempNameOf(id)` 를 다른 바이트로 갈아 놓는다 → 결과와 `transfer.end` 가
        `renamed` · 대상 sha256 ≠ 승인 sha256 · 결과 키 열 개 그대로("그 바이트가 그 경로에 있다" 필드 없음 — 설계 §12-2).
     d. 다운로드 쪽 하드 링크 — 미리 깐 `ln victim 대상` → 밖 바이트를 읽는다.
     e. 열기 직전의 FIFO — `beforeOpen` 에서 대상을 `mkfifo` 로 → `TIMEOUT`(호스트의 `defaultTimeoutMs` 를 짧게) · 그 세션의 `sshd` 자식이
        남는다. 끝나면 시험이 `: > 대상` 으로 그것을 풀어 준다.
  각 한계 시험의 이름에 "선언된 한계" 를 넣는다 — 누가 그 창을 닫으면 이 시험이 빨개지고 **문서를 같이 고치라는 신호**가 된다.
- [ ] **Step 2: 돌린다** — `npm run test:integration -- test/integration/transfer.test.ts`(Docker 필요 · 없으면 스킵) → 1~6 과 2-1~2-3 PASS ·
  7 의 다섯이 **열려 있음**으로 PASS. 하나라도 예상과 다르면 멈추고 설계 §2-2 와 대조한다 — 시험을 맞추지 않는다.
- [ ] **Step 3: 커밋** — `npm run check && npm run test:integration && git add … && git commit -m "test(integration): 전송 실 sshd — 마지막 조각 바꿔치기 · 선언된 한계 다섯의 회귀 증빙 · 확장 잠금 (B-154)"`
- [ ] **Step 4: mutant** — 어댑터의 임시 이름 + rename 을 대상 직접 `open(P', 'w')` 로 바꾼다(3·4 가 `victim` 덮임으로 죽는다) ·
  `lstat` 종류 판정 제거(5 · 2-2) · 대상 전체를 `realpath` 로 푼다(2-1) · `fsetstat` 제거(2).

## Task 12: 문서 · 예제 · 착지 정리

**Files:**
- Create: `examples/transfer.config.json`
- Create: `packages/core/test/example-transfer-config.test.ts`
- Modify: `packages/mcp-server/test/operator-guide.test.ts`
- Modify: `packages/core/src/types.ts`

> **백로그**: [B-154](../backlog.md) `SECURITY.md` 범위 밖 목록에 §2-2 · [B-159](../backlog.md) 스펙 §9 의 한 문장 · [B-153](../backlog.md) · [B-155](../backlog.md) · [B-156](../backlog.md) · [B-177](../backlog.md) 착지 표기 · [B-162](../backlog.md) 로컬 천장에 남은 자리를 소유자 질문이나 선언으로(이 태스크가 소유한다)

**문서(같은 커밋):** `docs/operator-guide.md` · `SECURITY.md` · `docs/superpowers/specs/2026-08-10-sentinel-ssh-slice1-design.md` ·
`docs/superpowers/specs/2026-10-29-slice1c-transfer-design.md` · `CLAUDE.md` · `docs/superpowers/GOVERNANCE.md` · `docs/superpowers/backlog.md`

- [ ] **Step 1: 실패 시험을 쓴다** — `example-transfer-config.test.ts`(`example-tunnel-config.test.ts` 규율): 예시가
  `parseConfig(raw, 'posix')` 를 통과 · `transfer` 가 **정확히** `{ localRoot: '/srv/sentinel-transfer', remoteRoots:
  ['/srv/app/incoming', '/srv/app/releases'] }`(집합 잠금 — 루트를 넓히면 빨갛다) · `localRootBootIssue(localRoot,
  '/home/operator/.sentinel-ssh', 'posix') === undefined` · `transfer` 절을 지우면 `runTransfer` 가 `TRANSFER_DISABLED`.
  `operator-guide.test.ts`: 가이드가 `transfer` · `localRoot` · `remoteRoots` · `examples/transfer.config.json` 을 담는다([B-125] 와
  같은 반대 방향 검사).
- [ ] **Step 2: 실패를 본다** — `npx vitest run --project unit packages/core/test/example-transfer-config.test.ts packages/mcp-server/test/operator-guide.test.ts` → FAIL.
- [ ] **Step 3: 쓴다**
  - `examples/transfer.config.json` — 호스트 하나 · `autoAllow: []` · 위 `transfer` 절.
  - `docs/operator-guide.md` — 「지금 할 수 있는 것과 없는 것」 뒤에 **「파일 전송 — SFTP」** 절(번호를 다시 매기지 않는다 —
    다른 문서가 절 번호로 가리키는 곳이 있다): `transfer` 절 · `localRoot` 는 실제 경로(링크 금지 — Windows 는 `C:/…`) ·
    설정 디렉터리를 담지 않는다 · 천장 · 64 MiB · 다운로드는 새 파일만 · 업로드는 임시 이름 + `posix-rename`(
    `posix-rename@openssh.com` 이 없는 서버는 `SFTP_UNSUPPORTED`) · 권한 비트는 지키고 소유자·그룹·ACL·특수 비트는 못 지킨다(그룹
    비트가 새 그룹에 적용된다) · 새 파일의 권한은 서버 기본값이고 그것을 재는 빈 파일이 잠깐 생긴다 · 심볼릭 링크 이름으로는 못
    올린다 · **걸리는 시간** — 64 MiB 를 기본 시한 120초에 옮기려면 4.5 Mbit/s 가 필요하고, 조각을 하나씩 보내므로 왕복 시간도 든다(OpenSSH
    는 259번, OpenSSH 로 보이지 않는 서버는 약 2,300번 — 왕복 50 ms 면 각각 13초 · 116초). 느리면 그 호스트의 `defaultTimeoutMs` 를
    올린다 · 동시에 둘까지 · `ChrootDirectory` 면 `remoteRoots` 를 chroot 안의 시야로 ·
    선언된 창(GOVERNANCE §2-2) · 예시 파일 · 이름에 ZWNJ · ZWJ 가 든 파일(페르시아어 · 인도계 문자 · 이모지 결합)은 전송하지
    못한다(`hasDeceptive` 가 거부한다 — Task 2 검토 M6) · 매핑된 네트워크 드라이브(`Z:`)는 `localRoot` 가 될 수 없다
    (`realpath` 가 UNC 로 풀고 부팅 판정이 UNC 를 거부한다).
  - `SECURITY.md` — 영문 · 한국어 둘 다 범위 밖 목록에 §2-2(원격 전송 루트를 SSH 사용자 외에 쓸 수 있는 경우 · 천장 밖 로컬 경주).
  - 1-A 스펙(설계 §14 「착지할 때 고칠 문장」): §4-2 의 `SftpOperation` · `Operation.kind:'sftp'` → 전송 설계를 가리킨다 · §5-1
    "모든 원격 작업이 이 단일 진입점" → exec 계열 · 터널과 전송은 전용 경로 · "SFTP 연산은 truncate/taint 가 no-op" 삭제 · §6-2
    다운로드는 새 파일만 · `localPath` 는 상대 · §6-5 상한 행(전송 64 MiB · 경로 1,024 · 천장 4,096)과 "`structuredContent`
    (전 원격 툴 공통)" → exec 계열 · `taintId` 의 "SFTP 는 null" 삭제 · §9 에 "다운로드한 바이트는 봉투가 보지 못한다"([B-159]) ·
    §10-2 T8 → 전송 설계 §12.
  - 전송 설계: §7 에 `transfer.end.detail?`(계획이 정한 것 10) · §14 「착지할 때 고칠 문장」을 착지 표기로.
  - `types.ts` — `Intent` 유니온 주석의 "C단계에서 이 유니온에 추가한다" → "전송은 `Intent` 를 넓히지 않는다 — 자기 요청 타입을
    갖는다(전송 설계 §5)".
  - `CLAUDE.md` 「지금」 — 1-C 결정 줄을 전송 게이트 블록으로 흡수한다(1-T 블록 모양 · **순증 6줄 이하**): 착수 게이트 넷과 그
    시험 파일(`transfer-loopback` · `test/integration/transfer` · `transfer-local` · `transfer-run`) · "넷이 각각 다른 경로를 막는다".
    "다음은 **1-C**" 를 실물에 맞춘다(커넥션 풀은 [B-158]).
  - `CLAUDE.md` 의 「진행 상태는 손으로 적지 않는다」 문장을 **A단계 계획에 한정한다**(F103) — `wbs-status.test.ts` 는 그 계획
    하나만 읽고, 이 계획의 태스크는 파일을 고치기만 하는 것이 있어 산출물 대조로 상태를 유도할 수 없다.
  - GOVERNANCE §2-2 의 「전송은 구현 전이다」 문단을 지운다 — 그때부터 목록이 지금의 동작이다.
  - GOVERNANCE §5 로드맵의 1-C 행 — 전송 착지 · 사후 라운드 링크 · 풀은 [B-158].
  - 백로그 — B-153 · B-154 · B-155 · B-156 · B-159 헤더에 `DONE` 과 착지 문단(커밋 · 시험 · mutant). B-160 · B-158 은 그대로.
- [ ] **Step 4: 통과를 본다** — 같은 명령 → PASS. 그리고 `npm run check` — `doc-integrity` 의 닫힌 항목 게이트가 `DONE` 으로 바꾼
  ID 를 "잔여 · 착수 · 남은 · 아직" 과 한 단락에 둔 문장을 가리키면 **그 문장을 고친다**(게이트를 끄지 않는다).
- [ ] **Step 5: 커밋** — `npm run check && npm run test:integration && git add … && git commit -m "docs(1-C): 전송 착지 — 운영자 가이드 · 예시 · SECURITY 범위 · 스펙 문장 · 백로그 (B-153 · B-154 · B-155 · B-156 · B-159)"`

### ⚠ 착지했다 — **실물이 진실원이다**

계획과 다른 것만 적는다.

- `types.ts` 의 `Intent` 주석은 앞 태스크가 이미 고쳤다. 여기서는 `Operation.kind` 주석의 "나중에 sftp" 만 지웠다.
- 가이드 시험이 상한 셋 · `operator` 이름의 집합 · stderr 와 화면의 문안을 코드와 대조한다.
- 스펙은 적힌 자리 말고도 §5-2 · §5-3 · §5-4 · §5-5 · §10-1 이 같은 사실을 옛 모양으로 적고 있어 함께 고쳤다.
- 넷째 게이트(승인 대기 중 바뀐 파일)를 실제로 바꿔 보는 시험은 `transfer-loopback.test.ts` 에 있다. `transfer-run.test.ts` 는 한 번만
  읽는 순서를 본다. 다시 읽는 mutant 는 둘 다에서 죽는다.
- 백로그는 PR 을 여는 쪽이 고쳤다 — [B-154] 는 `test/integration/transfer.test.ts` 가 통과한 뒤다.

## 완료 게이트

- `npm run check` 초록 · `npm run test:integration` 초록 · PR 마다 CI 다섯 잡 초록.
- **착수 게이트 넷이 전부 있고 각각 이름 붙은 mutant 로 물린다**(설계 §12) —
  `transfer-loopback.test.ts`(append 실패 → 서버가 **수락한** 것 0 — 장벽 뒤에 센다. 핸들러 쪽은 `transfer-wiring.test.ts` 가
  같은 서버로) · `test/integration/transfer.test.ts`(바꿔치기 · 선언된 한계) ·
  `transfer-local.test.ts`(천장 — 중첩 · 상한 · bigint) · `transfer-run.test.ts`(승인 대기 중 바뀐 파일).
  **넷이 각각 다른 경로를 막는다** — 하나가 빠지면 나머지가 초록인 채로 뚫린다(1-T 게이트 넷과 같은 문장).
- 구조 게이트(Task 8)의 줄마다 심은 위반이 `KILLED`.
- Grok 사후 라운드 넷(PR A~D)의 리뷰 파일이 `reviews/` 에 있고, 발견은 재현했거나 반박을 기록했다.
- 백로그: B-153 · B-154 · B-155 · B-156 · B-159 `DONE`, B-160(exec 배선) · B-158(풀) 열림 그대로.
