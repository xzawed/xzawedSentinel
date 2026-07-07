using System.Text.Json;
namespace Sentinel.Core.Jobs;

/// <summary>큐에 실리는 실행 단위(경량, 인메모리).</summary>
public sealed record JobItem(Guid RunId, string CapabilityId, JsonElement Input);
