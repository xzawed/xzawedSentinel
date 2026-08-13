# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## 프로젝트

`sentinel-ssh` — MCP 서버를 통해 LLM이 원격 SSH 명령을 실행하게 하되, allowlist 정책 ·
호스트키 검증 · 해시체인 감사 · `Vetted` 브랜디드 타입으로 봉쇄하는 **보안 도구**다.

문서와 커밋 메시지는 한국어다. 대화도 한국어로 한다.

## 명령

```bash
npm install --ignore-scripts   # --ignore-scripts 필수 (R10 공급망)
npm run check                  # typecheck + lint + test — 커밋 전 필수 게이트
npm test                       # vitest run --project unit
npm run typecheck              # tsc -b + tsc -p tsconfig.test.json (테스트도 타입체크한다)
npm run lint                   # eslint . --max-warnings 0

# 단일 파일
npx vitest run --project unit packages/core/test/allowlist.test.ts
# 단일 테스트
npx vitest run --project unit -t '중첩 수량자'
```

**`npm run test:integration` 이 EXIT=1 인 것은 정상이다.** `test/integration/` 이 아직
없고 `--passWithNoTests` 를 의도적으로 제거했다 — Task 13 이 그 디렉터리를 만들 때까지
빨간 것이 맞다(PG-1). `npm run check` 는 이것을 포함하지 않는다.

## 문서 위계 — 무엇이 진실원인가

| 문서 | 역할 |
|---|---|
| `docs/superpowers/specs/…slice1-design.md` | **설계 진실원.** 무엇을 왜 그렇게 하는가 |
| `docs/superpowers/plans/…phase-a.md` | 13개 태스크 실행 순서 + 코드 스니펫 |
| `docs/superpowers/backlog.md` | 미해결 54건(B-1~B-54). 상태 · 소유 태스크 · 근거 |
| `docs/superpowers/GOVERNANCE.md` | 운영 모델 — TDD 사이클 · 품질 게이트 · 보안 불변조건 |
| `docs/superpowers/reviews/` | 라운드별 검증 기록 |
| `HANDOFF.md` | 환경 재현 + 재개 지점 |

> **⚠ 착지한 태스크는 실물 코드가 진실원이다.** 계획 스니펫은 착지 이후 반영된 수정을
> 담고 있지 않다. Task 1~6 스니펫에는 그 경고가 달려 있다 — **그대로 복사하면 이미 고친
> 결함이 되살아난다.** 이 저장소는 그 사고를 두 번 겪었다(5축 감사 M-4, 라운드7).

## 아키텍처

`packages/core`(MCP를 모르는 순수 도메인) + `packages/mcp-server`(배선만, **아직 없음**).

모든 원격 작업은 `runPipeline` 단일 진입점을 통과한다:

```
resolve → assemble → vet → audit.begin → execute → truncate → taint → audit.end
```

**설계의 중심은 "검사한 값 = 실행되는 값" 이다.** 그것을 지키는 장치가 셋이다:

1. **`assemble` 이 유일한 인용기** — `Intent` → `Operation`. 결과는 **3단 동결**
   (`Operation` · `wire` · `argvCanonical`). 동결이 없으면 검증 이후 바이트를 갈아끼울 수
   있고 `hash` 는 옛날 값으로 남는다.
2. **`Vetted` 이중 경계** — 타입 브랜드는 마찰이고 **모듈 private WeakMap 이 경계**다.
   `vet(op, host, input)` 이 호스트 결합 필드를 `host` 에서 **파생**하고,
   `vetRecordOf(op, host)` 는 **1인자 오버로드가 없다** — 호출자가 결합 검사를 건너뛸
   방법 자체를 없앤 것이 계약이다.
3. **부팅 게이트** — `config/schema.ts` 가 위험한 설정을 프로세스 종료로 거부한다:
   비정규형 `pathUnder` · 컴파일 불가 `argPattern` · **중첩 수량자**(ReDoS) ·
   영원히 매칭되지 않는 죽은 규칙. 원칙은 **"조용히 죽은 규칙보다 부팅 오류가 낫다"**.

`packages/core/src/policy/rules.ts` 는 아무것도 import 하지 않는 잎 모듈이다 —
부팅 게이트와 매칭이 **같은 정의**(`hasDotDotSegment` · `MAX_AUTO_ALLOW_ARG_BYTES`)를
쓰게 하려고 그렇게 뒀다. 두 곳으로 갈리면 한쪽만 고쳐진다.

### 보안 불변조건 (GOVERNANCE §8)

바꾸려면 **반드시 사용자 결정**을 받는다. 자주 걸리는 것:

1. **무감사 실행 금지** — `audit.begin` 없이 `execute` 를 부르는 코드는 커밋하지 않는다
2. 호스트키 미등록/불일치 = 하드 실패. 자동 TOFU 없음
4. allowlist 매칭 실패 = **에스컬레이션**(거부가 아니다). 자동 허용으로 강등 금지
7. `packages/core` 의 MCP 의존 금지
8. **와이어 단일 진실** — 정책·감사·grant 가 본 값 = `ssh2.exec` 에 넘기는 문자열
9. **설정 fail-closed** — 검증 실패는 프로세스 종료. 부분 로드·폴백 체인 금지
10. **stdout 청정** — `console.log`/`process.stdout.write` 금지. 한 줄이면 stdio MCP 가 죽는다

## 작업 방식

### TDD (GOVERNANCE §3) — 예외 없다

```
1. 실패하는 테스트를 쓴다
2. 실패를 눈으로 확인한다    ← "왜 실패하는가"가 예상과 같아야 한다
3. 통과시킬 최소 구현을 쓴다  ← YAGNI
4. 통과를 확인한다
5. 커밋한다
```

**Step 2를 건너뛰지 않는다.** 레퍼런스 프로젝트가 정확히 이 지점에서 무너졌다 —
테스트가 취약점을 *정상 동작으로 고정*하고 있었다.

### 초록은 증거가 아니다 — mutation 이 증거다

이 저장소는 오라클 공모를 다섯 번 겪었다. 새 방어를 넣으면 **그것을 지운 mutant 가
죽는지 실측한다.** 실제로 살아남은 사례:

- `RISKY_ARGV0` 를 `['timeout']` 로 줄여도 초록이었다 — 나머지 19개 이름이 주석과 같은 지위였다
- `argPattern` 의 `u` 플래그를 지워도 초록이었다
- `matchAllowRule` 의 `head === undefined` 분기를 지워도 초록이었다(지우면 던진다)

거부 테스트는 **오류 코드까지 단언한다.** `toThrow(SentinelError)` 만으로는 거부 사유가
뒤바뀌어도 초록이다 — `error-codes.test.ts` 가 상황→코드 매핑을 표로 고정한다.

### Grok 적대 검증

이 저장소는 Claude 가 구현하고 **Grok 이 공격하는** 핑퐁으로 굴러간다(GOVERNANCE §7).
현재 라운드 21까지 왔다. 효과가 확인된 순서:

1. **착수 전** — 계획 스니펫을 공격시킨다. 미착수 태스크에서는 스니펫이 곧 코드다
2. **구현 후** — 실물 코드를 공격시킨다. **사전이 사후를 대체하지 못한다** —
   Task 6 은 사전에 CRITICAL 1건, 사후에 HIGH 2건이 나왔고 성격이 완전히 달랐다

Grok 위임은 `mcp__plugin_grok_grok-build__grok_build_delegate`(sandbox `read-only`).
응답이 길면 잘리므로 `resume: <sessionId>` 로 누락분을 재요청한다. 프롬프트가 너무 넓으면
MCP 유휴 타임아웃(30분)에 걸리므로 축을 4~5개로 좁힌다.

**Grok 을 맹신하지 않는다.** 라운드19에서 3건을 저자가 반박했다(dash 가용성 · `wireLen`
off-by-one · nonce 검사). 모든 주장을 직접 재현한 뒤 반영한다.

### 검증 산출물 (GOVERNANCE §7-2)

검증 라운드를 돌렸으면 `docs/superpowers/reviews/YYYY-MM-DD-<대상>.md` 를 남긴다.

**ID 만 적지 마라** — B-44 규칙: "ID 를 인용할 자격은 그 자리에 본문이 있을 때만 생긴다".
이 저장소는 발견 5건이 표 칸에만 존재해 증발한 사고를 겪었다. 공격했으나 **무너지지 않은
것** 목록도 함께 적는다 — 무엇이 검증됐는지 모르면 초록이 공허하다.

### 백로그 규율

- 태스크를 열 때 그 태스크의 `> **백로그**:` 포인터 줄을 읽는다. **포인터가 없는 항목은
  증발한다** — GOVERNANCE §5-2 가 포인터를 상태 갱신의 유일 경로로 정의한다
- 역포인터만 있고 **본문 배선이 없는 것**이 이 저장소의 최대 손실 클래스다(B-42, 실측 24건)
- 잔여가 있으면 `DONE` 이 아니라 `DONE-PARTIAL` 이다

## 커밋

한국어 본문 + conventional prefix. 본문은 **무엇을 왜 고쳤는지와 실측 근거**를 담는다 —
이 저장소의 커밋 메시지는 설계 기록이다.

```
fix(core): B-6 재판정 — 중첩 수량자 부팅 거부

연기 근거였던 "4096 유계" 가 실측으로 무너졌다:
    (a+)+$   인자 31B → 7,921 ms · 32B → 15,040 ms
폭발 지점이 31바이트라 4096 은 132배 위다.

Co-Authored-By: Claude Opus 5 (1M context) <noreply@anthropic.com>
```

`git add -A` 전에 `npm run check` 를 돌린다. `repo-hygiene.test.ts` 가 **C0 제어문자**를
전 저장소에서 잡으므로, 실측 출력을 문서에 붙일 때 NUL·ESC 가 섞이면 게이트가 운다.

## 현재 상태

A단계 13개 태스크 중 **1~6 완료**, 7~13 미착수. `npm run check` 592 tests.
`packages/mcp-server/` 와 `test/` 는 아직 없다. `.github/` 도 없다 — **CI 가 존재하지
않으므로** "CI 에 박는다" 는 서술은 아직 참이 아니다(B-30).

다음은 Task 7(신뢰 저장소 + `hostVerifier`)이며, 스니펫에 B-4 · B-27 · P2-05 가 배선돼 있다.

## 셸 의존 검증

보안 경계가 POSIX 인용기라 **실제 셸**로만 증명된다. 이 개발 환경(Windows + Git Bash)에서
`dash`(`/usr/bin/dash`)와 `bash` 는 잴 수 있고 **busybox ash 는 없다** — 그 축은 Task 13
Docker 하네스가 유일한 경로다.

셸 동작을 문서에 적을 때는 **어느 셸의 어느 버전으로 쟀는지 함께 적는다**(5축 감사 M-2).
지키지 않으면 그 문장은 실측이 아니라 전언이다.
