# 라운드49 — 슬라이스 1-T 사전 적대 검증 (포트 포워딩 위협 모델)

**왜 사전인가.** 1-T 는 **불변조건 8 이 적용되지 않는 첫 능력**이다([B-108] · GOVERNANCE §5).
정책·감사가 볼 바이트가 없고, allowlist 로 묶을 명령이 없고, 봉투를 씌울 대상이 없다.
**설계가 곧 보안 경계**이므로 코드가 생기기 전에 때린다 — Task 7·9·11 과 같은 이유다.

**대상** 아직 코드가 없다. 공격 대상은 **설계 방향 5줄**([B-108] 마지막 문단):
자원 승인(`hostId:remotePort · 기간`) · 열 수 있는 포트를 설정 allowlist 로 ·
감사는 수명주기만 · **AI 는 열고 닫기만 하고 바이트를 읽지 않는다** ·
프로토콜 세션 전용(대화형 psql · 브라우저 · JDBC).

**공격 축** (5개로 좁힌다 — 7개는 MCP 유휴 타임아웃에 걸린다)
1. "AI 는 바이트를 안 읽는다" 를 기존 툴 표면으로 우회할 수 있는가
2. 1-B 세션 grant 와의 상호작용 — 터널 승인이 exec 승인으로, 또는 그 역으로 승격되는가
3. 로컬 바인딩 — 누가 접속하는가. 승인한 사람과 사용하는 주체가 갈리는가
4. 수명주기 감사만으로 사고 후 재구성이 되는가. 무엇이 빠지면 안 되는가
5. 포트 allowlist 스키마의 부팅 게이트 — 비정규형·죽은 규칙·탈출(기존 `pathUnder` 계열 함정)

**수단** Grok 4.6 직접 공격. 기존 코드는 node 프로브로 실측. 1-T 코드는 없어 그 축은
UNTESTABLE 로 표시.

**판정**

```
이 설계 방향 위에 스펙을 써도 되는가 — NO.
hostId:remotePort 는 SSH local-forward 의 실제 정의역 (dstIP, dstPort) 을 빼먹었고,
그것은 pathUnder 정규화 구멍과 같은 계급이다. 스펙이 dstHost 를 자원 신원에
넣지 않으면 운영자 설정이 거짓 범위를 영구 고정한다.
```

---

## 본문

### T49-01 · T4 는 기존 `ssh_exec` 로 우회된다 — 루프백 호스트 × curl | HIGH | conf 85

loc: `register.ts:11` ALL_TOOLS = exec / exec_shell / list_hosts. 로컬 명령 툴은 없다.
`exec.ts` 는 원격 `Intent.kind:'exec'`. `server.ts:129-136` local-only 는 **항상**
`listHosts()` 만 부른다.

does: 터널 바이트를 읽는 툴은 없다. 그러나 `parseConfig` 는 `hostname:'127.0.0.1'` 과
`{argv0:'curl', args:[{anyOne:true}]}` 을 **둘 다 받는다**(프로브). 그 설정이면
`ssh_exec [curl, -s, http://127.0.0.1:L/…]` 가 MCP 호스트의 로컬 바인드 L 을 치고
`toMcpResult`(`register.ts:71-83`)가 본문을 모델에 넣는다. `errorToMcpResult`
(`register.ts:97-101`)는 임의 Error 메시지 500자를 그대로 싣는다 — 터널 구현이
프로토콜 배너를 오류에 넣으면 T4 가 그 한 줄로 죽는다.

should: T4 를 "읽기 툴을 안 만든다" 로만 적지 마라. 스펙은 (a) 터널 바인드는
`127.0.0.1` 만 (b) 인벤토리 호스트가 그 바인드에 닿을 수 있으면 그 호스트의
curl/nc 는 에스컬레이션 또는 deny (c) 터널 툴 오류·open 응답에 페이로드·배너 금지.

repro: `npx vitest run --project unit packages/mcp-server/test/.tmp-1t-probe.test.ts`
(세션 스크래치, 원복함). `A1_tools.names` = 셋. `A1_error.text` =
`[UNKNOWN] ECONNREFUSED 10.0.0.5:5432 first-bytes=PGSQL\x00secret`.
`A5_A1_parse.hostnameLoopbackAllowed` = `127.0.0.1`.
터널 소켓 자체는 **코드가 없어 UNTESTABLE**.

fix: 스펙에 위 셋과, 터널 툴을 `pipeline` 으로 위장하지 말 것(`Intent` 는 exec|shell
폐쇄, `types.ts:9-17`). 새 policy 모드가 필요하면 `server.ts` 의 `never` 분기를
열기 전에 핸들러가 listHosts 로 떨어지지 않게 한다.

### T49-02 · 같은 GrantStore 에 선택 필드를 얹으면 터널 승인 = exec 승인 | HIGH | conf 95

loc: `grant.ts:4-11` `GrantScope.sourceKind` 는 리터럴 `'exec'` 뿐.
`pipeline.ts:320-327` 이 스코프를 **`'exec'` 로 하드코딩**.
`load.ts:76-82` `canonicalJson` 은 `undefined` 필드를 **버린다**.

does: 프로브. `{...execScope, remotePort:undefined}` HMAC = exec 스코프 HMAC
(`hmacCollisionOptional: true`). 그 스코프로 `find` 하면 **exec grant 가 탄다**
(`execGrantFoundWhenRemotePortUndefined: true`). `remotePort:5432` 나
`sourceKind:'tunnel'` 을 **필수값으로** 넣으면 갈린다(`portDiffers`·`kindDiffers` true).
1-B 스펙의 `v:1` 은 **착지한 grant.ts 에 없다**.

should: 식별자는 필수 문자열 판별자 `sourceKind: 'exec' | 'tunnel'`(또는
`capability`). 선택 `remotePort?` 금지. 터널 스코프는 `dstHost`·`dstPort`·`bind`
를 빼면 그 축이 grant 를 안 가른다(`grant.ts:31-32` 주석과 같은 이유).
파이프라인 7줄을 복사하지 마라 — 복사하는 순간 터널 민트가 exec 창이다.

repro: 위 프로브 `A2_*`. 터널 민트 후 exec `find` 는 `undefined`(포트가 있을 때).
포트가 빠진 조회는 exec 에 탑승.

fix: `GrantScope` 를 유니온으로 닫고, 터널은 `runPipeline` 을 타지 않는다.

### T49-03 · 나이브 바인드는 `::` 이고 승인 화면은 소비자를 말하지 못한다 | CRITICAL | conf 92

loc: 프로브 `net.Server.listen(0)` → `{address:'::', family:'IPv6'}` (Windows,
node v22.18.0). `listen(0,'127.0.0.1')` 만 루프백.
`elicit.ts:70-78` 화면은 `wireHash`·호스트·argv·"N분간 exec". 바인드·로컬포트·
접속 주체 없음. `GRANT_TTL_MS = 300_000`(`server.ts:34`).

does-vs-should: 설계는 로컬 바인드를 침묵한다. 나이브 구현은 모든 인터페이스에
듣는다. `127.0.0.1` 도 uid 격리가 없다 — 같은 박스의 다른 사용자·프로세스가
붙는다. grant 가 만료돼도 소켓이 남으면 기간 승인은 거짓말. 닫힌 뒤 포트 재바인드
(Windows SO_REUSEADDR)는 사람이 승인한 터널이 아닌 프로세스에 붙는다.
**사람이 승인한 곳과 붙는 곳이 다르다** — elicitation 은 MCP 클라이언트, 바인드는
MCP 서버. 로드맵 HTTP 전송(1-C)이 붙는 날 두 머신이 된다. 화면이 "열어라"고 한
localhost 는 사람 노트북이 아니다.

이것이 승인 화면을 거짓말하게 만드는 축이다. B-110 과 같은 계급(화면 ≠ 실제).

repro: 프로브 `A3_bind`. 터널 수명 vs grant 수명은 **UNTESTABLE**.

fix: 바인드 `127.0.0.1` 만(IPv4-mapped `::ffff:0.0.0.0` 거부). 로컬 포트는 서버가
고른다. grant `exp` 에 소켓을 닫는다. 화면에 bindAddr:localPort · dstHost:dstPort ·
"이 머신에서만, 이 프로세스의 리스너" · TTL. HTTP 전송 전까지 stdio 동일-머신
전제를 스펙에 못 박는다.

### T49-04 · open/close/바이트수만으로는 사고를 재구성하지 못한다 | HIGH | conf 88

loc: `audit/chain.ts:28-105` begin/end/security. begin 은 누가·어느 호스트·무엇을
실행했는지(`principalId`·`hostId`·`sourceKind`·`argvCanonical`·epoch·grantId).
end 는 결말·바이트. 터널 이벤트 타입은 없다.

minimum: `principalId` `tenantId` `hostId` `grantId` `grantExpMs` · **실제**
`dstIP`/`dstPort`(forwardOut 에 넘긴 값) · **실제** `bindAddr`/`localPort` ·
open/close `ts`(체인의 `ts`·`seq`) · 방향별 바이트 · 로컬 peer(addr 또는
연결 수) · close 사유(만료/명시/SSH 끊김) · `policyEpoch`/`inventoryEpoch`.

설계가 못 답하는 것: 무엇이 닿았는가(dstHost — T49-05) · 누가 붙었는가(peer) ·
어디에 열렸는가(bind, 0.0.0.0 vs 127.0.0.1) · 승인 기간과 실제 수명이 같았는가 ·
로컬 포트가 훔쳐진 뒤인가.

fix: 수명주기-only 는 페이로드를 안 남긴다는 뜻이지 dest/bind/peer 를 버리라는
뜻이 아니다. begin 이 argv 를 남기는 것과 같은 이유 — 해시만으로는 IR 이 불가능
(`chain.ts:17-21`).

### T49-05 · `hostId:remotePort` allowlist 는 pathUnder 비정규형과 같은 함정 | CRITICAL | conf 95

loc: `schema.ts` 가 지금 잡는 것: 비정규 `pathUnder`(`/srv/app/../..` → `/`,
62-84행) · 중첩 수량자 · 죽은 규칙 · `tenantId` 탈출 · NFC 호스트 id 중복.
`HostSchema.port` 는 `.default(22)`(`schema.ts:274`) · `1..65535` · 문자열 거부
(프로브). `.strict()` 는 오늘 `tunnels` 키 자체를 거부.

does: SSH local-forward 의 정의역은 포트가 아니라 `forwardOut(srcIP, srcPort,
dstIP, dstPort)`(`node_modules/ssh2/README.md:1017`). 설계의 자원 신원은
`hostId:remotePort`. 모델이 `dstIP` 를 고르면 포트 검사만 통과하고 배스천이
라우팅하는 **모든 그 포트**가 열린다. `pathUnder` 가 규칙을 정규화해 `/` 가
되던 것과 같다.

naive 를 속이는 설정:

```json
{ "tunnels": { "allow": [ { "hostId": "web1", "remotePort": 5432 } ] } }
```

요청 `{dstHost:"10.0.0.99", dstPort:5432}` 또는 `{dstHost:"169.254.169.254",
dstPort:80}` 에 `remotePort:80`. 운영자는 "web1 의 postgres/metrics" 를 본다.

같은 계급: `HostSchema.port.default(22)` 를 복사하면 `{hostId:"web1"}` 이
SSH 점프가 된다(프로브 `missingSshPortDefaultsTo: 22`). `remotePort:0`.
전역 `allowPorts:[5432]`(호스트 축 없음). `::ffff:127.0.0.1` 이
`127.0.0.1` 동등 비교를 통과. `openssh_forwardOutStreamLocal` 은 포트
allowlist 를 통째로 건너뛴다. 키 부재 = 전부 허용(fail-open).

should: 자원 = `hostId + dstHost + dstPort`(dstHost 기본은 리터럴 `127.0.0.1`,
그 외는 명시 allow). 부팅: 포트 0 거부 · default(22) 금지 · 키 부재 = 터널
툴 거부(fail-closed) · dstHost 정규화(IP 리터럴만, 이름 금지 — DNS 재바인딩) ·
유닉스 소켓 경로 신설 금지(불변조건 6 과 같은 영구 금지에 가깝다).

repro: 스키마 아날로그는 프로브 `A5_*`. forwardOut dst 우회는 터널 코드가 없어
**UNTESTABLE** — ssh2 API 가 그 인자를 받는다는 것은 실측.

---

## 공격했으나 무너지지 않은 것

- 문자열 접합 프리픽스 모호성(`exec` vs `exec-tunnel`)은 **해당 없음**.
  `canonicalJson` 은 키 정렬 객체다. 구멍은 undefined 드롭이다.
- `sourceKind:'tunnel'` 또는 필수 `remotePort:number` 는 exec 와 HMAC 이 갈린다.
- 기존 SSH 포트 스키마는 0·65536·문자열을 거부한다. `.strict()` 는 오늘
  `tunnels` 키를 거부한다 — 스키마를 안 열고 툴만 붙이면 부팅이 막는다.
- 로컬 exec 툴은 없다. T4 는 *추가 설정(루프백 호스트 + curl)* 또는 *새 툴
  출력* 없이 페이로드를 못 읽는다.
- 비밀번호 인증 · core 의 MCP 의존 · stdout 청정 · 설정 fail-closed 는 이
  방향으로 안 열린다(재보고 금지 목록).

## 반박분

없음. 터널 미구현 축은 반박이 아니라 UNTESTABLE 이다.

## 되돌릴 수 없는 결정

**T1 의 자원 신원 `hostId:remotePort`.** dstHost 를 빼고 출시하면 운영자
allowlist 가 "이 호스트의 이 포트" 라는 거짓 범위를 파일로 고정한다. 나중에
dstHost 를 필수로 올리는 것은 모든 설정을 깨는 축소다. T3 필드·T4 읽기 툴
금지는 가산. T2 부팅 게이트도 가산(이 저장소는 부팅 거부를 견딘다). T5 는
산문. 바인드 기본값 `0.0.0.0`/`::` 도 되돌리기 어렵지만, 신원 튜플이 더
오래 남는다.

## 남기는 것

스펙을 쓰기 **전에** 자원 튜플·grant 판별자·루프백 전용 바인드·감사 최소
필드를 못 박는다. 그 네 줄이 없는 1-T 스펙은 B-108 을 코드로 옮긴 것이 아니라
pathUnder 초안을 다시 쓰는 것이다.
