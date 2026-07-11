using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.Extensions.Logging.Abstractions;
using Sentinel.Infrastructure.Persistence;
using Xunit;

namespace Sentinel.Tests.Infrastructure;

public class DbMigratorHostedServiceTests : IDisposable
{
    private readonly string _dbFile = Path.Combine(Path.GetTempPath(), $"sentinel-migr-{Guid.NewGuid():N}.db");

    [Fact]
    public async Task StartAsync_applies_migrations_and_completes()
    {
        var opts = new DbContextOptionsBuilder<SentinelDbContext>()
            .UseSqlite($"Data Source={_dbFile};Pooling=False").Options;
        var factory = new PooledDbContextFactory<SentinelDbContext>(opts);
        var svc = new DbMigratorHostedService(factory, NullLogger<DbMigratorHostedService>.Instance);

        await svc.StartAsync(default);   // 예외 없이 완료
        await svc.StopAsync(default);

        await using var db = factory.CreateDbContext();
        Assert.Empty(await db.JobRuns.ToListAsync());   // 마이그레이션 적용 → 스키마 쿼리 가능
    }

    public void Dispose() { if (File.Exists(_dbFile)) File.Delete(_dbFile); }
}
