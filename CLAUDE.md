# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

<!-- 이 파일은 매 세션 자동 적재되는 유일한 무조건 채널이다. 코드가 말하는 것(파일 트리·
     시그니처)은 넣지 않는다. 코드가 **침묵하는 결정과 현재 사실**만 넣는다. -->

## 이 프로젝트

`sentinel-ssh` — MCP 서버로 LLM이 원격 SSH 명령을 실행하게 하는 **보안 도구**.
핵심은 "실행하게 한다"가 아니라 **"무엇이 실행되는지를 모델이 바꿀 수 없게 한다"** 이다.

```
Intent ─▶ assemble ─▶ policy ─▶ vet ─▶ execute ─▶ taint ─▶ 봉투
         (동결)      (allowlist)  (WeakMap)  (ssh2)
```

- `assemble` 이 유일한 인용기이고 결과 `Operation` 은 **3단 동결**된다 — 검증 뒤에
  바이트를 갈아끼울 수 없다.
- `vet` 이 `Vetted` 를 만드는 유일한 경로이고 **모듈 private WeakMap 이 경계**다.
  타입 브랜드는 마찰일 뿐이다. 어댑터는 `Vetted` 만 받고 **재조립하지 않는다.**
- 위험한 설정은 **검증에서 거부된다** — 스키마가 설정을 만들어 주지 않는다(비정규형
  `pathUnder` · 중첩 수량자 · 죽은 규칙 · `tenantId` 탈출 · 컴파일 불가 `argPattern` ·
  중복 호스트 id · 죽은 `allowOpen`). 그 거부가 **프로세스 종료**여야 한다는 것이
  불변조건 9이고, **종료 배선은 착지했다**(`cli.ts` 의 `exit` · `server.ts` 의 부팅 그물).
  원칙: 조용히 죽은 규칙보다 부팅 오류가 낫다.

문서·커밋·대화는 한국어다. **예외는 `README.md` 하나** — 외부 표면이라 영문이 기본이고
`README.ko.md` 가 짝이다. 한글로 되돌리지 마라. 둘의 뼈대(절 개수·링크 과녁)는
`doc-integrity.test.ts` 가 맞춘다.

## 명령

```bash
npm install --ignore-scripts   # --ignore-scripts 필수 (공급망)
npm run check                  # typecheck + lint + test — 커밋 전 필수
npm test                       # vitest run --project unit
npx vitest run --project unit packages/core/test/vet.test.ts   # 단일 파일
npx vitest run --project unit -t '중첩 수량자'                  # 단일 테스트
```

**`npm run test:integration` 은 이제 초록이다** — Task 13이 만들었다. **Docker 가 필요하고**
없으면 그 프로젝트만 스킵된다(`npm test` 는 영향받지 않는다). `npm run check` 는 이것을
포함하지 않는다 — 컨테이너를 띄우느라 몇 분이 걸리기 때문이다. **보안 경계를 건드렸으면
따로 돌린다.**

테스트 개수는 여기 적지 않는다. **`npm test` 가 진실원이다.**

## 보안 불변조건 (10개 전부)

**바꾸려면 반드시 사용자 결정을 받는다.** 3·5 는 Approver 가 오는 B단계에서 실제 판정점이
생긴다 — A단계에서 그 경로를 여는 코드를 넣지 않는다. **6은 슬라이스 1 전체에서 영구
금지**이고 이미 기계가 집행 중이다(`AuthSchema` 가 `agent`|`key` 만 받는 `.strict()` 유니온).

1. **무감사 실행 금지** — `audit.begin` 없이 `execute` 를 부르는 코드는 커밋하지 않는다.
   **터널 open 은 `begin` 과 동급**이다 — append 실패면 `forwardOut` 도 리스너도 없다 (1-T)
2. 호스트키 미등록/불일치 = **하드 실패**. 자동 TOFU 없음
3. 승인 불가(부재·거부·타임아웃) = **DENY**
4. allowlist 매칭 실패 = **에스컬레이션**(거부가 아니다). 자동 허용으로 강등 금지.
   **답의 범위는 사람이 고른다** — 세션 승인(호스트·기간·`exec` 한정) 시 창 안의 후속
   `exec` 은 다시 묻지 않는다. `denied`·`shell`·`cwd`·`env` 는 예외 (1-B).
   **터널은 별도 문장이다** — 자원 튜플(`hostId·remoteHost·remotePort`)+기간 단위이고
   exec grant 와 키를 공유하지 않으며, `allowOpen` 미등재는 **에스컬레이션이 아니라 거부**다 (1-T)
5. `cwd`/`env` 지정 시 **무승인 경로 진입 금지**
6. 비밀번호 인증 **코드 경로 신설 금지**
7. `packages/core` 의 MCP 의존 금지
8. **와이어 단일 진실** — 정책·감사 가 본 값 = `ssh2.exec` 에 넘기는 문자열.
   세션 grant 는 바이트를 보지 않으므로 정의역이 아니다 (1-B)
9. **설정 fail-closed** — 검증 실패는 프로세스 종료. 부분 로드·폴백 체인 금지
10. **stdout 청정** — `console.log`/`process.stdout.write` 금지. 한 줄이면 stdio MCP 가 죽는다

## 일하는 방식

**규칙은 위 열 개와 아래 넷이 전부다. 나머지는 작업 중 판단한다.**

1. **TDD** — 실패하는 테스트 → **실패를 눈으로 확인** → 최소 구현 → 통과 확인.
   2단계를 건너뛰지 않는다. 레퍼런스 프로젝트가 정확히 거기서 무너졌다(테스트가 취약점을
   *정상 동작으로 고정*하고 있었다). 새 방어를 넣었으면 **그것을 지운 mutant 가 죽는지**
   같이 본다 — 초록은 증거가 아니다. 오라클 공모를 다섯 번 겪었다.
2. **착지한 태스크는 실물 코드가 진실원** — 계획 스니펫은 착지 이후 수정을 담고 있지 않다.
   그대로 복사하면 이미 고친 결함이 되살아난다. 두 번 겪었다.
3. **보안 경계를 건드렸으면 Grok 사후 검증**(`/grok-round`). Claude 가 설계·구현·검증을
   겸하는 것에 대한 유일한 완화다. 사전 Grok 은 Task 7·9·11 에서 필수.
4. **`npm run check` 없이 커밋하지 않고, `main` 에 직접 커밋하지 않는다** —
   모든 작업은 **브랜치 → PR → 병합**으로 끝난다. 예외 없다.

태스크 한 판은 다섯 단계다 — **기획 → 실행계획 → 구현 → 검증·검토 → 테스트 실측 확인 → PR.**
각 단계의 입력·산출물·통과조건, 그리고 **그 관문을 기계가 집행하는지 사람이 판단하는지**는
`docs/superpowers/WORKFLOW.md` 가 갖는다. 구현·검증·실측 셋은 건너뛰지 않는다.
**진행 상태는 손으로 적지 않는다** — 계획이 선언한 산출물과 파일시스템의 대조가 진실원이고
아래 「지금」이 그것과 갈리면 `npm run check` 가 빨강이 된다.

판단에 맡겨도 되는 것: 리뷰 문장 길이 · 등급 표기 · mutation 개수 · 사전 Grok 을 더 붙일지 ·
지금 고칠지 한 줄로 남길지. 맡기면 안 되는 것: **실패가 초록 뒤에 숨는 것** ·
**전수 집합이 있는 것**(그건 기계가 센다) · **제품 보안이 바뀌는 것**.

## 지금

A단계 13태스크 중 **1~13 완료**. **CI 가 이제 집행자다** — `npm run check` 를 우분투 × Node 3종으로
돌리고 실셸 왕복과 런타임 의존 audit 을 건다.

**1-M · 1-B 착지, 다음은 1-T 다** (로드맵은 `GOVERNANCE.md` §5 가 진실원).

- **1-M** ✅ `examples/monitoring.config.json` + `docs/operator-guide.md`.
  관찰 명령이 allowlist 에 있으면 승인 경로를 안 탄다. **`examples/` 는 운영자가 베끼는
  것이라 테스트가 파싱·판정·규칙 집합을 잠근다**([B-109])
- **1-B** ✅ 승인 에스컬레이션. **판정점이 생겼다** — `Approver` · 세션 `Grant`(호스트+기간,
  `exec` 전용 · `cwd`/`env` 는 안 탄다) · MCP elicitation · `ssh_exec_shell`(항상 재승인).
  불변조건 4·8 문안이 이것 때문에 바뀌었다 — **GOVERNANCE 가 문안의 진실원**이다.
  ⚠ **승인 화면은 사람이 읽는 표면이라 화면 ≠ 와이어가 최대 위험**이고 여덟 눈이 한 번
  놓쳤다([B-110] · [라운드48](docs/superpowers/reviews/2026-09-10-grok-round48-slice1b-post.md))
- **1-T** 포트 포워딩 — **능력이 열렸다**(Task 7b 배선 착지). 터널은 명령이 아니라
  **자원**(`hostId · remoteHost · remotePort`)을 승인하고 **불변조건 8 이 적용되지 않는다**
  (GOVERNANCE §5). 불변조건 1·4 는 1-T 가 개정했다.

  **게이트 넷이 각각 다른 경로를 막는다** — 하나가 빠지면 나머지가 초록인 채로 뚫린다:

      게이트 1  exec grant 가 터널을 탐          grant.test.ts
      게이트 2  요청 dst 가 forwardOut 에 감     tunnel-open.test.ts
      게이트 3  등록 우회로 1·2 를 건너뜀        tunnel-tool.test.ts
      게이트 4  이음매(승인·연결·수명주기)       tunnel-wiring.test.ts

  ⚠ **게이트 1~3 은 전부 이음매의 정의역 밖이었다.** 호스트키 검증·`sweep` 호출자·
  반환 잠금·grant 회수는 부품을 아무리 시험해도 안 보인다 — 게이트 4 가 그 자리다.

  ⚠ **두 라운드 연속 같은 결말이었다: 구현은 옳았고 오라클이 없었다.** 라운드57이 넷,
  라운드58이 여섯을 **전건 재현**했고 반영은 전부 **테스트**였다(구현 변경 0줄).
  그중 하나는 부팅의 `warn` 을 stdout 으로 바꿔도 초록인 것이었다 — 그러면 `localPort`
  가 **stdio MCP 의 와이어**에 실린다. `installStdoutGuard` 의 정의역 밖이다.
  ([라운드57](docs/superpowers/reviews/2026-09-11-grok-round57-b120-post.md) ·
  [라운드58](docs/superpowers/reviews/2026-09-12-grok-round58-1t-wiring-post.md))

  **Task 1~9 전부 착지했다.** 실 sshd 를 건너는 바이트를 `test/integration/tunnel.test.ts`
  가 잰다(목적지는 컨테이너 안의 sshd 자신 — 결정론적 배너가 **원격 → 로컬**을 증명한다).

  ⚠ **라운드59는 성격이 달랐다 — 오라클이 아니라 실제 결함 둘이 나왔다.** 고아 채널과
  **전달되지 않은 바이트를 세는 증적**이다. 터널은 명령이 없어 **바이트 수가 유일한
  증적**이므로(설계 §2-1) 그 수가 부풀려지면 받쳐 줄 필드가 없다. 차이는 축이었다 —
  57·58 은 게이트가 이미 보던 자리를 팠고 59는 **아무 게이트도 안 보던 축**(역압·수명
  경합)을 처음 열었다. ([라운드59](docs/superpowers/reviews/2026-09-12-grok-round59-b122-dataplane.md))

  ⚠ **전체 표면 라운드는 조각 라운드가 못 보는 것을 본다**(라운드60). 57·58·59 는 각자
  **한 파일 안에서** 답이 닫히는 질문만 봤고, 파일 사이에서 결함이 하나 나왔다 —
  창을 탄 터널이 **새 창을 사서** 승인 기간이 무한히 이어지는 것이었다.
  ([라운드60](docs/superpowers/reviews/2026-09-12-grok-round60-1t-surface.md))

  **1-T 는 닫혔다**(B-108·B-111·B-113~B-115·B-118~B-124). 다음은 **1-C** 이고,
  그 전에 [B-117](exit 래치 산발성 — CI 가 dash 에서 재현)을 먼저 본다.

⚠ **미해결 목록을 여기 손으로 적지 않는다** — 낡는다(실측: 이 줄이 한 번 그렇게 됐다).
`backlog.md` 에서 `### B-` 중 `DONE` 이 아닌 것이 진실원이다.

⚠ **로컬에 전날(2026-09-10) 브랜치 둘이 남아 있다** — `chore/gate-tracked-files-only` ·
`docs/slice1t-spec`. **라운드 번호와 백로그 ID 가 지금 것과 충돌한다**(그쪽 라운드49·50 과
B-111~B-120 은 다른 항목이다). 병합하지 말고, 쓸 것이 있으면 **내용만** 옮긴다.

## 지도

| 파일 | 언제 |
|---|---|
| `docs/superpowers/WORKFLOW.md` | **어떻게 일하는가** — 5단계·통과조건·문서 권한 배분 |
| `docs/superpowers/specs/…slice1-design.md` | 설계 근거. **진실원** |
| `docs/superpowers/plans/…phase-a.md` | 태스크 착수 시 (⚠ 착지분은 실물이 진실원) |
| `docs/superpowers/plans/…slice1t-tunnel.md` | **1-T 작업 중이면 여기부터** — Task 7b 에 라운드55·56 요구사항이 박혀 있다 |
| `docs/superpowers/backlog.md` | 태스크 착수 시 그 태스크의 항목만 |
| `HANDOFF.md` | 환경 재현 — 검증된 툴체인 · 셸 (상태는 여기 없다) |
| `docs/superpowers/GOVERNANCE.md` | 불변조건을 바꾸려 할 때만 |

`.claude/rules/` 는 해당 파일을 열 때 자동으로 붙는다. Grok 적대 검증은 `/grok-round`.

## 환경

Windows + Git Bash. 호스트에서 `dash`·`bash` 는 직접 잴 수 있고 **busybox ash 는 없다** —
그 축은 **Task 13 Docker 하네스**로 닿는다(`test/docker/`). 셸 동작을 적을 때는 **어느 셸로
쟀는지 함께 적는다.** 보안 경계가 POSIX 인용기라 실제 셸로만 증명된다.

**docker 를 부를 때는 `MSYS_NO_PATHCONV=1` 이 필수다** — Git Bash 가 `/bin/ash` 를
`C:/Program Files/Git/usr/bin/ash` 로 바꿔 버린다. 하네스는 모든 호출에 그것을 건다.
그 밖의 환경 함정은 `HANDOFF.md` 「셸·컨테이너 검증 환경」에 있다.
