# 운영자 가이드

이 문서는 **운영자**를 위한 것이다. 설계 근거는 [specs/](superpowers/specs/) 가, 작업 규칙은
[CLAUDE.md](../CLAUDE.md) 가 갖는다.

> **아직 npm 에 배포되지 않았다.** 저장소를 클론해 빌드해서 쓴다. 개발 중인 개인 프로젝트다.

---

## 1. 설치

```bash
git clone <repo> sentinel-ssh && cd sentinel-ssh
npm install --ignore-scripts   # --ignore-scripts 는 필수다 (공급망)
npm run typecheck              # tsc -b — dist 를 만든다
```

`npm run typecheck` 가 빌드를 겸한다. 이것을 돌리지 않으면 `packages/mcp-server/dist/cli.js`
가 없다.

---

## 2. 설정

기본 경로는 `~/.sentinel-ssh/config.json` 이고 `SENTINEL_SSH_CONFIG` 로 바꿀 수 있다.

[`examples/monitoring.config.json`](../examples/monitoring.config.json) 을 복사해 `hosts` 를
자기 것으로 바꾸는 것이 가장 빠르다. 그 파일은 테스트가 **실제로 파싱하고 판정까지 확인**하므로
(`packages/core/test/example-config.test.ts`) 복사해서 바로 뜬다.

### 알아야 할 것 넷

**① JSON 에 주석을 넣을 수 없다.** 스키마가 `.strict()` 라 모르는 키는 **부팅 거부**다.
`$comment` 같은 것을 넣으면 `[CONFIG_INVALID] 부팅 실패` 가 난다.

**② 규칙은 인자 개수까지 정확히 맞아야 한다.** `df -h` 규칙은 `df` 도 `df -h /` 도
통과시키지 않는다. 쓰는 형태마다 규칙이 하나씩 필요하다.

```json
{ "argv0": "df", "args": [{ "arg": "-h" }] }        →  df -h        통과
                                                        df           에스컬레이션
                                                        df -h /      에스컬레이션
```

**③ `argv0` 는 경로 없는 정확 일치다.** `/bin/df` 는 `df` 와 다르고 대소문자도 폴딩하지 않는다.

**④ 인자 규칙은 네 가지뿐이다.**

| 규칙 | 뜻 | 언제 |
|---|---|---|
| `{ "arg": "-h" }` | 정확히 그 문자열 | **기본으로 쓴다** |
| `{ "argPattern": "[a-z]{1,64}" }` | 정규식 (자동으로 `^…$` 로 감싼다) | 값이 변할 때만 |
| `{ "pathUnder": "/var/log" }` | 그 디렉터리 아래의 정규형 절대경로 | 경로 인자 |
| `{ "anyOne": true }` | 아무 인자 하나 | **되도록 쓰지 마라** |

### `argPattern` 을 쓸 때

부팅 게이트가 **중첩 수량자**(`(a+)+` 같은 것)를 거부한다. 그러나 **교대 중복**
(`(a|aa)+`)은 통과하며 지수 시간이다 — 인자가 한 바이트 늘 때마다 약 1.6배씩 느려져
수십 바이트면 초 단위를 넘는다(실측은 스펙 §9-14 한 곳에만 둔다).

**패턴을 등록하는 것은 운영자지만 그것을 발동시키는 인자는 모델이 만든다.**
그러므로 안전한 형태만 쓴다:

```
좋다   [a-zA-Z0-9@._-]{1,64}     문자 클래스 하나 + 상한
좋다   [0-9]{1,4}
위험   ([a-z0-9]|[0-9])+         두 갈래가 같은 글자를 문다 — 부팅은 통과하고 매칭에서 폭발한다
```

가능하면 `arg`(정확 일치)나 `pathUnder` 를 쓴다. 패턴은 **정말 값이 변할 때만**.

### URL 은 패턴으로 쓰지 마라

```json
좋다   { "arg": "http://127.0.0.1:9090/metrics" }
위험   { "argPattern": "https?://.*" }        ← 아무 호스트나 열린다
```

### 프리셋에 **일부러 넣지 않은 것** — 넣기 전에 읽으라

기본 프리셋은 **자원 지표와 유닛 활성 여부**만 담는다. 아래 셋은 유용하지만
**출력이 그대로 모델 컨텍스트로 들어간다는 점**에서 성격이 다르다. 봉투가 "신뢰 불가" 로
봉인하지만 그것은 *표시*이지 *비밀 제거*가 아니다.

| 넣고 싶을 것 | 모델이 받게 되는 것 |
|---|---|
| `journalctl -u <유닛> -n <줄수>` | **로그 본문.** 토큰 · DSN · 쿠키 · 사용자 데이터가 흔히 섞인다 |
| `ss -tuln` | **리스닝 포트 지도** — 내부 공격면의 목록이다 |
| `systemctl status <유닛>` | `ExecStart` 커맨드라인 · 드롭인 · 유닛에 따라 **환경변수** |

넣겠다면 이렇게 쓴다. **유닛 이름은 `-` 로 시작할 수 없게 한다** — 그러지 않으면
`--all` · `--user` 같은 systemd 옵션이 유닛 이름 자리를 통과해 관찰 범위가 통째로 넓어진다
(라운드47 실측).

```json
{
  "argv0": "journalctl",
  "args": [
    { "arg": "-u" },
    { "argPattern": "[a-zA-Z0-9][a-zA-Z0-9._@-]{0,63}" },
    { "arg": "-n" },
    { "argPattern": "[0-9]{1,3}" }
  ]
}
```

줄 수 상한을 `{1,3}`(999줄)으로 두면 한 번에 새어 나가는 양이 준다. 유닛을 아예
`{ "arg": "nginx" }` 로 고정하면 가장 좁다.

---

## 3. 호스트키 등록

호스트키가 신뢰 저장소에 없으면 실행이 **하드 실패**한다(불변조건 2). 자동 TOFU 는 없다.

```bash
# 클론한 저장소 디렉터리에서 — §1 의 설치는 전역 `sentinel-ssh` 명령을 만들지 않는다
node packages/mcp-server/dist/cli.js trust add web1              # 설정의 hosts[].id 를 쓴다
node packages/mcp-server/dist/cli.js trust add web1 --replace    # 등록된 키와 다를 때만 필요하다
node packages/mcp-server/dist/cli.js trust list                  # 등록된 것을 본다
```

> ⚠ **`npx sentinel-ssh …` 로 줄여 쓰지 마라.** 저장소 밖에서 치면 npx 가 레지스트리에서
> **같은 이름의 다른 패키지를 받아 실행**할 수 있다. 이 도구는 배포되지 않았다.

호스트에 연결해 **제시된 키의 지문을 보여주고**, 사람이 `y` 를 입력해야 저장한다.

> ⚠ **터미널에서만 된다.** `stdin` 이 TTY 가 아니면 거절한다 — `echo y | node
> packages/mcp-server/dist/cli.js trust add web1` 은 통하지 않는다. 확인이 스크립트로 대체되면
> 그것은 **자동 TOFU 와 관측상 같다.** 확인은 사람이 지문을 *읽었다*는 증거여야 한다.

**지문은 반드시 다른 경로로 대조하라** — 호스트 콘솔·프로비저닝 로그·설치 기록 등.
화면에 뜬 지문을 그대로 승인하는 것은 아무것도 검증하지 않는 것이다.

등록된 키와 **다른** 키가 오면 두 지문을 나란히 보여주고 거절한다. 중간자 공격과 정상
재설치는 여기서 구별되지 않으므로 **`--replace` 를 사람이 명시해야** 교체한다.

이 명령은 개인키도 에이전트도 쓰지 않는다 — 호스트 키는 인증보다 **먼저** 오는 KEX 에서
제시되고, 등록 경로의 연결은 **반드시 실패하도록** 되어 있다(그 경로로는 명령이 실행되지
않는다).

### 3-1. 손으로 등록하기 (참고)

`trust add` 가 닿지 못하는 호스트(방화벽·점검 중)는 아래처럼 직접 넣을 수 있다.

```bash
# 1. 지문을 눈으로 확인한다 — 이 단계를 건너뛰면 등록이 무의미하다
ssh-keyscan -t ed25519 10.0.0.11 2>/dev/null | ssh-keygen -lf -

# 2. 와이어 blob 을 뽑는다. `ssh-keyscan` 출력의 가운데 base64 가 그것이다
ssh-keyscan -t ed25519 10.0.0.11 2>/dev/null
#   10.0.0.11 ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAA…
#             └ keyType ┘ └────── keyBlobBase64 ──────┘
```

그 값을 **상태 디렉터리**의 `<tenantId>.json` 에 배열로 넣는다.
`tenantId` 가 `local` 이면 파일명은 `local.json` 이다.

> ⚠ **상태 디렉터리는 설정 파일을 따라간다** — `dirname(설정경로)/state` 다.
> `SENTINEL_SSH_CONFIG=/work/my.json` 으로 띄우면 신뢰 저장소는
> `~/.sentinel-ssh/state/` 가 아니라 **`/work/state/local.json`** 이다.
> 여기를 틀리면 키를 넣고도 `trust: missing` 에서 멈춘다.

```json
[
  {
    "hostId": "web1",
    "hostname": "10.0.0.11",
    "port": 22,
    "keyType": "ssh-ed25519",
    "keyBlobBase64": "AAAAC3NzaC1lZDI1NTE5AAAA…",
    "addedAt": "2026-09-10T00:00:00.000Z",
    "addedBy": "operator"
  }
]
```

**신뢰는 `(hostId, hostname, port)` 셋 전부로 매인다.** 셋 중 하나라도 다르면 등록된 적
없는 대상이다 — 그러므로 **`hosts[].id` 를 바꾸면 이 파일의 `hostId` 도 같이 바꿔야 한다.**
(`hostId` 는 NFC 정준 동치로 맞춰 비교한다 — 같은 이름의 NFC·NFD 표기는 같은 항목이다.)
`ssh-ed25519` 가 아닌 호스트는 `keyType` 이 `ssh-rsa` · `ecdsa-sha2-nistp256` 등이 된다.
`ssh-keyscan -t <타입>` 이 출력하는 가운데 필드를 그대로 쓴다.

> ⚠ **`ssh_list_hosts` 의 `trust: ok` 는 지문 일치가 아니다.** 그 값은 신뢰 저장소에
> **그 `hostId` 항목이 있는가**만 본다. 키가 틀려도 `ok` 로 보이고, 실제 실행에서
> 하드 실패한다. 등록이 맞는지는 §3-1 의 지문 대조로 확인하는 것이지 이 표시로
> 확인하는 것이 아니다.

---

## 4. Claude Code 에 붙이기

```bash
claude mcp add sentinel-ssh -- node /절대경로/sentinel-ssh/packages/mcp-server/dist/cli.js
```

붙으면 툴 여섯이 보인다: `ssh_list_hosts` · `ssh_exec` · `ssh_exec_shell` · `ssh_tunnel_open` ·
`ssh_tunnel_list` · `ssh_tunnel_close`.

확인:

```
ssh_list_hosts  →  web1 이 trust: ok 로 나오는가
ssh_exec        →  df -h 가 봉투와 함께 돌아오는가
```

`trust: missing` 이면 §3 이 안 끝난 것이다.

---

## 5. 상태 파일이 어디에 쌓이는가

**설정 파일이 있는 디렉터리 아래**에 생긴다. 기본 경로 기준으로는 이렇다.

```
~/.sentinel-ssh/
├── config.json          설정 (직접 쓴다)
└── state/
    ├── local.json              신뢰 저장소 (§3) — 파일명은 `<tenantId>.json`
    └── audit/
        ├── local.jsonl         감사 해시 체인
        └── local.anchor.json   꼬리 앵커 (체인 밖)
```

POSIX 에서 새로 만드는 상태 파일 모드는 `0600` 이다. **Windows 에서는 ACL 을 강제하지 않는다.**
대신 부팅(서버 · `trust` CLI 둘 다)이 위 상태 파일 셋을 점검해 stderr 로 **경고한다** — POSIX 는
group/other 비트가 서 있으면, Windows 는 파일이 사용자 프로필 밖에 있으면(그 파일이 아직 없어도).
**경고이지 종료가 아니다**(스펙 §6-3 · §9-8). 문안은 §7 에 있다.

---

## 6. 포트 포워딩 — 터널

`ssh_exec` 이 덮지 못하는 것이 있다. **대화형 psql · 브라우저 · JDBC** 처럼 사람이나
로컬 도구가 붙는 **프로토콜 세션**이다. 터널은 그것만을 위한 것이고,
`examples/tunnel.config.json` 이 그대로 베낄 수 있는 예시다.

### 먼저 알아야 하는 것 — 터널 안은 **정책도 감사도 보지 못한다**

exec 은 명령 문자열을 정책이 검사하고 감사가 기록하고 봉투가 감싼다. 터널에는
**검사할 명령이 없다** — 남는 증적은 열림·닫힘·**바이트 수**뿐이다. 그래서 무엇을 열
수 있는지를 **설정이 미리** 정한다.

```json
"tunnels": {
  "allowOpen": [
    { "hostId": "db1", "remoteHost": "127.0.0.1", "remotePort": 5432 }
  ],
  "maxConcurrent": 8,
  "closeGraceMs": 5000
}
```

**`tunnels` 절이 없으면 아무 자원도 열리지 않는다.** 끄는 방법은 그것이다 —
`maxConcurrent: 0` 이 아니다(스키마가 하한 1 로 거부한다).

⚠ **툴 자체는 사라지지 않는다.** 모델은 `ssh_tunnel_open` 을 계속 보고, 부를 때마다
`TUNNEL_NOT_ALLOWED` 를 받는다. 목록에서 없애는 방법은 없다.

### `allowOpen` 은 **천장**이다 — 승인으로도 못 넘는다

allowlist 밖 `exec` 은 사람에게 **묻는다**. 등재되지 않은 터널 자원은 **묻지도 않고
거부한다**(`TUNNEL_NOT_ALLOWED`). 방향이 반대이므로 헷갈리지 말 것 —
목록에 없으면 승인해도 안 열린다.

### 셋을 **다 적어야** 하는 이유

`(hostId, remoteHost, remotePort)` 가 **한 튜플**이다. 포트만 핀하면 원격이 해석하는
목적지 주소를 바꿔 **그 서버가 닿는 임의 호스트**로 번진다 — OpenSSH 기본값이
`permitopen any` 라 원격은 막아 주지 않는다. 실물로 재현된 경로다.

⚠ **`localhost` 와 `127.0.0.1` 은 다른 문자열이다.** 우리는 정규화하지 않는다 —
해석하는 것은 원격이므로, 우리가 접으면 **검사한 값과 넘긴 값이 갈린다.** 원격이 쓰는
표기를 그대로 적으라.

### 로컬 포트는 **모델의 반환값에 없다**

터널이 열리면 포트는 **stderr** 로 나온다. MCP 반환에는 없다 — 모델이 포트를 쥐면
`127.0.0.1:<port>` 에 붙어 프로토콜 세션을 그대로 읽을 수 있다. 터널을 **쓰는 것은
사람**이고, 모델에게 필요한 것은 닫을 `tunnelId` 뿐이다.

⚠ **감사에는 남는다.** `tunnel.bound` 레코드가 배정된 포트를 싣는다 — 증적이 "어느
포트가 열렸는가" 를 말해야 하기 때문이다. 상태 파일을 읽는 사람은 거기서도 본다.
막는 것은 **모델에게 가는 경로**이지 기록이 아니다.

⚠ 그리고 이것은 봉인이 아니라 **마찰**이다. 로컬 셸을 가진 모델은 `127.0.0.1` 을 훑어
포트를 찾을 수 있다. 그래도 손에 쥐여 주지는 않는다.

### 원격이 거절할 때 — **열 때가 아니라 붙을 때 안다**

`AllowTcpForwarding no` 는 흔하다(배포본 기본값인 경우가 있다). 중요한 순서가 있다:

**`ssh_tunnel_open` 은 성공한다.** 로컬 리스너는 뜨고, 원격 거절은 **누군가 그 포트에
실제로 붙는 순간** 드러난다. 그때 stderr 에 사유가 나온다 — RFC 4254 의 거절 사유
코드로 판정하므로 "관리상 금지"(sshd 설정 · `permitopen`)와 "목적지에 못 닿음"이
구별된다. **모르는 코드면 원문만 전한다** — 틀린 원인을 지목하지 않는다.

즉 `psql` 이 즉시 끊기는데 open 은 초록이었다면 **stderr 를 보라.**

---

## 6-1. 지금 할 수 있는 것과 없는 것

| | |
|---|---|
| **된다** | allowlist 에 등재된 `exec` · **allowlist 밖 실행**(승인을 물어본다) |
| | **셸 스크립트**(`ssh_exec_shell` — 항상 다시 묻는다) |
| | **포트 포워딩**(`ssh_tunnel_open` · `ssh_tunnel_list` · `ssh_tunnel_close` — 위 절) |
| | 호스트 목록 · 감사 체인 · 출력 봉투 · `trust add`/`list` CLI |
| **안 된다** | 파일 전송(SFTP) · 커넥션 풀 · `trust remove` CLI — **지우고 다시 등록하면 그 `add` 가 첫 등록이 되어 재-TOFU 다.** 키 교체는 `trust add --replace` 로 하고, 두 지문을 한 화면에서 비교한다 |

**모니터링은 설정만으로 된다.** 관찰 명령이 allowlist 에 있으면 승인 경로를 아예 타지
않는다 — 그래서 모니터링 프리셋이 관찰 명령만 담는다.

**승인은 MCP elicitation 으로 온다.** 클라이언트가 그 기능을 지원하지 않으면 물어볼 길이
없고, 그때도 **거부**된다 — 묻지 못한 것을 통과로 읽지 않는다.

⚠ **그 둘을 코드로 구별하는 것은 지금 터널뿐이다.** 터널은 "물어볼 수 없었다"
(`APPROVAL_UNAVAILABLE`)와 "사람이 거부했다"(`APPROVAL_DENIED`)를 가른다.
**`ssh_exec`·`ssh_exec_shell` 은 둘 다 `APPROVAL_DENIED`** 다 — 그쪽 승인자는 아직
그 구별을 만들지 않는다. 그러므로 exec 에서 거부를 봤는데 아무도 거부한 적이 없다면
**코드가 아니라 클라이언트의 elicitation 지원 여부를 확인해야 한다.**

---

## 7. 부팅이 실패할 때

| stderr | 뜻 |
|---|---|
| `[CONFIG_INVALID] 부팅 실패: 설정 검증 실패` | 스키마 위반. 아래 `  - ` 줄마다 **어느 경로가 왜** 틀렸는지 나온다(예: `"policy.autoAllow.0: Unrecognized key: \"argPattern\""`). 앞의 열 건까지 길이를 잘라 적고, 나머지는 건수만 말한다 |
| `[UNKNOWN] 부팅 실패: …JSON…` | JSON 문법 오류. 이쪽은 위치를 알려준다 |
| `[경고] 위험한 argv0 규칙: "…" — 이 프로그램은 인자를 다시 프로그램으로 실행하는 래퍼·인터프리터다. …` | **실패가 아니다** — 그 `argv0` 가 래퍼·인터프리터 목록에 있다는 뜻이다. 인자가 정확히 고정된 규칙은 그 argv 만 허용하지만, 인자 슬롯이 느슨하면(`anyOne` · 넓은 `argPattern`) 그 규칙 하나가 **임의 실행 허가증**이 된다 |
| `[경고] 상태 파일 권한이 느슨하다: … (mode 644)` | **실패가 아니다** — group/other 가 그 파일을 읽을 수 있다. 다음 줄이 말하는 대로 `chmod 600` 을 실행하라 |
| `[경고] 상태 파일이 사용자 프로필 밖에 있다: …` | **실패가 아니다** — Windows 는 0600 상당의 ACL 을 강제하지 않는다. 그 파일을 누가 읽을 수 있는지 직접 확인하라 |
| `[경고] argPattern 을 쓰는 auto-allow 규칙이 N개다` | **실패가 아니다.** 기본 프리셋도 규칙 하나가 패턴이라 이 줄이 나온다. 위의 「`argPattern` 을 쓸 때」를 다시 읽으라는 신호다 |

`stdout` 에는 **어떤 경우에도** JSON-RPC 외의 바이트가 나가지 않는다(불변조건 10).
한 줄이라도 새면 stdio MCP 연결이 죽는다.
