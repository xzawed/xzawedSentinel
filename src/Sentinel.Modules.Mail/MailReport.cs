namespace Sentinel.Modules.Mail;

public sealed record SenderCount(string Address, int Count);
public sealed record DomainCount(string Domain, int Count);
public sealed record KeywordCount(string Keyword, int Count);
public sealed record CategoryCount(string Category, int Count);

public sealed record MailReport(
    int Total,
    IReadOnlyList<SenderCount> TopSenders,
    IReadOnlyList<DomainCount> TopDomains,
    IReadOnlyList<string> NewSenders,
    IReadOnlyList<KeywordCount> TopKeywords,
    IReadOnlyList<CategoryCount> Categories);
