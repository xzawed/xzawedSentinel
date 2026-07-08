using System.Text.Json;
namespace Sentinel.Abstractions;

/// <summary>기능의 자기서술. InputSchema는 JSON Schema 2020-12 (type:"object").</summary>
public sealed record CapabilityDescriptor(
    string Id, string Name, string Description, JsonElement InputSchema);
