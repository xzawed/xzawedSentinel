namespace Sentinel.Modules.Mail;

public sealed record KeywordRule(string Category, IReadOnlyList<string> Keywords);

/// <summary>T4.3에서는 최소 스텁(빈 결과)만 제공. T4.4에서 본구현으로 대체.</summary>
public static class KeywordAnalysis
{
    public static (IReadOnlyList<KeywordCount>, IReadOnlyList<CategoryCount>) Compute(
        IReadOnlyList<MailHeader> headers, int topN, IReadOnlyList<KeywordRule>? rules)
        => (Array.Empty<KeywordCount>(), Array.Empty<CategoryCount>());
}
