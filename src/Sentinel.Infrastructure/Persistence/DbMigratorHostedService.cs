using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging;
namespace Sentinel.Infrastructure.Persistence;

/// <summary>시작 시 대기 중 마이그레이션만 적용(현재면 no-op). 워커보다 먼저 등록.</summary>
public sealed class DbMigratorHostedService(
    IDbContextFactory<SentinelDbContext> factory, ILogger<DbMigratorHostedService> logger) : IHostedService
{
    public async Task StartAsync(CancellationToken ct)
    {
        await using var db = await factory.CreateDbContextAsync(ct);
        logger.LogInformation("Applying pending database migrations…");
        await db.Database.MigrateAsync(ct);
        logger.LogInformation("Database migrations applied.");
    }
    public Task StopAsync(CancellationToken ct) => Task.CompletedTask;
}
