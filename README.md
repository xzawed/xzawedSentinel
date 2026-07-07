# Sentinel

Sentinel is a personal, extensible automation platform built on .NET 10. Instead of one-off
scripts, each piece of automation ("capability") plugs into a single seam and is instantly
available from a web dashboard, a REST API, and an MCP server that AI agents can call.

The first capability is **IMAP mailbox analysis**: it fetches message headers (never bodies)
from a mailbox over a date range and produces a report of top senders, top domains, new senders
(in slice 1 = distinct sender addresses seen in the analyzed window; true first-seen detection
across runs via persisted sender history is deferred to slice 2), subject keyword frequency, and
rule-based categories (newsletter / receipt / alert / etc.).

## Requirements

- .NET 10 SDK
- (optional, for `mail.analyze`) an IMAP account/app password
- (optional, for the E2E test suite) a Chromium install via Playwright — see below

## Setup

Clone the repo, then restore and build:

```bash
dotnet build Sentinel.slnx -warnaserror
```

To use the mail analysis capability you need IMAP credentials. **Never put them in
`appsettings.json`** — use .NET user-secrets in development:

```bash
dotnet user-secrets init --project src/Sentinel.Host
dotnet user-secrets set "Imap:Host" "imap.example.com" --project src/Sentinel.Host
dotnet user-secrets set "Imap:Port" "993" --project src/Sentinel.Host
dotnet user-secrets set "Imap:User" "you@example.com" --project src/Sentinel.Host
dotnet user-secrets set "Imap:Password" "your-app-password" --project src/Sentinel.Host
```

(Folder defaults to `INBOX`; override with `Imap:Folder` if needed.) For real (non-dev) use,
store the password with DPAPI or the Windows Credential Manager instead of user-secrets.

Non-secret mail settings (default top-N, lookback window, keyword→category rules) live in
`src/Sentinel.Host/appsettings.json` under `MailModule`.

## Running

```bash
dotnet run --project src/Sentinel.Host
```

This starts on `http://localhost:5034` (see `src/Sentinel.Host/Properties/launchSettings.json`).
On startup it applies any pending EF Core migrations to a SQLite database at
`%LocalAppData%\xzawedSentinel\sentinel.db`, then starts the job worker and scheduler.

### Dashboard

Open `/` to see every registered capability with a "실행" (Run) button. After a run completes,
follow the report link to `/report/{id}` for sender/domain/category bar charts. `/jobs` shows
recent job runs and their status live (updates without a page refresh).

### REST API

- `GET /api/capabilities` — list capabilities and their input JSON schemas
- `POST /api/capabilities/{id}/run` — run a capability with a JSON body of parameters; blocks
  until the job finishes and returns `{ jobRunId, status, reportId, error }`
- `GET /api/jobs`, `GET /api/jobs/{id}` — job run status
- `GET /api/reports/{id}` — the report payload (JSON)

Example:

```bash
curl -X POST http://localhost:5034/api/capabilities/mail.analyze/run \
  -H "Content-Type: application/json" -d "{\"topN\": 10}"
```

### MCP

An MCP server is mounted at `/mcp` (Streamable HTTP). Every capability is exposed as one MCP
tool named after its id (e.g. `mail.analyze`), with the same input schema as REST. Point any
MCP-compatible client/agent at `http://localhost:5034/mcp`.

> **Security note:** The REST API (`/api/*`) and the MCP endpoint (`/mcp`) are currently
> **unauthenticated** and intended for localhost / single-user use only. Add authentication and
> authorization before binding the host to any non-localhost interface.

## Adding a new capability

1. Implement `ICapability` in a project that references `Sentinel.Abstractions` (a new module
   project, or an existing one): a `Descriptor` built with `SchemaBuilder.Object(...)` describing
   your inputs, plus `ExecuteAsync(ctx, input, ct)` that does the work and returns a
   `CapabilityResult`.
2. Register your capability in DI: `services.AddSingleton<ICapability, YourCapability>()`
   (see `src/Sentinel.Modules.Mail/MailModuleServiceCollectionExtensions.cs` for the pattern),
   and wire that extension method into `AddSentinelPlatform`
   (`src/Sentinel.Host/Composition/SentinelPlatformExtensions.cs`).
3. That's it — your capability now appears automatically in `GET /api/capabilities`, as an MCP
   tool at `/mcp`, and as a card on the dashboard home page. No REST, MCP, or Blazor code needs
   to change.

## Testing

```bash
dotnet test tests/Sentinel.Tests          # unit + integration (47 tests)

npx --yes playwright@1.61.0 install chromium   # one-time browser install
dotnet test tests/Sentinel.E2E            # real-browser dashboard + MCP client E2E (2 tests)
```

## Project layout

| Project | Role |
|---|---|
| `src/Sentinel.Abstractions` | Extension-seam contracts (`ICapability`, `IReportStore`, `SchemaBuilder`, DTOs) — no dependencies |
| `src/Sentinel.Core` | Job domain/orchestration: queue, worker, scheduler, capability registry |
| `src/Sentinel.Infrastructure` | EF Core + SQLite persistence and migrations |
| `src/Sentinel.Modules.Mail` | The `mail.analyze` capability (IMAP → analysis → report) |
| `src/Sentinel.Host` | ASP.NET Core process: REST API, MCP server, Blazor Server dashboard |
| `tests/Sentinel.Tests` | xUnit unit + integration tests |
| `tests/Sentinel.E2E` | Playwright dashboard E2E + MCP client E2E |

See `CLAUDE.md` for architectural details and development gotchas, and
`docs/superpowers/specs/2026-07-07-sentinel-slice1-design.md` for the original design document.
