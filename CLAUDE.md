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

- `assemble` 이 유일한 인용기이고 결과 `Operation` 은 **2단 동결**된다(`Operation`·`wire`) — 검증 뒤에
  바이트를 갈아끼울 수 없다.
- `vet` 이 `Vetted` 를 만드는 유일한 경로이고 **모듈 private WeakMap 이 경계**다.
  타입 브랜드는 마찰일 뿐이다. 어댑터는 `Vetted` 만 받고 **재조립하지 않는다.**
- 위험한 설정은 **검증에서 거부된다** — 스키마가 설정을 만들어 주지 않는다(비정규형
  `pathUnder` · 중첩 수량자 · 죽은 규칙 · `tenantId` 탈출 · 컴파일 불가 `argPattern` ·
  중복 호스트 id · 죽은 `allowOpen`). 그 거부가 **프로세스 종료**여야 한다는 것이
  불변조건 9이고, **종료 배선은 착지했다**(`cli.ts` 의 `exit` · `server.ts` 의 부팅 그물).
  원칙: 조용히 죽은 규칙보다 부팅 오류가 낫다.

문서·커밋·대화는 한국어다. **예외는 외부 표면 셋** — `README.md` 는 영문이 기본이고 `README.ko.md` · `README.ja.md` 가 짝이다.
`SECURITY.md` 와 `CONTRIBUTING.md` 는 한 파일에 영문·한국어를 같이 둔다. **한글로 되돌리지 마라** — 까닭은
`.claude/rules/doc-discipline.md`.

## 명령

```bash
npm ci --ignore-scripts        # --ignore-scripts 필수 (공급망)
npm run check                  # typecheck + lint + test — 커밋 전 필수
npm test                       # vitest run --project unit
npx vitest run --project unit packages/core/test/vet.test.ts   # 단일 파일
npx vitest run --project unit -t '중첩 수량자'                  # 단일 테스트
```

**`npm run test:integration`** 은 진짜 sshd 를 Docker 로 띄운다. `npm run check` 에 들어 있지 않다 —
**보안 경계를 건드렸으면 따로 돌린다.** Docker 가 없으면 컨테이너가 필요한 시험만 건너뛴다.

테스트 개수는 여기 적지 않는다. **`npm test` 가 진실원이다.**

## 보안 불변조건 (10개 전부)

**바꾸려면 반드시 사용자 결정을 받는다.** 진실원은 `GOVERNANCE.md` §2 이고 여기는 축약본이다. 3·4·5 의 판정은
명령은 `core/src/pipeline.ts`, 터널은 `core/src/tunnel/resolve.ts`(천장)와 `mcp-server/src/server.ts`(승인), 전송은
`core/src/transfer/run.ts` 가 한다 — 같이 쓰는 부품은 `core/src/approve/`, 묻는 화면은 `mcp-server/src/approver/` 다. **6 은 슬라이스 1
전체에서 영구 금지**이고 기계가 집행한다 — 설정은 `agent`|`key` 만 받고, 제품 코드의 비밀번호 이름은 `structure-gates.test.ts` 가 센다.

1. **무감사 실행 금지** — `audit.begin` 없이 `execute` 를 부르는 코드는 커밋하지 않는다.
   **터널 open 은 `begin` 과 동급**이다 — append 실패면 `forwardOut` 도 리스너도 없다 (1-T)
   **SFTP 는 감사 append 뒤에만 연다** — `realpath` 도 원격 요청이다 (1-C)
2. 호스트키 미등록/불일치/**확인 불가**(저장소를 못 읽음 · 깨진 키) = **하드 실패**. 자동 TOFU 없음
3. 승인 불가(부재·거부·타임아웃) = **DENY**
4. allowlist 매칭 실패 = **에스컬레이션**(거부가 아니다). 자동 허용으로 강등 금지.
   **답의 범위는 사람이 고른다** — 세션 승인(호스트·기간·`exec` 한정) 시 창 안의 후속
   `exec` 은 다시 묻지 않는다. `denied`·`shell`·`cwd`·`env`·위험 argv0(`RISKY_ARGV0`)는 예외 (1-B · B-170).
   **명령·터널·전송을 거부하면 그 호스트의 exec 창도 닫힌다** — 거부한 명령은 승인할 때까지 다시 묻는다 (B-196).
   **터널은 별도 문장이다** — 자원 튜플(`hostId·remoteHost·remotePort`)+기간 단위이고
   exec grant 와 키를 공유하지 않으며, `allowOpen` 미등재는 **에스컬레이션이 아니라 거부**다 (1-T)
5. `cwd`/`env` 지정 시 **무승인 경로 진입 금지**
6. 비밀번호 인증 **코드 경로 신설 금지**
7. `packages/core` 의 MCP 의존 금지
8. **와이어 단일 진실** — 정책·감사 가 본 값 = `ssh2.exec` 에 넘기는 문자열.
   세션 grant 는 바이트를 보지 않으므로 정의역이 아니다 (1-B).
   **업로드는 한 번 읽은 버퍼를 올린다** — 크기·sha256 을 승인·감사에 싣는다 (1-C)
9. **설정 fail-closed** — 검증 실패는 프로세스 종료. 부분 로드·폴백 체인 금지
10. **stdout 청정** — `console.log`/`process.stdout.write` 금지. 한 줄이면 stdio MCP 가 죽는다

## 일하는 방식

**규칙은 위 열 개와 아래 다섯이 전부다. 나머지는 작업 중 판단한다.**

1. **TDD** — 실패하는 테스트 → **실패를 눈으로 확인** → 최소 구현 → 통과 확인.
   2단계를 건너뛰지 않는다. 레퍼런스 프로젝트가 정확히 거기서 무너졌다(테스트가 취약점을
   *정상 동작으로 고정*하고 있었다). 새 방어를 넣었으면 **그것을 지운 mutant 가 죽는지**
   같이 본다 — 초록은 증거가 아니다. 오라클 공모를 다섯 번 겪었다.
2. **착지한 태스크는 실물 코드가 진실원** — 계획 스니펫은 착지 이후 수정을 담고 있지 않다.
   그대로 복사하면 이미 고친 결함이 되살아난다. 두 번 겪었다.
3. **보안 경계를 건드렸으면 Grok 사후 검증**(`/grok-round`), 새 보안 경계를 세우는 설계·계획은 **착수 전에도** 한다.
   Claude 가 설계·구현·검증을 겸하는 것의 완화는 이것과 소유자의 검토 둘뿐이다.
4. **`npm run check` 없이 커밋하지 않고, `main` 에 직접 커밋하지 않는다** — 모든 작업은 **브랜치 → PR → 병합**으로 끝난다.
   **병합은 소유자가 지시하거나 권한을 준 때만 한다.** 빨간 CI 는 저장소 규칙이 막지만 **PR 에 달린 지적은 막지 않는다** —
   병합 전에 읽는다. 로컬 `check` 는 한 플랫폼이라 초록이어도 CI 는 빨갈 수 있다 — `gh pr checks <n> --watch`.
   ⚠ **파이프와 `;` 가 `check` 의 종료코드를 삼킨다.** `&&` 로 잇고 종료코드를 눈으로 본다.
5. **주석이 주장하는 성질은 그 자리에서 참인지 확인한다.** 주석이 방어를 말하고 코드는 절반만 한 일이 거듭 났다 —
   근거가 적힌 주석을 보면 "그래서 그게 참인가" 를 한 번 묻는다(`.claude/rules/tdd-evidence.md`).

태스크 한 판의 단계와 통과조건, **그 관문을 기계가 집행하는지 사람이 판단하는지**는 `docs/superpowers/WORKFLOW.md` 가 갖는다.
**구현·검증·실측 확인은 건너뛰지 않는다.** 무엇을 규칙으로 두고 무엇을 판단에 맡기는지는 `GOVERNANCE.md` §3 이다 —
맡기면 안 되는 것은 **실패가 초록 뒤에 숨는 것** · **전수 집합이 있는 것**(기계가 센다) · **제품 보안이 바뀌는 것**이다.

## 지금

A단계 13태스크 중 **1~13 완료**. 슬라이스 **1-M · 1-B · 1-T 착지**, 1-C 는 **전송까지 착지**했고 커넥션 풀은 [B-158] 이다
(로드맵은 `GOVERNANCE.md` §5). 저장소는 **공개**다. 병합에 필요한 검사는 `ci.yml` 이 내고 이름은 `repo-hygiene.test.ts` 가 센다.

**다음 한 걸음** — 전면 감사 후속의 남은 줄이다. 순서와 열린 항목의 주인은
[후속 계획](docs/superpowers/plans/2026-12-26-audit-followup.md)이 갖는다. **혼자 고르지 않는다** — 착수 전에 순위와 접근을 소유자·Grok 과
같이 묻는다. 내 우선순위와 백로그 서술이 실측으로 뒤집힌 적이 있다.

**미해결 목록은 여기 적지 않는다.** `backlog.md` 의 `### B-` **헤더에** `DONE`·`DONE-PARTIAL`·`DEFERRED` 가 없는 것이 진실원이다.
⚠ **`grep -v DONE` 으로 세지 않는다** — 그 낱말을 인용한 항목이 사라진다. 헤더에서 자기 칸을 차지한 표기만 센다. 비었다고 적기 전에도 헤더를 센다.

### 착지분의 함정 — 상세는 파일을 열면 붙는 `.claude/rules/` 가 갖는다

- ⚠ **거기 없는 기능은 없는 기능이다** — `examples/` 는 운영자가 베끼는 것이라 테스트가 잠근다([B-109] · [B-125]).
- ⚠ **터널·전송은 게이트가 넷씩이고 각각 다른 경로를 막는다**(`rules/approval-tunnel-transfer.md`). 하나가 빠지면 나머지가
  초록인 채로 뚫린다. 부품 시험은 **이음매**(호스트키 검증 · 창 회수 · 수명)를 못 본다.
- ⚠ **화면 ≠ 실제가 승인의 최대 위험이다**([B-110]). Claude Code 는 문구의 **앞 세 줄만** 그린다 — 뒤에 적은 경고는 안 보인다([B-218]). 터널에는 명령이 없어 **바이트 수가 유일한 증적**이고 불변조건 8 이 적용되지 않는다.
- ⚠ **MCP 전송은 `stdio.ts` 의 `connectStdio` 로만 연다** — SDK 의 `serveStdio` 를 문 없이 쓰면 클라이언트의 능력을 모르는 채
  굳어 승인이 전부 막힌다(`stdio-order.test.ts`).
- ⚠ **`2026-07-28` 판에서 다시 온 요청의 인자는 견주기만 한다** — 핸들러에 넘기면 묻지 않은 명령이 돈다
  (`parking.test.ts` · [설계](docs/superpowers/specs/2026-12-27-b164-input-required-design.md) §2).
- ⚠ **술어는 복사하지 않고 호출한다** — 유니코드 정규화 · 제어문자 집합 · 인용기 · 호스트 id 비교 · 경로 정규형. 앞의 넷은
  `resolver-singleton.test.ts` 와 `structure-gates.test.ts` 가 사본을 세지만 **경로 정규형의 새 사본은 아무도 세지 않는다**.
- ⚠ **stdout 린트는 흔한 꼴만 막는다** — 변수에 담은 fd · 별칭 · `/dev/stdout` 은 지나간다([B-19] · `eslint.config.js` 의 주석).
  새는 것은 `test/integration/cli-smoke.test.ts` 가 뒤늦게 잡고, 그것은 `npm run check` 밖이다.

### 결정이다 — "고칠 것" 으로 보여도 되살리지 마라

바꾸려면 소유자에게 다시 묻는다. 까닭은 각 백로그 항목이 갖는다.

- **B-6** 교대 중복 `(a|aa)+` 는 부팅 **경고**다 · **B-40** `"/"` 는 전송 루트로 통과한다 · **B-105** 클라이언트 idle 30분은 상수다
- **B-95** `bytesReturned` 는 **원격이 낸 바이트**다 — 봉투 본문이 더 커도 정상이다
- **B-131** 상태 디렉터리 쓰기 권한은 위협 모델 밖이다(`GOVERNANCE.md` §2-1). 전송의 재해석 창과 로컬 천장의 한계도 닫지 않고
  선언했다(§2-2 · [메모](docs/superpowers/specs/2026-10-29-slice1c-owner-decisions.md)). 설정 디렉터리와 `identityFile` 은 **승인으로도 못 여는 천장**이다
- **B-76** 취약점 신고는 GitHub 비공개 신고로 받는다 — 그 스위치는 저장소 밖이라 기계가 못 센다
- **B-112** `trust remove` 는 만들지 않는다(재-TOFU 버튼이다) · **B-142** 커밋 전 훅을 두지 않는다
- **B-69** `CHANGELOG.md` 를 만들지 않는다 · **B-73** 커버리지를 재지 않는다 — 증거는 mutant 사멸이다
- **B-165** 모르는 오류로 죽을 때 감사에 결말을 대신 적지 않는다 — 명령이 어떻게 끝났는지 모른다
- **B-141** 감사 재시도 큐를 만들지 않는다 — 체인이 append-only 라 재시도가 구멍을 메우지 못한다
- **B-87** 미지원 셸 계열은 파이프라인과 `assemble` 이 **둘 다** 거부한다 — 겹친다고 하나를 지우지 않는다
- **B-212** 감사 파일은 명령을 **값 그대로** 적는다 — 눈으로 읽는 명령은 운영자 가이드 §7-3 이 준다

**공급망은 기계가 집행한다** — `repo-hygiene.test.ts` 가 `ci.yml` · `dependabot.yml` · `.npmrc` 의 **값 전부**와 잠금 파일의 출처를
센다. CI 를 고치면 그 시험의 표도 고친다. 의존은 게시한 지 두 주가 지난 버전만 쓴다(`HANDOFF.md`). 자동 병합은 켜지 않는다.

## 지도

| 파일 | 언제 |
|---|---|
| `docs/superpowers/WORKFLOW.md` | **어떻게 일하는가** — 단계·통과조건·문서 권한 배분 |
| `docs/superpowers/GOVERNANCE.md` | 불변조건 · 위협 모델의 경계 · 로드맵 |
| `docs/superpowers/plans/2026-12-26-audit-followup.md` | **무엇부터 하는가** — 순서 · 열린 항목의 주인 · 소유자 결정 |
| `docs/superpowers/backlog.md` | **열린 일의 진실원.** 착수 시 그 항목만 읽는다 |
| `docs/superpowers/specs/` | 설계 근거 — slice1(뼈대) · 1-B(승인) · 1-T(터널) · 1-C(전송) · B-164(새 MCP 판) |
| `docs/superpowers/plans/` 의 나머지 | 착지한 계획이다. **실물이 진실원**이고 근거를 볼 때만 연다 |
| `docs/superpowers/reviews/` | 검증·실측의 기록 |
| `docs/operator-guide.md` | 운영자가 보는 동작 — 오류 문장과 절차 |
| `CONTRIBUTING.md` · `docs/assets/render.py` | 외부 기여 안내 · 외부 문서의 그림을 만드는 곳(SVG 를 손으로 고치지 않는다) |
| `HANDOFF.md` | 환경 재현 — 툴체인 · 셸 · 편집 경로의 함정 (상태는 없다) |

`.claude/rules/` 는 해당 파일을 **Read 로 열 때** 붙는다 — 셸의 `cat` 으로 읽으면 안 붙는다. Grok 적대 검증은 `/grok-round`.

## 환경

Windows + Git Bash. 셸 동작을 적을 때는 **어느 셸로 쟀는지 함께 적는다** — 호스트에 없는 busybox ash 는 `test/docker/` 로 닿는다.
아래는 전부 **로컬이 초록인 채로** 틀리거나 파일을 잃는 함정이다. 절차는 `HANDOFF.md` 와 `rules/tdd-evidence.md` 가 갖는다.

- **테스트에 `/home/...` 같은 가짜 절대경로를 쓰지 마라** — `mkdtempSync(path.join(tmpdir(), …))` 를 쓴다.
- **보이지 않는 문자를 실물로 쓰지 마라** — 이스케이프나 `String.fromCharCode` 로 적는다. 파일은 **인코딩을 먼저 한 뒤** 바이트로 쓴다.
- **정규식 집합을 문자열로 적지 마라 — 리터럴로 적는다.** 백슬래시가 한 겹 삼켜지면 집합이 바뀐다.
- **`CI=true` 는 타입 인지 린트의 의미를 바꾼다** — `ESLint.lintText` 에 넘긴 가상 코드가 린트되지 않는다.
- **docker 를 부를 때는 `MSYS_NO_PATHCONV=1`** — Git Bash 가 컨테이너 안의 경로를 바꿔 버린다.
- **작업 폴더의 드라이브 글자가 소문자면 vitest 가 `no tests` 로 죽는다** — 변이가 죽은 것으로 읽지 마라.
