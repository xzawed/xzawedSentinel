namespace Sentinel.Core.Jobs;
public interface IJobStatusNotifier { event Action<JobRun>? Changed; void Publish(JobRun run); }
