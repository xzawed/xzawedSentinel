# 라운드67 — B-128 의 **부팅 그물** 축 (불변조건 9)

- **대상**: `packages/mcp-server/src/server.ts` 의 `main()` · `defaultBuildDeps` · `cli.ts`
- **수단**: `grok_build_delegate` · `sandbox: read-only` · 1축 · effort high
- **시점**: 라운드63 의 첫 위임이 900초에 죽어 못 문 축 둘 중 하나다([B-128]).
  **나눠서 도는 첫 라운드** — 남은 축은 「게이트 vs 매처」이고 라운드68 이다.
- **묻는 것**: `main()` 안의 **모든 throw 가 `io.exit(1)` 에 닿는가** ·
  반쯤 조립된 `deps` 가 `registerAll` 에 닿을 수 있는가
- **판정**: `BREAKS — unwritable audit serves; trust skips io.exit(1)`

1축으로 좁힌 것이 주효했다 — 라운드63·66 에서 두 번 겪은 900초 유휴 타임아웃이 나지 않았다.

## 판정 요약

| ID | 주장 | 저자 실측 | 처리 |
|---|---|---|---|
| S3-1 | 쓸 수 없는 감사인데 서비스한다 | **재현됨** | 채택 · 등급 하향(HIGH→MED) |
| S2-1 | `trust` 가 `io.exit` 을 건너뛴다 | **절반 재현** — 종료는 한다 | 채택 · 프레이밍 교정 |
| S1-1 | catch 안 `stderr` 가 던지면 종료 누락 | **코드 성질 재현** · 유발원 미증명 | 채택 |
| S2-2 | `io.exit(2)` 뒤로 흘러 서버가 뜬다 | **반박** — 실물 2회 정상 종료 | 구조로만 닫음 |
| S3-2 | 실패한 `registerAll` 뒤 sweep 생존 | **반박** — 전제가 실물에서 불성립 | 미반영 |

---

## S3-1 · 쓸 수 없는 감사인데 서비스한다 — MED · 채택

**위치** `server.ts` 의 `main()` — 감사 검사가 `audit.verify(cfg.tenantId)` **하나**였다.
`chain.ts` 의 `createFileAuditSink` 는 **지연 개방**이라 생성 시점에 파일을 열지 않는다.

**주장** `verify` 는 읽기다. 쓰기 불가 상태를 통과시킨다.

**실제** (Windows 11 · Node v22.18.0 · 2026-09-13). 빈 `local.jsonl` 을 `0o444` 로 두고
`main()` 을 구동했다:

```
읽기전용 적용: YES
verify(부팅이 보는 것) = {"ok":true}
append = AUDIT_WRITE_FAILED | 감사 레코드를 쓸 수 없다: Error: EPERM: operation not permitted, open '...'
RESULT exits=[] connected=true
```

**등급을 내린 이유.** Grok 은 HIGH 로 냈지만 **fail-open 이 아니다** — `append` 가 던지므로
`exec` 은 거부된다(불변조건 1 은 지켜진다). 깨지는 것은 불변조건 9 의 **부분 로드 금지**다:
감사 반쪽이 죽은 채로 서비스가 살고, 운영자는 **첫 `exec` 에 가서야** 안다.
"부팅은 그물 하나" 라는 계약이 거짓이었다.

**수정** `AuditSink` 에 `probeWritable(tenantId): VerifyResult` 를 두고 `main()` 이
`verify` **다음에** 묻는다. 파일 싱크의 구현은 `append` 가 실제로 하는 것을 그대로 한다 —
`mkdir` + `open(a)` + `close`. **바이트는 0** 이다.

세 가지를 의도적으로 하지 않았다:

- **`verify` 에 얹지 않는다.** 그 이름은 체인 무결성이고 읽기 경로도 부른다. 묻는 것이
  다르면 자리도 다르다. 섞으면 다음 사람이 어느 쪽이 깨진 건지 못 읽는다.
- **`access(W_OK)` 를 쓰지 않는다.** Windows 에서 디렉터리에 대해 읽기 전용 속성만 보므로
  **거짓 초록**을 준다.
- **`server.ts` 가 경로를 다시 조립하지 않는다.** 감사 파일 경로를 아는 것은 싱크 하나다 —
  두 번째 해석기를 만들면 그것이 곧 레퍼런스 프로젝트 C1 의 실패 형태다.

**남긴 구멍을 적는다.** 탐침은 **지금 이 순간만** 답한다. 부팅 뒤 권한이 바뀌면 여전히
`append` 에서 죽고, 파일이 **이미 있을 때**의 앵커 쓰기(tmp+rename, 디렉터리 쓰기 필요)는
증명하지 않는다. 주석이 그렇게 적혀 있다 — 집행하지 않는 성질을 주장하지 않는다.

## S2-1 · `trust` 가 부팅 그물 밖이다 — MED · 채택 (프레이밍 교정)

**위치** `cli.ts` 의 `runTrust` → `bootConfig(bio)` 가 `try` 밖이었다.

**Grok 의 주장** "`io.exit` 이 불리지 않는다 · fail-closed 가 아니다."

**저자 실측 — 절반 틀렸다.** 실물 프로세스를 띄웠다:

```
$ SENTINEL_SSH_CONFIG=<없는 경로> node packages/mcp-server/dist/cli.js trust list
Error: ENOENT: no such file or directory, open '...'
    at bootConfig (.../server.js:349:38)
    at runTrust (.../cli.js:31:17)
EXIT=1
```

**종료 코드 1 은 난다** — 최상위 await 의 미처리 거부를 Node 가 종료로 바꾼다.
그러므로 **fail-closed 이긴 하다.** Grok 의 문장은 과장이다.

**그럼에도 채택하는 이유 둘.**
① `trust` 는 **불변조건 2 의 유일한 복구 경로**인데(미등록 호스트에서 `exec.ts` 가 안내하는
바로 그 명령), 운영자에게 내부 경로가 박힌 원시 스택을 보여 준다.
② **그물 밖이라 아무 테스트도 그 경로의 종료를 세지 않았다.** 다음 사람이 이 예외를
삼켜도 초록이다 — 이것이 진짜 결함이다.

`CONFIG_INVALID` 의 `issues` 는 Node 의 기본 검사기가 `detail` 을 펼쳐 **보여 주기는 한다**
(실측). 손실은 `forMessage` 정제와 5건 상한이지 목록 자체가 아니다.

**수정** 분기를 `runCli(argv, io, actions)` 로 뽑아 `server.ts` 에 두고, `trust` 갈래를
`try/catch → reportBootFailure` 로 감쌌다. `cli.ts` 는 이제 **무엇을 주입할지**만 말한다.

## S1-1 · catch 안에서 `stderr` 가 던지면 종료가 누락된다 — MED · 채택

**위치** `main()` 의 catch — `io.stderr(...)` 두 줄 **뒤에** `io.exit(1)` 이었다.

**실제**

```
S1-1  exits=[]  settled=rejected:stderr-boom
S1-1b serving=true exits=[]     ← connect 가 전송을 켠 뒤 던진 경우
```

**유발원은 증명하지 못했다.** 실물 `process.stderr.write` 는 fd 2 를 닫은 뒤에도 던지지
않았다(`S1-1c 실물 stderr: 안 던짐`). **그렇게 표시한다.**

**그럼에도 닫는 이유**: 불변조건 9 는 "알린다" 가 아니라 "죽는다" 이다. 보고가 종료의
전제조건이면 안 된다. `reportBootFailure` 가 `finally { io.exit(1) }` 로 짊어진다.

## S2-2 · `io.exit(2)` 뒤로 흘러 서버가 뜬다 — **반박**

Grok 은 `process.exit` 을 **패치해서** 재현했다. 실물로 2회 쟀다:

```
$ node packages/mcp-server/dist/cli.js bogus            → EXIT=2   (서버 안 뜸)
$ node packages/mcp-server/dist/cli.js trust list       → EXIT=0   (서버 안 뜸)
```

`process.exit` 은 돌아오지 않으므로 **제품에서는 도달 불가**다. 라이브 결함이 아니다.

**그래도 구조로 닫았다.** 그 성질을 떠받치던 것이 `exit: (code) => never` 라는 **타입 주석
하나**였고, 이 저장소는 "주석이 주장하고 아무도 집행하지 않는" 형태로 세 번 무너졌다
(CLAUDE.md 다섯째 규칙이 그것이다). `runCli` 의 각 갈래가 `return` 으로 끝난다 — 종료가
돌아와도 다음 갈래로 새지 않고, 그것을 테스트가 센다.

## S3-2 · 실패한 `registerAll` 뒤 sweep 이 산다 — **반박**

전제가 "`io.exit` 이 돌아온다" 이고 위에서 그것이 실물에서 성립하지 않음을 쟀다.
실물 `process.exit` 은 타이머를 포함해 프로세스를 끝낸다. S1-1·S2-2 를 닫으면 전제 자체가
사라진다. **추측 경로에 정리 코드를 넣지 않는다** — 아무도 시험하지 않는 분기가 하나 는다.

---

## 무너지지 않은 것 (Grok 이 구동해 exit(1) 을 확인한 throw 지점)

전부 `exits=[1]` · `connected=false` 였다:

- stdout 가드 설치 throw
- `bootConfig` — ENOENT · JSON 파싱 · 스키마 거부
- `buildDeps` 동기 throw
- `audit.verify` throw · `{ok:false}` · 메서드 부재
- `scheduleSweep` throw
- `connect()` 거부

그리고:

- **체인 검증 실패는 레지스트리·sweep 보다 먼저**다 (`sweepCalled:false`) — 실패 시
  살아 있는 타이머가 남지 않는다.
- `buildDeps` 가 거부된 Promise 를 주면 `TypeError` + `unhandledRejection` **이면서**
  `exit(1)` 도 난다.
- 실물 `process.exit` 은 돌아오지 않는다.

저자가 덧붙여 확인한 것:

- **탐침은 체인을 오염시키지 않는다** — `append` 후 탐침을 돌려 파일 바이트가 동일함을 단언.
- **탐침이 만든 파일은 0600** 이다(POSIX 에서만 검사 — Windows 는 모드를 그렇게 쓰지 않는다).
- **깨진 체인이면 탐침이 아예 안 돈다** — 죽을 자리에 파일을 남기지 않는다(순서 테스트).
- `defaultBuildDeps` 가 만드는 **실물 싱크**가 탐침을 갖는지 따로 센다(라운드40 R40-03b 논거).

## mutation

커밋 뒤에 걸었다(`tdd-evidence`). 치환기는 대상 문자열이 없으면 **exit 9 로 끝난다** —
라운드26 에서 조용히 안 문 `sed` 가 "살아남았다" 로 읽힌 적이 있다.

| 변이 | 결과 | 문 테스트 |
|---|---|---|
| M1 `main()` 의 `probeWritable` 검사를 상수 `{ok:true}` 로 | **사멸** | 「감사를 쓸 수 없으면 부팅이 죽는다」 |
| M2b `reportBootFailure` 의 `try/finally` 를 벗겨 초판(순차) 모양으로 | **사멸** | 「catch 안에서 stderr 가 던져도 종료는 부른다」 |
| M3 `runCli` 의 `trust` 갈래 `return` 제거 | **사멸** (3건) | 「trust 는 trust 만 돈다」 외 |
| M4 `runCli` 의 `trust` `try/catch` 제거 | **사멸** | 「trust 가 부팅에서 던지면 같은 그물로 죽는다」 |
| M5b′ 파일 싱크 `probeWritable` 이 첫 줄에서 `{ok:true}` | **사멸** (2건) | 「쓸 수 없으면 not-ok 다」 · 「탈출하는 tenantId」 |
| M6 사용법 갈래의 `return` 제거 | **사멸** | 「알 수 없는 인자는 사용법 + exit 2」 |
| M7 탐침을 체인 검증 **앞**으로 | **사멸** (2건) | 「체인 검증이 쓰기 탐침보다 먼저다」 |

**M2 는 유효한 변이가 아니었다 — 기록해 둔다.** 첫 시도는 `finally` 를 `catch {}` +
뒤따르는 `io.exit(1)` 로 바꿨고 전부 초록이었다. 잠깐 생존자로 읽혔지만, 그 모양은
**결함이 아니라 올바른 대안 구현**이다(보고가 던져도 종료는 난다). 변이가 초록이면
먼저 의심할 것은 테스트가 아니라 **변이가 정말 결함인가**다.

**남은 구멍 하나를 적는다.** `dist` 를 태우는 테스트가 있어(mcp-server 테스트는
`@sentinel-ssh/core` 를 빌드 산출물로 본다) **변이 원복 뒤 재빌드를 빠뜨리면** 다음
변이가 깨진 `dist` 를 물고 "no tests" 로 끝난다. 실제로 한 번 그렇게 읽을 뻔했다 —
`git checkout` 뒤에 `npx tsc -b` 를 같이 돈다.
## 백로그

[B-128] `DONE-PARTIAL` — **부팅 그물** 축 닫음. **게이트 vs 매처** 축은 라운드68.
[B-132] 신설 — 탐침이 답하지 않는 창(부팅 이후 권한 변화 · 기존 파일의 앵커 쓰기).
