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
        // SQLite EF Core 공급자는 DateTimeOffset 식을 ORDER BY에서 지원하지 않으므로
        // 메모리에서 정렬한다 (개인용 도구 규모에서는 무시할 수 있는 비용).
        var all = await db.JobRuns.AsNoTracking().ToListAsync(ct);
        return all.OrderByDescending(r => r.CreatedAt).Take(take).ToList();
    }
}
