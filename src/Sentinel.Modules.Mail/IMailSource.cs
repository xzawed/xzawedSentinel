namespace Sentinel.Modules.Mail;

/// <summary>메일 헤더 공급자. ImapMailSource가 구현하며, 테스트는 페이크로 대체.</summary>
public interface IMailSource
{
    Task<IReadOnlyList<MailHeader>> FetchHeadersAsync(
        DateTimeOffset begin, DateTimeOffset end, CancellationToken ct = default);
}
