using System.Text.Json;
namespace Sentinel.Core.Jobs;

/// <summary>기능 실행을 큐에 적재(EnqueueAsync)하거나 완료까지 대기(RunAndWaitAsync)하는 진입점.</summary>
public interface IJobService
{
    Task<Guid> EnqueueAsync(string capabilityId, JsonElement input, CancellationToken ct = default);
    Task<JobRun> RunAndWaitAsync(string capabilityId, JsonElement input, CancellationToken ct = default);
}
