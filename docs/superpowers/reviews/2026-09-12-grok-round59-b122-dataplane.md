# 라운드59 — 터널 데이터 평면의 못 물어 본 축 둘 (B-122)

- **대상**: `packages/core/src/tunnel/open.ts` 의 바이트 계수와 연결 수명 (약 150줄)
- **수단**: `grok_build_delegate` · `sandbox: read-only` · `effort: high` · 세션 `01a0915d`
- **시점**: 배선 착지 후. 라운드57의 첫 위임이 900초에 죽어 축을 mutant 하나로 줄였고,
  그때 못 문 것이 이 둘이다
- **묻는 것**: 역압·문자열 청크에서 `bytes()` 가 거짓말하는가 ·
  `127.0.0.1` 에서 무엇이 먼저 무너지는가(**수치로**)

**판정: `UNSOUND — close-race orphans channels and lies on bytes`.** 이번엔 앞의 두
라운드와 **다르다** — 오라클 공백이 아니라 **실제 결함 둘**이고, 구현을 고쳤다.

## 발견

Grok 이 `os.tmpdir()` 에 프로브를 써서 돌렸고, 나는 그 둘을 **저장소 테스트로 재현**했다
(그것이 이 라운드의 반영이기도 하다).

### F1 · **고아 채널** · HIGH · conf 90 — 재현됨

소켓이 `forwardOut` 콜백보다 **먼저** 죽는 창이다.

    socket.on('close') → live.delete(pair)      ← 이때 pair.channel 은 아직 없다
    (뒤늦게) forwardOut cb → closed 만 보고 채널을 잇는다
    close() → cutAll() 이 그 짝을 **영영 못 본다**

Grok 실측: 로컬 RST 30건 뒤 ssh2 모양 Duplex 30개를 전달하니 `aliveAfterTunnelClose: 30`.
ssh2 채널은 `allowHalfOpen` 이라 **EOF 만으로 닫히지 않으므로**(Channel.js 기본값)
원격 세션이 그대로 산다.

**고침**: 콜백에서 `closed || socket.destroyed` 를 본다.

### F2 · **증적이 전달되지 않은 바이트를 센다** · HIGH · conf 90 — 재현됨

`up` 을 소켓의 `'data'` 에서 세면 그것은 *"우리가 읽었다"* 이지 *"원격에 갔다"* 가 아니다.
Grok 실측(ssh2 `Channel._write` 가 닫힌 채널에서 아무것도 안 보내는 모양을 재현):

    up: 16384   sent: 0   dropped: 16384   auditMinusActuallySent: 16384

**터널은 명령이 없어 바이트 수가 유일한 증적이다**(설계 §2-1). 그 수가 부풀려지면
증적이 거짓말을 한다 — 다른 필드가 받쳐 주지 않으므로 조용히 넘어간다.

**고침**: 상행을 `pipe` 대신 직접 편다. `write` 의 **완료 콜백**에서 센다 — 채널이
받아들이지 않은 바이트는 영영 세어지지 않는다. 역압(`pause`/`drain`)과 EOF 전파는
`pipe` 가 해 주던 일이라 **직접 떠맡았다**. 하행은 `pipe` 로 둔다 — 우리가 **받은**
바이트는 이미 건너온 것이라 `'data'` 계수가 정확하다.

⚠ **그 둘이 처음엔 오라클 없이 착지했다.** mutation 에서 `socket.on('end')` 제거와
`drain` 미청취가 **살아남았다** — 새 동작을 넣으면서 그것을 지운 mutant 를 안 본 것이다.
셋(EOF · drain · `pause`)을 단언으로 메웠다.

### F3 · **로컬에서 무한히 accept 한다** · MEDIUM · conf 95 — 실측, **미반영**

Grok 수치:

    storm500      500/500 연결 · TCPSocketWrap 1000 · RSS 64.8→66.7MB
    tight loop    232 연결 · 68 ECONNREFUSED      (먼저 무너지는 것은 **listen 백로그**)
    probe3        첫 ECONNREFUSED 가 297번째
    실패 경로     200 연결 → warn 200회 (1:1)
    정리 뒤       channelsAlive 0 · clientClose 0  ← **누수는 없다**

즉 **누수가 아니라 상한 부재**다. 처방(동시 연결 상한)은 **값이 필요한 결정**이고,
그 값을 코드에 박으면 B-105 클래스를 반복한다 — 설정에서 와야 한다. **소유자 결정
사항으로 [B-123] 에 등재한다.** `warn` 이 실패와 1:1 인 것도 같은 항목이 갖는다.

## 무너지지 않은 것 — 실측으로

Grok 이 공격했으나 **깨지지 않은** 것들이고, 여기가 이 라운드에서 가장 유용한 절이다:

- **콜백 이전에 온 데이터는 잃지 않는다** — 64KiB 를 250ms 지연시켜도
  `bytesUp === echoSeen === 65536`.
- **역압 아래서 계수가 정확하다** — 멈춘 동안 1024, 재개 뒤 `65536 === 65536`.
- **`setEncoding('utf8')` 은 이 경로에 없다.** 이진 `[ff fe 00 61]` 이 Buffer 로 와서
  `up === 4` 다(문자열로 오면 `lenOf` 가 8 을 보고했을 것이다 — 그 경로가 없다는 것이
  실측 결론이다).
- **`close()` 뒤에는 안 센다** — 512KiB 를 퍼부어도 `up` 이 1 에서 멈췄다.
- **정상 종료는 `live` 를 비운다**(500→0) 그리고 `client.off('close')` 도(14→0).
- 공유 client 의 `MaxListenersExceededWarning` 은 11번째 **터널**에서 나는데,
  **터널당 한 연결**이므로 제품 경로가 아니다.

Grok 이 저장소에 쓰지 않았다(`filesChanged: []`) — 일곱째 연속.

## 반영

| ID | 조치 |
|---|---|
| F1 | 콜백에서 `socket.destroyed` 확인 · 테스트 `소켓이 먼저 죽으면 뒤늦게 온 채널도 끊는다` |
| F2 | 상행을 직접 펴고 **write 완료 콜백**에서 계수 · 테스트 셋(미전달 · 오탐 가드 · 다중 청크) |
| F2 부수 | EOF 전파 · `drain` 복구 · `pause` — mutation 에서 살아남아 단언으로 메웠다 |
| F3 | **미반영.** 상한 값은 소유자 결정 → [B-123] |

mutation 재측정: F1 · F2 · EOF · drain · pause **5/5 사멸**.
`npm run check` 초록(1340) · 실 sshd 왕복 4건 초록.

## 판정

    VERDICT: UNSOUND — close-race orphans channels and lies on bytes   (Grok, 반영 전)
    → 반영 후: F1·F2 해소. F3 은 결정 대기로 열어 둔다.

**앞의 두 라운드와 성격이 달랐다.** 57·58 은 "구현은 옳고 오라클이 없다" 였는데 이번엔
**실제 결함**이 나왔다. 차이는 축이다 — 그 둘은 게이트가 이미 보던 자리를 더 깊이 팠고,
이번엔 **아무 게이트도 안 보던 축**(역압·수명 경합)을 처음 열었다.
