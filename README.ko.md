# sentinel-ssh

![status](https://img.shields.io/badge/status-pre--alpha-red)
![node](https://img.shields.io/badge/node-%3E%3D20.19-5FA04E)
![typescript](https://img.shields.io/badge/typescript-5.9-3178C6)
![tests](https://img.shields.io/badge/tests-vitest-6E9F18)
![docs](https://img.shields.io/badge/docs-%ED%95%9C%EA%B5%AD%EC%96%B4-blue)
![license](https://img.shields.io/badge/license-Apache--2.0-D22128)

**[English README](README.md)**

LLM 이 원격 SSH 명령을 실행하게 하는 MCP(Model Context Protocol) 서버다. 핵심은
*실행하게 한다* 가 아니라 **실제로 실행되는 바이트를 모델이 바꿀 수 없게 한다** 이다.
명령 문자열은 한 곳에서만 조립되고 그 자리에서 동결되므로, 정책·감사·승인이 본 값이
**그대로** 와이어에 간다.

## 상태 — 동작한다. 다만 승인이 없다

MCP 서버가 착지했고 stdio 로 뜬다 — `ssh_exec` 와 `ssh_list_hosts` 를 등록한다.
명령은 조립되고, allowlist 에 매칭되고, `vet` 을 거쳐, **무엇이든 실행되기 전에** 해시
연결된 감사 체인에 기록된다. 그다음에야 `ssh2` 로 실행되며 — 연결이 열릴 때 호스트키를
로컬 신뢰 저장소와 대조하고 미등록·불일치는 **하드 실패**다 — 출력은 상한이 걸리고,
taint 세션에 표시되고, 신뢰 불가 봉투에 봉인돼 돌아온다. 그다음 체인이 어떻게 끝났는지를 남긴다.

감사 체인은 연결로 변조를 **탐지**하지만 아직 완성된 증적은 아니다: 부팅에서 체인 전체를
검증하는 코드가 없고, 파일 락이 없어 단일 writer 를 가정하며, 서명도 외부 타임스탬프도 없다.

**승인자가 없다.** allowlist 매칭에 실패한 명령은 거부가 아니라 에스컬레이션인데,
그 에스컬레이션에 답할 것이 배선돼 있지 않으므로 **결과적으로 거부**다. 그러므로
지금의 정직한 설명은 이것이다 — **allowlist 에 등재된 명령만 실행하고 나머지는 거부한다.**

npm 에 배포하지 않았고 아직 그럴 단계도 아니다. 개발 중인 비공개 개인 프로젝트다.

진행 상황의 진실원은 [CLAUDE.md](CLAUDE.md) 의 **「지금」** 절이다. 여기 옮겨 적지
않는 것은 의도다 — 두 벌이면 한쪽이 낡는다. 그리고 **낡은 쪽이 바로 이 절이었다.**

## 어떻게 동작하나

```
Intent
  -> resolve     호스트 id -> 호스트. 동결된 인벤토리에서
  -> assemble    유일한 인용기. 결과는 동결된다
  -> policy      allowlist 매칭 -> allow / needs-approval / denied
  -> approve     needs-approval 에 답할 것이 아직 없어 거부가 된다
  -> vet         모듈 private WeakMap 경계
  -> epoch       실행 직전 live 정책·인벤토리와 재대조한다
  -> audit.begin 무엇이든 실행되기 전에 먼저 쓴다
  -> execute     ssh2. 연결이 열릴 때 호스트키를 대조한다
  -> truncate    읽는 시점에 상한을 건다. 다 담고 자르지 않는다
  -> taint       세션 오염 표시
  -> envelope    nonce 로 봉인한다. taint id 를 싣는다
  -> audit.end   어떻게 끝났는지. begin 과 짝지어진다
```

이것이 파이프라인 전체이고 **모든 단계가 착지했다.** 빠진 것은 단계가 아니라 **답하는 쪽**이다 —
`needs-approval` 에 응답할 것이 없다. 아래 네 가지가 하중을 받는 성질이다.

- **인용기는 하나다.** 명령 문자열이 만들어지는 곳은 `assemble` 뿐이고 결과
  `Operation` 은 **세 겹 깊이까지** 동결된다 — `Operation` · 그 안의 `wire` ·
  `argvCanonical` 배열. 검증 뒤에 바이트를 갈아끼우는 것이 불가능하다.
- **`Vetted` 가 되는 길도 하나다.** `vet` 이 유일한 생성자이고 실제 경계는
  **모듈 private `WeakMap`** 이다 — 타입 브랜드는 마찰일 뿐이다. 어댑터는 `Vetted` 를
  받기만 하고 재조립하지 **않아야 한다.** `ssh2` 어댑터가 그것을 지킨다 —
  `vetted.wire.text` 를 그대로 `exec` 에 넘긴다.
- **위험한 설정은 검증 단계에서 거부된다.** 비정규형 `pathUnder` · 중첩 수량자 ·
  죽은 규칙 · 상태 디렉터리를 벗어나는 `tenantId` · 컴파일되지 않는 `argPattern` ·
  중복 호스트 id. 그 거부가 **프로세스 종료여야 한다**는 것이 불변조건 9이고, 실제로
  그렇다 — 잘못된 설정은 stdout 에 **한 바이트도 없이** exit(1) 한다. (다만 **어느 규칙이
  잘못됐는지는 아직 말하지 않는다** — 검증 항목을 들고는 있지만 출력하지 않는다. 알려진 공백이다.)
- **allowlist 매칭 실패는 승인 에스컬레이션이지 거부가 아니다.** 정책 엔진은
  `allow` / `needs-approval` / `denied` 를 돌려주고, 가운데를 조용한 허용으로 강등하는
  것은 금지다.

이 프로젝트가 존재하는 이유인 **보안 불변조건 10개**는
[docs/superpowers/GOVERNANCE.md](docs/superpowers/GOVERNANCE.md) 가 진실원이고,
하나라도 바꾸려면 소유자의 명시적 결정이 필요하다. 설계 근거 전문은
[docs/superpowers/specs/](docs/superpowers/specs/) 에 있다.

## 개발

```bash
npm install --ignore-scripts   # --ignore-scripts 는 필수다 (공급망)
npm run check                  # typecheck + lint + test
```

`npm run test:integration` 은 실제 왕복을 돌린다 — 컨테이너로 띄운 `sshd` 에 대고
로그인 셸 세 종(`dash` · `bash` · busybox `ash`)을 시험하고, CLI 를 프로세스 수준으로
스모크한다. **Docker 가 필요하고** 컨테이너를 띄우느라 몇 분이 걸려 `npm run check` 는
이것을 포함하지 않는다. 보안 경계를 건드렸으면 따로 돌린다 — 인용기는 실제 셸로만 증명된다.

`engines.node` 는 `^20.19.0 || >=22.12.0` 이고 이것이 vitest 가 끌어오는 vite 8 의 실제
요구다. 검증된 툴체인과 다른 PC 에서 이어받는 절차는 [HANDOFF.md](HANDOFF.md) 에 있다.

## 문서

| 파일 | 내용 |
|---|---|
| [docs/operator-guide.md](docs/operator-guide.md) | 설치 · 설정 · 호스트키 등록 · 모니터링 프리셋 |
| [CLAUDE.md](CLAUDE.md) | 작업 규칙 · 보안 불변조건 · 현재 상태 |
| [docs/superpowers/WORKFLOW.md](docs/superpowers/WORKFLOW.md) | 일이 흘러가는 방식 — 다섯 단계 · 각 관문의 집행 주체 · 문서별 권한 |
| [HANDOFF.md](HANDOFF.md) | 환경 재현 — 검증된 툴체인과 셸 |
| [docs/superpowers/specs/](docs/superpowers/specs/) | 설계 근거 (진실원) |
| [docs/superpowers/GOVERNANCE.md](docs/superpowers/GOVERNANCE.md) | 불변조건과 그것을 바꾸는 법 |
| [docs/superpowers/backlog.md](docs/superpowers/backlog.md) | 소유 태스크별로 걸린 미해결 |
| [docs/superpowers/reviews/](docs/superpowers/reviews/) | 적대 검증 라운드 |
| [SECURITY.md](SECURITY.md) | 취약점 신고 — 무엇이 범위이고 어디로 가는가 |
| [LICENSE](LICENSE) | Apache License 2.0 — Copyright 2026 xzawed |

**문서·커밋·작업 대화는 한국어다.** 영문 README 와 배지가 유일한 영어 표면이고,
그 뒤는 전부 한국어를 전제한다.

---

> **이 저장소의 이력에 대하여.** 최초 커밋(2026-07-07)부터 태그
> `archive/sentinel-v1` 까지는 **다른 프로젝트**다 — 같은 이름을 쓴 .NET 자동화
> 플랫폼이며, 병합된 PR 28건도 전부 그쪽 것이다. sentinel-ssh 는 그 이력 위에서
> 새로 시작했고 코드를 물려받지 않았다.
