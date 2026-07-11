using System.Reflection;
using System.Runtime.Loader;

namespace Sentinel.Host.Composition;

/// <summary>플러그인 전용 ALC. 자기 폴더 의존성은 해석하되 공유 계약(Sentinel.Abstractions)은
/// 기본 ALC로 위임 → 플러그인의 ICapability가 host의 ICapability와 동일 타입이 된다(타입 동일성).</summary>
internal sealed class PluginLoadContext : AssemblyLoadContext
{
    private static readonly HashSet<string> Shared =
        new(StringComparer.OrdinalIgnoreCase) { "Sentinel.Abstractions" };

    private readonly AssemblyDependencyResolver _resolver;

    public PluginLoadContext(string pluginDllPath) : base(isCollectible: false)
        => _resolver = new AssemblyDependencyResolver(pluginDllPath);

    protected override Assembly? Load(AssemblyName name)
    {
        // 공유 계약 → null 반환 → 기본 ALC가 host의 사본 제공(타입 동일성). 그 외는 플러그인 폴더에서 해석.
        if (name.Name is not null && Shared.Contains(name.Name)) return null;
        var path = _resolver.ResolveAssemblyToPath(name);
        return path is null ? null : LoadFromAssemblyPath(path);
    }
}
