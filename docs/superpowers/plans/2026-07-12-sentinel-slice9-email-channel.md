# 슬라이스 9 (이메일/SMTP 알림 채널) 구현 계획 — IEmailSender 심 + 팬아웃 재사용

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 세 번째 `INotifier`인 이메일(SMTP) 채널을 추가한다 — `EmailNotifier`를 `INotifier`로 등록하면 슬라이스 8의 팬아웃이 자동 합류(capability 무변경).

**Architecture:** `EmailNotifier : INotifier`는 얇은 `IEmailSender` 심에 의존(테스트 용이). 실제 전송은 `MailKitEmailSender`(MailKit SMTP, 통합 전용). 미설정 시 skip.

**Tech Stack:** .NET 10, MailKit 4.17.0(SMTP), MimeKit, xUnit.

## Global Constraints

- Central Package Management: 인라인 `Version=` 금지. MailKit은 `Directory.Packages.props`에 **이미** 존재(4.17.0) → `Sentinel.Modules.Notifications.csproj`에 `<PackageReference Include="MailKit" />`만 추가(신규 패키지 아님).
- 경고는 오류: `dotnet build Sentinel.slnx -warnaserror` 0/0.
- .NET 10, Nullable enable.
- 모듈 격리: `EmailNotifier`는 `Sentinel.Abstractions` + `IEmailSender`(같은 모듈)에만 의존. MailKit/MimeKit 타입은 `MailKitEmailSender` 밖으로 노출 금지. `INotifier`/`NotificationMessage`/`MailDigest`/`TelegramNotifier`/`DiscordNotifier` 불변. `MailAnalyzeCapability` **무변경**(슬라이스 8 팬아웃 재사용).
- 비밀번호 무로깅.

---

## 파일 구조
- `src/Sentinel.Modules.Notifications/EmailOptions.cs` (신규)
- `src/Sentinel.Modules.Notifications/IEmailSender.cs` (신규)
- `src/Sentinel.Modules.Notifications/EmailNotifier.cs` (신규)
- `src/Sentinel.Modules.Notifications/MailKitEmailSender.cs` (신규 — T2)
- `src/Sentinel.Modules.Notifications/Sentinel.Modules.Notifications.csproj` (수정 — T2, MailKit 참조)
- `src/Sentinel.Modules.Notifications/NotificationsServiceCollectionExtensions.cs` (수정 — T2)
- `tests/Sentinel.Tests/Notifications/EmailNotifierTests.cs` (신규 — T1)

---

## Task 1: `EmailOptions` + `IEmailSender` + `EmailNotifier` + 단위 테스트 (미배선)

**Files:**
- Create: `EmailOptions.cs`, `IEmailSender.cs`, `EmailNotifier.cs`
- Test: `tests/Sentinel.Tests/Notifications/EmailNotifierTests.cs`

**Interfaces:**
- Produces: `EmailOptions {SectionName="Email"; SmtpHost/SmtpPort/SmtpUser/SmtpPassword/From/To}`; `IEmailSender.SendAsync(EmailOptions, string subject, string body, ct)`; `EmailNotifier(IEmailSender, IOptions<EmailOptions>, ILogger<EmailNotifier>) : INotifier`. (아직 DI 미등록 — 팬아웃 무영향, 회귀 없음.)

- [ ] **Step 1: 옵션 + 심 인터페이스**

`EmailOptions.cs`:
```csharp
namespace Sentinel.Modules.Notifications;

public sealed class EmailOptions
{
    public const string SectionName = "Email";
    public string SmtpHost { get; set; } = "";
    public int SmtpPort { get; set; } = 587;
    public string SmtpUser { get; set; } = "";
    public string SmtpPassword { get; set; } = "";   // secrets
    public string From { get; set; } = "";
    public string To { get; set; } = "";
}
```
`IEmailSender.cs`:
```csharp
namespace Sentinel.Modules.Notifications;

/// <summary>SMTP 전송 추상화(테스트 용이). 실제 구현은 MailKit.</summary>
public interface IEmailSender
{
    Task SendAsync(EmailOptions options, string subject, string body, CancellationToken ct = default);
}
```

- [ ] **Step 2: 실패 테스트**

`tests/Sentinel.Tests/Notifications/EmailNotifierTests.cs`:
```csharp
using Microsoft.Extensions.Logging.Abstractions;
using Microsoft.Extensions.Options;
using Sentinel.Abstractions;
using Sentinel.Modules.Notifications;
using Xunit;

namespace Sentinel.Tests.Notifications;

public class EmailNotifierTests
{
    private sealed class RecordingSender : IEmailSender
    {
        public int Calls; public EmailOptions? Options; public string? Subject; public string? Body;
        public Task SendAsync(EmailOptions options, string subject, string body, CancellationToken ct = default)
        { Calls++; Options = options; Subject = subject; Body = body; return Task.CompletedTask; }
    }

    private static EmailNotifier New(RecordingSender s, EmailOptions o)
        => new(s, Options.Create(o), NullLogger<EmailNotifier>.Instance);

    private static EmailOptions Configured() => new()
    { SmtpHost = "smtp.example.com", From = "a@example.com", To = "b@example.com" };

    [Fact]
    public async Task Sends_with_subject_from_first_line_and_full_body()
    {
        var s = new RecordingSender();
        await New(s, Configured()).SendAsync(new NotificationMessage("📬 메일 리포트 (2026)\n총 5통\n상세…"));

        Assert.Equal(1, s.Calls);
        Assert.Equal("📬 메일 리포트 (2026)", s.Subject);          // 제목 = 첫 줄
        Assert.Contains("총 5통", s.Body);                          // 본문 = 전체
        Assert.Equal("b@example.com", s.Options!.To);
    }

    [Theory]
    [InlineData("", "a@x.com", "b@x.com")]   // host 공백
    [InlineData("smtp", "", "b@x.com")]      // from 공백
    [InlineData("smtp", "a@x.com", "")]      // to 공백
    public async Task Missing_config_is_noop(string host, string from, string to)
    {
        var s = new RecordingSender();
        await New(s, new EmailOptions { SmtpHost = host, From = from, To = to }).SendAsync(new NotificationMessage("x"));
        Assert.Equal(0, s.Calls);
    }

    [Fact]
    public async Task Empty_first_line_uses_default_subject()
    {
        var s = new RecordingSender();
        await New(s, Configured()).SendAsync(new NotificationMessage("   \n본문"));
        Assert.Equal("Sentinel 알림", s.Subject);
    }
}
```

- [ ] **Step 3: 실패 확인**

Run: `dotnet test tests/Sentinel.Tests --filter FullyQualifiedName~EmailNotifierTests`
Expected: FAIL — `EmailNotifier`/`IEmailSender`/`EmailOptions` 미정의(컴파일 오류).

- [ ] **Step 4: `EmailNotifier` 구현**

`EmailNotifier.cs`:
```csharp
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;
using Sentinel.Abstractions;
namespace Sentinel.Modules.Notifications;

/// <summary>SMTP 이메일 INotifier. 로직은 IEmailSender 심으로 테스트 가능; 실제 전송은 MailKitEmailSender.</summary>
public sealed class EmailNotifier(IEmailSender sender, IOptions<EmailOptions> options,
                                  ILogger<EmailNotifier> logger) : INotifier
{
    private readonly EmailOptions _o = options.Value;

    public async Task SendAsync(NotificationMessage message, CancellationToken ct = default)
    {
        if (string.IsNullOrWhiteSpace(_o.SmtpHost) || string.IsNullOrWhiteSpace(_o.From) || string.IsNullOrWhiteSpace(_o.To))
        {
            logger.LogWarning("Email is not configured (SmtpHost/From/To missing); skipping notification.");
            return;
        }
        var firstLine = message.Text.Split('\n', 2)[0].Trim();
        var subject = string.IsNullOrWhiteSpace(firstLine) ? "Sentinel 알림" : firstLine;
        await sender.SendAsync(_o, subject, message.Text, ct);
    }
}
```

- [ ] **Step 5: 통과 + 커밋**

Run: `dotnet test tests/Sentinel.Tests --filter FullyQualifiedName~EmailNotifierTests` → PASS(5: fact + 3 theory + fact). 전체 `dotnet test tests/Sentinel.Tests` 통과, `dotnet build Sentinel.slnx -warnaserror` 0/0.
```bash
git add src/Sentinel.Modules.Notifications tests/Sentinel.Tests
git commit -m "feat(notifications): EmailNotifier + IEmailSender seam (opt-in, subject from first line)"
```

---

## Task 2: `MailKitEmailSender` + MailKit 참조 + DI 등록

**Files:**
- Create: `src/Sentinel.Modules.Notifications/MailKitEmailSender.cs`
- Modify: `src/Sentinel.Modules.Notifications/Sentinel.Modules.Notifications.csproj`, `NotificationsServiceCollectionExtensions.cs`

**Interfaces:**
- Consumes: T1의 `IEmailSender`/`EmailOptions`/`EmailNotifier`.
- Produces: `MailKitEmailSender : IEmailSender`(MailKit SMTP); DI에 `IEmailSender`+`EmailNotifier`(INotifier) 등록 → 팬아웃 합류.

- [ ] **Step 1: MailKit 참조 추가**

`Sentinel.Modules.Notifications.csproj`의 `<ItemGroup>`(PackageReference들)에 추가:
```xml
    <PackageReference Include="MailKit" />
```
> 인라인 `Version=` 없음(CPM). 빌드로 복원 확인.

- [ ] **Step 2: `MailKitEmailSender` 구현**

`MailKitEmailSender.cs`:
```csharp
using MailKit.Net.Smtp;
using MailKit.Security;
using MimeKit;
namespace Sentinel.Modules.Notifications;

/// <summary>MailKit 기반 SMTP 전송. MailKit/MimeKit 타입은 이 파일 밖으로 노출하지 않는다.</summary>
public sealed class MailKitEmailSender : IEmailSender
{
    public async Task SendAsync(EmailOptions o, string subject, string body, CancellationToken ct = default)
    {
        var msg = new MimeMessage();
        msg.From.Add(MailboxAddress.Parse(o.From));
        msg.To.Add(MailboxAddress.Parse(o.To));
        msg.Subject = subject;
        msg.Body = new TextPart("plain") { Text = body };

        using var client = new SmtpClient();
        await client.ConnectAsync(o.SmtpHost, o.SmtpPort, SecureSocketOptions.StartTlsWhenAvailable, ct);
        if (!string.IsNullOrWhiteSpace(o.SmtpUser))
            await client.AuthenticateAsync(o.SmtpUser, o.SmtpPassword, ct);
        await client.SendAsync(msg, ct);
        await client.DisconnectAsync(true, CancellationToken.None);
    }
}
```

- [ ] **Step 3: DI 등록**

`NotificationsServiceCollectionExtensions.AddNotifications`에 추가(Discord 등록 다음):
```csharp
        services.Configure<EmailOptions>(config.GetSection(EmailOptions.SectionName));
        services.AddSingleton<IEmailSender, MailKitEmailSender>();
        services.AddSingleton<INotifier, EmailNotifier>();
```
> `using Microsoft.Extensions.DependencyInjection;`는 이미 있음. `EmailNotifier`는 typed HttpClient가 아니므로 `AddSingleton<INotifier, EmailNotifier>()`(RemoveAllLoggers 불필요 — URL 토큰 없음).

- [ ] **Step 4: 통과 + 커밋**

Run: `dotnet build Sentinel.slnx -warnaserror`(0/0 — MailKit 복원 확인), `dotnet test tests/Sentinel.Tests`(전체 통과 — Email 미설정이라 실 DI에서 skip, 기존 팬아웃/알림 테스트 무영향). 부트 스모크(선택): `dotnet run --project src/Sentinel.Host`가 DI 검증(Development) 통과.
Expected: 0/0, 전체 PASS.
```bash
git add src/Sentinel.Modules.Notifications
git commit -m "feat(notifications): MailKit SMTP sender + register EmailNotifier into the fan-out"
```

---

## Task 3: 문서 최신화

**Files:** `CLAUDE.md`, `README.md`, `docs/superpowers/BACKLOG.md`, `docs/superpowers/specs/2026-07-12-sentinel-slice9-email-channel-design.md`, `docs/superpowers/PROGRESS.md`

- [ ] **Step 1: CLAUDE.md** — Notifications 모듈에 `EmailNotifier`(+`IEmailSender`/`MailKitEmailSender`, MailKit SMTP, 플레인 텍스트) 추가; 채널 트리오(Telegram/Discord/Email) 팬아웃 명시; secrets에 `Email:SmtpHost/SmtpPort/SmtpUser/SmtpPassword/From/To`; 테스트 수 갱신. (Email은 URL 토큰이 없어 RemoveAllLoggers 불필요 — 한 줄 명시.)
- [ ] **Step 2: README** — Setup에 `dotnet user-secrets set "Email:SmtpHost" ...`(+Port/User/Password/From/To) 안내, "알림은 설정된 모든 채널로 전송(Telegram/Discord/Email)" 갱신, 테스트 수 갱신.
- [ ] **Step 3: BACKLOG** — P2-2에 이메일 ✅ 추가(Slack 등만 후속). 헤더 테스트 수/요약 갱신.
- [ ] **Step 4: 스펙/PROGRESS** — 슬라이스 9 스펙 상태 → 구현 완료. PROGRESS에 슬라이스 8 병합 표기 + 슬라이스 9 섹션 + Task 표 + 테스트 수 + 재개 블록.
- [ ] **Step 5: 최종 그린** — `dotnet build Sentinel.slnx -warnaserror && dotnet test tests/Sentinel.Tests`, `dotnet test tests/Sentinel.E2E`(2/2 무영향).
- [ ] **Step 6: 커밋**
```bash
git add CLAUDE.md README.md docs/
git commit -m "docs: update CLAUDE.md + README + BACKLOG + sync spec/PROGRESS (slice 9 email channel complete)"
```

---

## 실행 순서 요약
```
T1 (EmailOptions + IEmailSender + EmailNotifier + 단위 테스트, 미배선) → T2 (MailKitEmailSender + MailKit 참조 + DI 등록) → T3 (문서)
```
T1은 격리(회귀 없음), T2가 실 전송+등록(팬아웃 자동 합류). capability·E2E 무영향.
