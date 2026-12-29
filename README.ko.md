# sentinel-ssh

![status](https://img.shields.io/badge/status-pre--alpha-red)
![node](https://img.shields.io/badge/node-%3E%3D22.12-5FA04E)
![typescript](https://img.shields.io/badge/language-typescript-3178C6)
![tests](https://img.shields.io/badge/tests-vitest-6E9F18)
![docs](https://img.shields.io/badge/docs-%ED%95%9C%EA%B5%AD%EC%96%B4-blue)
![license](https://img.shields.io/badge/license-Apache--2.0-D22128)

**[English README](README.md)**

LLM 이 원격 SSH 명령을 실행하게 하는 MCP(Model Context Protocol) 서버다. 핵심은
*실행하게 한다* 가 아니라 **실제로 실행되는 바이트를 모델이 바꿀 수 없게 한다** 이다.
명령 문자열은 한 곳에서만 조립되고 그 자리에서 동결되므로, 정책·감사·승인이 본 값이
**그대로** 와이어에 간다.

> **Pre-alpha 다. 잃으면 안 되는 호스트에 붙이지 마라.** 한 사람이 AI 검토를 받아 가며
> 만들고 있고 독립된 감사를 받은 적이 없다. 열린 일은 [백로그](docs/superpowers/backlog.md)에
> 있다. 쓰기 전에 알아야 할 빈틈은 이렇다:
>
> - 세션 창은 그 호스트의 나머지 `exec` 을 전부 덮는다. `sh` · `sudo` 처럼 아는 래퍼는 그래도 묻지만 **이름으로**
>   가린다 — 안에서 셸을 부르는 스크립트나 목록이 모르는 실행기는 묻지 않는다.
> - 로그인 셸이 `csh` · `tcsh` 인 계정은 등재하면 안 된다. 거기서는 어떤 인용도 줄바꿈과 `!` 를 지키지 못해,
>   승인한 것과 다른 명령이 돌 수 있다.
> - `ssh2` 는 아직 1.17 이다. 알고 있는 사망과 멈춤은 이 코드에서 막는다.

## 상태 — 동작한다. allowlist 밖은 사람의 승인이 필요하다

MCP 서버가 stdio 로 뜨고 툴 여덟을 등록한다:

| 툴 | 하는 일 |
|---|---|
| `ssh_list_hosts` | 설정에 등재된 호스트 목록. 원격 연결을 하지 않는 로컬 조회다 |
| `ssh_exec` | argv 배열을 실행한다. allowlist 에 등재된 명령은 승인 없이 돌고, 나머지는 사람에게 묻는다 — 살아 있는 세션 창이 이미 덮으면 묻지 않는다 |
| `ssh_exec_shell` | 원시 셸 스크립트를 실행한다. **항상** 사람에게 묻는다 — 세션 승인이 덮지 않는다 |
| `ssh_tunnel_open` | 원격 자원으로 가는 로컬 터널을 연다. 사람의 도구(`psql` · 브라우저 · JDBC)가 쓴다. 승인과 `allowOpen` 등재가 필요하다 |
| `ssh_tunnel_list` | 열린 터널을 id 로 나열한다 |
| `ssh_tunnel_close` | 터널을 닫는다. 바이트 합계가 감사 체인에 남는다 |
| `ssh_upload` | 로컬 파일 하나를 올린다. **항상** 사람에게 묻고, 요청에 크기와 SHA-256 을 싣는다(Claude Code 는 그 줄을 접는다 — 아래). 설정에 `transfer` 절이 없으면 꺼져 있다 |
| `ssh_download` | 원격 파일 하나를 새 로컬 파일로 받는다. 있는 파일은 덮어쓰지 않는다. **항상** 사람에게 묻는다. 설정에 `transfer` 절이 없으면 꺼져 있다 |

명령은 조립되고, allowlist 에 매칭되고, `vet` 을 거쳐, **무엇이든 실행되기 전에** 해시
연결된 감사 체인에 기록된다. 그다음에야 `ssh2` 로 실행되며 — 연결이 열릴 때 호스트키를
로컬 신뢰 저장소와 대조하고 미등록·불일치는 **하드 실패**다 — 출력은 상한이 걸리고,
taint 세션에 표시되고, 신뢰 불가 봉투에 봉인돼 돌아온다. 그다음 체인이 어떻게 끝났는지를 남긴다.

**승인은 MCP elicitation 으로 사람에게 간다.** allowlist 매칭에 실패한 명령은 거부가
아니라 에스컬레이션이다. 거절하거나 · 5분 안에 답이 없거나 · 클라이언트가 물을 수 없으면 전부
**거부**다. 승인 문구의 크기 상한을 넘는 요청도 거부한다. **서버는 요청을 다 보내지만 얼마나 보일지는 클라이언트가 정한다.** Claude Code 는
앞 세 줄만 그리고 긴 줄을 자르므로 `env` · 명령의 끝 · 경고 · 업로드의 크기와 SHA-256 이 안 보일 수 있다. 답하기 전에 `Ctrl+O` 를 누르면
모델이 보낸 인자 전부가 나온다 — 서버의 경고나 서버가 계산한 값은 없다. 확인할 수 없는 것은 거부한다. 사람은 세션 창을 줄 수도 있다 — 호스트 하나 · 정해진 기간 ·
`exec` 한정 — 창 안의 후속 호출은 다시 묻지 않는다. `ssh_exec_shell` 과 `cwd` · `env` 를 지정한 호출, 인자를 명령으로
돌리는 것으로 아는 프로그램(`sh` · `sudo` · `env` · `python` …)은 항상 묻고, `denied` 는 그대로 거부다. 명령 · 터널 · 전송 하나를 거부하면 그 호스트의 창도 닫힌다 —
이미 승인한 명령은 그대로 돈다.

**터널은 명령이 아니라 자원으로 승인한다** — 호스트 · 원격 호스트 · 원격 포트 · 기간.
`allowOpen` 에 없는 포트는 에스컬레이션이 아니라 **거부**다. 모델은 열고 · 나열하고 ·
닫기만 한다 — 트래픽도 로컬 포트도 모델에게 건네는 툴은 없고, 감사 체인에는 수명주기와
바이트 수가 남는다.

부팅은 지금 쓰는 감사 파일을 검증하고, `audit verify` 는 회전한 것까지 전부 센다. 체인은 연결로 변조를 **탐지**하지만 아직 완성된
증적은 아니다: 서명도 외부 타임스탬프도 없다. 세션 여럿이 상태 디렉터리를 나눠 써도 되며, 리눅스에서는
그 잠금에 `flock` 명령이 필요하다.

npm 에 배포하지 않았고 아직 그럴 단계도 아니다. 개발 중인 개인 프로젝트다. `npx sentinel-ssh` 를
치지 마라 — 남이 그 이름으로 올린 패키지를 받아 온다.

진행 상황의 진실원은 [CLAUDE.md](CLAUDE.md) 의 **「지금」** 절이다. 여기 옮겨 적지
않는 것은 의도다 — 두 벌이면 한쪽이 낡는다. 그리고 **이 절이 두 번 낡았다.** 위 툴 목록은
이제 `doc-integrity.test.ts` 가 코드와 대조한다. 문장은 대조하지 않는다.

## 어떻게 동작하나

```
Intent
  -> resolve     호스트 id -> 호스트. 동결된 인벤토리에서
  -> assemble    유일한 인용기. 결과는 동결된다
  -> policy      allowlist 매칭 -> allow / needs-approval / denied
  -> approve     needs-approval 은 MCP elicitation 으로 사람에게 묻는다. 답이 없으면 거부
  -> vet         모듈 private WeakMap 경계
  -> epoch       실행 직전 live 정책·인벤토리와 재대조한다
  -> audit.begin 무엇이든 실행되기 전에 먼저 쓴다
  -> execute     ssh2. 연결이 열릴 때 호스트키를 대조한다
  -> truncate    읽는 시점에 상한을 건다. 다 담고 자르지 않는다
  -> taint       세션 오염 표시
  -> envelope    nonce 로 봉인한다. taint id 를 싣는다
  -> audit.end   어떻게 끝났는지. begin 과 짝지어진다
```

이것이 파이프라인 전체이고 **모든 단계가 착지했다.** 아래 네 가지가 하중을 받는 성질이다.

- **인용기는 하나다.** 명령 문자열이 만들어지는 곳은 `assemble` 뿐이고 결과
  `Operation` 은 **두 겹** 동결된다 — `Operation` 과 그 안의 `wire`. 검증 뒤에
  바이트를 갈아끼우는 것이 불가능하다.
- **`Vetted` 가 되는 길도 하나다.** `vet` 이 유일한 생성자이고 실제 경계는
  **모듈 private `WeakMap`** 이다 — 타입 브랜드는 마찰일 뿐이다. 어댑터는 `Vetted` 를
  받기만 하고 재조립하지 **않아야 한다.** `ssh2` 어댑터가 그것을 지킨다 —
  `vetted.wire.text` 를 그대로 `exec` 에 넘긴다.
- **위험한 설정은 검증 단계에서 거부된다.** 비정규형 `pathUnder` · 중첩 수량자 ·
  죽은 규칙 · 상태 디렉터리를 벗어나는 `tenantId` · 컴파일되지 않는 `argPattern` ·
  중복 호스트 id · 죽은 `allowOpen` · 호스트 필드와 allowlist 리터럴의 제어 문자와 대부분의 보이지 않는
  문자. 그 거부가 **프로세스 종료여야 한다**는 것이 불변조건 9이고, 실제로 그렇다 —
  잘못된 설정은 stdout 에 **한 바이트도 없이** exit(1) 하고, stderr 에 실패한 검사를
  `경로: 사유` 로 적는다 — 앞의 열 건까지, 길면 잘라서, 나머지는 건수로.
- **allowlist 매칭 실패는 승인 에스컬레이션이지 거부가 아니다.** 정책 엔진은
  `allow` / `needs-approval` / `denied` 를 돌려주고, 가운데를 조용한 허용으로 강등하는
  것은 금지다.

이 프로젝트가 존재하는 이유인 **보안 불변조건 10개**는
[docs/superpowers/GOVERNANCE.md](docs/superpowers/GOVERNANCE.md) 가 진실원이고,
하나라도 바꾸려면 소유자의 명시적 결정이 필요하다. 설계 근거 전문은
[docs/superpowers/specs/](docs/superpowers/specs/) 에 있다.

## 개발

```bash
npm ci --ignore-scripts        # --ignore-scripts 는 필수다 (공급망)
npm run check                  # typecheck + lint + test
```

`npm run test:integration` 은 실제 왕복을 돌린다 — 컨테이너로 띄운 `sshd` 에 대고
실제 로그인 셸의 인용 · 호스트키 · 터널 · 파일 전송을 시험하고, CLI 를 프로세스 수준으로
스모크한다. **Docker 가 필요하고** 컨테이너를 띄우느라 몇 분이 걸려 `npm run check` 는
이것을 포함하지 않는다. 보안 경계를 건드렸으면 따로 돌린다 — 인용기는 실제 셸로만 증명된다.

`engines.node` 는 `>=22.12.0` 이다 — 22 에서는 vitest 5 가 그것을 요구하고, 20 은 지원이
끝났다. 검증된 툴체인과 다른 PC 에서 이어받는 절차는 [HANDOFF.md](HANDOFF.md) 에 있다.

## 문서

| 파일 | 내용 |
|---|---|
| [docs/operator-guide.md](docs/operator-guide.md) | 설치 · 설정 · 호스트키 등록 · 모니터링 프리셋 · 터널 · 파일 전송 |
| [CLAUDE.md](CLAUDE.md) | 작업 규칙 · 보안 불변조건 · 현재 상태 |
| [docs/superpowers/WORKFLOW.md](docs/superpowers/WORKFLOW.md) | 일이 흘러가는 방식 — 다섯 단계 · 각 관문의 집행 주체 · 문서별 권한 |
| [HANDOFF.md](HANDOFF.md) | 환경 재현 — 검증된 툴체인과 셸 |
| [docs/superpowers/specs/](docs/superpowers/specs/) | 설계 근거 (진실원) |
| [docs/superpowers/GOVERNANCE.md](docs/superpowers/GOVERNANCE.md) | 불변조건과 그것을 바꾸는 법 |
| [docs/superpowers/backlog.md](docs/superpowers/backlog.md) | 소유 태스크별로 걸린 미해결 |
| [docs/superpowers/reviews/](docs/superpowers/reviews/) | 적대 검증 라운드 |
| [SECURITY.md](SECURITY.md) | 취약점 신고 — 무엇이 범위이고 어디로 가는가 |
| [LICENSE](LICENSE) | Apache License 2.0 — Copyright 2026 xzawed |

**문서·커밋·작업 대화는 한국어다.** 영문 README · 배지 · [SECURITY.md](SECURITY.md)
(한 파일에 영문·한국어) 가 영어 표면의 전부이고, 그 뒤는 전부 한국어를 전제한다.

---

> **이 저장소의 이력에 대하여.** 최초 커밋(2026-07-07)부터 태그
> `archive/sentinel-v1` 까지는 **다른 프로젝트**다 — 같은 이름을 쓴 .NET 자동화
> 플랫폼이며, PR #28 까지도 그쪽 것이다. sentinel-ssh 는 그 이력 위에서
> 새로 시작했고 코드를 물려받지 않았다.
