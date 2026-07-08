using Microsoft.EntityFrameworkCore;
using Sentinel.Core.Jobs;
using Sentinel.Infrastructure.Persistence;
using Xunit;

namespace Sentinel.Tests.Infrastructure;

public class SentinelDbContextTests : IDisposable
{
    private readonly string _dbFile = Path.Combine(Path.GetTempPath(), $"sentinel-test-{Guid.NewGuid():N}.db");

    private SentinelDbContext NewContext()
    {
        // Pooling=False: Windows keeps native SQLite file handles alive in the ADO.NET connection
        // pool even after DbContext disposal, which would make the temp-file delete in Dispose() below fail.
        var opts = new DbContextOptionsBuilder<SentinelDbContext>().UseSqlite($"Data Source={_dbFile};Pooling=False").Options;
        var db = new SentinelDbContext(opts);
        db.Database.EnsureCreated();
        return db;
    }

    [Fact]
    public async Task JobRun_round_trips_with_status()
    {
        var t0 = new DateTimeOffset(2026, 7, 7, 9, 0, 0, TimeSpan.Zero);
        var run = JobRun.Create("mail.analyze", "{}", t0);
        run.MarkRunning(t0); run.MarkSucceeded(t0.AddSeconds(3), "rep-1");

        await using (var db = NewContext()) { db.JobRuns.Add(run); await db.SaveChangesAsync(); }
        await using (var db = NewContext())
        {
            var loaded = await db.JobRuns.FindAsync(run.Id);
            Assert.NotNull(loaded);
            Assert.Equal(RunStatus.Succeeded, loaded!.Status);
            Assert.Equal("rep-1", loaded.ReportId);
        }
    }

    [Fact]
    public async Task Report_payload_json_round_trips()
    {
        var rep = new ReportRecord { Id = "rep-json", CapabilityId = "mail.analyze",
            CreatedAt = DateTimeOffset.UtcNow, PayloadJson = """{"topSenders":[{"addr":"a@x.com","count":4}]}""" };
        await using (var db = NewContext()) { db.Reports.Add(rep); await db.SaveChangesAsync(); }
        await using (var db = NewContext())
        {
            var loaded = await db.Reports.FindAsync("rep-json");
            Assert.Contains("a@x.com", loaded!.PayloadJson);
        }
    }

    public void Dispose() { if (File.Exists(_dbFile)) File.Delete(_dbFile); }
}
