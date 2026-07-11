namespace Sentinel.Modules.Notifications;

/// <summary>SMTP 전송 추상화(테스트 용이). 실제 구현은 MailKit.</summary>
public interface IEmailSender
{
    Task SendAsync(EmailOptions options, string subject, string body, CancellationToken ct = default);
}
