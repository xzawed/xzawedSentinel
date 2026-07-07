namespace Sentinel.Abstractions;

public interface IReportStore
{
    Task SaveAsync(string id, string capabilityId, string payloadJson, DateTimeOffset now, CancellationToken ct);
    Task<(string PayloadJson, DateTimeOffset CreatedAt)?> GetAsync(string id, CancellationToken ct);
}
