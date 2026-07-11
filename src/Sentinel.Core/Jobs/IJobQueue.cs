namespace Sentinel.Core.Jobs;

/// <summary>JobWorker가 소비하는 작업 큐(단일 리더) — JobService가 실행할 JobItem을 적재한다.</summary>
public interface IJobQueue
{
    ValueTask EnqueueAsync(JobItem item, CancellationToken ct = default);
    IAsyncEnumerable<JobItem> DequeueAllAsync(CancellationToken ct);
}
