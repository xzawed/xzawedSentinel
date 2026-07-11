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

        // TLS를 **강제**한다(자격증명 평문 노출 방지). 465=암시적 SSL, 그 외(587 등)=STARTTLS 필수.
        // WhenAvailable은 서버가 STARTTLS를 광고하지 않으면 평문으로 폴백해 비밀번호가 노출될 수 있어 쓰지 않는다.
        var secure = o.SmtpPort == 465 ? SecureSocketOptions.SslOnConnect : SecureSocketOptions.StartTls;
        using var client = new SmtpClient();
        await client.ConnectAsync(o.SmtpHost, o.SmtpPort, secure, ct);
        if (!string.IsNullOrWhiteSpace(o.SmtpUser))
            await client.AuthenticateAsync(o.SmtpUser, o.SmtpPassword, ct);
        await client.SendAsync(msg, ct);
        await client.DisconnectAsync(true, CancellationToken.None);
    }
}
