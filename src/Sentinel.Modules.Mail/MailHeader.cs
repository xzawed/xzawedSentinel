namespace Sentinel.Modules.Mail;

/// <summary>MailKit-독립 헤더 DTO. 분석기·테스트가 공용으로 사용.</summary>
public readonly record struct MailHeader(string? SenderAddress, string? SenderDomain, string? Subject, DateTimeOffset? Date)
{
    public static MailHeader FromAddress(string? address, string? subject, DateTimeOffset? date)
    {
        string? domain = null;
        if (!string.IsNullOrWhiteSpace(address))
        {
            int at = address.LastIndexOf('@');
            if (at >= 0 && at < address.Length - 1)
                domain = address[(at + 1)..].ToLowerInvariant();
        }
        return new MailHeader(address, domain, subject, date);
    }
}
