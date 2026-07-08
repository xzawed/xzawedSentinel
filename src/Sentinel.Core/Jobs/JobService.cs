using System.Collections.Concurrent;
using System.Text.Json;
namespace Sentinel.Core.Jobs;

/// <summary>온디맨드 실행 진입점. 워커가 Signals로 완료를 통지한다.</summary>
public sealed class JobService(IJobQueue queue, IJobRunStore store, IClock clock) : IJobService
{
    /// <summary>runId → 완료 대기 TCS. 워커와 공유.</summary>
    public ConcurrentDictionary<Guid, TaskCompletionSource<JobRun>> Signals { get; } = new();

    public async Task<Guid> EnqueueAsync(string capabilityId, JsonElement input, CancellationToken ct = default)
    {
        var run = JobRun.Create(capabilityId, input.GetRawText(), clock.Now);
        await store.AddAsync(run, ct);
        await queue.EnqueueAsync(new JobItem(run.Id, capabilityId, input), ct);
        return run.Id;
    }

    public async Task<JobRun> RunAndWaitAsync(string capabilityId, JsonElement input, CancellationToken ct = default)
    {
        var run = JobRun.Create(capabilityId, input.GetRawText(), clock.Now);
        await store.AddAsync(run, ct);
        var tcs = new TaskCompletionSource<JobRun>(TaskCreationOptions.RunContinuationsAsynchronously);
        Signals[run.Id] = tcs;
        await queue.EnqueueAsync(new JobItem(run.Id, capabilityId, input), ct);
        await using (ct.Register(() => tcs.TrySetCanceled(ct)))
            return await tcs.Task;
    }
}
