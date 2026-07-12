# Sentinel

**English** · [한국어](README.ko.md)

Sentinel is a personal, extensible automation platform built on **.NET 10**. Instead of one-off
scripts, each piece of automation (a "capability") plugs into a single seam and is instantly
available from five client surfaces — a **web dashboard**, a **REST API**, an **MCP server** that AI
agents can call, a **CLI**, and a **desktop GUI**.

> **🚀 New to Sentinel?** Non-developers can go from install to first run in about five minutes with
> the step-by-step **[beginner's guide](docs/시작하기.md)** (written in Korean).

## Features

- **Extension seam** — implement `ICapability`, register it once, and it auto-appears in the
  dashboard, REST API, and MCP server. No wiring per surface.
- **`mail.analyze`** — IMAP mailbox header analysis (never bodies): top senders/domains, genuinely
  first-seen new senders (persisted cross-run history), subject keywords, and rule-based + optional
  **LLM** categories. Runs on demand or on a cron schedule.
- **`files.report`** — a **read-only** directory report (counts, sizes, per-extension breakdown,
  largest / newest / oldest), in a separate module that shares no code with mail — proving the seam
  across domains. Optional `FilesModule:Root` path sandbox.
- **Notifications** — scheduled runs fan out a plain-text digest to **Telegram, Discord, email, and
  Slack** (any subset; each a no-op when unconfigured).
- **Dynamic plugins** — drop an external `*.dll` into `plugins/` and its capabilities load at
  startup — no host recompile (opt-in, fail-soft, full-trust).
- **Opt-in auth** — API-key Bearer for `/api` · `/mcp`, cookie login for the dashboard; open on
  localhost when unset.
- **Rich dashboard** — interactive ApexCharts report charts (vendored locally, no CDN), live job status.
- **Desktop GUI (Avalonia, MVP)** — a cross-platform desktop app with a schema-driven capability form,
  built on the same REST client core as the CLI.

## Contents

- [Requirements](#requirements)
- [Quick start](#quick-start)
- [Configuration & secrets](#configuration--secrets) — [IMAP](#imap-mailanalyze) ·
  [Notifications](#notification-channels) · [LLM](#llm-classification-optional) · [Auth](#authentication-optional)
- [Client surfaces](#client-surfaces) — [Dashboard](#dashboard) · [REST](#rest-api) · [MCP](#mcp) ·
  [CLI](#cli-client) · [Desktop GUI](#desktop-gui-avalonia)
- [Scheduling](#scheduling)
- [Adding a capability](#adding-a-new-capability) · [Plugins](#plugins-dynamic-capabilities-from-external-dlls)
- [Testing](#testing) · [Project layout](#project-layout)

## Requirements

- **.NET 10 SDK** (required)
- Optional, per integration you enable: an **IMAP** account/app-password (`mail.analyze`); a
  **Telegram / Discord / email / Slack** channel for digests; an **Anthropic** API key (LLM
  classification); a **Chromium** install via Playwright (E2E tests only — see [Testing](#testing))

All optional integrations are **opt-in** — Sentinel builds and runs with none of them configured.

## Quick start

**Windows, no typing:** double-click **`Start-Sentinel.bat`** in the project folder — it starts the host
and opens the dashboard in your browser automatically. (Desktop app: **`Start-Desktop.bat`**.)
The non-developer walkthrough is in **[docs/시작하기.md](docs/시작하기.md)** (Korean).

**From a terminal:**

```bash
dotnet run --project src/Sentinel.Host      # build + run the host
```

The host starts on `http://localhost:5034` (see `src/Sentinel.Host/Properties/launchSettings.json`).
On startup it applies pending EF Core migrations to a SQLite database at
`%LocalAppData%\xzawedSentinel\sentinel.db`, then starts the job worker and scheduler. Open `/` for
the dashboard.

## Configuration & secrets

**Secrets never go in `appsettings.json`.** Use .NET user-secrets in development (and DPAPI /
Windows Credential Manager for real use). Initialize once:

```bash
dotnet user-secrets init --project src/Sentinel.Host
```

Non-secret settings (mail defaults, keyword→category rules, notification trigger, LLM model, plugin
directory, schedules) live in `src/Sentinel.Host/appsettings.json`.

### IMAP (`mail.analyze`)

```bash
dotnet user-secrets set "Imap:Host" "imap.example.com" --project src/Sentinel.Host
dotnet user-secrets set "Imap:Port" "993" --project src/Sentinel.Host
dotnet user-secrets set "Imap:User" "you@example.com" --project src/Sentinel.Host
dotnet user-secrets set "Imap:Password" "your-app-password" --project src/Sentinel.Host
```

Folder defaults to `INBOX` (override with `Imap:Folder`).

### Notification channels

Scheduled `mail.analyze` runs (with `notify:true`) **fan out** a digest to every configured channel —
set any subset. Each channel is a **silent no-op** when its secret is missing, and one channel
failing never blocks the others or the job. Set the secret(s) for the channels you want:

| Channel | user-secrets key(s) | How to get it |
|---|---|---|
| **Telegram** | `Telegram:BotToken`, `Telegram:ChatId` | Message [@BotFather](https://t.me/BotFather) → `/newbot` for the token; message your bot once, then read `message.chat.id` from `https://api.telegram.org/bot<token>/getUpdates` |
| **Discord** | `Discord:WebhookUrl` | Server Settings → Integrations → Webhooks → New Webhook → Copy URL |
| **Email (SMTP)** | `Email:SmtpHost`, `SmtpPort`, `SmtpUser`, `SmtpPassword`, `From`, `To` | Your mail provider's SMTP credentials |
| **Slack** | `Slack:WebhookUrl` | Your Slack app → Incoming Webhooks → Add New Webhook to Workspace → Copy URL |

```bash
# example: Slack
dotnet user-secrets set "Slack:WebhookUrl" "https://hooks.slack.com/services/T…/B…/…" --project src/Sentinel.Host
```

Digests are plain text; each channel neutralizes untrusted mail-subject markup for its own format
(Slack/Discord escaping, no HTML). See [Scheduling](#scheduling) for the trigger and report-link options.

### LLM classification (optional)

`mail.analyze` can add an **LLM-based** `aiCategories` to the report (alongside the rule-based
`categories`) by classifying this run's subjects via the Anthropic Messages API. Opt-in — with no
key, no `aiCategories` and behavior is unchanged:

```bash
dotnet user-secrets set "Llm:ApiKey" "sk-ant-..." --project src/Sentinel.Host
```

The key is sent in the `x-api-key` header (never the URL, so never logged). `Model` / `BaseUrl` /
`MaxSubjects` / `MaxTokens` / `Categories` have non-secret defaults under `Llm` in `appsettings.json`.
Classification is **best-effort** (a failure omits `aiCategories`; the job still succeeds), and mail
subjects are untrusted — the LLM output is validated against the candidate set (out-of-set → `기타`,
the "other" bucket; length mismatch → omitted), so prompt injection can at worst mis-classify,
never execute code or exfiltrate data.

### Authentication (optional)

Two independent, opt-in secrets. Set **both** before binding the host to any non-localhost
interface; when unset, that surface is open (localhost trust) and the host logs a startup warning.
`/health` is always open.

```bash
# machine clients: /api/* and /mcp require Authorization: Bearer <key>
dotnet user-secrets set "Auth:ApiKey" "$(openssl rand -hex 32)" --project src/Sentinel.Host

# humans: the dashboard (/, /jobs, /report/{id}) requires a cookie login (redirects to /login)
dotnet user-secrets set "Auth:DashboardPassword" "your-dashboard-password" --project src/Sentinel.Host
```

## Client surfaces

### Dashboard

Open `/` to see every registered capability with a **Run** button. After a run, follow the
report link to `/report/{id}` for sender/domain/category bar charts — rendered with **ApexCharts**
(interactive, responsive) vendored locally under `src/Sentinel.Host/wwwroot/js/` (no runtime CDN, no
config, no secret). `/jobs` shows recent job runs and their status live (no page refresh).

### REST API

- `GET /api/capabilities` — list capabilities and their input JSON schemas
- `POST /api/capabilities/{id}/run` — run with a JSON body of parameters; blocks until the job
  finishes, returns `{ jobRunId, status, reportId, error }`
- `GET /api/jobs`, `GET /api/jobs/{id}` — job run status
- `GET /api/reports/{id}` — the report payload (JSON)

```bash
curl -X POST http://localhost:5034/api/capabilities/mail.analyze/run \
  -H "Content-Type: application/json" -d "{\"topN\": 10}"
# with auth: add  -H "Authorization: Bearer <your-key>"
```

### MCP

An MCP server is mounted at `/mcp` (Streamable HTTP). Every capability is exposed as one MCP tool
named after its id (e.g. `mail.analyze`), with the same input schema as REST. Point any MCP client
at `http://localhost:5034/mcp` (send `Authorization: Bearer <key>` if `Auth:ApiKey` is set).

### CLI client

`sentinel-cli` (`src/Sentinel.Cli`) drives a running host over REST:

```bash
dotnet run --project src/Sentinel.Cli -- list
dotnet run --project src/Sentinel.Cli -- run mail.analyze --input '{"topN":20}' --report
dotnet run --project src/Sentinel.Cli -- run files.report --input-file input.json
dotnet run --project src/Sentinel.Cli -- report mail-20260712-...
# remote host / API key (or env SENTINEL_HOST / SENTINEL_API_KEY):
dotnet run --project src/Sentinel.Cli -- list --host http://server:5034 --api-key <key>
```

The API key is sent only in the `Authorization: Bearer` header — never printed or logged. Exit
codes: `0` success, `1` runtime failure (run not `Succeeded`, report 404, network/HTTP error),
`2` usage error.

### Desktop GUI (Avalonia)

`Sentinel.Desktop` is a cross-platform desktop app (Avalonia 11.3) built on the same REST client
core as the CLI (`Sentinel.Client`):

```bash
dotnet run --project src/Sentinel.Desktop
```

It seeds its host/key from `SENTINEL_HOST` / `SENTINEL_API_KEY` on first run, then organizes the app
into tabs (**실행 / 리포트 / 잡 / 설정**). It lists capabilities, builds an input form **from each
capability's JSON Schema** (text/number/boolean fields, `required` marked), runs it, and shows the
report and recent jobs.

**v1.1 (this slice) adds:**

- **In-app connection settings** — the **설정** tab has a host URL field and an API-key field with a
  **연결 (Connect)** button. The **host is persisted** to `%AppData%\Sentinel\settings.json` and
  restored on next launch (once saved, it takes precedence over `SENTINEL_HOST`).
- **The API key is session-only** — entered masked, held only in memory, and sent **only** as the
  `Authorization: Bearer` header. It is **never written to disk or logged** — the persisted settings
  model has no key field at all (structurally enforced).
- **Shape-branched report views** — the **리포트** tab renders the report by payload shape (mail
  senders/domains/categories/AI-categories, or the files summary + tables), mirroring the dashboard's
  `/report/{id}`; an unrecognized shape falls back to raw JSON. `ReportView.Parse` is pure and never
  throws on malformed input.

(Still native tables rather than the dashboard's interactive ApexCharts — that stays Blazor/JS only.)

## Scheduling

`mail.analyze` can run on a cron schedule and (with `notify:true`) push a digest. Configure in
`appsettings.json`:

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

- **`Schedules`** — a list of `{ CapabilityId, Cron, Input, TimeZone? }`; `Input` is a **JSON string**
  (note the escaped quotes). `TimeZone` is an optional IANA/Windows id (e.g. `"Asia/Seoul"`); omit
  for server-local, an unrecognized id falls back to local with a warning. The default list is empty
  (nothing runs automatically). Manual runs never pass `notify:true`, so they never notify.
- **Fail-soft** — each entry is validated at startup (registered CapabilityId, valid Cron, parseable
  Input); an invalid entry is skipped with a warning while the rest run — a typo never stops the host.
- **`NotificationTrigger`** — `"Always"` (default) sends every time; `"OnNewSenders"` only when the
  run found a genuinely new sender.
- **`DashboardBaseUrl`** (not a secret) — when set, the digest ends with a
  `🔗 리포트: {DashboardBaseUrl}/report/{reportId}` link.
- Notifications and sender-history recording are **best-effort** — a failure there is logged; the job
  still succeeds.

## Adding a new capability

1. Implement `ICapability` in a project that references `Sentinel.Abstractions`: a `Descriptor` built
   with `SchemaBuilder.Object(...)`, plus `ExecuteAsync(ctx, input, ct)` returning a `CapabilityResult`.
2. Register it: `services.AddSingleton<ICapability, YourCapability>()` (see
   `src/Sentinel.Modules.Mail/MailModuleServiceCollectionExtensions.cs` or `…Files/…Extensions.cs`),
   and wire the extension into `AddSentinelPlatform`
   (`src/Sentinel.Host/Composition/SentinelPlatformExtensions.cs`).
3. Done — it now appears in `GET /api/capabilities`, as an MCP tool, and as a dashboard card. No REST,
   MCP, or Blazor code changes.

## Plugins (dynamic capabilities from external DLLs)

Add capabilities **without recompiling the host** by dropping a compiled DLL into a `plugins/` folder
next to the host binary (configurable via `Plugins:Directory`; a relative path resolves against the
app base directory). On startup the host scans the folder, loads each `*.dll` in its own
`AssemblyLoadContext`, discovers concrete `ICapability` types by reflection, and registers them — a
plugin capability auto-exposes via REST / MCP / dashboard exactly like a built-in.

> **⚠️ Trust warning — plugins run at FULL TRUST.** A plugin executes arbitrary in-process code with
> the host's privileges (the standard VS Code-extension / MSBuild-task model; there is no sandbox).
> **Only install plugins you trust — a plugin can do anything the host can.**

A plugin is a `net10.0` class library referencing only `Sentinel.Abstractions`. The capability needs
a **public parameterless constructor**; resolve services from `CapabilityContext.Services` at runtime.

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

Build it, copy the output DLL (plus its own dependencies) into `plugins/`, and restart. Everything is
**opt-in and fail-soft**: no `plugins/` folder → nothing loaded; a bad DLL, reflection failure,
missing parameterless constructor, or an id that collides with a built-in (built-ins always win) is
logged and skipped — the host never crashes.

## Testing

```bash
dotnet test tests/Sentinel.Tests               # unit + integration (255 tests)

npx --yes playwright@1.61.0 install chromium    # one-time browser install
dotnet test tests/Sentinel.E2E                 # real-browser dashboard + MCP client E2E (2 tests)
```

## Project layout

| Project | Role |
|---|---|
| `src/Sentinel.Abstractions` | Extension-seam contracts (`ICapability`, `IReportStore`, `INotifier`, `ISenderHistoryStore`, `ILlmClassifier`, `SchemaBuilder`, DTOs) — no dependencies |
| `src/Sentinel.Core` | Job domain/orchestration: queue, worker, scheduler, capability registry |
| `src/Sentinel.Infrastructure` | EF Core + SQLite persistence and migrations (job runs, reports, sender history) |
| `src/Sentinel.Modules.Mail` | The `mail.analyze` capability (IMAP → analysis → report → optional digest) |
| `src/Sentinel.Modules.Files` | The `files.report` capability (read-only directory scan → report) |
| `src/Sentinel.Modules.Notifications` | `INotifier` implementations: Telegram, Discord, email (SMTP via MailKit), Slack |
| `src/Sentinel.Modules.Llm` | `ILlmClassifier`: `AnthropicClassifier` (opt-in, best-effort subject classification → `aiCategories`) |
| `src/Sentinel.Host` | ASP.NET Core process: REST API, MCP server, Blazor Server dashboard, plugin loader |
| `src/Sentinel.Client` | Shared REST client core (`ISentinelClient`/`SentinelClient` + DTOs) used by both the CLI and the desktop GUI |
| `src/Sentinel.Cli` | Standalone console client (`sentinel-cli`) driving the host over REST via `Sentinel.Client` + pure `CliArgs` |
| `src/Sentinel.Desktop.Core` | Testable desktop-GUI core (no Avalonia): `MainViewModel`, `SchemaForm`, commands — depends only on `ISentinelClient` |
| `src/Sentinel.Desktop` | Avalonia 11.3 desktop app (MVP) — thin XAML views bound to `Sentinel.Desktop.Core`'s `MainViewModel` |
| `tests/Sentinel.Tests` | xUnit unit + integration tests (255) |
| `tests/Sentinel.E2E` | Playwright dashboard E2E + MCP client E2E (2) |

See `CLAUDE.md` for architectural details and development gotchas, and `docs/superpowers/specs/` for
the per-slice design documents.
