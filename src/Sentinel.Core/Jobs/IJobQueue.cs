namespace Sentinel.Core.Jobs;

public interface IJobQueue
{
    ValueTask EnqueueAsync(JobItem item, CancellationToken ct = default);
    IAsyncEnumerable<JobItem> DequeueAllAsync(CancellationToken ct);
}
