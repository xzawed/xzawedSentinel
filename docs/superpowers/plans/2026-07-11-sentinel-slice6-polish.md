# 슬라이스 6 (품질 정리) 구현 계획 — P3 하드닝 + P4 테스트 + P5 코스메틱

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 백로그 P3(이연 하드닝)·P4(테스트 커버리지)·P5(코스메틱)를 일괄 정리한다. ApexCharts 리치 대시보드는 제외(P2).

**Architecture:** 대부분 국소 변경. 계약 변경은 `ScheduledJob`(+`TimeZoneInfo`)·`ScheduleConfig`(+`string? TimeZone`)뿐이며 소유 코드(Core/Host)만 사용. fail-soft 원칙 재사용(무효 타임존 → Local).

**Tech Stack:** .NET 10, ASP.NET Core/Blazor, EF Core 10, MailKit, Playwright/xUnit.

## Global Constraints

- Central Package Management: 인라인 `Version=` 금지, **신규 패키지 금지**.
- 경고는 오류: `dotnet build Sentinel.slnx -warnaserror` 0/0.
- .NET 10, Nullable enable, ImplicitUsings enable.
- 모듈 격리(모듈은 `Sentinel.Abstractions`에만 의존). fail-soft(무효 설정 → 안전 기본값 + 경고).
- 임시 SQLite 테스트는 `;Pooling=False`. 기존 테스트/E2E 회귀 없어야 함.

---

## Task 1: P3-1 — per-schedule TimeZoneInfo

**Files:**
- Modify: `src/Sentinel.Core/Scheduling/ScheduledJob.cs`, `src/Sentinel.Core/Scheduling/SchedulerWorker.cs`, `src/Sentinel.Host/Composition/ScheduleConfig.cs`, `src/Sentinel.Host/Composition/ScheduleBuilder.cs`
- Test: `tests/Sentinel.Tests/Host/ScheduleBuilderTests.cs`

**Interfaces:**
- Produces: `ScheduledJob(string CapabilityId, string Cron, JsonElement Input, TimeZoneInfo TimeZone)`; `ScheduleConfig.TimeZone : string?`; `ScheduleBuilder`가 타임존을 fail-soft 해석(무효/미지정 → `TimeZoneInfo.Local` + 경고).

- [ ] **Step 1: 실패 테스트 작성**

`ScheduleBuilderTests.cs`에 추가(기존 `Build`가 registry+logger 받는 헬퍼가 있으면 재사용; 없으면 아래처럼 인라인):
```csharp
    [Fact]
    public void Build_resolves_valid_timezone()
    {
        var reg = new CapabilityRegistry(new[] { (ICapability)new FakeCapability("cap.a") });
        var cfgs = new[] { new ScheduleConfig { CapabilityId = "cap.a", Cron = "0 8 * * *", Input = "{}", TimeZone = "UTC" } };
        var jobs = ScheduleBuilder.Build(cfgs, reg, NullLogger.Instance);
        Assert.Single(jobs);
        Assert.Equal(TimeZoneInfo.Utc, jobs[0].TimeZone);
    }

    [Fact]
    public void Build_falls_back_to_local_on_missing_or_invalid_timezone()
    {
        var reg = new CapabilityRegistry(new[] { (ICapability)new FakeCapability("cap.a") });
        var cfgs = new[]
        {
            new ScheduleConfig { CapabilityId = "cap.a", Cron = "0 8 * * *", Input = "{}", TimeZone = null },
            new ScheduleConfig { CapabilityId = "cap.a", Cron = "0 9 * * *", Input = "{}", TimeZone = "Not/AZone" },
        };
        var jobs = ScheduleBuilder.Build(cfgs, reg, NullLogger.Instance);
        Assert.Equal(2, jobs.Count);
        Assert.All(jobs, j => Assert.Equal(TimeZoneInfo.Local, j.TimeZone));
    }
```
> `FakeCapability`/`NullLogger`/`CapabilityRegistry` 사용법은 기존 `ScheduleBuilderTests`의 다른 테스트를 따를 것(동일 헬퍼). `NullLogger.Instance`는 `Microsoft.Extensions.Logging.Abstractions`.

- [ ] **Step 2: 실패 확인**

Run: `dotnet build tests/Sentinel.Tests 2>&1 | head -20`
Expected: 컴파일 실패 — `ScheduleConfig.TimeZone` / `ScheduledJob.TimeZone` 미정의.

- [ ] **Step 3: 모델 확장**

`src/Sentinel.Core/Scheduling/ScheduledJob.cs`:
```csharp
public sealed record ScheduledJob(string CapabilityId, string Cron, JsonElement Input, TimeZoneInfo TimeZone);
```
> ⚠️ 4번째 위치 인자 추가로 **기존 모든 `ScheduledJob(...)` 생성 지점이 컴파일 실패**한다. 프로덕션은
> `ScheduleBuilder`(Step 4에서 갱신)뿐이고, 테스트에도 생성 지점이 있다 — 예: `SchedulerWorkerTests`의
> `new ScheduledJob("test.cap", "not-a-valid-cron", default)` → `new ScheduledJob("test.cap", "not-a-valid-cron", default, TimeZoneInfo.Utc)`.
> 컴파일 오류를 따라 **모든 `ScheduledJob(...)` 호출부에 `TimeZoneInfo` 인자(테스트는 `TimeZoneInfo.Utc`)를 추가**할 것.
`src/Sentinel.Host/Composition/ScheduleConfig.cs`: `Input` 아래에 추가:
```csharp
    public string? TimeZone { get; set; }   // IANA/Windows id, 미지정 시 Local
```

- [ ] **Step 4: `ScheduleBuilder` 타임존 해석 (fail-soft)**

`ScheduleBuilder.Build`의 유효 항목 생성부에서 `new ScheduledJob(c.CapabilityId, c.Cron, input)`을 아래로 교체(타임존 해석 추가). Input JSON 파싱 블록 다음, `jobs.Add(...)` 직전:
```csharp
            var tz = ResolveTimeZone(c.TimeZone, c.CapabilityId, logger);
            jobs.Add(new ScheduledJob(c.CapabilityId, c.Cron, input, tz));
```
그리고 클래스에 헬퍼 추가:
```csharp
    private static TimeZoneInfo ResolveTimeZone(string? id, string cap, ILogger logger)
    {
        if (string.IsNullOrWhiteSpace(id)) return TimeZoneInfo.Local;
        try { return TimeZoneInfo.FindSystemTimeZoneById(id); }
        catch (Exception ex) when (ex is TimeZoneNotFoundException or InvalidTimeZoneException)
        {
            logger.LogWarning("Schedule for '{Cap}': unknown time zone '{Tz}', using Local.", cap, id);
            return TimeZoneInfo.Local;
        }
    }
```

- [ ] **Step 5: `SchedulerWorker`가 스케줄별 타임존 사용**

`SchedulerWorker.cs`의 `ExecuteAsync`에서 `var tz = TimeZoneInfo.Local;`와 `RunScheduleAsync(s, tz, stoppingToken)` 호출을 스케줄별로 바꾼다:
```csharp
    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        if (schedules.Count == 0) return;
        var loops = schedules.Select(s => RunScheduleAsync(s, stoppingToken));
        await Task.WhenAll(loops);
    }

    private async Task RunScheduleAsync(ScheduledJob job, CancellationToken ct)
    {
        try
        {
            while (!ct.IsCancellationRequested)
            {
                var delay = CronPlan.NextDelay(job.Cron, clock.Now, job.TimeZone);
                if (delay == Timeout.InfiniteTimeSpan) return;
                try { await Task.Delay(delay, ct); }
                catch (OperationCanceledException) { return; }
                try { await jobs.EnqueueAsync(job.CapabilityId, job.Input, ct); }
                catch (OperationCanceledException) when (ct.IsCancellationRequested) { return; }
                catch (Exception ex) { logger.LogError(ex, "Failed to enqueue scheduled {Cap}", job.CapabilityId); }
            }
        }
        catch (OperationCanceledException) when (ct.IsCancellationRequested) { /* 종료 */ }
        catch (Exception ex)
        {
            logger.LogError(ex, "Schedule loop for {Cap} terminated unexpectedly.", job.CapabilityId);
        }
    }
```
> `TimeZoneInfo tz` 파라미터 제거(이제 `job.TimeZone`). 기존 바깥/안쪽 try/catch(슬라이스 3 격리)는 유지.

- [ ] **Step 6: 통과 확인 + 커밋**

Run: `dotnet test tests/Sentinel.Tests --filter FullyQualifiedName~ScheduleBuilderTests`
Expected: PASS(신규 2 포함). 전체 `dotnet test tests/Sentinel.Tests` 통과, `dotnet build Sentinel.slnx -warnaserror` 0/0.
```bash
git add src/Sentinel.Core src/Sentinel.Host tests/Sentinel.Tests
git commit -m "feat(scheduler): per-schedule time zone (fail-soft to Local on invalid/missing)"
```

---

## Task 2: P3-2 마이그레이터 로깅(+테스트) + P3-4 ImapMailSource ct

**Files:**
- Modify: `src/Sentinel.Infrastructure/Persistence/DbMigratorHostedService.cs`, `src/Sentinel.Modules.Mail/ImapMailSource.cs`
- Test: `tests/Sentinel.Tests/Infrastructure/DbMigratorHostedServiceTests.cs` (신규)

**Interfaces:**
- Consumes: `IDbContextFactory<SentinelDbContext>`, `ILogger<DbMigratorHostedService>`.
- Produces: 마이그레이터가 시작/완료 로그. `ImapMailSource` finally는 `CancellationToken.None`로 disconnect.

- [ ] **Step 1: 실패 테스트 작성**

`tests/Sentinel.Tests/Infrastructure/DbMigratorHostedServiceTests.cs`:
```csharp
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.Extensions.Logging.Abstractions;
using Sentinel.Infrastructure.Persistence;
using Xunit;

namespace Sentinel.Tests.Infrastructure;

public class DbMigratorHostedServiceTests : IDisposable
{
    private readonly string _dbFile = Path.Combine(Path.GetTempPath(), $"sentinel-migr-{Guid.NewGuid():N}.db");

    [Fact]
    public async Task StartAsync_applies_migrations_and_completes()
    {
        var opts = new DbContextOptionsBuilder<SentinelDbContext>()
            .UseSqlite($"Data Source={_dbFile};Pooling=False").Options;
        var factory = new PooledDbContextFactory<SentinelDbContext>(opts);
        var svc = new DbMigratorHostedService(factory, NullLogger<DbMigratorHostedService>.Instance);

        await svc.StartAsync(default);   // 예외 없이 완료
        await svc.StopAsync(default);

        await using var db = factory.CreateDbContext();
        Assert.Empty(await db.JobRuns.ToListAsync());   // 마이그레이션 적용 → 스키마 쿼리 가능
    }

    public void Dispose() { if (File.Exists(_dbFile)) File.Delete(_dbFile); }
}
```

- [ ] **Step 2: 실패 확인**

Run: `dotnet build tests/Sentinel.Tests 2>&1 | head -20`
Expected: 컴파일 실패 — `DbMigratorHostedService` 생성자가 `(factory)` 1개 인자(로거 미도입).

- [ ] **Step 3: 마이그레이터 로깅 추가**

`src/Sentinel.Infrastructure/Persistence/DbMigratorHostedService.cs`:
```csharp
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging;
namespace Sentinel.Infrastructure.Persistence;

/// <summary>시작 시 대기 중 마이그레이션만 적용(현재면 no-op). 워커보다 먼저 등록.</summary>
public sealed class DbMigratorHostedService(
    IDbContextFactory<SentinelDbContext> factory, ILogger<DbMigratorHostedService> logger) : IHostedService
{
    public async Task StartAsync(CancellationToken ct)
    {
        await using var db = await factory.CreateDbContextAsync(ct);
        logger.LogInformation("Applying pending database migrations…");
        await db.Database.MigrateAsync(ct);
        logger.LogInformation("Database migrations applied.");
    }
    public Task StopAsync(CancellationToken ct) => Task.CompletedTask;
}
```

- [ ] **Step 4: ImapMailSource disconnect ct**

`src/Sentinel.Modules.Mail/ImapMailSource.cs`의 `finally`:
```csharp
        finally
        {
            if (client.IsConnected) await client.DisconnectAsync(true, CancellationToken.None);
        }
```

- [ ] **Step 5: 통과 확인 + 커밋**

Run: `dotnet test tests/Sentinel.Tests --filter FullyQualifiedName~DbMigratorHostedServiceTests`
Expected: PASS. 전체 통과 + 빌드 0/0.
```bash
git add src/Sentinel.Infrastructure src/Sentinel.Modules.Mail tests/Sentinel.Tests
git commit -m "chore(hardening): migrator start/complete logging + IMAP disconnect on CancellationToken.None"
```

---

## Task 3: P3-3 — Home.razor 요청 스코프 ct + 타임아웃

**Files:**
- Modify: `src/Sentinel.Host/Components/Pages/Home.razor`

**Interfaces:**
- Consumes: `IJobService.RunAndWaitAsync(id, input, ct)`(기존 ct 존중).
- Produces: 대시보드 실행이 컴포넌트 수명 ct + 2분 타임아웃 경계를 사용. 취소/타임아웃 시 상태 표시.

- [ ] **Step 1: Home.razor 갱신 (테스트는 기존 E2E가 해피패스 커버)**

`@inject NavigationManager Nav`는 **미사용이므로 제거**(P5 겸). `@code` 블록을 아래로 교체:
```razor
@implements IDisposable
```
```csharp
@code {
    private bool _running;
    private string? _lastReportId;
    private string? _lastStatus;
    private readonly CancellationTokenSource _cts = new();

    private async Task RunAsync(string id)
    {
        _running = true;
        using var runCts = CancellationTokenSource.CreateLinkedTokenSource(_cts.Token);
        runCts.CancelAfter(TimeSpan.FromMinutes(2));   // 타임아웃 경계
        try
        {
            var run = await Jobs.RunAndWaitAsync(id, JsonSerializer.SerializeToElement(new { }), runCts.Token);
            _lastStatus = run.Status.ToString();
            _lastReportId = run.ReportId;
        }
        catch (OperationCanceledException)
        {
            _lastStatus = "취소 또는 시간 초과";
            _lastReportId = null;
        }
        finally { _running = false; }
    }

    public void Dispose() { _cts.Cancel(); _cts.Dispose(); }
}
```
> `@page`/`@inject ICapabilityRegistry Registry`/`@inject IJobService Jobs`/마크업은 그대로. `NavigationManager` 주입 줄만 제거.

- [ ] **Step 2: 통과 확인 + 커밋**

Run: `dotnet build Sentinel.slnx -warnaserror` (0/0), 그리고 `dotnet test tests/Sentinel.Tests`(회귀), E2E 해피패스는 `dotnet test tests/Sentinel.E2E`로 확인(2/2 — 대시보드 실행→리포트 흐름 무변).
Expected: 빌드 0/0, 전체 PASS, E2E 2/2.
```bash
git add src/Sentinel.Host
git commit -m "fix(dashboard): request-scoped cancellation + 2-min timeout for RunAndWait; drop unused NavigationManager"
```

---

## Task 4: P4 — 테스트 커버리지 (테스트만 추가, 프로덕션 무변경)

**Files:**
- Create: `tests/Sentinel.Tests/Mail/MailDigestTests.cs`, `tests/Sentinel.Tests/Notifications/TelegramNotifierTests.cs`
- Modify: `tests/Sentinel.Tests/Mail/MailAnalyzerTests.cs`(있으면 보강; 없으면 생성), `tests/Sentinel.Tests/Integration/CrossRunNotifyTests.cs`(본문 검증 추가), `tests/Sentinel.Tests/Mail/MailAnalyzeCapabilityTests.cs`(malformed-input), 이력 best-effort/ zero-count는 적절한 기존 파일에 추가.

**Interfaces:**
- Consumes: `MailDigest.Format`, `TelegramNotifier`, `MailAnalyzer.Analyze`, `MailAnalyzeCapability`, `EfSenderHistoryStore`, 페이크들.

- [ ] **Step 1: P4-2 MailDigest 절단 캡**

`tests/Sentinel.Tests/Mail/MailDigestTests.cs`:
```csharp
using Sentinel.Modules.Mail;
using Xunit;

namespace Sentinel.Tests.Mail;

public class MailDigestTests
{
    [Fact]
    public void Format_caps_new_senders_at_10_and_top_at_5()
    {
        var newSenders = Enumerable.Range(0, 12).Select(i => $"new{i}@x.com").ToList();
        var topSenders = Enumerable.Range(0, 7).Select(i => new SenderCount($"s{i}@x.com", 7 - i)).ToList();
        var topDomains = Enumerable.Range(0, 7).Select(i => new DomainCount($"d{i}.com", 7 - i)).ToList();
        var report = new MailReport(50, topSenders, topDomains, newSenders,
            new List<KeywordCount>(), new List<CategoryCount>());

        var text = MailDigest.Format(report, DateTimeOffset.UtcNow.AddDays(-1), DateTimeOffset.UtcNow);

        Assert.Contains("new0@x.com", text);
        Assert.Contains("new9@x.com", text);
        Assert.DoesNotContain("new10@x.com", text);   // 신규는 10명 캡
        Assert.Contains("s4@x.com", text);
        Assert.DoesNotContain("s5@x.com", text);       // 상위 발신자는 5명 캡
    }
}
```
> `SenderCount`/`DomainCount`/`KeywordCount`/`CategoryCount`/`MailReport` 시그니처는 `MailReport.cs`를 확인해 정확히 맞출 것(구현자).

- [ ] **Step 2: P4-4 TelegramNotifier Content-Type**

`tests/Sentinel.Tests/Notifications/TelegramNotifierTests.cs`:
```csharp
using System.Net;
using Microsoft.Extensions.Logging.Abstractions;
using Microsoft.Extensions.Options;
using Sentinel.Abstractions;
using Sentinel.Modules.Notifications;
using Xunit;

namespace Sentinel.Tests.Notifications;

public class TelegramNotifierTests
{
    private sealed class CapturingHandler : HttpMessageHandler
    {
        public HttpRequestMessage? Last;
        protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage req, CancellationToken ct)
        {
            Last = req;
            if (req.Content is not null) await req.Content.LoadIntoBufferAsync();
            return new HttpResponseMessage(HttpStatusCode.OK);
        }
    }

    [Fact]
    public async Task SendAsync_posts_json_content_type()
    {
        var handler = new CapturingHandler();
        var http = new HttpClient(handler);
        var opts = Options.Create(new TelegramOptions { BotToken = "t", ChatId = "c" });
        var notifier = new TelegramNotifier(http, opts, NullLogger<TelegramNotifier>.Instance);

        await notifier.SendAsync(new NotificationMessage("hi"));

        Assert.NotNull(handler.Last);
        Assert.Equal(HttpMethod.Post, handler.Last!.Method);
        Assert.Equal("application/json", handler.Last.Content!.Headers.ContentType!.MediaType);
    }
}
```

- [ ] **Step 3: P4-1 best-effort record + P4-6 malformed-input + P4-3 알림 본문 + P4-5 analyzer + P4-7 zero-count**

각 항목을 해당 파일에 추가(구현자가 기존 테스트 스타일·헬퍼를 따름):
- **P4-1**: 던지는 `ISenderHistoryStore`(RecordAsync만 throw, GetKnownSubsetAsync는 빈 결과) 페이크로 `MailAnalyzeCapability.ExecuteAsync` → 결과 `CapabilityResult`가 성공 + reportId 존재(기록 실패가 런을 죽이지 않음). `MailAnalyzeCapabilityTests`/`...NotifyTests` 스타일 사용.
- **P4-6**: `MailAnalyzeCapability`에 `topN`이 JSON 문자열/음수인 입력 → 예외 없이 기본 topN 폴백(리포트 생성). (`TryInt`가 Number만 허용하므로 문자열은 null→기본. 음수는 그대로 전달될 수 있으니 결과가 크래시 없이 반환되는지 확인; 크래시하면 최소 방어 추가.)
- **P4-3**: `CrossRunNotifyTests`의 fake `INotifier`가 받은 `NotificationMessage.Text`에 `"메일 리포트"`(또는 `MailDigest` 헤더 문자열) 포함을 assert 추가(현재 횟수만 검증).
- **P4-5**: `MailAnalyzerTests`에 도메인 topN 절단, 동일 count tie-break(주소/도메인 ordinal 정렬), 대소문자 무시 그룹핑 케이스 추가.
- **P4-7**: `EfSenderHistoryStoreTests`에 `RecordAsync([])` no-op(예외 없음, 이력 무변) + `SchedulerWorkerTests`에 스케줄 0건 → `ExecuteTask` 즉시 완료(enqueue 0) 명시 테스트.

- [ ] **Step 4: 통과 확인 + 커밋**

Run: `dotnet test tests/Sentinel.Tests`
Expected: 전체 PASS(신규 다수). 빌드 0/0. 프로덕션 결함을 드러낸 경우 최소 수정 후 리포트에 기록.
```bash
git add tests/Sentinel.Tests
git commit -m "test: cover best-effort record, digest caps, notif body, telegram content-type, analyzer edges, zero-count"
```

---

## Task 5: P5 — 코스메틱 · 폴리시

**Files:** (각 1~2줄 변경)
- `src/Sentinel.Modules.Notifications/TelegramOptions.cs`, `src/Sentinel.Modules.Mail/MailDigest.cs`, `src/Sentinel.Core`(공개 타입 XML-doc), `tests/Sentinel.E2E/DashboardE2ETests.cs`, `tests/Sentinel.Tests/Integration/SentinelWebFactory.cs` + `MailNotifyFactory.cs`, `src/Sentinel.Host/Components/Charts/BarChart.razor`(+`ChartScale`), `Directory.Build.props`.

- [ ] **Step 1: 저위험 코스메틱 일괄**

- `TelegramOptions.cs`: `public string ChatId  { get; set; }`의 이중 공백 → 단일 공백: `public string ChatId { get; set; } = "";`.
- `MailDigest.cs` 클래스 doc: `"MailReport → Telegram 평문 다이제스트(순수 함수)"` → `"MailReport → 채널 독립 평문 다이제스트(순수 함수). parse_mode 미사용."`.
- `SentinelWebFactory.cs`·`MailNotifyFactory.cs`의 `Dispose(bool disposing)`에서 파일 삭제를 `if (disposing && File.Exists(_dbFile))`로 가드(현재 `disposing` 가드 없음 — `ScheduleBindingFactory`/`AuthFactory`와 일치).
- `DashboardE2ETests.cs:54`의 `catch (TimeoutException)` → `catch (Microsoft.Playwright.PlaywrightException)`(Playwright 대기 실패는 `PlaywrightException` 계열). catch 본문 유지.
- `Directory.Build.props`의 NuGetAuditSuppress 주석을 왜 억제하는지 한 줄로 명확화(문구만).
- `Sentinel.Core`의 공개 타입 중 XML `<summary>`가 없는 핵심 몇 곳(`ICapabilityRegistry`, `IJobService`, `IJobQueue` 등)에 한 줄 요약 추가.

- [ ] **Step 2: BarChart/ChartScale (안전 최소)**

- `ChartScale`의 반올림이 banker's rounding이면 의도를 주석으로 명확화하거나 `MidpointRounding.AwayFromZero`로 보정(둘 중 기존 테스트를 깨지 않는 쪽). **레이아웃/SVG 구조는 변경하지 말 것**(E2E 차트 테스트 회귀 방지) — 라벨 겹침은 `BarChart.razor`에 `<title>`(SVG 툴팁) 추가 정도의 무해한 개선만.

- [ ] **Step 3: 통과 확인 + 커밋**

Run: `dotnet build Sentinel.slnx -warnaserror`(0/0), `dotnet test tests/Sentinel.Tests`, `dotnet test tests/Sentinel.E2E`(2/2).
Expected: 전부 PASS, 동작 변화 없음.
```bash
git add -A
git commit -m "polish: typo, channel-neutral digest doc, factory dispose guards, E2E exception type, xml-doc, chart tooltip"
```

---

## Task 6: 문서 최신화

**Files:** `CLAUDE.md`, `README.md`, `docs/superpowers/BACKLOG.md`, `docs/superpowers/specs/2026-07-11-sentinel-slice6-polish-design.md`, `docs/superpowers/PROGRESS.md`

- [ ] **Step 1: CLAUDE.md** — per-schedule 타임존(P3-1: `ScheduleConfig.TimeZone`, fail-soft Local), 마이그레이터 로깅, 테스트 수 갱신. 필요 시 Gotchas에 타임존 fail-soft 한 줄.
- [ ] **Step 2: README** — (선택) `Schedules` 예시에 `"TimeZone": "Asia/Seoul"` 옵션 언급, 테스트 수 갱신.
- [ ] **Step 3: BACKLOG** — P3(전부)·P4(전부)·P5(ApexCharts 제외 전부) 완료 처리. 헤더 테스트 수/요약 갱신. 남은 것: 대시보드 인증(P1-1b) + P2 + ApexCharts.
- [ ] **Step 4: 스펙/PROGRESS** — 슬라이스 6 스펙 상태 → 구현 완료. PROGRESS에 슬라이스 6 섹션 + Task 표 + 테스트 수 + 재개 블록.
- [ ] **Step 5: 최종 그린 검증** — `dotnet build Sentinel.slnx -warnaserror && dotnet test tests/Sentinel.Tests`, `dotnet test tests/Sentinel.E2E`(2/2).
- [ ] **Step 6: 커밋**
```bash
git add CLAUDE.md README.md docs/
git commit -m "docs: update CLAUDE.md + BACKLOG + sync spec/PROGRESS (slice 6 polish complete)"
```

---

## 실행 순서 요약

```
T1(P3-1 타임존) → T2(P3-2 로깅+P3-4 ct) → T3(P3-3 Home.razor) → T4(P4 테스트) → T5(P5 코스메틱) → T6(문서)
```

각 코드 Task는 TDD(실패→구현→통과→커밋). T3/T5는 UI/코스메틱이라 빌드+회귀+E2E로 검증(단위 RED 대체). 계약 변경은 T1(ScheduledJob/ScheduleConfig)뿐.
