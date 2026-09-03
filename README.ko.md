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

## 상태 — 아직 동작하지 않는다

**MCP 서버가 없다.** `packages/mcp-server/` 는 존재하지 않고 SSH 실행(`ssh2`) ·
감사 · 승인이 전부 미구현이다. 있는 것은 `packages/core` 하나 — 설정 스키마 검증,
인용/조립, 호스트 해석, allowlist 매칭, 정책 엔진, `Vetted` 경계, 그리고 실제
`hostVerifier` 뒤의 호스트키 신뢰 저장소다. 설정 파일을 디스크에서 읽는 코드는 아직
없고, `fs` 호출은 신뢰 저장소가 자기 상태를 읽고 쓰는 것뿐이다.
설치해서 쓸 수 없고 아직 그럴 단계도 아니다. 개발 중인 비공개 개인 프로젝트다.

진행 상황의 진실원은 [CLAUDE.md](CLAUDE.md) 의 **「지금」** 절이다. 여기 옮겨 적지
않는 것은 의도다 — 두 벌이면 한쪽이 낡는다.

## 어떻게 동작하나

```
Intent
  -> assemble    유일한 인용기. 결과는 동결된다
  -> policy      allowlist 매칭 -> allow / needs-approval / denied
  -> vet         모듈 private WeakMap 경계
  -> execute     ssh2                          (아직 없음)
  -> envelope    상한이 걸린 절단 출력          (아직 없음)
  -> taint       세션 오염 표시                 (아직 없음)
```

이것은 설계 전체이고 `execute` 부터 오른쪽은 아직 없다.
아래 네 가지가 **지금 코드에서 실제로 성립하는** 성질이다.

- **인용기는 하나다.** 명령 문자열이 만들어지는 곳은 `assemble` 뿐이고 결과
  `Operation` 은 **세 겹 깊이까지** 동결된다 — `Operation` · 그 안의 `wire` ·
  `argvCanonical` 배열. 검증 뒤에 바이트를 갈아끼우는 것이 불가능하다.
- **`Vetted` 가 되는 길도 하나다.** `vet` 이 유일한 생성자이고 실제 경계는
  **모듈 private `WeakMap`** 이다 — 타입 브랜드는 마찰일 뿐이다. 어댑터는 `Vetted` 를
  받기만 하고 재조립하지 **않아야 한다.** 이 규칙을 처음 지켜야 할 SSH 어댑터는 아직 없다.
- **위험한 설정은 검증 단계에서 거부된다.** 비정규형 `pathUnder` · 중첩 수량자 ·
  죽은 규칙 · 상태 디렉터리를 벗어나는 `tenantId` · 컴파일되지 않는 `argPattern` ·
  중복 호스트 id. 그 거부가 **프로세스 종료여야 한다**는 것이 불변조건 9이고,
  종료시키는 부팅 배선은 서버와 함께 들어온다.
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

`npm run test:integration` 이 EXIT=1 인 것은 **정상**이다 — `test/integration/` 은 아직
없고 A단계 마지막 태스크가 만든다. `npm run check` 는 이것을 포함하지 않는다.

툴체인은 실질적으로 Node 20.19+ 를 요구한다(vitest 가 끌어오는 vite 8). `package.json`
은 아직 `>=20` 이라고 적는다. 실측된 것은 v24.14.1 하나다. 검증된 툴체인과 다른 PC 에서
이어받는 절차는 [HANDOFF.md](HANDOFF.md) 에 있다.

## 문서

| 파일 | 내용 |
|---|---|
| [CLAUDE.md](CLAUDE.md) | 작업 규칙 · 보안 불변조건 · 현재 상태 |
| [docs/superpowers/WORKFLOW.md](docs/superpowers/WORKFLOW.md) | 일이 흘러가는 방식 — 다섯 단계 · 각 관문의 집행 주체 · 문서별 권한 |
| [HANDOFF.md](HANDOFF.md) | 환경 재현 — 검증된 툴체인과 셸 |
| [docs/superpowers/specs/](docs/superpowers/specs/) | 설계 근거 (진실원) |
| [docs/superpowers/GOVERNANCE.md](docs/superpowers/GOVERNANCE.md) | 불변조건과 그것을 바꾸는 법 |
| [docs/superpowers/backlog.md](docs/superpowers/backlog.md) | 소유 태스크별로 걸린 미해결 |
| [docs/superpowers/reviews/](docs/superpowers/reviews/) | 적대 검증 라운드 |
| [LICENSE](LICENSE) | Apache License 2.0 — Copyright 2026 xzawed |

**문서·커밋·작업 대화는 한국어다.** 영문 README 와 배지가 유일한 영어 표면이고,
그 뒤는 전부 한국어를 전제한다.

---

> **이 저장소의 이력에 대하여.** 최초 커밋(2026-07-07)부터 태그
> `archive/sentinel-v1` 까지는 **다른 프로젝트**다 — 같은 이름을 쓴 .NET 자동화
> 플랫폼이며, 병합된 PR 28건도 전부 그쪽 것이다. sentinel-ssh 는 그 이력 위에서
> 새로 시작했고 코드를 물려받지 않았다.
