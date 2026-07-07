using Microsoft.Extensions.Logging;
namespace Sentinel.Abstractions;

/// <summary>실행 시 기능에 주입되는 컨텍스트(로거 + 스코프된 서비스 접근).</summary>
public sealed class CapabilityContext
{
    public required ILogger Logger { get; init; }
    public required IServiceProvider Services { get; init; }
}
