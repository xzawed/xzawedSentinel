using System.Text.Json;
namespace Sentinel.Core.Jobs;

public interface IJobService
{
    Task<Guid> EnqueueAsync(string capabilityId, JsonElement input, CancellationToken ct = default);
    Task<JobRun> RunAndWaitAsync(string capabilityId, JsonElement input, CancellationToken ct = default);
}
