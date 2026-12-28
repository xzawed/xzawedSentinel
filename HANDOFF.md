# 인수인계 — 다른 PC에서 이어서 작업하기

> **이 문서는 "클론 → 같은 환경" 까지만 다룬다.**
>
> 세션 로그도, **진행 상태도** 여기 쌓지 않는다. 무엇을 왜 고쳤는지는 커밋 메시지와
> `docs/superpowers/reviews/` 에 있고, 어디까지 왔는지는 [CLAUDE.md](CLAUDE.md) 「지금」이
> 갖는다 — 두 곳에 쓰면 한쪽이 낡고, **최종 갱신일만 최신인 거짓 문서**가 된다.
> 실제로 그렇게 됐다: 2026-08-13 갱신 표기를 달고 "Task 4 완료 · 380 tests" 라고
> 말하고 있었다 — 그때 실물은 "6 완료 · 592 tests" 였다. 그 사고를 막으려고 이 형태로 줄였다.

## 1. 환경 재현

```bash
git clone https://github.com/xzawed/xzawedSentinel.git
cd xzawedSentinel
npm ci --ignore-scripts          # 락파일 그대로. --ignore-scripts 필수 (공급망)
npm run check                    # 전부 초록이 정상
```

`package-lock.json` 은 커밋돼 있다. **의존 상향은 반드시 별도 커밋으로만 한다**(B-17).

`npm run test:integration` 은 **Docker 를 요구한다.** 없으면 컨테이너가 필요한 시험만 건너뛰고
`npm test`(unit)는 영향받지 않는다. `npm run check` 는 이것을 포함하지 않는다 —
컨테이너를 띄우느라 몇 분이 걸린다. 이미지와 픽스처 키쌍은 하네스가 **처음 돌 때 자동으로**
만든다(별도 준비 없음). 키쌍은 `test/docker/.keys/` 이고 `.gitignore` 가 막는다.

### 버전의 제약

버전은 `package-lock.json` 이, 도는 Node 의 범위는 `engines.node` 와 `ci.yml` 의 행렬이 갖는다. 여기는 까닭만 적는다.

vitest 를 2.x 로 내리면 `test.projects` 문법이 깨지고 npm audit critical 1건이 되살아난다(B-17).
`engines.node` 의 하한은 vitest 가 끌어오는 vite 8 이 Node 22 에서 요구하는 하한이다. vite 는 20.19 도 받지만 20 은 지원이 끝나 뺐다 —
CI 가 더는 재지 않는다.
하한을 `>=20` 이라 적었을 때는 20.0~20.18 에서 **조용히 통과**했다(B-56, 실측으로 고쳤다).

⚠ **Windows 에서는 22 의 최신 패치를 쓴다.** 22.12~22.16 은 파일의 정체를 제대로 말하지 않아 전송이 거부되고 유닛 백여 개가 빨갛다(실측 22.12.0).
CI 의 22.12 는 리눅스이고, Windows 에서는 잠금 시험 세 파일만 돌린다.

### ⚠ 락파일을 갱신하려면 **npm 11 이 필요하다**

`npm 10.9.3` 은 락파일에서 플랫폼별 꾸러미의 `libc` 줄을 지운다(실측 2026-12-28 — TypeScript 하나를 올렸는데 열 곳이 빠졌다).
vitest 4.x 일 때는 그 arborist 가 peer 그래프에서 죽기까지 했다(vitest 5.1.2 는 죽지 않는다). 실측(2026-09-13):

```
npm install --ignore-scripts --package-lock-only vitest@4.1.11
npm error Cannot read properties of null (reading 'edgesOut')
  at #loadPeerSet (…/arborist/lib/arborist/build-ideal-tree.js:1289:38)
```

**이 저장소 문제가 아니다** — 아무것도 없는 빈 디렉터리에 `vitest` 만 넣어도 같다.
그리고 **4.1.11 만의 문제도 아니다**: 같은 자리에서 `vitest@4.1.10` 도 똑같이 죽는다.
지금 락파일은 다른 npm 이 만든 것이다. `npm 11` 은 같은 명령이 그대로 통한다.

그래서 [B-74] 가 "`npm audit fix` 와 `npm update --package-lock-only` 가 둘 다 죽었다" 로
적고 멈춰 있었다. **우회로는 이것이다**:

```bash
# 갱신은 npm 11 로. <두 주 전> 은 2026-01-31 같은 날짜다
npx -y npm@11.19.0 install --ignore-scripts --package-lock-only --before=<두 주 전> <이름>@<버전>
# 출하되는 것(ssh2 · zod · MCP SDK)은 -w packages/core 나 -w packages/mcp-server 를 붙인다. 빼면 루트에 새 의존이 생긴다
npm ci --ignore-scripts                                           # 설치는 아무 npm 이나
```

**게시한 지 두 주가 안 된 버전은 쓰지 않는다**(소유자 결정 2026-10-27). 훔친 계정으로 올린 악성 버전은 대개 며칠 안에 내려간다.
`--before` 가 함께 딸려 오는 것까지 그날 앞의 것으로 묶는다 — 직접 올리는 것만 보면 딸려 온 새 버전을 놓친다.
dependabot 은 `cooldown` 으로 같은 만큼 기다린다. 보안 권고를 닫는 상향이 두 주를 못 기다리면 소유자에게 묻는다.

⚠ **`npx` 는 그 자체가 다운로드 후 실행이다.**
`.npmrc` 의 `ignore-scripts=true` 가 **받아 온 패키지의 lifecycle 은 막지만**,
받아 온 **bin 은 그대로 실행된다**(실측: `npm exec` 은 `.npmrc` 가 있어도 bin 을
돌린다 — npx 의 본질이다). 그래서 **버전을 핀한다**: `npm@11` 은 "오늘의 npm 11" 이고
`npm@11.19.0` 은 이 저장소가 검증한 그 바이너리다. 자주 갱신한다면 `npm i -g npm@11.19.0`
으로 한 번만 받아 두는 편이 낫다.

`npm ci` 는 **락파일을 그대로 설치하고 peer 를 다시 풀지 않으므로** npm 10 에서도 돈다
(실측: npm 10.9.3 · `added 166 packages` · `found 0 vulnerabilities`). CI 가 `npm ci` 만
쓰는 이유가 그것이기도 하다.

### 셸·컨테이너 검증 환경

보안 경계가 POSIX 인용기라 **실제 셸**로만 증명된다. 호스트(Windows + Git Bash) 실측:

| 셸 | 호스트에서 | 컨테이너에서 |
|---|---|---|
| `dash` | ✅ `/usr/bin/dash` | ✅ `/usr/bin/dash` — **alpine 은 `/bin/dash` 가 아니다** |
| `bash` | ✅ `/usr/bin/bash` | ✅ `/bin/bash` |
| `busybox ash` | ❌ 없음 | ✅ `/bin/ash` — busybox 1.37.0 |
| Docker | ✅ Desktop 29.7.2 (linux/x86_64) | — |

셸 동작을 문서에 적을 때는 **어느 셸의 어느 버전으로 쟀는지 함께 적는다**(5축 감사 M-2).

#### Docker 함정 — 전부 실측이고, 전부 조용히 틀린다

이 넷은 **실패하지 않고 엉뚱한 것을 시험하게 만든다.** 하네스가 이미 다 처리하지만,
새로 무언가를 만들 때 같은 함정에 빠지지 않도록 남긴다.

| 함정 | 증상 | 대응 |
|---|---|---|
| **Git Bash 경로 변환** | `/bin/ash` → `C:/Program Files/Git/usr/bin/ash` 로 바뀌어 `docker run` 이 죽는다 | **모든 docker 호출에 `MSYS_NO_PATHCONV=1`** |
| **`docker logs` 는 stderr** | sshd 출력이 stdout 에 없어 준비 대기가 **영원히** 기다린다 | `spawnSync` 로 stdout+stderr 를 **둘 다** 읽는다 |
| **`docker restart` 가 `-P` 포트를 재할당** | "호스트키가 바뀌었다" 시험이 조용히 "연결이 안 된다" 시험이 되고 `SSH_CONNECT_FAILED` 가 나온다 | 재시작 뒤 **포트를 다시 읽는다** |
| **빌드 레이어의 `ssh-keygen -A`** | 그 이미지의 **모든 컨테이너가 같은 호스트키**를 써서, 교차 등록이 불일치가 아니라 **일치**가 된다 | 키는 **기동 시점**에 만든다 |

그 밖에 알아 둘 것:

- **OpenSSH 10.3 은 exec 명령 텍스트를 로그하지 않는다** — `LogLevel DEBUG3` 로도 안 남는다.
  "서버가 무엇을 받았나" 는 서버 로그로 못 본다. `ssh2.Client.prototype.exec` 감시가 대안이다.
- **sshd 는 `$0` 을 basename 으로 준다** — `/usr/bin/dash` 가 아니라 `dash`.
- **통합 테스트는 `dist` 와 `src` 를 섞으면 안 된다**(B-90). `@sentinel-ssh/core` 와
  `packages/core/src` 를 함께 import 하면 `Vetted` 의 WeakMap 과 `SentinelError` 클래스가
  **서로 다른 모듈 인스턴스**가 되어 `NOT_VETTED` 가 나고 `instanceof` 가 거짓이 된다.
  경계가 설계대로 작동한 것이다 — `test/integration/` 은 전부 `src` 경로를 쓴다.

### 소문자 드라이브 글자 — vitest 가 `no tests` 로 죽는다

`cmd.exe` 에서 `cd /d d:\...` 처럼 소문자로 들어가면 시험이 하나도 돌지 않고 종료코드 1 이 난다. Git Bash 와 PowerShell 은
경로를 대문자로 고쳐 주어 안 보인다. 자식 프로세스를 띄우는 도구가 소문자 경로를 주면 변이 시험에서 **사멸로 오독된다.**
대문자로 들어간다 — `vitest.config.ts` 의 `root` 를 대문자로 바꾸는 것으로는 고쳐지지 않는다(실측).

### `CI=true` — 타입 인지 린트가 말을 바꾼다

`@typescript-eslint/typescript-estree` 의 `parseSettings/inferSingleRun.js` 는
**`process.env.CI === 'true'` 면 single-run 모드**를 고른다(주석에 그렇게 적혀 있다:
"Default to single runs for CI processes"). single-run 의 타입 인지 경로는 **디스크의
파일**로 TS 프로그램을 만들기 때문에, `ESLint.lintText(code, { filePath })` 로 넘긴
**가상 코드가 린트되지 않고 메시지 0개**가 돌아온다.

    리눅스 컨테이너 node:22, 같은 트리·같은 명령

    CI=true   npm run check   → lintText 단언 실패 3/3   (messages: [])
    CI 미설정  npm run check   → 통과 3/3
    풀(forks·threads)          → 무관. 갈리는 것은 환경변수 하나다

**호스트에서는 영원히 초록이고 CI 에서만 빨갛다.** 「로컬이 초록인 채로 CI 세 버전이
전부 죽는다」의 두 번째 얼굴이다(첫 번째는 가짜 절대경로).

처방: **가상 코드를 실재 경로에 린트하지 마라.** 판정을 둘로 가른다 —
경로 → 규칙 매핑은 `ESLint.calculateConfigForFile`(환경 무관), 옵션 → 거부는
`Linter.verify`(파일시스템·타입 프로그램 없음). 그 쌍은 두 조건에서 같은 답을 낸다.

⚠ **이 축을 건드린 테스트는 컨테이너에서 `CI=true` 로 한 번 돌린다:**

    MSYS_NO_PATHCONV=1 docker run --rm -e CI=true -v "//d/Source/xzawedSentinel:/src:ro" \
      -w / node:22 bash -c 'mkdir -p /w && cd /src && tar cf - --exclude=node_modules . \
      | (cd /w && tar xf -); cd /w && npm ci --ignore-scripts && npm run check'

### 편집 경로의 함정 — 이 저장소가 파일 하나를 날린 자리

도구가 소스를 고치는 경로에는 두 개의 칼날이 있고, **겹치면 파일이 사라진다.**

**① 이스케이프 표기의 백슬래시가 한 겹 삼켜진다.** 편집 문자열이 셸·힙독·중간
도구를 거치면서 `\\uD800` 이 `\uD800` 이 되고, 파이썬은 그것을 **실제 고립
서로게이트 한 글자**로 읽는다. 그 문자는 UTF-8 로 인코딩할 수 없어 쓰기가 죽는다.

    처방: 소스에 넣을 보이지 않는 문자는 `String.fromCharCode(0xd800)` 로 만든다.
          런타임 값은 같고 소스는 순수 ASCII 로 남아 이 경로 전체를 우회한다.

**② `open(p, 'w')` 는 쓰기 전에 파일을 자른다.** ①의 인코딩 예외는 **자른 뒤에**
나므로 결과는 "예외 + 0바이트 파일" 이다. 실측: `packages/core/test/config.test.ts`
가 985줄에서 0줄이 됐다(커밋 전이라 `git checkout` 으로 복원). 경위는 `reviews/` 에 있다.

    처방: encode → `.tmp` 에 바이트 쓰기 → `os.replace` 순서로만 고친다.
          인코딩이 실패하면 원본은 손도 대지 않은 상태로 남는다.

⚠ **이 저장소의 위생 게이트는 ①을 사후에 잡는다**(`repo-hygiene` 이 `Cc`·`Cf`·줄
구분자를 전수로 센다). 그러나 **게이트는 커밋된 것만 본다** — 편집 중 파일이 비는
사고는 그 앞에서 일어난다.

## 2. 어디까지 왔고, 다음에 무엇을 하나

**여기 적지 않는다.** 사람이 읽는 자리는 [CLAUDE.md](CLAUDE.md) 「지금」 하나다.
A단계의 진행 상태는 그 계획이 선언한 산출물과 파일시스템의 대조가 진실원이고,
[`wbs-status.test.ts`](packages/core/test/wbs-status.test.ts) 가 둘을 대조하므로
갈리면 `npm run check` 가 빨강이 된다. 다른 계획의 상태는 기계가 세지 않는다.

일이 흘러가는 방식과 각 단계의 통과조건은
[WORKFLOW](docs/superpowers/WORKFLOW.md) 가 갖는다. 문서별 권한 배분표도 거기 §4 다.
프로젝트 규약은 [CLAUDE.md](CLAUDE.md) 가 매 세션 자동으로 싣고,
경로별 규칙(`.claude/rules/`)은 해당 파일을 열 때 붙는다.
