using Microsoft.EntityFrameworkCore;
using Sentinel.Abstractions;
namespace Sentinel.Infrastructure.Persistence;

public sealed class EfReportStore(IDbContextFactory<SentinelDbContext> factory) : IReportStore
{
    public async Task SaveAsync(string id, string capabilityId, string payloadJson, DateTimeOffset now, CancellationToken ct)
    {
        await using var db = await factory.CreateDbContextAsync(ct);
        db.Reports.Add(new ReportRecord { Id = id, CapabilityId = capabilityId, PayloadJson = payloadJson, CreatedAt = now });
        await db.SaveChangesAsync(ct);
    }

    public async Task<(string PayloadJson, DateTimeOffset CreatedAt)?> GetAsync(string id, CancellationToken ct)
    {
        await using var db = await factory.CreateDbContextAsync(ct);
        var r = await db.Reports.AsNoTracking().FirstOrDefaultAsync(x => x.Id == id, ct);
        return r is null ? null : (r.PayloadJson, r.CreatedAt);
    }
}
