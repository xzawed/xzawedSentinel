# 라운드108 — 전면 감사와 후속 순서 (1축 · 순서 검토)

- **날짜**: 2026-12-26
- **축**: 단 하나 — **"이 순서대로 하면 앞 PR 이 뒤 PR 을 더 나쁘게 만들거나, 뒤에 둔 것이 앞에 와야 하는가"**
- **대상**: [후속 계획](../plans/2026-12-26-audit-followup.md) · 기준 `b6286b2`
- **수단**: `grok_build_delegate` · `sandbox: read-only` · 세션 `f0474aa2-b492-490b-8cf3-da5b8ffa9d30` · 소스만 읽었다(실행 없음)

## 판정

> `VERDICT: start with PR 1 in this order - NO — 1–14, B-182 concurrency cap, 15, 16, 17. In PR 7, make finish safe on lock failure (same slot).`

1번부터 시작하는 것은 그대로이고, 셋을 고쳤다.

| ID | Grok | 저자 확인 | 반영 |
|---|---|---|---|
| ORD-1 | 터널은 닫혔는데 기록 실패가 오류로 나가고 닫힘 기록은 다시 시도되지 않는다. 잠금이 그 실패를 흔하게 만든다 | **실행으로 재현** — 아래 | PR 2 가 타이머와 사람의 닫기를 **둘 다** 고친다. Grok 은 PR 7 에 두자고 했으나 결함이 지금도 있고 자리가 같아 앞으로 당겼다 |
| ORD-2 | 동시 수 상한은 전송이 64 MiB 버퍼를 들기 전이어야 하는데 "순서에 매이지 않는다" 표에 있다 | 맞다 — 계획 안의 모순이었다 | 번호 있는 PR 로 옮겼다 |
| ORD-3 | 결정 6 의 까닭이 GOVERNANCE §2-2 의 "막는 것" 과 반대다 | 맞다. 실측은 `realpath` 가 링크를 먼저 풀어 **풀린 이름**이 바뀜을 보인다(F351). §2-2 는 불변조건이 아니라 위협 모델 선언이다 | 결정 6 에 그 문장의 수정을 묶었다 |

    closeNow 던짐: 잠금 실패
    닫힘 1 목록 0 경고 [] 다시 닫기 -> false

**의존 하나를 풀었다.** Grok 은 종료 배선이 복구 판정을 기다릴 까닭이 없다고 봤고 맞다 — 소유자 답을 기다리는 PR 에 묶여 있을 이유가
없다. 대신 잠금 뒤에 둔다.

**무너지지 않은 것**: exec 시한 수정이 `connectReady` 추출보다 앞인 것 · PR 2~8 이 프로토콜 판에 기대지 않는 것 · 잠금 → 복구 순서.

## 감사 방법과 한계

- 27개 영역(코드 · 불변조건 · 문서 · 시험 · 계획 · 공급망 · 과거 라운드)과 빈칸 다섯을 나눠 읽고, 발견마다 다른 눈이 반증을 시도했다 —
  중간 이상은 셋(재현 · 설계 · 영향), 그 아래는 하나.
- 확정: 높음 2 · 중간 36 · 낮음 162 · 참고 32. 반증된 것 하나(F189 — 정기 CI 실행이 없다는 주장).
- **못 잰 것**: 리눅스 · macOS 의 종료와 파일 권한 · 전원 손실 · 실제 디스크 가득 · sentinel-ssh 를 실제 Claude Code 에 붙인 승인 화면.
  마지막 것은 같은 진입점을 쓰는 다른 서버의 접속 기록과 실물 CLI 시험으로 판단했다.
- git 이력 검사는 흔한 비밀 형식의 패턴 검색이다. 전문 스캐너는 돌리지 않았다.

## 직접 재현한 것

감사에 쓴 프로브를 쓰지 않고 저자가 새로 짜서, 고치지 않은 `b6286b2` 의 실물 CLI 와 `dist` 에 걸었다(Windows 11 · Node 22.18.0).

    F65   2025 판: 물음 2 · 실행됨 · 터널 열림      2026-07-28 판: 물음 0 · APPROVAL_DENIED · APPROVAL_UNAVAILABLE · 원격 도달 없음
    F334  이 PC 의 클라이언트 접속 기록 — 2026-07-28 951건(serveStdio 를 쓰는 서버 하나는 91건 중 87건)
    F13   종료코드 1 (네 번 중 두 번 — 패킷이 붙어 올 때만)   F339 종료코드 1   F340 종료코드 1 "Invalid Zlib instance"   F55 sweep 이 던짐
    F14   timeoutMs 1000 · 8초 동안 응답 없음                F16  끊긴 명령이 isError false
    F118  exitSignal 에 개행과 ESC 가 그대로                 F119 물음 1번에 id · sh -c · env -C · sudo 넷 실행
    F41   취소한 요청의 승인으로 rm -rf 가 묻지 않고 실행 · 발급 기록 없음
    F104  터널 거부의 감사 0줄      F70 꼬리가 화면에 없는데 실행      F122 U+3164 와 공백 2,000개가 그대로      F31 중복 policy 로 무승인 실행
    F52   FIN 뒤 응답 없음          F235 SSH 가 죽은 뒤에도 목록에 있음
    F28   프로세스 둘 → verify {ok:false, seq}      F29 앵커 한 줄 뒤 → 거부      F30 반쪽 줄 → 거부
    F85   Node 22.12.0~22.16.0 lstat.dev 0 · 22.18.0 정상
    F152  검증 무조건 수락 · 와이어 바꿔치기 · vetRecordOf 제거 — 유닛 전부 초록
    F183  main 의 규칙에 required_status_checks 없음

## 라운드107 을 바로잡는다

라운드107 은 SDK 2.5.0 이 승인 경계를 바꾸지 않는다고 닫았다. 물어본 입력은 전부 **옛 판의** `initialize` 로 붙은 것이었고 새 판은 시험하지
않았다. 결론은 옛 판에 대해서만 참이다. 상향 자체는 문제의 원인이 아니다 — 새 판이 승인을 막는 것은 서버가 그 판을 광고하기 때문이다.

## 등록부 — 확정된 발견 전부

번호는 감사가 붙인 것이다. 자리의 줄 번호는 `b6286b2` 기준이다. 묶음은 백로그의 같은 번호 항목이 소유한다.

### B-163 — 프로토콜 판 — 2026-07-28 에서 승인이 전부 자동 거부된다

- **F65** 높음 · 2026-07-28 프로토콜로 붙은 클라이언트에서는 모든 승인이 자동 거부된다 (같은 발견: F42)
  - 자리: packages/mcp-server/src/cli.ts:104-107, src/approver/elicit.ts:80-113, src/approver/tunnel-elicit.ts:72-100, src/server.ts:110-122
  - 무엇: serveStdio 는 새 프로토콜 판 2026-07-28 을 지원한다고 광고한다. 그 판에서는 서버가 elicitation/create 를 보낼 수 없어서 allowlist 밖 명령, 셸, 터널 승인이 사람에게 묻지도 않고 전부 거부된다.
  - 처방: 단기(S): 2025 판으로 고정한다(직접 전송 연결 또는 discover 비광고). 장기(L): inputRequired 흐름으로 옮기되 승인 응답을 승인 대상 바이트에 결박하는 설계와 적대 검증을 먼저 한다.
- **F334** 높음 · F65 확정: 권장 클라이언트가 실제로 2026-07-28 판을 골라, 승인이 필요한 exec·셸·터널이 기본 상태에서 전부 막힌다
  - 자리: packages/mcp-server/src/cli.ts:104-107, packages/mcp-server/src/approver/elicit.ts:80-113, packages/mcp-server/src/approver/tunnel-elicit.ts:72-100
  - 무엇: serveStdio 가 server/discover 에 2026-07-28 을 광고하고, Claude Code 는 stdio 서버에 discover 를 먼저 보내 그 판을 고른다. 그 판에는 서버가 사람에게 묻는 요청이 없어서 elicitInput 이 던지고 모든 승인이 거부로 끝난다. F65 가 비워 둔 '실제 클라이언트가 새 판을 고르는가' 의 답은 '고른다' 이다.
  - 처방: 단기(S): serveStdio 대신 (registrar as McpServer).connect(new StdioServerTransport()) 로 2025 판에 고정한다. 사본에서 tsc·eslint 0, mcp-server 유닛 228 통과, 실물 dist/cli.js 의 승인이 살아났다. 장기(L): inputRequired 흐름. 그 전까지의 우회 후보는 Claude Code 를 MCP_PROTOCOL_NEGOTIATION=legacy 로 띄우는 것이다(바이너리 문자열로만 확인, 실행하지 않음). 실물 확인: 가이드 4절대로 붙이고 id 를 시켜 승인 화면이 뜨는지 본 뒤, %LOCALAPPDATA%\claude-cli-nodejs\Cache\<프로젝트>\mcp-logs-sentinel-ssh 의 negotiatedProtocolVersion 을 읽는다.
- **F335** 중간 · 새 프로토콜 판을 재는 시험이 하나도 없고, 라운드107 은 승인 축을 '안전' 으로 닫았다
  - 자리: test/integration/cli-smoke.test.ts:96-107, docs/superpowers/reviews/2026-12-26 라운드107 리뷰의 판정, docs/superpowers/reviews/2026-08-10-reference-research.md:339,343,350
  - 무엇: 실물 CLI 시험은 2025-06-18 initialize 만 보낸다. discover 를 먼저 보내는 클라이언트의 승인 경로는 어디서도 재지 않는다. 라운드107 은 SDK 2.5.0 이 승인(elicitation) 기대를 바꾸는지 물었지만 새 판을 언급하지 않고 YES 로 닫았다. 새 판이 서버 쪽 질문을 없애고 MRTR 로 바꾼다는 사실은 2026-08-10 조사 문서에 이미 있었는데 백로그로 옮겨지지 않았다.
  - 처방: cli-smoke 에 server/discover 를 먼저 보내고, 서버가 새 판을 광고하면 봉투로 tools/call 을 부르는 클라이언트를 하나 둔다. 단언은 '승인이 필요한 exec 이 사람에게 질문을 만든다' 이다. 탐침 뒤 initialize 로 내려오는 경우와 두 메시지가 함께 도착하는 느린 부팅도 넣는다. 백로그에 새 판 항목을 만든다.
- **F73** 낮음 · serveStdio 팩토리가 같은 McpServer 인스턴스를 돌려준다
  - 자리: packages/mcp-server/src/cli.ts:104-107; src/server.ts:874
  - 처방: 팩토리 안에서 인스턴스를 만들고 등록한다. 첫 발견의 단기 수정을 하면 함께 없어진다.
- **F336** 낮음 · 단기 고침은 방법을 가려야 한다: discover 숨기기나 인스턴스 새로 만들기만으로는 승인이 다시 막힌다
  - 자리: packages/mcp-server/src/cli.ts:104-107, node_modules/@modelcontextprotocol/server/dist/stdio.mjs (processMessage 의 probe·legacy 갈래)
  - 처방: 전송 직접 연결을 택하고, initialize 전에 온 요청은 분명한 오류(-32022, supported 목록 포함)로 거절하는 문을 함께 둔다. 사본에서 그 문을 넣으면 옛 판, 탐침 뒤 옛 판, 느린 부팅은 모두 승인됐고 새 판 봉투는 조용한 거부 대신 -32022 를 받았다. 대가는 새 판만 하는 클라이언트가 붙지 못하는 것이다(ERA_NEGOTIATION_FAILED).
- **F337** 낮음 · 운영자 가이드의 설치 확인은 막히지 않는 경로만 보고, 승인 실패의 원인을 클라이언트 탓으로 안내한다
  - 자리: docs/operator-guide.md 4절(붙이기 확인), 6-1절 316-323행, README.md:38
  - 처방: 4절 확인에 allowlist 밖 명령 하나를 더해 승인 화면이 뜨는지 보게 한다. 6-1절에 프로토콜 판 확인(접속 기록의 negotiatedProtocolVersion)을 적는다.

### B-164 — 새 프로토콜 판의 승인 흐름(`inputRequired`)

- **F338** 참고 · 장기 고침(inputRequired)에서 서버가 승인을 묶을 조건: 첫 요청의 동결된 Operation 을 들고 기다려야 한다
  - 자리: packages/core/src/pipeline.ts (approve 단계), packages/core/src/wire/assemble.ts:188, packages/mcp-server/src/approver/elicit.ts, node_modules/@modelcontextprotocol/server/dist/index.mjs:1481-1579
  - 처방: (1) 불변조건 8: 첫 다리의 동결 Operation 을 서버가 보관하고 그것을 실행한다. 재조립을 택하면 툴 이름, hostId, wireHash, principal, 정책·인벤토리 epoch, 보인 taint 를 함께 묶고 터널은 자원 튜플과 tunnelEpoch 를 묶는다. (2) 서버가 만든 표를 한 번만 쓴다. (3) 불변조건 3: 상태 없는 답, 모르는 표, 만료, 답 없음, 모르는 grant 는 거부하고 감사를 남긴다. 묻기 전에 요청 봉투의 elicitation 능력을 확인한다. (4) 시한이 거부와 감사를 만들고, 연결이 닫히면 대기를 모두 거부하며, 시계는 unref 한다. (5) 불변조건 4: 세션 승인은 재개된 파이프라인 안에서 발급하고 epoch 를 다시 대조한다. (6) 취소 신호는 재시도 요청에 잇는다. 불변조건 문안은 바꿀 필요가 없어 보이지만 1-B 설계에 적고 적대 검증을 거친다.

### B-165 — 서버 프로세스가 통째로 죽거나 멈추는 자리

- **F13** 중간 · 원격이 EOF 뒤 stderr 데이터를 보내면 MCP 서버 프로세스 전체가 죽는다
  - 자리: packages/core/src/ssh/collect.ts:275-281 (latchExit 포함), packages/core/src/ssh/exec.ts:145-158, packages/core/src/tunnel/open.ts:311
  - 무엇: ssh2 는 CHANNEL_EOF 에서 stderr 스트림을 닫은 뒤 도착한 확장 데이터를 검사 없이 channel.stderr.push 한다(node_modules/ssh2/lib/client.js:609). Node 는 이것을 'error' 이벤트로 내는데, exec 채널과 터널 채널 어디에도 channel.stderr 의 'error' 리스너가 없다. 그래서 처리되지 않은 오류로 프로세스가 끝난다.
  - 처방: exec 콜백 안의 latchExit 에서 ch 와 ch.stderr 에 'error' 리스너를 건다. collectChannel 에 걸면 늦다: 내 사본에서 거기에 걸었을 때는 여전히 종료코드 1 이었고 latchExit 로 옮기자 6회 중 6회 살았다. tunnel/open.ts 의 channel.stderr 에도 같은 리스너를 걸고, 리스너를 지운 mutant 가 죽는 시험을 둔다.
- **F55** 중간 · 터널을 닫을 때 감사 쓰기가 실패하면 MCP 서버 프로세스가 죽는다 (같은 발견: F68 · F106 · F125 · F149 · F168 · F259)
  - 자리: packages/core/src/tunnel/registry.ts:116-126, 138-155; packages/mcp-server/src/server.ts:77-81
  - 무엇: 부팅은 sweep() 을 setInterval 안에서 부른다. finish() 의 audit.append 는 감싸이지 않았고 src 에 uncaughtException 처리기가 없다. 만료된 터널을 닫는 순간 append 가 던지면 프로세스가 종료된다.
  - 처방: sweep 의 항목마다 try/catch 하고 warn 으로 운영자에게 알린다. 터널은 이미 닫혔으므로 나머지 항목을 계속 처리한다.
- **F339** 중간 · stderr 가 닫히면 다음 통보에서 서버가 죽고, 진행 중 명령의 end 와 터널 닫힘이 감사에 남지 않는다
  - 자리: packages/mcp-server/src/cli.ts:75, packages/mcp-server/src/approver/elicit.ts:111, packages/mcp-server/src/server.ts:492,659,895,907,915, packages/core/src/pipeline.ts:337-348
  - 무엇: 제품은 process.stderr 의 'error' 를 듣지 않는다. stderr 파이프가 닫힌 뒤 통보를 쓰면 EPIPE 가 처리되지 않은 예외가 되어 종료코드 1 로 끝난다. 통보는 모델이 승인 거부나 연결 실패를 한두 번 내면 나온다. warnAuditEnd 의 try/catch 는 동기 예외만 잡으므로 이 실패를 못 막는다.
  - 처방: cli.ts 맨 앞에서 process.stderr.on('error', () => undefined) 를 건다. elicit.ts 의 console.error 는 io.stderr 를 거치게 한다. 사본에 넣으니 A1~A5 와 K1 이 모두 생존했고 결말도 남았다. 실물 cli.js 를 띄워 명령 도중 stderr 를 닫는 시험을 더한다.
- **F340** 중간 · 원격이 압축만 제시하면, 연결이 있는 터널이 끊길 때 서버 프로세스가 죽는다
  - 자리: packages/core/src/ssh/tunnel-connect.ts:133-141, packages/core/src/ssh/exec.ts:166, node_modules/ssh2/lib/protocol/zlib.js:73
  - 무엇: 제품은 connect 에 algorithms 를 정하지 않아 ssh2 기본값이 zlib 과 zlib@openssh.com 을 받아들인다. 서버가 압축만 제시하면 압축이 켜진다. 터널에 로컬 연결이 있는 상태로 TCP 가 끝나면 ssh2 가 이미 해제한 zlib 핸들에 채널 EOF 를 쓰다가 예외를 던지고, 이것이 처리되지 않아 종료코드 1 이 된다. F13 과 다른 자리라서 채널에 오류 리스너를 다는 고침으로는 막히지 않는다.
  - 처방: exec, 터널, 수확 세 connect 설정에 algorithms: { compress: ['none'] } 를 넣는다. 사본에서는 exec 과 터널에 넣었고, 압축만 제시하는 서버는 연결 단계에서 SSH_CONNECT_FAILED 로 거부되고 프로세스는 살았다. 대신 압축만 허용하는 서버에는 붙을 수 없게 된다.
- **F342** 낮음 · 10 MiB 를 넘는 요청 한 줄에 서버가 응답, 감사, 통보 없이 종료 0 으로 끝난다
  - 자리: packages/mcp-server/src/cli.ts:120, node_modules/@modelcontextprotocol/server/dist/stdio.mjs:285-305
  - 처방: serveStdio(factory, { onerror }) 로 이유를 운영자 stderr 에 낸다. 전송이 오류로 닫혔으면 종료코드를 0 이 아니게 한다. 툴 인자 크기 상한(이미 기록된 CMP-03)은 이 한도보다 작게 잡는다.
- **F343** 낮음 · 클라이언트가 stderr 를 읽지 않으면 거부가 쌓인 뒤 서버 전체가 멈춘다
  - 자리: packages/mcp-server/src/approver/elicit.ts:111
  - 처방: elicit.ts 의 통보를 io.stderr 로 옮기고 사유 한 줄만, 같은 사유는 한 번만 내게 한다. 운영자 가이드에 stderr 를 반드시 읽거나 파일로 받으라고 적는다.
- **F344** 낮음 · 처리되지 않은 예외를 받는 마지막 그물이 없고, 통보는 전달되기 전에 보낸 것으로 적힌다
  - 자리: packages/mcp-server/src/cli.ts:68-77, packages/mcp-server/src/server.ts:78,659, packages/mcp-server/src/register.ts (createFailureNotifier), docs/superpowers/specs/2026-09-11-slice1t-tunnel-design.md:203
  - 처방: 자리를 먼저 막고 그물도 둔다. 그물은 남은 begin 과 터널의 결말을 적고 stderr 에 한 줄 쓴 뒤 반드시 종료 1 로 끝난다. 이어 달리면 안 된다. 기록에 실패하면 begin 만 남긴다. 이렇게 하면 불변조건 1 을 약하게 만들지 않는다. 다만 터널 설계 203행은 크래시 때 open 만 남는 것을 정직한 서술로 정했으므로 tunnel.close 를 쓰는 부분은 소유자 결정을 받는다. 통보는 쓰기가 성공한 뒤에 억제 집합에 넣는다. 자리 고침과 그물을 모두 넣은 사본의 단위 시험은 2077 통과, 8 건너뜀.

### B-166 — 실 SSH 어댑터를 지키는 유닛 시험이 없다

- **F152** 중간 · exec 어댑터 본문을 지키는 유닛 시험이 없다. 변이 9개가 전부 살았고 5개는 통합 시험에도 단언이 없다 (같은 발견: F107 · F130 · F284 · F305)
  - 자리: packages/core/src/ssh/exec.ts:228, 248, 251, 255, 263-270; packages/core/test/ssh-exec.test.ts; test/integration/client.ts
  - 무엇: createSsh2Adapter 가 상한·취소·시간 제한·연결 종료·검증 확인을 실제로 배선하는지 아무 시험도 보지 않는다. 불변조건 2 와 8 에 닿는 두 줄(호스트키 검증, 와이어)은 Docker 통합 시험에만 기댄다.
  - 처방: ssh2.Server 를 쓰는 유닛 시험 파일을 하나 더해 거부 키, 와이어 바이트, 상한, 취소, 시간 초과, 연결 종료, 위조 Vetted 를 단언한다. Docker 가 필요 없고 수 초면 끝난다.
- **F142** 낮음 · 통합 시험이 타임아웃 · 취소 · 출력 절단 · 전체 경로를 실 sshd 에서 재지 않는다
  - 자리: test/integration/client.ts:86-98 · test/integration/quote-roundtrip.test.ts:131 · test/integration/cli-smoke.test.ts
  - 처방: dash 상자 하나에 sleep 과 짧은 timeoutMs, 실행 중 abort, maxOutputBytes 초과, kill -TERM 네 경우를 더한다. 도구 호출 전체 경로는 프로세스 내 ssh2 Server 로 한 줄 둔다.

### B-167 — exec 의 시간 상한 · 끊김 · 원격 값이 사실과 다르게 보고된다

- **F14** 중간 · 인증 뒤 원격이 대답하지 않으면 timeoutMs 가 듣지 않아 호출이 끝나지 않는다 (같은 발견: F166)
  - 자리: packages/core/src/ssh/exec.ts:142-166, packages/core/test/ssh-exec.test.ts:40,56
  - 무엇: openChannel 의 시한은 ssh2 의 readyTimeout 뿐이고 ssh2 는 ready 에서 그 타이머를 푼다. collectChannel 의 시한은 채널을 얻은 뒤에야 돈다. 그 사이의 채널 열기 응답과 exec 응답을 기다리는 구간에는 시계가 없다. 스펙 8절의 '취소가 안 와도 서버 데드라인이 닫는다' 가 이 구간에서 거짓이다.
  - 처방: openChannel 안에 자체 데드라인 타이머를 두고 만료 시 destroy 하며 시간 초과로 끝낸다. 남은 시간을 collectChannel 에 넘긴다. execNeverCalls 로 실패하는 시험을 먼저 쓴다. B-160 의 배선 통합과 같은 자리이므로 함께 설계한다.
- **F16** 중간 · 명령 도중 연결이 끊겨도 정상 결과로 보고된다
  - 자리: packages/core/src/ssh/collect.ts:315-333, packages/mcp-server/src/register.ts:74-83
  - 무엇: 연결이 끊기면 ssh2 는 채널에 오류 없이 close 만 낸다. 수집기는 exit 이 없는 채로 결말을 내고, 결과에는 끊김을 알리는 필드도 문구도 없다.
  - 처방: 종료 정보 없이 닫힌 결과를 별도 필드로 표시하고, 본문에 [불완전] 한 줄과 isError 를 붙이며 감사 end 에도 싣는다. client 의 close/error 를 수집기에 전달하면 연결 끊김과 exit-status 를 안 보내는 서버를 구분할 수 있다.
- **F118** 중간 · 원격이 정하는 exit-signal 이름이 봉투 밖 structuredContent.exitSignal 과 감사에 그대로 실린다 (같은 발견: F15)
  - 자리: packages/core/src/ssh/collect.ts:284; packages/core/src/pipeline.ts:760,786,807
  - 무엇: ssh2 는 서버가 보낸 exit-signal 이름을 검사하지 않고 앞에 SIG 만 붙인다. collect.ts 는 문자열이면 그대로 받고 pipeline 은 그것을 봉투 밖 structuredContent 와 감사 end 레코드에 싣는다. 악성 호스트가 지시문, 개행, ESC, bidi 문자를 봉투 표시 없이 내보낼 수 있고 출력 상한에도 잡히지 않는다.
  - 처방: collect.ts 에서 /^SIG[A-Z0-9]{1,16}$/ 만 통과시키고 나머지는 고정 토큰(예: UNKNOWN)으로 바꾼다. 악성 서버 왕복 시험을 붙인다.
- **F345** 중간 · timeoutMs 와 취소는 원격 명령을 멈추지 못하는데 툴 설명은 '실행 상한' 이라고 적는다
  - 자리: packages/mcp-server/src/tools/exec.ts:40, packages/mcp-server/src/tools/exec-shell.ts:32, packages/mcp-server/src/register.ts:75, packages/core/src/ssh/collect.ts:214-231, packages/core/src/pipeline.ts:721
  - 무엇: 시간 상한이나 취소에 걸리면 제품은 채널만 닫는다. 실제 OpenSSH 9.7p1 에서 명령은 그 뒤에도 계속 돌았고 끝까지 간 것도 있다. 모델이 읽는 툴 설명은 '실행 상한(ms)' 이고, 결과 문구는 '출력이 끝까지 오지 않았다' 까지만 말한다. 감사 end 에도 아직 돌 수 있다는 표시가 없다. 멈추는 것은 셸 자신이 stdout 에 쓰다가 SIGPIPE 를 받을 때뿐이다. 스펙 §9-1 은 이 한계를 적지만 운영자 가이드와 README 에는 없다.
  - 처방: 툴 설명을 '결과를 기다리는 상한. 원격 명령은 계속 돌 수 있다' 로 바꾸고, timedOut 문구와 ABORTED 문구에 같은 말을 넣는다. 감사 end 에 원격 종료를 확인하지 못했다는 필드를 둔다. 닫기 전에 channel.signal('TERM') 을 최선 노력으로 보내되 CI 의 OpenSSH 10.6 에서 효과를 먼저 잰다. 운영자 가이드에 스펙 §9-1 을 옮긴다.
- **F17** 낮음 · 명령이 이미 원격에 전달됐는데 연결 전 실패로 보고한다
  - 자리: packages/core/src/ssh/exec.ts:108, 160-165
  - 처방: client.exec 을 부른 시점을 플래그로 기억하고, 그 뒤의 실패는 별도 문구(예: 명령을 보냈으나 결과를 받지 못했다, 실행됐을 수 있다)와 감사 필드로 구분한다.
- **F18** 낮음 · 암호가 걸리거나 잘못된 identityFile 이 INTERNAL 또는 UNKNOWN 으로 나온다 (같은 발견: F48)
  - 자리: packages/core/src/ssh/exec.ts:166, packages/core/src/ssh/tunnel-connect.ts:133-141, packages/mcp-server/src/register.ts:161,193
  - 처방: connect 호출을 try/catch 로 감싸 fail 로 보내고 전용 코드와 고정 문구를 쓴다. 가능하면 resolveAuth 에서 parseKey 로 먼저 판정한다. 원문은 detail.why 로만 싣는다.
- **F19** 낮음 · 원격이 TCP 를 닫지 않으면 호출마다 소켓이 남는다
  - 자리: packages/core/src/ssh/exec.ts:269-271
  - 처방: end() 뒤 짧은 유예(unref 타이머)를 두고 close 가 오지 않으면 소켓을 직접 파기한다. 타임아웃과 취소 경로에서는 바로 destroy 한다.
- **F20** 낮음 · 실제 상한이 timeoutMs 의 약 두 배까지 늘어난다 (같은 발견: F171)
  - 자리: packages/core/src/ssh/exec.ts:166, 264, packages/core/src/config/schema.ts:300-308
  - 처방: exec 시작 시각에서 데드라인 하나를 정하고 연결, 채널 열기, 수집이 남은 시간을 나눠 쓰게 한다. 인증 뒤 무응답 결함과 같은 수정으로 닫힌다.
- **F21** 낮음 · UTF-8 이 아닌 출력이 통째로 사라지거나 상한의 3배로 부푼다
  - 자리: packages/core/src/ssh/collect.ts:109-130, packages/core/src/pipeline.ts:727-728
  - 처방: 후퇴를 최대 3바이트로 실제로 제한하고, 선두 바이트를 못 찾으면 원래 끝을 쓴다. 변환 결과가 원본 바이트와 다르면 본문이나 필드로 알리고 변환 뒤 크기에도 상한을 건다. bytesReturned 의 뜻(B-95)은 바꾸지 않는다.
- **F23** 낮음 · 비었거나 깨진 등록 키가 저장소 손상이 아니라 호스트키 불일치로 보고된다
  - 자리: packages/core/src/ssh/trust-store.ts:130, packages/core/src/ssh/host-verifier.ts:104
  - 처방: 읽을 때 blob 이 정규 base64 이고 SSH 공개키로 해석되며 keyType 과 맞는지 확인하고, 아니면 TRUST_STORE_UNREADABLE 로 거부한다.
- **F129** 낮음 · 출력 상한을 넘어도 계속 받고, 악성 서버가 연결 소켓을 붙잡을 수 있다 (같은 발견: F177)
  - 자리: packages/core/src/ssh/collect.ts; packages/core/src/ssh/exec.ts:270
  - 처방: 총 수신량이 상한을 크게 넘으면 채널을 닫고 truncated 로 끝낸다. client.end() 뒤 짧은 유예가 지나면 destroy() 를 부른다.
- **F248** 낮음 · 실행 뒤 예외 경로의 감사 end 에 coreDumped 가 없고, 이미 발급된 taintId 도 비운다 (같은 발견: F303)
  - 자리: packages/core/src/pipeline.ts:797-828
  - 처방: coreDumped: executed?.coreDumped 를 더하고, taint 참조를 try 밖에 두어 발급된 id 를 싣는다. 두 값을 단언하는 시험을 같이 넣는다.
- **F347** 낮음 · 등록한 키가 서버에 그대로 있어도 서버가 다른 종류의 키를 함께 가지면 호스트키 불일치로 실패한다
  - 자리: packages/core/src/ssh/exec.ts:244-257, packages/core/src/ssh/tunnel-connect.ts:133-141, packages/mcp-server/src/register.ts (detailLine 의 키 목록)
  - 처방: 등록 항목의 키 종류에 맞춰 serverHostKey 목록을 그 종류로 좁히거나 앞에 둔다. ssh-rsa 는 rsa-sha2-512 와 rsa-sha2-256 으로 옮긴다. 판정은 지금처럼 바이트 동치로 둔다. detailLine 에 keyType 과 등록된 종류를 더한다.
- **F348** 낮음 · 표준 입력을 기다리는 명령과 이미 끝난 명령도 시간 상한까지 붙잡힌다
  - 자리: packages/core/src/ssh/exec.ts:145-158, packages/core/src/ssh/collect.ts:27-31, 315-333
  - 처방: exec 콜백에서 채널을 얻은 즉시 ch.end() 로 EOF 를 보낸다. exit 를 이미 본 채 상한에 걸리면 '셸은 끝났고 자식이 출력을 물고 있다' 로 문구를 가른다.
- **F349** 낮음 · 256KiB 를 넘는 명령은 사람이 승인한 뒤 'SSH 연결 실패' 로 끝난다
  - 자리: packages/core/src/ssh/exec.ts:131-134, 160, packages/core/src/pipeline.ts:404-435, 628
  - 처방: assemble 뒤, 승인 전에 와이어 바이트 상한을 두고 전용 코드와 문구로 거부한다. 리눅스의 인자 한 개 상한 때문에 128KiB 미만이 알맞다.

### B-168 — 세션 승인 · 거부의 감사 증적이 빠진다

- **F41** 중간 · 실행되지 않은 요청의 세션 승인이 감사 기록 없는 5분 창을 남긴다 (같은 발견: F75 · F105 · F120 · F234)
  - 자리: packages/core/src/pipeline.ts:580-593, 617, 625, 628; packages/mcp-server/src/approver/elicit.ts:82
  - 무엇: exec 경로는 grant 발급(mint)을 epoch 확인·abort 확인·audit.begin 보다 먼저 한다. 셋 중 어디서 멈춰도 grant 를 되돌리지 않는다. mint 의 기록(TTL·mintTaintIds)은 begin 레코드에만 실리므로, 창은 열렸는데 감사에는 그 사실이 없다. 승인 요청에 취소 신호도 넘기지 않아, 취소한 호출의 승인 화면이 그대로 살아 있다.
  - 처방: mint 를 마지막 abortCheck 뒤로 옮기고 begin append 가 실패하면 revoke 한다(터널의 undoMint 와 같은 모양). Approver.request 에 AbortSignal 을 넘기고 elicitInput 에도 signal 을 준다. 승인 중 취소와 begin 실패 뒤의 둘째 호출이 다시 묻는지를 시험으로 잠근다.
- **F104** 중간 · 터널 승인 거부·미등재·호스트키 불일치가 감사 체인에 한 줄도 남지 않는다 (같은 발견: F53 · F66 · F150 · F233 · F245 · F260 · F309)
  - 자리: packages/mcp-server/src/server.ts:315-441 (openTunnelOp), packages/mcp-server/test/tunnel-wiring.test.ts:286
  - 무엇: exec 경로는 모든 거부에서 security 레코드를 남긴다. 터널 경로는 TUNNEL_NOT_ALLOWED, APPROVAL_DENIED, APPROVAL_UNAVAILABLE 과 승인 뒤의 HOST_KEY_MISMATCH 까지 아무것도 남기지 않는다. 슬라이스 1 스펙 8절은 거부·타임아웃·승인자 부재를 '감사 필수'로 적는데, 배선 시험은 반대로 0건을 단언한다.
  - 처방: openTunnelOp 의 실패 경로에 exec 의 fail()과 같은 best-effort security append 를 둔다(코드 + 화이트리스트한 detail). 시험의 0건 단언은 '열림 레코드가 없고 security 한 줄이 있다'로 바꾼다.
- **F261** 중간 · [B-161] 은 전송 착지를 기다릴 이유가 없고, '한 줄' 수정도 아니다
  - 자리: packages/mcp-server/src/server.ts:396; docs/superpowers/backlog.md:2463-2471; docs/superpowers/plans/2026-10-29-slice1c-transfer.md:93-95,991
  - 무엇: 이미 나간 1-T 의 승인 화면이 신뢰 불가 출력 경고를 한 번도 싣지 않는데 소유가 전송 PR D(Task 10)다. 또 항목은 '한 줄' 이라 적지만 그 줄만 바꾸면 기존 시험이 대량으로 깨진다.
  - 처방: 전송 계획에서 떼어 지금 작은 PR 로 닫는다. recentTaints 한 줄, 시험 픽스처 세 자리의 taint, 새 시험과 되돌림 mutant 가 범위다. 백로그의 소유와 '한 줄' 문장을 고친다.
- **F43** 낮음 · 거부된 요청의 감사 레코드에 호스트도 명령도 없다
  - 자리: packages/core/src/pipeline.ts:350-363; packages/core/src/audit/chain.ts (security 타입)
  - 처방: assemble 뒤의 거부에는 begin 과 같은 집합(hostId, sourceKind, argvCanonical 또는 script, cwd, envKeys, wireHash)을 길이 상한과 함께 싣는다. env 값은 싣지 않는다. resolve 전 거부에는 정제한 hostRef 만 싣는다.
- **F46** 낮음 · 세션 창의 만료가 벽시계와 검증하지 않은 ttlMs 에만 기댄다
  - 자리: packages/core/src/approve/grant.ts:90-113; packages/core/src/pipeline.ts:580-582
  - 처방: 레코드에 발급 시각을 두고 현재 시각이 그보다 앞이면 무효로 한다. mint 가 유한한 양수와 상한을 요구한다. 세션 판정은 session === true 로 한다.
- **F47** 낮음 · 감사 흔적 없이 예외가 새는 주입 경계가 세 곳 남아 있다
  - 자리: packages/core/src/pipeline.ts:558, 598-603, 617 (주석 447-451)
  - 처방: resolve 부터 begin 직전까지를 try 하나로 감싸 코드 없는 예외를 INTERNAL 로 바꾸고 security 레코드를 남긴다.
- **F239** 낮음 · 실행 전 거부를 감사에 못 남겨도 아무에게도 알리지 않는다
  - 자리: packages/core/src/pipeline.ts:350-363, docs/superpowers/specs/2026-08-10-sentinel-ssh-slice1-design.md:983,986
  - 처방: securityEvent 의 catch 에서 deps.warn 을 부른다. 스펙 983·986 을 '기록 시도 + 실패 시 경보, 툴 결과는 그대로 거부'로 통일한다.
- **F250** 낮음 · 감사 실패의 라이브러리 원문이 모델 응답으로 나간다 — B-139 의 '통과 지점은 둘뿐' 은 거짓이다 (같은 발견: F36)
  - 자리: packages/core/src/audit/chain.ts:494,501,528,548,673,753; docs/superpowers/backlog.md:1147
  - 처방: connectFailure 처럼 문장에는 errno 분류만 넣고 원문은 detail.why 로 옮긴다. 상태 디렉터리 경로가 도구 응답에 없음을 단언한다.
- **F331** 낮음 · 세션 승인에 timeoutMs 를 묶을지 정하기로 한 결정이 기록되지 않았다
  - 자리: docs/superpowers/archive/backlog-2026-08-13-full.md:399-403, packages/core/src/approve/grant.ts, packages/core/src/pipeline.ts:25-44, packages/mcp-server/src/approver/elicit.ts
  - 처방: 승인 요청, 승인 화면, 감사 begin 에 실제 적용될 timeoutMs 를 싣는다. grant 에 묶을지는 소유자 결정으로 백로그에 남긴다.
- **F51** 참고 · runPipeline 이 principal 은 스냅샷하지 않아 화면과 감사의 주체가 갈릴 수 있다
  - 자리: packages/core/src/pipeline.ts:317-323, 511-514, 628-631
  - 처방: 진입 직후 principal 의 세 필드를 한 번 읽어 얼린 사본을 쓴다.
- **F244** 참고 · 터널은 감사 기록보다 먼저 원격 서버에 로그인한다
  - 자리: packages/mcp-server/src/server.ts:434-449, packages/core/src/tunnel/open.ts:165
  - 처방: 전송 PR 이 연결 코드를 공용으로 꺼낼 때 터널도 append 뒤 연결로 맞출지 소유자에게 묻는다. 그대로 두면 불변조건 1 옆에 이 예외를 적는다.

### B-169 — 터널의 데이터 · 수명 · 통보가 사실과 다르다

- **F52** 중간 · 로컬이 반만 닫으면 응답이 전부 사라지고 업로드 꼬리도 오류 없이 잘린다
  - 자리: packages/core/src/tunnel/net-server.ts:17; packages/core/src/tunnel/open.ts:275-278, 312-314, 331-335
  - 무엇: createServer() 는 allowHalfOpen 이 false 다. 로컬이 FIN 을 보내면 Node 가 우리 쪽 쓰기도 닫고 socket close 를 낸다. 그때 pair.channel.destroy() 가 SSH 채널을 닫아 원격 응답과, SSH 창에 막혀 있던 업로드 꼬리를 버린다. tunnel-open.test.ts 의 'EOF 를 넘긴다' 시험은 PassThrough 로 재서 이것을 못 본다. 그 주석이 예로 든 '본문 끝을 FIN 으로 알리는 프로토콜' 은 실제로 동작하지 않는다.
  - 처방: createServer({ allowHalfOpen: true }) 로 바꾼다(위 실행에서 이것만으로 손실이 0이 됐다). 채널 종료 시에는 destroy 대신 쓰기를 비운 뒤 끝낸다. 시험은 실 TCP 로 FIN 뒤 응답과 창보다 큰 업로드를 잰다.
- **F54** 중간 · 원격이 고른 문자열이 운영자 stderr 로 정제 없이 나가 가짜 '열렸다' 줄을 만들 수 있다 (같은 발견: F67 · F121)
  - 자리: packages/core/src/tunnel/open.ts:100-115, 281-284; packages/mcp-server/src/server.ts:895, 915
  - 무엇: 채널 열기 실패의 description 은 원격 sshd 가 고르는 자유 문자열이다. tunnelChannelHint 가 그대로 이어 붙이고 부팅의 warn 이 io.stderr 에 그대로 쓴다. register.ts 는 '원격이 고른 바이트가 그대로 터미널에 닿으면 안 된다' 며 forMessage 를 태우지만 터널 warn 은 태우지 않는다. 실패 경고는 연결마다 한 줄이고 길이 상한도 없다.
  - 처방: 원격이 준 원문에 forMessage 를 태운다. 실패 경고는 사유별로 합친다. 개행과 ESC 가 든 description 으로 시험한다.
- **F235** 중간 · SSH 가 죽은 터널이 계속 열린 것으로 보이고 나중에 expired 로 기록된다 (같은 발견: F58 · F110 · F156 · F172 · F265)
  - 자리: packages/core/src/tunnel/open.ts:219-239, packages/core/src/tunnel/registry.ts:95-168
  - 무엇: SSH 연결이 끊기면 openTunnel 은 리스너와 소켓을 닫지만 레지스트리에 알리지 않는다. 목록에는 계속 남고 tunnel.close 는 승인 창 만료와 유예가 지난 뒤 만료 사유로 기록된다. 코드가 틀렸다.
  - 처방: openTunnel 이 종료 콜백을 받아 레지스트리가 즉시 finish 하게 하고 CloseReason 에 'ssh-closed' 를 더한다. SSH close 직후 목록이 비고 레코드 1건이 남는지 단언한다.
- **F25** 낮음 · ready 와 openTunnel 사이에 끊긴 SSH 를 아무도 감지하지 못한다
  - 자리: packages/core/src/ssh/tunnel-connect.ts:106-130, packages/core/src/tunnel/open.ts:239
  - 처방: 커넥터가 연결 직후부터 죽음을 기억하고, openTunnel 이 리스너를 붙인 직후 그 값을 확인해 이미 죽었으면 정리하고 실패시킨다.
- **F59** 낮음 · 터널 연결 실패의 원인이 버려지고 뒤이은 exec 의 원인까지 가린다 (같은 발견: F24 · F312)
  - 자리: packages/core/src/ssh/tunnel-connect.ts:128; packages/mcp-server/src/register.ts (createFailureNotifier)
  - 처방: error 의 err 를 받아 exec 의 connectFailure 와 같은 모양으로 fail 에 넘긴다. connectReady 추출 전에 고친다.
- **F61** 낮음 · 세션 승인 하나로 열 수 있는 터널 수에 상한이 없다 (같은 발견: F72 · F173)
  - 자리: packages/mcp-server/src/server.ts:385-389; packages/core/src/tunnel/registry.ts:130-132
  - 처방: 자원별 또는 전체 터널 수 상한을 설정에 둔다(값은 소유자 결정).
- **F63** 낮음 · bytesUp 이 연결마다 최대 한 청크만큼 적게 기록된다
  - 자리: packages/core/src/tunnel/open.ts:327-330
  - 처방: 닫을 때 끝나지 않은 쓰기가 있으면 incomplete 를 세운다. 아니면 주석과 문서에 하한값이라고 적는다.
- **F113** 낮음 · 로컬 listen 이 실패하면 ssh_tunnel_open 이 끝나지 않고 SSH 연결과 세션 창이 남는다 (같은 발견: F60 · F82 · F155 · F178 · F237 · F263)
  - 자리: packages/core/src/tunnel/open.ts:181-183, packages/core/src/tunnel/net-server.ts:18-20
  - 처방: TunnelServer.listen 이 실패를 돌려주게 하고 openTunnel 이 거부하도록 한다. 시험: listen 실패 → 거부 + SSH 종료 1회 + grant 회수.
- **F157** 낮음 · 연결 직후 취소된 요청도 터널을 열어 등록한다
  - 자리: packages/mcp-server/src/server.ts:432-490
  - 처방: openTunnel 직전과 등록 직전에 신호를 확인하고, 취소됐으면 연결과 리스너를 닫고 ABORTED 로 끝낸다.
- **F236** 낮음 · tunnel.close 의 durationMs 가 언제나 0 으로 기록된다 (같은 발견: F56 · F83 · F126 · F133 · F151 · F169 · F264)
  - 자리: packages/core/src/tunnel/registry.ts:123, packages/core/src/tunnel/registry.ts:15-25, docs/superpowers/specs/2026-09-11-slice1t-tunnel-design.md:185
  - 처방: RegisteredTunnel 에 openedAtMs 를 더하고 deps.now() 와의 차이를 기록한다. 테스트에서 시계를 옮겨 정확한 값을 단언한다.
- **F240** 낮음 · ssh_tunnel_close 와 ssh_tunnel_list 의 반환이 설계 표와 다르다
  - 자리: packages/mcp-server/src/server.ts:515,519-525, packages/core/src/tunnel/open.ts:127, docs/superpowers/specs/2026-09-11-slice1t-tunnel-design.md:142-144
  - 처방: RegisteredTunnel 과 list 에 remoteHost·remotePort 를 더한다. 설계 표의 close 행을 실물로 고치고 open.ts 의 근거 포인터를 바로잡는다.
- **F313** 낮음 · R59 F3 의 뒤 절반이 DONE 안에서 사라졌다: 터널 연결 실패 경고가 여전히 1:1 이다
  - 자리: packages/core/src/tunnel/open.ts:281-284; docs/superpowers/backlog.md B-123
  - 처방: 사유별로 한 번만 찍고 횟수를 합쳐 낸다. 같은 줄의 정제 누락(tunnel.md T-3)과 함께 고친다.
- **F350** 낮음 · 망이 조용히 끊기면 터널이 만료까지 열린 척하고, 원격에 못 간 바이트도 bytesUp 에 센다
  - 자리: packages/core/src/ssh/tunnel-connect.ts:133-141, packages/core/src/tunnel/open.ts:236-239, 316-330
  - 처방: 터널 연결에 keepaliveInterval 과 keepaliveCountMax 를 준다. 주석을 '창 안에서 전송 계층에 넘긴 바이트' 로 고치고, SSH 가 끊겨 닫힌 터널의 tunnel.close 에 incomplete 를 표시한다.
- **F163** 참고 · 한 번짜리 터널의 수명이 승인 전 시각부터 센다
  - 자리: packages/mcp-server/src/server.ts:367, 424
  - 처방: 승인 답을 받은 뒤 시각을 다시 읽는다.

### B-170 — 승인 화면이 보여 주는 것과 승인되는 것이 다르다

- **F70** 중간 · 4000자를 넘는 스크립트는 보이지 않는 꼬리째 승인된다
  - 자리: packages/mcp-server/src/approver/display.ts:53-67; src/approver/elicit.ts:50-80
  - 무엇: 승인 화면은 값마다 4000자에서 자르고 wireHash 로 식별된다고 안내한다. 승인 시점의 사람에게는 그 해시를 바이트로 되돌릴 수단이 없고, 그래도 승인할 수 있다.
  - 처방: 다 못 싣는 요청은 승인을 받지 않고 거부하거나, 머리와 꼬리를 함께 보이고 전문을 운영자 stderr 에 먼저 낸다. 메시지 전체 상한도 둔다. 라운드48 의 잘림 유지 판단을 다시 물어야 하므로 소유자 결정이 필요하다.
- **F119** 중간 · 세션 승인 하나로 sh -c, env -C, sudo 가 묻지 않고 실행되는데 승인 화면은 셸·cwd·env 는 제외라고 말한다 (같은 발견: F199)
  - 자리: packages/core/src/pipeline.ts:495; packages/mcp-server/src/approver/elicit.ts:77; README.md:42; docs/superpowers/specs/2026-09-10-slice1b-approval-design.md:40-44
  - 무엇: 탑승 조건은 sourceKind 가 exec 이고 cwd/env 필드가 비었는지만 본다. argv 로 셸, cwd, env 를 쓰면 같은 권한이 창 안에서 그대로 열린다. 설계 G3·G4 의 '인자만 다른 exec 으로 좁힌다. 이것이 안전 마진 전부다' 와 승인 화면, README 의 문장은 사실이 아니다. 창이 넓은 것 자체는 소유자 결정(G2)이고, 결함은 제외가 있다고 알리는 쪽이다.
  - 처방: 최소: 화면, README, 1-B 설계, 가이드를 'sh -c 와 sudo 를 포함한 모든 argv 명령' 으로 고치고, 효과가 없는 셸·cwd·env 요청 화면에서는 session 선택지를 뺀다. 권장(소유자 결정 필요): isRiskyArgv0 인 argv 는 창을 타지 못하게 한다. 운영자 가이드에 세션 승인 절을 만든다.
- **F122** 중간 · 승인 화면에서 위험한 부분을 밀어내거나 숨길 수 있다(긴 공백, 보이지 않는 문자, 총량 상한 없음) (같은 발견: F74)
  - 자리: packages/core/src/text/deceptive.ts:39; packages/mcp-server/src/approver/display.ts:33; packages/mcp-server/src/approver/elicit.ts:77
  - 무엇: 기만 문자 술어가 Cc, Cf, 줄 구분자만 봐서 U+3164, U+115F, U+FFA0, U+034F, 변이 선택자, U+2800 이 그대로 나간다. 긴 공백은 표시되지 않고, 4000자 상한은 인자마다라 화면 전체 상한이 없다. 잘린 내용도 그대로 승인할 수 있다.
  - 처방: 술어에 \p{Default_Ignorable_Code_Point} 와 U+2800 을 더한다(설정 검증도 엄격해지므로 오탐 시험 필요). 긴 공백은 '[공백 N개]' 로 표시하고, 화면 총량 상한을 두며, 잘린 요청에는 session 을 주지 않거나 거부한다.
- **F232** 중간 · 승인 화면이 60초 뒤 저절로 거부되고 '사람이 거부함'으로 기록된다 (같은 발견: F45 · F62 · F71 · F176 · F204)
  - 자리: packages/mcp-server/src/approver/elicit.ts:82, packages/mcp-server/src/approver/tunnel-elicit.ts:74, docs/superpowers/specs/2026-08-10-sentinel-ssh-slice1-design.md:927,936
  - 무엇: 스펙은 승인 요청이 deadlineMs 를 갖는다고 적지만 코드에는 그 필드가 없고 elicitInput 에 시간 옵션도 넘기지 않는다. 그래서 MCP SDK 기본값 60초가 승인 기한이 된다. exec 은 이 만료를 decline 으로 접어 APPROVAL_DENIED 로 돌려준다. 코드가 틀렸다.
  - 처방: 승인 기한을 이름 있는 상수로 두고 두 승인자가 elicitInput 의 timeout 으로 넘긴다. 값은 클라이언트 idle 30분보다 짧게 소유자가 정한다. exec 승인자도 터널처럼 unavailable 을 돌려주게 해 만료와 거부를 가른다. 운영자 가이드 6-1 에 기한을 적는다.
- **F7** 낮음 · 위험 argv0 경고 목록에 command·exec·'.' 같은 내장 실행기와 흔한 래퍼가 없다 (같은 발견: F127 · F215)
  - 자리: packages/core/src/policy/rules.ts:37-58 · docs/superpowers/specs/2026-08-10-sentinel-ssh-slice1-design.md:730
  - 처방: 빠진 이름을 RISKY_ARGV0 에 더하고, 스펙의 사본 목록은 지우고 코드 상수를 가리키게 한다.
- **F153** 낮음 · 승인 화면의 BiDi·폭 없는 문자 무력화를 지워도 전 시험이 초록이다 (같은 발견: F246)
  - 자리: packages/mcp-server/src/approver/display.ts:61; packages/mcp-server/src/approver/elicit.ts:91; packages/mcp-server/src/approver/tunnel-elicit.ts:83
  - 처방: U+202E, U+200B, U+2028, U+FEFF 를 넣어 exec·터널 두 화면에 원문이 없고 이스케이프가 있는지 단언한다. 요청 스키마의 default 가 once 인지도 단언한다.
- **F238** 낮음 · exec 승인 화면이 오염 출력의 건수만 보이고 식별자와 출처를 보이지 않는다
  - 자리: packages/mcp-server/src/approver/elicit.ts:76, docs/superpowers/specs/2026-08-10-sentinel-ssh-slice1-design.md:929-932, docs/superpowers/specs/2026-09-10-slice1b-approval-design.md:201-202
  - 처방: id 와 hostId, argvCanonical 을 forApprovalDisplay 로 위생 처리해 최대 3줄로 싣는다. B-161(터널이 빈 목록을 넘김)을 고칠 때 같은 형식을 쓴다.
- **F243** 낮음 · 세션 승인 시간 '실측 후 확정' 을 소유한 항목이 없다
  - 자리: docs/superpowers/specs/2026-08-10-sentinel-ssh-slice1-design.md:71,854, docs/superpowers/specs/2026-09-10-slice1b-approval-design.md:42,289, packages/mcp-server/src/server.ts:51-57
  - 처방: 소유자가 5분을 확정하거나, 측정 방법과 소유 태스크를 적은 백로그 항목을 연다. 확정하면 다섯 곳의 '잠정' 문구를 지운다.
- **F274** 낮음 · exec 가 '물어볼 수 없었다' 와 '사람이 거부했다' 를 가르지 않는 잔여에 주인이 없다
  - 자리: docs/operator-guide.md:319-324; packages/mcp-server/src/approver/elicit.ts:111-112
  - 처방: 백로그 ID 를 주거나 tunnel-elicit 의 unavailable 구별을 exec 에도 적용한다.
- **F283** 참고 · cwd 승인 마찰 권고(M-R2-1)와 승인 취소 전달 권고(m-R4-12)가 기록 없이 사라졌다
  - 자리: docs/superpowers/reviews/2026-08-10-grok-spec-review.md:265-295, docs/superpowers/reviews/2026-08-10-grok-plan-full-review.md:359-362, docs/operator-guide.md, packages/core/src/pipeline.ts
  - 처방: 가이드에 cwd/env 는 항상 승인이라는 것과 bash 규칙이나 셸 툴로 우회하지 말라는 한 문단을 넣는다. workdirAllow 와 signal 전달은 할지 말지 백로그에 한 줄로 정한다.

### B-171 — 설정 · CLI 입력이 조용히 받아들여지거나 원인을 말하지 않는다

- **F31** 중간 · 설정 JSON 의 중복 키를 거부하지 않고 조용히 마지막 값을 쓴다 (같은 발견: F114)
  - 자리: packages/mcp-server/src/server.ts:557; packages/core/src/config/load.ts (parseConfig 는 이미 합쳐진 객체를 받음)
  - 무엇: bootConfig 는 JSON.parse 결과를 parseConfig 에 넘긴다. 같은 객체 안에 policy, hostname, user 같은 키가 두 번 있으면 앞의 값은 검증 전에 사라지고 뒤의 값이 적용된다. 중복 호스트 id 와 중복 allowOpen 튜플은 부팅에서 거부하면서 키 중복은 말하지 않는다. 감사 판독기는 같은 결함을 정규형 대조로 거부한다.
  - 처방: 설정 원문을 읽을 때 객체별 중복 키를 찾아 경로와 함께 CONFIG_INVALID 로 거부한다. 작은 토크나이저 하나를 core 에 두고 최상위, 호스트, 규칙 수준에서 시험한다.
- **F123** 중간 · 운영자 가이드가 '좋다' 로 제시한 패턴이 '-' 로 시작하는 옵션을 자동 허용한다 (같은 발견: F1)
  - 자리: docs/operator-guide.md:66; docs/superpowers/specs/2026-08-10-sentinel-ssh-slice1-design.md:595
  - 무엇: [a-zA-Z0-9@._-]{1,64} 는 첫 글자 '-' 를 허용한다. 같은 가이드 뒷부분은 유닛 이름이 '-' 로 시작할 수 없게 하라고 적는다. 라운드47 P1-01 의 수정이 이 두 곳에는 닿지 않았다.
  - 처방: 두 곳을 [a-zA-Z0-9][a-zA-Z0-9@._-]{0,63} 으로 바꾼다. '-x' 형태를 받는 argPattern 에 부팅 경고를 더하고, 가이드의 '좋다' 패턴을 실제로 돌려 선행 '-' 를 거부하는지 보는 시험을 붙인다.
- **F3** 낮음 · 다항 시간 ReDoS 가 남은 위험 목록에서 빠져 있다: 평범한 패턴이 4095바이트 인자에 41초 걸린다 (같은 발견: F32)
  - 자리: docs/superpowers/specs/2026-08-10-sentinel-ssh-slice1-design.md:1046-1070 (§9-14) · packages/core/src/config/schema.ts:164-168 · docs/operator-guide.md:58-68
  - 처방: §9-14 와 가이드에 '겹치는 문자 클래스를 이어 붙인 반복' 을 위험 예로 더하고 각 반복에 {m,n} 상한을 권한다. 4096 에 대한 문장은 지수 폭발에 한정한다고 고친다. 더 줄이려면 argPattern 에만 더 작은 입력 상한을 두는 안을 소유자에게 묻는다.
- **F4** 낮음 · 중첩 수량자 게이트가 IPv4·호스트명·버전 패턴을 거부하는데 문서는 "정상 규칙에 오탐이 없다" 고 적는다
  - 자리: packages/core/src/config/schema.ts:154-155,172-263 · docs/superpowers/specs/2026-08-10-sentinel-ssh-slice1-design.md:1048-1049
  - 처방: 우선 '오탐이 없다' 를 지우고 알려진 오탐 세 가지와 풀어 쓰는 대안을 스펙·가이드에 적는다. 반복 횟수 상한이 작은 그룹({3} 이나 ?)을 허용할지는 소유자 결정으로 올린다.
- **F6** 낮음 · bash 읽기 전용 변수를 env 로 주면 대입은 실패하고 명령은 그대로 실행된다
  - 자리: packages/core/src/wire/assemble.ts:124-151 · docs/superpowers/specs/2026-08-10-sentinel-ssh-slice1-design.md:414-419
  - 처방: assemble 에서 bash 의 읽기 전용 이름(UID, EUID, PPID, SHELLOPTS, BASHOPTS, BASH_VERSINFO)을 INVALID_ENV_KEY 로 거부하거나, 스펙 §9 에 셸별 차이를 한계로 적고 418행을 고친다.
- **F22** 낮음 · 신뢰 저장소에 두 프로세스가 동시에 쓰면 등록이 조용히 사라진다
  - 자리: packages/core/src/ssh/trust-store.ts:199-212, 247, packages/mcp-server/src/trust-cli.ts:154, 201
  - 처방: 배타 생성 잠금 파일로 읽기부터 rename 까지를 감싼다. trust-cli 는 쓰기 직전에 등록 키를 다시 읽어 화면에 보인 값과 다르면 멈춘다.
- **F34** 낮음 · POSIX 권한 점검이 상태 디렉터리를 보지 않아 위협 모델의 전제가 깨져도 경고가 없다 (같은 발견: F291)
  - 자리: packages/mcp-server/src/state-permissions.ts:78-103; packages/core/src/audit/chain.ts:743; docs/superpowers/GOVERNANCE.md §2-1; docs/operator-guide.md §5
  - 처방: state 와 state/audit 디렉터리의 group/other 쓰기 비트를 같은 경고로 알리고, 새로 만들 때 mode 0o700 을 준다. 가이드 §5 에 전제를 한 줄 적는다.
- **F38** 낮음 · identityFile 의 '~' 와 상대 경로가 부팅을 통과한다
  - 자리: packages/core/src/config/schema.ts (AuthSchema); packages/core/src/ssh/exec.ts:182-184
  - 처방: localRoot 와 같은 플랫폼별 절대 경로 판정을 identityFile 에도 걸어 CONFIG_INVALID 로 거부하고, 사유에 '~ 는 펼치지 않는다' 를 적는다.
- **F39** 낮음 · BOM 이 붙은 설정과 인자 규칙 오타의 부팅 오류가 원인을 말하지 않는다
  - 자리: packages/mcp-server/src/server.ts:557; packages/core/src/config/schema.ts (ArgRuleSchema z.union)
  - 처방: BOM 을 감지해 'BOM 없이 UTF-8 로 저장하라' 는 사유로 거부한다. ArgRuleSchema 유니온에 사용자 문구를 주어 허용 키 넷을 알리고 모르는 키 이름을 말한다.
- **F76** 낮음 · 오류 문장이 64 코드포인트에서 잘려 조치 방법이 사라진다
  - 자리: packages/mcp-server/src/register.ts:45,195; packages/core/src/errors.ts
  - 처방: 고정 문안은 위생만 하고 500자까지 허용하고 변수 부분에만 64 상한을 건다. AUDIT_WRITE_FAILED 의 원문은 detail.why 로 옮긴다.
- **F78** 낮음 · trust CLI 가 모르는 인자와 오타 플래그를 조용히 버린다
  - 자리: packages/mcp-server/src/trust-cli.ts:100; src/cli.ts:20-24,45
  - 처방: 남은 인자와 모르는 플래그는 사용법과 종료 코드 2, EOF 는 거절로 처리한다. 실패 문구의 '부팅 실패' 도 명령에 맞춘다.
- **F80** 낮음 · 여분 키의 U+202E 가 SDK 검증 오류로 그대로 되돌아간다
  - 자리: packages/mcp-server/src/register.ts:95-104
  - 처방: 주석을 사실에 맞추고, 가능하면 SDK 검증 오류를 같은 변환기로 보낸다.
- **F162** 낮음 · trust add 확인 중 입력이 끝나면 안내 없이 종료코드 13 으로 끝난다
  - 자리: packages/mcp-server/src/cli.ts:45-52
  - 처방: close 도 들어 빈 답(거부)으로 끝낸다.
- **F208** 낮음 · 부팅 오류가 64자에서 잘려 틀린 하한을 보여 주거나 이유를 잃는다
  - 자리: packages/mcp-server/src/server.ts (bootFailureDetail), packages/core/src/inventory/file-inventory.ts (NAME_IN_MESSAGE_MAX=64), docs/operator-guide.md:331
  - 처방: 설정 오류 줄에는 더 긴 상한(예: 300자)을 쓰는 별도 표시 함수를 두고 같은 제어문자 술어를 부른다. 인자 규칙 유니온에 '네 가지 중 하나' 문안을 준다.
- **F212** 낮음 · 제품 메시지가 이 설치에 없는 `sentinel-ssh trust add` 명령을 치라고 한다
  - 자리: packages/core/src/ssh/host-verifier.ts:156, packages/mcp-server/src/tools/list-hosts.ts:53, packages/mcp-server/src/server.ts:737, packages/mcp-server/src/trust-cli.ts:83, docs/operator-guide.md:117-125
  - 처방: 안내 문구를 `node <설치 경로>/packages/mcp-server/dist/cli.js trust add <hostId>` 형태로 바꾼다. `process.argv[1]` 로 실제 경로를 넣을 수 있다. core 의 문안은 가이드 §3 을 가리키게 한다.
- **F251** 낮음 · JSON 파싱 실패와 모르는 서브커맨드의 부팅 오류는 제어문자를 거르지 않는다
  - 자리: packages/mcp-server/src/server.ts:773,780-784
  - 처방: reportBootFailure 의 message 와 argv 를 forMessage 로 태우고, 읽기·파싱 실패를 CONFIG_INVALID 로 감싼다.
- **F304** 낮음 · ssh_list_hosts 의 trust 가 실행 검증과 다른 기준을 써서 두 방향으로 틀린다 (라운드40 R40-03b) (같은 발견: F77 · F116 · F175 · F266 · F311)
  - 자리: packages/mcp-server/src/server.ts:666-669, packages/core/src/ssh/trust-store.ts:42, packages/mcp-server/src/tools/list-hosts.ts, docs/operator-guide.md:185-188
  - 처방: 목록도 store.get(tenantId, id, hostname, port) 를 부르게 한다. 요청마다 부르면 부팅 시점 값에 굳는 문제도 함께 닫힌다.
- **F310** 낮음 · R79 가 신뢰 저장소 오류의 원문을 detail.why 로 옮기면서 부팅과 trust CLI 가 사유를 잃었다 (같은 발견: F267)
  - 자리: packages/mcp-server/src/server.ts:706-715, 780-789; packages/core/src/ssh/host-verifier.ts:39-45; packages/core/src/ssh/trust-store.ts read()
  - 처방: bootFailureDetail 이 why 도 forMessage 로 펴게 하고, whyOf 가 issues 를 이어 붙이게 한다. 손상된 파일로 trust list 를 부르는 시험을 둔다.
- **F5** 참고 · '..' 전역 가드가 옵션에 붙은 첫 세그먼트(--file=../x)를 보지 못한다
  - 자리: packages/core/src/policy/rules.ts:15-19 · packages/core/src/policy/allowlist.ts:50-54 · 스펙 §6-2 전역 가드 1
  - 처방: 가드가 '=' 와 ':' 뒤의 '..' 도 세그먼트 시작으로 보게 넓힌다. 결과는 거부가 아니라 승인 요청이라 비용이 작다. 부팅의 죽은 규칙 판정이 같은 함수를 쓰므로 함께 바뀌는지 시험한다. 바꾸지 않는다면 한계로 적는다.
- **F216** 참고 · `transfer` 설정이 부팅을 통과하지만 아무 일도 하지 않고 알리지도 않는다
  - 자리: packages/core/src/config/schema.ts (TransferSchema), docs/operator-guide.md:311
  - 처방: 착지가 늦어지면 부팅에 한 줄 경고를 넣는다. 곧 착지하면 그대로 둔다.

### B-172 — 감사 체인 — 잠금과 쓰기의 원자성

- **F28** 중간 · 서버 프로세스 둘이 같은 상태 디렉터리에 동시에 append 하면 감사 체인이 갈리고 이후 부팅이 영구히 거부된다 (같은 발견: F124 · F165 · F200)
  - 자리: packages/core/src/audit/chain.ts:711-774; packages/mcp-server/src/server.ts:845-852; docs/operator-guide.md (제약 서술 없음)
  - 무엇: append 는 꼬리 확인, 체인 쓰기, 앵커 교체를 잠금 없이 한다. 두 프로세스가 그 사이(이 PC 에서 p50 35ms, p95 81ms)에 겹치면 같은 seq 가 두 줄 생긴다. 그 뒤로는 두 프로세스의 모든 append 와 모든 재부팅이 AUDIT_WRITE_FAILED 로 거부된다. 스펙 §9-15 와 README 는 단일 writer 를 가정한다고 적지만 결과를 'broken 으로 보일 수 있다' 고만 말하고, 운영자 가이드에는 이 제약이 아예 없다. stdio 클라이언트가 세션마다 서버를 띄운다는 점은 일반 지식이며 여기서 재지 않았다.
  - 처방: append 임계 구역을 잠금 파일로 감싸거나, 부팅 때 상태 디렉터리의 배타 소유를 잡아 두 번째 프로세스를 원인이 드러나는 문구로 거부한다. 그 전까지 운영자 가이드에 '상태 디렉터리 하나에 서버 하나' 와 세션별 설정 분리 방법을 적는다. 프로세스 둘을 띄우는 회귀 시험을 둔다.
- **F30** 중간 · 감사 줄 쓰기가 도중에 실패하면 반쪽 줄을 되돌리지 않아, 디스크 공간이 돌아와도 체인이 영구히 손상된 채로 남는다
  - 자리: packages/core/src/audit/chain.ts:742-754 (rollbackOwnLine 은 465-482, 호출은 766-770 뿐)
  - 무엇: rollbackOwnLine 의 주석은 부분만 써진 우리 줄을 잘라 낸다고 적지만, 그 함수는 앵커 실패 경로에서만 불린다. appendFileSync 자체가 일부만 쓰고 던지면 catch 는 캐시만 지운다. 남은 반쪽 줄 때문에 이후 모든 append 와 부팅이 거부된다. 같은 뿌리로, 마지막 개행만 잃은 파일은 verify 를 통과하고 다음 append 도 성공하지만 두 줄이 붙어 체인이 깨진다.
  - 처방: 742-754 의 catch 에서 tail.delete 앞에 rollbackOwnLine(chainFile(tenantId), t.size, line) 을 부른다. 새 파일을 만들다 실패한 경우도 같이 시험한다. readRaw 는 비어 있지 않은 파일이 개행으로 끝나지 않으면 손상으로 판정한다.
- **F329** 중간 · 감사 체인 다중 writer 를 1-C 에서 다시 본다는 약속에 주인이 없다 (같은 발견: F301)
  - 자리: docs/superpowers/archive/backlog-2026-08-13-full.md:121, docs/superpowers/backlog.md:2031, packages/core/src/audit/chain.ts:657-658, docs/superpowers/specs/2026-08-10-sentinel-ssh-slice1-design.md §9-15, docs/superpowers/GOVERNANCE.md §5
  - 무엇: 아카이브 B-3 은 다중 writer 를 1-C 에서 다시 본다고 했고 코드 주석도 파일 잠금이 1-C 소관이라고 적는다. 그런데 B-3 은 DONE 으로 닫혔고, 백로그에 잠금이나 다중 writer 를 다루는 항목이 없으며 GOVERNANCE 의 1-C 행에도 없다. 스펙 §9-15 는 시점을 HTTP 전송(1-C 이후)으로 다르게 적는다.
  - 처방: 백로그 번호와 소유 슬라이스를 준다. append 를 잠그거나, 두 번째 서버의 부팅을 분명한 문장으로 거부한다. 스펙과 chain.ts 주석의 시점을 하나로 맞춘다.
- **F37** 낮음 · 체인 판독이 '저장 바이트 = 해시 바이트' 를 보장하지 않고, 앵커가 없으면 잘린 체인을 받아들인다
  - 자리: packages/core/src/audit/chain.ts:488-492, 542-590, 364-400
  - 처방: Buffer 로 읽어 재직렬화한 바이트와 비교하고 빈 줄은 마지막 개행만 허용한다. 레코드가 2건 이상인데 앵커가 없으면 부팅에서 최소한 경고한다. null 과 배열 줄은 손상으로 판정한다.
- **F40** 낮음 · Windows 에서 읽기 전용 앵커가 부팅 쓰기 탐침을 통과하고, 탐침 주석은 코드와 반대로 적혀 있다
  - 자리: packages/core/src/audit/chain.ts:618-641, 811-813, 825
  - 처방: 앵커 파일이 있으면 탐침에서 쓰기 모드로 한 번 열어 본다(내용은 바꾸지 않음). 811-813 의 낡은 주석을 지운다.
- **F87** 낮음 · 다른 프로세스가 감사를 쓰는 순간 천장 걷기가 ENOENT 로 전송을 거부한다
  - 자리: packages/core/src/transfer/local.ts:301-306, 787-788; packages/core/src/audit/chain.ts:509-521
  - 처방: readdir 뒤 lstat 이 ENOENT 면 그 디렉터리를 몇 번까지 다시 읽고, 그래도 흔들리면 지금처럼 거부한다. 그냥 건너뛰면 방금 만든 것이 rename 된 경우를 놓칠 수 있으므로 다시 읽는 쪽을 택한다.
- **F132** 낮음 · 감사 체인의 prevHash 연결과 부팅 전수 검증의 앵커 대조를 지워도 시험이 초록이다 (같은 발견: F276)
  - 자리: packages/core/src/audit/chain.ts:383 · :493 · :796 · packages/core/test/audit.test.ts
  - 처방: audit.test.ts 에 셋을 더한다: 중간 레코드 재해시 → reason 'prevHash', 파일 꼬리 절단 뒤 새 싱크의 verify → reason 'anchor', 앵커 자리가 디렉터리일 때 verify 가 ok 가 아니다.
- **F306** 낮음 · fsync 를 지워도 시험이 초록이다. '유닛으로 관측 불가 · Task 13 이 유일한 경로'라는 라운드30 처분은 사실이 아니고 후속도 없다 (LOST)
  - 자리: packages/core/src/ssh/trust-store.ts:208, packages/core/src/audit/chain.ts:517, docs/superpowers/reviews/2026-09-03-grok-round30-task7-post.md:71-72, docs/superpowers/backlog.md:2044
  - 처방: 두 자리에 rename 앞에서 fsync 가 불리는지 보는 시험을 더한다. 내구성 자체의 증명이 아니라 호출 유지용이라고 적는다.
- **F360** 낮음 · 첫 세션이 쓰는 순간 둘째 세션을 띄우면 멀쩡한 체인을 '깨져 있다' 며 부팅을 거부한다
  - 자리: packages/core/src/audit/chain.ts:791-800 · packages/mcp-server/src/server.ts:845-852
  - 처방: 부팅 판정을 append 와 같은 잠금 안에서 한다. 못 잡으면 '다른 서버 프로세스가 쓰고 있다, 체인은 손상되지 않았다' 처럼 다른 문장을 쓴다. 큰 체인은 앞부분을 잠금 없이 세고 꼬리만 잠금 안에서 판정한다(67MB 에서 남의 append 실패 0, 최대 약 420ms).
- **F361** 낮음 · 잠금과 종료 기록은 닫기 기록 실패(F55)의 고침을 먼저 요구한다
  - 자리: packages/core/src/tunnel/registry.ts:98-128, 138-155 · packages/mcp-server/src/server.ts:77-81 · packages/mcp-server/src/cli.ts:96-109
  - 처방: finish 의 append 를 잡아 바이트 수를 담아 warn 하고 나머지 터널을 계속 닫는다. closeAll('shutdown') 을 더하고 stdin 종료와 종료 신호에 잇는다. 닫기 기록 실패 처리는 잠금보다 앞, 종료 기록은 복구보다 뒤에 둔다. 재시도 큐는 만들지 않는다. 잠금 대기는 append 안의 유한한 기다림이라 B-141 의 결론과 어긋나지 않는다.
- **F363** 낮음 · 앵커 쓰기 탐침이 자기가 만들지 않은 파일을 지운다 — 같은 PID 로 되뜨면 첫 부팅은 거부되고 둘째는 된다
  - 자리: packages/core/src/audit/chain.ts:618-641
  - 처방: 탐침이 실제로 만든 경우에만 지운다. 부팅에서 잠금을 쥔 채 남은 <tenant>.anchor.json.*.tmp 를 쓸어 낸다. 탐침은 같은 값의 앵커를 실제로 다시 쓰는 쪽이 읽기 전용 앵커도 함께 잡는다(후보에서 실측).
- **F357** 참고 · 앵커·반쪽 줄 복구를 잠금보다 먼저 넣으면 지금은 멀쩡한 동시 부팅이 체인을 영구히 깬다
  - 자리: packages/core/src/audit/chain.ts:508-530, 736-774 · packages/mcp-server/src/server.ts:845-852
  - 처방: PR 순서를 고정한다. (1) F55 닫기 기록 실패 처리와 F87 다시 걷기, (2) 잠금 · 체인 fsync · 자기 줄 되돌리기 · 0번 앵커 · 바이트 비교, (3) 판정표와 복구 기록, (4) 종료 기록(F57), (5) audit verify 와 회전. 복구와 부팅 판정은 잠금 안에서만 한다. 후보 차이: scratchpad/aud-gap4-probe/candidate.diff (기존 유닛 2077 통과).
- **F359** 참고 · 잠금 방식에 따라 강제 종료 한 번으로 부팅이 영구히 막힌다 — Windows 는 커널 배타 열기가 맞고 리눅스는 결정이 남는다
  - 자리: packages/core/src/audit/chain.ts:645-665 · docs/superpowers/specs/2026-08-10-sentinel-ssh-slice1-design.md:1077-1081
  - 처방: Windows 는 배타 열기를 쓰고 부팅에서 둘째 열기가 EBUSY 인지 확인해 아니면 거부한다(Node 가 이 상수를 이름으로 내놓지 않는다). macOS 는 O_EXLOCK 을 후보로 둔다. 리눅스는 symlink 에 부팅 id · PID 이름공간 · PID · 시작 시각을 적고 둘째 잠금을 쥔 하나만 회수하게 하되, 판정할 수 없으면 막고 파일 이름과 조치를 말한다. 두 세션은 기록마다 잠그며 한 체인을 공유한다. 올릴 때 떠 있는 서버를 모두 내리라고 가이드에 적는다. 리눅스 · macOS · Node 20 과 24 는 재지 않았으므로 PR 의 첫 커밋이 그 실측이어야 한다.
- **F362** 참고 · 이름으로 만드는 잠금은 천장 걷기의 헛거부를 약 두 배로 늘린다 — 사라진 항목을 건너뛰지 말고 다시 걸어야 한다
  - 자리: packages/core/src/transfer/local.ts:286-317
  - 처방: lstat 이 ENOENT 이면 트리를 처음부터 다시 걷고, 횟수가 다하면 지금처럼 거부한다. 건너뛰면 그 순간 새 앵커가 된 inode 가 정체 집합에서 빠진다.

### B-173 — 감사 체인 — 크래시 복구 판정

- **F29** 중간 · append 도중 프로세스가 강제 종료되면 앵커가 한 줄 뒤처져 다음 부팅이 영구히 거부되고, 복구 절차가 문서에 없다 (같은 발견: F167)
  - 자리: packages/core/src/audit/chain.ts:364-400, 747-764; packages/mcp-server/src/server.ts:845-852; docs/operator-guide.md §7
  - 무엇: 체인 줄을 먼저 쓰고 앵커를 나중에 바꾸므로 그 사이에 죽으면 체인이 앵커보다 정확히 한 줄 앞선다. 그 한 줄이 앵커 해시에 이어지는 유효한 줄이어도 verify 는 변조와 같은 'anchor' 사유로 거부한다. 가이드 §7 표에는 AUDIT_WRITE_FAILED 부팅 실패 행도, 체인을 보존하고 다시 시작하는 절차도 없다. 추론(미실측): 체인 파일은 fsync 하지 않고 앵커만 fsync 하므로 전원 손실 때는 체인이 앵커보다 짧아지는 반대 경우도 생길 수 있다.
  - 처방: 앵커가 정확히 한 줄 뒤이고 그 줄이 앵커 해시에 이어지는 상태를 별도 사유로 구분하고, 경고와 함께 앵커를 전진시킬지 소유자가 정한다(앵커 의미론 변경). 체인 파일도 fsync 한다. 가이드 §7 에 이 오류 행과 '파일을 보존해 옮긴 뒤 새로 시작' 절차를 적는다.
- **F358** 참고 · 자동 복구가 받아들일 상태는 둘뿐이고, 가짜 줄 하나를 덧붙이는 조작이 새로 통과한다 — 소유자 결정이 필요하다
  - 자리: packages/core/src/audit/chain.ts:364-400, 747-771 · docs/superpowers/GOVERNANCE.md:92-108
  - 처방: 판정표를 설계 문서에 적고 시험으로 잠근다. 이을 때마다 체인에 audit.recovered(종류, 잘라 낸 바이트 수와 sha256)를 남기고 stderr 로 알린다. 전제로 체인 파일을 앵커보다 먼저 fsync 한다. 지금은 앵커만 fsync 하므로 전원 손실 때 앵커가 앞설 수 있고(추론) 그러면 '앞서면 거부' 가 정상 크래시도 막는다. 소유자에게 물을 것: 자동으로 이을지, 거부하고 audit repair 를 사람이 치게 할지. 권고는 자동 복구다.

### B-174 — 종료 배선 — 정상 종료가 크래시처럼 남고 터널이 산다

- **F57** 중간 · 정상 종료도 크래시처럼 기록되고, 클라이언트가 떠난 뒤에도 터널이 계속 열려 있다 (같은 발견: F69 · F174)
  - 자리: packages/mcp-server/src/cli.ts:97-108; packages/mcp-server/src/server.ts:890-921
  - 무엇: src 에 종료 신호나 전송 종료에 대한 배선이 없다. 호스트가 프로세스를 끝내면 tunnel.close 가 남지 않는다. stdin 만 닫히면 열린 리스너가 프로세스를 붙잡아 터널이 창 + 유예 동안 남고, 닫을 도구 호출자가 없다. 설계 §8-1 은 '닫힘은 정상 경로이므로 tunnel.close 가 남아 크래시와 구별된다' 고 적는다.
  - 처방: 전송 종료와 종료 신호에서 레지스트리 전체를 닫고 기록한다(reason 에 shutdown 추가). 실제 CLI 로 stdin 을 닫는 시험을 둔다.
- **F341** 낮음 · 클라이언트가 떠난 순간 원격이 바로 TCP 를 끊으면 명령의 end 기록이 사라지고 종료코드는 0 이다
  - 자리: packages/core/src/ssh/collect.ts:193-202,315-319
  - 처방: finishNow 를 부르는 유예 타이머는 unref 하지 않는다. 길이가 짧고 유계라 종료를 오래 막지 않는다. 명령 시한 타이머만 unref 로 둔다. 사본에서 원격 무응답 때의 종료 시간은 약 1.06초에서 2.06초로 늘었다. finishNow 뒤에 남은 타이머를 지우면 줄일 수 있다.

### B-175 — 감사 체인 — 회전 · 검증 명령 · 큰 파일

- **F170** 중간 · 감사 파일에 회전도 상한도 없어 커질수록 느려지고 약 512MB 에서 부팅이 영구히 실패한다 (같은 발견: F33)
  - 자리: packages/core/src/audit/chain.ts:545, 686-733, 747
  - 무엇: 부팅은 파일 전체를 문자열 하나로 읽는다. verify() 가 꼬리 캐시를 채우지 않아 첫 append 가 전체를 한 번 더 검증한다. 마지막 줄이 64KiB 를 넘어도 전체를 다시 읽는다. argv 와 script 에는 길이 상한이 없다. append 는 동기라 이벤트 루프를 막는다.
  - 처방: verify() 결과로 꼬리 캐시를 채우고, fd 를 유지하고, 검증을 줄 단위 스트림으로 바꾼다. 앞 파일의 마지막 해시를 잇는 회전 형식을 설계하고 부팅에서 크기를 경고한다.
- **F201** 낮음 · 감사 로그 회전·보관·복구 절차가 없고, 흔한 방식으로 회전하면 부팅이 막힌다
  - 자리: docs/operator-guide.md:212-229, 327-336
  - 처방: 가이드에 '감사 보관과 회전' 절을 넣는다: 서버 정지, 두 파일을 함께 이동, 해시 기록, 재기동. 체인이 깨졌을 때는 원본을 먼저 보존하라는 문장과 §7 표의 행도 넣는다.
- **F330** 낮음 · sentinel-ssh audit verify 명령이 만들어지지도 기각되지도 않았다 (같은 발견: F297)
  - 자리: docs/superpowers/archive/backlog-2026-08-13-full.md:978, packages/mcp-server/src/cli.ts, docs/operator-guide.md:222-223
  - 처방: 읽기 전용 audit verify 를 만든다. 만들지 않기로 하면 그 결정을 백로그에 적고 가이드에 체인이 깨졌을 때의 절차를 둔다.
- **F364** 참고 · 회전은 앵커 교체 한 번으로 안전하게 할 수 있지만, 부팅이 닫힌 조각을 더는 세지 않게 된다
  - 자리: packages/core/src/audit/chain.ts:485-486, 542-590, 791-800 · packages/core/src/config/schema.ts:285
  - 처방: 읽기 전용 audit verify 를 회전과 같은 PR 에 넣어 모든 조각을 세게 한다. 조각 이름에는 테넌트 규칙 밖의 글자를 쓴다. 상태 파일 권한 점검 대상에 새 조각을 더한다. 소유자에게 물을 것: 부팅이 마지막 조각만 세도 되는가.

### B-176 — 착지한 로컬 천장의 구멍 둘과 잔여

- **F85** 중간 · 지원하는 Node 버전 일부에서 Windows 천장의 정체 판정이 조용히 죽는다 (lstat dev = 0)
  - 자리: packages/core/src/transfer/local.ts:213, 293-315, 532-543, 571, 668-677, 786; package.json:7; docs/superpowers/GOVERNANCE.md:145-146; .github/workflows (check 잡은 ubuntu 만)
  - 무엇: 천장 집합은 lstat 의 (dev, ino) 로 만들고 연 fd 는 fstat 의 (dev, ino) 로 견준다. libuv 1.49~1.50 을 담은 Node(측정: 22.12.0~22.16.0, 23.4.0~23.11.0, 24.0.0~24.1.0)는 이 Windows 11 호스트에서 lstat.dev 를 0 으로, fstat.dev 를 실제 값으로 준다. 키가 절대 맞지 않고, 안 맞으면 '천장 밖' 으로 통과한다. 이 버전들은 engines(^20.19.0 || >=22.12.0)가 지원한다고 적은 범위다. 그래서 업로드 정체 규칙, 다운로드 생성 뒤 스캔, 없는 키 자리 검사가 셋 다 열린다.
  - 처방: 천장을 풀 때 설정 디렉터리를 lstat 한 정체와 open + fstat 한 정체를 견줘 다르면 PATH_PROTECTED(판정 불능)로 닫는다. 이 견줌이 깨진 버전(22.12.0, 22.16.0, 24.1.0)에서만 거짓이 되고 20.19.6, 22.17.0, 24.2.0 에서는 참임을 확인했다. 페이크에 'lstat dev 만 0' 시험을 더하고, CI 에 Windows x Node 22.12 잡을 더한다. Windows 의 실제 지원 하한은 운영자 문서에 적는다.
- **F86** 중간 · 상태 디렉터리가 링크면 진짜 상태 디렉터리가 천장 밖이다 (경주 없음)
  - 자리: packages/core/src/transfer/local.ts:148, 266-315, 393-428; docs/superpowers/specs/2026-10-29-slice1c-transfer-design.md:244-245, 262, 270-272
  - 무엇: walkCeiling 은 링크로 내려가지 않고 Ceiling 에는 configDir 와 identityFile 만 있다. state(또는 state/audit)가 정션이나 심볼릭 링크면 실제 자리는 경로 규칙에도 정체 집합에도 들지 않는다. 설계 4-4 는 상태와 감사 경로를 부팅 배선과 같은 함수에서 얻는다고 적지만 코드에 그 자리가 없다. 없는 identityFile 은 조상 링크까지 풀어 막으면서 상태 디렉터리는 그러지 않는다.
  - 처방: Ceiling 에 stateDirOf 와 감사 경로에서 얻은 디렉터리를 더하고 각각 realpath(없으면 가장 가까운 조상)로 푼다. 풀린 디렉터리마다 경로 규칙과 트리 걷기를 건다. 매달린 링크면 키 링크처럼 다운로드를 거부한다. 다른 안은 부팅에서 링크인 상태 디렉터리를 거부하는 것이다.
- **F88** 낮음 · win32 조각 규칙의 실측 근거가 틀렸고, 정말 못 만드는 이름은 승인 뒤에야 실패한다
  - 자리: packages/core/src/transfer/win32-names.ts:8-15; packages/core/src/config/schema.ts (win32RootShapeIssue 주석, WIN32_ROOT_DEAD_SUFFIX); packages/core/src/transfer/paths.ts:73-78; packages/core/src/transfer/local.ts:588-614; 전송 설계 217, 228-230; packages/core/test/config.test.ts 1212-1232
  - 처방: 근거를 'Node 는 열 수 있지만 다른 Windows 도구가 다르게 읽는다' 로 바꾸고 거부는 유지한다. planDownloadTarget 에서 fs.platform 이 win32 일 때 hasWin32ForbiddenChar 와 조각 길이 255 를 보고 승인 전에 PATH_INVALID 로 거부한다.
- **F91** 낮음 · PR A 잔여 RN1~RN6 이 git 이 무시하는 원장에만 있다 (같은 발견: F102)
  - 자리: .superpowers/sdd/2026-10-29-slice1c-transfer/progress.md (PR A residual 줄, Carry into PR B 줄); packages/core/src/transfer/local.ts:437; packages/core/src/transfer/win32-names.ts:14; packages/core/test/transfer-local.test.ts:380, 412, 446, 1310, 1325; docs/superpowers/backlog.md:2506
  - 처방: RN1~RN6 을 계획 Task 4 머리나 B-162 에 옮겨 적는다. RN1 은 위 자리까지 넓혀 저장소 안의 시험을 가리키게 하거나 '실측' 표현을 뺀다.
- **F322** 낮음 · Windows 전용 경로 방어(8.3 짧은 이름)를 CI 가 한 번도 실행하지 않고, 이 빈칸은 닫힌 항목 본문에만 적혀 있다 (같은 발견: F143 · F193)
  - 자리: .github/workflows/ci.yml:44,65,96; packages/core/src/transfer/local.ts:124; packages/mcp-server/src/state-permissions.ts:29; packages/core/test/transfer-local.test.ts:1332,1340; packages/mcp-server/test/state-permissions.test.ts:113
  - 처방: CI 에 windows-latest 단위 시험 잡 하나를 더한다. 하지 않기로 하면 열린 백로그 항목이나 소유자 결정으로 옮긴다.
- **F325** 낮음 · 로컬 루트 포함 판정이 대소문자를 접도록 바뀌어도 시험이 초록이다 (같은 발견: F89)
  - 자리: packages/core/src/transfer/local.ts:227-228,606; packages/core/src/transfer/paths.ts isSameOrUnder 주석
  - 처방: win32 페이크에 루트 C:\\work 와 C:\\WORK 아래로 풀리는 링크를 두고 업로드와 다운로드 계획이 PATH_OUTSIDE_ROOT 인지 본다.

### B-177 — 1-C 전송 계획 개정 — 실제 sftp-server 실측

- **F94** 중간 · 임시 파일 정리(unlink)가 끊긴 채널에서 끝나지 않는다 — 정리 순서와 상한이 계획에 없다
  - 자리: docs/superpowers/plans/2026-10-29-slice1c-transfer.md:570, :588-589, :606-609; node_modules/ssh2/lib/protocol/SFTP.js (tryWritePayload)
  - 무엇: 계획은 '시간이 다하면 destroy', '실패하면 언제나 destroy' 와 '시간 초과 · 실패 뒤 unlink(임시)' 를 같이 요구하지만 어느 것이 먼저인지, 정리 자체의 시간 상한이 얼마인지 적지 않았다. ssh2 는 채널이 닫힌 뒤의 요청을 조용히 버리므로 unlink 의 콜백이 영영 오지 않는다. 계획의 시험은 언제나 답하는 페이크를 쓰고 시간 초과도 임시 파일이 생기기 전(realpath)에서만 보므로 이 결함이 있어도 초록이다.
  - 처방: Task 5 에 '정리는 destroy 앞에서, 짧은 별도 상한(예 5초)으로, 채널이 이미 닫혔으면 시도하지 않고 tempLeft 로' 를 적는다. 시험 셋(write 중 시간 초과 · write 중 연결 끊김 · 답하지 않는 unlink)과 그 mutant 를 더한다.
- **F351** 중간 · 루트 안에 미리 깔린 심볼릭 링크 이름으로 올리면, 승인한 이름이 아니라 링크가 가리키는 다른 파일이 바뀐다
  - 자리: docs/superpowers/plans/2026-10-29-slice1c-transfer.md Task 5 업로드 순서(lstat(P')), Task 9 화면 문장, Task 10 결과; docs/superpowers/GOVERNANCE.md:125-126; 전송 설계 §3-3 · §6
  - 무엇: 계획은 lstat(P') 이 링크면 거부한다고 적는다. 그러나 P' 는 realpath 가 이미 링크를 푼 값이라, 이 판정은 경주 때만 링크를 만난다. 루트 안의 링크가 루트 안의 다른 파일을 가리키면 그 파일이 posix-rename 으로 대체되고 링크는 그대로 남는다. 승인 화면의 '이 이름으로 바꿔 놓는다, 같은 이름이 있으면 대체된다' 와 GOVERNANCE 의 'rename 은 대상 이름을 바꾸지' 는 이 경우 거짓이고, 툴 결과도 요청한 이름만 말한다.
  - 처방: 소유자에게 묻는다. (가) 동작은 두고 화면·결과·GOVERNANCE 문장에 '그 이름이 링크면 가리키는 파일이 바뀐다' 를 더한다. (나) 요청한 이름을 lstat 해 링크면 거부한다(권고: 화면 문장이 그대로 참이 된다). (다) 링크 자체를 바꾼다. Task 11 에 '루트 안 링크 이름 업로드' 시험을 더한다.
- **F354** 중간 · 실제 서버에서 32KiB 순차 쓰기는 64MiB 에 왕복 2048회다. 조각을 261,120바이트로 바꾸는 것만으로 258회가 된다
  - 자리: docs/superpowers/plans/2026-10-29-slice1c-transfer.md Task 5 'write(32 KiB 조각, 위치 증가)' · Task 6 read; 전역 제약의 시간 상한
  - 무엇: F97 을 실제 sftp-server 에서 64MiB 전체로 확인했다. OpenSSH 서버에서 ssh2 의 _maxWriteLen 은 261120 이라 큰 조각이 나뉘지 않고 요청 하나로 간다. 그래서 동시 쓰기를 도입하지 않아도 상수 하나로 풀린다.
  - 처방: Task 5 · 6 의 조각을 '261,120바이트 순차' 로 고친다. 순서 로그 시험과 해시 계약은 그대로 서고 떠 있는 양이 작아 정리도 빠르다. 배너가 OpenSSH 가 아닌 서버는 ssh2 가 31,952바이트로 나눠 다시 느려진다는 것과, 120초에 64MiB 는 약 4.5Mbit/s 가 필요하다는 것을 가이드에 적는다.
- **F95** 낮음 · connectReady 를 동작 그대로 옮기면 전송의 연결 실패 원인이 기록되지 않는다
  - 자리: docs/superpowers/plans/2026-10-29-slice1c-transfer.md:87, :511, :568-570; packages/core/src/ssh/tunnel-connect.ts:128; packages/core/src/ssh/exec.ts:131-134
  - 처방: connectReady 가 오류를 받아 exec 의 connectFailure 와 같은 함수로 분류와 detail.why 를 싣게 한다. 취소 문장은 중립으로 바꾸고, 전체 타이머 만료는 언제나 TIMEOUT 이라고 적는다. connect.test.ts 에 ECONNREFUSED 한 줄을 더하고 Task 4 의 '동작을 바꾸지 않는다' 를 고친다.
- **F96** 낮음 · 승인 전에 업로드 전체를 메모리에 읽는데 동시 개수 상한이 없다 (같은 발견: F92)
  - 자리: docs/superpowers/plans/2026-10-29-slice1c-transfer.md Task 7 순서 3~4; docs/superpowers/specs/2026-10-29-slice1c-transfer-design.md §10; packages/core/src/transfer/local.ts:512
  - 처방: 진행 중 전송 상한을 상수(예 2~4)로 정해 순서 3 앞에 두고, 넘으면 파일을 읽지 않고 거부한다. 설계 §10 에 한 행, Task 7 에 시험과 mutant 를 더한다. PR C 전에 정한다.
- **F97** 낮음 · 32 KiB 순차 쓰기와 기본 120초 상한으로는 64 MiB 를 보통의 원격에 올리지 못한다
  - 자리: docs/superpowers/plans/2026-10-29-slice1c-transfer.md:580, 전역 제약(시간 상한); defaultTimeoutMs 기본 120_000
  - 처방: 개수를 묶은 병렬 쓰기 · 읽기(예 16~32 조각)를 Task 5 · 6 에 적고 순서 로그 시험을 그에 맞춘다. 순차를 유지한다면 파일 크기 · 지연 · defaultTimeoutMs 의 관계를 운영자 가이드에 적는다.
- **F98** 낮음 · 덮어쓰기에서 모드가 600 에서 644 로 넓어지는 것은 rename 방식의 필연이 아니다
  - 자리: docs/superpowers/specs/2026-10-29-slice1c-owner-decisions.md:87; docs/superpowers/specs/2026-10-29-slice1c-transfer-design.md:127; 계획 Task 5 의 open(…, 'wx')
  - 처방: 소유자에게 다시 묻는다 — 대상이 있으면 이미 부르는 lstat 의 모드(& 0o777)로 임시 파일을 만드는 안. 소유자(uid)는 여전히 보존하지 못한다. 채택하면 화면 문장과 Task 11 시험 2 를 같이 고친다.
- **F99** 낮음 · rename 의 답을 못 받은 업로드가 '실패' 로 확정 기록된다
  - 자리: docs/superpowers/plans/2026-10-29-slice1c-transfer.md:607; docs/superpowers/specs/2026-10-29-slice1c-transfer-design.md §9
  - 처방: rename 단계에서 상태 코드 없는 오류 · 시간 초과 · 취소면 '바뀌었는지 알 수 없다' 는 문장과 표시를 결과와 transfer.end 에 싣는다. 시험 하나를 더한다.
- **F100** 낮음 · 운영자만 고칠 수 있는 PATH_PROTECTED 문장이 64자에서 잘려 조치가 보이지 않는다
  - 자리: docs/superpowers/plans/2026-10-29-slice1c-transfer.md Task 10; packages/core/src/inventory/file-inventory.ts:24; packages/mcp-server/src/register.ts (createFailureNotifier)
  - 처방: Task 10 이 정할 detail 표시를 짧은 사유 이름으로 두고 알림이 그것과 localLeft 를 찍게 한다. 중복 제거 키에 사유를 넣는다. 시험은 stderr 에 조치가 보이는지 단언한다.
- **F103** 낮음 · 착지 뒤 낡을 두 자리를 아무 태스크도 맡지 않는다 — 가이드의 '툴 여섯' 과 산출물 대조 게이트
  - 자리: docs/operator-guide.md:198; packages/core/test/wbs-status.test.ts:38; CLAUDE.md '일하는 방식'
  - 처방: Task 10 Step 3 에 198행을 더한다. wbs-status 가 1-C 계획도 읽게 하거나 CLAUDE.md 문장의 범위를 A단계로 좁힌다.
- **F323** 낮음 · 전송 설계에 라운드103 이 부족하다고 판정한 시험 방법과 이미 끝난 소유자 질문이 그대로 남아 있다 (같은 발견: F90)
  - 자리: docs/superpowers/specs/2026-10-29-slice1c-transfer-design.md:292,506-507,516; docs/superpowers/plans/2026-10-29-slice1c-transfer.md Task 10, Task 12
  - 처방: §12-13 을 '세는 페이크로 호출 수 0' 으로 고친다. §4-5 제목과 §13 의 문장을 결정된 상태로 바꾼다.
- **F352** 낮음 · 원격 FIFO 를 내려받으면 원격 sftp-server 가 멈추고, 연결을 끊은 뒤에도 프로세스가 남는다
  - 자리: docs/superpowers/plans/2026-10-29-slice1c-transfer.md Task 6 순서(open(P','r') → fstat); 전송 설계 §3-4
  - 처방: Task 6 순서에 hooks.afterContain 뒤 lstat(P') 를 넣고, 일반 파일이 아니면 TRANSFER_SOURCE_INVALID · open 0회로 끝낸다. 경주를 위해 fstat 판정은 남긴다. 페이크 시험과 Task 11 의 mkfifo 사례를 더한다.
- **F353** 낮음 · 끊김을 요청 콜백이나 채널 상태로는 알 수 없어, '채널이 닫혔으면 정리하지 않는다' 는 처방이 그대로는 듣지 않는다
  - 자리: docs/superpowers/plans/2026-10-29-slice1c-transfer.md Task 4 · Task 5 의 SftpWrapperLike 와 시간 상한 문단; node_modules/ssh2/lib/protocol/SFTP.js:2649
  - 처방: 계획에 적는다. (1) 새 쓰기를 멈춘다. (2) 어댑터가 ready 뒤 Client 의 close · error 를 직접 듣고 진행 중 요청을 거부하며, 이미 봤으면 unlink 없이 tempLeft 를 적는다. (3) 아니면 close(handle)+unlink 를 함께 보내고 별도 상한 5초를 기다린다. (4) 그 뒤 destroy 한다. outgoing.state 는 쓰지 않는다. 떠 있는 쓰기가 많을수록 unlink 가 늦으므로 떠 있는 양을 255KiB 안팎으로 묶는다.
- **F355** 낮음 · realpath 의 code 2 하나를 '원격 디렉터리가 없다' 로 말하고, 문자열이 아닌 답을 다루지 않는다
  - 자리: docs/superpowers/plans/2026-10-29-slice1c-transfer.md '계획이 정한 것' 6 · Task 5 Step 1 '중간 디렉터리 없음'; 전송 설계 §3-3 'rename 실패는 코드 4 하나'; packages/core/src/transfer/paths.ts remoteUnder
  - 처방: 문장을 '원격 경로를 풀 수 없다 — 부모 디렉터리가 없거나, 디렉터리가 아니거나, 링크가 끊겼거나 돈다' 로 바꾼다. realpath 결과가 '/' 로 시작하는 문자열이 아니면 TRANSFER_FAILED(stage realpath)로 끝낸다. 설계 §3-3 의 '코드 4 하나' 문장도 고친다.
- **F101** 참고 · Task 7 에 적힌 코드 모양이 Task 8 의 구조 게이트에 걸린다
  - 자리: docs/superpowers/plans/2026-10-29-slice1c-transfer.md:725 와 Task 8 의 '.transferAdapter 꺼냄 정확히 하나'
  - 처방: 725행을 'const { transferAdapter } = deps 로 한 번 꺼내고 upload 와 download 를 각각 한 번 부른다' 로 고친다.
- **F320** 참고 · R79 가 소유자에게 올린다고 한 불변조건 2 문안 제안에 답이 없다
  - 자리: docs/superpowers/reviews/2026-09-15-grok-round79-hostkey-outcome-codes.md:91, 117-124; docs/superpowers/GOVERNANCE.md:48
  - 처방: 소유자에게 다시 묻고 답을 백로그나 GOVERNANCE 에 적는다.
- **F356** 참고 · 덮어쓸 때 모드를 유지하려면 open 의 모드만으로 부족하고, 임시 파일은 기본 0666 요청으로 만들어진다
  - 자리: docs/superpowers/plans/2026-10-29-slice1c-transfer.md Task 5 의 open(임시,'wx'); 결정 메모 결정 2 의 대가
  - 처방: 임시 파일을 {mode:0o600} 으로 연다. 최종 모드(덮어쓰기면 원래 모드, 새 파일이면 무엇)는 결정 2 의 대가 문장을 바꾸는 일이라 소유자에게 묻고, 유지하기로 하면 rename 전에 fsetstat 을 부른다. 증명은 Task 11 의 리눅스 컨테이너에서 한다.

### B-178 — 운영자 문서의 빈칸

- **F202** 중간 · 상태 디렉터리 쓰기 전제가 운영자 가이드에 없고, 권장 배치에서는 모델의 로컬 도구가 그 전제를 깰 수 있다
  - 자리: docs/operator-guide.md:190-229, 287-288, docs/superpowers/GOVERNANCE.md §2-1
  - 무엇: GOVERNANCE 는 '운영자는 상태 디렉터리를 서비스 계정만 쓸 수 있게 두어야 한다'를 보안 전제로 선언하지만 가이드에는 그 문장이 없다. 가이드가 권하는 Claude Code stdio 방식은 서버가 사용자 계정으로 돈다. 같은 클라이언트의 셸·파일 도구도 같은 계정이므로(추론) `config.json`, 신뢰 저장소, 개인키에 닿을 수 있다.
  - 처방: 가이드 §4 에 '클라이언트의 셸·파일 도구에서 설정 디렉터리, identityFile, 직접 ssh 실행을 거부하라'는 절과 설정 예시를 넣고 GOVERNANCE §2-1 을 가리킨다.
- **F203** 중간 · 설정과 신뢰 변경이 재시작 전에는 반영되지 않는데 가이드가 말하지 않고, trust: missing 해석이 틀린다
  - 자리: docs/operator-guide.md:23-29, 185-188, 201-208, packages/mcp-server/src/server.ts (defaultBuildDeps 의 known)
  - 무엇: 설정은 부팅 때 한 번 읽힌다. `ssh_list_hosts` 의 trust 값도 부팅 때 한 번 만들어진다. 가이드는 재시작을 언급하지 않고 208행은 '`trust: missing` 이면 §3 이 안 끝난 것이다'라고 단정한다.
  - 처방: 가이드 §2 와 §4 에 '설정을 바꾸면 MCP 서버를 재시작한다'를 적고 208행을 고친다. 코드에서는 trust 를 목록 호출 때마다 저장소에서 읽게 하면 이 거짓이 사라진다.
- **F205** 낮음 · autoAllow 규칙은 모든 호스트에 적용되는데 가이드가 말하지 않는다
  - 자리: docs/operator-guide.md:31-54, packages/core/src/policy/engine.ts (_host 미사용)
  - 처방: 가이드 「알아야 할 것」에 한 항목을 더하고, 권한이 다른 호스트는 설정 파일을 나누라고 적는다. 호스트별 규칙은 이후 기능 후보로 백로그에 남긴다.
- **F206** 낮음 · 터널이 5분 뒤 자동으로 닫힌다는 사실과 closeGraceMs·maxConcurrent 의 뜻이 가이드에 없다 (같은 발견: F64)
  - 자리: docs/operator-guide.md:233-299, packages/mcp-server/src/server.ts (GRANT_TTL_MS, openTunnelOp), packages/core/src/tunnel/registry.ts
  - 처방: 가이드 §6 에 수명과 닫힘 순서, 두 설정의 뜻·기본값·범위를 적는다.
- **F207** 낮음 · 터널 포트와 실패 사유가 stderr 에만 나오는데 권장 클라이언트에서 stderr 를 보는 법이 없다
  - 자리: docs/operator-guide.md:192-208, 277-299
  - 처방: Claude Code 에서 서버 로그를 보는 방법을 실측해 §4 에 적고, 감사 파일의 `tunnel.bound` 에서 localPort 를 찾는 방법을 대안으로 적는다.
- **F209** 낮음 · 부팅 실패 표에 흔한 실패가 빠져 있다: 설정 파일 없음, BOM, 감사 체인·쓰기 실패
  - 자리: docs/operator-guide.md:327-336
  - 처방: 표에 세 행을 더한다. 설정 읽기에서 ENOENT 를 '설정 파일이 없다' 문안으로 바꾸는 것도 작다.
- **F210** 낮음 · hosts 항목과 인증 방식, 필요한 Node 버전 설명이 가이드에 없다
  - 자리: docs/operator-guide.md:10-54
  - 처방: 가이드에 hosts 필드 표와 인증 두 방식을 적고, 암호 걸린 키는 agent 를 쓰라고 안내한다. 코드에서는 키 파싱 실패를 SSH_CONNECT_FAILED 로 바꾼다.
- **F211** 낮음 · 손 등록 절차가 스스로 모순이다: 닿지 못하는 호스트에 ssh-keyscan 을 치라고 한다
  - 자리: docs/operator-guide.md:143-155
  - 처방: 호스트 콘솔에서 `/etc/ssh/ssh_host_ed25519_key.pub` 를 읽어 그 가운데 필드를 쓰게 고친다. keyscan 을 남기면 콘솔 지문과 비교하라고 명시한다.
- **F214** 낮음 · SECURITY.md 한국어 절에서 범위 밖 항목 둘과 신고 대상 목록, 처리 절차가 빠져 있다
  - 자리: SECURITY.md:28-52 (영문), 54-70 (한국어)
  - 처방: 한국어 절에 빠진 항목을 짧게 더한다. 전송 PR 이 GOVERNANCE §2-2 를 범위 밖에 더할 때 함께 하면 된다.
- **F281** 낮음 · 라운드3 §5 의 운영 공백 넷이 결정 없이 사라졌다
  - 자리: docs/superpowers/reviews/2026-08-10-grok-governance-plan-review.md §5(548-568), docs/superpowers/archive/GOVERNANCE-2026-08-13-full.md:325
  - 처방: 넷 각각에 '만든다' 또는 '안 만든다' 와 이유 한 줄을 백로그에 둔다. 되돌리기 절차는 운영자 가이드에 짧게 넣는다. R13 은 B-137 의 stderr 통보로 갈음할지 정한다.
- **F302** 낮음 · 명령 인자에 든 비밀이 감사 파일에 평문으로 남는데, 적어 둔 처방이 도구 안내와 정반대이고 약속한 문서화도 없다 (라운드33 · B-33)
  - 자리: packages/core/src/audit/chain.ts:24-26, packages/mcp-server/src/tools/exec.ts:21,51-52, packages/mcp-server/src/tools/exec-shell.ts:40-41, docs/superpowers/specs/2026-08-10-sentinel-ssh-slice1-design.md:1136-1150, docs/operator-guide.md
  - 처방: 도구 안내를 '비밀을 argv · script · env 어디에도 넣지 말고 원격 파일이나 원격 자격 증명을 쓰라'로 넓힌다. 스펙 §9 와 운영자 가이드에 감사 파일에 인자와 스크립트가 평문으로 남는다고 적는다. chain.ts 의 처방 문장을 지운다.
- **F346** 낮음 · 강제 명령(ForceCommand, command=)이 걸리면 승인하고 감사한 것과 다른 것이 돌지만 결과와 운영자 문서에 표시가 없다
  - 자리: packages/core/src/pipeline.ts:628-767, packages/core/src/ssh/exec.ts:142-159, docs/operator-guide.md, SECURITY.md
  - 처방: 운영자 가이드에 '강제 명령이 걸린 계정이나 키를 쓰지 마라. 감사는 보낸 명령만 증언한다' 를 적는다. 가능하면 key options 줄의 command 를 읽어 운영자 stderr 와 감사 end 에 표시한다. 스펙 §10-1 이 요구하는 특성화 시험도 함께 넣는다.

### B-179 — 저장소 관문과 공급망

- **F183** 중간 · GitHub ruleset 이 PR 만 요구하고 CI 통과는 요구하지 않는다 (같은 발견: F217)
  - 자리: GitHub ruleset 22911372 (저장소 밖) · CLAUDE.md:89-92 · docs/superpowers/WORKFLOW.md §5
  - 무엇: main 의 활성 ruleset 에 required_status_checks 규칙이 없다. 그래서 check · integration · audit 가 빨간 PR 도 그대로 병합된다. 문서의 처방은 '병합 전에 CI 초록을 눈으로 본다' 이고, WORKFLOW 는 집행자가 저장소 밖에 있다고만 적을 뿐 이 빈칸을 적지 않는다.
  - 처방: 소유자가 ruleset 에 required_status_checks 를 더하고 다섯 잡(check 셋 · integration · audit)을 필수로 건다. WORKFLOW §5 에는 무엇이 집행되고 무엇이 안 되는지 한 줄로 적는다.
- **F158** 낮음 · cli-smoke 의 고정 대기 때문에 바쁜 PC 에서 제품과 무관하게 빨갛다
  - 자리: test/integration/cli-smoke.test.ts (800ms, 1500ms 고정 대기 뒤 kill)
  - 처방: 종료를 기대하는 시험은 exit 이벤트를 기다리고 넉넉한 상한만 둔다. 서버 시험은 응답 프레임이 올 때까지 기다린다.
- **F184** 낮음 · 공급망 메타테스트가 관문을 무력화하는 변이 17개를 전부 통과시킨다 (같은 발견: F138)
  - 자리: packages/core/test/repo-hygiene.test.ts:261-266, 326-330, 359-367, 394, 466-470
  - 처방: ci.yml 과 dependabot.yml 을 YAML 로 파싱해 잡 이름, 권한, 설치 명령의 실효값을 본다. .npmrc 는 npm config get 으로 묻는다. 잠금 파일은 resolved 호스트와 integrity 를 전수로 센다. 하네스는 CI=true 인데 docker 가 없으면 스킵하지 말고 던진다.
- **F185** 낮음 · npm test 와 단일 파일 실행이 낡은 core dist 를 시험해 변이가 살아남은 것처럼 보인다 (같은 발견: F161)
  - 자리: package.json:15 · packages/core/package.json:8-12 · .claude/rules/tdd-evidence.md:31-32 · CLAUDE.md 「명령」
  - 처방: unit 프로젝트에 @sentinel-ssh/core 를 소스로 잇는 alias 를 두거나 test 스크립트 앞에 tsc -b 를 붙인다. 최소한 tdd-evidence 에 '변이를 건 뒤에도 재빌드' 를 적는다.
- **F186** 낮음 · 지원 Node 범위와 CI 매트릭스가 Node 공식 일정에 뒤처졌다
  - 자리: package.json:6-8 · .github/workflows/ci.yml:40-49
  - 처방: 매트릭스에 26 을 더한다. 20 을 engines 에서 뺄지는 소유자가 정한다.
- **F187** 낮음 · 루트 .dockerignore 는 어떤 빌드에도 적용되지 않는다
  - 자리: .dockerignore:1-16 · test/docker/harness.ts:24,59
  - 처방: test/docker/.dockerignore 로 옮기고 내용을 '*' 와 '!Dockerfile.sshd' 로 바꾼다.
- **F188** 낮음 · 통합 시험의 바닥 이미지가 떠 있고 dependabot 도 보지 않는다 (같은 발견: F146)
  - 자리: test/docker/Dockerfile.sshd:7,42 · .github/dependabot.yml:12-35
  - 처방: alpine 을 버전과 digest 로 핀하고, dependabot 에 docker 생태계(directory: /test/docker)를 더한다.
- **F191** 낮음 · 위생 게이트가 C1 제어문자와 확장자 목록 밖의 파일, .gitattributes 디프 숨김을 놓친다 (같은 발견: F141 · F288)
  - 자리: packages/core/test/repo-hygiene.test.ts:49,75-81,104
  - 처방: 추적 파일 전부(바이너리만 제외)를 대상으로 하고, 탭, 개행, CR 을 뺀 Cc 와 Cf 를 유니코드 속성으로 본다. .gitattributes 의 -diff 와 binary 속성을 금지한다.
- **F194** 낮음 · ci.yml 의 '병합 커밋의 결과는 남는다' 는 주석이 절반만 참이다
  - 자리: .github/workflows/ci.yml:32-36
  - 처방: main 에서는 그룹 이름에 github.sha 를 넣거나 queue: max 를 쓴다.
- **F195** 낮음 · HANDOFF 의 '검증된 버전 조합' 표가 잠금 파일과 어긋난다 (같은 발견: F225)
  - 자리: HANDOFF.md:32-33
  - 처방: 버전 숫자를 지우고 package-lock.json 을 가리킨다. 이유가 있는 줄(vitest 를 2.x 로 내리지 않는다, npm 11 필요)만 남긴다.
- **F196** 낮음 · bash.exe.stackdump 를 .gitignore 가 막지 않는다 (같은 발견: F328)
  - 자리: .gitignore:1-10 · 작업 트리의 bash.exe.stackdump
  - 처방: .gitignore 에 *.stackdump 한 줄을 더하고 파일을 지운다.
- **F197** 낮음 · repo-hygiene 시험 하나가 부하에서 5초 시간 초과로 빨개진다 (같은 발견: F84 · F117 · F145)
  - 자리: packages/core/test/repo-hygiene.test.ts:526-531
  - 처방: 그 시험에 30_000 을 주거나 beforeAll 에서 ESLint 를 한 번 적재한다.
- **F220** 낮음 · 의존 「게시 후 2주」 소유자 결정이 저장소 문서와 dependabot 설정에 없다 (같은 발견: F190)
  - 자리: HANDOFF.md:20, HANDOFF.md:39-66, CLAUDE.md:217-219, .github/dependabot.yml:14-37, packages/core/test/repo-hygiene.test.ts:455-484
  - 처방: HANDOFF 에 규칙과 --before 를 단 명령을 적는다. dependabot.yml 두 생태계에 cooldown default-days 14 를 넣고 repo-hygiene 이 그 값을 센다. CLAUDE 문구는 「상향 PR 열기」로 바꾼다.
- **F222** 낮음 · 첫 설치 명령 npm install 이 npm 10 에서 락파일을 고쳐 쓴다 (같은 발견: F213)
  - 자리: CLAUDE.md:36, HANDOFF.md:16, README.md:110, README.ko.md:100, docs/operator-guide.md:14
  - 처방: 다섯 자리를 npm ci --ignore-scripts 로 바꾼다.
- **F279** 낮음 · 레퍼런스 결함 M4(낡은 암호 상시 허용)가 처리 기록 없이 사라졌고 일부가 그대로 있다 (같은 발견: F198)
  - 자리: docs/superpowers/reviews/2026-08-10-reference-research.md:245, packages/core/src/ssh/exec.ts:29, packages/core/src/ssh/tunnel-connect.ts:15
  - 처방: ssh-rsa 서명과 hmac-sha1 계열을 뺀 목록을 상수 하나로 고정해 exec, 호스트키 수집, 터널이 같이 쓴다. 옛 서버 때문에 두기로 한다면 스펙 §9 에 한계로 적는다.
- **F289** 낮음 · 개인키 파일이 추적돼도 막는 게이트가 없다 (LK-8)
  - 자리: packages/core/test/repo-hygiene.test.ts, .gitignore
  - 처방: 추적 파일 전수에서 `-----BEGIN … PRIVATE KEY-----` 머리말을 찾아 실패시키는 시험을 넣는다. 시험 픽스처는 머리말을 조합해서 만든다.
- **F182** 참고 · 패키지를 공개하려면 배포 설정이 더 필요하다
  - 자리: packages/core/package.json; packages/mcp-server/package.json; packages/mcp-server/src/server.ts:876
  - 처방: 공개를 결정할 때 files, engines, 버전 단일 원천, 묶음 내용 시험을 함께 넣는다.

### B-180 — 지워도 초록인 방어 — 시험 빈칸 묶음

- **F10** 낮음 · 방어를 지워도 초록인 mutant 4종: vet 의 wire.text 접근자 검사와 중첩 수량자 파서 세 갈래 (같은 발견: F136)
  - 자리: packages/core/test/vet.test.ts:255-269 · packages/core/test/config.test.ts:307-325 · 대상 packages/core/src/policy/vet.ts (isDataProp(w,'text')), packages/core/src/config/schema.ts:172-263
  - 처방: 첫 읽기에는 정직한 text, 이후에는 다른 text 를 주는 게터 시험을 더한다. 게이트 시험에 거부 예 `((a+))+` 와 `[)](a+)+`, 허용 예 `([a-z+])+` 와 `(?:abc|def)+` 를 더한다.
- **F44** 낮음 · 감사와 승인 요청의 값을 바꾸는 변이 8개를 한꺼번에 넣어도 유닛 전체가 초록이다 (같은 발견: F135 · F247)
  - 자리: packages/core/test/pipeline.test.ts; packages/core/src/pipeline.ts:558, 562, 570, 625, 640-641, 806, 810-811
  - 처방: pipeline.test.ts 에 begin 두 epoch, 승인 요청 전 필드, 실패 end 전 필드, 승인 대기 중 abort(begin 0건, 실행 0건)의 단언을 더한다.
- **F108** 낮음 · 구조 게이트가 파이프라인을 우회하는 새 원격 문(new Client·forwardOut·openTunnel)과 제2 인용기를 세지 않는다
  - 자리: packages/core/test/structure-gates.test.ts, packages/core/src/index.ts:95-97, packages/core/src/tunnel/open.ts
  - 처방: openTunnel 쓰임(정의·재수출·server.ts import 와 use), forwardOut 꺼냄(open.ts 하나), ssh2 를 가리키는 파일 집합, 작은따옴표 인용 함수의 자리를 정확한 집합으로 잠근다. FrozenResource 는 resolveAllowedResource 만 만들게 브랜드나 WeakSet 을 두거나 주석을 사실로 고친다.
- **F109** 낮음 · 불변조건 6(비밀번호 인증 금지)은 스키마만 집행된다 — 연결 코드에 비밀번호를 넣어도 모든 관문이 초록이다
  - 자리: packages/core/src/ssh/exec.ts:29, :228-255, packages/core/src/ssh/tunnel-connect.ts:138, packages/core/src/config/schema.ts:346-354, CLAUDE.md:52-54
  - 처방: structure-gates 에 src 전체의 password·passphrase·tryKeyboard·keyboard-interactive·authHandler 속성 이름이 0건(감사 redact 목록 제외)임을 세는 줄을 더한다. agent 에 여분 필드를 준 설정이 거부되는 시험도 더한다.
- **F112** 낮음 · 실물 stdout 가드를 무력화해도 시험이 초록이고, 가드 자체도 console.dir 을 놓친다 (같은 발견: F79)
  - 자리: packages/mcp-server/src/server.ts:573-590, :794
  - 처방: installGuard 를 주입하지 않고 main 을 돌린 뒤 console.log·debug·dir 이 stderr 로 가는지 본다. 가드는 console 을 stderr 두 개로 만든 새 Console 로 바꾸면 전 메서드를 덮는다.
- **F131** 낮음 · 「ssh-keygen 과 같은 지문」 시험이 지문을 한 번도 비교하지 않는다 (같은 발견: F26)
  - 자리: packages/core/test/host-key.test.ts:713-725 · :151 · packages/mcp-server/test/trust-cli.test.ts:39 · packages/core/src/ssh/key-blob.ts:35
  - 처방: 실제 키 한 쌍의 공개 blob 과 ssh-keygen -lf 출력(예: ed25519 하나, rsa 하나)을 고정 벡터로 적는다. 외부 대조를 남기려면 임시 키를 만들어 `ssh-keygen -lf` 출력과 비교하고, 없으면 return 이 아니라 skip 으로 표시한다.
- **F137** 낮음 · 터널 레지스트리의 테넌트 축 · 반복 revoke · 경계 · incomplete 표시가 시험에 없다
  - 자리: packages/core/src/tunnel/registry.ts:36-175 · packages/core/test/tunnel-registry.test.ts:225-250
  - 처방: 같은 principalId 에 다른 tenantId 를 가진 호출자, revoke 두 번, expiresAtMs 와 deadlineMs 의 정확한 경계, close 가 던지는 터널을 시험에 더한다.
- **F144** 낮음 · 감사 begin 의 policyEpoch · env 사본 · 싱크와 어댑터의 동결 등 작은 배선이 시험에 없다
  - 자리: packages/core/src/pipeline.ts:172 · :277 · :640 · packages/core/src/audit/chain.ts:450 · packages/core/src/ssh/exec.ts:206 · packages/core/src/ssh/key-blob.ts · packages/core/src/ssh/tunnel-connect.ts
  - 처방: pipeline.test.ts 의 begin 값 단언에 policyEpoch 을 더하고, 동결은 이미 있는 freeze-boundary.test.ts 표에 싱크와 어댑터를 넣는다.
- **F154** 낮음 · 터널 배선 이음매에 단언 없는 자리가 많다: 바이트 계수, 동시 상한, 취소, 시간 제한, 연결 정리, 운영자 알림 (같은 발견: F81)
  - 자리: packages/mcp-server/src/server.ts:246, 437, 438, 455, 460, 465, 478, 523, 676, 917; packages/core/src/ssh/tunnel-connect.ts:100, 104, 131, 135-139
  - 처방: tunnel-wiring.test.ts 에 커넥터와 openTunnel 이 받은 인자를 기록하는 가짜를 두고 값마다 단언한다. tunnel-connect 는 ssh2.Server 로 취소·시간 초과·end 를 잰다.
- **F159** 낮음 · 이름이 말하는 것을 재지 않는 시험 넷. 테넌트 배선이 끊겨도 초록이다
  - 자리: packages/mcp-server/test/boot.test.ts:728, 761; packages/core/test/tunnel-connect.test.ts:152; packages/mcp-server/test/operator-guide.test.ts:73; packages/mcp-server/src/server.ts:902
  - 처방: 배선 시험의 tenantId 를 'acme' 처럼 다르게 하고 감사 레코드의 테넌트를 단언한다. 나머지 셋은 제목의 대상을 직접 부른다.
- **F160** 낮음 · 그 밖에 살아남은 의미 있는 변이: 승인 중 취소, 운영자 줄의 지문·위생, 감사 위치, 부팅 오류 잘림 고지
  - 자리: packages/core/src/pipeline.ts:625; packages/mcp-server/src/register.ts:185, 187; packages/mcp-server/src/server.ts:79, 494, 649, 650, 711
  - 처방: 각각 시험 하나를 더한다. L02 는 승인자가 응답 중에 취소하는 시험이면 된다.
- **F218** 낮음 · 「진행 상태는 기계가 대조한다」는 끝난 A단계 계획에만 참이다 (같은 발견: F140 · F262)
  - 자리: CLAUDE.md:106-107, docs/superpowers/WORKFLOW.md:19-20, WORKFLOW.md:27-28, WORKFLOW.md:50-67, HANDOFF.md:158-161, packages/core/test/wbs-status.test.ts(PLAN 상수), packages/core/test/doc-integrity.test.ts(PLAN 상수)
  - 처방: 두 게이트가 plans/*.md 전체를 훑어 (계획, Task N) 단위로 유도하게 한다. 전송 계획은 Create 항목만 착지 판정에 쓴다. 그 전에는 세 문서에 「A단계 계획에 한한다」를 적는다.
- **F228** 낮음 · 하네스 주석이 「sshd 로그에 명령이 남는다」고 거짓을 말한다
  - 자리: test/docker/harness.ts:181-187, HANDOFF.md:99-100
  - 처방: 쓰는 곳이 없으므로 함수를 지운다. 남기려면 주석을 HANDOFF 실측과 맞춘다.
- **F252** 낮음 · CLAUDE.md 의 불변조건 4 를 '거부' 로 뒤집어도 문서 게이트가 초록이다
  - 자리: packages/core/test/doc-integrity.test.ts '진실원의 핵심 어구가 CLAUDE.md 축약본에도 있다'; CLAUDE.md 불변조건 4; docs/superpowers/backlog.md B-107
  - 처방: 항목 첫 문장(첫 마침표 앞)에 어구가 있는지를 본다. 자기 검사는 지금처럼 꾸며 낸 문장이 아니라 실제 항목의 머리 문장만 바꾼 입력으로 바꾼다.
- **F253** 낮음 · stdout 린트의 구멍이 B-19 가 적은 것보다 넓고, 규칙을 꺼도 게이트가 모른다 (같은 발견: F111 · F192 · F293)
  - 자리: eslint.config.js no-restricted-properties, recommendedTypeChecked; docs/superpowers/backlog.md:462
  - 처방: no-restricted-imports 로 process 와 node:process 의 stdout 을 막고 no-restricted-syntax 로 writeSync(1) 과 globalThis.process 를 막는다. B-90 에서 쓴 calculateConfigForFile 시험을 이 두 규칙에도 건다. 백로그 문장을 고친다.
- **F254** 낮음 · B-90 금지 규칙이 dist 상대 경로와 동적 import 를 놓친다
  - 자리: eslint.config.js files: ['test/**'] no-restricted-imports; docs/superpowers/backlog.md B-90
  - 처방: patterns 에 '**/dist/**' 를 더하고 ImportExpression 을 no-restricted-syntax 로 막는다.
- **F277** 낮음 · "테넌트가 다르면 거부한다" 시험이 테넌트 검사를 시험하지 않는다
  - 자리: packages/core/test/vet.test.ts:150-162, packages/core/src/policy/vet.ts:189
  - 처방: 두 테넌트의 hosts 를 똑같이 두고 code 가 NOT_VETTED 인지까지 단언한다.
- **F285** 낮음 · 라운드20·21 이 '각각 죽인다' 고 적은 변이가 살아 있다 (R21-05 · R21-06 · R20-07) (같은 발견: F134)
  - 자리: packages/core/src/policy/vet.ts:70, packages/core/src/policy/allowlist.ts (matchAllowRule 의 undefined 분기), packages/core/test/vet.test.ts:310-330, packages/core/test/allowlist.test.ts:451-469
  - 처방: 동결하지 않은 principal 을 넘기는 시험, wire 만 동결된 op 를 거부하는 시험, ['cat', undefined] 를 거부하는 시험, hosts 가 같고 테넌트만 다른 봉투를 거부하는 시험을 넣는다.
- **F286** 낮음 · 설정 게이트의 경계 시험이 라운드19 이후에도 없다 (TO-1 · TO-3)
  - 자리: packages/core/src/config/schema.ts:730, packages/core/test/config.test.ts:264-269
  - 처방: config.test.ts 에 `x)|(.*)|(?:y`, `)(`, `a)|(b` 를 부팅 거부로 넣고, 경계 10종을 경계값과 한 칸 밖 값의 it.each 표로 고정한다.
- **F287** 낮음 · 인벤토리 계약 셋이 잠겨 있지 않다 (TO-6 · TO-8 · TO-9)
  - 자리: packages/core/src/inventory/file-inventory.ts, packages/core/test/resolver-singleton.test.ts
  - 처방: 입력 불변과 epoch 정의역 시험을 각각 하나 넣는다. 해석기 게이트에는 인벤토리 밖에서 host id 를 `===` 로 비교하거나 색인하는 형태를 더하고, 못 세는 범위는 주석에 적는다.
- **F315** 낮음 · 고쳤다고 적힌 자리 둘에 시험이 없다: 터널 분기의 운영자 통보와 불일치의 keyType
  - 자리: packages/mcp-server/src/server.ts:246; packages/core/src/ssh/host-verifier.ts:169
  - 처방: ssh_tunnel_open 이 HOST_KEY_MISMATCH 로 실패할 때 warn 을 단언하는 시험과, hostKeyErrorOf 의 불일치 detail 세 키를 단언하는 시험을 더한다.
- **F317** 낮음 · R54-A3 의 forwardOut 과 allowOpen 커플링 게이트가 다시 공허하다
  - 자리: packages/core/test/resolver-singleton.test.ts:200; packages/core/src/tunnel/resolve.ts:52
  - 처방: structure-gates.test.ts 의 AST 도구로 allowOpen 멤버 접근을 세거나, 역할이 겹치므로 게이트를 없앤다.
- **F321** 낮음 · 툴 인자의 __proto__ 는 거부된다고 시험이 말하지만 실제 stdio 경로에서는 조용히 지워지고 실행이 진행된다
  - 자리: packages/mcp-server/test/register.test.ts:119-150, packages/core/src/wire/assemble.ts:13-14, docs/superpowers/reviews 라운드107 「라운드88 과 달라 보이는 것」
  - 처방: 시험 주석과 assemble.ts 주석을 사실대로 고친다: SDK 가 먼저 지운다. SDK 를 거치는 시험을 하나 더해 __proto__ 안의 cwd 와 host 가 실행, 승인, 감사에 닿지 않음을 고정한다. 라운드107 의 관찰을 백로그에 남긴다.
- **F324** 낮음 · trust list 가 저장소의 keyType 을 그대로 찍도록 되돌려도 시험이 전부 초록이다 (라운드90 T3)
  - 자리: packages/mcp-server/src/trust-cli.ts listKeys; packages/mcp-server/test/trust-cli.test.ts:249-262,350-360
  - 처방: T3 시험에 trust list 한 줄을 더한다: keyType 에 개행이 든 항목이 한 줄로 나오고 타입이 blob 에서 온다.
- **F332** 낮음 · 스펙이 아직 요구하는 ForceCommand 시험과 AcceptEnv, 키 타입 시험이 없다
  - 자리: docs/superpowers/specs/2026-08-10-sentinel-ssh-slice1-design.md:1184,1249,1265, test/docker/Dockerfile.sshd:49, docs/superpowers/specs/2026-10-29-slice1c-owner-decisions.md:161
  - 처방: ForceCommand 특성화 시험 하나를 추가한다. 기각한 두 줄은 스펙에서도 기각과 근거로 고친다. 결정 메모의 전례 문장도 맞춘다.
- **F139** 참고 · 술어 복제 탐지기가 한 가지 표기만 잡는다
  - 자리: packages/core/test/resolver-singleton.test.ts:53 · :103-119 · CLAUDE.md
  - 처방: 이미 있는 구문 트리 도구(structure-gates)로 정규식 리터럴과 RegExp 생성자의 문자열에서 \p{C 와 제어문자 범위를 찾고, normalize 호출 자체를 센다.
- **F147** 참고 · 제목이 말하는 성질을 재지 않는 시험 넷 (다른 시험이 받쳐 준다)
  - 자리: packages/core/test/vet.test.ts:710 · :85 · packages/core/test/audit.test.ts:637 · packages/core/test/tunnel-connect.test.ts:152
  - 처방: ①은 구분자 없이 같아지는 두 입력을 쓴다. ②에 expect.unreachable 을 더한다. ③은 지운다. ④는 close 와 end 를 각각 쏘는 it.each 로 바꾼다.

### B-181 — 문서가 사실과 다른 자리 묶음

- **F9** 낮음 · "인자의 기만 코드포인트는 와이어가 먼저 거부한다" 는 주석과 백로그 문장이 거짓이다 (같은 발견: F255 · F319)
  - 자리: packages/core/src/config/schema.ts:337-340 · docs/superpowers/backlog.md:1254
  - 처방: 두 문장을 '와이어는 NUL 과 고립 서로게이트만 거부한다. 표시 문자는 화면·감사 쪽에서 이스케이프한다' 로 고친다. 표시 문자를 담은 인자를 자동 허용에서 빼 승인으로 올릴지는 별도로 정한다.
- **F115** 낮음 · CLAUDE.md 의 불변조건 머리말이 착지한 Approver 를 아직 미래로 적고 그 경로의 코드를 금지한다 (같은 발견: F224)
  - 자리: CLAUDE.md:52-54
  - 처방: 그 문장을 현재 판정점(pipeline.ts, approver/)을 가리키는 한 줄로 바꾸고, 6번의 집행 범위를 정확히 적는다.
- **F219** 낮음 · 매 세션 읽는 문서가 1-C 의 현재 위치와 실행계획을 가리키지 않는다
  - 자리: CLAUDE.md:115-116, CLAUDE.md:196-199, CLAUDE.md:221-232, docs/superpowers/GOVERNANCE.md:203, docs/superpowers/WORKFLOW.md:75-85
  - 처방: 「지금」에 「1-C 진행 중 — PR A(Task 1~3) 착지, 다음 PR B(Task 4~6)」 한 줄, 지도에 전송 설계 · 계획 한 줄을 넣고 1-T 계획 행은 뺀다. GOVERNANCE 1-C 상태를 「진행 중」으로 고친다.
- **F221** 낮음 · wire-and-vet 규칙이 없앤 argvCanonical 필드와 「3단 동결」로 불변조건 8 을 설명한다 (같은 발견: F11)
  - 자리: .claude/rules/wire-and-vet.md:13, :15, :30, :72, packages/core/src/policy/vet.ts:62, packages/core/test/vet.test.ts:446, :455, docs/superpowers/backlog.md:1034
  - 처방: 2단으로 고치고 B-127 의 해시 대조와 hash · sourceKind 데이터 프로퍼티 검사를 적는다. 주석 3곳과 B-136 문장도 함께 고친다.
- **F223** 낮음 · 병합은 소유자가 지시한다는 규칙이 CLAUDE.md 에 없다
  - 자리: docs/superpowers/WORKFLOW.md:107-110, CLAUDE.md:87-91
  - 처방: CLAUDE.md 규칙 4 에 「병합은 소유자가 지시할 때만 한다」를 더한다.
- **F226** 낮음 · 「Task 7·9·11 은 사전 라운드 필수」가 죽었고 전송 계획의 번호와 겹친다
  - 자리: CLAUDE.md:86, docs/superpowers/WORKFLOW.md:94, .claude/skills/grok-round/SKILL.md:17, docs/superpowers/plans/2026-10-29-slice1c-transfer.md:142-151
  - 처방: 세 곳을 「새 보안 경계를 만드는 설계 · 계획은 착수 전 라운드」처럼 번호 없는 문장으로 바꾼다.
- **F227** 낮음 · 낡은 상태 문장과 틀린 포인터 일곱 곳
  - 자리: CLAUDE.md:230, CLAUDE.md:117, .claude/rules/doc-discipline.md:34, docs/superpowers/WORKFLOW.md:67, CLAUDE.md:86 · GOVERNANCE.md:23 · SKILL.md:10 대 WORKFLOW.md:108-109, CLAUDE.md:103 · WORKFLOW.md:87-99, SKILL.md:107 대 SKILL.md:61·68 · CLAUDE.md:173
  - 처방: 일곱 문장을 고친다. (1)은 삭제하고, (5)는 「Grok 라운드와 소유자 검토」로 통일한다.
- **F229** 낮음 · 「OPEN + 소유 태스크 없음 금지」를 백로그가 어기고 게이트는 건너뛴다 (같은 발견: F333)
  - 자리: .claude/rules/doc-discipline.md:19-20, docs/superpowers/backlog.md:361, :990, :1177, :1693, :1919, :1998, :2012, :2332-2374, :2428, :2454, packages/core/test/doc-integrity.test.ts(ownerTasks)
  - 처방: 소유 표기를 (계획, Task N) 또는 「소유자 결정」으로 정하고 게이트가 부재를 센다. 진행 상태 게이트 수정과 함께 한다.
- **F230** 낮음 · CLAUDE.md 269행을 175행 안쪽으로 줄이는 이관안
  - 자리: CLAUDE.md:28-31, 43-54, 89-111, 121-176, 178-219, 242-265
  - 처방: 121-138 은 새 .claude/rules/approval-and-tunnel.md 로, 96-101 과 262-265 는 tdd-evidence.md 로, 140-154 는 doc-discipline.md 로, 169-176 은 grok-round 스킬로, 247-260 은 HANDOFF 의 해당 절로 옮긴다. 결정 표는 백로그 ID 와 한 줄씩만 남기고 205-211 은 삭제한다. 함정마다 한 줄은 CLAUDE.md 에 남긴다. 게이트가 읽는 문구(「1~13 완료」, 「A단계 … 완료」, WORKFLOW.md, 불변조건 굵은 어구)는 지우지 않는다. 전체 표는 상세 보고서 F15 에 있다.
- **F241** 낮음 · 슬라이스 1 스펙이 이미 뒤집힌 설계를 현재형으로 적는다
  - 자리: docs/superpowers/specs/2026-08-10-sentinel-ssh-slice1-design.md:3,58,61,79-93,110,431,478-499,512-515,896-906,924,934,937,941-943,952-955,983,1148,1191
  - 처방: 위 줄을 실물로 고치거나 해당 절에 '실물이 진실원' 경고와 코드 경로를 단다. 7-3 과 5-1, 8절은 경고가 아니라 교체한다. SDK 버전은 숫자를 지우고 package.json 을 가리킨다.
- **F242** 낮음 · 1-B·1-T 설계와 착지 계획, 일부 주석이 실물과 갈린다
  - 자리: docs/superpowers/specs/2026-09-10-slice1b-approval-design.md:50-63,97, docs/superpowers/specs/2026-09-11-slice1t-tunnel-design.md:70-75,81-91,151,177-185, docs/superpowers/plans/2026-09-10-slice1b-approval.md:71-1005, docs/superpowers/plans/2026-08-10-sentinel-ssh-phase-a.md:179,441, packages/core/src/pipeline.ts:311, 
  - 처방: 1-B 97행을 '만료·재시작 둘'로 고친다. 1-B 계획에 착지 경고를 단다. 1-T 설계 3-1·4·7 절의 필드를 실물로 맞추고 주석 네 곳을 고친다. A단계 계획 441 체크박스를 닫는다.
- **F268** 낮음 · [B-155] · [B-153] · [B-156] 이 이미 착지한 절반을 적지 않는다
  - 자리: docs/superpowers/backlog.md:2332,2360,2374
  - 처방: 셋을 DONE-PARTIAL 로 바꾸고 잔여(SFTP 어댑터 · 도구 배선 · 승인 accept 에도 천장이 서는 시험)와 소유 태스크를 적는다. B-155 제목도 고친다.
- **F271** 낮음 · [B-157] 이 고쳤다는 'resolve() 유일 호출' 문장이 두 자리에 남아 있다
  - 자리: docs/superpowers/specs/2026-08-10-sentinel-ssh-slice1-design.md:490; packages/core/src/pipeline.ts:311
  - 처방: 두 줄을 §5-5 와 같은 문장으로 고친다.
- **F272** 낮음 · 백로그가 착지 근거로 든 커밋 넷이 main 에 없다
  - 자리: docs/superpowers/backlog.md:330,2402,2420,2480,2500
  - 처방: PR 번호나 main 의 스쿼시 커밋(#116 = 8bc0ab4)으로 바꾼다. 문서의 SHA 가 main 에서 닿는지 보는 게이트를 고려한다.
- **F273** 낮음 · 본문을 읽으면 아직 열린 것으로 보이는 항목 넷
  - 자리: docs/superpowers/backlog.md:1528,1544-1545,1570,1709-1710
  - 처방: 네 항목 끝에 착지 문단(파일 · 시험 이름)을 한 줄씩 더하고 낡은 문장을 지운다.
- **F278** 낮음 · WIRE-11(소문자 드라이브)을 "재현되지 않는다" 로 기각했지만 지금도 100% 재현된다
  - 자리: docs/superpowers/reviews/2026-09-03-grok-round28-landed-code-gaps.md:14-17, docs/superpowers/reviews/2026-08-12-3axis-exhaustive-audit.md:135-150
  - 처방: HANDOFF 의 환경 절에 한 줄 적고 백로그 ID 를 준다. vitest.config.ts 의 root 를 드라이브 대문자로 정규화하는 방법도 있으나 그 고침은 시험하지 않았다.
- **F280** 낮음 · B-79 본문이 사실과 달라서 적힌 처리로는 닫을 수 없다 (같은 발견: F269 · F296)
  - 자리: docs/superpowers/backlog.md:1919-1924, docs/superpowers/reviews/2026-08-12-round19-findings-appendix.md:198,432,441-445
  - 처방: 13건은 '본문 소실, 복구 불가, 이후 전면 감사로 갈음' 으로 명시해 닫는다. 표 숫자와 SEC 서술을 고친다. 리뷰 1~13번 파일 몫은 이 감사의 227행 표로 닫고 부록 132행을 별도 몫으로 남긴다.
- **F294** 낮음 · 스펙 서술 결함 13건이 처분 없이 그대로다 (SP-01~12 · SC-7)
  - 자리: docs/superpowers/specs/2026-08-10-sentinel-ssh-slice1-design.md:58,159,209-210,234,846-860,901,953-955
  - 처방: §8 에 오류 코드는 errors.ts 가 원천이라는 포인터를, §4-3 에 키 정렬 규칙을, §6-5 에 빠진 경계를 원천 포인터로 넣는다. 예시 값 셋과 툴 개수를 고친다.
- **F295** 낮음 · T5-09 · T5-11 · R20-04 는 본문이 저장소 어디에도 없다
  - 자리: docs/superpowers/reviews/2026-08-13-grok-round20-task5-code.md:3-10
  - 처방: 세 건을 '본문 유실, 복원 불가' 로 B-44 잔여에 적는다. 과거 리뷰 파일은 기록이므로 지어내 채우지 않는다.
- **F298** 낮음 · B-26 이 normalizeCwd() 결과를 안전한 판정값처럼 적는다 (SEC-2)
  - 자리: docs/superpowers/backlog.md:634-636, docs/superpowers/specs/2026-08-10-sentinel-ssh-slice1-design.md:330-343, packages/core/src/wire/assemble.ts:88-91
  - 처방: B-26 과 스펙 계약에 '정규형이 아니다. 값 판정 전에 canonicalAbsPathIssue 를 통과시켜라' 를 더한다.
- **F307** 낮음 · 라운드51이 철회한 'ssh exec 은 시작 파일을 읽지 않는다'가 백로그 B-21 과 CDPATH 시험 주석에 그대로 남아 있다
  - 자리: docs/superpowers/backlog.md:561-562, test/integration/cwd-cdpath.test.ts:54-55
  - 처방: 두 문장을 '이 상자(alpine 의 bash)에서는'으로 한정하고 근거를 라운드51 A4 로 바꾼다.
- **F308** 낮음 · 라운드37 리뷰는 본문이 없는 껍데기인데 A단계 계획이 근거로 가리킨다 (LOST)
  - 자리: docs/superpowers/reviews/2026-09-03-grok-round37-task11-pre.md, docs/superpowers/plans/2026-08-10-sentinel-ssh-phase-a.md:348-349, docs/superpowers/backlog.md:638
  - 처방: 파일 머리에 '본문 소실, 발견 셋은 pipeline.test.ts 머리말'이라고 적고 계획의 포인터를 그리로 돌린다. B-44 의 잔여에 이 파일을 넣는다.
- **F316** 낮음 · R68 A1 의 「세 곳이 한 술어를 태운다」 는 착지 커밋부터 거짓이다 (같은 발견: F8)
  - 자리: packages/core/src/wire/quote.ts:44-63; docs/superpowers/reviews/2026-09-13-grok-round68-gate-vs-matcher.md:82, 136
  - 처방: assertWireEncodable 이 wireEncodableIssue 를 불러 던지게 한다.
- **F318** 낮음 · 닫힌 일을 열린 것으로 적은 소스 주석이 남아 있다 (R80 과 같은 부류) (같은 발견: F256 · F270 · F282 · F300)
  - 자리: packages/core/src/config/schema.ts:38-39; packages/core/src/inventory/file-inventory.ts:80-88; packages/mcp-server/src/approver/display.ts:41; packages/core/src/audit/chain.ts:811-813; packages/mcp-server/src/register.ts:176
  - 처방: 다섯 자리를 고친다. 5-c 를 src 주석까지 넓힐지는 오탐을 먼저 재고 정한다.
- **F365** 낮음 · GOVERNANCE 2-1 은 앵커가 '롤백된 파일시스템' 을 잡는다고 적지만 함께 되돌아가면 통과한다
  - 자리: docs/superpowers/GOVERNANCE.md:103 · docs/superpowers/backlog.md:1358
  - 처방: 두 문장을 '체인 파일만 되돌아간 경우' 로 좁히고, 디렉터리째 되돌아간 것은 못 잡는다고 적는다.
- **F93** 참고 · B-162 의 'toLowerCase 가 덜 접는다' 줄은 이 호스트의 NTFS 에서 재현되지 않는다
  - 자리: docs/superpowers/backlog.md:2496-2497
  - 처방: B-162 그 줄에 측정 조건과 결과를 적고 선언으로 닫을지 정한다.
- **F164** 참고 · 시험 주석 둘이 터널은 아직 거부된다고 적는다
  - 자리: packages/mcp-server/test/register.test.ts:67-70; test/integration/cli-smoke.test.ts:134-135
  - 처방: 두 주석을 현재 상태로 고친다.
- **F231** 참고 · GOVERNANCE §2-2 가 아직 없는 원격 전송 방어를 현재형으로 적는다
  - 자리: docs/superpowers/GOVERNANCE.md:124-126, :143-146
  - 처방: 절 머리에 「전송 툴은 아직 등록되지 않았다. 아래는 착지할 때의 계약이다」 한 줄을 넣는다.
- **F257** 참고 · 스펙이 존재하지 않는 '재시도 큐' 를 현재 동작으로 적는다 — 소유자 한마디면 오늘 닫힌다
  - 자리: docs/superpowers/specs/2026-08-10-sentinel-ssh-slice1-design.md:993; docs/superpowers/backlog.md B-141
  - 처방: 그 칸에서 재시도 큐를 지우고 'append-only 라 두지 않는다(B-141)' 로 바꾼다. 소유자 확인 뒤 B-141 을 기각으로 닫는다.
- **F258** 참고 · 백로그 상태 표기와 참조의 낡음: 주인 없는 잔여, 밀린 줄 번호, 끊긴 문장
  - 자리: docs/superpowers/backlog.md:65,187-188,325-326,361,377,571,584,638,689,821-823,990; .dockerignore:1-5
  - 처방: B-87 은 '심층 방어로 남긴다' 고 적고 오늘 닫을 수 있다(소유자 확인). B-44 와 B-133 에 주인을 적거나 기각한다. 줄 번호는 시험 이름이나 함수 이름으로 바꾼다.
- **F275** 참고 · 열린 항목 셋의 설명이 낡았다 — B-16 · B-61 · B-59
  - 자리: docs/superpowers/backlog.md:1693-1700,1998-2010,2012-2022
  - 처방: B-16 은 DEFERRED 로 옮긴다. B-61 은 1-C 계획 표에서 유도하는 안으로, B-59 는 남은 문서 목록을 다시 적는다.
- **F299** 참고 · 영향이 작은 LOST 묶음 — SEC-6 · P2-11 · CMP-04 · G-11 · 과거 리뷰 서술 11건
  - 자리: packages/core/src/wire/assemble.ts, packages/core/src/ssh/collect.ts:192-199, packages/core/test/inventory.test.ts:105
  - 처방: assemble 에 default 로 던지는 분기를 넣고, unref 전제를 주석 한 줄로 적고, 시험 제목은 JSON.stringify 로 출력한다. 나머지는 B-79 를 닫을 때 한 줄씩 기각이나 등재로 정한다.
- **F326** 참고 · writeSync(1, …) 를 린트로 막을 수 있다는 라운드89 의 판정이 B-19 에 옮겨지지 않았다
  - 자리: docs/superpowers/backlog.md:446-462; docs/superpowers/reviews 라운드89 158행
  - 처방: eslint.config.js 에 선택자 한 줄과 자기 검사를 더하고 B-19 의 잔여를 동적 접근 하나로 좁힌다.
- **F327** 참고 · openTelemetry 옵션을 켜려면 검증 라운드를 둔다는 조건이 라운드107 리뷰에만 있다
  - 자리: docs/superpowers/reviews 라운드107 「OpenTelemetry」; packages/mcp-server/src/cli.ts
  - 처방: McpServer 를 만드는 자리에 주석 한 줄을 두거나, 구조 게이트에서 제품 코드의 openTelemetry 를 0건으로 센다.

### B-182 — 동시 수 · 크기 · 주입 경계의 상한

- **F2** 낮음 · runPipeline 이 문자열이 아닌 argv·cwd·script 를 거르지 않아 core 직접 호출자에게는 불변조건 8 이 깨진다
  - 자리: packages/core/src/pipeline.ts:131-181 · packages/core/src/wire/quote.ts:63-85 · packages/core/src/wire/assemble.ts:200-232
  - 처방: snapshotIntent 에서 argv 원소·cwd·script·env 값이 typeof 'string' 인지, kind 가 exec·shell 중 하나인지 확인하고 아니면 던진다. 값을 바꾸지 않으므로 기존 계약과 충돌하지 않는다. 위 세 입력을 시험으로 고정한다.
- **F49** 낮음 · taint 이력이 프로세스가 끝날 때까지 끝없이 쌓인다 (같은 발견: F27 · F179)
  - 자리: packages/core/src/taint/session.ts:39-69
  - 처방: 번호용 카운터와 최근 N 개만 보관한다.
- **F128** 낮음 · 승인 요청, 동시 exec, 터널 수에 상한이 없다
  - 자리: packages/core/src/pipeline.ts:575-590; packages/core/src/tunnel/registry.ts
  - 처방: 연속 거부 N회 뒤 잠시 자동 거부하고, 호스트별 동시 exec 수와 전체 터널 수에 상수 상한을 둔다.
- **F290** 낮음 · 감사 로그의 솔트 없는 wireHash 로 env 비밀을 맞혀 볼 수 있다 (LK-3) (같은 발견: F35)
  - 자리: packages/core/src/audit/chain.ts:14-28, packages/mcp-server/src/tools/exec.ts:52, docs/superpowers/specs/2026-08-10-sentinel-ssh-slice1-design.md:1137-1149
  - 처방: 스펙 §9 와 운영자 가이드에 이 한계를 적고 감사 로그를 비밀 취급하라고 안내한다. chain.ts 주석을 스펙 §9-18 과 맞춘다. HMAC 전환은 별도 결정으로 백로그에 올린다.
- **F292** 낮음 · 요청 입력 크기에 상한이 없다 (CMP-03)
  - 자리: packages/mcp-server/src/tools/exec.ts, packages/mcp-server/src/tools/exec-shell.ts, packages/core/src/wire/assemble.ts
  - 처방: 툴 스키마에 전체 와이어 바이트 상한(예: 128KiB~1MiB)과 argv·env 개수 상한을 두고 스펙 §6-5 에 적는다. 값은 소유자가 정한다.
- **F314** 낮음 · 운영자 통보의 억제 키가 두 번째 사건을 가린다 (같은 발견: F249)
  - 자리: packages/mcp-server/src/register.ts:158-174
  - 처방: 호스트키 코드는 제시 지문을, 연결 실패는 errno 를 키에 더한다. 키 개수에 상한을 둔다.
- **F12** 참고 · Vetted 토큰이 소모되지 않아 주입된 어댑터가 받은 토큰을 감사 없이 다시 쓸 수 있다
  - 자리: packages/core/src/policy/vet.ts:186-208 · packages/core/src/ssh/exec.ts:210-222 · packages/core/src/index.ts:77-79
  - 처방: 실행 직전에 토큰을 한 번만 쓰게 소모하는 함수를 두거나(전송의 일회용 표와 같은 모양), index.ts 문장을 '만들지는 못하지만 받은 것은 다시 쓸 수 있다' 로 고친다.
- **F50** 참고 · 공개 표면 주석이 약속하는 봉인이 터널 쪽에서는 성립하지 않는다
  - 자리: packages/core/src/index.ts:71-72, 94-98; packages/core/src/ssh/tunnel-connect.ts (resolve 의 client); packages/core/src/tunnel/open.ts (FrozenResource)
  - 처방: 커넥터가 forwardOut, on, off 만 가진 얇은 객체를 돌려주게 한다. FrozenResource 를 resolveAllowedResource 가 등록하는 WeakSet 으로 확인하거나 주석을 사실대로 고친다.
- **F148** 참고 · 던지는 곳이 없는 오류 코드 TIMEOUT 과 낡은 개수 주석
  - 자리: packages/core/src/errors.ts:46 · packages/core/test/error-codes.test.ts:559
  - 처방: 코드를 지우거나 쓰지 않는 까닭을 한 줄 적고, 주석의 숫자를 뺀다.
- **F180** 참고 · 로드맵(외부 승인, HTTP, 다중 테넌트, SIEM) 전에 정리할 확장점
  - 자리: packages/mcp-server/src/server.ts:181-206, 391, 651, 899; packages/core/src/ssh/trust-store.ts; packages/core/src/audit/chain.ts
  - 처방: 승인 구현을 주입으로 열고, 연결별 상태를 묶는 구조를 정하고, 저장 형식에 버전을 넣는다. 1-C 전송 배선 전에 터널 절차를 server.ts 에서 뗀다.
- **F181** 참고 · exec 마다 새 SSH 연결을 열고 동시 실행 상한이 없다
  - 자리: packages/core/src/ssh/exec.ts:200-275
  - 처방: 풀 설계에 호스트별 동시 실행 상한을 함께 넣는다.
