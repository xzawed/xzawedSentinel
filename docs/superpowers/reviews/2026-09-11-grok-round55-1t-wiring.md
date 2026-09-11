# 라운드55 — 1-T 배선 사전 검증 (능력이 열리는 지점)

- **대상**: 터널 핸들러 배선 — `resolve` → 승인 → grant → `openTunnel` → 레지스트리
- **수단**: `grok_build_delegate` · `sandbox: read-only` · `grok-4.6` · 세션 `01a090a0`
- **시점**: 구현 **전**. 이 배선이 1-T 의 능력을 실제로 연다
- **묻는 것**: 순서가 옳은가 · 부품이 다 있는데 이음매에서 무엇이 새는가

**판정: `FIX-FIRST`.** CRITICAL 둘을 찾았고 **둘 다 재현했다.** 내 배선 계획대로
갔으면 **게이트 1·2·3 이 전부 초록인 채로** 불변조건 2 가 뚫리고 B-115 가 연극이 됐다.

## 발견

### R55-A1 · **호스트키 검증 경로가 없다** · CRITICAL · conf 93 — 재현됨

내 계획은 `openTunnel` 에 `client` 를 넘긴다고만 적고 **그것이 어디서 오는지, 호스트키가
검증된 것인지 말하지 않았다.** 실물을 보면 구멍이 명확하다:

`ForwardingClient` 표면에 **`forwardOut` 하나뿐**이다(`open.ts:15-17`) — `connect` 도
`hostVerifier` 도 없다. 그리고 ssh2 는 **`hostVerifier` 가 없으면 호스트키를 무조건
수락한다**(`node_modules/ssh2/lib/protocol/kex.js:1194-1196`, 직접 확인):

    if (this._protocol._hostVerifier === undefined) {
      ret = true;
      … 'Host accepted by default (no verification)'
    }

exec 은 이 구멍이 없다 — `createSsh2Adapter` 가 **연결마다** `makeHostVerifier` 를 붙인다
(`exec.ts:189-243`). 터널에는 그 자리가 아예 없었다.

**게이트 1·2·3 은 전부 정의역 밖이다.** 게이트 1 은 HMAC 키잉, 게이트 2 는 `forwardOut`
인자, 게이트 3 은 `policy.mode` 를 본다 — **연결 경로를 보는 게이트가 하나도 없다.**
즉 미검증 호스트로 연 터널이 **셋 다 초록으로** 착지한다.

그리고 exec 대비 빠진 분기들도 지적받았다(수용): 승인자 부재 → `APPROVAL_UNAVAILABLE`
(`pipeline.ts:295-301`) · `Approver.request` reject 의 `fail()` · await 뒤 epoch 재확인 ·
`abort` 확인. 계획에 **하나도 없었다.**

### R55-A4 · **`sweep()` 호출자가 없다 — B-115 가 연극이 된다** · CRITICAL · conf 94 — 재현됨

`registry.ts:21-22` 주석이 스스로 적는다: *"호출자가 주기적으로 부른다."*
그런데 실측:

    src 전체의 .sweep() 호출   0건
    테스트의 .sweep() 호출     10건

**내 레지스트리 테스트가 `sweep()` 을 직접 부른다.** 그래서 배선이 `add` 만 하고 아무도
sweep 을 안 걸어도 **10건이 전부 초록**이다 — 테스트가 구조적으로 그 사실을 탐지할 수 없다.

그러면 승인 창이 끝난 뒤에도 포워딩이 **프로세스 안에서 계속된다.** 크래시(리스너 사망 +
open-only)보다 **나쁘다** — 살아 있는데 아무도 안 닫는다. B-115 의 "유예 후 끊기" 가
통째로 연극이 된다.

곁가지로 지적받은 것: `openTunnel` 성공 뒤 `registry.add` 가 던지면 **레지스트리 밖
리스너**가 남아 sweep 이 영원히 못 닫는다.

### R55-A2 · `allowOpen` 이 어느 epoch 에도 없다 · HIGH · conf 92 — 재현됨

직접 쟀다 — `allowOpen.remoteHost` 를 `127.0.0.1` → `10.0.0.5` 로 바꿨을 때:

    policyEpoch    같다
    inventoryEpoch 같다
    epochOf(tunnels) 만 다르다

`policyEpoch = epochOf(cfg.policy)`(`engine.ts`) · `inventoryEpoch = epochOf(cfg.hosts)`
(`file-inventory.ts:89`) 뿐이다. 즉 **`allowOpen` 을 조여도 기존 grant 가 무효화되지 않는다.**

`grant.ts:55-56` 주석은 그 두 epoch 가 "설정을 리로드해 allowlist 를 조였는데 창이 안
닫히면 조인 의미가 없다" 를 막는다고 적는데, **터널 천장에는 그 문장이 참이 아니다.**

새 open 은 내 계획이 `resolve` 를 `find` 보다 **앞에** 두므로 살아난다(`TUNNEL_NOT_ALLOWED`).
그러나 그것은 **순서에만 기댄 안전**이다 — 누가 "승인 캐시 최적화" 로 `find` 를 앞으로
옮기는 순간 조인 allowOpen 이 grant 로 뚫린다.

### R55-A3 · `localPort` 는 **한 번의 spread** 거리에 있다 · HIGH · conf 90 — 수용

`openTunnel` 은 `{tunnelId, localPort, server}` 를 핸들러에 돌려준다(`open.ts:117`).
핸들러가 `return { ...opened, … }` 한 줄이면 **라운드53의 CRITICAL 이 그대로 착지한다.**

게이트 3 저자(나)가 이미 적어 뒀다 — `outputSchema` 단언은 공허하고 **핸들러 반환에서
잠가야 한다**(`tunnel-tool.test.ts:44-50`). 그 단언을 Task 7 로 미뤘고, **여기가 그 자리**다.

그리고 내 계획의 `tunnelId = randomBytes` 는 **인자가 없다.** 직접 확인:

    randomBytes() → 던진다: The "size" argument must be of type number

grant 는 12바이트다(`grant.ts:72`). 같은 자리로 맞춰야 `ssh_tunnel_list` 가 준 id 로
`ssh_tunnel_close` 가 남의 터널을 끊는 일이 안 생긴다.

`registry.list()` 는 필터가 없고 `closeNow` 는 principal 을 안 본다. **A단계는
`localPrincipal` 하나라 지금은 안 열리지만**, 전송이 늘어나는 날 교차 세션 절단이 된다.

### R55-A5 · 게이트 셋 아래 초록으로 착지할 결함 둘 · HIGH · conf 91 — 수용

1. **터널 `Client.connect` 에 `hostVerifier` 를 안 붙인다.** 게이트 셋 전부 정의역 밖.
   `tunnel-open.test.ts` 의 `fakeClient` 는 `forwardOut` 만 모은다.
   잡을 시험: 미등록 호스트키로 open → `HOST_KEY_UNKNOWN`, **listen·forwardOut 0회.**
2. **`sweep()` 을 스케줄하지 않는다.** 레지스트리 테스트가 호출을 대행하므로 배선이
   `add` 만 해도 전부 초록.
   잡을 시험: 핸들러로 연 뒤 **테스트가 `sweep()` 을 부르지 않고** 시계만 넘긴다 →
   리스너가 닫히고 `tunnel.close` 가 남는가.

근접 3순위: `session:false` 인데 타입 맞추려 **항상 `mint`** → 두 번째 open 이 elicit
없이 통과. `localPort` 가 핸들러 JSON 에 있음.

## 무너지지 않은 것

- `resolveAllowedResource` 를 elicit **앞**에 둔 것(천장이므로 물어도 소용없다).
- scope 에 **동결 튜플**을 넣는 것 · `sourceKind:'tunnel'`.
- 계획 반환에서 `localPort` 를 뺀 것(다만 spread 한 줄이면 무너진다 — A3).
- 게이트 1·2·3 이 잠근 코어 — 이 라운드는 **이음매만** 공격했다.
- Grok 이 저장소에 쓰지 않았다(`filesChanged: []`) — 라운드53·54에 이어 셋째.

## 반영 — **배선 전에 요구사항으로 못 박는다**

| ID | 조치 |
|---|---|
| R55-A1 | 배선에 **호스트키 검증된 연결**을 명시. exec 와 **같은 verifier**. `client` 를 자유 주입으로 두지 않는다 |
| R55-A1b | 승인자 부재·reject·abort·epoch 재확인을 **exec `fail()` 선례**에 맞춘다 |
| R55-A4 | 부팅이 `sweep` 호출자를 건다. **테스트가 sweep 을 부르지 않는** 시험을 따로 둔다 |
| R55-A4b | `registry.add` 실패 시 리스너를 닫는다 |
| R55-A2 | → **B-118** `allowOpen` 세대를 grant scope 에 넣는다 |
| R55-A3 | 핸들러 반환에 `localPort`·`server` 가 없음을 잠근다. `tunnelId` 길이 명시 |
| R55-A3b | → **B-119** `list`/`close` 의 principal·tenant 한정 |

## 판정

    WIRING VERDICT: FIX-FIRST — 호스트키 검증된 client 경로와 sweep() 호출자가 없어
    게이트 1/2/3 이 초록인 채로 불변조건 2 와 B-115 가 열린다

**배선 코드를 쓰지 않았다.** 이 라운드의 산출물은 요구사항 일곱과 신규 백로그 둘이다.
