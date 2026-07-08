using Microsoft.EntityFrameworkCore;
using Sentinel.Infrastructure.Persistence;
using Xunit;

namespace Sentinel.Tests.Infrastructure;

public class SenderHistoryMigrationTests : IDisposable
{
    private readonly string _dbFile = Path.Combine(Path.GetTempPath(), $"sentinel-hmig-{Guid.NewGuid():N}.db");

    [Fact]
    public async Task Migrate_creates_seen_senders_table()
    {
        var opts = new DbContextOptionsBuilder<SentinelDbContext>().UseSqlite($"Data Source={_dbFile};Pooling=False").Options;
        await using var db = new SentinelDbContext(opts);
        await db.Database.MigrateAsync();   // 마이그레이션 적용(EnsureCreated 아님)

        db.SeenSenders.Add(new SeenSender { Address = "a@x.com", FirstSeenAt = DateTimeOffset.UtcNow });
        await db.SaveChangesAsync();
        Assert.Equal(1, await db.SeenSenders.CountAsync());
    }

    public void Dispose() { if (File.Exists(_dbFile)) File.Delete(_dbFile); }
}
