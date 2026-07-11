using Microsoft.EntityFrameworkCore;
using Sentinel.Abstractions;
namespace Sentinel.Infrastructure.Persistence;

public sealed class EfSenderHistoryStore(IDbContextFactory<SentinelDbContext> factory) : ISenderHistoryStore
{
    public async Task<IReadOnlyCollection<string>> GetKnownSubsetAsync(
        IReadOnlyCollection<string> candidates, CancellationToken ct = default)
    {
        var normalized = candidates
            .Where(a => !string.IsNullOrWhiteSpace(a))
            .Select(a => a.ToLowerInvariant())
            .Distinct()
            .ToList();
        if (normalized.Count == 0) return Array.Empty<string>();

        await using var db = await factory.CreateDbContextAsync(ct);
        return await db.SeenSenders.AsNoTracking()
            .Where(s => normalized.Contains(s.Address))
            .Select(s => s.Address)
            .ToListAsync(ct);
    }

    public async Task RecordAsync(IEnumerable<string> addresses, DateTimeOffset now, CancellationToken ct = default)
    {
        var normalized = addresses
            .Where(a => !string.IsNullOrWhiteSpace(a))
            .Select(a => a.ToLowerInvariant())
            .Distinct()
            .ToList();
        if (normalized.Count == 0) return;

        await using var db = await factory.CreateDbContextAsync(ct);
        var existing = await db.SeenSenders.AsNoTracking()
            .Where(s => normalized.Contains(s.Address))
            .Select(s => s.Address)
            .ToListAsync(ct);
        var toAdd = normalized.Except(existing).Select(a => new SeenSender { Address = a, FirstSeenAt = now });
        db.SeenSenders.AddRange(toAdd);
        await db.SaveChangesAsync(ct);
    }
}
