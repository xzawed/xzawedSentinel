using Sentinel.Modules.Mail;
namespace Sentinel.Tests.Fakes;

public sealed class FakeMailSource(IReadOnlyList<MailHeader> headers) : IMailSource
{
    public Task<IReadOnlyList<MailHeader>> FetchHeadersAsync(DateTimeOffset begin, DateTimeOffset end, CancellationToken ct = default)
        => Task.FromResult(headers);
}
