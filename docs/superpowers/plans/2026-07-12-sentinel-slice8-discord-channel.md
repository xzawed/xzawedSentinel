# 슬라이스 8 (Discord 알림 채널) 구현 계획 — INotifier 재사용 + 팬아웃

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Discord 웹훅 `INotifier` 구현을 추가하고, `mail.analyze` 다이제스트를 설정된 모든 채널로 팬아웃 전송한다.

**Architecture:** `Sentinel.Modules.Notifications`에 `DiscordNotifier`(typed HttpClient)를 추가하고 Telegram과 함께 `INotifier`로 등록. `MailAnalyzeCapability`가 `GetServices<INotifier>`로 모든 채널에 채널별-best-effort 전송. 각 notifier는 미설정 시 no-op.

**Tech Stack:** .NET 10, `IHttpClientFactory` typed client, System.Text.Json, xUnit.

## Global Constraints

- Central Package Management: 인라인 `Version=` 금지, **신규 패키지 금지**.
- 경고는 오류: `dotnet build Sentinel.slnx -warnaserror` 0/0.
- .NET 10, Nullable enable.
- 모듈 격리: `DiscordNotifier`는 `Sentinel.Abstractions`에만 의존(`INotifier`/`NotificationMessage`). `INotifier`/`NotificationMessage`/`MailDigest` 불변.
- **`RemoveAllLoggers()` 필수** on the Discord `AddHttpClient` — 웹훅 URL 경로에 토큰이 있어 기본 로깅이 유출(Telegram과 동일).
- 신뢰 불가 텍스트 안전: 코드블록 감쌈 + `allowed_mentions:{parse:[]}`(핑 억제), content 2000자 truncate.
- 순서 주의: Discord를 두 번째 `INotifier`로 등록하면 `GetService<INotifier>`(단일)는 **마지막(Discord)**을 반환하므로, DI 등록과 capability의 `GetServices` 팬아웃 전환은 **같은 Task(T2)**에서 함께 한다(전환 중 Telegram 유실 방지).

---

## 파일 구조
- `src/Sentinel.Modules.Notifications/DiscordOptions.cs` (신규)
- `src/Sentinel.Modules.Notifications/DiscordNotifier.cs` (신규)
- `src/Sentinel.Modules.Notifications/NotificationsServiceCollectionExtensions.cs` (수정 — T2)
- `src/Sentinel.Modules.Mail/MailAnalyzeCapability.cs` (수정 — T2, 팬아웃)
- `tests/Sentinel.Tests/Notifications/DiscordNotifierTests.cs` (신규 — T1)
- `tests/Sentinel.Tests/Mail/MailAnalyzeCapabilityFanoutTests.cs` (신규 — T2)

---

## Task 1: `DiscordNotifier` + 옵션 + 단위 테스트 (미배선)

**Files:**
- Create: `src/Sentinel.Modules.Notifications/DiscordOptions.cs`, `src/Sentinel.Modules.Notifications/DiscordNotifier.cs`
- Test: `tests/Sentinel.Tests/Notifications/DiscordNotifierTests.cs`

**Interfaces:**
- Produces: `DiscordOptions { const string SectionName="Discord"; string WebhookUrl }`; `DiscordNotifier(HttpClient, IOptions<DiscordOptions>, ILogger<DiscordNotifier>) : INotifier`. (아직 DI 미등록 — capability 무변경, 회귀 없음.)

- [ ] **Step 1: 옵션**

`src/Sentinel.Modules.Notifications/DiscordOptions.cs`:
```csharp
namespace Sentinel.Modules.Notifications;

public sealed class DiscordOptions
{
    public const string SectionName = "Discord";
    public string WebhookUrl { get; set; } = "";   // secrets
}
```

- [ ] **Step 2: 실패 테스트**

`tests/Sentinel.Tests/Notifications/DiscordNotifierTests.cs`:
```csharp
using System.Net;
using Microsoft.Extensions.Logging.Abstractions;
using Microsoft.Extensions.Options;
using Sentinel.Abstractions;
using Sentinel.Modules.Notifications;
using Xunit;

namespace Sentinel.Tests.Notifications;

public class DiscordNotifierTests
{
    private sealed class CapturingHandler : HttpMessageHandler
    {
        public HttpRequestMessage? Request; public string? Body; public int Calls;
        public HttpStatusCode Status = HttpStatusCode.NoContent;   // Discord 웹훅 성공 = 204
        protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken ct)
        {
            Calls++; Request = request;
            Body = request.Content is null ? null : await request.Content.ReadAsStringAsync(ct);
            return new HttpResponseMessage(Status);
        }
    }

    private static DiscordNotifier New(CapturingHandler h, string url = "https://discord.com/api/webhooks/1/tok")
        => new(new HttpClient(h), Options.Create(new DiscordOptions { WebhookUrl = url }),
               NullLogger<DiscordNotifier>.Instance);

    [Fact]
    public async Task Sends_content_and_suppresses_mentions()
    {
        var h = new CapturingHandler();
        await New(h).SendAsync(new NotificationMessage("hello @everyone *hi*"));

        Assert.Equal(1, h.Calls);
        Assert.Equal(HttpMethod.Post, h.Request!.Method);
        Assert.Equal("https://discord.com/api/webhooks/1/tok", h.Request.RequestUri!.ToString());
        Assert.Equal("application/json", h.Request.Content!.Headers.ContentType!.MediaType);
        Assert.Contains("hello @everyone", h.Body);          // 원문 포함
        Assert.Contains("\"parse\":[]", h.Body);              // 멘션 억제
        Assert.Contains("```", h.Body);                       // 코드블록 감쌈
    }

    [Fact]
    public async Task Missing_webhook_is_noop_no_http_call()
    {
        var h = new CapturingHandler();
        await New(h, url: "").SendAsync(new NotificationMessage("x"));
        Assert.Equal(0, h.Calls);
    }

    [Fact]
    public async Task Non_success_status_throws()
    {
        var h = new CapturingHandler { Status = HttpStatusCode.BadRequest };
        await Assert.ThrowsAsync<HttpRequestException>(
            () => New(h).SendAsync(new NotificationMessage("x")));
    }

    [Fact]
    public async Task Content_is_truncated_to_2000()
    {
        var h = new CapturingHandler();
        await New(h).SendAsync(new NotificationMessage(new string('a', 5000)));
        // body는 JSON이므로 content 필드만 검사: 2000자 이하
        using var doc = System.Text.Json.JsonDocument.Parse(h.Body!);
        var content = doc.RootElement.GetProperty("content").GetString()!;
        Assert.True(content.Length <= 2000, $"content length {content.Length} > 2000");
    }
}
```

- [ ] **Step 3: 실패 확인**

Run: `dotnet test tests/Sentinel.Tests --filter FullyQualifiedName~DiscordNotifierTests`
Expected: FAIL — `DiscordNotifier`/`DiscordOptions` 미정의(컴파일 오류).

- [ ] **Step 4: 구현**

`src/Sentinel.Modules.Notifications/DiscordNotifier.cs`:
```csharp
using System.Text;
using System.Text.Json;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;
using Sentinel.Abstractions;
namespace Sentinel.Modules.Notifications;

/// <summary>Discord 웹훅 INotifier. 플레인 content(코드블록)로 전송, 멘션 억제. TelegramNotifier와 동형.</summary>
public sealed class DiscordNotifier(HttpClient http, IOptions<DiscordOptions> options,
                                    ILogger<DiscordNotifier> logger) : INotifier
{
    private const int MaxContent = 2000;
    private readonly DiscordOptions _o = options.Value;

    public async Task SendAsync(NotificationMessage message, CancellationToken ct = default)
    {
        if (string.IsNullOrWhiteSpace(_o.WebhookUrl))
        {
            logger.LogWarning("Discord is not configured (WebhookUrl missing); skipping notification.");
            return;
        }
        // 신뢰 불가 텍스트 → 코드블록으로 마크다운 무력화 + 멘션 억제. 코드펜스 포함 2000자 truncate.
        var fenced = "```\n" + message.Text + "\n```";
        var content = fenced.Length > MaxContent ? fenced[..MaxContent] : fenced;
        var body = JsonSerializer.Serialize(new
        {
            content,
            allowed_mentions = new { parse = Array.Empty<string>() },
        });
        using var payload = new StringContent(body, Encoding.UTF8, "application/json");
        using var resp = await http.PostAsync(_o.WebhookUrl, payload, ct);
        resp.EnsureSuccessStatusCode();
    }
}
```

- [ ] **Step 5: 통과 + 커밋**

Run: `dotnet test tests/Sentinel.Tests --filter FullyQualifiedName~DiscordNotifierTests` → PASS(4). 전체 `dotnet test tests/Sentinel.Tests` 통과, `dotnet build Sentinel.slnx -warnaserror` 0/0.
```bash
git add src/Sentinel.Modules.Notifications tests/Sentinel.Tests
git commit -m "feat(notifications): Discord webhook INotifier (code-block content, mentions suppressed)"
```

---

## Task 2: DI 등록 + capability 팬아웃

**Files:**
- Modify: `src/Sentinel.Modules.Notifications/NotificationsServiceCollectionExtensions.cs`, `src/Sentinel.Modules.Mail/MailAnalyzeCapability.cs`
- Test: `tests/Sentinel.Tests/Mail/MailAnalyzeCapabilityFanoutTests.cs`

**Interfaces:**
- Consumes: T1의 `DiscordNotifier`/`DiscordOptions`, 기존 `INotifier`/`MailDigest`.
- Produces: Discord가 두 번째 `INotifier`로 등록; `MailAnalyzeCapability`가 모든 `INotifier`에 팬아웃(채널별 best-effort).

- [ ] **Step 1: 실패 테스트 (팬아웃)**

`tests/Sentinel.Tests/Mail/MailAnalyzeCapabilityFanoutTests.cs`:
```csharp
using System.Text.Json;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging.Abstractions;
using Microsoft.Extensions.Options;
using Sentinel.Abstractions;
using Sentinel.Modules.Mail;
using Sentinel.Tests.Fakes;
using Xunit;

namespace Sentinel.Tests.Mail;

public class MailAnalyzeCapabilityFanoutTests
{
    private sealed class RecordingNotifier : INotifier
    {
        public int Calls;
        public Task SendAsync(NotificationMessage message, CancellationToken ct = default)
        { Calls++; return Task.CompletedTask; }
    }

    private sealed class ThrowingNotifier : INotifier
    {
        public int Calls;
        public Task SendAsync(NotificationMessage message, CancellationToken ct = default)
        { Calls++; throw new InvalidOperationException("boom"); }
    }

    private static CapabilityContext Ctx(params INotifier[] notifiers)
    {
        var services = new ServiceCollection();
        foreach (var n in notifiers) services.AddSingleton(n);
        services.AddSingleton<IReportStore>(new InMemoryReportStore());
        return new CapabilityContext { Logger = NullLogger.Instance, Services = services.BuildServiceProvider() };
    }

    [Fact]
    public async Task Fans_out_to_all_notifiers_and_one_failure_does_not_stop_others_or_the_run()
    {
        var ok = new RecordingNotifier();
        var bad = new ThrowingNotifier();
        var cap = new MailAnalyzeCapability(
            new FakeMailSource(new[] { MailHeader.FromAddress("a@x.com", "hi", DateTimeOffset.UtcNow) }),
            Options.Create(new MailModuleOptions { NotificationTrigger = NotificationTrigger.Always }));

        var input = JsonSerializer.SerializeToElement(new { topN = 10, notify = true });
        var result = await cap.ExecuteAsync(Ctx(bad, ok), input, default);

        Assert.Equal(CapabilityStatus.Succeeded, result.Status);  // 채널 실패가 잡을 죽이지 않음
        Assert.Equal(1, ok.Calls);          // 정상 채널은 여전히 수신
        Assert.Equal(1, bad.Calls);         // 던진 채널도 호출됨
    }
}
```
> 확인된 시그니처: `CapabilityContext`는 object-initializer(`{ Logger = NullLogger.Instance, Services = sp }`, required init 프로퍼티) — 생성자 아님. `CapabilityResult.Status`(`CapabilityStatus.Succeeded`) — `Success` 불리언 없음. `InMemoryReportStore`(Fakes)·`FakeMailSource`·`MailHeader.FromAddress`·`MailModuleOptions.NotificationTrigger`·`NotificationTrigger.Always`는 기존 `MailAnalyzeCapabilityNotifyTests` 패턴대로. `using Sentinel.Abstractions;` 필요(CapabilityStatus).

- [ ] **Step 2: 실패 확인**

Run: `dotnet test tests/Sentinel.Tests --filter FullyQualifiedName~MailAnalyzeCapabilityFanoutTests`
Expected: FAIL — 현재 `GetService`(단일)는 하나의 notifier만 호출 → `bad`만(또는 `ok`만) 호출돼 어서션 실패. (실제 실패 양상 기록.)

- [ ] **Step 3: DI 등록 (Discord)**

`NotificationsServiceCollectionExtensions.AddNotifications`에 추가:
```csharp
        services.Configure<DiscordOptions>(config.GetSection(DiscordOptions.SectionName));
        services.AddHttpClient<INotifier, DiscordNotifier>().RemoveAllLoggers();
```

- [ ] **Step 4: capability 팬아웃**

`MailAnalyzeCapability.ExecuteAsync`의 notify 블록을 교체:
```csharp
        var notify = TryBool(input, "notify") ?? false;
        if (notify)
        {
            var shouldSend = _o.NotificationTrigger == NotificationTrigger.Always
                || (_o.NotificationTrigger == NotificationTrigger.OnNewSenders && report.NewSenders.Count > 0);
            if (shouldSend)
            {
                var msg = new NotificationMessage(MailDigest.Format(report, since, until));
                foreach (var notifier in ctx.Services.GetServices(typeof(INotifier)).OfType<INotifier>())
                {
                    try { await notifier.SendAsync(msg, ct); }
                    catch (Exception ex) { ctx.Logger.LogWarning(ex, "Failed to send notification via {Notifier}.", notifier.GetType().Name); }
                }
            }
        }
```
> `using System.Linq;`는 ImplicitUsings로 커버(별도 using 불필요). `ctx.Services.GetServices`는 `IServiceProvider` 확장(`Microsoft.Extensions.DependencyInjection`) — mail 모듈은 이미 참조하는지 확인; 없으면 `((IEnumerable<object?>)ctx.Services.GetService(typeof(IEnumerable<INotifier>)) ?? Array.Empty<object?>()).OfType<INotifier>()`로 대체(확장 없이). 구현자가 빌드로 확인.

- [ ] **Step 5: 통과 + 커밋**

Run: `dotnet test tests/Sentinel.Tests --filter FullyQualifiedName~MailAnalyzeCapabilityFanoutTests` → PASS. 회귀: `--filter FullyQualifiedName~CrossRunNotifyTests` → PASS(단일 fake로도 동작). 전체 `dotnet test tests/Sentinel.Tests` 통과 + `dotnet build Sentinel.slnx -warnaserror` 0/0.
```bash
git add src/Sentinel.Modules.Notifications src/Sentinel.Modules.Mail tests/Sentinel.Tests
git commit -m "feat(mail): fan out digest to all registered INotifiers (Telegram + Discord)"
```

---

## Task 3: 문서 최신화

**Files:** `CLAUDE.md`, `README.md`, `docs/superpowers/BACKLOG.md`, `docs/superpowers/specs/2026-07-12-sentinel-slice8-discord-channel-design.md`, `docs/superpowers/PROGRESS.md`

- [ ] **Step 1: CLAUDE.md** — Notifications 모듈 설명에 `DiscordNotifier`(웹훅, 코드블록+멘션 억제) 추가; 알림이 **모든 등록 `INotifier`로 팬아웃**(채널별 best-effort)임을 데이터 흐름/아키텍처에 반영; Discord 웹훅 `RemoveAllLoggers` gotcha(토큰이 URL 경로에); secrets에 `Discord:WebhookUrl`; 테스트 수 갱신.
- [ ] **Step 2: README** — Setup에 `dotnet user-secrets set "Discord:WebhookUrl" ...`(Discord 서버 설정 → 통합 → 웹훅 생성 안내 한 줄), "알림은 설정된 모든 채널로 전송" 명시, 테스트 수 갱신.
- [ ] **Step 3: BACKLOG** — P2-2를 부분 완료(Discord ✅; 이메일은 후속)로 표기 또는 "알림 채널: Discord 추가"로 갱신. 요약 갱신.
- [ ] **Step 4: 스펙/PROGRESS** — 슬라이스 8 스펙 상태 → 구현 완료. PROGRESS에 슬라이스 7 병합 표기 + 슬라이스 8 섹션 + Task 표 + 테스트 수 + 재개 블록.
- [ ] **Step 5: 최종 그린** — `dotnet build Sentinel.slnx -warnaserror && dotnet test tests/Sentinel.Tests`, `dotnet test tests/Sentinel.E2E`(2/2 무영향).
- [ ] **Step 6: 커밋**
```bash
git add CLAUDE.md README.md docs/
git commit -m "docs: update CLAUDE.md + README + BACKLOG + sync spec/PROGRESS (slice 8 Discord channel complete)"
```

---

## 실행 순서 요약
```
T1 (DiscordNotifier + 단위 테스트, 미배선) → T2 (DI 등록 + capability 팬아웃) → T3 (문서)
```
T1은 격리된 컴포넌트(회귀 없음), T2가 등록+팬아웃을 함께(단일 GetService 유실 방지). E2E 무영향(알림은 스케줄/notify 경로).
