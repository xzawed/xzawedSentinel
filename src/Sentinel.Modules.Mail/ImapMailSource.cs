using MailKit;
using MailKit.Net.Imap;
using MailKit.Search;
using MailKit.Security;
using Microsoft.Extensions.Options;
namespace Sentinel.Modules.Mail;

/// <summary>MailKit 기반 IMAP 헤더 공급자. MailKit/MimeKit 타입은 이 파일 밖으로 노출하지 않는다.</summary>
public sealed class ImapMailSource(IOptions<ImapOptions> options) : IMailSource
{
    private readonly ImapOptions _o = options.Value;

    public async Task<IReadOnlyList<MailHeader>> FetchHeadersAsync(
        DateTimeOffset begin, DateTimeOffset end, CancellationToken ct = default)
    {
        using var client = new ImapClient();
        await client.ConnectAsync(_o.Host, _o.Port, SecureSocketOptions.SslOnConnect, ct);
        try
        {
            await client.AuthenticateAsync(_o.User, _o.Password, ct);
            var folder = await client.GetFolderAsync(_o.Folder, ct);
            await folder.OpenAsync(FolderAccess.ReadOnly, ct);

            // 날짜범위 검색(서버 내부 수신일 기준, 일 단위 granularity)
            var query = SearchQuery.DeliveredAfter(begin.DateTime).And(SearchQuery.DeliveredBefore(end.DateTime));
            var uids = await folder.SearchAsync(query, ct);
            if (uids.Count == 0) return [];

            var summaries = await folder.FetchAsync(uids, MessageSummaryItems.Envelope, ct);
            var result = new List<MailHeader>(summaries.Count);
            foreach (var s in summaries)
            {
                var from = s.Envelope?.From.Mailboxes.FirstOrDefault();
                result.Add(MailHeader.FromAddress(from?.Address, s.Envelope?.Subject, s.Envelope?.Date));
            }
            return result;
        }
        finally
        {
            if (client.IsConnected) await client.DisconnectAsync(true, CancellationToken.None);
        }
    }
}
