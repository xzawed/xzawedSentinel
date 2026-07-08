using System.Text.Json;
namespace Sentinel.Abstractions;

/// <summary>플랫폼 확장 심. 구현체를 DI에 등록하면 REST·MCP·대시보드에 자동 노출된다.</summary>
public interface ICapability
{
    CapabilityDescriptor Descriptor { get; }
    Task<CapabilityResult> ExecuteAsync(CapabilityContext ctx, JsonElement input, CancellationToken ct);
}
