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
    public async Task GetKnownSubset_returns_only_known_addresses_lowercased()
    {
        var store = new EfSenderHistoryStore(_factory);
        var t0 = new DateTimeOffset(2026, 7, 8, 9, 0, 0, TimeSpan.Zero);
        await store.RecordAsync(new[] { "Alice@X.com", "bob@y.com" }, t0);

        var known = await store.GetKnownSubsetAsync(new[] { "alice@x.com", "bob@y.com", "carol@z.com" });
        Assert.Contains("alice@x.com", known);
        Assert.Contains("bob@y.com", known);
        Assert.DoesNotContain("carol@z.com", known);   // 미기록 후보 제외
        Assert.Equal(2, known.Count);
    }

    [Fact]
    public async Task GetKnownSubset_is_case_insensitive()
    {
        var store = new EfSenderHistoryStore(_factory);
        await store.RecordAsync(new[] { "alice@x.com" }, DateTimeOffset.UtcNow);
        var known = await store.GetKnownSubsetAsync(new[] { "ALICE@X.com" });   // 대문자 후보도 매치
        Assert.Single(known);
        Assert.Contains("alice@x.com", known);
    }

    [Fact]
    public async Task GetKnownSubset_empty_or_whitespace_candidates_returns_empty()
    {
        var store = new EfSenderHistoryStore(_factory);
        await store.RecordAsync(new[] { "a@x.com" }, DateTimeOffset.UtcNow);
        var known = await store.GetKnownSubsetAsync(new[] { "", "  " });
        Assert.Empty(known);
    }

    [Fact]
    public async Task Record_existing_address_is_ignored_first_seen_preserved()
    {
        var store = new EfSenderHistoryStore(_factory);
        var t0 = new DateTimeOffset(2026, 7, 8, 9, 0, 0, TimeSpan.Zero);
        await store.RecordAsync(new[] { "a@x.com" }, t0);
        await store.RecordAsync(new[] { "A@X.COM", "c@z.com" }, t0.AddDays(1));

        var known = await store.GetKnownSubsetAsync(new[] { "a@x.com", "c@z.com" });
        Assert.Equal(2, known.Count);           // a@x.com(중복 무시) + c@z.com

        await using var db = _factory.CreateDbContext();
        var a = await db.SeenSenders.FindAsync("a@x.com");
        Assert.Equal(t0, a!.FirstSeenAt);       // first-seen 보존
    }

    [Fact]
    public async Task Record_empty_or_whitespace_is_skipped()
    {
        var store = new EfSenderHistoryStore(_factory);
        await store.RecordAsync(new[] { "", "  ", "ok@x.com" }, DateTimeOffset.UtcNow);
        var known = await store.GetKnownSubsetAsync(new[] { "ok@x.com", "nope@x.com" });
        Assert.Single(known);
        Assert.Contains("ok@x.com", known);
    }

    [Fact]
    public async Task Record_empty_collection_is_noop()
    {
        // P4-7: 빈 컬렉션 기록은 예외 없이 아무 것도 남기지 않는다.
        var store = new EfSenderHistoryStore(_factory);
        await store.RecordAsync(Array.Empty<string>(), DateTimeOffset.UtcNow);

        var known = await store.GetKnownSubsetAsync(new[] { "a@x.com" });
        Assert.Empty(known);
    }

    public void Dispose() { if (File.Exists(_dbFile)) File.Delete(_dbFile); }
}
