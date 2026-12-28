# Security Policy

`sentinel-ssh` is a security tool. Its purpose is not "let a model run commands" but
**"make it impossible for the model to change what runs."** A way around that is a
vulnerability, even when nothing crashes.

## Reporting a vulnerability

**Do not open a public issue.**

Use **GitHub private vulnerability reporting** — the repository's **Security** tab →
**Report a vulnerability**. It goes to the maintainers only, and the discussion, the fix
and the advisory all stay in one place until it is published.

> If the **Report a vulnerability** button is missing, the maintainers have not switched it
> on. Open an issue that says only that you need a private contact — **no details**.
>
> **Known open issues are listed in the [backlog](docs/superpowers/backlog.md)** (Korean).
> They need no private report, but a way to make one of them worse does.

## What counts

Any way to reach one of the ten security invariants in
[CLAUDE.md](CLAUDE.md) is in scope. The ones that most often hide a real bug:

- Bytes that reach `ssh2.exec` differ from what policy and the audit chain saw
  (invariant 8 — single wire truth).
- Anything that produces a `Vetted` value without going through `vet`, or that reassembles
  an operation after it was vetted.
- Execution with no `audit.begin`, or a tunnel opened or a file transferred when the append
  failed (invariant 1).
- A host key that is unknown, mismatched or impossible to verify (unreadable trust store,
  malformed key) and does not hard-fail (invariant 2).
- A configuration that should be rejected at boot but loads — dead rules, non-canonical
  paths, tenant escape (invariant 9).
- Anything written to stdout outside the MCP protocol frame (invariant 10) — one line
  kills the stdio transport.

Out of scope: the remote SSH server itself, the operator's own allowlist choices, and
anything that requires write access to the state directory — that last one is a stated
limit of the threat model, not an oversight. See
[GOVERNANCE.md](docs/superpowers/GOVERNANCE.md).

Two limits of file transfer are stated the same way (GOVERNANCE.md §2-2) and are out of scope:

- a remote transfer root that accounts other than the SSH user can write to — they can swap a
  path between our check and the open, or plant a hard link, and SFTP gives no way to stop it;
- a local process that swaps a directory under the local transfer root for a link between our
  check and the open.

Five narrower limits of the local side are accepted as well. They are listed, in Korean, in
section 4-5 of the
[transfer design](docs/superpowers/specs/2026-10-29-slice1c-transfer-design.md).

Reading or writing the configuration directory or any configured private key through a
transfer **is** in scope, even with such a race.

## What to expect

A report is acknowledged, reproduced, and fixed with a test that fails without the fix.
The reasoning is recorded in `docs/superpowers/reviews/` the same way an adversarial
review round is. Credit is given unless you ask otherwise.

---

# 보안 정책 (한국어)

**공개 이슈를 열지 마라.** 저장소의 **Security** 탭 → **Report a vulnerability**
(GitHub 비공개 취약점 신고)를 쓴다.

**Report a vulnerability** 버튼이 없으면 관리자가 그 기능을 켜지 않은 것이다. 비공개 연락이 필요하다는 말만
적은 이슈를 열어라 — **내용은 적지 않는다.**

**이미 아는 열린 문제는 [백로그](docs/superpowers/backlog.md)에 있다.** 비공개로 알릴 필요는 없지만, 그것을 더
나쁘게 만드는 방법은 알려 달라.

무엇이 취약점인가: [CLAUDE.md](CLAUDE.md) 의 **보안 불변조건 10개** 중 하나에 닿는
경로면 전부다. 상태 디렉터리 쓰기 권한을 가진 공격자는 **위협 모델 밖**이고 그것은
누락이 아니라 명시된 한계다([GOVERNANCE.md](docs/superpowers/GOVERNANCE.md)).

파일 전송의 한계 둘도 같은 방식으로 선언했고(GOVERNANCE.md §2-2) 범위 밖이다:

- 원격 전송 루트를 SSH 사용자 말고 다른 계정도 쓸 수 있는 경우 — 검사와 열기 사이에 경로를 바꾸거나 하드 링크를 심을 수
  있고, SFTP 에는 막을 수단이 없다.
- 로컬 프로세스가 검사와 열기 사이에 로컬 전송 루트 아래의 디렉터리를 링크로 바꾸는 경우.

로컬 쪽의 더 좁은 한계 다섯도 받아들였다 — [전송 설계](docs/superpowers/specs/2026-10-29-slice1c-transfer-design.md) §4-5 의 표에 있다.

전송으로 설정 디렉터리나 설정된 개인키를 읽거나 쓰는 것은 그런 경주가 있어도 **취약점이다.**
