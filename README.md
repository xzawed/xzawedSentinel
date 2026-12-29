# sentinel-ssh

![status](https://img.shields.io/badge/status-pre--alpha-red)
![node](https://img.shields.io/badge/node-%3E%3D22.12-5FA04E)
![typescript](https://img.shields.io/badge/language-typescript-3178C6)
![tests](https://img.shields.io/badge/tests-vitest-6E9F18)
![docs](https://img.shields.io/badge/docs-Korean-blue)
![license](https://img.shields.io/badge/license-Apache--2.0-D22128)

**[한국어 README](README.ko.md)**

An MCP (Model Context Protocol) server that lets an LLM run remote SSH commands.
The point is not *letting it run things* — it is that **the model cannot change the
bytes that actually run**. A command string is assembled in exactly one place and
frozen there, so what policy, audit, and approval inspected is exactly what reaches
the wire.

> **Pre-alpha. Do not point it at hosts you cannot afford to lose.** One person builds
> it with AI review and nobody independent has audited it. Open work is in the
> [backlog](docs/superpowers/backlog.md) (Korean). Gaps to know before you use it:
>
> - A session window covers every other `exec` on that host. Known wrappers such as `sh`
>   and `sudo` still ask, but they are recognised by name — a script that calls a shell
>   itself, or a runner the list does not know, does not ask.
> - Accounts whose login shell is `csh` or `tcsh` are not safe to register: no quoting
>   survives a newline or `!` there, so what runs can differ from what you approved.
> - `ssh2` is still 1.17; the crashes and freezes we know of are guarded in this code.

## Status — it runs, and anything off the allowlist needs a human's approval

The MCP server starts over stdio and registers eight tools:

| Tool | What it does |
|---|---|
| `ssh_list_hosts` | Lists the configured hosts. Local only — it opens no connection |
| `ssh_exec` | Runs an argv array. Allowlisted commands run without approval; anything else asks a human, unless a live session window already covers it |
| `ssh_exec_shell` | Runs a raw shell script. **Always** asks a human — a session approval does not cover it |
| `ssh_tunnel_open` | Opens a local tunnel to a remote resource for a human's own tools (`psql`, a browser, JDBC). Needs approval and an `allowOpen` entry |
| `ssh_tunnel_list` | Lists open tunnels by id |
| `ssh_tunnel_close` | Closes a tunnel; its byte totals go to the audit chain |
| `ssh_upload` | Uploads one local file. **Always** asks a human; the request carries its size and SHA-256 (Claude Code hides that line — see below). Off unless the config has a `transfer` section |
| `ssh_download` | Downloads one remote file into a new local file; it never overwrites. **Always** asks a human. Off unless the config has a `transfer` section |

Every command is assembled, matched against the allowlist, vetted, and written to a
hash-linked audit chain **before anything runs**. Only then does it execute over
`ssh2` — the host key is verified against a local trust store as the connection
opens, and an unknown or changed key is a hard failure. The output is capped, marked
in the taint session, and returned sealed in an untrusted-output envelope, after
which the chain records how it ended.

**Approval goes to a human over MCP elicitation.** A command that misses the
allowlist escalates instead of being denied. A refusal, no answer within five minutes,
or a client that cannot ask all end in **deny** — and so does a request over the server's
size limit for the approval text. **The server sends the whole request, but the client decides how much of it you
see.** Claude Code draws only the first three lines and cuts long ones, which can hide `env`, the end of a
command, our warnings, and an upload's size and SHA-256. Press `Ctrl+O` before you answer to read the full arguments
the model sent — not the server's warnings or computed values. Decline what you cannot check. The human can also grant a session
window — one host, a fixed duration, `exec` only — and later calls inside it do not
ask again. `ssh_exec_shell`, any call that sets `cwd` or `env`, and programs known to
run their arguments as commands (`sh`, `sudo`, `env`, `python`, …) always ask, and
`denied` stays denied. Declining a command, a tunnel or a transfer closes the window on that host;
commands already approved keep running.

**A tunnel is approved as a resource, not a command** — host, remote host, remote
port, and duration. A port missing from `allowOpen` is refused outright rather than
escalated. The model opens, lists, and closes tunnels; no tool hands it the traffic
or the local port, and the audit chain keeps the lifecycle and byte counts.

Boot verifies the current audit file; `audit verify` checks every one, including those
rotated out. The chain detects tampering by linking, but it is not yet a finished
evidentiary log: there is no signature or external timestamp.
Sessions may share a state directory; on Linux the lock needs the `flock` command.

It is not published to npm and is not meant to be yet: this is a personal project
under active development. Do not run `npx sentinel-ssh` — npx would fetch whatever
package someone else publishes under that name.

The single source of truth for progress is the **「지금」 ("Now")** section of
[CLAUDE.md](CLAUDE.md). It is deliberately not repeated here — two copies mean one
of them goes stale, and this section went stale twice. The tool list above is now
checked against the code by `doc-integrity.test.ts`; the prose is not.

## How it works

```
Intent
  -> resolve     host id -> host, from the frozen inventory
  -> assemble    the only quoter; the result is frozen
  -> policy      allowlist match -> allow / needs-approval / denied
  -> approve     needs-approval asks a human (MCP elicitation); no answer = deny
  -> vet         module-private WeakMap boundary
  -> epoch       re-checked against live policy/inventory just before running
  -> audit.begin written before anything runs
  -> execute     ssh2; the host key is verified as the connection opens
  -> truncate    output capped at read time, not after buffering it all
  -> taint       session marking
  -> envelope    nonce-sealed, carries the taint id
  -> audit.end   how it ended, paired with the begin
```

That is the pipeline end to end, and every stage is built. The four properties below
are the load-bearing ones.

- **One quoter.** `assemble` is the only place a command string is built, and the
  resulting `Operation` is frozen two levels deep — the `Operation` and its `wire`.
  Swapping bytes after validation is not possible.
- **One way to become `Vetted`.** `vet` is the sole constructor, and the real
  boundary is a module-private `WeakMap` — the type brand is only friction.
  Adapters accept `Vetted` and must never re-assemble it; the `ssh2` adapter obeys
  this — it hands `vetted.wire.text` to `exec` unchanged.
- **Dangerous config is rejected at validation time.** Non-canonical `pathUnder`,
  nested quantifiers, dead rules, a `tenantId` that would escape the state
  directory, an `argPattern` that will not compile, duplicate host ids, a dead
  `allowOpen`, control characters and most invisible ones in host fields and allowlist
  literals. Invariant 9 requires that refusal to terminate the process, and it does:
  a bad config exits(1) with **nothing** on stdout, and stderr lists the failing
  checks as `path: message` — the first ten, each clipped for length, then a count
  of the rest.
- **A failed allowlist match escalates to approval — it is not a denial.** The
  policy engine returns `allow` / `needs-approval` / `denied`, and demoting the
  middle one to a silent allow is forbidden.

The **ten security invariants** are the reason this project exists;
[docs/superpowers/GOVERNANCE.md](docs/superpowers/GOVERNANCE.md) is their source of
truth, and changing any of them requires an explicit decision from the project
owner. The full design rationale lives in
[docs/superpowers/specs/](docs/superpowers/specs/).

## Development

```bash
npm ci --ignore-scripts        # --ignore-scripts is mandatory (supply chain)
npm run check                  # typecheck + lint + test
```

`npm run test:integration` runs the real round trips against a container-hosted
`sshd` — quoting through real login shells, host keys, tunnels, and file transfer —
plus a process-level smoke of the CLI. **It needs Docker**, and `npm run check` does not include it
because bringing containers up takes minutes. Run it whenever you touch a security
boundary — the quoter is only actually proven by a real shell.

`engines.node` is `>=22.12.0`: vitest 5 requires it on Node 22,
and Node 20 is past its end of life. The verified toolchain and the procedure for picking this
up on another machine are in [HANDOFF.md](HANDOFF.md).

## Documentation

| File | Contents |
|---|---|
| [docs/operator-guide.md](docs/operator-guide.md) | Install, config, host-key registration, the monitoring preset, tunnels, and file transfer |
| [CLAUDE.md](CLAUDE.md) | Working rules · security invariants · current state |
| [docs/superpowers/WORKFLOW.md](docs/superpowers/WORKFLOW.md) | How work flows — the five stages, what gates each one, and which document owns what |
| [HANDOFF.md](HANDOFF.md) | Environment reproduction — verified toolchain and shells |
| [docs/superpowers/specs/](docs/superpowers/specs/) | Design rationale (source of truth) |
| [docs/superpowers/GOVERNANCE.md](docs/superpowers/GOVERNANCE.md) | The invariants and how to change them |
| [docs/superpowers/backlog.md](docs/superpowers/backlog.md) | Open items, filed under the task that owns them |
| [docs/superpowers/reviews/](docs/superpowers/reviews/) | Adversarial review rounds |
| [SECURITY.md](SECURITY.md) | Reporting a vulnerability — what is in scope, and where it goes |
| [LICENSE](LICENSE) | Apache License 2.0 — Copyright 2026 xzawed |

**Documentation, commits, and day-to-day discussion are in Korean.** This README, its
badges, and [SECURITY.md](SECURITY.md) (English and Korean in one file) are the only
English surfaces — everything behind them assumes Korean.

---

> **About this repository's history.** Everything from the first commit (2026-07-07)
> up to the tag `archive/sentinel-v1` belongs to a **different project** — a .NET
> automation platform that used the same name — and so do pull requests up to #28. sentinel-ssh started fresh on top of that history and inherited no code.
