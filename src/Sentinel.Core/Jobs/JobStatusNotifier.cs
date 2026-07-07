namespace Sentinel.Core.Jobs;

/// <summary>싱글턴. 워커가 상태 전이 때 Publish → Blazor 대시보드가 구독.</summary>
public sealed class JobStatusNotifier : IJobStatusNotifier
{
    public event Action<JobRun>? Changed;
    public void Publish(JobRun run) => Changed?.Invoke(run);
}
