using System.Collections.Concurrent;
using Sentinel.Abstractions;
namespace Sentinel.Tests.Fakes;

public sealed class InMemorySenderHistoryStore : ISenderHistoryStore
{
    public ConcurrentDictionary<string, DateTimeOffset> Seen { get; } = new(StringComparer.OrdinalIgnoreCase);
    public Task<IReadOnlyCollection<string>> GetKnownSubsetAsync(
        IReadOnlyCollection<string> candidates, CancellationToken ct = default)
    {
        IReadOnlyCollection<string> result = candidates
            .Where(a => !string.IsNullOrWhiteSpace(a))
            .Select(a => a.ToLowerInvariant())
            .Distinct()
            .Where(Seen.ContainsKey)
            .ToList();
        return Task.FromResult(result);
    }
    public Task RecordAsync(IEnumerable<string> addresses, DateTimeOffset now, CancellationToken ct = default)
    {
        foreach (var a in addresses.Where(a => !string.IsNullOrWhiteSpace(a)).Select(a => a.ToLowerInvariant()))
            Seen.TryAdd(a, now);
        return Task.CompletedTask;
    }
}
