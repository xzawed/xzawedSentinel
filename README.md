# sentinel-ssh

LLM 이 원격 SSH 명령을 실행하게 하는 MCP 서버다. 목표는 "실행하게 한다" 가 아니라
**"무엇이 실행되는지를 모델이 바꿀 수 없게 한다"** 이다. 명령 문자열은 한 곳에서만
조립되고 그 자리에서 동결된다 — 정책·감사·승인이 본 바이트가 그대로 원격에 간다.

## 상태 — 아직 동작하지 않는다

**MCP 서버가 없다.** `packages/mcp-server/` 는 존재하지 않고 SSH 실행 경로(`ssh2`) ·
신뢰 저장소 · 감사 · 승인도 미구현이다. 지금 있는 것은 `packages/core` 하나 —
설정 로더 · 인용/조립 · allowlist 매칭 · 정책 엔진 · `Vetted` 경계뿐이다.
설치해서 쓸 수 있는 단계가 아니다(비공개 개인 프로젝트).

진행 상황의 진실원은 `CLAUDE.md` 의 「지금」 절이다. **여기에는 적지 않는다** — 두 곳에
적으면 한쪽이 낡는다.

## 설계

```
Intent ─▶ assemble ─▶ policy ─▶ vet ─▶ execute ─▶ 봉투 ─▶ taint
         (동결)      (allowlist)  (WeakMap)  (ssh2)
```

- 인용기는 `assemble` 하나뿐이고 결과는 3단 동결된다 — 검증 뒤 바이트 교체가 불가능하다.
- `Vetted` 를 만드는 유일한 경로는 `vet` 이고 경계는 **모듈 private WeakMap** 이다.
  타입 브랜드는 마찰일 뿐이다. 어댑터는 `Vetted` 만 받고 재조립하지 않는다.
- 위험한 설정은 **부팅에서 프로세스를 죽인다.** 조용히 죽은 규칙보다 부팅 오류가 낫다.

지켜야 하는 **보안 불변조건 10개**는 [docs/superpowers/GOVERNANCE.md](docs/superpowers/GOVERNANCE.md)
가 진실원이고, 바꾸려면 사용자 결정이 필요하다. 설계 근거 전문은
[docs/superpowers/specs/](docs/superpowers/specs/) 에 있다.

## 개발

```bash
npm install --ignore-scripts   # --ignore-scripts 는 필수다 (공급망)
npm run check                  # typecheck + lint + test
```

`npm run test:integration` 이 EXIT=1 인 것은 **정상**이다 — `test/integration/` 은 아직 없고
A단계 마지막 태스크가 만든다. `npm run check` 는 이것을 포함하지 않는다.

다른 PC 에서 이어받는 절차와 검증된 버전 조합은 [HANDOFF.md](HANDOFF.md) 에 있다.

## 문서

| 파일 | 무엇 |
|---|---|
| [CLAUDE.md](CLAUDE.md) | 작업 규칙 · 보안 불변조건 · 현재 상태 |
| [HANDOFF.md](HANDOFF.md) | 환경 재현 · 재개 지점 |
| [docs/superpowers/specs/](docs/superpowers/specs/) | 설계 근거 (진실원) |
| [docs/superpowers/GOVERNANCE.md](docs/superpowers/GOVERNANCE.md) | 불변조건과 그것을 바꾸는 법 |
| [docs/superpowers/backlog.md](docs/superpowers/backlog.md) | 태스크에 걸린 미해결 |
| [docs/superpowers/reviews/](docs/superpowers/reviews/) | 적대 검증 라운드 기록 |

문서·커밋·대화는 한국어다.

---

> **이 저장소의 이력에 대하여.** 최초 커밋(2026-07-07)부터 태그
> `archive/sentinel-v1` 까지는 **다른 프로젝트**다 — 같은 이름을 쓴 .NET 자동화 플랫폼이며
> 병합된 PR 28건도 전부 그쪽 것이다. sentinel-ssh 는 그 위에서 새로 시작했고 코드를
> 물려받지 않았다.
