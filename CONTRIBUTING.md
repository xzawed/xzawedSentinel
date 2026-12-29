# Contributing

**English** · [한국어](#기여-안내)

Thank you for taking the time to help. Bug reports, documentation fixes and small pull requests are welcome in English or Korean.

> [!IMPORTANT]
> **Found a security problem?** Do not open an issue or a pull request. Report it privately as described in [SECURITY.md](SECURITY.md).

## Where to start

| You want to | Do this |
|:---|:---|
| Report a bug | Open an issue with the commit, your environment and the steps to reproduce it |
| Fix a typo or a small bug | Open a pull request directly |
| Add a feature or change behavior | Open an issue first, so we can agree on the approach |
| Change anything that touches a security invariant | Open an issue first. The owner must decide before any code is written |

The ten security invariants are listed in the [README](README.md#security-model). Pull requests that weaken one without a prior decision will not be merged, however useful the feature is.

## Set up

You need Node.js 22.12 or later (22.17 or later on Windows) and Git. The integration tests also need Docker.

```bash
git clone https://github.com/xzawed/xzawedSentinel.git sentinel-ssh
cd sentinel-ssh
npm ci --ignore-scripts
npm run check
```

Always keep `--ignore-scripts`. It stops install scripts in dependencies from running on your machine. If `npm run check` passes, you are ready.

## Make a change

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/contribution-en-dark.svg">
  <img src="docs/assets/contribution-en-light.svg" width="100%" alt="Five steps. Discuss: open an issue first if it touches security. Test: write a test and watch it fail. Change: make the smallest change that passes. Check: run npm run check. Review: open a pull request, and the owner merges it.">
</picture>

**Watch the test fail before you fix the code.** A test that has never failed proves nothing. If you add a protection, remove it for a moment and confirm that a test notices.

| Command | What it covers | When to run it |
|:---|:---|:---|
| `npm run check` | Types, lint and unit tests | Before every commit |
| `npm run test:integration` | Real round trips against `sshd` in Docker | When you touch quoting, connections, tunnels, transfers or any other security boundary |
| `npx vitest run --project unit <file>` | One unit test file | While you work |

## Rules the tests enforce

| Rule | Reason |
|:---|:---|
| Nothing writes to stdout | A single stray line breaks the MCP connection. Use stderr |
| `packages/core` does not import MCP | The core has to stay usable without it |
| No password authentication | It is a permanent decision |
| Dependencies stay pinned in the lockfile | It protects the supply chain |
| The three READMEs match | They must have the same sections, links, images and commands. Update all three together |

The images in `docs/assets/` are generated. Edit `docs/assets/render.py` and run it again instead of editing an SVG by hand. The instructions are at the top of that file.

## Open a pull request

1. Work on a branch, never on `main`.
2. Keep one topic per pull request.
3. Explain what changes for the user and why.
4. Paste the output of the checks you ran.
5. Wait for CI. Every required check must pass.

The owner reviews and merges. Comments in the code, commit messages and internal documents are in Korean, but you may write yours in English.

## License

By contributing, you agree that your work is licensed under the [Apache License 2.0](LICENSE), the same license as the project.

---

# 기여 안내

[English](#contributing) · **한국어**

시간을 내어 도와주셔서 고맙습니다. 버그 신고, 문서 수정, 작은 PR을 환영합니다. 한국어와 영어 모두 괜찮습니다.

> [!IMPORTANT]
> **보안 문제를 찾으셨나요?** 이슈나 PR을 열지 마세요. [SECURITY.md](SECURITY.md)에 적힌 대로 비공개로 신고해 주세요.

## 어디서 시작할까요

| 하고 싶은 일 | 방법 |
|:---|:---|
| 버그 신고 | 커밋, 환경, 재현 방법을 적어 이슈를 엽니다 |
| 오타나 작은 버그 수정 | 바로 PR을 엽니다 |
| 기능 추가나 동작 변경 | 먼저 이슈를 열어 방향을 맞춥니다 |
| 보안 불변조건에 닿는 변경 | 먼저 이슈를 엽니다. 코드를 쓰기 전에 소유자의 결정이 필요합니다 |

열 가지 보안 불변조건은 [README](README.ko.md#보안-모델)에 있습니다. 소유자의 사전 결정 없이 불변조건을 약하게 만드는 PR은 기능이 아무리 유용해도 병합하지 않습니다.

## 개발 환경 준비

Node.js 22.12 이상(Windows는 22.17 이상)과 Git이 필요합니다. 통합 테스트에는 Docker도 필요합니다.

```bash
git clone https://github.com/xzawed/xzawedSentinel.git sentinel-ssh
cd sentinel-ssh
npm ci --ignore-scripts
npm run check
```

`--ignore-scripts`는 빼지 마세요. 의존 패키지의 설치 스크립트가 내 PC에서 실행되는 것을 막습니다. `npm run check`가 통과하면 준비가 끝난 것입니다.

## 변경하기

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/contribution-ko-dark.svg">
  <img src="docs/assets/contribution-ko-light.svg" width="100%" alt="다섯 단계입니다. 논의: 보안에 닿으면 이슈부터 등록. 테스트: 테스트를 쓰고 실패를 눈으로 확인. 수정: 통과하는 데 필요한 만큼만 변경. 검사: npm run check 실행. 검토: PR을 열면 소유자가 병합.">
</picture>

**코드를 고치기 전에 테스트가 실패하는 것을 눈으로 확인하세요.** 한 번도 실패한 적 없는 테스트는 아무것도 증명하지 못합니다. 방어 코드를 넣었다면 잠깐 지워 보고, 테스트가 그것을 알아차리는지 확인하세요.

| 명령 | 확인하는 것 | 실행할 때 |
|:---|:---|:---|
| `npm run check` | 타입, 린트, 단위 테스트 | 커밋하기 전마다 |
| `npm run test:integration` | Docker로 띄운 진짜 `sshd`와의 왕복 | 따옴표 처리, 연결, 터널, 파일 전송 등 보안 경계를 건드렸을 때 |
| `npx vitest run --project unit <파일>` | 단위 테스트 파일 하나 | 작업하는 동안 |

## 테스트가 지키는 규칙

| 규칙 | 이유 |
|:---|:---|
| stdout에는 아무것도 쓰지 않는다 | 한 줄만 섞여도 MCP 연결이 끊깁니다. stderr를 쓰세요 |
| `packages/core`는 MCP를 가져오지 않는다 | 핵심 패키지는 MCP 없이도 쓸 수 있어야 합니다 |
| 비밀번호 인증을 넣지 않는다 | 영구적인 결정입니다 |
| 의존 패키지는 잠금 파일에 고정한다 | 공급망을 보호합니다 |
| README 세 벌은 서로 맞아야 한다 | 절, 링크, 그림, 명령이 같아야 합니다. 셋을 함께 고치세요 |

`docs/assets/`의 그림은 스크립트로 만듭니다. SVG를 손으로 고치지 말고 `docs/assets/render.py`를 고친 뒤 다시 실행하세요. 방법은 그 파일의 맨 위에 있습니다.

## PR 열기

1. `main`이 아닌 브랜치에서 작업합니다.
2. PR 하나에는 주제 하나만 담습니다.
3. 사용자에게 무엇이 왜 달라지는지 설명합니다.
4. 실행한 검사의 출력을 붙입니다.
5. CI를 기다립니다. 필수 검사를 모두 통과해야 합니다.

검토와 병합은 소유자가 합니다. 코드의 주석과 커밋 메시지, 내부 문서는 한국어로 쓰지만 영어로 쓰셔도 됩니다.

## 라이선스

기여하시면 그 내용을 프로젝트와 같은 [Apache License 2.0](LICENSE)으로 배포하는 데 동의하신 것으로 봅니다.
