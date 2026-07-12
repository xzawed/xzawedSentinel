# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

Sentinel is a personal, extensible .NET 10 automation platform. Slice 1 shipped the extension
seam plus one real capability: `mail.analyze` (IMAP mailbox header analysis → a
sender/domain/keyword/category report). Slice 2 (complete) makes it a daily-usable tool: `mail.analyze`
now runs on a config-bound cron schedule, tracks a cross-run sender history so `newSenders` are
genuinely first-seen, and can push a plain-text digest via Telegram (best-effort). Slice 3 (complete)
hardens scheduling reliability: schedule config is now **fail-soft** — `ScheduleBuilder` validates
each entry (CapabilityId / Cron / Input JSON) at bind time and skips invalid ones with a warning
instead of crashing the host, and `SchedulerWorker` isolates each schedule's loop so one schedule's
failure can't fault the host. Slice 4 (complete) adds **opt-in API-key authentication** to the
programmatic surfaces: when `Auth:ApiKey` is set, `/api/*` and `/mcp` require
`Authorization: Bearer <key>`; when it is unset they stay open (localhost trust, as before).
Slice 5 (complete) is store hardening: sender-history lookup is now a bounded **subset probe**
(query cost scales with the run, not the table) and `JobRun` listing uses a sortable
`CreatedAtTicks` column for a real SQL `ORDER BY … LIMIT` (no more whole-table memory sort).
Slice 6 (complete) is a polish pass: **per-schedule time zone** (`ScheduleConfig.TimeZone`,
fail-soft to `Local`), migrator start/complete logging, dashboard request-scoped cancellation +
timeout, expanded test coverage, and cosmetic cleanups. Slice 7 (complete) finishes the auth story:
**opt-in cookie login on the Blazor dashboard** — when `Auth:DashboardPassword` is set the dashboard
requires login (redirect to `/login`), when unset it stays open (localhost trust). Slice 8 (complete)
adds a **Discord notification channel** (`DiscordNotifier`, a second `INotifier`) and makes
`mail.analyze` **fan out** the digest to all configured channels (Telegram + Discord). Slice 9
(complete) adds an **email (SMTP) notification channel** (`EmailNotifier` via an `IEmailSender`
seam + `MailKitEmailSender`), so the digest now fans out to Telegram, Discord, **and** email.
Slice 10 (complete) adds a **Slack notification channel** (`SlackNotifier`, a fourth `INotifier`
posting to a Slack incoming webhook), so the digest now fans out to Telegram, Discord, email,
**and** Slack. Slice 11 (complete) re-proves the `ICapability` extension seam in a **second
domain**: `files.report` (`Sentinel.Modules.Files`), a **read-only** filesystem directory report
(file count/size, per-extension breakdown, largest files, newest/oldest) that shares zero code
with the mail module and is auto-exposed via REST/MCP/dashboard purely by DI registration — the
same proof slice 1 gave for `mail.analyze`, now independently confirmed. Slice 12 (complete) adds a
**dashboard report link to the digest**: when `MailModule:DashboardBaseUrl` is set, `mail.analyze`
appends `🔗 리포트: {baseUrl}/report/{reportId}` so notification recipients click through to the
full report (unset → no link; base URL is config, not a secret). Slice 13 (complete) adds **opt-in
LLM mail classification**: when `Llm:ApiKey` is set, `mail.analyze` classifies this run's subjects
into candidate categories via the Anthropic Messages API (`AnthropicClassifier`, a new
`Sentinel.Modules.Llm`) and adds an `aiCategories` breakdown to the report **alongside** the
rule-based `categories` (not a replacement); it is best-effort (LLM failure omits `aiCategories`,
the job still succeeds) and unset → no `aiCategories` (behavior unchanged). Slice 14 (complete)
replaces the report-detail page's self-made SVG bar chart with **ApexCharts** (interactive JS
charts): ApexCharts v3.54.1 (MIT) is vendored locally under `wwwroot/js/` (no runtime CDN) behind
a thin JS interop wrapper, rendered by a new `ApexBarChart.razor` component; `Report.razor` now
runs `@rendermode InteractiveServer` so the JS interop can execute (static SSR cannot). An
adversarial security verify caught a **Critical XSS** in this slice — ApexCharts' tooltip title is
written via `innerHTML` with a passthrough formatter, a sink for the attacker-controlled sender
labels — fixed by disabling the tooltip entirely (`tooltip.enabled=false`); axis labels remain
safe SVG text and values still show via on-bar data labels. `BarChart.razor` (the original
dependency-free SSR chart) is retained. Slice 15 (complete) is the **architectural culmination of
the extension seam**: **dynamic plugin loading** — external DLLs dropped in a `plugins/` folder are
loaded via `AssemblyLoadContext`, their `ICapability` implementations discovered by reflection and
auto-exposed through the existing REST/MCP/dashboard seam **without recompiling the host**. The
`PluginLoadContext` delegates the shared contract (`Sentinel.Abstractions`) to the default ALC so a
plugin's `ICapability` shares type identity with the host's copy. Opt-in (no `plugins/` → no-op) and
fail-soft (a bad DLL, reflection failure, non-parameterless capability, or duplicate id is
logged + skipped, never crashes the host); `CapabilityRegistry` duplicate-id handling changed from
throw → skip+warn (first-wins). **Trust model: plugins run at FULL TRUST, no sandbox — only install
plugins you trust; a plugin can do anything the host can** (the standard VS Code-extension model).
Slice 16 (complete) adds a **fourth client surface**: `Sentinel.Cli` (`sentinel-cli`), a standalone
console app that drives the host purely over REST — `list` capabilities, `run` one (with `--input`
/ `--input-file` / `--report`), and `report <id>`. Its testable core is `SentinelClient`
(an `HttpClient` REST wrapper with light DTOs, no Sentinel project refs) plus a hand-rolled pure
`CliArgs.Parse` (no new deps); the API key travels only in the `Authorization: Bearer` header and is
never printed. This fulfills P2-1's "a client that drives the host" intent in a fully testable form
(a desktop GUI is deferred). Slice 17 (complete, MVP) delivers that deferred desktop GUI: a **fifth
client surface**, `Sentinel.Desktop` (Avalonia 11.3). `SentinelClient`/`ISentinelClient`/DTOs were
first **extracted from `Sentinel.Cli` into a new `src/Sentinel.Client` library** so the CLI and the
GUI share one REST core (`CapabilityInfo` gained `InputSchema`; the client gained `GetJobsAsync`/
`JobInfo`). The GUI's logic lives in a **no-Avalonia** classlib, `src/Sentinel.Desktop.Core`
(`ViewModelBase`, `RelayCommand`/`AsyncRelayCommand`, `SchemaFormField`, `SchemaForm` — a pure
schema→form/form→JSON mapper — and `MainViewModel`, which depends only on `ISentinelClient`), unit
tested with a fake `ISentinelClient`; `src/Sentinel.Desktop` itself is thin XAML views (compiled
bindings) binding to `MainViewModel`. Host/API key come from `SENTINEL_HOST`/`SENTINEL_API_KEY` env
vars, same as the CLI. **MVP boundaries (current limitations, not gaps to silently work around):**
host/API-key configuration is env-var-only (no in-app settings/host-switching yet); the report is
shown as pretty-printed read-only JSON, not shape-branched charts/tables like `Report.razor`; and
it's a single `MainViewModel` (no multi-VM split, no nav tabs, no raw-JSON fallback input) — all
deferred to v1.1. An adversarial verify pass on this slice found and fixed one real bug:
`SchemaForm.ToJson` used to always emit boolean fields, so an untouched toggle silently overrode a
server-side default (e.g. `files.report`'s `recursive=true` → sent as `false`); booleans are now
three-state (`bool?`) and an unset one is **omitted** so the server's own default applies.
Slice 18 (complete) is **desktop GUI v1.1**, resolving those MVP boundaries: an in-app **설정
(Settings)** tab with a host field + API-key field + **Connect** button — the **host is persisted**
to `%AppData%\Sentinel\settings.json` (`ISettingsStore`/`JsonFileSettingsStore` + `AppSettings`, all
in `Sentinel.Desktop.Core`) and restored next launch, while the **API key is session-only** (masked
input, in-memory, Bearer-header only, **never persisted or logged** — `AppSettings` has no key field,
structurally enforcing it); **nav tabs** (실행/리포트/잡/설정); and **shape-branched report views**
via a pure `ReportView.Parse` (mail/files/raw, never throws on malformed input) rendered by
type-selected Avalonia `DataTemplate`s instead of raw JSON. An adversarial verify pass found + fixed
two real bugs — `ReportView.Parse`'s top-level `GetInt32`/`GetInt64` threw on a fractional/out-of-range
discriminator (→ `TryGet` raw-fallback), and `JsonFileSettingsStore.Save` was not fail-soft like
`Load` (a persist failure could crash the app via the async-void command → made symmetric).
See
`docs/superpowers/specs/2026-07-07-sentinel-slice1-design.md`,
`docs/superpowers/specs/2026-07-08-sentinel-slice2-design.md`,
`docs/superpowers/specs/2026-07-08-sentinel-slice3-design.md`,
`docs/superpowers/specs/2026-07-11-sentinel-slice4-auth-design.md`,
`docs/superpowers/specs/2026-07-11-sentinel-slice5-store-hardening-design.md`,
`docs/superpowers/specs/2026-07-11-sentinel-slice6-polish-design.md`,
`docs/superpowers/specs/2026-07-11-sentinel-slice7-dashboard-auth-design.md`,
`docs/superpowers/specs/2026-07-12-sentinel-slice8-discord-channel-design.md`,
`docs/superpowers/specs/2026-07-12-sentinel-slice9-email-channel-design.md`,
`docs/superpowers/specs/2026-07-12-sentinel-slice10-slack-channel-design.md`,
`docs/superpowers/specs/2026-07-12-sentinel-slice11-files-report-design.md`, and
`docs/superpowers/specs/2026-07-12-sentinel-slice12-report-link-design.md`,
`docs/superpowers/specs/2026-07-12-sentinel-slice13-llm-classification-design.md`, and
`docs/superpowers/specs/2026-07-12-sentinel-slice14-apexcharts-design.md`, and
`docs/superpowers/specs/2026-07-12-sentinel-slice15-dynamic-plugins-design.md`,
`docs/superpowers/specs/2026-07-12-sentinel-slice16-cli-client-design.md`, and
`docs/superpowers/specs/2026-07-12-sentinel-slice17-desktop-gui-design.md`, and
`docs/superpowers/specs/2026-07-12-sentinel-slice18-desktop-v1.1-design.md` for the full design
rationale and `docs/superpowers/PROGRESS.md` for the task-by-task build history.

## Agent roles (Claude main / Grok adversarial)

- **Claude** owns slice design, implementation, TDD, and primary commits.
- **Grok** owns **second-pass adversarial verification and review only** by default — it does
  **not** implement product fixes unless the user explicitly asks. Findings go to
  `docs/superpowers/reviews/` and pattern lines append to
  `docs/superpowers/reviews/LEARNING_LOG.md`.
- Role contract: `docs/superpowers/GROK_ROLE.md`. After a slice or PR is ready, hand off with:
  target (PR/branch/local), spec path, one-line intent, what you already verified, and focus areas.
- Treat Grok `request-changes` (critical/high) as blocking feedback to fix in-tree; do not "resolve"
  by re-scoping away real security/host-fault issues without user agreement.
- **왕복(핑퐁) 협업:** 슬라이스는 `docs/superpowers/handoff/<날짜>-<slug>.md` 스레드에서
  `빌드 → 적대검증 → 수정/반박 → 재검증 → 승인`으로 오간다. 맨 위 🎾 배너가 차례를 표시하고,
  실행 규칙은 `docs/superpowers/handoff/PROTOCOL.md`(단일 진실원)를 따른다. 트리거 — Claude:
  `핸드오프 <슬라이스>` / `네 차례`, Grok: `적대검증`. Claude 쪽 스킬은 `.claude/skills/handoff/`,
  Grok 쪽은 `.grok/skills/adversarial-review/`.

## Commands

```bash
# Build (warnings are errors — must be 0/0)
dotnet build Sentinel.slnx -warnaserror

# Run all unit + integration tests (255 tests)
dotnet test tests/Sentinel.Tests

# Run a single test class or method by (partial) fully qualified name
dotnet test tests/Sentinel.Tests --filter "FullyQualifiedName~MailAnalyzerSenderTests"

# Run the browser + MCP-client E2E suite (2 tests) — needs a Chromium install once per machine:
npx --yes playwright@1.61.0 install chromium
dotnet test tests/Sentinel.E2E

# Run the host (dashboard on http://localhost:5034, REST under /api, MCP at /mcp)
dotnet run --project src/Sentinel.Host

# Drive the host from the CLI (list capabilities, run one, fetch a report)
dotnet run --project src/Sentinel.Cli -- list
dotnet run --project src/Sentinel.Cli -- run mail.analyze --input '{"topN":20}' --report

# Run the desktop GUI (Avalonia; reads SENTINEL_HOST / SENTINEL_API_KEY like the CLI)
dotnet run --project src/Sentinel.Desktop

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
`tools/call`, or a cron schedule (`SchedulerWorker` + `Cronos`; schedules are bound from
appsettings `Schedules`, a list of `{CapabilityId, Cron, Input, TimeZone}` where `Input` is a JSON
string and `TimeZone` is an optional IANA/Windows id (slice 6 — resolved per-schedule, fail-soft to
`TimeZoneInfo.Local` when missing/invalid),
into `IReadOnlyList<ScheduledJob>` via `ScheduleBuilder.Build` — which validates each entry
(CapabilityId registered / Cron parseable via `CronPlan.IsValid` / Input JSON) and **fail-soft
skips** invalid entries with a warning rather than throwing; default is empty, see `ScheduleConfig`,
`ScheduleBuilder`, and `AddSentinelPlatform`) — calls `IJobService` (`EnqueueAsync` fire-and-forget, or
`RunAndWaitAsync` which blocks until completion; REST/MCP/dashboard all use `RunAndWaitAsync`,
`SchedulerWorker` uses `EnqueueAsync`). `JobService` persists a `JobRun` (Queued) and pushes a
`JobItem` onto the in-memory `ChannelJobQueue` (`Channel<JobItem>`, single reader). The single
`JobWorker` (`BackgroundService`) dequeues, marks the run Running, resolves the capability from
`ICapabilityRegistry`, builds a per-job DI scope (`services.CreateScope()`) and a
`CapabilityContext { Logger, Services }`, calls `ExecuteAsync`, then marks the run
Succeeded/Failed, persists via EF, and calls `IJobStatusNotifier.Publish` so the Blazor
dashboard (`Jobs.razor`) updates live without a page refresh.

**First capability: `mail.analyze`** (`Sentinel.Modules.Mail`). `ImapMailSource` (MailKit) opens
an IMAP folder read-only and fetches only envelope headers (From/Subject/Date) — no message
bodies are ever read. `MailAnalyzer` (pure function, no I/O) computes top senders/domains, new
senders, subject keyword frequency, and rule-based categories (`KeywordAnalysis.Compute`, rules
configurable under `MailModule:Rules` in `appsettings.json`). `MailAnalyzeCapability` wires
source → analyzer → `IReportStore`, returning the report JSON plus a `reportId` artifact. As of
slice 2, `newSenders` is genuinely first-seen across runs: `MailAnalyzeCapability` extracts this
run's sender addresses and probes which are already known via
`ISenderHistoryStore.GetKnownSubsetAsync(candidates)` (slice 5 — was `GetKnownAsync` loading the
whole table; the subset is exactly equivalent for `newSenders` since the analyzer only tests
this-run senders), passes the known subset as `knownSenders` to `MailAnalyzer.Analyze`, then
records this run's sender addresses via `RecordAsync` afterward (best-effort — a record failure is
logged and does not fail the run; the initial probe read is *not* best-effort, see Gotchas). The capability also accepts an input `notify`
(bool, default false); when `notify:true` and the configured `MailModule:NotificationTrigger`
(`Always` | `OnNewSenders`, default `Always`) is satisfied, it formats a `MailDigest` (pure,
plain-text) from the report and sends it (best-effort) to **all registered `INotifier`s** — Telegram,
(slice 8) Discord, (slice 9) email, and (slice 10) Slack — resolved via
`ctx.Services.GetServices(typeof(INotifier))` and fanned out with
per-channel try/catch (one channel failing doesn't stop the others or fail the run). As of slice 12,
when `MailModule:DashboardBaseUrl` is set the digest ends with a
`🔗 리포트: {baseUrl}/report/{reportId}` link (via `MailDigest.Format`'s optional `reportUrl` arg;
`reportId` is system-generated and the base URL is admin config, so no untrusted data enters the
link); unset → no link. Manual
dashboard/REST/MCP runs omit `notify` (default false) so they never trigger a notification —
only scheduled runs configured with `notify:true` do.

**Notification and sender-history seams.** Two new extension seams parallel `IReportStore`:
`INotifier` (`Sentinel.Abstractions`; `Task SendAsync(NotificationMessage message, ...)`, where
`NotificationMessage(string Text)` is plain text) is implemented by `TelegramNotifier` in the new
`Sentinel.Modules.Notifications` module (a typed `HttpClient` posting to the Telegram Bot API
`sendMessage` endpoint; no `parse_mode` is set). `ISenderHistoryStore` (`Sentinel.Abstractions`;
`GetKnownSubsetAsync(candidates)` / `RecordAsync(addresses, now)`) is implemented by `EfSenderHistoryStore` in
`Sentinel.Infrastructure`, backed by a `SeenSenders` table (`SeenSender { Address, FirstSeenAt }`,
addresses lower-cased, keyed by `Address`, first-seen timestamp preserved on re-record). Both are
registered as singletons in `AddSentinelPlatform` (`ISenderHistoryStore` factory-backed per the
captive-dependency pattern below; `INotifier` via `AddNotifications`/`AddHttpClient`).
`MailAnalyzeCapability` resolves both from `ctx.Services` (may be absent in tests) rather than
constructor-injecting them, so the mail module itself stays dependent only on `Sentinel.Abstractions`.

**Host** (`Sentinel.Host`, ASP.NET Core) mounts, from `Program.cs`: `GET /health`, the REST API
(`SentinelApi.MapSentinelApi`, under `/api`), the MCP server (`app.MapMcp("/mcp")`), and the
Blazor Server dashboard (`/`, `/jobs`, `/report/{id}`) — plus three hosted services registered in
this order: `DbMigratorHostedService` (applies pending EF migrations), `JobWorker`, `SchedulerWorker`.

## Project layout

- `src/Sentinel.Abstractions` — the extension-seam contracts: `ICapability`, `CapabilityDescriptor`,
  `CapabilityContext`, `CapabilityResult`, `IReportStore`, `SchemaBuilder`, and (slice 2) `INotifier`
  + `NotificationMessage`, `ISenderHistoryStore`, and (slice 13) `ILlmClassifier`. No dependencies
  on any other Sentinel project (this is what makes the seams swappable for dynamic plugin loading later).
- `src/Sentinel.Core` — job domain and orchestration: `JobRun`/`RunStatus` state machine,
  `ChannelJobQueue`, `JobService`, `JobWorker`, `SchedulerWorker` + `Cronos`-based schedule calc
  (`ScheduledJob`, `CronPlan` — including slice 3's `CronPlan.IsValid` cron pre-check),
  `ICapabilityRegistry`/`CapabilityRegistry`. As of slice 3, `SchedulerWorker` wraps each
  per-schedule loop in a try/catch so one schedule's unexpected failure is isolated + logged and
  never faults the host (defense-in-depth behind `ScheduleBuilder`'s bind-time validation).
  Depends only on `Sentinel.Abstractions`.
- `src/Sentinel.Infrastructure` — EF Core + SQLite persistence: `SentinelDbContext`
  (`JobRuns`, `Reports`, `SeenSenders`), `EfJobRunStore`/`EfReportStore`/`EfSenderHistoryStore`
  (all factory-backed), migrations (`InitialCreate`, `AddSeenSenders`, `AddJobRunCreatedAtTicks`),
  `DbMigratorHostedService`,
  the design-time `SentinelDbContextFactory`.
- `src/Sentinel.Modules.Mail` — the `mail.analyze` capability: `ImapMailSource`, `MailAnalyzer`,
  `KeywordAnalysis`, `MailReport`, and (slice 2) `MailDigest` (pure plain-text formatter),
  `NotificationTrigger` enum, `MailModuleOptions.NotificationTrigger`. Depends only on
  `Sentinel.Abstractions` (module isolation rule).
- `src/Sentinel.Modules.Notifications` (slice 2) — `INotifier` implementations:
  `TelegramNotifier` (typed `HttpClient`, posts plain text to the Telegram Bot API) + `TelegramOptions`
  (`BotToken`/`ChatId`), (slice 8) `DiscordNotifier` (typed `HttpClient`, posts to a Discord
  webhook with the message wrapped in a code block + `allowed_mentions:{parse:[]}` so untrusted mail
  subjects can't trigger markdown/pings; content truncated to Discord's 2000-char limit) +
  `DiscordOptions` (`WebhookUrl`), and (slice 9) `EmailNotifier` — SMTP via a thin `IEmailSender` seam
  (subject = digest's first line, body = full plain text, self-skips when `SmtpHost`/`From`/`To` is
  blank) — with `MailKitEmailSender` as the MailKit SMTP adapter (MailKit/MimeKit types never leave
  that class, same isolation rule as `ImapMailSource`) + `EmailOptions`
  (`SmtpHost`/`SmtpPort`/`SmtpUser`/`SmtpPassword`/`From`/`To`), and (slice 10) `SlackNotifier` (typed
  `HttpClient`, posts to a Slack incoming webhook with the message wrapped in a code block, its
  untrusted text HTML-entity-escaped `&`/`<`/`>` so a mail subject can't inject Slack broadcast pings
  or phishing links even on a code-fence breakout, `unfurl_links`/`unfurl_media` suppressed, content
  truncated to 3900 chars surrogate-safe) + `SlackOptions` (`WebhookUrl`). `AddNotifications` DI
  extension now registers **four** `INotifier`s (each self-skips when its own config is missing);
  `EmailNotifier` is registered as a plain `AddSingleton<INotifier, EmailNotifier>()` (not a typed
  `HttpClient`) since SMTP carries no token in a URL, so it needs no `RemoveAllLoggers()` call. As of slice 8,
  `MailAnalyzeCapability` resolves **all** registered `INotifier`s (`GetServices`) and **fans out**
  the digest to each with per-channel best-effort (one channel's failure is logged and doesn't stop
  the others or fail the run) — slice 9's `EmailNotifier` joins this fan-out with **zero**
  `MailAnalyzeCapability` changes. All user-secrets only. Depends only on `Sentinel.Abstractions`
  (module isolation rule).
- `src/Sentinel.Modules.Files` (slice 11) — the `files.report` capability: a **read-only**
  directory report re-proving the `ICapability` seam in the filesystem domain, zero shared code
  with the mail module. `FileEntry`/`IFileSystemSource`/`FileScanResult` (scan seam, mirrors
  `IMailSource`), `FileReport`/`ExtensionStat`/`FileStat` (records), `FileReportAnalyzer` (pure —
  per-extension breakdown, largest files, newest/oldest), `FilesModuleOptions`
  (`Root`/`DefaultTopN=10`/`MaxFiles=50000`, appsettings config — not secrets),
  `PhysicalFileSystemSource` (the only class touching `System.IO`, same isolation policy as
  `ImapMailSource`), `FileReportCapability` (id `files.report`; `ResolvePath` enforces the opt-in
  `FilesModule:Root` sandbox — see Gotchas), `FilesModuleServiceCollectionExtensions.AddFilesModule`.
  Report payload follows the same casing contract as mail: camelCase top-level keys
  (`path`, `recursive`, `totalFiles`, `totalSizeBytes`, `byExtension`, `largestFiles`, `newest`,
  `oldest`, `truncated`), PascalCase nested record properties. Depends only on
  `Sentinel.Abstractions` (module isolation rule).
- `src/Sentinel.Modules.Llm` (slice 13) — the opt-in LLM classification seam: `ILlmClassifier`
  lives in `Sentinel.Abstractions`; this module implements it with `AnthropicClassifier` (typed
  `HttpClient` posting to the Anthropic Messages API `/v1/messages`) + `LlmOptions`
  (`ApiKey` [secret]/`Model`/`BaseUrl`/`MaxSubjects`/`MaxTokens`/`Categories` — the candidate
  category set is owned by the classifier, so the mail module never learns it) + `AddLlmModule`.
  Opt-in (blank `ApiKey` → no-op empty list) and best-effort. `MailAnalyzeCapability` resolves
  `ILlmClassifier` from `ctx.Services` (may be absent), classifies this run's subjects, and adds an
  `aiCategories` breakdown to the report alongside the rule-based `categories` — the pure
  `MailAnalyzer` and rule-based path are unchanged. Depends only on `Sentinel.Abstractions`
  (module isolation rule).
- `src/Sentinel.Host` — the ASP.NET Core process: composition (`SentinelPlatformExtensions`,
  `McpExtensions`, `ScheduleConfig` for binding appsettings `Schedules`, slice 3's
  `Composition/ScheduleBuilder` — the fail-soft validate-and-skip schedule builder, slice 4's
  `Composition/AuthOptions` + `Middleware/ApiKeyAuthMiddleware` — the opt-in API-key auth, and
  slice 7's `Composition/DashboardAuthEndpoints` + `DashboardAuthRequirement`/`DashboardAuthHandler`
  + `Components/Pages/Login.razor` — the opt-in dashboard cookie login),
  REST (`Api/SentinelApi.cs`), MCP tool adapter (`Mcp/CapabilityTool.cs`), and the Blazor
  dashboard (`Components/`), including (slice 14) `Components/Shared/ApexBarChart.razor` — the
  ApexCharts-backed report chart (JS interop, `Report.razor` runs `@rendermode InteractiveServer`)
  — and `wwwroot/js/apexcharts.min.js` (vendored v3.54.1) + `wwwroot/js/sentinel-charts.js` (the
  interop wrapper; both loaded from `App.razor` after `blazor.web.js`). `BarChart.razor` +
  `ChartScale` (the original dependency-free SSR chart) are retained alongside `ApexBarChart`.
  The dashboard uses a modern minimal design system in `wwwroot/app.css` (neutral base +
  accent, cards, status pills, light/dark via `prefers-color-scheme` **and** an explicit
  `:root[data-theme]` override) with a topbar **theme control** (4 accent colors + light/dark
  toggle) driven by `wwwroot/js/theme.js` — the choice is persisted in `localStorage` and applied
  by an inline `App.razor` `<head>` script before first paint (no flash); the report chart bar
  color reads the picked `--accent`. Styling only — no `data-testid`/`data-cap` contracts changed.
  Slice 15 adds `Composition/PluginOptions` (`Plugins:Directory`, default `plugins`),
  `Composition/PluginLoadContext` (the shared-contract `AssemblyLoadContext`),
  `Composition/PluginLoader` (`LoadFromDirectory` + `DiscoverCapabilities`, both fail-soft), and
  `Composition/PluginServiceCollectionExtensions` (`AddPlugins` + the `PluginCapabilities` wrapper);
  the plugin capabilities are combined with the built-in `ICapability`s in the `ICapabilityRegistry`
  factory (built-ins first → first-wins).
- `src/Sentinel.Client` (slice 17 — **extracted from** `Sentinel.Cli` in slice 16) — the shared REST
  client core: `ISentinelClient`/`SentinelClient` (an `HttpClient` wrapper: `ListCapabilitiesAsync`/
  `RunAsync(id, JsonElement)`/`GetReportJsonAsync`/`GetJobsAsync`, camelCase keys, 404 →
  `null`/`RunResult("NotFound", …)`) + light DTOs (`CapabilityInfo` — now carries `InputSchema`,
  needed to drive the desktop GUI's schema form — `RunResult`, `JobInfo`). References **no other
  Sentinel project**; `Sentinel.Cli` and `Sentinel.Desktop` both depend on it instead of each having
  their own copy.
- `src/Sentinel.Cli` (slice 16) — a **standalone** net10.0 console app (`OutputType=Exe`, assembly
  `sentinel-cli`) that drives the host over REST, now via `Sentinel.Client`. `CliArgs.Parse` (a
  pure, hand-rolled arg parser — no `System.CommandLine` or any new dep — commands
  `list`/`run`/`report`/`help`, `--host`/env `SENTINEL_HOST`/default `localhost:5034`/trailing-slash,
  `--api-key`/env `SENTINEL_API_KEY`, run `--input`/`--input-file`/`--report`), and `Program`
  (dispatch + exit codes 0 success / 1 runtime failure / 2 usage). The API key travels **only** in
  the `Authorization: Bearer` header and is never printed to stdout/stderr or logs; errors surface
  as a human message + exit code, never a stack trace or secret.
- `src/Sentinel.Desktop.Core` (slice 17) — the **testable, no-Avalonia** core of the desktop GUI: a
  plain classlib with `ViewModelBase` (`INotifyPropertyChanged` + `SetProperty`),
  `RelayCommand`/`AsyncRelayCommand` (hand-rolled, no MVVM toolkit dep), `SchemaFormField` (one form
  field — `Text` for string/integer/number, `Bool` for boolean, `bool?` three-state so an untouched
  toggle is distinguishable from an explicit `false`), `SchemaForm` (**pure** `Build(JsonElement
  schema)` → form fields and `ToJson(fields)` → input `JsonElement`, both unit-testable with no I/O),
  and `MainViewModel` (the single root ViewModel — capability list/selection, schema-driven run,
  report display, jobs — depends only on `ISentinelClient`, so it is unit-tested end-to-end with a
  fake client). This is where the GUI's quality bar (unit tests, not manual QA) lives. **Slice 18
  (v1.1)** adds `AppSettings`/`ISettingsStore`/`JsonFileSettingsStore` (**host-only** persistence —
  `AppSettings` has no key field; `Save` is fail-soft like `Load`), `ReportView` (`Parse` →
  `MailReportView`/`FilesReportView`/`RawReportView`, a **pure, never-throws** shape detection
  mirroring `Report.razor`'s casing contract), a `SentinelClientFactory` delegate, and extends
  `MainViewModel` with host/session-key/tab/connect state + a parsed `CurrentReport`.
- `src/Sentinel.Desktop` (slice 17) — the **Avalonia 11.3** desktop app (`OutputType=WinExe`,
  `AvaloniaUseCompiledBindingsByDefault=true`): `App.axaml.cs` builds a `SentinelClientFactory`
  (HttpClient + optional `Bearer`) and a `JsonFileSettingsStore` (`%AppData%\Sentinel\settings.json`),
  seeds the host from `SENTINEL_HOST` on first run, passes `SENTINEL_API_KEY` as the initial
  **session** key, constructs `MainViewModel`, and shows `MainWindow`. **Slice 18 (v1.1)** made
  `MainWindow` a **tabbed** view (실행/리포트/잡/설정): the Settings tab edits + connects to a host
  (persisted) and takes a **masked, session-only** API key; the Report tab renders `CurrentReport` via
  type-selected `DataTemplate`s (mail/files tables, or raw-JSON fallback). Thin XAML binding to
  `MainViewModel` (compiled bindings); no logic in the views. References `Sentinel.Client` +
  `Sentinel.Desktop.Core` only. (The one remaining v1.1 deferral: a raw-JSON input fallback for
  schema-less capabilities.)
- `tests/Sentinel.Tests` — xUnit unit + integration tests (255 tests): pure-logic unit tests per
  project plus `WebApplicationFactory<Program>`-based integration tests — the slice 1
  `Integration/RestFlowTests.cs` (fake `IMailSource`), the slice 2
  `Integration/CrossRunNotifyTests.cs` (`MailNotifyFactory`: fake `IMailSource` + fake `INotifier`
  + a real `EfSenderHistoryStore` on a temp SQLite file, driving two runs to prove `newSenders`
  goes to zero on the second run and `OnNewSenders` gates the notification), and the slice 3
  `Integration/ScheduleBindingTests.cs` (`ScheduleBindingFactory` injects a good + a bad-cron
  schedule via in-memory config and proves the host boots with only the valid schedule loaded —
  fail-soft regression guard). Slice 3 also adds unit tests for `CronPlan.IsValid`,
  `ScheduleBuilder.Build`, and `SchedulerWorker` per-schedule isolation. Slice 4 adds
  `Host/ApiKeyAuthMiddlewareTests.cs` (unit: path/header/key matrix) and
  `Integration/AuthTests.cs` (`AuthFactory` injects `Auth:ApiKey` → `/api`·`/mcp` require Bearer,
  `/health` open; `AuthOffTests` via `SentinelWebFactory` proves opt-in — open when no key). Slice
  11 adds `Files/FileReportAnalyzerTests.cs` (pure grouping/sort/topN/empty-input), 
  `Files/PhysicalFileSystemSourceTests.cs` (real temp-directory I/O), `Files/FileReportCapabilityTests.cs`
  (fake `IFileSystemSource` + in-memory `IReportStore`, including the `FilesModule:Root` escape
  matrix — a privilege-free Windows junction (`mklink /J`) planted under Root and pointed outside it
  regression-tests the reparse-point defense), and `Files/FilesReportFlowTests.cs`
  (`WebApplicationFactory` integration: `POST /api/capabilities/files.report/run` → 200 +
  `GET /report/{id}` renders the files view, mail report view unaffected) — 24 tests total. Slice 15
  adds `Host/PluginLoaderDiscoverTests.cs` (in-memory reflection discovery: sample kept,
  abstract/interface + throwing-ctor skipped fail-soft, empty→empty),
  `Host/PluginLoaderDirectoryTests.cs` (missing/empty dir→empty, garbage non-PE `.dll` skipped),
  `Host/PluginLoaderRoslynTests.cs` (`PluginCompiler` Roslyn-compiles a real external DLL →
  shared-contract type-identity proof), the replaced `Core/CapabilityRegistryTests`
  `Duplicate_ids_skip_first_wins`, and `Integration/PluginFlowTests.cs` (`PluginFlowFactory` injects
  `Plugins:Directory` → `plugin.hello` exposed via `GET /api/capabilities`). Slice 16 adds
  `Cli/SentinelClientTests.cs` (fake `HttpMessageHandler`: camelCase parse, run posts the input body,
  404 → `RunResult("NotFound", …)`/`null`), `Cli/CliArgsTests.cs` (fake env func: command/flag/env
  precedence, trailing-slash, error cases), and `Cli/CliClientFlowTests.cs` (end-to-end over the real
  host via `SentinelWebFactory` — `list` → `run` → `report`) — 19 tests total; the test project adds a
  `ProjectReference` to `src/Sentinel.Cli`. Slice 17 adds `Desktop/SchemaFormTests.cs` (`Build`:
  string/integer/number/boolean field mapping, `required`, unknown/missing schema → empty list;
  `ToJson`: both directions, including the three-state boolean omit-when-unset regression) and
  `Desktop/MainViewModelTests.cs` (a fake `ISentinelClient` drives `LoadAsync`/capability
  selection/`RunAsync`/error handling — no Avalonia, no UI thread needed) — 12 tests total; the test
  project adds a `ProjectReference` to `src/Sentinel.Desktop.Core` (not to `Sentinel.Desktop` itself,
  which has no testable logic of its own — see the Gotchas below). Slice 18 adds
  `Desktop/ReportViewTests.cs` (mail/files/raw shape detection + the never-throws matrix incl.
  fractional/out-of-range discriminators), `Desktop/JsonFileSettingsStoreTests.cs` (round-trip,
  fail-soft on missing/corrupt/unwritable, and the "saved file never contains a key" guard), and
  extends `Desktop/MainViewModelTests.cs` (connect rebuilds client + saves host only + never persists
  the key, invalid-host rejection, corrupt-host ctor fallback, report-tab switch) — +20 (total 255).
- `tests/Sentinel.E2E` — Playwright dashboard E2E + MCP client E2E (2 tests), both driving a real
  Kestrel instance of the Host (`KestrelWebFactory`) with a fake `IMailSource` and a temp SQLite file.

## Gotchas (things that bit us during development)

- **Central Package Management**: every package version lives in `Directory.Packages.props`.
  Never add `Version="..."` to a `<PackageReference>` in a `.csproj` — that's NU1008 (and an
  error, since warnings are errors). `Directory.Build.props` sets `net10.0` /
  `Nullable=enable` / `ImplicitUsings=enable` / `TreatWarningsAsErrors=true` for every project
  (`EnforceCodeStyleInBuild` is intentionally left off).
- **Captive-dependency avoidance**: `JobWorker`, `SchedulerWorker`, `JobService`, and the EF
  stores are all singletons (hosted services must be), so `EfJobRunStore`/`EfReportStore`/
  `EfSenderHistoryStore` take `IDbContextFactory<SentinelDbContext>` and create a fresh
  `DbContext` per method call — never inject a scoped `DbContext` directly into anything the
  worker/JobService touches.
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
  `DateTimeOffset` column. As of slice 5, `JobRun` carries a sortable `long CreatedAtTicks`
  (= `CreatedAt.UtcTicks`, indexed `IX_JobRuns_CreatedAtTicks`) so `EfJobRunStore.ListRecentAsync`
  pushes `ORDER BY CreatedAtTicks DESC LIMIT take` down to SQL instead of loading the whole table
  and sorting in memory (display still uses `CreatedAt`; rows created before the migration have
  `CreatedAtTicks=0` and sort oldest — no backfill). EF Core 10's
  native JSON column support is SQL Server–only — SQLite still stores the report JSON as plain
  TEXT. On Windows, test fixtures that use a temp-file SQLite DB add `;Pooling=False` to the
  connection string to avoid a file-lock on cleanup (`KestrelWebFactory`, integration tests).
- **NuGet audit suppression**: `Directory.Build.props` scopes a suppression for
  `GHSA-2m69-gcr7-jv3q` (`SQLitePCLRaw.lib.e_sqlite3`, transitive via EF Core Sqlite) — there is
  no patched version anywhere in the current `Microsoft.Data.Sqlite` dependency chain yet. Slice 17
  adds a second, mirrored suppression for `GHSA-xrw6-gwf8-vvr9` (`Tmds.DBus.Protocol`, pulled in
  transitively by `Avalonia.Desktop` as its Linux D-Bus transport) — unused on the Windows desktop
  target this repo builds/runs on, and not upgradable without an Avalonia bump; re-check both on
  dependency upgrades.
- **Opt-in API-key auth on `/api` and `/mcp` (slice 4)**: `ApiKeyAuthMiddleware`
  (`src/Sentinel.Host/Middleware/`) protects the programmatic surfaces. When `Auth:ApiKey`
  (user-secrets) is **set**, requests to `/api/*` or `/mcp` require `Authorization: Bearer <key>`
  (validated with `CryptographicOperations.FixedTimeEquals`, constant-time) — missing/wrong → `401`
  + `WWW-Authenticate: Bearer` + `{"error":"unauthorized"}`. When it is **unset** the middleware is
  a no-op (open, localhost trust) and logs a one-time startup warning; this keeps existing tests +
  E2E green without a key (opt-in). The middleware only guards the `/api` and `/mcp` path prefixes
  (`PathString.StartsWithSegments`, case-insensitive) — `/health` is never protected (liveness).
- **Opt-in cookie login on the Blazor dashboard (slice 7)**: the dashboard (`/`, `/jobs`,
  `/report/{id}`) is protected by **cookie authentication** when `Auth:DashboardPassword`
  (user-secrets) is **set** — an unauthenticated request is challenged and redirected to `/login`
  (a static-SSR `[AllowAnonymous]` page); `POST /login` validates the password
  (`CryptographicOperations.FixedTimeEquals`, constant-time) and issues the `sentinel.auth` cookie
  (`HttpOnly`, `SameSite=Lax`); `POST /logout` clears it. When **unset**, the dashboard is open
  (opt-in) — implemented by a **config-aware default authorization policy** (`DashboardAuthHandler`
  for `DashboardAuthRequirement`, in `Composition/`) that auto-succeeds when no password is set and
  requires an authenticated user when it is. **Gotcha:** `@attribute [Authorize]` on a Razor page
  surfaces *unconditional* endpoint-authorization metadata, so a plain `AddAuthorization()` would
  redirect the dashboard to `/login` even with no password (breaking opt-in + E2E) — the
  config-aware `DefaultPolicy` is what makes it opt-in. The `/login`·`/logout` endpoints bind
  `[FromForm]` params so `UseAntiforgery()` actually validates the antiforgery token (a manual
  `ReadFormAsync()` would attach no metadata and silently skip validation). `returnUrl` is passed
  through `IsLocalUrl` (rejects `//host`/`/\host`/absolute) to prevent open redirects. Two
  independent auth surfaces: `/api`·`/mcp` = Bearer API-key (machine), dashboard = cookie login
  (human); different secrets, both opt-in. Add dashboard auth (set `Auth:DashboardPassword`) before
  exposing the host on any non-localhost interface.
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
- **ApexCharts report charts — vendored, `InteractiveServer`-only, and the tooltip is disabled on
  purpose (slice 14)**: the report-detail page's bar charts render via **ApexCharts v3.54.1 (MIT)**,
  vendored locally at `wwwroot/js/apexcharts.min.js` with a thin interop wrapper
  (`wwwroot/js/sentinel-charts.js`) — **no runtime CDN**, so the dashboard works fully offline and
  carries zero runtime supply-chain risk. Four things to keep straight: (a) `Report.razor` runs
  `@rendermode InteractiveServer` (added in this slice) because JS interop cannot execute under
  static SSR — `ApexBarChart.razor`'s `OnAfterRenderAsync` calls `sentinelCharts.renderBar` via
  `IJSRuntime`. (b) **The ApexCharts tooltip is disabled** (`tooltip: { enabled: false }` in
  `sentinel-charts.js`) — **do not re-enable it without HTML-escaping the label sink first**. An
  adversarial security verify empirically confirmed (real Chromium) that ApexCharts writes its
  tooltip *title* via `innerHTML` with a passthrough formatter: since chart labels are
  attacker-controlled (mail sender `Address`/`Domain` from the `From` header, or subjects), an
  `<img src=x onerror=...>` sender label executed on hover at `/report/{id}` — a Critical
  stored/DOM XSS, fixed in `e13f8c0`. Axis labels are unaffected (ApexCharts renders them as safe
  SVG text nodes / `textContent`) and values remain visible via on-bar `dataLabels`; a re-verify
  after the fix confirmed no attacker-controlled label reaches any `innerHTML` sink (no tooltip DOM
  is ever created). (c) `sentinel-charts.js` is a safe no-op if the vendored script fails to load
  (`typeof ApexCharts === 'undefined'` guard) — the page still renders, just without the chart.
  (d) `BarChart.razor` + `ChartScale` (the original dependency-free SSR SVG chart, see the gotcha
  above) are **retained**, not deleted — they're still exercised by their own unit tests; only
  `Report.razor` was switched to `ApexBarChart`.
- **Playwright E2E**: needs a Chromium browser installed once per machine
  (`npx --yes playwright@1.61.0 install chromium`; no `pwsh` required) — the browser cache is
  machine-global, not per-repo, so CI must run the install step.
- **Secrets**: IMAP credentials (`Imap:Host`/`Port`/`User`/`Password`), Telegram credentials
  (`Telegram:BotToken`/`Telegram:ChatId`), the Discord webhook (`Discord:WebhookUrl`), email/SMTP
  credentials (`Email:SmtpHost`/`SmtpPort`/`SmtpUser`/`SmtpPassword`/`From`/`To`), the Slack webhook
  (`Slack:WebhookUrl`), the LLM API key (`Llm:ApiKey`), the API key
  (`Auth:ApiKey`), and the dashboard password (`Auth:DashboardPassword`) must never go in
  `appsettings*.json`. Use `dotnet user-secrets` in dev (see README) and DPAPI / Windows Credential
  Manager for real use.
  `.gitignore` excludes `*.db`/`*.db-*` and secret files — never commit real credentials or a
  populated `sentinel.db`. A missing/blank Telegram config makes `TelegramNotifier` a silent
  no-op (logs a warning, doesn't throw) — the app runs fine without it configured.
- **Telegram HttpClient has logging suppressed on purpose**: the Bot API requires the bot token
  in the request URL path (`https://api.telegram.org/bot{token}/sendMessage`), and the default
  `IHttpClientFactory` logging handlers log the full request URI at `Information` level — which
  is also the app's default log level. `NotificationsServiceCollectionExtensions.AddNotifications`
  therefore calls `.RemoveAllLoggers()` on the `AddHttpClient<INotifier, TelegramNotifier>()`
  builder so the bot token is never written to logs. Do not remove it. **The same applies to
  `DiscordNotifier` (slice 8)**: the Discord webhook URL carries a secret token in its path
  (`https://discord.com/api/webhooks/{id}/{token}`), so its `AddHttpClient<INotifier, DiscordNotifier>()`
  also calls `.RemoveAllLoggers()` — do not remove it either. **And to `SlackNotifier` (slice 10)**:
  the Slack incoming-webhook URL carries a secret token in its path
  (`https://hooks.slack.com/services/T…/B…/xxx`), so its `AddHttpClient<INotifier, SlackNotifier>()`
  also calls `.RemoveAllLoggers()` — do not remove it either.
- **Opt-in LLM mail classification (slice 13)**: `AnthropicClassifier` (`Sentinel.Modules.Llm`)
  classifies this run's mail subjects into candidate categories via the Anthropic Messages API and
  `MailAnalyzeCapability` adds an `aiCategories` breakdown to the report **alongside** the
  rule-based `categories` (not a replacement). Four things to keep straight:
  (a) **Prompt-injection defense = output validation.** Mail subjects are attacker-controlled data,
  so the LLM output is validated against the classifier's own candidate set — any returned category
  **out of set → `기타`**, and a **length mismatch** (returned count ≠ subject count) → safe fallback
  to an empty list (⇒ `aiCategories` omitted). A successful injection can at worst cause a
  misclassification (a report value), never code execution or data exfiltration.
  (b) **The API key goes in the `x-api-key` HEADER, not the URL** — so, unlike the URL-token channels
  (Telegram/Discord/Slack), `AddLlmModule` needs **no** `.RemoveAllLoggers()` call: the default
  `IHttpClientFactory` URL logging never sees the key (headers aren't logged by the default handler).
  (c) **Best-effort.** An LLM failure (blank key no-op, HTTP/non-2xx, parse failure, length mismatch)
  is logged as a warning and **omits `aiCategories`; the job still succeeds** (the report is already
  saved). The pure `MailAnalyzer` and rule-based `categories` are untouched.
  (d) **`Llm:ApiKey` is a secret** (user-secrets only — see the Secrets gotcha); `Llm:Model`/`BaseUrl`/
  `MaxSubjects`/`MaxTokens`/`Categories` are non-secret `appsettings.json` defaults.
- **Notifications and sender-history recording are best-effort, but the history *read* is not**:
  in `MailAnalyzeCapability.ExecuteAsync`, `ISenderHistoryStore.RecordAsync` (after saving the
  report) and `INotifier.SendAsync` (the digest send) are both wrapped in try/catch — a failure
  there is logged as a warning and does **not** fail the job run, since the report is already
  persisted. The initial `ISenderHistoryStore.GetKnownSubsetAsync` probe (before analysis) is **not**
  wrapped — a read failure there propagates and fails the run, because without it `newSenders`
  can't be computed correctly.
- **Digest is plain text, no `parse_mode`**: `MailDigest.Format` and `TelegramNotifier.SendAsync`
  never set Telegram's `parse_mode` (Markdown/HTML). Mail subjects and addresses are untrusted
  input; sending them through a markup parser risks broken/garbled messages or parsing errors —
  plain text sidesteps that entirely (same reasoning as the `Report.razor` SVG `HtmlEncode` gotcha
  above).
- **Each channel neutralizes untrusted mail-subject markup differently — don't "simplify" these
  away**: mail subjects are attacker-controlled (any sender sets the `Subject`), and each notifier
  renders in a different markup context, so each has its own defense: **Telegram** sends plain text
  with no `parse_mode`; **email** sends a `text/plain` body; **Discord** wraps in a code block *and*
  sets `allowed_mentions:{parse:[]}` (server-side, content-independent — pings nothing regardless of
  content); **Slack** wraps in a code block *and* HTML-entity-escapes `&`/`<`/`>` in the untrusted
  text (escaping `&` first) before fencing. The Slack escaping is load-bearing, not cosmetic: a
  Slack code fence can be *broken out of* (a subject containing ``` closes the block early, returning
  following text to mrkdwn context), and unlike Discord, Slack has no `allowed_mentions` equivalent —
  so without escaping, `<!channel>`/`<!here>` would broadcast-ping the channel and
  `<https://evil|text>` would render a clickable phishing link (`unfurl_links:false` only suppresses
  preview cards, not explicit links). Every dangerous Slack construct starts with `<`, so escaping
  `<`/`>`/`&` neutralizes them all content-independently. See
  `SlackNotifierTests.Escapes_slack_control_chars_so_fence_breakout_cannot_ping_or_link`. (Known
  residual, backlog: a *bare* URL with no `<>` can still autolink after a fence breakout — a lesser
  primitive, no anchor-text spoofing since the true destination shows.)
- **`Schedules` config: `Input` is a JSON string, not a nested object**: each entry in appsettings
  `Schedules` is `{ CapabilityId, Cron, Input, TimeZone? }` where `Input` is a **string** containing JSON
  (e.g. `"{\"topN\":20,\"notify\":true}"`), parsed via `JsonDocument.Parse` inside
  `ScheduleBuilder.Build` (called from `SentinelPlatformExtensions.AddSentinelPlatform`). This was
  a deliberate choice — binding a `JsonElement` directly from `IConfiguration` is awkward. As of
  slice 3 a malformed `Input` string (bad JSON) no longer throws at startup: `ScheduleBuilder`
  catches it, logs a warning, and **skips only that entry** (see the fail-soft gotcha below). The
  default `Schedules` list is empty (no auto-run jobs out of the box).
- **Schedule config is fail-soft — one bad entry never crashes the host (slice 3)**:
  `ScheduleBuilder.Build` (in `Sentinel.Host/Composition`) validates every `Schedules` entry in
  order — CapabilityId must be registered (`ICapabilityRegistry.TryGet`), Cron must parse
  (`CronPlan.IsValid`, same 5-field parse as `CronPlan.NextDelay` so a valid-at-bind cron never
  re-throws at runtime), Input must be parseable JSON — and drops any invalid entry with a
  `LogWarning` while keeping the valid ones, then logs a `"Loaded {Count} schedule(s); skipped
  {Skipped} invalid."` summary. Defense-in-depth: `SchedulerWorker.RunScheduleAsync` also wraps
  its per-schedule loop in an outer try/catch, so even an exception that bypasses bind-time
  validation is isolated + logged and never faults `Task.WhenAll` (which on `BackgroundService`
  would trigger `BackgroundServiceExceptionBehavior.StopHost` and kill the whole host —
  dashboard/REST/MCP included). The `SchedulerWorkerTests` regression test asserts on the public
  `BackgroundService.ExecuteTask.IsFaulted` (NOT `StartAsync` throwing — on .NET 10 `StartAsync`
  does not synchronously rethrow an `ExecuteAsync` fault) and waits for the fault to settle via
  `Task.WhenAny(ExecuteTask, Task.Delay(...))` before observing, since calling `StopAsync` first
  would mask the fault as `Canceled`.
- **New model entity ⇒ EF migration in the *same* change**: adding `SeenSender` to
  `SentinelDbContext` without immediately adding a matching migration (`AddSeenSenders`) breaks
  `MigrateAsync`-based tests with EF 10's `PendingModelChangesWarning` (a pending-model-changes
  check that now fails migration application, not just `dotnet ef migrations add` idempotency
  checks). Always run `dotnet ef migrations add <Name>` in the same commit/PR as any DbContext
  model change.
- **`newSenders` is cross-run history-backed, not per-window**: as of slice 2, `newSenders` in the
  `mail.analyze` report means "addresses never seen in any previous run" (backed by the
  `SeenSenders` table via `ISenderHistoryStore`), not "distinct addresses in this run's date
  range" (that was the slice 1 behavior, before cross-run history existed). A second run over the
  same senders returns an empty `newSenders` list even if the date range is identical or
  overlapping — see `Integration/CrossRunNotifyTests.cs` for the regression test.
- **`files.report` is strictly read-only, with a two-layer path sandbox (slice 11)**:
  `Sentinel.Modules.Files` only enumerates directories and reads `FileInfo` metadata
  (Name/Extension/Length/LastWriteTimeUtc) — it never writes, deletes, moves, or reads file
  *contents*. Path containment is **opt-in**: `FilesModule:Root` (and `FilesModule:MaxFiles`) are
  plain `appsettings.json` config, **not secrets** — unlike `Imap:*`/`Telegram:*`/`Auth:*` they are
  fine to commit. When `Root` is unset, any path is allowed (localhost-trust posture, symmetric
  with the opt-in Bearer/dashboard auth); when set, `FileReportCapability.ResolvePath` enforces it
  in **two layers**: (1) a lexical check — `Path.GetFullPath` canonicalizes `..`, then a
  `StartsWith(root + separator)` prefix check; (2) a **reparse-point walk** — every path component
  from `Root` (exclusive) to the target (inclusive) is checked for the `ReparsePoint` attribute,
  rejecting with `UnauthorizedAccessException` if any is a symlink/junction. Layer (1) alone is
  **insufficient**: `Path.GetFullPath` is purely lexical and does not resolve reparse points, so a
  junction/symlink planted *under* `Root` (Windows `mklink /J` needs no admin) that points *outside*
  `Root` passes the prefix check while enumeration follows it out — an adversarial review of this
  slice caught exactly this bypass (both a top-level and an intermediate-component escape), fixed in
  `257bd8d`, and regression-tested with a privilege-free junction in
  `FileReportCapabilityTests`/`4b7f33b` (RED-without-fix / GREEN-with-fix verified). Separately,
  `FilesModule:MaxFiles` (default 50,000) bounds enumeration for DoS — the scan stops and the report
  sets `truncated:true` — and `PhysicalFileSystemSource` sets `EnumerationOptions.AttributesToSkip =
  ReparsePoint` (recursion loop mitigation) and `IgnoreInaccessible = true` (permission-denied
  entries are skipped, not fatal). **Known residual (Minor, backlog):** a pathological tree of
  millions of mostly-empty subdirectories can make a scan long-running while cancellation is only
  observed in the per-file loop (`MaxFiles` caps files returned, not directories traversed) —
  theoretical, needs an already-trusted caller plus a pathological filesystem, partially mitigated
  by the dashboard's request-scoped timeout (slice 6). Because `IReportStore.GetAsync` doesn't
  expose which capability produced a report, `Report.razor` picks its view by **payload shape**
  instead: `TryGetProperty("total", ...)` → mail's bar-chart view (unchanged, guarded so it never
  throws on a non-mail payload), `TryGetProperty("totalFiles", ...)` → the files summary view,
  neither → a graceful "unknown report format" message.
- **Adding a capability**: implement `ICapability` (a `Descriptor` built with
  `SchemaBuilder.Object(...)` plus `ExecuteAsync`), then register it as `ICapability` in DI
  (see `MailModuleServiceCollectionExtensions.AddMailModule` for the pattern). No REST, MCP, or
  dashboard code needs to change — it appears in all three automatically via
  `ICapabilityRegistry`. `AddFilesModule` (`src/Sentinel.Modules.Files`) is a second worked example
  of this pattern in a completely different domain (filesystem vs. IMAP) — see slice 11.
- **Dynamic plugins run at FULL TRUST — no sandbox (slice 15)**: DLLs in `plugins/` are loaded and
  their `ICapability`s run in-process with the same privileges as the host (the standard VS Code /
  MSBuild-task model; .NET has no practical in-process sandbox). This is BY DESIGN. Only install
  plugins you trust — a plugin can do anything the host can. A plugin capability needs a **public
  parameterless constructor** (the loader uses `Activator.CreateInstance`) and resolves its services
  from `CapabilityContext.Services` at execution (like `MailAnalyzeCapability` resolves
  `IReportStore`), since it isn't in the host's DI graph. Everything is opt-in + fail-soft: no
  `plugins/` dir → no-op; a bad/non-PE DLL, reflection failure, non-parameterless type, or duplicate
  id is logged + skipped, never crashing the host.
- **Plugin ALC must delegate the shared contract to the default ALC (slice 15)**:
  `PluginLoadContext.Load` **returns null for `Sentinel.Abstractions`** so the runtime supplies the
  *host's* already-loaded copy — that is what makes a plugin's `ICapability` the **same `Type`** as
  the host's, so DI/registry recognize it. If the ALC loaded a plugin-bundled `Sentinel.Abstractions.dll`
  instead, its `ICapability` would be a *different* type and silently never register. The
  `PluginLoaderRoslynTests` shared-contract test (compiles a real DLL via Roslyn, loads it through
  the ALC, asserts the instance `IsAssignableFrom<ICapability>`) is the regression guard. The ALC is
  non-collectible (slice-startup scan only, no hot-reload) — a side effect is that the loaded DLL
  file stays **locked**, so temp-dir cleanup in tests must be best-effort (swallow the delete error).
- **Plugin loading is deferred to registry-resolution time, not registration time (slice 15)**:
  `AddPlugins` does **not** read `Plugins:Directory` or load DLLs eagerly during
  `AddSentinelPlatform` — it registers a `PluginCapabilities` factory that reads config and loads at
  *resolution* time (when the `ICapabilityRegistry` singleton is built, after the host is built).
  This is the same reason the `Schedules` binding is deferred: config injected by a test's
  `WebApplicationFactory.ConfigureAppConfiguration` (e.g. an in-memory `Plugins:Directory`) is **not
  yet applied** when `Program.cs` calls `AddSentinelPlatform(builder.Configuration)` synchronously —
  an eager read there sees only the default `plugins` dir and the `PluginFlowTests` integration test
  fails. The `ICapabilityRegistry` DI factory concatenates built-in `ICapability`s **first**, then
  `PluginCapabilities.Items`, preserving first-wins so a plugin can't hijack a built-in id.
- **Avalonia compiled bindings require `x:DataType` on every binding scope (slice 17)**:
  `Sentinel.Desktop.csproj` sets `AvaloniaUseCompiledBindingsByDefault=true`, so every `{Binding
  ...}` is resolved at compile time against an `x:DataType` declared on the `Window` (or each
  `DataTemplate`, for templated items) — omit it, or typo a property name, and the build **fails**
  (not a silent runtime binding error). This was used deliberately as a verification lever during
  this slice: the GUI can't be headlessly rendered like the Blazor dashboard, so a green
  `dotnet build Sentinel.slnx -warnaserror` is the strongest available proof every `MainWindow.axaml`
  binding actually resolves against `MainViewModel`.
- **The GUI's quality strategy: logic in `Sentinel.Desktop.Core`, thin XAML views (slice 17)**: all
  testable behavior — `SchemaForm.Build`/`ToJson`, `MainViewModel`'s load/select/run/error handling —
  lives in the no-Avalonia `Sentinel.Desktop.Core` classlib and is unit-tested with a fake
  `ISentinelClient` (mirrors the `mail.analyze`/`files.report` pattern of pure-core-plus-thin-adapter).
  `src/Sentinel.Desktop`'s XAML views only bind; they carry no logic of their own and are not
  unit-tested (see the compiled-bindings gotcha above for how build-time still catches binding bugs).
  Both the CLI and the GUI now share one REST core, `src/Sentinel.Client` (extracted from
  `Sentinel.Cli` this slice) — do not reintroduce a second `SentinelClient` copy in either project.
- **Schemas carry no JSON-Schema `default`, so booleans are three-state (slice 17)**:
  `CapabilityDescriptor.InputSchema` (built via `SchemaBuilder.Object(...)`) never emits a
  `default` keyword, so the desktop GUI cannot pre-fill a toggle with the capability's actual
  server-side default — it can only know whether the user touched it. `SchemaFormField.Bool` is
  therefore `bool?`: `null` (untouched) is **omitted** from `SchemaForm.ToJson`'s output so the
  server applies its own default, while an explicit `true`/`false` is always sent. Getting this
  wrong is not cosmetic — an adversarial verify pass on this slice caught the pre-fix version always
  emitting the field (defaulting to `false`), which silently flipped `files.report`'s
  `recursive=true` server default to `false` on every run through the GUI unless the user manually
  checked the box.
- **Desktop key handling: host is persisted, the API key is session-only (slice 18)**: the desktop
  v1.1 in-app settings persist **only the host URL** (`AppSettings` in `Sentinel.Desktop.Core` has a
  single `Host` field and deliberately **no key field** — so a key structurally *cannot* be written
  to `settings.json`). The API key is entered masked, held in memory for the session, and flows
  **only** into the HttpClient `Authorization: Bearer` header via `SentinelClientFactory`; it is
  never persisted or logged. `ConnectAsync` saves `new AppSettings(Host)` (host only) and validates
  the host with `Uri.TryCreate`; the ctor falls back to `http://localhost:5034` on a corrupt
  persisted host so a bad settings file never crashes startup. `JsonFileSettingsStore.Save` is
  **fail-soft** (symmetric with `Load`) — an adversarial verify caught that an unguarded `Save` throw
  would escape the `async void` command and crash the app. `ReportView.Parse` is **pure and must
  never throw** on untrusted report JSON (it uses `TryGetInt32`/`TryGetInt64` even on the top-level
  `total`/`totalFiles` discriminator; a fractional/out-of-range value degrades to `RawReportView`).
