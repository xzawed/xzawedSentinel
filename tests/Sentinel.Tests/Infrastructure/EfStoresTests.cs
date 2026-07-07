using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Infrastructure;
using Sentinel.Abstractions;
using Sentinel.Core.Jobs;
using Sentinel.Infrastructure.Persistence;
using Xunit;

namespace Sentinel.Tests.Infrastructure;

public class EfStoresTests : IDisposable
{
    private readonly string _dbFile = Path.Combine(Path.GetTempPath(), $"sentinel-st-{Guid.NewGuid():N}.db");
    private readonly PooledDbContextFactory<SentinelDbContext> _factory;

    public EfStoresTests()
    {
        // Pooling=False: Windows keeps native SQLite file handles alive in the ADO.NET connection
        // pool even after DbContext disposal, which would make the temp-file delete in Dispose() below fail.
        var opts = new DbContextOptionsBuilder<SentinelDbContext>().UseSqlite($"Data Source={_dbFile};Pooling=False").Options;
        _factory = new PooledDbContextFactory<SentinelDbContext>(opts);
        using var db = _factory.CreateDbContext();
        db.Database.EnsureCreated();
    }

    [Fact]
    public async Task JobRunStore_add_then_update_persists_transition()
    {
        var t0 = new DateTimeOffset(2026, 7, 7, 9, 0, 0, TimeSpan.Zero);
        var run = JobRun.Create("mail.analyze", "{}", t0);
        var store = new EfJobRunStore(_factory);

        await store.AddAsync(run, default);
        run.MarkRunning(t0); run.MarkSucceeded(t0.AddSeconds(2), "rep-2");
        await store.UpdateAsync(run, default);

        var loaded = await store.GetAsync(run.Id, default);
        Assert.Equal(RunStatus.Succeeded, loaded!.Status);
        Assert.Equal("rep-2", loaded.ReportId);
    }

    [Fact]
    public async Task ReportStore_saves_and_reads_payload()
    {
        IReportStore store = new EfReportStore(_factory);
        await store.SaveAsync("rep-5", "mail.analyze", """{"k":1}""", DateTimeOffset.UtcNow, default);
        var got = await store.GetAsync("rep-5", default);
        Assert.NotNull(got);
        Assert.Contains("\"k\":1", got!.Value.PayloadJson);
    }

    public void Dispose() { if (File.Exists(_dbFile)) File.Delete(_dbFile); }
}
