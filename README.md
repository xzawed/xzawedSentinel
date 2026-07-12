# Sentinel

Sentinel is a personal, extensible automation platform built on .NET 10. Instead of one-off
scripts, each piece of automation ("capability") plugs into a single seam and is instantly
available from a web dashboard, a REST API, and an MCP server that AI agents can call.

The first capability is **IMAP mailbox analysis**: it fetches message headers (never bodies)
from a mailbox over a date range and produces a report of top senders, top domains, new senders
(genuinely first-seen — a persisted cross-run sender history, not just distinct addresses in the
current window), subject keyword frequency, and rule-based categories (newsletter / receipt /
alert / etc.). It can also run on a cron schedule and push a plain-text digest of the report to
Telegram — see [Scheduling and notifications](#scheduling-and-notifications) below. Notification
channels are pluggable via an `INotifier` seam; Telegram, Discord, email, and Slack all ship, and
more can be added without touching the mail module.

The second capability is **`files.report`**: a **read-only** directory report — file count and
total size, a per-extension breakdown, the largest files, and the newest/oldest file — built in a
brand-new module (`Sentinel.Modules.Files`) that shares no code with the mail module, re-proving
that the `ICapability` extension seam works in an entirely different domain. It only enumerates
directories and reads file metadata; it never reads file contents and never writes, deletes, or
moves anything. Path access is optionally sandboxed via `FilesModule:Root` — see
[Adding a new capability](#adding-a-new-capability) below and `CLAUDE.md` for the security details.
`FilesModule:Root` and `FilesModule:MaxFiles` are plain `appsettings.json` config, not secrets.

## Requirements

- .NET 10 SDK
- (optional, for `mail.analyze`) an IMAP account/app password
- (optional, for Telegram digest notifications) a Telegram bot token + chat id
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

To get Telegram digest notifications (optional), create a bot and set its credentials the same
way — **also never in `appsettings.json`**:

```bash
dotnet user-secrets set "Telegram:BotToken" "123456:ABC-your-bot-token" --project src/Sentinel.Host
dotnet user-secrets set "Telegram:ChatId" "your-chat-id" --project src/Sentinel.Host
```

To get a bot token, message [@BotFather](https://t.me/BotFather) on Telegram, send `/newbot`,
and follow the prompts — it replies with the token. To find your chat id, message your new bot
once, then open `https://api.telegram.org/bot<token>/getUpdates` in a browser and read
`message.chat.id` from the JSON response. Without these two secrets set, `TelegramNotifier` is a
no-op (it logs a warning and skips sending) — everything else still works normally.

To also (or instead) get the digest on **Discord**, create a channel webhook (Discord → Server
Settings → Integrations → Webhooks → New Webhook → Copy Webhook URL) and set it — **never in
`appsettings.json`**:

```bash
dotnet user-secrets set "Discord:WebhookUrl" "https://discord.com/api/webhooks/…" --project src/Sentinel.Host
```

To also (or instead) get the digest by **email**, set SMTP credentials — **again never in
`appsettings.json`**:

```bash
dotnet user-secrets set "Email:SmtpHost" "smtp.example.com" --project src/Sentinel.Host
dotnet user-secrets set "Email:SmtpPort" "587" --project src/Sentinel.Host
dotnet user-secrets set "Email:SmtpUser" "you@example.com" --project src/Sentinel.Host
dotnet user-secrets set "Email:SmtpPassword" "your-app-password" --project src/Sentinel.Host
dotnet user-secrets set "Email:From" "you@example.com" --project src/Sentinel.Host
dotnet user-secrets set "Email:To" "you@example.com" --project src/Sentinel.Host
```

To also (or instead) get the digest on **Slack**, create an incoming webhook (Slack → your app →
Incoming Webhooks → Add New Webhook to Workspace → Copy the URL) and set it — **again never in
`appsettings.json`**:

```bash
dotnet user-secrets set "Slack:WebhookUrl" "https://hooks.slack.com/services/T…/B…/…" --project src/Sentinel.Host
```

Notifications **fan out to every configured channel**: set Telegram, Discord, email, Slack, or any
combination — each channel is a no-op when its own secret is missing, and one channel failing
never blocks the others or the job.

### LLM mail classification (optional)

`mail.analyze` can optionally add an **LLM-based classification** (`aiCategories`) to the report,
alongside the rule-based `categories`. It classifies this run's subjects into candidate categories
via the Anthropic Messages API. This is **opt-in** — with no key set, no `aiCategories` is produced
and the existing behavior is unchanged. Set a real Anthropic API key — **never in
`appsettings.json`** (it is a secret):

```bash
dotnet user-secrets set "Llm:ApiKey" "sk-ant-..." --project src/Sentinel.Host
```

The key is sent in the `x-api-key` request header (never in the URL), so it is not written to logs.
The model, base URL, subject cap, token cap, and the candidate category set have non-secret defaults
in `src/Sentinel.Host/appsettings.json` under `Llm` (`Model` / `BaseUrl` / `MaxSubjects` /
`MaxTokens` / `Categories`) — override them there if needed. Classification is **best-effort**: if
the LLM call fails, `aiCategories` is omitted and the job still succeeds. Mail subjects are treated
as untrusted input — the LLM output is validated against the candidate set (out-of-set → `기타`,
length mismatch → omitted), so a prompt-injection attempt can at worst cause a misclassification, never
code execution or data exfiltration.

To require an API key on the REST API and MCP endpoint (optional, recommended before exposing the
host beyond localhost), set a key — **also never in `appsettings.json`**:

```bash
dotnet user-secrets set "Auth:ApiKey" "$(openssl rand -hex 32)" --project src/Sentinel.Host
```

When `Auth:ApiKey` is set, every request to `/api/*` and `/mcp` must send
`Authorization: Bearer <key>` (otherwise `401`). When it is **not** set, those endpoints are open
(localhost trust) and the host logs a startup warning. The `Auth:ApiKey` value protects the
programmatic surfaces only; `/health` is never protected.

To require a login on the **web dashboard** (`/`, `/jobs`, `/report/{id}`), set a password — again
**never in `appsettings.json`**:

```bash
dotnet user-secrets set "Auth:DashboardPassword" "your-dashboard-password" --project src/Sentinel.Host
```

When `Auth:DashboardPassword` is set, the dashboard requires a cookie login — an unauthenticated
visit redirects to `/login`, where the password is checked and a session cookie is issued (with a
logout button in the nav). When it is **not** set, the dashboard is open (localhost trust). The two
secrets are independent: `Auth:ApiKey` protects `/api`·`/mcp` for machine clients, and
`Auth:DashboardPassword` protects the dashboard for humans.

Non-secret mail settings (default top-N, lookback window, keyword→category rules, notification
trigger) live in `src/Sentinel.Host/appsettings.json` under `MailModule`.

## Running

```bash
dotnet run --project src/Sentinel.Host
```

This starts on `http://localhost:5034` (see `src/Sentinel.Host/Properties/launchSettings.json`).
On startup it applies any pending EF Core migrations to a SQLite database at
`%LocalAppData%\xzawedSentinel\sentinel.db`, then starts the job worker and scheduler.

### Dashboard

Open `/` to see every registered capability with a "실행" (Run) button. After a run completes,
follow the report link to `/report/{id}` for sender/domain/category bar charts — these are
rendered with **ApexCharts** (interactive: hover, responsive) vendored locally under
`src/Sentinel.Host/wwwroot/js/`, so no runtime CDN, no config, and no secret is needed. `/jobs`
shows recent job runs and their status live (updates without a page refresh).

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
# If Auth:ApiKey is configured, add: -H "Authorization: Bearer <your-key>"
```

### MCP

An MCP server is mounted at `/mcp` (Streamable HTTP). Every capability is exposed as one MCP
tool named after its id (e.g. `mail.analyze`), with the same input schema as REST. Point any
MCP-compatible client/agent at `http://localhost:5034/mcp`. If `Auth:ApiKey` is configured, the
client must send an `Authorization: Bearer <key>` header on its MCP requests.

> **Security note:** both surfaces support **opt-in** auth (see [Setup](#setup)): `/api/*` and
> `/mcp` via `Auth:ApiKey` (Bearer), and the dashboard via `Auth:DashboardPassword` (cookie login).
> When a secret is unset, that surface is open (localhost trust). Set **both** before binding the
> host to any non-localhost interface; `/health` is always open (liveness).

### Scheduling and notifications

`mail.analyze` can run automatically on a cron schedule and push a report digest to Telegram.
Both are opt-in via `src/Sentinel.Host/appsettings.json`:

```jsonc
{
  "MailModule": {
    "NotificationTrigger": "Always",
    "DashboardBaseUrl": "http://localhost:5034"   // optional: adds a 🔗 report link to the digest
  },
  "Schedules": [
    { "CapabilityId": "mail.analyze", "Cron": "0 8 * * *", "Input": "{\"topN\":20,\"notify\":true}" }
  ]
}
```

- **`Schedules`** is a list of `{ CapabilityId, Cron, Input, TimeZone? }` entries; `Input` is a **JSON
  string** of the capability's input parameters (note the escaped quotes). The optional **`TimeZone`**
  is an IANA or Windows time-zone id (e.g. `"Asia/Seoul"`) the cron is evaluated in — omit it to use
  the server's local zone; an unrecognized id falls back to local with a warning. The example above
  runs `mail.analyze` every day at 08:00 (server-local time, since no `TimeZone` is set) with
  `notify:true`, so it also sends a digest. The default `Schedules` list is empty — nothing runs
  automatically until you add an entry. Manual runs from the dashboard, REST, or MCP never pass
  `notify:true` on their own, so
  they never trigger a notification regardless of this setting.
- **Schedule config is fail-soft.** Each entry is validated at startup — the CapabilityId must be
  registered, the Cron must be a valid expression, and the Input must be parseable JSON. An invalid
  entry is skipped with a warning in the log while the valid schedules and the rest of the host run
  normally, so a single typo in your schedule config never prevents the app from starting.
- **`MailModule:NotificationTrigger`** controls *when* a `notify:true` run actually sends a
  message: `"Always"` (default) sends a digest every time, `"OnNewSenders"` sends one only when
  the run found at least one genuinely new sender.
- **`MailModule:DashboardBaseUrl`** (optional, not a secret) — when set, the digest ends with a
  `🔗 리포트: {DashboardBaseUrl}/report/{reportId}` link so recipients can open the full report on the
  dashboard. Unset → no link.
- Notifications and sender-history recording are best-effort: if Telegram is unreachable or
  misconfigured, or the history write fails, the job run still succeeds — the digest send and
  history recording just get skipped with a warning logged.
- Notification channels are pluggable via `INotifier` (Telegram, Discord, email, and Slack ship
  today; more can be added as new `INotifier` implementations without changing the mail module — the
  mail capability fans out to every registered channel).

## Adding a new capability

1. Implement `ICapability` in a project that references `Sentinel.Abstractions` (a new module
   project, or an existing one): a `Descriptor` built with `SchemaBuilder.Object(...)` describing
   your inputs, plus `ExecuteAsync(ctx, input, ct)` that does the work and returns a
   `CapabilityResult`.
2. Register your capability in DI: `services.AddSingleton<ICapability, YourCapability>()`
   (see `src/Sentinel.Modules.Mail/MailModuleServiceCollectionExtensions.cs` or
   `src/Sentinel.Modules.Files/FilesModuleServiceCollectionExtensions.cs` for the pattern), and
   wire that extension method into `AddSentinelPlatform`
   (`src/Sentinel.Host/Composition/SentinelPlatformExtensions.cs`).
3. That's it — your capability now appears automatically in `GET /api/capabilities`, as an MCP
   tool at `/mcp`, and as a card on the dashboard home page. No REST, MCP, or Blazor code needs
   to change.

## Plugins (dynamic capabilities from external DLLs)

You can add capabilities **without recompiling the host** by dropping a compiled DLL into a
`plugins/` folder next to the host binary (configurable via `Plugins:Directory`; a relative path is
resolved against the app base directory). On startup the host scans the folder, loads each `*.dll`
in its own `AssemblyLoadContext`, discovers concrete `ICapability` types by reflection, and registers
them — so a plugin capability auto-exposes via REST / MCP / dashboard exactly like a built-in.

> **⚠️ Trust warning — plugins run at FULL TRUST.** A plugin executes arbitrary in-process code with
> the same privileges as the host (the standard VS Code-extension / MSBuild-task model; there is no
> sandbox). **Only install plugins you trust — a plugin can do anything the host can.**

A plugin project is a `net10.0` class library that references only `Sentinel.Abstractions`. The
capability needs a **public parameterless constructor**; resolve any services you need from
`CapabilityContext.Services` at execution time.

```csharp
using System.Text.Json;
using Sentinel.Abstractions;

public sealed class HelloCapability : ICapability
{
    public CapabilityDescriptor Descriptor { get; } =
        new("plugin.hello", "Hello", "sample plugin capability.", SchemaBuilder.Object());

    public Task<CapabilityResult> ExecuteAsync(CapabilityContext ctx, JsonElement input, CancellationToken ct)
        => Task.FromResult(CapabilityResult.Ok(
            JsonSerializer.SerializeToElement(new { message = "hello from plugin" })));
}
```

Build it, copy the output DLL (plus any of its own dependencies) into the host's `plugins/` folder,
and restart the host — `plugin.hello` now appears in `GET /api/capabilities`, at `/mcp`, and on the
dashboard. Everything is **opt-in and fail-soft**: no `plugins/` folder means no plugins loaded; a
bad DLL, a reflection failure, a capability without a parameterless constructor, or an id that
collides with a built-in (built-ins always win) is logged and skipped — the host never crashes.

## CLI client

`sentinel-cli` (`src/Sentinel.Cli`) drives a running host over REST — a fourth client surface
alongside the dashboard, REST API, and MCP server.

```bash
# List capabilities
dotnet run --project src/Sentinel.Cli -- list

# Run one (default input {}) and also print the report
dotnet run --project src/Sentinel.Cli -- run mail.analyze --input '{"topN":20}' --report

# Run with input from a file
dotnet run --project src/Sentinel.Cli -- run files.report --input-file input.json

# Fetch a report by id
dotnet run --project src/Sentinel.Cli -- report mail-20260712-...

# Point at a remote host / pass the API key (or use env SENTINEL_HOST / SENTINEL_API_KEY)
dotnet run --project src/Sentinel.Cli -- list --host http://server:5034 --api-key <key>
```

The host URL defaults to `http://localhost:5034` (env `SENTINEL_HOST`); when the host has
`Auth:ApiKey` set, pass `--api-key` (env `SENTINEL_API_KEY`) — it is sent only in the
`Authorization: Bearer` header and never printed or logged. Exit codes: `0` success, `1` runtime
failure (run not `Succeeded`, report 404, network/HTTP error), `2` usage error.

## Testing

```bash
dotnet test tests/Sentinel.Tests          # unit + integration (213 tests)

npx --yes playwright@1.61.0 install chromium   # one-time browser install
dotnet test tests/Sentinel.E2E            # real-browser dashboard + MCP client E2E (2 tests)
```

## Project layout

| Project | Role |
|---|---|
| `src/Sentinel.Abstractions` | Extension-seam contracts (`ICapability`, `IReportStore`, `INotifier`, `ISenderHistoryStore`, `SchemaBuilder`, DTOs) — no dependencies |
| `src/Sentinel.Core` | Job domain/orchestration: queue, worker, scheduler, capability registry |
| `src/Sentinel.Infrastructure` | EF Core + SQLite persistence and migrations (job runs, reports, sender history) |
| `src/Sentinel.Modules.Mail` | The `mail.analyze` capability (IMAP → analysis → report → optional digest) |
| `src/Sentinel.Modules.Files` | The `files.report` capability (read-only directory scan → analysis → report) |
| `src/Sentinel.Modules.Notifications` | `INotifier` implementations: Telegram, Discord, email (SMTP via MailKit), and Slack |
| `src/Sentinel.Modules.Llm` | `ILlmClassifier` implementation: `AnthropicClassifier` (opt-in, best-effort LLM subject classification → `aiCategories`) |
| `src/Sentinel.Host` | ASP.NET Core process: REST API, MCP server, Blazor Server dashboard |
| `src/Sentinel.Cli` | Standalone console client (`sentinel-cli`) that drives the host over REST — `SentinelClient` + pure `CliArgs` parser, no other Sentinel refs |
| `tests/Sentinel.Tests` | xUnit unit + integration tests |
| `tests/Sentinel.E2E` | Playwright dashboard E2E + MCP client E2E |

See `CLAUDE.md` for architectural details and development gotchas, and
`docs/superpowers/specs/2026-07-07-sentinel-slice1-design.md` /
`docs/superpowers/specs/2026-07-08-sentinel-slice2-design.md` for the original design documents.
