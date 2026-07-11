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
