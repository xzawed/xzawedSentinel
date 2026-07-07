using System.Collections.Concurrent;
using Sentinel.Abstractions;
namespace Sentinel.Tests.Fakes;

public sealed class InMemoryReportStore : IReportStore
{
    public ConcurrentDictionary<string, string> Saved { get; } = new();
    public Task SaveAsync(string id, string capabilityId, string payloadJson, DateTimeOffset now, CancellationToken ct)
    { Saved[id] = payloadJson; return Task.CompletedTask; }
    public Task<(string PayloadJson, DateTimeOffset CreatedAt)?> GetAsync(string id, CancellationToken ct)
        => Task.FromResult(Saved.TryGetValue(id, out var p) ? (p, DateTimeOffset.UtcNow) : ((string, DateTimeOffset)?)null);
}
