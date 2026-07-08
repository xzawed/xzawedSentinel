using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Infrastructure;
using Sentinel.Infrastructure.Persistence;
using Xunit;

namespace Sentinel.Tests.Infrastructure;

public class EfSenderHistoryStoreTests : IDisposable
{
    private readonly string _dbFile = Path.Combine(Path.GetTempPath(), $"sentinel-hist-{Guid.NewGuid():N}.db");
    private readonly PooledDbContextFactory<SentinelDbContext> _factory;

    public EfSenderHistoryStoreTests()
    {
        var opts = new DbContextOptionsBuilder<SentinelDbContext>().UseSqlite($"Data Source={_dbFile};Pooling=False").Options;
        _factory = new PooledDbContextFactory<SentinelDbContext>(opts);
        using var db = _factory.CreateDbContext();
        db.Database.EnsureCreated();
    }

    [Fact]
    public async Task Record_then_get_returns_lowercased_addresses()
    {
        var store = new EfSenderHistoryStore(_factory);
        var t0 = new DateTimeOffset(2026, 7, 8, 9, 0, 0, TimeSpan.Zero);
        await store.RecordAsync(new[] { "Alice@X.com", "bob@y.com" }, t0);

        var known = await store.GetKnownAsync();
        Assert.Contains("alice@x.com", known);
        Assert.Contains("bob@y.com", known);
        Assert.Equal(2, known.Count);
    }

    [Fact]
    public async Task Record_existing_address_is_ignored_first_seen_preserved()
    {
        var store = new EfSenderHistoryStore(_factory);
        var t0 = new DateTimeOffset(2026, 7, 8, 9, 0, 0, TimeSpan.Zero);
        await store.RecordAsync(new[] { "a@x.com" }, t0);
        await store.RecordAsync(new[] { "A@X.COM", "c@z.com" }, t0.AddDays(1));

        var known = await store.GetKnownAsync();
        Assert.Equal(2, known.Count);           // a@x.com(중복 무시) + c@z.com

        await using var db = _factory.CreateDbContext();
        var a = await db.SeenSenders.FindAsync("a@x.com");
        Assert.Equal(t0, a!.FirstSeenAt);       // first-seen 보존(익일로 갱신 안 됨)
    }

    [Fact]
    public async Task Record_empty_or_whitespace_is_skipped()
    {
        var store = new EfSenderHistoryStore(_factory);
        await store.RecordAsync(new[] { "", "  ", "ok@x.com" }, DateTimeOffset.UtcNow);
        var known = await store.GetKnownAsync();
        Assert.Single(known);
        Assert.Contains("ok@x.com", known);
    }

    public void Dispose() { if (File.Exists(_dbFile)) File.Delete(_dbFile); }
}
