using Sentinel.Modules.Mail;
using Xunit;

namespace Sentinel.Tests.Mail;

public class KeywordAnalysisTests
{
    private static MailHeader S(string subject) => MailHeader.FromAddress("x@y.com", subject, null);

    private static readonly IReadOnlyList<KeywordRule> Rules = new[]
    {
        new KeywordRule("뉴스레터", new[] { "newsletter", "뉴스레터", "weekly" }),
        new KeywordRule("영수증",   new[] { "receipt", "영수증", "invoice" }),
        new KeywordRule("알림",     new[] { "alert", "알림", "notification" }),
    };

    [Fact]
    public void Counts_subject_keyword_frequency()
    {
        var headers = new[] { S("Weekly newsletter"), S("weekly digest"), S("random note") };
        var (keywords, _) = KeywordAnalysis.Compute(headers, topN: 5, Rules);
        var weekly = keywords.First(k => k.Keyword == "weekly");
        Assert.Equal(2, weekly.Count);
    }

    [Fact]
    public void Classifies_by_rule_case_insensitive()
    {
        var headers = new[] { S("Your RECEIPT #12"), S("[알림] 로그인"), S("weekly newsletter"), S("점심 뭐 먹지") };
        var (_, categories) = KeywordAnalysis.Compute(headers, topN: 5, Rules);
        var map = categories.ToDictionary(c => c.Category, c => c.Count);
        Assert.Equal(1, map["영수증"]);
        Assert.Equal(1, map["알림"]);
        Assert.Equal(1, map["뉴스레터"]);
        Assert.Equal(1, map["기타"]);   // 미매칭
    }

    [Fact]
    public void No_rules_puts_everything_in_기타()
    {
        var headers = new[] { S("a"), S("b") };
        var (_, categories) = KeywordAnalysis.Compute(headers, topN: 5, rules: null);
        Assert.Equal(2, categories.Single(c => c.Category == "기타").Count);
    }
}
