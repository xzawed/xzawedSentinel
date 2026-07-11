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

    [Fact]
    public void Format_appends_report_link_when_url_provided()
    {
        var text = MailDigest.Format(Report(), DateTimeOffset.UtcNow.AddDays(-1), DateTimeOffset.UtcNow,
            reportUrl: "http://localhost:5034/report/files-abc");
        Assert.Contains("http://localhost:5034/report/files-abc", text);
        Assert.Contains("🔗 리포트:", text);
    }

    [Theory]
    [InlineData(null)]
    [InlineData("")]
    [InlineData("   ")]
    public void Format_omits_report_link_when_url_blank(string? url)
    {
        var text = MailDigest.Format(Report(), DateTimeOffset.UtcNow.AddDays(-1), DateTimeOffset.UtcNow, reportUrl: url);
        Assert.DoesNotContain("🔗 리포트:", text);
    }

    [Fact]
    public void Format_caps_new_senders_at_10_and_top_at_5()
    {
        var newSenders = Enumerable.Range(0, 12).Select(i => $"new{i}@x.com").ToList();
        var topSenders = Enumerable.Range(0, 7).Select(i => new SenderCount($"s{i}@x.com", 7 - i)).ToList();
        var topDomains = Enumerable.Range(0, 7).Select(i => new DomainCount($"d{i}.com", 7 - i)).ToList();
        var report = new MailReport(50, topSenders, topDomains, newSenders,
            new List<KeywordCount>(), new List<CategoryCount>());

        var text = MailDigest.Format(report, DateTimeOffset.UtcNow.AddDays(-1), DateTimeOffset.UtcNow);

        Assert.Contains("new0@x.com", text);
        Assert.Contains("new9@x.com", text);
        Assert.DoesNotContain("new10@x.com", text);   // 신규는 10명 캡
        Assert.Contains("s4@x.com", text);
        Assert.DoesNotContain("s5@x.com", text);       // 상위 발신자는 5명 캡
    }
}
