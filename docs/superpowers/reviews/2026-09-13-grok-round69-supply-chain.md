# 라운드69 — 공급망 규칙의 **집행자는 누구인가** (B-74 착지 직후)

- **대상**: `.github/workflows/ci.yml` · `package.json` · 락파일의 스크립트 표면 ·
  `test/docker/` · `.npmrc` 의 **부재**
- **수단**: `grok_build_delegate` · `sandbox: read-only` · **1축**
- **시점**: [B-74] 를 닫으며 dev 축까지 audit 게이트를 넓힌 직후. 그런데 `CLAUDE.md` 가
  **"`--ignore-scripts` 필수 (공급망)"** 이라고 못박은 것을 **기계가 집행하는지는 안 봤다.**
- **판정**: `DOC-ONLY — CI flagged; local has no .npmrc`

## 판정 요약

| ID | 주장 | 저자 실측 | 처리 |
|---|---|---|---|
| P1-1 | `.npmrc` 부재 — 맨손 `npm install` 이 스크립트를 돌린다 | **재현됨** | 채택 |
| P2-1 | `npx`/`npm exec` 가 받아 온 패키지의 lifecycle 을 돈다 | **재현됨** | 채택(부분) |
| Q5 | (저자 발견) CI 게이트 범위를 세는 자리가 없다 | **생존한 변이** | 채택 |

---

## P1-1 · `.npmrc` 가 없다 — HIGH · 채택

**규칙이 말하는 것.** `CLAUDE.md` · `README` · `README.ko` · `HANDOFF` · 운영자 가이드가
**전부** `npm install --ignore-scripts` 를 적는다. `ci.yml` 은 *"`npm ci --ignore-scripts`
는 협상 대상이 아니다"* 라고 쓴다.

**실제.** `git ls-files | grep npmrc` → **0건**. `npm config get ignore-scripts` → `false`.
즉 규칙의 집행자는 **사람의 기억**이었다. 실측(npm 10.9.3, 임시 디렉터리에 postinstall 을
가진 의존 하나):

```
npm install (맨손)                              X 스크립트 실행됨
npm install --ignore-scripts                    O 실행 안 됨
.npmrc ignore-scripts=true + 맨손 install       O 실행 안 됨
```

**Grok 이 유용하게 틀리지 않은 지점.** 프롬프트가 "문서에 맨손 `npm install` 이 있는지 세라"
고 요구했고, Grok 은 **없다**고 답했다. 저자가 전수로 재확인했다 — 살아 있는 문서 다섯 곳은
전부 플래그를 붙이고 있고, 맨손은 `archive/` 의 동결 문서 둘뿐이다. **즉 이 구멍은 "문서가
잘못 안내한다" 가 아니라 "문서가 옳은데 집행자가 없다" 이다.** 그 구분이 수정의 모양을 정했다 —
문서를 고치는 것이 아니라 `.npmrc` 를 두는 것.

그리고 이것은 **새 발견이 아니다.** 2026-08-10 거버넌스 리뷰가 이미 *"가능하면 ignore-scripts
기본"* 을 권고했다. 권고가 문서에만 남아 13개월을 갔다.

**안전한 근거를 재 봤다** (`.npmrc` 가 우리 것을 끄면 빌드가 절반만 되고 초록이다):

- 루트·`packages/*` 에 `prepare`·`prepack`·`install` 계열 스크립트 **0개** — 테스트가 지킨다.
- 락파일에서 `hasInstallScript` 인 것은 셋뿐이고 전부 **선택적 네이티브 가속**이다:
  `ssh2`(optional native crypto, fail-open) · `cpu-features`(optional) · `fsevents`(optional dev).
  이 저장소는 처음부터 그것 없이 돌아 왔다.
- `npm run check` · `npm ci --ignore-scripts` · 맨손 `npm ci` 전부 초록으로 확인했다.
- ⚠ `ignore-scripts` 는 **lifecycle 만** 끈다. 명시적으로 부른 `npm run check` 는 그대로 돈다.

**문서의 `--ignore-scripts` 는 남겨 뒀다** — `.npmrc` 가 없는 체크아웃에서도 규칙이 읽혀야
하고, 명시가 기본값보다 강하다.

## P2-1 · `npx` 는 그 자체가 다운로드 후 실행이다 — HIGH · 부분 채택

**실측** (npx 캐시를 매 시행마다 비웠다 — 캐시 적중이면 lifecycle 이 안 돌아 **거짓 초록**이 된다):

```
npm exec (맨손)                          X lifecycle 실행됨   bin 출력 "bin-ok"
.npmrc ignore-scripts=true + npm exec    O lifecycle 안 됨    bin 출력 "bin-ok"
npm exec --ignore-scripts                O lifecycle 안 됨    bin 출력 "bin-ok"
```

즉 `.npmrc` 는 **npx 경로의 lifecycle 도 닫는다.** 닫히지 않는 것은 **받아 온 bin 의 실행**
이고, 그것은 결함이 아니라 `npx` 의 정의다.

**이 발견이 지목한 것이 저자가 바로 앞 커밋에서 쓴 줄이다.** `HANDOFF` 의
`npx -y npm@11 install …` — 락파일 갱신 우회로로 적은 그 줄이 "오늘의 npm 11" 을 받아
실행한다. `npm@11.19.0` 으로 **핀하고**, npx 가 무엇인지 그 자리에 적었다. 자주 갱신한다면
전역 설치가 낫다는 것도 함께.

## Q5 · CI 게이트 범위를 세는 자리가 없다 — 저자 발견 (생존한 변이)

mutation 을 돌리다 나왔다. **`ci.yml` 의 dev 축 audit 줄을 지워도 전부 초록**이었다 —
`ci.yml` 을 읽는 테스트가 **하나도 없었기 때문이다**(실측: `--include=*.test.ts` 로 grep 0건).

그 줄은 지금 백로그와 커밋 메시지가 *"dev 축까지 넓혔다"* 고 주장하는 대상이다. 주장하는
성질에 집행자가 없으면 조용히 거짓이 된다 — `CLAUDE.md` 다섯째 규칙 그대로다.

**좁게 잡았다.** YAML 모양 전반을 고정하면 워크플로를 못 고치게 된다. 세는 것은 둘뿐이다:
audit 잡이 **두 범위를 다 도는가**, 그리고 **모든 설치 단계가 `--ignore-scripts` 를 붙이는가**.

---

## 무너지지 않은 것

Grok 이 file:line 과 함께 닫혀 있다고 보고했고 저자가 확인한 것:

- **CI 세 잡 전부** `npm ci --ignore-scripts` 다 (`ci.yml:48` · `:65` · `:96`).
  `apt`·`curl|sh` 로 무언가를 들이는 단계는 **없다**.
- **Docker 하네스는 npm 을 안 쓴다** — `test/docker/Dockerfile.sshd` 는 `apk add
  openssh-server dash bash` 뿐이고 컨테이너 안에 node 의존이 들어가지 않는다.
- **git hook 은 `.sample` 뿐이다.**
- `npm run` 이 `node_modules/.bin` 의 바이너리를 부르는 것은 **정상이고 lifecycle 이 아니다.**
- 워크스페이스 매니페스트 셋 모두 lifecycle 스크립트 0개.

⚠ **남은 것 하나를 적는다.** `actions/checkout@v5` · `actions/setup-node@v5` 는 **떠 있는
태그**이고 SHA 핀이 아니다. Grok 이 지적했고 사실이다. 이번에 손대지 않았다 — 액션 핀은
공급망 결정이고 갱신 부담이 따르므로 **소유자 판단**이다([B-134] 의 이웃 항목).

## mutation

커밋 뒤에 걸었다. 치환기는 대상이 없으면 exit 9 로 끝난다.

| 변이 | 결과 | 문 테스트 |
|---|---|---|
| Q1 `.npmrc` 를 통째로 지운다 | **사멸** (2건) | 「추적되고 있다」 · 「ignore-scripts=true 를 켠다」 |
| Q2 `ignore-scripts=false` | **사멸** | 「ignore-scripts=true 를 켠다」 |
| Q3 설정을 주석 처리(있는 척) | **사멸** | 같음 |
| Q4 `prepare` 스크립트를 하나 넣는다 | **사멸** | 「lifecycle 스크립트가 없다」 |
| Q5 CI 의 dev 축 audit 줄 제거 | **생존 → 게이트 신설 후 사멸(Q5b)** | 「좁히면 빨개진다」 |
| Q6 한 잡에서 `--ignore-scripts` 제거 | **사멸** | 「모든 설치 단계가…」 |

**Q5 가 이 라운드에서 가장 값진 것이다** — Grok 이 준 축이 아니라 **그 축을 닫은 뒤 돌린
mutation** 이 찾았다. 사후 검증은 수정 이후에도 한 번 더 돈다.

## 저자가 틀린 것 — 기록해 둔다

게이트 코드를 쓰면서 정규식 `\b` 가 셸 heredoc 을 거치며 **백스페이스 문자(U+0008)** 로
접혔고, 그것이 소스에 그대로 들어갔다. **저장소의 `repo-hygiene` C0 게이트가 잡았다** —
그 게이트가 존재하는 이유가 정확히 그것이다(git·grep 이 파일을 통째로 숨긴다).
도구 경유 편집에서 역슬래시는 한 겹 먹힌다 — 소스에 남을 역슬래시는 치환기 쪽에서 만든다.

## 백로그

[B-74] `DONE` — dev 의존 셋 상향 + 게이트 확장 + `.npmrc` 집행자.
[B-134] 신설 — 의존 **자동 상향 PR**(dependabot.yml · renovate)을 켤 것인가는 소유자 결정.
