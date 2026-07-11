using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Infrastructure;
using Sentinel.Core.Jobs;
using Sentinel.Infrastructure.Persistence;
using Xunit;

namespace Sentinel.Tests.Infrastructure;

public class EfJobRunStoreTests : IDisposable
{
    private readonly string _dbFile = Path.Combine(Path.GetTempPath(), $"sentinel-jobs-{Guid.NewGuid():N}.db");
    private readonly PooledDbContextFactory<SentinelDbContext> _factory;

    public EfJobRunStoreTests()
    {
        var opts = new DbContextOptionsBuilder<SentinelDbContext>()
            .UseSqlite($"Data Source={_dbFile};Pooling=False").Options;
        _factory = new PooledDbContextFactory<SentinelDbContext>(opts);
        using var db = _factory.CreateDbContext();
        db.Database.EnsureCreated();
    }

    [Fact]
    public async Task ListRecent_returns_newest_first_and_limits_take()
    {
        var store = new EfJobRunStore(_factory);
        var t0 = new DateTimeOffset(2026, 7, 8, 9, 0, 0, TimeSpan.Zero);
        var older = JobRun.Create("mail.analyze", "{}", t0);
        var newer = JobRun.Create("mail.analyze", "{}", t0.AddMinutes(5));
        var newest = JobRun.Create("mail.analyze", "{}", t0.AddMinutes(10));
        await store.AddAsync(older, default);
        await store.AddAsync(newest, default);   // 삽입 순서 섞음
        await store.AddAsync(newer, default);

        var recent = await store.ListRecentAsync(2, default);
        Assert.Equal(2, recent.Count);           // take 제한
        Assert.Equal(newest.Id, recent[0].Id);   // 최신 우선
        Assert.Equal(newer.Id, recent[1].Id);
    }

    [Fact]
    public async Task Migrations_apply_cleanly()   // EF10 PendingModelChangesWarning 회귀 방지
    {
        var mfile = Path.Combine(Path.GetTempPath(), $"sentinel-mig-{Guid.NewGuid():N}.db");
        try
        {
            var opts = new DbContextOptionsBuilder<SentinelDbContext>()
                .UseSqlite($"Data Source={mfile};Pooling=False").Options;
            await using var db = new SentinelDbContext(opts);
            await db.Database.MigrateAsync();               // AddJobRunCreatedAtTicks 포함 — 예외 없어야 함
            Assert.Empty(await db.JobRuns.ToListAsync());   // 스키마 쿼리 가능 확인
        }
        finally { if (File.Exists(mfile)) File.Delete(mfile); }
    }

    public void Dispose() { if (File.Exists(_dbFile)) File.Delete(_dbFile); }
}
