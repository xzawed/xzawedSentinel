namespace Sentinel.Modules.Mail;

/// <summary>순수 함수 분석기. 네트워크·IO 없음 → 완전 단위 테스트 가능.</summary>
public static class MailAnalyzer
{
    public static MailReport Analyze(
        IReadOnlyList<MailHeader> headers,
        int topN,
        IReadOnlyCollection<string>? knownSenders = null,
        IReadOnlyList<KeywordRule>? rules = null)
    {
        var topSenders = headers
            .Where(h => h.SenderAddress is not null)
            .GroupBy(h => h.SenderAddress!, StringComparer.OrdinalIgnoreCase)
            .Select(g => new SenderCount(g.Key, g.Count()))
            .OrderByDescending(s => s.Count).ThenBy(s => s.Address, StringComparer.Ordinal)
            .Take(topN).ToList();

        var topDomains = headers
            .Where(h => h.SenderDomain is not null)
            .GroupBy(h => h.SenderDomain!, StringComparer.OrdinalIgnoreCase)
            .Select(g => new DomainCount(g.Key, g.Count()))
            .OrderByDescending(d => d.Count).ThenBy(d => d.Domain, StringComparer.Ordinal)
            .Take(topN).ToList();

        var known = knownSenders is null
            ? new HashSet<string>(StringComparer.OrdinalIgnoreCase)
            : new HashSet<string>(knownSenders, StringComparer.OrdinalIgnoreCase);
        var newSenders = headers
            .Where(h => h.SenderAddress is not null && !known.Contains(h.SenderAddress!))
            .Select(h => h.SenderAddress!).Distinct(StringComparer.OrdinalIgnoreCase)
            .OrderBy(x => x, StringComparer.Ordinal).ToList();

        // 키워드/분류는 T4.4에서 채움 (여기선 빈 리스트)
        var (keywords, categories) = KeywordAnalysis.Compute(headers, topN, rules);

        return new MailReport(headers.Count, topSenders, topDomains, newSenders, keywords, categories);
    }
}
