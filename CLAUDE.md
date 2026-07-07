# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

Sentinel is a personal, extensible .NET 10 automation platform. Slice 1 (complete) ships the
extension seam plus one real capability: `mail.analyze` (IMAP mailbox header analysis → a
sender/domain/keyword/category report). See `docs/superpowers/specs/2026-07-07-sentinel-slice1-design.md`
for the full design rationale and `docs/superpowers/PROGRESS.md` for the task-by-task build history.

## Commands

```bash
# Build (warnings are errors — must be 0/0)
dotnet build Sentinel.slnx -warnaserror

# Run all unit + integration tests (47 tests)
dotnet test tests/Sentinel.Tests

# Run a single test class or method by (partial) fully qualified name
dotnet test tests/Sentinel.Tests --filter "FullyQualifiedName~MailAnalyzerSenderTests"

# Run the browser + MCP-client E2E suite (2 tests) — needs a Chromium install once per machine:
npx --yes playwright@1.61.0 install chromium
dotnet test tests/Sentinel.E2E

# Run the host (dashboard on http://localhost:5034, REST under /api, MCP at /mcp)
dotnet run --project src/Sentinel.Host

# Add an EF Core migration (tool: dotnet tool install --global dotnet-ef --version 10.0.9)
dotnet ef migrations add <Name> --project src/Sentinel.Infrastructure --startup-project src/Sentinel.Infrastructure
```

## Architecture (big picture)

**The extension seam.** Implement `ICapability` in `Sentinel.Abstractions` and register it in DI
(`services.AddSingleton<ICapability, YourCapability>()`) — it is then automatically exposed as:
a REST endpoint (`POST /api/capabilities/{id}/run`), an MCP tool (one `CapabilityTool` per
descriptor, name = `Descriptor.Id`), and a dashboard card (`/` lists every registered capability
with a run button). One `CapabilityDescriptor.InputSchema` (a JSON Schema 2020-12 object built via
`SchemaBuilder.Object(...)`) drives input validation/rendering in all three places.

**Data flow.** A trigger — dashboard button click, `POST /api/capabilities/{id}/run`, an MCP
`tools/call`, or a future cron schedule (`SchedulerWorker` + `Cronos`, wired but no schedules
configured in slice 1) — calls `IJobService` (`EnqueueAsync` fire-and-forget, or
`RunAndWaitAsync` which blocks until completion; REST/MCP/dashboard all use `RunAndWaitAsync`).
`JobService` persists a `JobRun` (Queued) and pushes a `JobItem` onto the in-memory
`ChannelJobQueue` (`Channel<JobItem>`, single reader). The single `JobWorker`
(`BackgroundService`) dequeues, marks the run Running, resolves the capability from
`ICapabilityRegistry`, builds a per-job DI scope (`services.CreateScope()`) and a
`CapabilityContext { Logger, Services }`, calls `ExecuteAsync`, then marks the run
Succeeded/Failed, persists via EF, and calls `IJobStatusNotifier.Publish` so the Blazor
dashboard (`Jobs.razor`) updates live without a page refresh.

**First capability: `mail.analyze`** (`Sentinel.Modules.Mail`). `ImapMailSource` (MailKit) opens
an IMAP folder read-only and fetches only envelope headers (From/Subject/Date) — no message
bodies are ever read. `MailAnalyzer` (pure function, no I/O) computes top senders/domains, new
senders (in slice 1 = distinct sender addresses in the analyzed window; `MailAnalyzeCapability`
passes `knownSenders: null`, so there is no cross-run first-seen history yet — that lands in
slice 2), subject keyword frequency, and rule-based categories
(`KeywordAnalysis.Compute`, rules configurable under `MailModule:Rules` in `appsettings.json`).
`MailAnalyzeCapability` wires source → analyzer → `IReportStore`, returning the report JSON plus
a `reportId` artifact.

**Host** (`Sentinel.Host`, ASP.NET Core) mounts, from `Program.cs`: `GET /health`, the REST API
(`SentinelApi.MapSentinelApi`, under `/api`), the MCP server (`app.MapMcp("/mcp")`), and the
Blazor Server dashboard (`/`, `/jobs`, `/report/{id}`) — plus three hosted services registered in
this order: `DbMigratorHostedService` (applies pending EF migrations), `JobWorker`, `SchedulerWorker`.

## Project layout

- `src/Sentinel.Abstractions` — the extension-seam contracts: `ICapability`, `CapabilityDescriptor`,
  `CapabilityContext`, `CapabilityResult`, `IReportStore`, `SchemaBuilder`. No dependencies on any
  other Sentinel project (this is what makes the seam swappable for dynamic plugin loading later).
- `src/Sentinel.Core` — job domain and orchestration: `JobRun`/`RunStatus` state machine,
  `ChannelJobQueue`, `JobService`, `JobWorker`, `SchedulerWorker` + `Cronos`-based schedule calc,
  `ICapabilityRegistry`/`CapabilityRegistry`. Depends only on `Sentinel.Abstractions`.
- `src/Sentinel.Infrastructure` — EF Core + SQLite persistence: `SentinelDbContext`
  (`JobRuns`, `Reports`), `EfJobRunStore`/`EfReportStore` (factory-backed), migrations,
  `DbMigratorHostedService`, the design-time `SentinelDbContextFactory`.
- `src/Sentinel.Modules.Mail` — the `mail.analyze` capability: `ImapMailSource`, `MailAnalyzer`,
  `KeywordAnalysis`, `MailReport`. Depends only on `Sentinel.Abstractions` (module isolation rule).
- `src/Sentinel.Host` — the ASP.NET Core process: composition (`SentinelPlatformExtensions`,
  `McpExtensions`), REST (`Api/SentinelApi.cs`), MCP tool adapter (`Mcp/CapabilityTool.cs`), and
  the Blazor dashboard (`Components/`).
- `tests/Sentinel.Tests` — xUnit unit + integration tests (47 tests): pure-logic unit tests per
  project plus a `WebApplicationFactory<Program>`-based REST integration test
  (`Integration/RestFlowTests.cs`) with a fake `IMailSource`.
- `tests/Sentinel.E2E` — Playwright dashboard E2E + MCP client E2E (2 tests), both driving a real
  Kestrel instance of the Host (`KestrelWebFactory`) with a fake `IMailSource` and a temp SQLite file.

## Gotchas (things that bit us during development)

- **Central Package Management**: every package version lives in `Directory.Packages.props`.
  Never add `Version="..."` to a `<PackageReference>` in a `.csproj` — that's NU1008 (and an
  error, since warnings are errors). `Directory.Build.props` sets `net10.0` /
  `Nullable=enable` / `ImplicitUsings=enable` / `TreatWarningsAsErrors=true` for every project
  (`EnforceCodeStyleInBuild` is intentionally left off).
- **Captive-dependency avoidance**: `JobWorker`, `SchedulerWorker`, `JobService`, and the EF
  stores are all singletons (hosted services must be), so `EfJobRunStore`/`EfReportStore` take
  `IDbContextFactory<SentinelDbContext>` and create a fresh `DbContext` per method call — never
  inject a scoped `DbContext` directly into anything the worker/JobService touches.
- **Signals identity**: `JobService` owns the completion-signal dictionary
  (`ConcurrentDictionary<Guid, TaskCompletionSource<JobRun>> Signals`). DI registers that exact
  dictionary instance for `JobWorker` to consume (`sp.GetRequiredService<JobService>().Signals`
  in `SentinelPlatformExtensions`) — if a new registration ever creates a *second* dictionary,
  `RunAndWaitAsync` callers hang forever.
- **Report JSON casing contract**: the report payload's top-level keys are camelCase
  (`total`, `topSenders`, `topDomains`, `newSenders`, `topKeywords`, `categories`, `range`) but the
  *nested* record properties are PascalCase (`Address`, `Count`, `Domain`, `Category`, `Keyword`)
  because no `JsonSerializerOptions` naming policy is applied when serializing the anonymous
  wrapper object in `MailAnalyzeCapability`. Consumers (`Report.razor`, tests) read the nested
  keys as PascalCase — don't "fix" this casing without updating every reader.
- **SQLite + EF quirks**: the SQLite EF Core provider cannot translate `ORDER BY` on a
  `DateTimeOffset` column, so `EfJobRunStore.ListRecentAsync` loads all rows and sorts/takes in
  memory (fine at personal-tool scale; would need a sortable column at scale). EF Core 10's
  native JSON column support is SQL Server–only — SQLite still stores the report JSON as plain
  TEXT. On Windows, test fixtures that use a temp-file SQLite DB add `;Pooling=False` to the
  connection string to avoid a file-lock on cleanup (`KestrelWebFactory`, integration tests).
- **NuGet audit suppression**: `Directory.Build.props` scopes a suppression for
  `GHSA-2m69-gcr7-jv3q` (`SQLitePCLRaw.lib.e_sqlite3`, transitive via EF Core Sqlite) — there is
  no patched version anywhere in the current `Microsoft.Data.Sqlite` dependency chain yet.
- **Unauthenticated surface (localhost only)**: the REST API (`/api/*`) and MCP endpoint (`/mcp`)
  have no authentication/authorization in slice 1 — they are intended for localhost / single-user
  use only. Add authN/authZ before exposing the host on any non-localhost interface.
- **MCP wiring**: the MCP endpoint is `/mcp` (`app.MapMcp("/mcp")`). Each capability becomes a
  dynamic `CapabilityTool : McpServerTool`; SDK 1.4.0 makes `McpServerTool.Metadata` abstract, so
  `CapabilityTool` overrides it with an empty list. Client-side (tests, and any future agent),
  use `HttpClientTransport` + `McpClient.CreateAsync` — the pre-1.x `SseClientTransport` API no
  longer applies.
- **Blazor Server host model**: uses the modern `App.razor` + `blazor.web.js` setup with
  `@rendermode InteractiveServer` (requires `@using static Microsoft.AspNetCore.Components.Web.RenderMode`
  in `_Imports.razor` for the shorthand), and `app.UseAntiforgery()` is required before mapping
  the root component. Razor reserves the literal `<text>` tag (RZ1023: can't carry attributes),
  so `BarChart.razor`'s SVG `<text>` label is emitted via a `MarkupString` with the label
  HTML-encoded manually (`WebUtility.HtmlEncode`) — the label comes from untrusted mail subject
  data.
- **Playwright E2E**: needs a Chromium browser installed once per machine
  (`npx --yes playwright@1.61.0 install chromium`; no `pwsh` required) — the browser cache is
  machine-global, not per-repo, so CI must run the install step.
- **Secrets**: IMAP credentials (`Imap:Host`/`Port`/`User`/`Password`) must never go in
  `appsettings*.json`. Use `dotnet user-secrets` in dev (see README) and DPAPI / Windows
  Credential Manager for real use. `.gitignore` excludes `*.db`/`*.db-*` and secret files —
  never commit real credentials or a populated `sentinel.db`.
- **Adding a capability**: implement `ICapability` (a `Descriptor` built with
  `SchemaBuilder.Object(...)` plus `ExecuteAsync`), then register it as `ICapability` in DI
  (see `MailModuleServiceCollectionExtensions.AddMailModule` for the pattern). No REST, MCP, or
  dashboard code needs to change — it appears in all three automatically via
  `ICapabilityRegistry`.
