# 라운드106 — CI 액션 상향이 러너의 신뢰 경계나 관문을 바꾸는가 (1축 · 구현 후)

- **날짜**: 2026-12-26
- **축**: 단 하나 — **"checkout 5.1.0 → 7.0.1 · setup-node 5.0.0 → 7.2.0 이 우리 `ci.yml` 의 쓰임에서 자격증명 · 캐시 · 받아 오는 코드를 다르게 다루는가"**
- **대상**: PR #118 · #119 (`.github/workflows/ci.yml` 의 `uses:` 핀 여섯 줄)
- **수단**: `grok_build_delegate` · `sandbox: read-only` · 세션 `6de5e868-b9df-461b-bec1-fe61c093023d` · 두 액션의 옛 · 새 태그를 받아 소스 대조
- **기준선**: 핀의 SHA 는 `git ls-remote` 로 공식 태그와 같다. 둘 다 게시 후 2주가 넘었다(7월 20일 · 12월 2일).

## 판정

> `VERDICT: safe to merge — YES`

발견 없음. 우리 쓰임에 닿는 차이는 하나이고 좁아지는 쪽이다.

## 닿는 차이 — 토큰이 놓이는 자리 · 저자가 CI 로그로 확인

`persist-credentials` 기본값(`true`)은 그대로라 토큰은 여전히 잡이 끝날 때까지 남는다. 자리가 바뀐다:

    v5.1.0  git config --local http.https://github.com/.extraheader AUTHORIZATION: basic ***
    v7.0.1  git config --file $RUNNER_TEMP/git-credentials-<uuid>.config http.https://github.com/.extraheader …
            (작업 폴더의 .git/config 에는 그 파일을 가리키는 includeIf 만 남고, post 단계가 파일을 지운다)

작업 폴더를 통째로 읽거나 올리는 단계가 생겨도 토큰이 딸려 나가지 않는다.

## 무너지지 않은 것 (Grok · 소스 대조)

- **어느 커밋인가** — `ref` 를 안 주면 두 버전 모두 `github.ref` · `github.sha` 다. `fetch-tags` 기본값은 그대로 꺼짐.
- **어느 Node 인가** — `20.19` · `22.12` · `24` 의 해석이 같다. `allow-alpha` 는 기본 꺼짐이고, 새 `verifyNodeVersion` 은
  받은 바이너리의 버전이 다르면 던진다(fail closed).
- **캐시** — 키는 그대로 lockfile 해시이고 npm 은 접두 복원이 없다. `npm ci` 가 integrity 로 다시 거른다.
- `registry-url` 을 안 쓰므로 `.npmrc` 나 `NODE_AUTH_TOKEN` 이 생기지 않는다.

Grok 은 `src/` 만 읽었고 액션을 실행하지 않았다. 러너가 실제로 도는 것은 `dist/` 다 — 저자는 checkout 7.0.1 의 토큰 자리를
**실행 로그**로, setup-node 7.2.0 은 `verifyNodeVersion` 이 `dist/` 에 있는 것과 CI 다섯 잡이 초록인 것으로만 확인했다.

## 반박한 것

- "이 워크플로의 단계들은 이미 환경변수에 `GITHUB_TOKEN` 을 갖고 있다" — **아니다.** `ci.yml` 은 그것을 `env` 로 넘기지 않고
  `run` 단계의 로그에도 환경 블록이 없다. 판정은 이 문장에 기대지 않는다.
