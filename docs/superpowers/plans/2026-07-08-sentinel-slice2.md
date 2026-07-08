# Sentinel 슬라이스 2 구현 계획 (WBS + TDD) — `mail.analyze` 실사용화

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** `mail.analyze`를 자동화·실사용화한다 — 크로스-런 발신자 이력으로 진짜 신규 발신자를 판별하고, config cron으로 스케줄 자동 실행하며, `INotifier` 심을 통해 Telegram으로 다이제스트를 푸시한다.

**Architecture:** 새 공용 심 `INotifier`·`ISenderHistoryStore`를 `Sentinel.Abstractions`에 추가하고, Telegram 구현은 신규 모듈 `Sentinel.Modules.Notifications`, 발신자 이력은 `Sentinel.Infrastructure`(EF)에 둔다. `MailAnalyzeCapability`에 `notify` 파라미터를 추가하여 스케줄 잡만 알림을 보낸다(best-effort). 스케줄은 `appsettings.Schedules`에서 바인딩한다.

**Tech Stack:** .NET 10 · EF Core 10.0.9 (SQLite) · Telegram Bot API(HTTP) · `Microsoft.Extensions.Http`(typed HttpClient) · xUnit

## Global Constraints

- **런타임/빌드**: `net10.0`, `Nullable=enable`, `TreatWarningsAsErrors=true` (루트 `Directory.Build.props`). `dotnet build Sentinel.slnx -warnaserror` = 0/0 유지.
- **Central Package Management**: 모든 버전은 `Directory.Packages.props`에만. csproj `<PackageReference>`에 `Version=` 금지(NU1008). 새 Microsoft.Extensions.* 패키지는 **10.0.9**로 핀(EF Core 10.0.9 transitive 플로어와 정합; 다른 버전이 깨끗이 restore되면 그걸 사용하고 명시).
- **모듈 격리**: 모듈은 오직 `Sentinel.Abstractions`에만 의존. 확장 심(`INotifier`, `ISenderHistoryStore`)은 Abstractions에 둔다.
- **captive-dependency 회피**: 새 EF 저장소(`EfSenderHistoryStore`)는 `IDbContextFactory<SentinelDbContext>`를 받아 메서드마다 컨텍스트 생성 → 싱글턴 등록.
- **직렬화 계약 유지**: 리포트 payload 최상위 camelCase / 중첩 레코드 PascalCase (슬라이스 1 계약; 변경 금지).
- **보안**: `Telegram:BotToken`/`Telegram:ChatId`는 user-secrets(appsettings 금지). 미설정 시 no-op.
- **알림은 best-effort**: 전송/이력 기록 실패가 리포트 run을 실패시키지 않는다.
- **다이제스트는 평문**: Telegram `parse_mode` 미사용(신뢰 불가 제목/주소의 주입·파싱오류 차단).
- **커밋**: 각 Task 마지막에 커밋. 메시지 말미 `Co-Authored-By: Claude Opus 4.8 (1M context) <noreply@anthropic.com>`.

---

## WBS 개요

| Phase | Task | 산출물 |
|---|---|---|
| **P1 심** | T1.1 | `INotifier` + `NotificationMessage` (Abstractions) |
| | T1.2 | `ISenderHistoryStore` (Abstractions) |
| **P2 이력** | T2.1 | `SeenSender` 엔티티 + DbContext + `EfSenderHistoryStore` + 테스트 |
| | T2.2 | `AddSenderHistory` 마이그레이션 + 테스트 |
| **P3 알림** | T3.1 | `Sentinel.Modules.Notifications` + `TelegramNotifier` + `AddNotifications` + 테스트 |
| **P4 메일** | T4.1 | `MailDigest.Format`(순수) + 테스트 |
| | T4.2 | `NotificationTrigger` 옵션 + `MailAnalyzeCapability` 확장 + 테스트 |
| **P5 Host** | T5.1 | DI 배선 + `Schedules` 바인딩 + appsettings + 기동 확인 |
| **P6 통합** | T6.1 | 크로스-런 + notify 통합 테스트 |
| **P7 문서** | T7.1 | CLAUDE.md · README · appsettings 예시 · 스펙/PROGRESS 동기화 |

실행 순서: T1.1 → T1.2 → T2.1 → T2.2 → T3.1 → T4.1 → T4.2 → T5.1 → T6.1 → T7.1

---

# Phase 1 — 확장 심 (`Sentinel.Abstractions`)

## Task 1.1: INotifier + NotificationMessage

**Files:**
- Create: `src/Sentinel.Abstractions/INotifier.cs`
- Test: `tests/Sentinel.Tests/Abstractions/NotificationMessageTests.cs`

**Interfaces:**
- Consumes: 없음
- Produces:
  - `record NotificationMessage(string Text)`
  - `interface INotifier { Task SendAsync(NotificationMessage message, CancellationToken ct = default); }`

- [ ] **Step 1: 실패 테스트 작성**

```csharp
// tests/Sentinel.Tests/Abstractions/NotificationMessageTests.cs
using Sentinel.Abstractions;
using Xunit;

namespace Sentinel.Tests.Abstractions;

public class NotificationMessageTests
{
    [Fact]
    public void NotificationMessage_holds_text()
    {
        var msg = new NotificationMessage("hello");
        Assert.Equal("hello", msg.Text);
    }
}
```

- [ ] **Step 2: 실패 확인**

Run: `dotnet test tests/Sentinel.Tests --filter FullyQualifiedName~NotificationMessageTests`
Expected: 컴파일 실패.

- [ ] **Step 3: 구현**

```csharp
// src/Sentinel.Abstractions/INotifier.cs
namespace Sentinel.Abstractions;

/// <summary>알림 메시지(평문). Telegram parse_mode 미사용.</summary>
public sealed record NotificationMessage(string Text);

/// <summary>아웃바운드 알림 채널 심. 구현체는 Modules.Notifications 등에 둔다.</summary>
public interface INotifier
{
    Task SendAsync(NotificationMessage message, CancellationToken ct = default);
}
```

- [ ] **Step 4: 통과 확인 + 커밋**

Run: `dotnet test tests/Sentinel.Tests --filter FullyQualifiedName~NotificationMessageTests`
Expected: PASS.

```bash
git add src/Sentinel.Abstractions tests/Sentinel.Tests
git commit -m "feat(abstractions): add INotifier + NotificationMessage seam"
```

---

## Task 1.2: ISenderHistoryStore

**Files:**
- Create: `src/Sentinel.Abstractions/ISenderHistoryStore.cs`

**Interfaces:**
- Consumes: 없음
- Produces:
  - `interface ISenderHistoryStore { Task<IReadOnlyCollection<string>> GetKnownAsync(CancellationToken ct = default); Task RecordAsync(IEnumerable<string> addresses, DateTimeOffset now, CancellationToken ct = default); }`

> 계약만 추가하는 Task(테스트 없음 — 동작은 T2.1의 EF 구현에서 검증). 빌드 확인으로 대체.

- [ ] **Step 1: 구현**

```csharp
// src/Sentinel.Abstractions/ISenderHistoryStore.cs
namespace Sentinel.Abstractions;

/// <summary>크로스-런 발신자 이력. 모듈이 EF에 의존하지 않고 "이미 본 발신자"를 조회/기록.</summary>
public interface ISenderHistoryStore
{
    /// <summary>지금까지 본 발신자 주소(소문자) 전체.</summary>
    Task<IReadOnlyCollection<string>> GetKnownAsync(CancellationToken ct = default);

    /// <summary>주소들을 이력에 기록. 이미 존재하면 무시(first-seen 보존).</summary>
    Task RecordAsync(IEnumerable<string> addresses, DateTimeOffset now, CancellationToken ct = default);
}
```

- [ ] **Step 2: 빌드 확인 + 커밋**

Run: `dotnet build src/Sentinel.Abstractions`
Expected: 성공(경고 0).

```bash
git add src/Sentinel.Abstractions
git commit -m "feat(abstractions): add ISenderHistoryStore seam"
```

---

# Phase 2 — 발신자 이력 (`Sentinel.Infrastructure`)

## Task 2.1: SeenSender 엔티티 + DbContext + EfSenderHistoryStore

**Files:**
- Create: `src/Sentinel.Infrastructure/Persistence/SeenSender.cs`
- Modify: `src/Sentinel.Infrastructure/Persistence/SentinelDbContext.cs` (+`DbSet<SeenSender>`, OnModelCreating)
- Create: `src/Sentinel.Infrastructure/Persistence/EfSenderHistoryStore.cs`
- Test: `tests/Sentinel.Tests/Infrastructure/EfSenderHistoryStoreTests.cs`

**Interfaces:**
- Consumes: `ISenderHistoryStore` (Abstractions), `IDbContextFactory<SentinelDbContext>`
- Produces:
  - `class SeenSender { string Address; DateTimeOffset FirstSeenAt }`
  - `SentinelDbContext.SeenSenders` (`DbSet<SeenSender>`, key `Address`)
  - `EfSenderHistoryStore(IDbContextFactory<SentinelDbContext>) : ISenderHistoryStore` — 소문자 정규화, 신규만 삽입.

- [ ] **Step 1: 실패 테스트 작성**

```csharp
// tests/Sentinel.Tests/Infrastructure/EfSenderHistoryStoreTests.cs
using Microsoft.EntityFrameworkCore;
using Sentinel.Infrastructure.Persistence;
using Xunit;

namespace Sentinel.Tests.Infrastructure;

public class EfSenderHistoryStoreTests : IDisposable
{
    private readonly string _dbFile = Path.Combine(Path.GetTempPath(), $"sentinel-hist-{Guid.NewGuid():N}.db");
    private readonly PooledDbContextFactory<SentinelDbContext> _factory;

    public EfSenderHistoryStoreTests()
    {
        var opts = new DbContextOptionsBuilder<SentinelDbContext>().UseSqlite($"Data Source={_dbFile};Pooling=False").Options;
        _factory = new PooledDbContextFactory<SentinelDbContext>(opts);
        using var db = _factory.CreateDbContext();
        db.Database.EnsureCreated();
    }

    [Fact]
    public async Task Record_then_get_returns_lowercased_addresses()
    {
        var store = new EfSenderHistoryStore(_factory);
        var t0 = new DateTimeOffset(2026, 7, 8, 9, 0, 0, TimeSpan.Zero);
        await store.RecordAsync(new[] { "Alice@X.com", "bob@y.com" }, t0);

        var known = await store.GetKnownAsync();
        Assert.Contains("alice@x.com", known);
        Assert.Contains("bob@y.com", known);
        Assert.Equal(2, known.Count);
    }

    [Fact]
    public async Task Record_existing_address_is_ignored_first_seen_preserved()
    {
        var store = new EfSenderHistoryStore(_factory);
        var t0 = new DateTimeOffset(2026, 7, 8, 9, 0, 0, TimeSpan.Zero);
        await store.RecordAsync(new[] { "a@x.com" }, t0);
        await store.RecordAsync(new[] { "A@X.COM", "c@z.com" }, t0.AddDays(1));

        var known = await store.GetKnownAsync();
        Assert.Equal(2, known.Count);           // a@x.com(중복 무시) + c@z.com

        await using var db = _factory.CreateDbContext();
        var a = await db.SeenSenders.FindAsync("a@x.com");
        Assert.Equal(t0, a!.FirstSeenAt);       // first-seen 보존(익일로 갱신 안 됨)
    }

    [Fact]
    public async Task Record_empty_or_whitespace_is_skipped()
    {
        var store = new EfSenderHistoryStore(_factory);
        await store.RecordAsync(new[] { "", "  ", "ok@x.com" }, DateTimeOffset.UtcNow);
        var known = await store.GetKnownAsync();
        Assert.Single(known);
        Assert.Contains("ok@x.com", known);
    }

    public void Dispose() { if (File.Exists(_dbFile)) File.Delete(_dbFile); }
}
```

- [ ] **Step 2: 실패 확인**

Run: `dotnet test tests/Sentinel.Tests --filter FullyQualifiedName~EfSenderHistoryStoreTests`
Expected: 컴파일 실패.

- [ ] **Step 3: 구현 — 엔티티**

```csharp
// src/Sentinel.Infrastructure/Persistence/SeenSender.cs
namespace Sentinel.Infrastructure.Persistence;

/// <summary>이력에 기록된 발신자(소문자 정규화). first-seen 시각 보존.</summary>
public sealed class SeenSender
{
    public string Address { get; set; } = "";
    public DateTimeOffset FirstSeenAt { get; set; }
}
```

- [ ] **Step 4: 구현 — DbContext 변경**

`SentinelDbContext.cs`에 `DbSet<SeenSender>`와 매핑을 추가한다. 기존 `JobRuns`/`Reports` 옆에:

```csharp
    public DbSet<SeenSender> SeenSenders => Set<SeenSender>();
```

그리고 `OnModelCreating(ModelBuilder b)` 내부, 기존 엔티티 설정 뒤에:

```csharp
        b.Entity<SeenSender>(e =>
        {
            e.HasKey(x => x.Address);
            e.Property(x => x.Address).IsRequired();
        });
```

- [ ] **Step 5: 구현 — 저장소**

```csharp
// src/Sentinel.Infrastructure/Persistence/EfSenderHistoryStore.cs
using Microsoft.EntityFrameworkCore;
using Sentinel.Abstractions;
namespace Sentinel.Infrastructure.Persistence;

public sealed class EfSenderHistoryStore(IDbContextFactory<SentinelDbContext> factory) : ISenderHistoryStore
{
    public async Task<IReadOnlyCollection<string>> GetKnownAsync(CancellationToken ct = default)
    {
        await using var db = await factory.CreateDbContextAsync(ct);
        return await db.SeenSenders.AsNoTracking().Select(s => s.Address).ToListAsync(ct);
    }

    public async Task RecordAsync(IEnumerable<string> addresses, DateTimeOffset now, CancellationToken ct = default)
    {
        var normalized = addresses
            .Where(a => !string.IsNullOrWhiteSpace(a))
            .Select(a => a.ToLowerInvariant())
            .Distinct()
            .ToList();
        if (normalized.Count == 0) return;

        await using var db = await factory.CreateDbContextAsync(ct);
        var existing = await db.SeenSenders.AsNoTracking()
            .Where(s => normalized.Contains(s.Address))
            .Select(s => s.Address)
            .ToListAsync(ct);
        var toAdd = normalized.Except(existing).Select(a => new SeenSender { Address = a, FirstSeenAt = now });
        db.SeenSenders.AddRange(toAdd);
        await db.SaveChangesAsync(ct);
    }
}
```

- [ ] **Step 6: 통과 확인 + 커밋**

Run: `dotnet test tests/Sentinel.Tests --filter FullyQualifiedName~EfSenderHistoryStoreTests`
Expected: 3 tests PASS.

```bash
git add src/Sentinel.Infrastructure tests/Sentinel.Tests
git commit -m "feat(infra): add SeenSender + EfSenderHistoryStore (cross-run sender history)"
```

---

## Task 2.2: AddSenderHistory 마이그레이션

**Files:**
- Create: `src/Sentinel.Infrastructure/Migrations/*_AddSenderHistory.cs` (자동 생성)
- Test: `tests/Sentinel.Tests/Infrastructure/SenderHistoryMigrationTests.cs`

**Interfaces:**
- Consumes: `SentinelDbContext`(SeenSenders 포함), `SentinelDbContextFactory`(design-time)
- Produces: `AddSenderHistory` 마이그레이션(SeenSenders 테이블) — 시작 마이그레이터가 자동 적용.

- [ ] **Step 1: 마이그레이션 생성**

```bash
dotnet ef migrations add AddSenderHistory \
  --project src/Sentinel.Infrastructure --startup-project src/Sentinel.Infrastructure
```

Expected: `src/Sentinel.Infrastructure/Migrations/*_AddSenderHistory.cs` 생성 (SeenSenders 테이블 CreateTable).

- [ ] **Step 2: 실패 테스트 작성 (마이그레이션으로 SeenSenders 스키마 생성)**

```csharp
// tests/Sentinel.Tests/Infrastructure/SenderHistoryMigrationTests.cs
using Microsoft.EntityFrameworkCore;
using Sentinel.Infrastructure.Persistence;
using Xunit;

namespace Sentinel.Tests.Infrastructure;

public class SenderHistoryMigrationTests : IDisposable
{
    private readonly string _dbFile = Path.Combine(Path.GetTempPath(), $"sentinel-hmig-{Guid.NewGuid():N}.db");

    [Fact]
    public async Task Migrate_creates_seen_senders_table()
    {
        var opts = new DbContextOptionsBuilder<SentinelDbContext>().UseSqlite($"Data Source={_dbFile};Pooling=False").Options;
        await using var db = new SentinelDbContext(opts);
        await db.Database.MigrateAsync();   // 마이그레이션 적용(EnsureCreated 아님)

        db.SeenSenders.Add(new SeenSender { Address = "a@x.com", FirstSeenAt = DateTimeOffset.UtcNow });
        await db.SaveChangesAsync();
        Assert.Equal(1, await db.SeenSenders.CountAsync());
    }

    public void Dispose() { if (File.Exists(_dbFile)) File.Delete(_dbFile); }
}
```

- [ ] **Step 3: 통과 확인**

Run: `dotnet test tests/Sentinel.Tests --filter FullyQualifiedName~SenderHistoryMigrationTests`
Expected: PASS (마이그레이션이 SeenSenders를 만들고 저장/조회 성공). 생성된 마이그레이션 파일은 warnings-as-errors 하에 컴파일되어야 함(EF 스캐폴드 기본 `#nullable disable` 사용).

- [ ] **Step 4: 커밋**

```bash
git add src/Sentinel.Infrastructure tests/Sentinel.Tests
git commit -m "feat(infra): add AddSenderHistory migration (SeenSenders table)"
```

---

# Phase 3 — 알림 모듈 (`Sentinel.Modules.Notifications`)

## Task 3.1: Notifications 프로젝트 + TelegramNotifier + AddNotifications

**Files:**
- Create: `src/Sentinel.Modules.Notifications/Sentinel.Modules.Notifications.csproj`
- Create: `src/Sentinel.Modules.Notifications/TelegramOptions.cs`
- Create: `src/Sentinel.Modules.Notifications/TelegramNotifier.cs`
- Create: `src/Sentinel.Modules.Notifications/NotificationsServiceCollectionExtensions.cs`
- Modify: `Sentinel.slnx`, `Directory.Packages.props`, `tests/Sentinel.Tests/Sentinel.Tests.csproj`
- Test: `tests/Sentinel.Tests/Notifications/TelegramNotifierTests.cs`

**Interfaces:**
- Consumes: `INotifier`, `NotificationMessage` (Abstractions), `HttpClient`, `IOptions<TelegramOptions>`
- Produces:
  - `class TelegramOptions { const SectionName="Telegram"; string BotToken; string ChatId }`
  - `TelegramNotifier(HttpClient, IOptions<TelegramOptions>, ILogger<TelegramNotifier>) : INotifier` — 미설정 시 no-op, POST `api.telegram.org/bot{token}/sendMessage`, 비-2xx 시 예외.
  - `AddNotifications(IServiceCollection, IConfiguration)` — 옵션 바인딩 + `AddHttpClient<INotifier, TelegramNotifier>()`.

- [ ] **Step 1: 프로젝트 생성 + 솔루션/참조/패키지**

```bash
dotnet new classlib -n Sentinel.Modules.Notifications -o src/Sentinel.Modules.Notifications -f net10.0
rm -f src/Sentinel.Modules.Notifications/Class1.cs
dotnet sln Sentinel.slnx add src/Sentinel.Modules.Notifications
dotnet add src/Sentinel.Modules.Notifications reference src/Sentinel.Abstractions
dotnet add tests/Sentinel.Tests reference src/Sentinel.Modules.Notifications
```

`Directory.Packages.props`에 추가(중복 금지 — `Microsoft.Extensions.Http`만 신규; 나머지는 이미 중앙 버전 존재):

```xml
<PackageVersion Include="Microsoft.Extensions.Http" Version="10.0.9" />
```

`src/Sentinel.Modules.Notifications/Sentinel.Modules.Notifications.csproj`에 참조(versionless):

```xml
<ItemGroup>
  <PackageReference Include="Microsoft.Extensions.Http" />
  <PackageReference Include="Microsoft.Extensions.Options" />
  <PackageReference Include="Microsoft.Extensions.Options.ConfigurationExtensions" />
  <PackageReference Include="Microsoft.Extensions.Configuration.Abstractions" />
  <PackageReference Include="Microsoft.Extensions.DependencyInjection.Abstractions" />
  <PackageReference Include="Microsoft.Extensions.Logging.Abstractions" />
</ItemGroup>
```

> `Microsoft.Extensions.Http`가 restore 시 NU1109(버전 충돌)를 내면 EF 플로어에 맞춰 이미 핀된 10.0.9로 정합됨 — 다른 버전이 필요하면 깨끗이 restore되는 값을 쓰고 보고.

- [ ] **Step 2: 실패 테스트 작성 (가짜 HttpMessageHandler)**

```csharp
// tests/Sentinel.Tests/Notifications/TelegramNotifierTests.cs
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
        public HttpRequestMessage? Request; public string? Body;
        public HttpStatusCode Status = HttpStatusCode.OK;
        public int Calls;
        protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken ct)
        {
            Calls++; Request = request;
            Body = request.Content is null ? null : await request.Content.ReadAsStringAsync(ct);
            return new HttpResponseMessage(Status);
        }
    }

    private static TelegramNotifier New(CapturingHandler h, string token = "TKN", string chat = "42")
        => new(new HttpClient(h), Options.Create(new TelegramOptions { BotToken = token, ChatId = chat }),
               NullLogger<TelegramNotifier>.Instance);

    [Fact]
    public async Task Sends_post_to_telegram_with_chat_and_text()
    {
        var h = new CapturingHandler();
        await New(h).SendAsync(new NotificationMessage("hello world"));

        Assert.Equal(1, h.Calls);
        Assert.Equal(HttpMethod.Post, h.Request!.Method);
        Assert.Equal("https://api.telegram.org/botTKN/sendMessage", h.Request.RequestUri!.ToString());
        Assert.Contains("\"chat_id\":\"42\"", h.Body);
        Assert.Contains("hello world", h.Body);
    }

    [Fact]
    public async Task Missing_config_is_noop_no_http_call()
    {
        var h = new CapturingHandler();
        await New(h, token: "", chat: "").SendAsync(new NotificationMessage("x"));
        Assert.Equal(0, h.Calls);
    }

    [Fact]
    public async Task Non_success_status_throws()
    {
        var h = new CapturingHandler { Status = HttpStatusCode.BadRequest };
        await Assert.ThrowsAsync<HttpRequestException>(
            () => New(h).SendAsync(new NotificationMessage("x")));
    }
}
```

- [ ] **Step 3: 실패 확인**

Run: `dotnet test tests/Sentinel.Tests --filter FullyQualifiedName~TelegramNotifierTests`
Expected: 컴파일 실패.

- [ ] **Step 4: 구현**

```csharp
// src/Sentinel.Modules.Notifications/TelegramOptions.cs
namespace Sentinel.Modules.Notifications;

public sealed class TelegramOptions
{
    public const string SectionName = "Telegram";
    public string BotToken { get; set; } = "";   // secrets
    public string ChatId  { get; set; } = "";     // secrets
}
```

```csharp
// src/Sentinel.Modules.Notifications/TelegramNotifier.cs
using System.Text;
using System.Text.Json;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;
using Sentinel.Abstractions;
namespace Sentinel.Modules.Notifications;

public sealed class TelegramNotifier(HttpClient http, IOptions<TelegramOptions> options,
                                     ILogger<TelegramNotifier> logger) : INotifier
{
    private readonly TelegramOptions _o = options.Value;

    public async Task SendAsync(NotificationMessage message, CancellationToken ct = default)
    {
        if (string.IsNullOrWhiteSpace(_o.BotToken) || string.IsNullOrWhiteSpace(_o.ChatId))
        {
            logger.LogWarning("Telegram is not configured (BotToken/ChatId missing); skipping notification.");
            return;
        }
        var url = $"https://api.telegram.org/bot{_o.BotToken}/sendMessage";
        var body = JsonSerializer.Serialize(new { chat_id = _o.ChatId, text = message.Text });
        using var content = new StringContent(body, Encoding.UTF8, "application/json");
        using var resp = await http.PostAsync(url, content, ct);
        resp.EnsureSuccessStatusCode();
    }
}
```

```csharp
// src/Sentinel.Modules.Notifications/NotificationsServiceCollectionExtensions.cs
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Sentinel.Abstractions;
namespace Sentinel.Modules.Notifications;

public static class NotificationsServiceCollectionExtensions
{
    public static IServiceCollection AddNotifications(this IServiceCollection services, IConfiguration config)
    {
        services.Configure<TelegramOptions>(config.GetSection(TelegramOptions.SectionName));
        services.AddHttpClient<INotifier, TelegramNotifier>();
        return services;
    }
}
```

- [ ] **Step 5: 통과 확인 + 커밋**

Run: `dotnet test tests/Sentinel.Tests --filter FullyQualifiedName~TelegramNotifierTests`
Expected: 3 tests PASS. `dotnet build Sentinel.slnx -warnaserror` 0/0.

```bash
git add src/Sentinel.Modules.Notifications tests/Sentinel.Tests Sentinel.slnx Directory.Packages.props
git commit -m "feat(notifications): add Telegram notifier module + INotifier impl + DI ext"
```

---

# Phase 4 — 메일 확장 (`Sentinel.Modules.Mail`)

## Task 4.1: MailDigest 포맷터 (순수 함수)

**Files:**
- Create: `src/Sentinel.Modules.Mail/MailDigest.cs`
- Test: `tests/Sentinel.Tests/Mail/MailDigestTests.cs`

**Interfaces:**
- Consumes: `MailReport`, `SenderCount`, `DomainCount`, `CategoryCount` (Modules.Mail, 슬라이스 1)
- Produces: `static string MailDigest.Format(MailReport report, DateTimeOffset since, DateTimeOffset until)` — 평문 다이제스트.

- [ ] **Step 1: 실패 테스트 작성**

```csharp
// tests/Sentinel.Tests/Mail/MailDigestTests.cs
using Sentinel.Modules.Mail;
using Xunit;

namespace Sentinel.Tests.Mail;

public class MailDigestTests
{
    private static MailReport Report() => new(
        Total: 5,
        TopSenders: new[] { new SenderCount("a@x.com", 3), new SenderCount("b@y.com", 2) },
        TopDomains: new[] { new DomainCount("x.com", 3), new DomainCount("y.com", 2) },
        NewSenders: new[] { "new@z.com" },
        TopKeywords: Array.Empty<KeywordCount>(),
        Categories: new[] { new CategoryCount("뉴스레터", 2), new CategoryCount("기타", 3) });

    [Fact]
    public void Format_includes_total_new_senders_and_top()
    {
        var since = new DateTimeOffset(2026, 7, 7, 0, 0, 0, TimeSpan.Zero);
        var until = new DateTimeOffset(2026, 7, 8, 0, 0, 0, TimeSpan.Zero);
        var text = MailDigest.Format(Report(), since, until);

        Assert.Contains("5", text);              // 총량
        Assert.Contains("new@z.com", text);      // 신규 발신자 강조
        Assert.Contains("a@x.com", text);        // 상위 발신자
        Assert.Contains("x.com", text);          // 상위 도메인
        Assert.Contains("뉴스레터", text);        // 분류
    }

    [Fact]
    public void Format_omits_new_sender_line_when_none()
    {
        var r = Report() with { NewSenders = Array.Empty<string>() };
        var text = MailDigest.Format(r, DateTimeOffset.UtcNow, DateTimeOffset.UtcNow);
        Assert.DoesNotContain("신규 발신자", text);
    }
}
```

- [ ] **Step 2: 실패 확인**

Run: `dotnet test tests/Sentinel.Tests --filter FullyQualifiedName~MailDigestTests`
Expected: 컴파일 실패.

- [ ] **Step 3: 구현**

```csharp
// src/Sentinel.Modules.Mail/MailDigest.cs
using System.Text;
namespace Sentinel.Modules.Mail;

/// <summary>MailReport → Telegram 평문 다이제스트(순수 함수). parse_mode 미사용.</summary>
public static class MailDigest
{
    public static string Format(MailReport report, DateTimeOffset since, DateTimeOffset until)
    {
        var sb = new StringBuilder();
        sb.AppendLine($"📬 메일 리포트 ({since:yyyy-MM-dd} ~ {until:yyyy-MM-dd})");
        sb.AppendLine($"총 {report.Total}통");

        if (report.NewSenders.Count > 0)
            sb.AppendLine($"🆕 신규 발신자 {report.NewSenders.Count}: " + string.Join(", ", report.NewSenders.Take(10)));

        if (report.TopSenders.Count > 0)
            sb.AppendLine("상위 발신자: " + string.Join(", ", report.TopSenders.Take(5).Select(s => $"{s.Address}({s.Count})")));

        if (report.TopDomains.Count > 0)
            sb.AppendLine("상위 도메인: " + string.Join(", ", report.TopDomains.Take(5).Select(d => $"{d.Domain}({d.Count})")));

        if (report.Categories.Count > 0)
            sb.AppendLine("분류: " + string.Join(", ", report.Categories.Select(c => $"{c.Category}({c.Count})")));

        return sb.ToString().TrimEnd();
    }
}
```

- [ ] **Step 4: 통과 확인 + 커밋**

Run: `dotnet test tests/Sentinel.Tests --filter FullyQualifiedName~MailDigestTests`
Expected: 2 tests PASS.

```bash
git add src/Sentinel.Modules.Mail tests/Sentinel.Tests
git commit -m "feat(mail): add MailDigest plain-text formatter (pure)"
```

---

## Task 4.2: NotificationTrigger 옵션 + MailAnalyzeCapability 확장

**Files:**
- Modify: `src/Sentinel.Modules.Mail/MailModuleOptions.cs` (+`NotificationTrigger`)
- Create: `src/Sentinel.Modules.Mail/NotificationTrigger.cs`
- Modify: `src/Sentinel.Modules.Mail/MailAnalyzeCapability.cs` (notify 파라미터·이력·알림)
- Test: `tests/Sentinel.Tests/Mail/MailAnalyzeCapabilityNotifyTests.cs`
- Create (test helpers): `tests/Sentinel.Tests/Fakes/InMemorySenderHistoryStore.cs`, `tests/Sentinel.Tests/Fakes/RecordingNotifier.cs`

**Interfaces:**
- Consumes: `ISenderHistoryStore`, `INotifier`, `NotificationMessage` (Abstractions), `MailAnalyzer`, `MailDigest`, `MailReport`
- Produces:
  - `enum NotificationTrigger { Always, OnNewSenders }`; `MailModuleOptions.NotificationTrigger`(기본 `Always`)
  - `MailAnalyzeCapability` — 입력 스키마 `notify`(bool), 이력 기반 knownSenders, 실행 후 이력 기록(best-effort), notify&트리거 충족 시 `INotifier.SendAsync`(best-effort). `ISenderHistoryStore`/`INotifier`는 `ctx.Services`에서 조회.

- [ ] **Step 1: 테스트 헬퍼 작성**

```csharp
// tests/Sentinel.Tests/Fakes/InMemorySenderHistoryStore.cs
using System.Collections.Concurrent;
using Sentinel.Abstractions;
namespace Sentinel.Tests.Fakes;

public sealed class InMemorySenderHistoryStore : ISenderHistoryStore
{
    public ConcurrentDictionary<string, DateTimeOffset> Seen { get; } = new(StringComparer.OrdinalIgnoreCase);
    public Task<IReadOnlyCollection<string>> GetKnownAsync(CancellationToken ct = default)
        => Task.FromResult<IReadOnlyCollection<string>>(Seen.Keys.ToList());
    public Task RecordAsync(IEnumerable<string> addresses, DateTimeOffset now, CancellationToken ct = default)
    {
        foreach (var a in addresses.Where(a => !string.IsNullOrWhiteSpace(a)).Select(a => a.ToLowerInvariant()))
            Seen.TryAdd(a, now);
        return Task.CompletedTask;
    }
}
```

```csharp
// tests/Sentinel.Tests/Fakes/RecordingNotifier.cs
using System.Collections.Concurrent;
using Sentinel.Abstractions;
namespace Sentinel.Tests.Fakes;

public sealed class RecordingNotifier : INotifier
{
    public ConcurrentQueue<string> Sent { get; } = new();
    public bool Throw { get; set; }
    public Task SendAsync(NotificationMessage message, CancellationToken ct = default)
    {
        if (Throw) throw new InvalidOperationException("notify failed");
        Sent.Enqueue(message.Text);
        return Task.CompletedTask;
    }
}
```

- [ ] **Step 2: 실패 테스트 작성**

```csharp
// tests/Sentinel.Tests/Mail/MailAnalyzeCapabilityNotifyTests.cs
using System.Text.Json;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging.Abstractions;
using Microsoft.Extensions.Options;
using Sentinel.Abstractions;
using Sentinel.Modules.Mail;
using Sentinel.Tests.Fakes;
using Xunit;

namespace Sentinel.Tests.Mail;

public class MailAnalyzeCapabilityNotifyTests
{
    private static (MailAnalyzeCapability cap, CapabilityContext ctx, RecordingNotifier notifier, InMemorySenderHistoryStore history)
        Build(NotificationTrigger trigger, IReadOnlyList<MailHeader> headers)
    {
        var notifier = new RecordingNotifier();
        var history = new InMemorySenderHistoryStore();
        var store = new InMemoryReportStore();
        var sp = new ServiceCollection()
            .AddSingleton<IReportStore>(store)
            .AddSingleton<ISenderHistoryStore>(history)
            .AddSingleton<INotifier>(notifier)
            .BuildServiceProvider();
        var ctx = new CapabilityContext { Logger = NullLogger.Instance, Services = sp };
        var opts = Options.Create(new MailModuleOptions { NotificationTrigger = trigger });
        var cap = new MailAnalyzeCapability(new FakeMailSource(headers), opts);
        return (cap, ctx, notifier, history);
    }

    private static JsonElement Input(bool notify) => JsonSerializer.SerializeToElement(new { topN = 10, notify });

    private static readonly MailHeader[] Headers =
    {
        MailHeader.FromAddress("a@x.com", "weekly newsletter", DateTimeOffset.UtcNow),
        MailHeader.FromAddress("b@y.com", "hi", DateTimeOffset.UtcNow),
    };

    [Fact]
    public async Task Notify_false_does_not_call_notifier()
    {
        var (cap, ctx, notifier, _) = Build(NotificationTrigger.Always, Headers);
        await cap.ExecuteAsync(ctx, Input(notify: false), default);
        Assert.Empty(notifier.Sent);
    }

    [Fact]
    public async Task Notify_true_always_sends_and_records_history()
    {
        var (cap, ctx, notifier, history) = Build(NotificationTrigger.Always, Headers);
        await cap.ExecuteAsync(ctx, Input(notify: true), default);
        Assert.Single(notifier.Sent);
        Assert.Contains("a@x.com", history.Seen.Keys);
        Assert.Contains("b@y.com", history.Seen.Keys);
    }

    [Fact]
    public async Task OnNewSenders_skips_when_no_new_senders()
    {
        var (cap, ctx, notifier, history) = Build(NotificationTrigger.OnNewSenders, Headers);
        // 이력에 이미 두 발신자가 있으면 신규 없음 → 미전송
        await history.RecordAsync(new[] { "a@x.com", "b@y.com" }, DateTimeOffset.UtcNow);
        await cap.ExecuteAsync(ctx, Input(notify: true), default);
        Assert.Empty(notifier.Sent);
    }

    [Fact]
    public async Task OnNewSenders_sends_when_new_present()
    {
        var (cap, ctx, notifier, _) = Build(NotificationTrigger.OnNewSenders, Headers);
        await cap.ExecuteAsync(ctx, Input(notify: true), default);   // 이력 비어있음 → 둘 다 신규
        Assert.Single(notifier.Sent);
    }

    [Fact]
    public async Task Notifier_failure_does_not_fail_run()
    {
        var (cap, ctx, notifier, _) = Build(NotificationTrigger.Always, Headers);
        notifier.Throw = true;
        var result = await cap.ExecuteAsync(ctx, Input(notify: true), default);
        Assert.Equal(CapabilityStatus.Succeeded, result.Status);   // best-effort
    }
}
```

- [ ] **Step 3: 실패 확인**

Run: `dotnet test tests/Sentinel.Tests --filter FullyQualifiedName~MailAnalyzeCapabilityNotifyTests`
Expected: 컴파일 실패(NotificationTrigger·notify 미구현).

- [ ] **Step 4: 구현 — 옵션 + enum**

```csharp
// src/Sentinel.Modules.Mail/NotificationTrigger.cs
namespace Sentinel.Modules.Mail;

/// <summary>notify:true 실행에서 실제로 알림을 보낼 조건.</summary>
public enum NotificationTrigger { Always, OnNewSenders }
```

`MailModuleOptions.cs`의 `MailModuleOptions` 클래스에 프로퍼티 추가(기존 프로퍼티 옆):

```csharp
    public NotificationTrigger NotificationTrigger { get; set; } = NotificationTrigger.Always;
```

- [ ] **Step 5: 구현 — capability 확장**

`MailAnalyzeCapability.cs`를 수정한다. (1) 입력 스키마에 `notify` 추가, (2) 이력 로드→분석, (3) 이력 기록, (4) 알림. 파일 상단에 `using Microsoft.Extensions.Logging;` 추가.

InputSchema를 다음으로 교체:

```csharp
    public CapabilityDescriptor Descriptor { get; } = new(
        Id: "mail.analyze",
        Name: "메일 분석",
        Description: "IMAP 메일함 헤더를 분석해 발신자/도메인·주제/키워드 통계 리포트를 생성한다.",
        InputSchema: SchemaBuilder.Object(
            ("since", "string", false, "시작일 ISO-8601 (미지정 시 기본 조회기간)"),
            ("until", "string", false, "종료일 ISO-8601 (미지정 시 현재)"),
            ("topN", "integer", false, "상위 N 개수"),
            ("notify", "boolean", false, "true면 다이제스트를 알림 채널로 전송(스케줄용)")));
```

`ExecuteAsync` 본문을 다음으로 교체(슬라이스 1의 분석/저장 흐름 + 이력/알림 추가):

```csharp
    public async Task<CapabilityResult> ExecuteAsync(CapabilityContext ctx, JsonElement input, CancellationToken ct)
    {
        var now = DateTimeOffset.UtcNow;
        var until = TryDate(input, "until") ?? now;
        var since = TryDate(input, "since") ?? now.AddDays(-_o.DefaultLookbackDays);
        var topN = TryInt(input, "topN") ?? _o.DefaultTopN;

        var headers = await mailSource.FetchHeadersAsync(since, until, ct);
        var rules = _o.Rules.Count == 0 ? null
            : _o.Rules.Select(r => new KeywordRule(r.Category, r.Keywords)).ToList();

        var historyStore = ctx.Services.GetService(typeof(ISenderHistoryStore)) as ISenderHistoryStore;
        IReadOnlyCollection<string>? known = historyStore is null ? null : await historyStore.GetKnownAsync(ct);

        var report = MailAnalyzer.Analyze(headers, topN, knownSenders: known, rules: rules);

        var payload = JsonSerializer.SerializeToElement(new
        {
            total = report.Total,
            topSenders = report.TopSenders,
            topDomains = report.TopDomains,
            newSenders = report.NewSenders,
            topKeywords = report.TopKeywords,
            categories = report.Categories,
            range = new { since, until },
        });

        var store = ctx.Services.GetService(typeof(IReportStore)) as IReportStore
                    ?? throw new InvalidOperationException("IReportStore not registered");
        var reportId = $"mail-{now:yyyyMMddTHHmmssfff}-{Guid.NewGuid():N}";
        await store.SaveAsync(reportId, Descriptor.Id, payload.GetRawText(), now, ct);

        // 이력 기록 (best-effort)
        if (historyStore is not null)
        {
            try
            {
                var senders = headers.Where(h => h.SenderAddress is not null).Select(h => h.SenderAddress!);
                await historyStore.RecordAsync(senders, now, ct);
            }
            catch (Exception ex) { ctx.Logger.LogWarning(ex, "Failed to record sender history"); }
        }

        // 알림 (best-effort) — 수동 실행은 notify 미지정 → 전송 안 함
        var notify = TryBool(input, "notify") ?? false;
        if (notify)
        {
            var shouldSend = _o.NotificationTrigger == NotificationTrigger.Always
                || (_o.NotificationTrigger == NotificationTrigger.OnNewSenders && report.NewSenders.Count > 0);
            if (shouldSend && ctx.Services.GetService(typeof(INotifier)) is INotifier notifier)
            {
                try
                {
                    var text = MailDigest.Format(report, since, until);
                    await notifier.SendAsync(new NotificationMessage(text), ct);
                }
                catch (Exception ex) { ctx.Logger.LogWarning(ex, "Failed to send notification"); }
            }
        }

        return CapabilityResult.Ok(payload, reportId);
    }

    private static bool? TryBool(JsonElement input, string name)
        => input.ValueKind == JsonValueKind.Object
           && input.TryGetProperty(name, out var v)
           && (v.ValueKind == JsonValueKind.True || v.ValueKind == JsonValueKind.False)
           ? v.GetBoolean() : null;
```

> `TryDate`/`TryInt`는 슬라이스 1에서 이미 존재. `TryBool`만 추가. `using Microsoft.Extensions.Logging;`가 파일 상단에 있어야 `ctx.Logger.LogWarning`이 컴파일됨.

- [ ] **Step 6: 통과 확인 + 커밋**

Run: `dotnet test tests/Sentinel.Tests --filter FullyQualifiedName~MailAnalyzeCapabilityNotifyTests`
Expected: 5 tests PASS. 기존 `MailAnalyzeCapabilityTests`도 통과(회귀). `dotnet build Sentinel.slnx -warnaserror` 0/0.

```bash
git add src/Sentinel.Modules.Mail tests/Sentinel.Tests
git commit -m "feat(mail): notify param + history-backed new-senders + best-effort digest notification"
```

---

# Phase 5 — Host 배선 (`Sentinel.Host`)

## Task 5.1: DI 배선 + Schedules 바인딩 + appsettings

**Files:**
- Create: `src/Sentinel.Host/Composition/ScheduleConfig.cs`
- Modify: `src/Sentinel.Host/Composition/SentinelPlatformExtensions.cs`
- Modify: `src/Sentinel.Host/appsettings.json`

**Interfaces:**
- Consumes: `ISenderHistoryStore`/`EfSenderHistoryStore`, `AddNotifications`, `ScheduledJob`, `IReadOnlyList<ScheduledJob>`
- Produces: 이력/알림 서비스 등록, `Schedules` config → `IReadOnlyList<ScheduledJob>` 바인딩(빈 등록 대체).

- [ ] **Step 0: Host → Notifications 프로젝트 참조 추가**

Host가 `AddNotifications`(Modules.Notifications의 확장)를 호출하려면 프로젝트 참조가 필요하다:

```bash
dotnet add src/Sentinel.Host reference src/Sentinel.Modules.Notifications
```

(`ISenderHistoryStore`는 Abstractions, `EfSenderHistoryStore`는 Infrastructure로 이미 참조됨 — 추가 참조 불필요.)

- [ ] **Step 1: ScheduleConfig 작성**

```csharp
// src/Sentinel.Host/Composition/ScheduleConfig.cs
namespace Sentinel.Host.Composition;

/// <summary>appsettings "Schedules" 항목. Input은 capability 입력 JSON 문자열.</summary>
public sealed class ScheduleConfig
{
    public string CapabilityId { get; set; } = "";
    public string Cron { get; set; } = "";
    public string Input { get; set; } = "{}";
}
```

- [ ] **Step 2: DI 배선 수정**

`SentinelPlatformExtensions.cs`의 `AddSentinelPlatform` 안에서:
- 파일 상단 usings에 `using System.Text.Json;`, `using Sentinel.Modules.Notifications;` 추가.
- 기존 `services.AddSingleton<IReportStore, EfReportStore>();` 아래에 이력 저장소 추가:

```csharp
        services.AddSingleton<ISenderHistoryStore, EfSenderHistoryStore>();
```

- 기존 mail 모듈 등록(`services.AddMailModule(config);`) 아래에 알림 등록:

```csharp
        services.AddNotifications(config);
```

- 기존 스케줄 등록 라인 `services.AddSingleton<IReadOnlyList<ScheduledJob>>(_ => Array.Empty<ScheduledJob>());`를 **다음으로 교체**:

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

> `GetSection(...).Get<List<ScheduleConfig>>()`는 `Microsoft.Extensions.Configuration.Binder`(Host의 공유 프레임워크에 포함) 사용. `doc.RootElement.Clone()`으로 JsonDocument 수명과 분리.

- [ ] **Step 3: appsettings.json 갱신**

`src/Sentinel.Host/appsettings.json`의 `MailModule` 섹션에 `NotificationTrigger` 추가, 최상위에 빈 `Schedules` 추가. (Telegram 자격증명은 넣지 않음 — user-secrets.) 예:

```jsonc
{
  "Logging": { "LogLevel": { "Default": "Information", "Microsoft.AspNetCore": "Warning" } },
  "AllowedHosts": "*",
  "MailModule": {
    "DefaultTopN": 20,
    "DefaultLookbackDays": 30,
    "NotificationTrigger": "Always",
    "Rules": [
      { "Category": "뉴스레터", "Keywords": ["newsletter", "뉴스레터", "weekly", "digest"] },
      { "Category": "영수증",   "Keywords": ["receipt", "영수증", "invoice", "결제"] },
      { "Category": "알림",     "Keywords": ["alert", "알림", "notification", "notice"] }
    ]
  },
  "Schedules": []
  // 예시(활성화하려면): { "CapabilityId": "mail.analyze", "Cron": "0 8 * * *", "Input": "{\"topN\":20,\"notify\":true}" }
  // Telegram/Imap 자격증명은 user-secrets로 (README 참조)
}
```

- [ ] **Step 4: 기동 스모크 확인**

Run: Host 기동 후 `/health`·`/api/capabilities` 확인, 기동 로그에 마이그레이션(AddSenderHistory 포함) 적용·예외 없음 확인, 종료.
예: `dotnet run --project src/Sentinel.Host --urls http://localhost:5081 &` … `curl -s http://localhost:5081/health` → `{"status":"ok"}` … 프로세스 종료.
Expected: 기동 성공(DI 그래프 해석 OK — 새 이력/알림/스케줄 등록 포함), SeenSenders 테이블 생성. `dotnet build Sentinel.slnx -warnaserror` 0/0, 전체 `dotnet test tests/Sentinel.Tests` 통과.

- [ ] **Step 5: 커밋**

```bash
git add src/Sentinel.Host
git commit -m "feat(host): wire sender-history + notifications + config-bound schedules"
```

---

# Phase 6 — 통합 테스트

## Task 6.1: 크로스-런 + notify 통합 테스트 (WebApplicationFactory)

**Files:**
- Create: `tests/Sentinel.Tests/Integration/MailNotifyFactory.cs`
- Create: `tests/Sentinel.Tests/Integration/CrossRunNotifyTests.cs`

**Interfaces:**
- Consumes: `WebApplicationFactory<Program>`, 가짜 `IMailSource`·`INotifier`, 실 `EfSenderHistoryStore`(임시 DB), `MailModuleOptions.NotificationTrigger`
- Produces: 실 파이프라인으로 1회차→2회차 실행, 크로스-런 신규 발신자 소멸 + 트리거 동작 검증.

> 슬라이스 1의 `SentinelWebFactory`(IMailSource·DbContextFactory 오버라이드) 패턴을 따르되, `INotifier`를 기록용 가짜로 오버라이드하고 `NotificationTrigger=OnNewSenders`로 설정한다. 같은 팩토리 인스턴스(=같은 임시 DB)로 두 번 실행해야 이력이 유지된다.

- [ ] **Step 1: 팩토리 작성**

```csharp
// tests/Sentinel.Tests/Integration/MailNotifyFactory.cs
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Sentinel.Abstractions;
using Sentinel.Infrastructure.Persistence;
using Sentinel.Modules.Mail;
using Sentinel.Tests.Fakes;

namespace Sentinel.Tests.Integration;

public sealed class MailNotifyFactory : WebApplicationFactory<Program>
{
    private readonly string _dbFile = Path.Combine(Path.GetTempPath(), $"sentinel-xrun-{Guid.NewGuid():N}.db");
    public RecordingNotifier Notifier { get; } = new();
    public IReadOnlyList<MailHeader> Headers { get; set; } = new[]
    {
        MailHeader.FromAddress("a@x.com", "weekly newsletter", DateTimeOffset.UtcNow),
        MailHeader.FromAddress("b@y.com", "hi", DateTimeOffset.UtcNow),
    };

    protected override void ConfigureWebHost(IWebHostBuilder builder)
    {
        builder.UseEnvironment("Development");
        builder.ConfigureTestServices(services =>
        {
            services.RemoveAll<IMailSource>();
            services.AddSingleton<IMailSource>(new FakeMailSource(Headers));

            services.RemoveAll<INotifier>();
            services.AddSingleton<INotifier>(Notifier);

            services.RemoveAll(typeof(IDbContextFactory<SentinelDbContext>));
            services.AddDbContextFactory<SentinelDbContext>(o => o.UseSqlite($"Data Source={_dbFile};Pooling=False"));

            services.Configure<MailModuleOptions>(o => o.NotificationTrigger = NotificationTrigger.OnNewSenders);
        });
    }

    protected override void Dispose(bool disposing)
    {
        base.Dispose(disposing);
        if (disposing && File.Exists(_dbFile)) File.Delete(_dbFile);
    }
}
```

> `RemoveAll<INotifier>()`는 Host의 `AddHttpClient<INotifier, TelegramNotifier>()` 등록을 제거하고 기록용 가짜로 대체.

- [ ] **Step 2: 실패 테스트 작성**

```csharp
// tests/Sentinel.Tests/Integration/CrossRunNotifyTests.cs
using System.Net.Http.Json;
using System.Text.Json;
using Xunit;

namespace Sentinel.Tests.Integration;

public class CrossRunNotifyTests : IClassFixture<MailNotifyFactory>
{
    private readonly MailNotifyFactory _factory;
    public CrossRunNotifyTests(MailNotifyFactory factory) => _factory = factory;

    [Fact]
    public async Task Second_run_has_no_new_senders_and_skips_notify_under_on_new_senders()
    {
        var client = _factory.CreateClient();

        // 1회차: 두 발신자 모두 신규 → 알림 1회
        var r1 = await client.PostAsJsonAsync("/api/capabilities/mail.analyze/run", new { topN = 10, notify = true });
        r1.EnsureSuccessStatusCode();
        var run1 = await r1.Content.ReadFromJsonAsync<JsonElement>();
        var report1 = await client.GetFromJsonAsync<JsonElement>($"/api/reports/{run1.GetProperty("reportId").GetString()}");
        Assert.Equal(2, report1.GetProperty("newSenders").GetArrayLength());
        Assert.Single(_factory.Notifier.Sent);

        // 2회차: 같은 발신자 → 크로스-런 이력으로 신규 0 → OnNewSenders 트리거로 알림 미발송
        var r2 = await client.PostAsJsonAsync("/api/capabilities/mail.analyze/run", new { topN = 10, notify = true });
        r2.EnsureSuccessStatusCode();
        var run2 = await r2.Content.ReadFromJsonAsync<JsonElement>();
        var report2 = await client.GetFromJsonAsync<JsonElement>($"/api/reports/{run2.GetProperty("reportId").GetString()}");
        Assert.Equal(0, report2.GetProperty("newSenders").GetArrayLength());   // 핵심: 크로스-런
        Assert.Single(_factory.Notifier.Sent);                                  // 여전히 1회(2회차 미발송)
    }
}
```

- [ ] **Step 3: 실패 확인**

Run: `dotnet test tests/Sentinel.Tests --filter FullyQualifiedName~CrossRunNotifyTests`
Expected: 컴파일 실패 또는(구현 전) 어서션 실패.

- [ ] **Step 4: 통과 확인**

Run: `dotnet test tests/Sentinel.Tests --filter FullyQualifiedName~CrossRunNotifyTests`
Expected: PASS. 전체 `dotnet test tests/Sentinel.Tests`도 통과.

- [ ] **Step 5: 커밋**

```bash
git add tests/Sentinel.Tests
git commit -m "test(integration): cross-run new-sender history + OnNewSenders notify gating"
```

---

# Phase 7 — 문서

## Task 7.1: 문서 최신화 (CLAUDE.md · README · 스펙/PROGRESS)

**Files:**
- Modify: `CLAUDE.md`, `README.md`
- Modify: `docs/superpowers/specs/2026-07-08-sentinel-slice2-design.md` (상태 → 구현 완료)
- Modify: `docs/superpowers/PROGRESS.md`

**Interfaces:**
- Consumes: 완성된 슬라이스 2 코드
- Produces: 최신 문서.

- [ ] **Step 1: CLAUDE.md 갱신**
  - 프로젝트 구조에 `Sentinel.Modules.Notifications` 추가.
  - Architecture에 새 심(`INotifier`, `ISenderHistoryStore`), 스케줄 config 바인딩, mail `notify` 파라미터·이력·알림 흐름 반영.
  - Gotchas 추가: 알림은 best-effort(전송 실패가 run 실패 아님); 다이제스트는 평문(parse_mode 미사용); Telegram 자격증명은 user-secrets; `Schedules` Input은 JSON 문자열; `newSenders`는 이제 크로스-런 이력 기반(SeenSenders)로 진짜 첫 등장.
  - 테스트 수 갱신(실제 수치로).

- [ ] **Step 2: README.md 갱신**
  - 설정: `dotnet user-secrets set "Telegram:BotToken" ...` / `"Telegram:ChatId" ...` (봇 생성·chat id 확인 절차 간단 안내).
  - `Schedules` 예시(매일 08:00 `mail.analyze` notify) + `MailModule:NotificationTrigger`(Always/OnNewSenders) 설명.
  - 알림 채널 확장(INotifier) 한 줄.

- [ ] **Step 3: 스펙/PROGRESS 동기화**
  - 슬라이스 2 스펙 상태를 "구현 완료"로.
  - `docs/superpowers/PROGRESS.md`에 슬라이스 2 완료 요약 + 갱신된 백로그.

- [ ] **Step 4: 최종 그린 검증**

Run: `dotnet build Sentinel.slnx -warnaserror && dotnet test tests/Sentinel.Tests`
Expected: 0 경고, 전체 단위/통합 테스트 PASS. (E2E는 브라우저 환경에서 별도; 슬라이스 2가 E2E 흐름을 깨지 않는지 `dotnet test tests/Sentinel.E2E`로 확인 — 여전히 2/2.)

- [ ] **Step 5: 커밋**

```bash
git add CLAUDE.md README.md docs/
git commit -m "docs: update CLAUDE.md + README + sync spec/PROGRESS (slice 2 complete)"
```

---

## 실행 순서 요약

```
P1: T1.1 → T1.2
P2: T2.1 → T2.2
P3: T3.1
P4: T4.1 → T4.2
P5: T5.1
P6: T6.1
P7: T7.1
```

각 Task는 실패 테스트 → 구현 → 통과 → 커밋의 TDD 리듬을 따른다(스캐폴드/문서/마이그레이션 Task는 산출물 검증 스텝으로 대체).

## 기존 E2E 영향 (참고)
슬라이스 2는 `Sentinel.E2E`를 변경하지 않는다. 대시보드/MCP 흐름은 `notify` 미지정(=false)이라 알림 경로를 타지 않으며, `ISenderHistoryStore`/`INotifier`는 Host DI에 등록되어 정상 해석된다(KestrelWebFactory의 임시 DB에 AddSenderHistory 마이그레이션이 적용됨). T7.1에서 `dotnet test tests/Sentinel.E2E`가 여전히 2/2인지 확인한다.
