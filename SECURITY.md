# Security Policy

`sentinel-ssh` is a security tool. Its purpose is not "let a model run commands" but
**"make it impossible for the model to change what runs."** A way around that is a
vulnerability, even when nothing crashes.

## Reporting a vulnerability

**Do not open a public issue.**

Use **GitHub private vulnerability reporting** — the repository's **Security** tab →
**Report a vulnerability**. It goes to the maintainers only, and the discussion, the fix
and the advisory all stay in one place until it is published.

> **This repository is currently private, so that form is not reachable yet.**
> GitHub offers private vulnerability reporting on public repositories. The channel
> becomes real the moment this repository is made public — and **it must be switched on
> then**, because it is off by default. Until then there is no external reporter to
> serve: nobody outside the maintainers can see this code.
>
> A repository setting lives outside the repository, so no test in here can confirm it is
> enabled. This file is the part that can be checked; the switch is the part that cannot.

## What counts

Any way to reach one of the ten security invariants in
[CLAUDE.md](CLAUDE.md) is in scope. The ones that most often hide a real bug:

- Bytes that reach `ssh2.exec` differ from what policy and the audit chain saw
  (invariant 8 — single wire truth).
- Anything that produces a `Vetted` value without going through `vet`, or that reassembles
  an operation after it was vetted.
- Execution with no `audit.begin`, or a tunnel opened when the append failed (invariant 1).
- A host key that is unknown or mismatched and does not hard-fail (invariant 2).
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

⚠ **이 저장소는 지금 private 이라 그 창구가 아직 열리지 않는다.** GitHub 의 비공개
취약점 신고는 공개 저장소에서만 제공되고, 공개로 전환하는 날 **직접 켜야 한다**(기본
꺼짐). 그때까지는 바깥에서 이 코드를 볼 수 있는 사람이 없으므로 신고자도 없다.
**저장소 설정은 이 저장소 밖이라 어떤 테스트도 그것이 켜졌는지 확인할 수 없다** —
셀 수 있는 것은 이 파일이고, 못 세는 것이 그 스위치다.

무엇이 취약점인가: [CLAUDE.md](CLAUDE.md) 의 **보안 불변조건 10개** 중 하나에 닿는
경로면 전부다. 상태 디렉터리 쓰기 권한을 가진 공격자는 **위협 모델 밖**이고 그것은
누락이 아니라 명시된 한계다([GOVERNANCE.md](docs/superpowers/GOVERNANCE.md)).
