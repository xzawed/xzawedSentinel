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
