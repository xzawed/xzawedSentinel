# Sentinel — 슬라이스 9 설계 문서 (이메일/SMTP 알림 채널, P2-2 후속)

- **작성일**: 2026-07-12
- **상태**: 구현 완료 (2026-07-12, PR #9 — 빌드 0/0, 단위/통합 134/134)
- **브랜치**: `feat/sentinel-slice9`
- **대상 범위**: 세 번째 `INotifier`인 **이메일(SMTP) 채널**을 추가. 슬라이스 8의 팬아웃이 이미 모든
  `INotifier`로 전송하므로 **capability 변경 0** — 등록만 하면 Telegram·Discord·Email 트리오 완성.

---

## 1. 개요 (What & Why)

슬라이스 2(Telegram)·8(Discord)이 `INotifier` 심 + 팬아웃을 확립했다. 이 슬라이스는 SMTP 이메일 채널을
추가해 흔한 알림 3종(Telegram·Discord·Email)을 갖춘다. 팬아웃은 이미 `GetServices`로 모든 `INotifier`에
전송하므로 `MailAnalyzeCapability`는 **무변경**; `EmailNotifier`를 `INotifier`로 등록하기만 하면 된다.

SMTP 전송은 테스트 가능하도록 얇은 **`IEmailSender` 심**으로 분리한다: `EmailNotifier`의 로직(미설정 시
skip, 제목/본문 구성)은 fake sender로 단위 테스트하고, 실제 MailKit 전송(`MailKitEmailSender`)은
`ImapMailSource`처럼 얇게 유지(통합 전용, 단위 미테스트).

### 비목표 (Non-goals)
- HTML 이메일/템플릿(플레인 텍스트 본문만).
- 첨부/인라인 이미지, 다중 수신자 CC/BCC(단일 To).
- 재시도/큐잉, DKIM/SPF 설정(운영 관심사).
- 채널별 트리거·커스터마이즈.

---

## 2. 아키텍처 결정

### 2.1 접근법: `IEmailSender` 심으로 분리한 `EmailNotifier`
- `EmailNotifier : INotifier`는 `IEmailSender` + `IOptions<EmailOptions>`에 의존. 미설정(Host/From/To 공백)
  시 skip; 아니면 제목·본문을 구성해 `IEmailSender.SendAsync(options, subject, body)` 호출.
- `MailKitEmailSender : IEmailSender`가 실제 SMTP 전송(MailKit `SmtpClient`). MailKit 타입은 이 클래스 밖으로
  노출하지 않음(`ImapMailSource`와 동일 규칙).
- 대안(프레임워크 `System.Net.Mail.SmtpClient` 직접)은 sealed·인터페이스 없어 테스트 곤란 → 심 필요하므로
  더 현대적이고 이미 솔루션 의존성인 MailKit 사용.

### 2.2 팬아웃 재사용 (capability 무변경)
- 슬라이스 8의 `MailAnalyzeCapability`가 `GetServices(typeof(INotifier))`로 팬아웃 → `EmailNotifier`를
  `INotifier`로 등록하면 자동 합류. **capability 코드 변경 없음.** 각 notifier는 미설정 시 no-op.

### 2.3 패키지
- `Sentinel.Modules.Notifications.csproj`에 `<PackageReference Include="MailKit" />` 추가 —
  **CPM 관리 버전(4.17.0, `Directory.Packages.props`에 이미 존재)**, 인라인 `Version=` 없음. 신규 패키지
  추가 아님(기존 관리 패키지의 새 참조일 뿐).

---

## 3. 컴포넌트

### 3.1 `EmailOptions`
```csharp
namespace Sentinel.Modules.Notifications;

public sealed class EmailOptions
{
    public const string SectionName = "Email";
    public string SmtpHost { get; set; } = "";
    public int SmtpPort { get; set; } = 587;      // 587=STARTTLS, 465=SSL
    public string SmtpUser { get; set; } = "";
    public string SmtpPassword { get; set; } = ""; // secrets
    public string From { get; set; } = "";
    public string To { get; set; } = "";
}
```
- 미설정 판단: `SmtpHost`/`From`/`To` 중 하나라도 공백이면 skip.

### 3.2 `IEmailSender` (내부 심)
```csharp
namespace Sentinel.Modules.Notifications;

/// <summary>SMTP 전송 추상화(테스트 용이). 실제 구현은 MailKit.</summary>
public interface IEmailSender
{
    Task SendAsync(EmailOptions options, string subject, string body, CancellationToken ct = default);
}
```

### 3.3 `EmailNotifier`
```csharp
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
        // 제목 = 본문 첫 줄(없으면 기본), 본문 = 플레인 텍스트 다이제스트.
        var firstLine = message.Text.Split('\n', 2)[0].Trim();
        var subject = string.IsNullOrWhiteSpace(firstLine) ? "Sentinel 알림" : firstLine;
        await sender.SendAsync(_o, subject, message.Text, ct);
    }
}
```

### 3.4 `MailKitEmailSender` (실제 전송, 얇음)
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
        msg.Body = new TextPart("plain") { Text = body };   // 플레인 텍스트(마크업 파서 미적용)

        using var client = new SmtpClient();
        // TLS 강제(자격증명 평문 노출 방지): 465=SslOnConnect, 그 외=StartTls(필수). WhenAvailable은 평문 폴백 위험이라 미사용.
        var secure = o.SmtpPort == 465 ? SecureSocketOptions.SslOnConnect : SecureSocketOptions.StartTls;
        await client.ConnectAsync(o.SmtpHost, o.SmtpPort, secure, ct);
        if (!string.IsNullOrWhiteSpace(o.SmtpUser))
            await client.AuthenticateAsync(o.SmtpUser, o.SmtpPassword, ct);
        await client.SendAsync(msg, ct);
        await client.DisconnectAsync(true, CancellationToken.None);   // 취소돼도 우아한 종료(P3-4와 동형)
    }
}
```

### 3.5 DI 등록 (`AddNotifications`)
```csharp
services.Configure<EmailOptions>(config.GetSection(EmailOptions.SectionName));
services.AddSingleton<IEmailSender, MailKitEmailSender>();
services.AddSingleton<INotifier, EmailNotifier>();
```
- `EmailNotifier`는 HttpClient가 아니라 `IEmailSender`를 쓰므로 `AddSingleton<INotifier, EmailNotifier>()`
  (typed HttpClient 아님). `RemoveAllLoggers` 불필요(SMTP는 URL에 토큰 없음; 비밀번호는 로그에 안 남김).

---

## 4. 데이터 흐름
```
mail.analyze (notify:true, 트리거 충족)
  → MailDigest.Format → NotificationMessage
  → foreach INotifier (Telegram, Discord, Email, …)   // 슬라이스 8 팬아웃, 무변경
       EmailNotifier.SendAsync → 미설정이면 skip / 설정이면 IEmailSender→MailKit SMTP
```

## 5. 오류 처리
- 미설정 → 경고 + skip(throw 안 함).
- SMTP 전송 실패 → 예외 전파 → 팬아웃의 채널별 try/catch가 잡아 경고(잡·다른 채널 무영향).
- 비밀번호 무로깅. `DisconnectAsync`는 `CancellationToken.None`(취소 시에도 종료).

## 6. 테스트 전략 (TDD)
- `EmailNotifierTests`(fake `IEmailSender`):
  - 설정됨 → `IEmailSender.SendAsync`가 (options, subject=본문 첫 줄, body=전체 텍스트)로 호출됨.
  - `SmtpHost`/`From`/`To` 중 공백 → sender 미호출(skip).
  - 첫 줄이 공백 → subject 기본값("Sentinel 알림").
- `MailKitEmailSender`는 실 SMTP 필요 → **통합 전용, 단위 미테스트**(`ImapMailSource`와 동일 정책). (선택:
  로컬 SMTP 목이 있으면 후속.)
- 회귀: 기존 알림/팬아웃 테스트가 Email 미설정에서 그대로 통과(`INotifier` 3개 등록되지만 fake 기반 테스트는
  자체 ServiceCollection을 씀 — 실 DI의 EmailNotifier는 미설정 skip이라 무영향).

## 7. 범위 (YAGNI)
- **포함**: `EmailOptions`/`IEmailSender`/`EmailNotifier`/`MailKitEmailSender`/DI 등록, `EmailNotifierTests`, 문서.
- **미포함**: HTML/템플릿, 첨부, 다중 수신자, 재시도/큐, 통합 SMTP 테스트.

## 8. 이후 (참고)
- 남은 P2: 새 capability 모듈(파일 리포트 등), LLM 분류, 데스크톱, 동적 플러그인, ApexCharts.
