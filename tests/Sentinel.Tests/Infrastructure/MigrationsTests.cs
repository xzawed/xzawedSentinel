using Microsoft.EntityFrameworkCore;
using Sentinel.Core.Jobs;
using Sentinel.Infrastructure.Persistence;
using Xunit;

namespace Sentinel.Tests.Infrastructure;

public class MigrationsTests : IDisposable
{
    private readonly string _dbFile = Path.Combine(Path.GetTempPath(), $"sentinel-mig-{Guid.NewGuid():N}.db");

    [Fact]
    public async Task Migrate_creates_schema_usable_for_jobruns()
    {
        // Pooling=False: Windows keeps native SQLite file handles alive in the ADO.NET connection
        // pool even after DbContext disposal, which would make the temp-file delete in Dispose() below fail.
        var opts = new DbContextOptionsBuilder<SentinelDbContext>().UseSqlite($"Data Source={_dbFile};Pooling=False").Options;
        await using var db = new SentinelDbContext(opts);
        await db.Database.MigrateAsync();  // EnsureCreated가 아니라 실제 마이그레이션 적용

        var run = JobRun.Create("mail.analyze", "{}", DateTimeOffset.UtcNow);
        db.JobRuns.Add(run); await db.SaveChangesAsync();
        Assert.Equal(1, await db.JobRuns.CountAsync());
    }

    public void Dispose() { if (File.Exists(_dbFile)) File.Delete(_dbFile); }
}
