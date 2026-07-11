using System.Reflection;
using System.Text.Json;
using Microsoft.Extensions.Logging.Abstractions;
using Sentinel.Abstractions;
using Sentinel.Host.Composition;
using Xunit;

namespace Sentinel.Tests.Host;

/// <summary>DLL 없이 인메모리로 DiscoverCapabilities 검증 — 이 테스트 어셈블리를 주입해
/// 아래 테스트용 capability 타입들을 반사로 발견/스킵하는지 확인(fail-soft).</summary>
public class PluginLoaderDiscoverTests
{
    private static readonly Assembly ThisAssembly = typeof(PluginLoaderDiscoverTests).Assembly;

    [Fact]
    public void Discovers_concrete_parameterless_capability()
    {
        var caps = PluginLoader.DiscoverCapabilities(new[] { ThisAssembly }, NullLogger.Instance);
        Assert.Contains(caps, c => c.Descriptor.Id == "test.sample");
    }

    [Fact]
    public void Skips_abstract_and_interface_types()
    {
        var caps = PluginLoader.DiscoverCapabilities(new[] { ThisAssembly }, NullLogger.Instance);
        // 추상 기반 타입은 인스턴스화되지 않으므로 그 어떤 descriptor도 "test.abstract"가 될 수 없다.
        Assert.DoesNotContain(caps, c => c.Descriptor.Id == "test.abstract");
    }

    [Fact]
    public void Throwing_ctor_is_skipped_but_others_kept()
    {
        var caps = PluginLoader.DiscoverCapabilities(new[] { ThisAssembly }, NullLogger.Instance);
        // 생성자에서 throw하는 타입은 스킵되지만, 정상 타입은 여전히 발견된다(fail-soft).
        Assert.Contains(caps, c => c.Descriptor.Id == "test.sample");
        Assert.DoesNotContain(caps, c => c.Descriptor.Id == "test.throwing");
    }

    [Fact]
    public void Empty_input_yields_empty()
    {
        var caps = PluginLoader.DiscoverCapabilities(Array.Empty<Assembly>(), NullLogger.Instance);
        Assert.Empty(caps);
    }
}

/// <summary>정상 파라미터리스 플러그인 capability(발견되어야 함).</summary>
public sealed class SamplePluginCapability : ICapability
{
    public CapabilityDescriptor Descriptor { get; } =
        new("test.sample", "Sample", "in-memory discovery sample", SchemaBuilder.Object());

    public Task<CapabilityResult> ExecuteAsync(CapabilityContext ctx, JsonElement input, CancellationToken ct)
        => Task.FromResult(CapabilityResult.Ok());
}

/// <summary>생성자에서 throw — 인스턴스화 실패 → fail-soft 스킵되어야 함.</summary>
public sealed class ThrowingPluginCapability : ICapability
{
    public ThrowingPluginCapability() => throw new InvalidOperationException("boom");

    public CapabilityDescriptor Descriptor => new("test.throwing", "Throwing", "never instantiates", SchemaBuilder.Object());

    public Task<CapabilityResult> ExecuteAsync(CapabilityContext ctx, JsonElement input, CancellationToken ct)
        => Task.FromResult(CapabilityResult.Ok());
}

/// <summary>추상 ICapability — 인스턴스화 대상이 아니어야 함(스킵).</summary>
public abstract class AbstractPluginCapability : ICapability
{
    public CapabilityDescriptor Descriptor => new("test.abstract", "Abstract", "abstract", SchemaBuilder.Object());

    public abstract Task<CapabilityResult> ExecuteAsync(CapabilityContext ctx, JsonElement input, CancellationToken ct);
}
