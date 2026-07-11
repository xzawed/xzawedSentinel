# Sentinel 슬라이스 3 구현 계획 (WBS + TDD) — 스케줄 신뢰성 하드닝

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 잘못된 스케줄 설정(bad Cron / 잘못된 Input JSON / 알 수 없는 CapabilityId)이 호스트를 죽이지 않게 — 항목별 fail-soft 검증(무효만 스킵·로그) + `SchedulerWorker` 스케줄별 예외 격리.

**Architecture:** 스케줄 구성 시점(`IReadOnlyList<ScheduledJob>` 팩토리)에 새 `ScheduleBuilder`가 항목별로 Cron/Input JSON/CapabilityId를 검증해 무효 항목만 스킵·경고 로그하고, 유효 `ScheduledJob`만 워커에 전달한다. `SchedulerWorker`의 스케줄별 루프를 예외 격리해 심층 방어를 둔다.

**Tech Stack:** .NET 10 · Cronos(cron) · ASP.NET Core · xUnit. (새 패키지 없음)

## Global Constraints

- **런타임/빌드**: `net10.0`, `Nullable=enable`, `TreatWarningsAsErrors=true`. `dotnet build Sentinel.slnx -warnaserror` = 0/0 유지.
- **Central Package Management**: 새 패키지 없음. csproj `<PackageReference>`에 `Version=` 금지.
- **모듈 격리**: Cronos 지식은 `Sentinel.Core`에 유지(`CronPlan`). 검증 헬퍼도 Core. `ScheduleBuilder`는 컴포지션 경계(`Sentinel.Host`).
- **fail-soft**: 무효 스케줄 항목은 **경고 로그 + 스킵**, 유효 항목·호스트는 정상. 호스트를 죽이지 않는다.
- **cron 파싱 정합**: `CronPlan.IsValid`는 `CronPlan.NextDelay`와 **동일한 파싱**(`CronExpression.Parse(cron)`, 5-field)을 사용.
- **커밋**: 각 Task 마지막에 커밋. 메시지 말미 `Co-Authored-By: Claude Opus 4.8 (1M context) <noreply@anthropic.com>`.

---

## WBS 개요

| Task | 산출물 |
|---|---|
| T1 | `CronPlan.IsValid` (Core) + 단위 테스트 |
| T2 | `ScheduleBuilder`(Host, 검증·스킵·로그) + DI 등록 교체 + 단위 테스트 + 기동 스모크 |
| T3 | `SchedulerWorker` 스케줄별 예외 격리 (Core) + 테스트 |
| T4 | 통합 테스트: bad+good 스케줄 config → 부트 크래시 없음, good만 로드 |
| T5 | 문서 최신화 (CLAUDE.md · BACKLOG · 스펙/PROGRESS) |

실행 순서: T1 → T2 → T3 → T4 → T5

---

## Task 1: CronPlan.IsValid (Cron 검증 헬퍼)

**Files:**
- Modify: `src/Sentinel.Core/Scheduling/ScheduledJob.cs` (`CronPlan`에 `IsValid` 추가)
- Test: `tests/Sentinel.Tests/Core/CronScheduleTests.cs` (기존 파일에 테스트 추가)

**Interfaces:**
- Consumes: `Cronos.CronExpression`, `Cronos.CronFormatException` (이미 `using Cronos;` 존재)
- Produces: `static bool CronPlan.IsValid(string cron)` — `NextDelay`와 동일 파싱(5-field). null/공백/무효 → false.

- [ ] **Step 1: 실패 테스트 작성** (`CronScheduleTests.cs`에 메서드 추가)

```csharp
    [Theory]
    [InlineData("0 8 * * *", true)]
    [InlineData("*/5 * * * *", true)]
    [InlineData("not-a-cron", false)]
    [InlineData("0 8 * *", false)]   // 필드 부족
    [InlineData("", false)]
    [InlineData("   ", false)]
    public void IsValid_distinguishes_valid_and_invalid(string cron, bool expected)
        => Assert.Equal(expected, CronPlan.IsValid(cron));

    [Fact]
    public void IsValid_null_is_false()
        => Assert.False(CronPlan.IsValid(null!));
```

- [ ] **Step 2: 실패 확인**

Run: `dotnet test tests/Sentinel.Tests --filter FullyQualifiedName~CronScheduleTests`
Expected: 컴파일 실패(`IsValid` 없음).

- [ ] **Step 3: 구현** (`ScheduledJob.cs`의 `CronPlan` 클래스에 추가)

```csharp
    /// <summary>NextDelay와 동일한 파싱(5-field)으로 cron 유효성만 검사.</summary>
    public static bool IsValid(string cron)
    {
        if (string.IsNullOrWhiteSpace(cron)) return false;
        try { CronExpression.Parse(cron); return true; }
        catch (CronFormatException) { return false; }
    }
```

- [ ] **Step 4: 통과 확인 + 커밋**

Run: `dotnet test tests/Sentinel.Tests --filter FullyQualifiedName~CronScheduleTests`
Expected: 전부 PASS (기존 NextDelay 테스트 + 새 IsValid 테스트).

```bash
git add src/Sentinel.Core tests/Sentinel.Tests
git commit -m "feat(core): add CronPlan.IsValid (cron validation, same parse as NextDelay)"
```

---

## Task 2: ScheduleBuilder + DI 등록 교체 (fail-soft 스케줄 로딩)

**Files:**
- Create: `src/Sentinel.Host/Composition/ScheduleBuilder.cs`
- Modify: `src/Sentinel.Host/Composition/SentinelPlatformExtensions.cs` (`IReadOnlyList<ScheduledJob>` 등록 교체)
- Test: `tests/Sentinel.Tests/Host/ScheduleBuilderTests.cs`

**Interfaces:**
- Consumes: `ScheduleConfig`(Host), `ScheduledJob`/`CronPlan`(Core.Scheduling), `ICapabilityRegistry`(Core.Capabilities), `ILogger`
- Produces: `static IReadOnlyList<ScheduledJob> ScheduleBuilder.Build(IEnumerable<ScheduleConfig> configs, ICapabilityRegistry registry, ILogger logger)` — 항목별 검증(CapabilityId→Cron→Input) 후 무효는 스킵·경고, 유효만 반환.

- [ ] **Step 1: 실패 테스트 작성**

```csharp
// tests/Sentinel.Tests/Host/ScheduleBuilderTests.cs
using System.Text.Json;
using Microsoft.Extensions.Logging.Abstractions;
using Sentinel.Core.Capabilities;
using Sentinel.Core.Scheduling;
using Sentinel.Host.Composition;
using Sentinel.Tests.Fakes;
using Xunit;

namespace Sentinel.Tests.Host;

public class ScheduleBuilderTests
{
    private static ICapabilityRegistry Registry() => new CapabilityRegistry(new[] { new FakeCapability("test.cap") });

    private static IReadOnlyList<ScheduledJob> Build(params ScheduleConfig[] configs)
        => ScheduleBuilder.Build(configs, Registry(), NullLogger.Instance);

    [Fact]
    public void Valid_config_is_included_with_parsed_input()
    {
        var jobs = Build(new ScheduleConfig { CapabilityId = "test.cap", Cron = "0 8 * * *", Input = "{\"topN\":10}" });
        Assert.Single(jobs);
        Assert.Equal("test.cap", jobs[0].CapabilityId);
        Assert.Equal("0 8 * * *", jobs[0].Cron);
        Assert.Equal(10, jobs[0].Input.GetProperty("topN").GetInt32());
    }

    [Fact]
    public void Unknown_capability_is_skipped()
        => Assert.Empty(Build(new ScheduleConfig { CapabilityId = "does.not.exist", Cron = "0 8 * * *", Input = "{}" }));

    [Fact]
    public void Invalid_cron_is_skipped()
        => Assert.Empty(Build(new ScheduleConfig { CapabilityId = "test.cap", Cron = "not-a-cron", Input = "{}" }));

    [Fact]
    public void Invalid_input_json_is_skipped()
        => Assert.Empty(Build(new ScheduleConfig { CapabilityId = "test.cap", Cron = "0 8 * * *", Input = "{not json" }));

    [Fact]
    public void Mixed_keeps_only_valid()
    {
        var jobs = Build(
            new ScheduleConfig { CapabilityId = "test.cap", Cron = "0 8 * * *", Input = "{}" },   // good
            new ScheduleConfig { CapabilityId = "nope",     Cron = "0 8 * * *", Input = "{}" },   // unknown cap
            new ScheduleConfig { CapabilityId = "test.cap", Cron = "bad",       Input = "{}" },   // bad cron
            new ScheduleConfig { CapabilityId = "test.cap", Cron = "0 8 * * *", Input = "{bad" });// bad json
        Assert.Single(jobs);
        Assert.Equal("test.cap", jobs[0].CapabilityId);
    }

    [Fact]
    public void Empty_input_defaults_to_object()
    {
        var jobs = Build(new ScheduleConfig { CapabilityId = "test.cap", Cron = "0 8 * * *", Input = "" });
        Assert.Single(jobs);
        Assert.Equal(JsonValueKind.Object, jobs[0].Input.ValueKind);
    }

    [Fact]
    public void Empty_configs_returns_empty()
        => Assert.Empty(Build());
}
```

- [ ] **Step 2: 실패 확인**

Run: `dotnet test tests/Sentinel.Tests --filter FullyQualifiedName~ScheduleBuilderTests`
Expected: 컴파일 실패(`ScheduleBuilder` 없음).

- [ ] **Step 3: 구현 — ScheduleBuilder**

```csharp
// src/Sentinel.Host/Composition/ScheduleBuilder.cs
using System.Text.Json;
using Microsoft.Extensions.Logging;
using Sentinel.Core.Capabilities;
using Sentinel.Core.Scheduling;
namespace Sentinel.Host.Composition;

/// <summary>appsettings Schedules를 검증해 유효한 ScheduledJob만 만든다(fail-soft: 무효는 스킵·경고).</summary>
public static class ScheduleBuilder
{
    public static IReadOnlyList<ScheduledJob> Build(
        IEnumerable<ScheduleConfig> configs, ICapabilityRegistry registry, ILogger logger)
    {
        var jobs = new List<ScheduledJob>();
        var skipped = 0;
        foreach (var c in configs)
        {
            if (string.IsNullOrWhiteSpace(c.CapabilityId) || !registry.TryGet(c.CapabilityId, out _))
            { logger.LogWarning("Skipping schedule: unknown capability '{Cap}'.", c.CapabilityId); skipped++; continue; }

            if (!CronPlan.IsValid(c.Cron))
            { logger.LogWarning("Skipping schedule for '{Cap}': invalid cron '{Cron}'.", c.CapabilityId, c.Cron); skipped++; continue; }

            JsonElement input;
            try
            {
                using var doc = JsonDocument.Parse(string.IsNullOrWhiteSpace(c.Input) ? "{}" : c.Input);
                input = doc.RootElement.Clone();
            }
            catch (JsonException ex)
            { logger.LogWarning(ex, "Skipping schedule for '{Cap}': invalid Input JSON.", c.CapabilityId); skipped++; continue; }

            jobs.Add(new ScheduledJob(c.CapabilityId, c.Cron, input));
        }
        logger.LogInformation("Loaded {Count} schedule(s); skipped {Skipped} invalid.", jobs.Count, skipped);
        return jobs;
    }
}
```

- [ ] **Step 4: 통과 확인**

Run: `dotnet test tests/Sentinel.Tests --filter FullyQualifiedName~ScheduleBuilderTests`
Expected: 7 tests PASS.

- [ ] **Step 5: DI 등록 교체** (`SentinelPlatformExtensions.cs`)

파일 상단 usings에 `using Microsoft.Extensions.Logging;`가 있는지 확인(없으면 추가). 기존 스케줄 등록 블록:

```csharp
        services.AddSingleton<IReadOnlyList<ScheduledJob>>(_ =>
        {
            var configs = config.GetSection("Schedules").Get<List<ScheduleConfig>>() ?? new List<ScheduleConfig>();
            var jobs = new List<ScheduledJob>();
            foreach (var c in configs)
            {
                using var doc = JsonDocument.Parse(string.IsNullOrWhiteSpace(c.Input) ? "{}" : c.Input);
                jobs.Add(new ScheduledJob(c.CapabilityId, c.Cron, doc.RootElement.Clone()));
            }
            return jobs;
        });
```

을 **다음으로 교체**:

```csharp
        services.AddSingleton<IReadOnlyList<ScheduledJob>>(sp =>
            ScheduleBuilder.Build(
                config.GetSection("Schedules").Get<List<ScheduleConfig>>() ?? new List<ScheduleConfig>(),
                sp.GetRequiredService<ICapabilityRegistry>(),
                sp.GetRequiredService<ILoggerFactory>().CreateLogger("Sentinel.Schedules")));
```

> `ICapabilityRegistry`(싱글턴)를 여기서 해석 → CapabilityId 검증. `IReadOnlyList<ScheduledJob>`도 싱글턴이라 captive-dependency 없음. 파일 상단에 `using Microsoft.Extensions.Logging;`(ILoggerFactory.CreateLogger 확장) 필요. 교체 후 `JsonDocument.Parse` 인라인 파싱이 사라지므로 `using System.Text.Json;`가 이 파일에서 더는 쓰이지 않으면 **제거**한다(미사용 using은 이 저장소 설정상 오류는 아니지만 정리). `ScheduleBuilder`는 같은 `Sentinel.Host.Composition` 네임스페이스라 추가 using 불필요.

- [ ] **Step 6: 빌드 + 기동 스모크 + 커밋**

Run: `dotnet build Sentinel.slnx -warnaserror` (0/0), 전체 `dotnet test tests/Sentinel.Tests` 통과.
기동 스모크: Host 기동(기본 `Schedules: []` → `ScheduleBuilder`가 빈 목록 반환, "Loaded 0 schedule(s)" 로그) → `/health` 확인 → 종료.
예: `dotnet run --project src/Sentinel.Host --urls http://localhost:5082 &` … `curl -s http://localhost:5082/health` … 종료.
Expected: 기동 성공, 예외 없음.

```bash
git add src/Sentinel.Host tests/Sentinel.Tests
git commit -m "feat(host): ScheduleBuilder validates schedules (fail-soft skip) + wire into DI"
```

---

## Task 3: SchedulerWorker 스케줄별 예외 격리 (심층 방어)

**Files:**
- Modify: `src/Sentinel.Core/Scheduling/SchedulerWorker.cs` (`RunScheduleAsync` 루프를 try/catch로 감쌈)
- Test: `tests/Sentinel.Tests/Core/SchedulerWorkerTests.cs`
- Create (test helper): `tests/Sentinel.Tests/Fakes/FakeJobService.cs`

**Interfaces:**
- Consumes: `SchedulerWorker`(Core.Scheduling), `ScheduledJob`, `IJobService`(Core.Jobs), `FixedClock`(테스트 페이크)
- Produces: `RunScheduleAsync`가 예기치 못한 예외(예: 무효 cron이 검증을 우회해 들어온 경우)를 격리·로그해 `Task.WhenAll`→호스트로 번지지 않게 함. 테스트 페이크 `FakeJobService : IJobService`.

> 배경: bind 검증(T2)이 1차 방어지만, 어떤 이유로든 무효 cron이 `ScheduledJob`으로 들어오면 `NextDelay`의 `CronExpression.Parse`가 던진다. 이 안전망이 없으면 그 예외가 `Task.WhenAll`→`ExecuteAsync`→BackgroundService StopHost로 번져 전체 호스트가 죽는다. 테스트는 무효 cron을 가진 `ScheduledJob`을 직접 워커에 넣어 **`StartAsync`가 예외 없이 완료**됨을 검증한다(안전망 없으면 ExecuteAsync가 즉시 fault → StartAsync throw).

- [ ] **Step 1: 테스트 페이크 작성**

```csharp
// tests/Sentinel.Tests/Fakes/FakeJobService.cs
using System.Text.Json;
using Sentinel.Core.Jobs;
namespace Sentinel.Tests.Fakes;

public sealed class FakeJobService : IJobService
{
    public int EnqueueCount;
    public Task<Guid> EnqueueAsync(string capabilityId, JsonElement input, CancellationToken ct = default)
    { EnqueueCount++; return Task.FromResult(Guid.NewGuid()); }
    public Task<JobRun> RunAndWaitAsync(string capabilityId, JsonElement input, CancellationToken ct = default)
        => throw new NotSupportedException();
}
```

- [ ] **Step 2: 실패 테스트 작성**

```csharp
// tests/Sentinel.Tests/Core/SchedulerWorkerTests.cs
using Microsoft.Extensions.Logging.Abstractions;
using Sentinel.Core.Jobs;
using Sentinel.Core.Scheduling;
using Sentinel.Tests.Fakes;
using Xunit;

namespace Sentinel.Tests.Core;

public class SchedulerWorkerTests
{
    [Fact]
    public async Task Worker_with_invalid_cron_schedule_does_not_fault_on_start()
    {
        // 무효 cron을 가진 ScheduledJob이 워커에 들어와도(검증 우회 가정) 호스트가 죽지 않아야 함.
        var jobs = new FakeJobService();
        var worker = new SchedulerWorker(
            new[] { new ScheduledJob("test.cap", "not-a-valid-cron", default) },
            jobs,
            new FixedClock(new DateTimeOffset(2026, 7, 8, 9, 0, 0, TimeSpan.Zero)),
            NullLogger<SchedulerWorker>.Instance);

        // 안전망이 없으면 ExecuteAsync가 즉시 fault → StartAsync가 throw. 안전망이 있으면 조용히 완료.
        await worker.StartAsync(CancellationToken.None);
        await worker.StopAsync(CancellationToken.None);

        Assert.Equal(0, jobs.EnqueueCount);   // 무효 cron → enqueue 도달 안 함
    }
}
```

- [ ] **Step 3: 실패 확인**

Run: `dotnet test tests/Sentinel.Tests --filter FullyQualifiedName~SchedulerWorkerTests`
Expected: FAIL — `StartAsync`가 `CronFormatException`(또는 그 집계)으로 throw(안전망 미구현).

- [ ] **Step 4: 구현 — RunScheduleAsync 안전망**

`SchedulerWorker.cs`의 `RunScheduleAsync` 메서드 본문을 다음으로 교체(루프 전체를 try/catch로 감쌈):

```csharp
    private async Task RunScheduleAsync(ScheduledJob job, TimeZoneInfo tz, CancellationToken ct)
    {
        try
        {
            while (!ct.IsCancellationRequested)
            {
                var delay = CronPlan.NextDelay(job.Cron, clock.Now, tz);
                if (delay == Timeout.InfiniteTimeSpan) return;
                try { await Task.Delay(delay, ct); }
                catch (OperationCanceledException) { return; }
                try { await jobs.EnqueueAsync(job.CapabilityId, job.Input, ct); }
                catch (OperationCanceledException) when (ct.IsCancellationRequested) { return; }
                catch (Exception ex) { logger.LogError(ex, "Failed to enqueue scheduled {Cap}.", job.CapabilityId); }
            }
        }
        catch (OperationCanceledException) when (ct.IsCancellationRequested) { /* 종료 */ }
        catch (Exception ex)
        {
            logger.LogError(ex, "Schedule loop for {Cap} terminated unexpectedly.", job.CapabilityId);
        }
    }
```

> 내부 `Task.Delay`/`EnqueueAsync`의 기존 try/catch는 유지하고, **바깥 try/catch만 추가**한다. 이로써 `NextDelay`(무효 cron) 등 어떤 예외도 이 메서드 밖으로 나가지 않아 `Task.WhenAll`이 fault되지 않는다.

- [ ] **Step 5: 통과 확인 + 커밋**

Run: `dotnet test tests/Sentinel.Tests --filter FullyQualifiedName~SchedulerWorkerTests`
Expected: PASS (`StartAsync`/`StopAsync`가 예외 없이 완료, enqueue 0회). 전체 `dotnet test tests/Sentinel.Tests`도 통과.

```bash
git add src/Sentinel.Core tests/Sentinel.Tests
git commit -m "fix(core): isolate per-schedule failures in SchedulerWorker (defense-in-depth)"
```

---

## Task 4: 통합 테스트 — bad+good 스케줄로 부트 (fail-soft 회귀 방지)

**Files:**
- Create: `tests/Sentinel.Tests/Integration/ScheduleBindingFactory.cs`
- Create: `tests/Sentinel.Tests/Integration/ScheduleBindingTests.cs`

**Interfaces:**
- Consumes: `WebApplicationFactory<Program>`, in-memory config 주입(`Schedules`), 가짜 `IMailSource`, 임시 SQLite, `IReadOnlyList<ScheduledJob>`
- Produces: 원 결함(부트 크래시) 회귀 방지 — 잘못된 스케줄이 섞여도 호스트가 부트되고 유효 스케줄만 로드됨을 검증.

- [ ] **Step 1: 팩토리 작성**

```csharp
// tests/Sentinel.Tests/Integration/ScheduleBindingFactory.cs
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Sentinel.Infrastructure.Persistence;
using Sentinel.Modules.Mail;
using Sentinel.Tests.Fakes;

namespace Sentinel.Tests.Integration;

public sealed class ScheduleBindingFactory : WebApplicationFactory<Program>
{
    private readonly string _dbFile = Path.Combine(Path.GetTempPath(), $"sentinel-sched-{Guid.NewGuid():N}.db");

    protected override void ConfigureWebHost(IWebHostBuilder builder)
    {
        builder.UseEnvironment("Development");
        builder.ConfigureAppConfiguration((_, cb) =>
        {
            cb.AddInMemoryCollection(new Dictionary<string, string?>
            {
                ["Schedules:0:CapabilityId"] = "mail.analyze",
                ["Schedules:0:Cron"] = "0 8 * * *",
                ["Schedules:0:Input"] = "{\"topN\":10}",
                ["Schedules:1:CapabilityId"] = "mail.analyze",
                ["Schedules:1:Cron"] = "not-a-valid-cron",   // 무효 → 스킵되어야 함
                ["Schedules:1:Input"] = "{}",
            });
        });
        builder.ConfigureTestServices(services =>
        {
            services.RemoveAll<IMailSource>();
            services.AddSingleton<IMailSource>(new FakeMailSource(Array.Empty<MailHeader>()));
            services.RemoveAll(typeof(IDbContextFactory<SentinelDbContext>));
            services.AddDbContextFactory<SentinelDbContext>(o => o.UseSqlite($"Data Source={_dbFile};Pooling=False"));
        });
    }

    protected override void Dispose(bool disposing)
    {
        base.Dispose(disposing);
        if (disposing && File.Exists(_dbFile)) File.Delete(_dbFile);
    }
}
```

- [ ] **Step 2: 실패 테스트 작성**

```csharp
// tests/Sentinel.Tests/Integration/ScheduleBindingTests.cs
using Microsoft.Extensions.DependencyInjection;
using Sentinel.Core.Scheduling;
using Xunit;

namespace Sentinel.Tests.Integration;

public class ScheduleBindingTests : IClassFixture<ScheduleBindingFactory>
{
    private readonly ScheduleBindingFactory _factory;
    public ScheduleBindingTests(ScheduleBindingFactory factory) => _factory = factory;

    [Fact]
    public void Host_boots_with_bad_schedule_and_loads_only_valid()
    {
        _ = _factory.CreateClient();   // 호스트 빌드/기동 — 잘못된 스케줄이 섞여도 크래시 없어야 함
        var schedules = _factory.Services.GetRequiredService<IReadOnlyList<ScheduledJob>>();

        Assert.Single(schedules);                      // 무효 cron 항목은 스킵
        Assert.Equal("mail.analyze", schedules[0].CapabilityId);
        Assert.Equal("0 8 * * *", schedules[0].Cron);
    }
}
```

- [ ] **Step 3: 실패 확인 → 통과 확인**

Run: `dotnet test tests/Sentinel.Tests --filter FullyQualifiedName~ScheduleBindingTests`
Expected: T2/T3 구현이 이미 있으면 바로 PASS. (구현 전이라면 부트 크래시로 FAIL — 그게 회귀가 잡히는 지점.)
전체 `dotnet test tests/Sentinel.Tests`도 통과.

- [ ] **Step 4: 커밋**

```bash
git add tests/Sentinel.Tests
git commit -m "test(integration): host boots fail-soft with a bad schedule, loads only valid"
```

---

## Task 5: 문서 최신화

**Files:**
- Modify: `CLAUDE.md`, `docs/superpowers/BACKLOG.md`
- Modify: `docs/superpowers/specs/2026-07-08-sentinel-slice3-design.md` (상태 → 구현 완료)
- Modify: `docs/superpowers/PROGRESS.md`

- [ ] **Step 1: CLAUDE.md 갱신**
  - Architecture/Gotchas에 반영: 스케줄은 `ScheduleBuilder`가 항목별 검증(CapabilityId/Cron/Input JSON)해 **무효 항목은 경고 로그 + 스킵(fail-soft)**, 유효 스케줄·호스트는 정상. `SchedulerWorker`는 스케줄별 루프를 예외 격리(한 스케줄 실패가 호스트를 죽이지 않음). `CronPlan.IsValid`로 cron 검증.
  - 테스트 수 갱신(실제 수치로).

- [ ] **Step 2: BACKLOG.md 갱신**
  - `P1-2 스케줄별 실패 격리` 항목을 **완료 처리**(제거 또는 "✅ 슬라이스 3 완료" 표기). 나머지 P1(P1-1 인증, P1-3 이력 성장, P1-4 정렬 컬럼)은 유지.

- [ ] **Step 3: 스펙/PROGRESS 동기화**
  - 슬라이스 3 스펙 상태 → "구현 완료".
  - `PROGRESS.md`에 슬라이스 3 요약(스케줄 신뢰성 하드닝: ScheduleBuilder fail-soft 검증, SchedulerWorker 격리, CronPlan.IsValid) + 갱신된 백로그 포인터.

- [ ] **Step 4: 최종 그린 검증**

Run: `dotnet build Sentinel.slnx -warnaserror && dotnet test tests/Sentinel.Tests`
Expected: 0 경고, 전체 단위/통합 테스트 PASS. (E2E는 슬라이스 3이 E2E 흐름을 변경하지 않으므로 무영향 — 필요 시 `dotnet test tests/Sentinel.E2E`로 2/2 확인.)

- [ ] **Step 5: 커밋**

```bash
git add CLAUDE.md docs/
git commit -m "docs: update CLAUDE.md + BACKLOG + sync spec/PROGRESS (slice 3 complete)"
```

---

## 실행 순서 요약

```
T1 → T2 → T3 → T4 → T5
```

각 Task는 실패 테스트 → 구현 → 통과 → 커밋의 TDD 리듬을 따른다(문서 Task는 검증 스텝으로 대체).

## 기존 E2E 영향 (참고)
슬라이스 3은 `Sentinel.E2E`를 변경하지 않는다. 스케줄 배선 변경은 기본 `Schedules: []`에서 동작 동일(빈 목록). T5에서 `dotnet test tests/Sentinel.E2E`가 여전히 2/2인지 확인한다.
