using Microsoft.EntityFrameworkCore;
using Sentinel.Core.Jobs;
namespace Sentinel.Infrastructure.Persistence;

public sealed class EfJobRunStore(IDbContextFactory<SentinelDbContext> factory) : IJobRunStore
{
    public async Task AddAsync(JobRun run, CancellationToken ct)
    {
        await using var db = await factory.CreateDbContextAsync(ct);
        db.JobRuns.Add(run); await db.SaveChangesAsync(ct);
    }

    public async Task UpdateAsync(JobRun run, CancellationToken ct)
    {
        await using var db = await factory.CreateDbContextAsync(ct);
        db.JobRuns.Update(run); await db.SaveChangesAsync(ct);
    }

    public async Task<JobRun?> GetAsync(Guid id, CancellationToken ct)
    {
        await using var db = await factory.CreateDbContextAsync(ct);
        return await db.JobRuns.AsNoTracking().FirstOrDefaultAsync(r => r.Id == id, ct);
    }

    public async Task<IReadOnlyList<JobRun>> ListRecentAsync(int take, CancellationToken ct)
    {
        await using var db = await factory.CreateDbContextAsync(ct);
        // long 컬럼이라 SQLite가 ORDER BY … LIMIT을 SQL로 번역 (전체 로드 제거).
        return await db.JobRuns.AsNoTracking()
            .OrderByDescending(r => r.CreatedAtTicks)
            .Take(take)
            .ToListAsync(ct);
    }
}
