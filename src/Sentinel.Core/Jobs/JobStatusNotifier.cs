namespace Sentinel.Core.Jobs;

/// <summary>싱글턴. 워커가 상태 전이 때 Publish → Blazor 대시보드가 구독.</summary>
public sealed class JobStatusNotifier : IJobStatusNotifier
{
    public event Action<JobRun>? Changed;

    public void Publish(JobRun run)
    {
        // Subscribers are invoked synchronously (e.g. the Blazor dashboard). Isolate each
        // handler so one throwing subscriber cannot break the others or fault the caller
        // (the worker loop). No logger is available here — a faulting subscriber is a UI-side
        // bug; the worker keeps running and logs at its own call sites where it matters.
        var handlers = Changed;
        if (handlers is null) return;
        foreach (var handler in handlers.GetInvocationList())
        {
            try { ((Action<JobRun>)handler)(run); }
            catch { /* swallow: a bad subscriber must not affect job processing */ }
        }
    }
}
