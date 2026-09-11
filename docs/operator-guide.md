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
(`(a|aa)+`)은 통과하며 실측상 지수 시간이다 — 인자 40바이트에서 20초를 넘는다.

**패턴을 등록하는 것은 운영자지만 그것을 발동시키는 인자는 모델이 만든다.**
그러므로 안전한 형태만 쓴다:

```
좋다   [a-zA-Z0-9@._-]{1,64}     문자 클래스 하나 + 상한
좋다   [0-9]{1,4}
위험   (foo|foobar)+             교대가 겹친다 — 부팅은 통과하고 매칭에서 폭발한다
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
sentinel-ssh trust add web1              # 설정의 hosts[].id 를 쓴다
sentinel-ssh trust add web1 --replace    # 등록된 키와 다를 때만 필요하다
sentinel-ssh trust list                  # 등록된 것을 본다
```

호스트에 연결해 **제시된 키의 지문을 보여주고**, 사람이 `y` 를 입력해야 저장한다.

> ⚠ **터미널에서만 된다.** `stdin` 이 TTY 가 아니면 거절한다 — `echo y | sentinel-ssh
> trust add web1` 은 통하지 않는다. 확인이 스크립트로 대체되면 그것은 **자동 TOFU 와
> 관측상 같다.** 확인은 사람이 지문을 *읽었다*는 증거여야 한다.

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

붙으면 툴 둘이 보인다: `ssh_exec` · `ssh_list_hosts`.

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

POSIX 에서 상태 파일 모드는 `0600` 이다. **Windows 에서는 ACL 을 강제하지 않는다** —
사용자 프로필 경로 확인과 경고까지만 한다(스펙 §9-8).

---

## 6. 지금 할 수 있는 것과 없는 것

| | |
|---|---|
| **된다** | allowlist 에 등재된 `exec` 실행 · 호스트 목록 · 감사 체인 · 출력 봉투 |
| **안 된다** | allowlist 밖 실행 — **승인자가 없어 에스컬레이션이 곧 거부다**(1-B 가 연다) |
| | 셸 스크립트 · 파일 전송 · 포트 포워딩 · `trust add` CLI |

**모니터링은 지금 된다.** 관찰 명령이 allowlist 에 있으면 승인 경로를 아예 타지 않는다 —
그래서 프리셋이 관찰 명령만 담는다. **제어 명령은 1-B 가 올 때까지 거부된다.**

---

## 7. 부팅이 실패할 때

| stderr | 뜻 |
|---|---|
| `[CONFIG_INVALID] 부팅 실패: 설정 검증 실패` | 스키마 위반. ⚠ **어느 규칙인지는 아직 안 알려준다**([B-104]) — 예시에서 시작해 한 줄씩 줄여 가며 찾는다 |
| `[UNKNOWN] 부팅 실패: …JSON…` | JSON 문법 오류. 이쪽은 위치를 알려준다 |
| `[경고] auto-allow 에 위험한 argv0 가 있다: …` | 부팅은 되지만 그 규칙 하나로 임의 실행이 가능하다는 뜻이다 |
| `[경고] argPattern 을 쓰는 auto-allow 규칙이 N개다` | **실패가 아니다.** 기본 프리셋도 규칙 하나가 패턴이라 이 줄이 나온다. 위의 「`argPattern` 을 쓸 때」를 다시 읽으라는 신호다 |

`stdout` 에는 **어떤 경우에도** JSON-RPC 외의 바이트가 나가지 않는다(불변조건 10).
한 줄이라도 새면 stdio MCP 연결이 죽는다.
