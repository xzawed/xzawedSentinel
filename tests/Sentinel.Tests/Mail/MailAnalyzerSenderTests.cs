using Sentinel.Modules.Mail;
using Xunit;

namespace Sentinel.Tests.Mail;

public class MailAnalyzerSenderTests
{
    private static MailHeader H(string addr, string subject) =>
        MailHeader.FromAddress(addr, subject, new DateTimeOffset(2026, 7, 7, 9, 0, 0, TimeSpan.Zero));

    [Fact]
    public void Counts_top_senders_and_domains_descending()
    {
        var headers = new[]
        {
            H("a@x.com", "hi"), H("a@x.com", "hi2"), H("a@x.com", "hi3"),
            H("b@y.com", "yo"),  H("c@x.com", "sup"),
        };
        var report = MailAnalyzer.Analyze(headers, topN: 10);

        Assert.Equal(5, report.Total);
        Assert.Equal("a@x.com", report.TopSenders[0].Address);
        Assert.Equal(3, report.TopSenders[0].Count);
        // x.com = 4 (a×3 + c×1), y.com = 1
        Assert.Equal("x.com", report.TopDomains[0].Domain);
        Assert.Equal(4, report.TopDomains[0].Count);
    }

    [Fact]
    public void TopN_limits_results()
    {
        var headers = new[] { H("a@x.com", "1"), H("b@y.com", "2"), H("c@z.com", "3") };
        var report = MailAnalyzer.Analyze(headers, topN: 2);
        Assert.Equal(2, report.TopSenders.Count);
    }

    [Fact]
    public void NewSenders_lists_addresses_not_seen_before()
    {
        var headers = new[] { H("new@x.com", "1"), H("known@y.com", "2") };
        var report = MailAnalyzer.Analyze(headers, topN: 10, knownSenders: new[] { "known@y.com" });
        Assert.Contains("new@x.com", report.NewSenders);
        Assert.DoesNotContain("known@y.com", report.NewSenders);
    }

    [Fact]
    public void Empty_input_yields_zero_total()
    {
        var report = MailAnalyzer.Analyze(Array.Empty<MailHeader>(), topN: 10);
        Assert.Equal(0, report.Total);
        Assert.Empty(report.TopSenders);
    }
}
