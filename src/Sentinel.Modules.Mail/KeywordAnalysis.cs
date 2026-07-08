using System.Text.RegularExpressions;
namespace Sentinel.Modules.Mail;

public sealed record KeywordRule(string Category, IReadOnlyList<string> Keywords);

public static partial class KeywordAnalysis
{
    [GeneratedRegex(@"[\p{L}\p{N}]+", RegexOptions.CultureInvariant)]
    private static partial Regex TokenRegex();

    private const string Uncategorized = "기타";

    public static (IReadOnlyList<KeywordCount> Keywords, IReadOnlyList<CategoryCount> Categories) Compute(
        IReadOnlyList<MailHeader> headers, int topN, IReadOnlyList<KeywordRule>? rules)
    {
        // 키워드 빈도 (2글자 이상 토큰, 소문자 정규화)
        var freq = new Dictionary<string, int>(StringComparer.OrdinalIgnoreCase);
        foreach (var h in headers)
        {
            if (string.IsNullOrWhiteSpace(h.Subject)) continue;
            foreach (Match m in TokenRegex().Matches(h.Subject))
            {
                var token = m.Value.ToLowerInvariant();
                if (token.Length < 2) continue;
                freq[token] = freq.GetValueOrDefault(token) + 1;
            }
        }
        var keywords = freq
            .Select(kv => new KeywordCount(kv.Key, kv.Value))
            .OrderByDescending(k => k.Count).ThenBy(k => k.Keyword, StringComparer.Ordinal)
            .Take(topN).ToList();

        // 규칙 기반 분류 (제목에 키워드가 substring으로 존재하면 해당 카테고리; 첫 매칭 우선; 미매칭은 기타)
        var catCounts = new Dictionary<string, int>(StringComparer.Ordinal);
        foreach (var h in headers)
        {
            var subject = h.Subject ?? "";
            var category = Classify(subject, rules) ?? Uncategorized;
            catCounts[category] = catCounts.GetValueOrDefault(category) + 1;
        }
        var categories = catCounts
            .Select(kv => new CategoryCount(kv.Key, kv.Value))
            .OrderByDescending(c => c.Count).ThenBy(c => c.Category, StringComparer.Ordinal)
            .ToList();

        return (keywords, categories);
    }

    private static string? Classify(string subject, IReadOnlyList<KeywordRule>? rules)
    {
        if (rules is null) return null;
        foreach (var rule in rules)
            foreach (var kw in rule.Keywords)
                if (subject.Contains(kw, StringComparison.OrdinalIgnoreCase))
                    return rule.Category;
        return null;
    }
}
