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
- Execution with no `audit.begin`, or a tunnel opened when the append failed (invariant 1).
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
