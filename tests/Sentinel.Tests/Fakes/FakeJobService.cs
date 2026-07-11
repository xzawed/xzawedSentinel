using System.Text.Json;
using Sentinel.Core.Jobs;
namespace Sentinel.Tests.Fakes;

public sealed class FakeJobService : IJobService
{
    public int EnqueueCount;
    public Task<Guid> EnqueueAsync(string capabilityId, JsonElement input, CancellationToken ct = default)
    { EnqueueCount++; return Task.FromResult(Guid.NewGuid()); }
    public Task<JobRun> RunAndWaitAsync(string capabilityId, JsonElement input, CancellationToken ct = default)
        => throw new NotSupportedException();
}
