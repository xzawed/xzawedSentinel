namespace Sentinel.Core.Jobs;

public interface IJobRunStore
{
    Task AddAsync(JobRun run, CancellationToken ct);
    Task UpdateAsync(JobRun run, CancellationToken ct);
    Task<JobRun?> GetAsync(Guid id, CancellationToken ct);
    Task<IReadOnlyList<JobRun>> ListRecentAsync(int take, CancellationToken ct);
}
