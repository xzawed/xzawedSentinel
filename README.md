# sentinel-ssh

![status](https://img.shields.io/badge/status-pre--alpha-red)
![node](https://img.shields.io/badge/node-%3E%3D20.19-5FA04E)
![typescript](https://img.shields.io/badge/typescript-5.9-3178C6)
![tests](https://img.shields.io/badge/tests-vitest-6E9F18)
![docs](https://img.shields.io/badge/docs-Korean-blue)
![license](https://img.shields.io/badge/license-Apache--2.0-D22128)

**[한국어 README](README.ko.md)**

An MCP (Model Context Protocol) server that lets an LLM run remote SSH commands.
The point is not *letting it run things* — it is that **the model cannot change the
bytes that actually run**. A command string is assembled in exactly one place and
frozen there, so what policy, audit, and approval inspected is exactly what reaches
the wire.

## Status — this does not run yet

**There is no MCP server.** `packages/mcp-server/` does not exist; SSH execution
(`ssh2`), audit, and approval are all unimplemented. Only `packages/core` exists —
config schema validation, quoting/assembly, host resolution, allowlist matching,
the policy engine, the `Vetted` boundary, and a host-key trust store behind a real
`hostVerifier`. Nothing loads a config file from disk yet; the only `fs` calls are
the trust store reading and writing its own state. It is not installable, and it is
not meant to be yet: this is a private personal project under active development.

The single source of truth for progress is the **「지금」 ("Now")** section of
[CLAUDE.md](CLAUDE.md). It is deliberately not repeated here — two copies mean one
of them goes stale.

## How it works

```
Intent
  -> assemble    the only quoter; the result is frozen
  -> policy      allowlist match -> allow / needs-approval / denied
  -> vet         module-private WeakMap boundary
  -> execute     ssh2                              (not built yet)
  -> envelope    size-capped, truncated output     (not built yet)
  -> taint       session marking                   (not built yet)
```

That is the design end to end; everything from `execute` rightward is unbuilt.
The four properties below are the ones that already hold in code.

- **One quoter.** `assemble` is the only place a command string is built, and the
  resulting `Operation` is frozen three levels deep — the `Operation`, its `wire`,
  and the `argvCanonical` array. Swapping bytes after validation is not possible.
- **One way to become `Vetted`.** `vet` is the sole constructor, and the real
  boundary is a module-private `WeakMap` — the type brand is only friction.
  Adapters **will** accept `Vetted` and must never re-assemble it; the SSH adapter
  is the first that has to obey this, and it does not exist yet.
- **Dangerous config is rejected at validation time.** Non-canonical `pathUnder`,
  nested quantifiers, dead rules, a `tenantId` that would escape the state
  directory, an `argPattern` that will not compile, duplicate host ids. Invariant 9
  requires that refusal to terminate the process; the boot path that does the
  terminating arrives with the server.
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
npm install --ignore-scripts   # --ignore-scripts is mandatory (supply chain)
npm run check                  # typecheck + lint + test
```

`npm run test:integration` exiting with status 1 is **expected** —
`test/integration/` does not exist yet; the last task of Phase A will create it.
`npm run check` does not include it.

The toolchain needs Node 20.19+ in practice (vite 8, pulled in by vitest), even
though `package.json` still says `>=20`. Only v24.14.1 is verified. The verified
toolchain and the procedure for picking this up on another machine are in
[HANDOFF.md](HANDOFF.md).

## Documentation

| File | Contents |
|---|---|
| [CLAUDE.md](CLAUDE.md) | Working rules · security invariants · current state |
| [docs/superpowers/WORKFLOW.md](docs/superpowers/WORKFLOW.md) | How work flows — the five stages, what gates each one, and which document owns what |
| [HANDOFF.md](HANDOFF.md) | Environment reproduction — verified toolchain and shells |
| [docs/superpowers/specs/](docs/superpowers/specs/) | Design rationale (source of truth) |
| [docs/superpowers/GOVERNANCE.md](docs/superpowers/GOVERNANCE.md) | The invariants and how to change them |
| [docs/superpowers/backlog.md](docs/superpowers/backlog.md) | Open items, filed under the task that owns them |
| [docs/superpowers/reviews/](docs/superpowers/reviews/) | Adversarial review rounds |
| [LICENSE](LICENSE) | Apache License 2.0 — Copyright 2026 xzawed |

**Documentation, commits, and day-to-day discussion are in Korean.** This README
and its badges are the only English surface — everything behind them assumes Korean.

---

> **About this repository's history.** Everything from the first commit (2026-07-07)
> up to the tag `archive/sentinel-v1` belongs to a **different project** — a .NET
> automation platform that used the same name — and all 28 merged pull requests are
> from it. sentinel-ssh started fresh on top of that history and inherited no code.
