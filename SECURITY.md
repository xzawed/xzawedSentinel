# Security Policy

**English** · [한국어](#보안-정책)

sentinel-ssh is a security tool. Its job is to make sure a model cannot change what runs on your servers. A way around that is a vulnerability, even when nothing crashes.

## Reporting a vulnerability

> [!IMPORTANT]
> **Do not open a public issue.** Use GitHub private vulnerability reporting: open the [Security tab](https://github.com/xzawed/xzawedSentinel/security) and choose **Report a vulnerability**. Only the maintainers can see it.

If that button is missing, open an issue that says only that you need a private contact. Leave out every detail of the problem.

A good report usually contains:

| Include | Example |
|:---|:---|
| The commit you tested | The output of `git rev-parse HEAD` |
| Your environment | Operating system, Node.js version, MCP client and its version |
| Steps to reproduce | The smallest configuration and request that show the problem |
| What you expected and what happened | "The approval prompt showed A, and the server ran B" |

Remove keys, passwords, host names and anything else you would not want to share.

## What happens next

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/disclosure-en-dark.svg">
  <img src="docs/assets/disclosure-en-light.svg" width="100%" alt="Five steps. Report: you file it privately on GitHub. Acknowledge: a maintainer confirms receipt. Reproduce: the behavior is reproduced. Fix: it is fixed with a regression test. Publish: the advisory goes out with credit.">
</picture>

One person maintains this project, so there is no guaranteed response time. The discussion, the fix and the advisory stay together in the private report until it is published. You are credited unless you ask not to be.

## Supported versions

The project is pre-alpha and has no releases. Fixes land on the `main` branch only, so please check that the problem still exists there before you report it.

## In scope

Any way to break one of the ten [security invariants](docs/superpowers/GOVERNANCE.md) (Korean) is a vulnerability. The [README](README.md) has a short English list. These are the places where a real bug is most likely to hide:

| Area | Report it if |
|:---|:---|
| **The command itself** | The bytes SSH executes differ from what policy checked, the audit log recorded or the approval prompt showed |
| **Approval** | Something runs, opens or transfers without the approval it needed, or after it was declined |
| **Vetting** | Code obtains execution approval without going through `vet`, or rebuilds a command afterwards |
| **Audit** | A command, tunnel or transfer starts although its audit entry could not be written |
| **Host keys** | A connection continues with a key that is unknown, changed or impossible to verify |
| **Configuration** | A configuration that should be rejected is accepted: a pattern with nested repetition, a path that is not in plain form, or a tenant name that escapes its directory |
| **File transfer** | A transfer reads or writes the configuration directory or a configured private key, even by winning a race |
| **Protocol output** | Anything other than an MCP message reaches stdout |

## Out of scope

| Not a vulnerability here | Why |
|:---|:---|
| Attacks that need write access to the state directory | Whoever has it can already replace the trusted host keys and rewrite the audit log |
| Another account that can write inside a remote transfer directory | It can swap a path between our check and the open, and SFTP offers no way to prevent that |
| A local process that swaps a directory under the local transfer root for a link during a transfer | The same kind of race, on your own machine |
| The remote SSH server itself | Please report it to the project that maintains it |
| An allowlist that permits too much | The operator chooses what may run |
| Problems already listed in the [backlog](docs/superpowers/backlog.md) (Korean) | They are known. A way to make one worse is still worth reporting |

These boundaries were chosen deliberately. [GOVERNANCE.md](docs/superpowers/GOVERNANCE.md) gives the reasoning, and section 4-5 of the [transfer design](docs/superpowers/specs/2026-10-29-slice1c-transfer-design.md) lists five narrower local limits. Both are in Korean.

---

# 보안 정책

[English](#security-policy) · **한국어**

sentinel-ssh는 보안 도구입니다. 서버에서 실행되는 내용을 모델이 바꿀 수 없게 하는 것이 이 도구의 일입니다. 그것을 우회하는 방법은 프로그램이 멈추지 않더라도 취약점입니다.

## 취약점 신고하기

> [!IMPORTANT]
> **공개 이슈를 열지 마세요.** GitHub의 비공개 취약점 신고를 이용해 주세요. [Security 탭](https://github.com/xzawed/xzawedSentinel/security)에서 **Report a vulnerability**를 누르면 됩니다. 관리자만 볼 수 있습니다.

그 버튼이 보이지 않으면, 비공개로 연락하고 싶다는 말만 적은 이슈를 열어 주세요. 문제의 내용은 적지 마세요.

신고에는 다음을 적어 주시면 좋습니다.

| 적을 것 | 예 |
|:---|:---|
| 확인한 커밋 | `git rev-parse HEAD`의 출력 |
| 환경 | 운영체제, Node.js 버전, MCP 클라이언트와 그 버전 |
| 재현 방법 | 문제가 드러나는 가장 작은 설정과 요청 |
| 기대한 동작과 실제 동작 | "승인 화면은 A를 보여 줬는데 서버에서는 B가 실행됐다" |

키, 비밀번호, 호스트 이름처럼 공유하고 싶지 않은 정보는 지워 주세요.

## 신고한 뒤의 절차

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/disclosure-ko-dark.svg">
  <img src="docs/assets/disclosure-ko-light.svg" width="100%" alt="다섯 단계입니다. 신고: GitHub에서 비공개로 접수. 접수 확인: 관리자가 받았음을 알림. 재현: 신고한 동작을 직접 재현. 수정: 재발을 막는 테스트와 함께 수정. 공개: 신고자를 밝혀 권고문을 게시.">
</picture>

한 사람이 관리하는 프로젝트라 답변 시한을 약속하지는 못합니다. 논의와 수정, 권고문은 공개할 때까지 비공개 신고 안에서 함께 다룹니다. 신고하신 분의 이름은 권고문에 밝힙니다. 원하지 않으시면 알려 주세요.

## 지원하는 버전

아직 프리알파 단계이고 릴리스가 없습니다. 수정은 `main` 브랜치에만 반영하므로, 신고하기 전에 `main`에서도 문제가 남아 있는지 확인해 주세요.

## 취약점에 해당하는 것

열 가지 [보안 불변조건](docs/superpowers/GOVERNANCE.md) 가운데 하나라도 깨뜨리는 방법은 모두 취약점입니다. 간추린 목록은 [README](README.ko.md)에 있습니다. 진짜 버그가 숨어 있을 가능성이 큰 곳은 다음과 같습니다.

| 영역 | 이런 일이 생기면 신고해 주세요 |
|:---|:---|
| **명령 자체** | SSH로 실행되는 바이트가 정책이 검사한 것, 감사에 기록된 것, 승인 화면에 나온 것 중 어느 하나와라도 다르다 |
| **승인** | 필요한 승인 없이, 또는 거부한 뒤에 실행되거나 터널이 열리거나 파일이 옮겨진다 |
| **실행 자격** | `vet`을 거치지 않고 실행 자격을 얻거나, 그 뒤에 명령을 다시 만든다 |
| **감사** | 감사 기록을 쓰지 못했는데도 명령, 터널, 전송이 시작된다 |
| **호스트 키** | 모르거나, 바뀌었거나, 확인할 수 없는 키로도 연결이 이어진다 |
| **설정** | 거부해야 할 설정을 받아들인다. 반복이 중첩된 패턴, 정규형이 아닌 경로, 디렉터리를 벗어나는 테넌트 이름이 그렇다 |
| **파일 전송** | 설정 디렉터리나 설정에 적힌 개인 키를 전송으로 읽거나 쓴다. 경쟁 상태를 이용한 경우도 포함한다 |
| **프로토콜 출력** | MCP 메시지가 아닌 것이 stdout으로 나간다 |

## 취약점에 해당하지 않는 것

| 해당하지 않는 것 | 이유 |
|:---|:---|
| 상태 디렉터리에 쓸 수 있어야 하는 공격 | 그 권한이 있으면 신뢰하는 호스트 키를 바꾸고 감사 기록을 다시 쓸 수 있습니다 |
| 원격 전송 디렉터리 안에 쓸 수 있는 다른 계정 | 검사한 뒤 여는 사이에 경로를 바꿀 수 있는데, SFTP에는 이를 막을 방법이 없습니다 |
| 전송 도중 로컬 전송 루트 아래의 디렉터리를 링크로 바꾸는 로컬 프로세스 | 같은 종류의 경쟁 상태가 내 PC에서 일어나는 것입니다 |
| 원격 SSH 서버 자체 | 그 서버를 관리하는 프로젝트에 신고해 주세요 |
| 지나치게 넓은 허용 목록 | 무엇을 실행해도 되는지는 운영자가 정합니다 |
| [백로그](docs/superpowers/backlog.md)에 이미 있는 문제 | 알고 있는 문제입니다. 그것을 더 나쁘게 만드는 방법은 알려 주세요 |

이 경계는 의도해서 정한 것입니다. 이유는 [GOVERNANCE.md](docs/superpowers/GOVERNANCE.md)에 있고, 로컬 쪽의 더 좁은 한계 다섯 가지는 [전송 설계](docs/superpowers/specs/2026-10-29-slice1c-transfer-design.md) §4-5의 표에 있습니다.
