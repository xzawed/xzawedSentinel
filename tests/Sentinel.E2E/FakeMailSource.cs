using Sentinel.Modules.Mail;

namespace Sentinel.E2E;

/// <summary>실 IMAP 대체용 페이크. 고정 헤더를 반환한다(E2E 프로젝트 자체 복제본).</summary>
public sealed class FakeMailSource(IReadOnlyList<MailHeader> headers) : IMailSource
{
    public Task<IReadOnlyList<MailHeader>> FetchHeadersAsync(
        DateTimeOffset begin, DateTimeOffset end, CancellationToken ct = default)
        => Task.FromResult(headers);
}
