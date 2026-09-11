# 라운드56 — 1-T 배선 수정안 엄격 검증 (실측 기반)

- **대상**: 라운드55가 요구한 수정안 — 호스트키 검증 연결 · `sweep` 호출자 · 반환 잠금
- **수단**: `grok_build_delegate` · `sandbox: read-only` · `grok-4.6` · 세션 `01a090ce`
- **시점**: 구현 **전**. 라운드55 발견을 **실물로 증명한 뒤** 수정안을 공격했다
- **묻는 것**: 내 수정안이 충분한가 · 실측이 덮지 못한 자리가 어디인가

**판정: `INSUFFICIENT`.** 그리고 이 라운드는 계획이 아니라 **이미 착지한 코드에서
결함을 찾았다** — 게이트 2 가 초록인 채로 **바이트를 하나도 안 나르는 터널**이 통과한다.

## 먼저 — 라운드55의 CRITICAL 둘을 실물로 증명했다

코드 읽기가 아니라 **실 sshd + 실 SSH 왕복**이다. 신뢰 저장소는 비어 있고 그 서버의
호스트키는 등록된 적이 없다:

    [1] hostVerifier 없음                 → ★ 터널이 열렸다 ("SSH-2.0-OpenSSH_10.3")
    [2] verifier 가 false                 → 거부: Host denied (verification failed)
    [A] 빈 저장소 + 제품 makeHostVerifier  → 거부: Host denied
        outcome = {"kind":"unknown","keyType":"ssh-ed25519","fingerprint":"SHA256:oqU0dg…"}
    [B] 그 키를 등록한 뒤 + 제품 verifier   → ★ 터널이 열렸다      (오탐 가드)

**불변조건 2 는 실제로 우회 가능했고, 제품의 `makeHostVerifier` 가 정확히 그것을 막는다.**

`sweep` 쪽도 열거로 확정:

    mcp-server 의 createTunnelRegistry/TunnelRegistry   0건  (부팅이 레지스트리를 모른다)
    터널 경로의 setInterval/setTimeout                  0건
    .sweep() 호출                                        src 0건 · test 10건

## 발견

### R56-A3 · **착지한 `openTunnel` 이 바이트를 안 나른다** · HIGH · conf 94 — 재현됨

가장 아픈 발견이다. Task 4 에 착지한 코드다:

    server.onConnection(() => {
      deps.client.forwardOut('127.0.0.1', 0, frozen.remoteHost, frozen.remotePort)
    })

둘이 틀렸다:

1. **들어온 소켓을 버린다.** `onConnection` 의 인자를 안 받는다 — 채널을 열어 놓고
   **아무것과도 잇지 않는다.** 로컬에 붙은 클라이언트의 바이트가 갈 곳이 없다.
2. **`forwardOut` 에 콜백이 없다.** ssh2 는 그때 `cb = noop` 으로 바꾼다
   (`client.js:1411-1412`, 확인) — 채널을 못 열어도 **아무도 모른다.**

즉 이 터널은 **열리는 데 성공하고 바이트를 하나도 안 나른다.** 그리고 **게이트 2 는
초록이다** — 그 테스트는 `forwardOut` 에 넘어간 **인자만** 보기 때문이다
(`tunnel-open.test.ts` 의 `fakeClient` 는 콜백을 무시한다).

**이 저장소가 반복해서 경계하는 형태 그대로다** — 호출이 일어났다는 것과 그것이
동작한다는 것은 다르다. 내 게이트 2 는 앞만 보고 있었다.

후속 오류의 소유자도 없다: 핸들러가 반환한 뒤에도 연결은 계속 오는데, 그때의
`forwardOut` 실패(`AllowTcpForwarding` 가 꺼짐 · 원격 거부 · 채널 고갈)는 noop 으로 간다.
SSH 가 죽으면 `forwardOut` 은 `Not connected` 를 **던지고**(`client.js:1399-1400`)
`open.ts` 는 `close`/`error` 를 안 듣는다 — **리스너만 살아남는다.**

### R56-A1 · 내 수정안 #1 이 **문법적으로 불가능**하다 · HIGH · conf 91 — 재현됨

"`defaultBuildDeps` 에서 `makeHostVerifier` 로 커넥터를 만든다" 고 적었는데,

    export function makeHostVerifier(store, tenantId, host: HostConfig)

**`HostConfig` 를 요구한다.** 부팅 시점에는 어느 호스트인지 모른다 — 그래서 그 자리에서
만들 수 없다. exec 은 **연결마다** 만든다(`exec.ts:189`). 그리고 `host-verifier.ts:34-36`
이 적는다: *"verifier 는 연결 하나짜리다 — 하나를 여러 연결에 재사용하면 남의 결말을
읽는다."* 부팅 시 한 인스턴스를 만들면 그 사고를 되살린다.

**rekey 는 재검증을 부른다** — `kex.js:548` 이 `_hostVerified = false` 로 되돌린다(확인).
즉 긴 터널도 KEX 마다 다시 검증되지만, **실패하면 소켓만 죽고 리스너는 산다**(A3).
그리고 신뢰 저장소에서 항목을 지워도 **다음 KEX 까지는 안 죽는다** — 그 사실을 적어야 한다.

### R56-A2 · "부팅이 sweep 을 건다" 테스트가 **스파이 모양이면 공허하다** · HIGH · conf 93 — 수용

Grok 이 공허해지는 네 방식을 열거했고 전부 수용한다:

- `expect(setInterval).toHaveBeenCalled()` — 콜백이 `() => {}` 이거나 **다른 레지스트리**
  이거나 첫 발화 전에 `clearInterval` 돼도 초록
- `scheduleSweep(reg)` 를 유닛으로 부르면서 `main` 은 안 부름 — **지금 10건이 `sweep()` 을
  직접 부르는 것과 같은 클래스**
- 가짜 타이머로 `setInterval` 만 넘기고 `Date` 를 안 넘김 → `registry.now()` 가 실제
  시각이라 `now > expiresAtMs` 가 거짓, 리스너는 산다
- `boot.test.ts` 의 `buildDeps` 스텁이 레지스트리를 빼면 인터벌이 핸들러 맵에 안 묶임

> **`unref` 는 타이머가 산다는 증거가 아니다** — 프로세스가 끝날 수 있다는 증거일 뿐이다.
> "안 멈춘다" 는 sweep 을 증명하는 것의 **반대**다.

위조 불가한 최소 단언: **`main`/`registerAll` 을 구동**해 **등록된 핸들러로** 열고,
**`sweep()` 을 절대 부르지 않고**, **레지스트리가 쓰는 그 시계**를 `expiresAtMs + graceMs`
너머로 옮긴 뒤, **그 리스너가 닫히고 그 싱크에 그 `tunnelId` 의 `tunnel.close` 가 있는가.**

### R56-A4 · mint-before-open 은 **되돌릴 수 없다** · HIGH · conf 92 — 수용

exec 순서는 mint → abort → begin → execute 다(`pipeline.ts:390-517`). 실패해도 **grant 는
남고 `GrantStore` 에 revoke 가 없다**(`mint`/`find`/`use` 뿐).

exec 의 잔여는 "이 호스트에서 allowlist 밖 exec 을 해도 된다" 이고, 터널의 잔여는
**"바이트가 감사되지 않는다는 화면 없이 이 자원을 열어도 된다"** 다. 무게가 다르다.

구체적 경로: 첫 open 이 `HOST_KEY_UNKNOWN` 으로 실패(= 내가 실측한 [A]) → 운영자가
`trust add` → **두 번째 open 이 grant 를 타고 화면을 안 본다.**

그리고 `tunnel.open` 의 `grantId` 가 **필수 문자열**이라(`chain.ts:125`, `open.ts:35`)
구현자가 `session:false` 여도 **민트하게 떠밀린다.**

### R56-A5 · 게이트 셋 + 내 수정안 아래 초록으로 갈 결함 둘 · HIGH · conf 92 — 수용

1. **`session:false` 인데도 mint** — 필수 `grantId` 를 채우는 가장 싼 방법.
   잡을 단언: `once` 승인 뒤 `find(같은 scope)` 가 `undefined` 이고 **두 번째 open 이
   다시 elicit 을 부른다.**
2. **인터벌이 핸들러가 `add` 하지 않는 레지스트리를 쓴다** — `main` 이 두 번째
   `createTunnelRegistry` 를 만들면 스파이는 초록.
   잡을 단언: A2 의 최소 단언과 같다.

곁가지: 반환 잠금도 `JSON.stringify({tunnelId})` 만 보면 공허하다 — **MCP 결과 전체**
(`content[].text` 포함)를 직렬화해서 봐야 한다.

## 무너지지 않은 것

- `resolve` 를 elicit 앞에 둔 것 · scope 의 동결 튜플 · `sourceKind:'tunnel'`.
- 게이트 1·3 · `tunnelId` 엔트로피를 grant 와 맞추는 것.
- Grok 이 저장소에 쓰지 않았다(`filesChanged: []`) — 넷째 연속.

## 반영

| ID | 조치 |
|---|---|
| R56-A3 | → **B-120** 착지한 `openTunnel` 이 소켓을 안 잇는다. **게이트 2 가 그것을 못 본다** |
| R56-A1 | 커넥터는 **연결마다** `makeHostVerifier` 를 만든다. 부팅 인스턴스 금지 |
| R56-A1b | SSH 사망(rekey 실패·드롭) 시 **그 리스너를 닫는다**. 저장소 취소는 다음 KEX 까지 안 죽는다고 적는다 |
| R56-A2 | sweep 시험은 **`main` 구동 + 테스트가 sweep 을 안 부름 + 같은 시계**. 스파이 금지 |
| R56-A4 | → **B-121** `session:false` 는 민트하지 않는다 · 실패 시 grant 잔여 처리 |
| R56-A5 | 반환 잠금은 **MCP 결과 전체**를 직렬화해 본다 |

## 판정

    FIX VERDICT: INSUFFICIENT — verified-at-open 이 살아 있는 리스너를 소유하지 않고,
    mint-before-open 이 되돌릴 수 없으며, sweep 시험이 다른 레지스트리로 통과할 수 있다

**배선 코드를 쓰지 않았다.** 그리고 이 라운드는 **착지한 코드의 결함(B-120)** 을 찾았다 —
사전 라운드가 사후 역할까지 한 셈이고, 그것은 내 게이트 2 가 앞만 보고 있었다는 뜻이다.
