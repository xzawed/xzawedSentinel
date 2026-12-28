# 1-T 설계 — 포트 포워딩 (터널)

> **선행이 전부 닫혔다.** 소유자 결정 셋은
> [결정 메모](2026-09-11-slice1t-owner-decisions.md)가, 불변조건 문안은
> [GOVERNANCE](../GOVERNANCE.md) §2-4 가 갖는다. 설계 근거를 공격한 것은
> [라운드52](../reviews/2026-09-11-grok-round52-1t-grant-design.md)다.
>
> 이 문서는 **무엇을 왜 막는지**를 갖는다(WORKFLOW 1단계). 스텝·산출물 목록은
> 실행계획이 갖는다. **터널은 착지했다** — 동작은 실물 코드가 진실원이다(`core/src/tunnel/` ·
> `mcp-server/src/server.ts` 의 `openTunnelOp` · `approver/tunnel-elicit.ts`).

---

## 1. 무엇을 위한 기능인가

소유자가 밝힌 용도는 **프로토콜 세션**이다 — 대화형 psql · 브라우저 · JDBC.
`exec` 이 못 덮는 것만 여기로 온다.

**AI 가 내부 엔드포인트의 값을 읽어야 하면 터널이 아니다.**
`ssh_exec [curl, -s, localhost:9090/metrics]` 로 원격에서 실행한다 — 그 경로는
allowlist · 정책 · 감사 · 봉투가 **전부 그대로 작동한다.** 터널은 그것들이 하나도
작동하지 않는 경로이므로, exec 으로 되는 일을 터널로 하지 않는다.

## 2. 신뢰 모델이 다르다 — 무엇이 사라지는가

| 평소 (exec) | 터널 |
|---|---|
| `assemble` 이 만든 **와이어 문자열**을 정책이 본다 | **명령이 없다** |
| 감사가 실행 바이트를 본다 | **정책·감사가 볼 바이트가 없다** |
| 결과에 **봉투**를 씌운다 | **씌울 대상이 없다**(`wire.text`·`argvCanonical`·`exitCode` 전부 없음 — 실측) |
| 불변조건 8 이 적용된다 | **정의역 밖**(GOVERNANCE §5) |

그래서 승인 대상이 **명령이 아니라 자원**이다.

### 2-1. 바이트는 우리 프로세스를 반드시 통과한다 (실측)

`forwardOut` 은 duplex `Channel` 을 준다. 실측에서 원격 배너가 우리 프로세스 안에서
읽혔고 `tx=15B rx=1062B` 를 셀 수 있었다. **중계하려면 봐야 한다** — 이것은 설계 선택이
아니라 물리다.

그러므로 집행 가능한 선은 **"툴이 모델에게 돌려주지 않는다"** 이고, GOVERNANCE §5 문장을
그 뜻으로 고쳤다. 같은 사실이 **수명주기 바이트 수를 감사에 남길 수 있는 근거**도 된다.

---

## 3. 승인 대상 — 자원 튜플

    (hostId, remoteHost, remotePort) + 기간

**셋 다 필요하다.** 라운드52가 실물 피벗으로 보였다 — 포트만 핀하면 `forwardOut` 의
`dstIP` 를 바꿔 배스천이 닿는 **임의 호스트**에 도달한다(측정된 sshd 는 `permitopen any`,
OpenSSH 기본값):

    allowOpen 이 포트 9999 만 등재했다고 가정
    → 채널이 열렸다: 172.17.0.2:9999      (배스천이 **아닌** 다른 호스트)
    → "INTERNAL-SECRET-SERVICE"

### 3-1. `GrantScope` 는 **판별 유니온**이다 — optional 필드 금지

`canonicalJson` 이 `undefined` 키를 버린다(실측):

    canonicalJson({r:{h:undefined,p:5432}}) → {"r":{"p":5432}}
    {...execScope, resource:undefined} 의 JSON == execScope 의 JSON  → **같은 HMAC**

공유 타입에 `resource?` 를 optional 로 얹으면 **`resource` 를 빠뜨린 터널 조회가 exec
세션 grant 를 찾아낸다.** 그리고 같은 키로 `mint` 하면 다른 종류 grant 를 지운다.

그래서 터널 범위는 **튜플 없이 만들 수 없는 모양**이다(`approve/grant.ts` 의 `GrantScope`):

```ts
type GrantScope =
  | { sourceKind: 'exec';   tenantId; principalId; hostId; policyEpoch; inventoryEpoch }
  | { sourceKind: 'tunnel'; tenantId; principalId; hostId; policyEpoch; inventoryEpoch; tunnelEpoch;
      remoteHost: string; remotePort: number }   // ← optional 이 아니다
```

**게이트**: 이종 `find()` 가 `undefined` 인가.

---

## 4. 설정 — `tunnels.allowOpen`

```jsonc
{
  "tunnels": {
    "allowOpen": [
      { "hostId": "db1", "remoteHost": "127.0.0.1", "remotePort": 5432 }
    ]
  }
}
```

- **미등재 = 거부다. 에스컬레이션이 아니다**(불변조건 4 둘째 문장). 사람이 승인해도
  열 수 없는 **천장**이다.
- `tunnels` 절이 없으면 **터널 툴은 비활성**이다(fail-closed — `transfer` 와 같은 규율).
- 유예와 동시 연결 상한도 이 절에 있다(`config/schema.ts` 의 `TunnelsSchema`).
- `remoteHost` 는 운영자가 **한 형태로** 적는다. `localhost` 와 `127.0.0.1` 은 다른
  문자열이고, 우리는 이름을 해석하지 않는다 — **원격이 해석하므로 우리가 정규화하면
  검사한 것과 실행된 것이 갈린다.**

### 4-1. dst 는 **동결 튜플에서만** 온다

검사를 통과한 뒤 **툴 인자를 다시 읽지 않는다.** `forwardOut` 에 넘기는 dst 는 설정에서
온 값이다. `assemble`/`vet` 이 와이어에 대해 막는 것과 **같은 TOCTOU 클래스**이고,
불변조건 8 의 정의역은 아니지만 형태는 같다.

---

## 5. 로컬 표면

`-L` 은 **로컬에 듣는 포트**를 만든다. 그것이 이 기능의 실제 위험면이다.

- **항상 `127.0.0.1` 에만 바인드한다.** `0.0.0.0` 은 옵션으로도 두지 않는다 —
  운영자 기계의 터널이 사내망에 열리는 것이 이 기능의 최악 사고다.
  (실측: `127.0.0.1` 바인드는 그 인터페이스만 점유하므로 외부에 열리지 않는다.)
- **로컬 포트는 커널이 배정한다**(`listen(0)`). 모델이 고르게 하면 충돌 처리와 특권
  포트 판정이 새 표면이 된다.
- 바인드 주소는 **툴 인자에 없다.** 있으면 그 자체가 우회 경로다.

### 5-1. `localPort` 는 **모델에게 돌려주지 않는다** (라운드53)

초판은 `ssh_tunnel_open` 이 `localPort` 를 반환하게 했다. **그것이 §2-1 의 집행선을
통째로 무너뜨린다** — MCP 클라이언트는 **같은 기계**에서 돌고, 모델이 로컬 명령을 쓸 수
있는 구성이 흔하다. 포트 번호를 손에 쥐면 모델이 `127.0.0.1:<port>` 에 직접 붙어
**프로토콜 세션을 그대로 읽는다.** "툴이 페이로드를 반환하지 않는다" 가 무의미해진다.

    모델에게       tunnelId · hostId · remoteHost · remotePort · expiresAt
    운영자에게     localPort (stderr)

모델이 터널을 **닫는 데 필요한 것은 `tunnelId` 뿐**이고, 터널을 **쓰는 것은 사람**이다
(GOVERNANCE §5). 그러므로 포트는 사람 표면에만 둔다.

⚠ **이것은 봉인이 아니라 마찰이다.** 로컬 셸을 가진 모델은 `127.0.0.1` 을 훑어 포트를
찾을 수 있다. 그래도 **우리가 손에 쥐여 주지는 않는다.** 이 저장소의 서술 규칙대로
과장하지 않고 적는다.

---

## 6. 툴 표면

| 툴 | 반환 |
|---|---|
| `ssh_tunnel_open` | `{tunnelId, hostId, remoteHost, remotePort, expiresAt}` — **`localPort` 없음**(§5-1) |
| `ssh_tunnel_close` | `{tunnelId, closed}` — 바이트 합계는 감사의 `tunnel.close` 에만 있다. 그 기록에 실패했으면 `auditIncomplete` 가 붙는다 |
| `ssh_tunnel_list` | 살아 있는 터널의 `{tunnelId, hostId, expiresAt}` (역시 `localPort` 없음) |

**어느 것도 페이로드 바이트를 반환하지 않는다.** 이것이 §2-1 이 만든 유일한 집행선이고,
§5-1 이 그 선을 **포트 번호까지** 넓힌다.

### 6-1. 터널 툴은 **자기 `PolicyMeta` 모드**를 갖는다 (라운드53 · CRITICAL)

`PolicyMeta`(`tool-types.ts`)는 **폐쇄 유니온**이고 착수 때는 `pipeline | local-only` 였다.
`pipeline` 의 `extract` 는 `Intent`(exec|shell)만 돌려주므로 터널이 들어갈 자리가 없고,
`local-only` 핸들러는 **인자를 무시하고** 호스트 목록만 반환한다.

**가장 싼 착지는 `registerAll` 에 이름 분기를 넣는 것이고, 그것이 정확히 레퍼런스가
비게이트 RCE 를 만든 형태다** — `tool-types.ts` 주석이 그 사고를 적어 두고 있다.

그래서 **`tunnel` 모드를 만들었다.** 그 모드의 `open` 은 승인 · 감사 · 동결 dst 를
전부 거치고, 새 모드를 더하면 등록기의 `never` 가 깨져 컴파일이 막힌다 —
그 마찰이 이 유니온의 존재 이유다.

### 6-2. `-R`(`forwardIn`)은 만들지 않는다

원격이 **운영자 기계로 들어오는** 방향이다. 라운드52가 공격했으나 이 판정은 무너지지
않았다. `openssh_forwardInStreamLocal` 도 같다.

### 6-3. 유닉스 소켓 포워딩은 범위 밖 (소유자 결정)

측정상 `allowstreamlocalforwarding yes` 이고 ssh2 에 API 가 있지만, 밝혀진 용도가 전부
TCP 라 표면을 더 열 근거가 없다. **스펙에 "열지 않는다" 를 명시하는 것이 이 절의 목적**이다 —
적어 두지 않으면 다음 사람이 "왜 빠졌지" 로 읽고 채운다.

---

## 7. 감사 — 수명주기이지 실행이 아니다

**`AuditEvent`(`audit/chain.ts`)에 터널 이벤트가 따로 있다** — `begin` 을 빈 `argvCanonical`·가짜 `wireHash` 로 채워 재사용하면 타입은
통과하고 exec 테스트도 초록이지만 **증적이 가짜 exec 를 말한다.**

```
tunnel.open   { hostId, remoteHost, remotePort, grant, tunnelId }     ← grant 는 이번 한 번인가, 어느 창인가
tunnel.bound  { tunnelId, localPort }                       ← 별도 이벤트
tunnel.close  { tunnelId, bytesUp, bytesDown, durationMs, reason?, incomplete? }
```

셋 다 `tenantId` 와 `principalId` 를 같이 싣는다.

**`localPort` 가 `open` 에 없는 이유는 순서다**(라운드53 A4). `open` 이 그것을 요구하면
`listen → append → forwardOut` 이 되고, **append 가 실패하는 시점에 리스너가 이미 묶여
있다** — 안 닫으면 **감사 없는 로컬 포트**가 남는다. 그래서 배정된 포트는 후속
`tunnel.bound` 가 갖고, 순서는 이렇게 고정한다:

    append(tunnel.open) → 실패하면 여기서 끝 (forwardOut 도 listen 도 없다)
    → listen(0,'127.0.0.1') → append(tunnel.bound) → 실패하면 **리스너를 destroy** 하고 끝
    → 이후 연결마다 forwardOut

- **`open` 은 `audit.begin` 과 같은 fail-closed 다** — append 실패면 아무것도 열지 않는다.
  **이것은 이제 헌법이다**(불변조건 1 · 2026-09-11 소유자 결정) — §7 의 판단이 아니다.
  새 이벤트 타입은 `pipeline.ts` 의 begin 게이트를 **상속하지 않으므로** 배선이 따로 있고
  (`tunnel/open.ts`), 그것이 빠져도 exec 테스트는 전부 초록이다(B-114).
  ⚠ `securityEvent` 의 베스트에포트 try/catch 를 **복사하면 안 된다** — 그것은 흔적용이고 이것은 게이트다.
- **크래시는 `incomplete` 로 표시되지 않는다.** 프로세스가 죽으면 close 경로를 안 타므로
  플래그를 세울 주체가 없다 — 남는 것은 **open-only** 이고, 그것이 정직한 서술이다.
  초판이 "실패해도 `incomplete` 를 남긴다" 라고 적은 것은 **close 가 불리는 경우**에만 참이다.
- **이것을 실행 감사라고 부르지 않는다.** 터널이 떠 있는 동안 합계는 아직 오지 않은
  값이다. 정직한 이름은 **수명주기 합계**다.

---

## 8. 실패 경로

| 상황 | 처리 |
|---|---|
| `AllowTcpForwarding no` | **흔하다** — alpine 배포 기본값이다(`sshd_config:92`, 실측). ssh2 가 주는 문구는 `Channel open failure: open failed` 뿐이라 **운영자에게 정보가 0** 이다. 문구가 아니라 채널 거절의 **이유 번호**로 갈라 `AllowTcpForwarding` 를 지목한다(`tunnel/open.ts` 의 `tunnelChannelHint`) |
| 미등재 자원 | DENY. 승인 화면을 띄우지 않는다(천장이므로 물어도 소용없다) |
| grant 만료 | 다음 open 은 다시 묻는다. 살아 있는 터널 처리는 **§8-1** |
| 등재됐는데 승인자 부재·타임아웃 | **DENY**(불변조건 3). 미등재(천장)와 구별해 다른 코드로 낸다 |
| 호스트키 불일치 | 기존 verifier 그대로 — 하드 실패(불변조건 2) |

### 8-1. 만료는 **GrantStore 가 못 한다** (라운드53 A2)

초판은 "grant 가 만료되면 열려 있던 터널을 닫는다" 고 적었다. **`GrantStore` 로는
구현 불가능하다** — `find()` 는 **조회될 때만** 만료분을 맵에서 지우고 타이머도 콜백도
없다. 아무도 조회하지 않으면 만료는 아무 일도 일으키지 않는다.

그러므로 **터널 레지스트리가 grant 와 따로 있다**(`tunnel/registry.ts`). 만료 시 닫는 주체는
그 레지스트리다 — 터널마다 타이머를 두지 않고 부팅이 건 하나가 `sweep()` 을 부른다.

⚠ 그리고 **살아 있는 터널을 끊는 것은 새 손실 경로다.** 승인된 psql/JDBC 세션이 RST 로
죽고, 드레인이나 반쯤 닫힘은 없다. 같은 질문이 **설정 강화**에도 있다 — `allowOpen` 을
좁히거나 `policyEpoch` 가 바뀌어도 그것은 **다음 `find` 만** 무효화하므로 레지스트리가 없으면
이미 열린 터널은 남는다. 그러면 `allowOpen` 의 "천장" 은 **아직 안 열린 것에만** 천장이다.

**✅ 소유자 결정(2026-09-11): 유예 후 끊는다.**

    만료 · allowOpen 강화 · policyEpoch 변경
      → 운영자에게 경고(stderr) → 짧은 유예 → 닫는다 → tunnel.close 기록

즉시 끊지 않는 이유는 **진행 중인 트랜잭션이 끝날 틈**을 주기 위해서다. 두지 않는 이유는
그러면 `allowOpen` 의 천장이 **아직 안 열린 것에만** 천장이 되기 때문이다 — 설정을 조인
운영자의 의도가 살아 있는 터널에 닿지 않는다.

지금 이 길을 타는 것은 **만료뿐이다.** 설정 리로드가 없어 조인 설정은 재시작으로만 들어오고, 재시작은
아래의 종료로 터널을 전부 닫는다. 리로드가 생기면 `registry.revoke` 를 불러야 한다([B-115]).

유예 길이는 **상수가 아니라 설정**으로 둔다(기본값은 짧게). 값을 문서에 박으면
[B-105] 클래스(미검증 상수가 문서를 건너오며 사실이 됨)를 반복한다.

닫힘은 **정상 경로**이므로 `tunnel.close` 레코드가 남는다 — 크래시의 open-only 와 구별된다.

서버가 끝날 때도 같다. 클라이언트가 떠나거나(전송이 닫힘) 종료 신호가 오면 **유예 없이** 전부 닫고 사유 `shutdown` 으로 적는다 —
닫을 사람이 떠난 자원이라 기다릴 까닭이 없다.

---

## 9. 착수 게이트 — 이 **셋** 없이는 착지하지 않는다

라운드52 A5 가 둘을 지목했고, **라운드53 이 셋째를 찾았다.**

1. **exec grant 가 터널 open 을 타지 못한다** — web1 에 exec 세션을 민트한 뒤
   터널 범위로 `find()` 하면 `undefined` 인가. 그리고 **튜플 없이 민트한 터널 grant 가
   그 호스트의 모든 포트에 매칭되면 빨강**인가.
   ⚠ 타입만으로는 부족하다 — 그 케이스는 컴파일이 안 돼 테스트가 사라진다.
   **런타임에 불완전 scope 를 만들어**(캐스트) 거는 것이 이 게이트의 요점이다.

2. **dst 가 동결 튜플에서 온다** — 등재된 `(db1, 127.0.0.1, 5432)` 에 대해 툴 인자가
   `10.0.0.5` 를 밀어 넣었을 때 **`forwardOut` 에 실제로 넘어간 값**이 설정값인가.

   > ⚠ **초판이 "4번째 인자" 라고 적었다. 틀렸다.**
   > `forwardOut(srcIP, srcPort, dstIP, dstPort, cb)`(`ssh2/lib/client.js:1398`) —
   > **`dstIP` 는 3번째, `dstPort` 가 4번째**다. 4번째만 보는 스파이는 설정 포트(5432)를
   > 보고 **항상 초록**이고, **이미 재현된 피벗이 게이트를 통과해 착지한다.**
   > 라운드52의 문장을 내가 두 문서에 그대로 복사해 생긴 오프바이원이고,
   > **게이트가 이웃 인자를 검사하는** 이 저장소의 대표적 실패 형태다.

   그러므로 단언은 **3번째 = `remoteHost`, 4번째 = `remotePort`, 둘 다 `allowOpen` 의
   동결 값**이다. "`forwardOut` 이 불렸다" 만 보는 목은 못 잡는다.

3. **터널 툴이 등록기 게이트를 탄다** (라운드53 A5 · 신규) — 앞의 둘은 **코어 게이트**라,
   `ssh_tunnel_open` 을 `local-only` 로 등록하거나 `registerAll` 에 이름 분기를 넣으면
   `grant.find` 와 `forwardOut` 스파이에 **한 번도 안 닿는다.** 둘 다 초록인 채로
   무승인·무감사 open 이 착지한다.
   단언: 터널 툴의 `policy.mode` 가 **새 모드**이고, 그 핸들러가 ① 승인을 타고
   ② `append(tunnel.open)` **뒤에** `forwardOut` 을 부르며 ③ listen 주소가 `127.0.0.1`
   인가(`0.0.0.0` 금지).

## 10. 이 설계가 **막지 못하는 것**

정직하게 적는다 — 적지 않으면 다음 사람이 막힌다고 믿는다.

- **터널 안에서 무슨 일이 일어나는지 모른다.** psql 로 `DROP TABLE` 을 해도 감사에는
  바이트 수만 남는다. 그것이 이 기능의 본질이고, 그래서 `allowOpen` 이 좁아야 한다.
- **로컬 포트에 붙는 것이 누구인지 모른다.** `127.0.0.1` 바인드가 기계 밖은 막지만
  같은 기계의 다른 프로세스는 막지 않는다 — **모델 자신을 포함한다.** §5-1 이 포트를
  안 돌려주는 것은 마찰이지 봉인이 아니다.
- **exec 의 승인 화면을 재사용하면 안 된다.** `elicit.ts` 는 세션을 고르면 allowlist 밖
  **exec** 을 다시 묻지 않는다고 적는다. 터널이 이 화면을 그대로 쓰면 **사람은 exec 세션을 준 줄 알고 터널 창을 준다** — 라운드48(화면 ≠ 실제)과 같은
  클래스다. 터널 화면(`tunnel-elicit.ts`)은 **자원 튜플을 화면에 박고** exec 세션 문장을 쓰지 않는다.
- **원격이 dst 를 어떻게 해석하는지 모른다.** 우리는 설정의 문자열을 그대로 넘길 뿐이고,
  DNS 가 바뀌면 같은 문자열이 다른 곳을 가리킬 수 있다. `remoteHost` 에 IP 를 쓰는 것이
  더 강하지만 강제하지는 않는다 — 강제하면 정당한 내부 이름 사용을 막는다.
