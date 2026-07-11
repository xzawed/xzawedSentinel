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
