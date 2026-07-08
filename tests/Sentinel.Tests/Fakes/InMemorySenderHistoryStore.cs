using System.Collections.Concurrent;
using Sentinel.Abstractions;
namespace Sentinel.Tests.Fakes;

public sealed class InMemorySenderHistoryStore : ISenderHistoryStore
{
    public ConcurrentDictionary<string, DateTimeOffset> Seen { get; } = new(StringComparer.OrdinalIgnoreCase);
    public Task<IReadOnlyCollection<string>> GetKnownAsync(CancellationToken ct = default)
        => Task.FromResult<IReadOnlyCollection<string>>(Seen.Keys.ToList());
    public Task RecordAsync(IEnumerable<string> addresses, DateTimeOffset now, CancellationToken ct = default)
    {
        foreach (var a in addresses.Where(a => !string.IsNullOrWhiteSpace(a)).Select(a => a.ToLowerInvariant()))
            Seen.TryAdd(a, now);
        return Task.CompletedTask;
    }
}
