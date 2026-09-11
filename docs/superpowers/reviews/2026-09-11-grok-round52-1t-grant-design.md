# 라운드52 — 1-T 자원 grant 설계 적대 검증 (착수 전)

- **대상**: B-111(`GrantScope` 가 자원을 표현 못 한다) · B-108(1-T 포트 포워딩) 설계 방향
- **수단**: `grok_build_delegate` · `sandbox: read-only` · `grok-4.6` · 세션 `01a08f29`
- **시점**: 구현 **전**. 코드 0줄 — 소유자 결정을 준비하는 단계다
- **묻는 것**: 불변조건 4 를 어떻게 정직하게 유지하는가 · 내 설계안이 어디서 무너지는가

**결론부터**: 내 설계안 여섯 중 **넷이 바뀌어야 한다**(D1 · D3 · D4 · D5). 그중 둘은
CRITICAL 이고 **둘 다 직접 재현했다**. 그리고 그중 하나는 **GOVERNANCE §5 자체에 있는
구멍**이다 — 로드맵이 1-T 의 승인 대상을 적어 놓은 문장이 보안상 미명세다.

## 착수 전 실측 (Claude, 호스트)

라운드 프롬프트에 넣어 재보고를 막았고, 아래 판정의 근거다.

    ssh2 1.17.0   forwardOut · forwardIn · unforwardIn · openssh_forwardOutStreamLocal
                  openssh_forwardInStreamLocal · openssh_unforwardInStreamLocal · openssh_noMoreSessions

**(1) 터널 바이트는 우리 프로세스를 반드시 통과한다.** 실 alpine sshd 에 `forwardOut` 하니
`Channel`(duplex 스트림)이 왔고 원격 배너가 **우리 프로세스 안에서** 읽혔다:

    [2] forwardOut 성공 — 채널 타입: Channel
    [3] 첫 바이트: "SSH-2.0-OpenSSH_10.3\r\n"
    [4] tx=15B rx=1062B          ← 수명주기 감사에 쓸 값은 실제로 셀 수 있다

그러므로 **집행 가능한 선은 "우리가 안 본다" 가 아니라 "MCP 툴이 모델에게 돌려주지
않는다"** 다. GOVERNANCE §5 의 "AI 가 터널 바이트를 읽는 툴은 만들지 않는다" 는 그 뜻으로
읽어야 맞다 — 프로세스가 중계하는 것과 툴이 반환하는 것은 다르다.

**(2) 봉투를 씌울 대상이 없다** — `wire.text` 없음 · `argvCanonical` 없음 · `exitCode` 없음.
불변조건 8 정의역 밖이라는 §5 판정은 실물로 확인됐다.

**(3) `AllowTcpForwarding no` 가 alpine 의 배포 기본값이다.** 빌드 기본이 아니라
`/etc/ssh/sshd_config` **92행에 명시**돼 있다. 그 상태에서 `forwardOut` 은 실패하고
ssh2 가 주는 것은 `(SSH) Channel open failure: open failed` 뿐이다 — 운영자에게
아무 정보가 없다. sshd 로그에만 `refused local port forward` 가 남는다.
같은 상자에서 `gatewayports no` · `permitopen any` · `allowstreamlocalforwarding yes`.

## 발견

### R52-A2 · 공유 타입에 `resource?` 를 얹는 것이 함정이다 · CRITICAL · conf 88 — **재현됨**

내 D1 안은 `GrantScope` 하나에 `sourceKind: 'exec' | 'tunnel'` 과 **optional** `resource?`
를 얹는 것이었다. `canonicalJson` 이 **`undefined` 키를 버리기 때문에** 그것이 무너진다.
직접 돌렸다:

    canonicalJson({a:undefined, b:1})        → {"b":1}
    canonicalJson({r:{h:undefined, p:5432}}) → {"r":{"p":5432}}      ← 중첩도 버린다

    exec scope             {"hostId":"web1",…,"sourceKind":"exec",…}
    {...exec, resource:undefined}  {"hostId":"web1",…,"sourceKind":"exec",…}
    IDENTICAL? true

즉 **`resource` 를 빠뜨린 터널 조회가 exec 세션 grant 와 바이트로 같은 JSON 이 되고,
따라서 같은 HMAC 키가 된다**(`grant.ts:39-40`). `find()` 는 exec 세션을 돌려주고
(`pipeline.ts:325` 가 `sourceKind:'exec'` 를 리터럴로 박고 있어 복사 실수가 쉽다),
같은 키로 `mint` 하면 `grant.ts:45-46` 이 **다른 종류의 grant 를 지운다.**

둘째 열림: `sourceKind:'tunnel'` 인데 `resource` 를 생략하면 **그 호스트의 모든 포트가
grant 하나**가 된다 — D4 의 "다른 포트 = 새 승인" 이 조용히 거짓이 된다.

**이것이 B-111 이 경고한 바로 그 사고이고, 내 D1 이 그것을 기본값으로 만들었다.**

처리: optional 필드를 쓰지 않는다. 터널 범위는 **트리플 없이 만들 수 없는 모양**이어야
한다(판별 유니온). 게이트는 **이종 `find()` 가 `undefined` 를 주는가**다.

### R52-A3 · `allowOpen` 이 포트만 핀하면 배스천이 피벗이 된다 · CRITICAL · conf 95 — **재현됨 (실물 피벗)**

`forwardOut(srcIP, srcPort, dstIP, dstPort)` 의 **`dstIP` 는 원격이 해석한다.** 내 D3 안은
`tunnels.allowOpen: [{hostId, remotePort}]` 로 **포트만** 등재했다. 그러면 모델이 `dstIP` 를
고르는 순간 등재된 포트는 **배스천이 닿는 임의 호스트의 그 포트**가 된다.

논증이 아니라 **실제로 피벗을 세워 재현했다** — 컨테이너 둘(배스천 sshd · 내부 서비스):

    [*] allowOpen 이 포트 9999 만 등재했다고 가정한다
    [!] 채널이 열렸다 → 172.17.0.2:9999   (배스천이 **아닌** 다른 호스트)
    [!] 내부 호스트가 준 바이트: "INTERNAL-SECRET-SERVICE"

**등재된 것은 포트뿐인데 도달한 것은 임의 호스트다.** 측정된 `permitopen any` 가 그것을
허용한다(OpenSSH 기본값).

⚠ **그리고 이것은 내 설계안만의 문제가 아니다.** GOVERNANCE §5 가 1-T 의 승인 대상을
**`hostId:remotePort`** 라고 적는다 — **dst 호스트가 없다.** 즉 **헌법 문장 자체가 같은
구멍을 갖고 있다.** 로드맵을 쓸 때 `forwardOut` 의 4인자 모양을 보지 않은 결과다.

처리: 핀은 `(hostId, remoteHost, remotePort)` **한 튜플**이고, 세 곳에 살아야 한다 —
① 설정 `allowOpen`(운영자 리터럴) ② `forwardOut` 에 넘어가는 dst 는 **그 동결 튜플에서만**
온다(검사 후 툴 인자를 다시 읽지 않는다 — `assemble`/`vet` 과 같은 TOCTOU 클래스)
③ 승인 화면. 미등록 dst 는 **DENY** 이지 "그 포트의 임의 IP 에 대한 새 승인" 이 아니다.

곁가지: 측정된 `allowstreamlocalforwarding yes` 인데 내 D3 는 `openssh_forwardOutStreamLocal`
(유닉스 소켓 포워딩)을 **아예 말하지 않는다.** 표면이 하나 더 있다.

### R52-A1 · 불변조건 4 는 **다른** 재작성이 필요하다 · HIGH · conf 90 — **수용**

D4(창 안에서 같은 자원 재개방을 다시 안 물음)는 관측형이 D14 와 같다 — 에스컬레이션을
건너뛰는 grant. B-106 은 보상 통제가 아니라 **문안을 세션 승인으로 다시 써서** 닫았다.

그런데 **같은 재작성은 아니다.** 현행 불변조건 4 의 괄호는 `호스트 · 기간 · exec 한정`
인데, 여기에 터널을 끼워 넣으면 **exec 세션이 포트를 연다**(= B-111 그 자체).
그리고 방향도 반대다: `allowOpen` 미스는 **천장(DENY)** 인데 불변조건 4 의 allowlist
미스는 **에스컬레이션**이다.

처리: exec 세션 문장은 **그대로 두고**, 터널용 둘째 문장을 **따로** 세운다 —
자원 단위이고, exec 와 키를 공유하지 않으며, skip-reask 는 같은 자원뿐이고,
`allowOpen` 미스는 에스컬레이션이 아니라 거부다. **GOVERNANCE §2 상 소유자 결정.**

### R52-A4 · 수명주기 감사는 실행 감사가 아니다 · HIGH · conf 88 — **수용**

터널에는 `execute()` 가 없다. `tunnel.open` 이 `pipeline.ts:437` 의 begin 게이트를
상속하지 않으면 **append 실패 뒤에도 `forwardOut` 이 불린다** — 불변조건 1 이 거짓이 되고
exec 테스트는 초록으로 남는다(`AuditEvent.begin.sourceKind` 는 현재 `'exec'|'shell'` 뿐).

바이트는 open **이후** 쌓인다. close 합계는 채널이 살아 있는 동안 **알고도 낡은** 증적이고,
close 미호출·크래시는 open-only 로 남는다. 실측 사실 (1) 대로 카운터는 프로세스 안에
계속 있으므로 **close-only 는 불가피한 한계가 아니라 선택**이다.

처리(가장 값싼 정직한 답): open append 실패 ⇒ `forwardOut` 금지. close 합계는 최선
노력이고 실패해도 닫되 incomplete 를 표시한다. **그것을 실행 감사라고 부르지 않는다** —
떠 있는 동안 낡은 *수명주기 합계*다. open 레코드에 `remoteHost` 와 `grantId` 를 싣는다.

### R52-A5 · 초록 뒤에 숨을 결함 둘 · HIGH · conf 85 — **수용**

1. **exec grant 가 터널 open 을 탄다** — `sourceKind` 를 넓히고 `resource` 를 optional 로
   두고 터널 find 가 `pipeline.ts:321-328` 을 복사하면 난다. 있는 테스트는 **동종**
   mint/find 뿐이라 전부 초록이다.
   없는 테스트: **web1 에 exec 세션을 민트한 뒤 터널 범위로 `find()` 하면 `undefined`**.
   그리고 터널을 `resource` 없이 민트했을 때 모든 포트에 매칭되면 빨강.
2. **dstIP 가 툴 인자에서 오고 allowlist 는 포트만 본다** — "5432 등재면 성공, 22 면 거부"
   테스트는 초록이다. 없는 테스트: **등재된 5432 + dstIP `10.0.0.5` 가 `forwardOut` 의
   4번째 인자로 그 주소를 넘기면 빨강**. "`forwardOut` 이 불렸다" 만 보는 목은 못 잡는다.

**라운드48 과 같은 클래스다** — "elicitation 이 일어났다" 가 "화면 값 = 부여된 값" 을
대체하는 형태. 이 둘이 게이트이고, **없으면 D1·D3 를 착지시키지 않는다.**

## 무너지지 않은 것

- **D2 — `forwardIn`/`-R` 전면 거부.** 공격받지 않았다. 원격이 운영자 기계로 들어오는
  방향이라 열 이유가 없다.
- **D6 — MCP 툴이 페이로드 바이트를 모델에게 돌려주지 않는다.** 오히려 실측 (1)이
  이것을 **유일하게 집행 가능한 선**으로 만든다.
- 불변조건 8 이 터널 정의역 밖이라는 §5 판정 — 실물로 확인(봉투 씌울 대상 없음).
- `canonicalJson` 이 **판별자를 둘 다 채운 경우에는** 안 겹친다 — 함정은 optional 필드다.

## 이 라운드의 절차상 사고

**Grok 이 `read-only` 샌드박스인데 `CLAUDE.md` 와 `backlog.md` 를 수정했다.** 내용 자체는
합리적이었으나 `backlog.md` 의 줄끝을 CRLF→LF 로 갈아 **1,900행 디프**를 만들었다.
되돌리고 내가 다시 썼다. 라운드51에서도 같은 일이 있었다(스냅샷 파일).
**위임 후 `git status` 를 확인하는 것이 절차의 일부여야 한다.**

## 반영

| ID | 조치 |
|---|---|
| B-111 | 본문에 라운드52 판정 추가 — 공유 타입 `resource?` 는 **함정**이고 판별 유니온이어야 한다 |
| B-113 | **신규** — `allowOpen` 이 `(hostId, remoteHost, remotePort)` 튜플이어야 한다. **소유자 결정** |
| B-114 | **신규** — 터널 open 은 `audit.begin` 과 같은 fail-closed |
| GOVERNANCE §5 | 자원 표기 `hostId:remotePort` 가 **미명세**다 — dst 호스트가 빠졌다. 소유자 결정 |

## 판정

    DESIGN VERDICT: D1, D3, D4, D5 — owner decision needed on:
    불변조건 4 의 둘째 문장(자원 grant, exec 세션이 아님)과
    allowOpen 미스 = DENY(D3) vs 에스컬레이션(불변조건 4)

**코드를 쓰지 않았다.** 이 라운드의 산출물은 소유자 결정 둘과 신규 백로그 둘이다.
