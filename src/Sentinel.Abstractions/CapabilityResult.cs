using System.Text.Json;
namespace Sentinel.Abstractions;

public sealed record CapabilityResult(
    CapabilityStatus Status, JsonElement? Output, string? ArtifactId, string? Error)
{
    public static CapabilityResult Ok(JsonElement? output = null, string? artifactId = null)
        => new(CapabilityStatus.Succeeded, output, artifactId, null);

    public static CapabilityResult Fail(string error)
        => new(CapabilityStatus.Failed, null, null, error);
}
