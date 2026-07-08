using System.Collections.Concurrent;
using Sentinel.Core.Jobs;
namespace Sentinel.Tests.Fakes;

public sealed class InMemoryJobRunStore : IJobRunStore
{
    private readonly ConcurrentDictionary<Guid, JobRun> _runs = new();
    public Task AddAsync(JobRun run, CancellationToken ct) { _runs[run.Id] = run; return Task.CompletedTask; }
    public Task UpdateAsync(JobRun run, CancellationToken ct) { _runs[run.Id] = run; return Task.CompletedTask; }
    public Task<JobRun?> GetAsync(Guid id, CancellationToken ct) => Task.FromResult(_runs.GetValueOrDefault(id));
    public Task<IReadOnlyList<JobRun>> ListRecentAsync(int take, CancellationToken ct)
        => Task.FromResult<IReadOnlyList<JobRun>>(_runs.Values.OrderByDescending(r => r.CreatedAt).Take(take).ToList());
}
