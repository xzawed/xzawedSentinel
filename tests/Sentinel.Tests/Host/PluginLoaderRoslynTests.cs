using Microsoft.Extensions.Logging.Abstractions;
using Sentinel.Abstractions;
using Sentinel.Host.Composition;
using Xunit;

namespace Sentinel.Tests.Host;

/// <summary>공유 계약 실증: Roslyn으로 컴파일한 실 외부 DLL을 PluginLoadContext로 로드하면,
/// 그 안의 ICapability가 host의 ICapability로 assignable(= ALC가 Sentinel.Abstractions를 공유해
/// 타입 동일성이 유지됨)임을 증명한다.</summary>
public class PluginLoaderRoslynTests
{
    [Fact]
    public void Loads_real_dll_and_capability_shares_host_contract_type()
    {
        var dir = PluginCompiler.CompileHelloPluginToTempDir();
        try
        {
            var assemblies = PluginLoader.LoadFromDirectory(dir, NullLogger.Instance);
            Assert.Single(assemblies);

            var caps = PluginLoader.DiscoverCapabilities(assemblies, NullLogger.Instance);

            var cap = Assert.Single(caps);
            Assert.Equal("plugin.hello", cap.Descriptor.Id);
            // 핵심 단언: 외부 DLL이 로드한 인스턴스가 host의 ICapability 타입으로 인식된다.
            Assert.IsAssignableFrom<ICapability>(cap);
        }
        finally { TryDelete(dir); }
    }

    [Fact]
    public void Shared_guard_wins_when_plugin_folder_ships_its_own_abstractions_copy()
    {
        // 플러그인 폴더가 자기 Sentinel.Abstractions.dll 사본 + deps.json을 동봉 → resolver가 로컬 사본을
        // 해석할 수 있는 상황. PluginLoadContext.Shared 가드가 없으면 두 번째 Abstractions가 로드돼
        // 플러그인 ICapability가 host 타입과 달라져 DiscoverCapabilities가 0개를 반환한다. 가드가 host
        // 사본을 강제하므로 여기서 여전히 발견돼야 한다(가드 제거 시 RED로 검증됨).
        var dir = PluginCompiler.CompileHelloPluginWithLocalAbstractions();
        try
        {
            var caps = PluginLoader.DiscoverCapabilities(
                PluginLoader.LoadFromDirectory(dir, NullLogger.Instance), NullLogger.Instance);

            var cap = Assert.Single(caps);
            Assert.Equal("plugin.hello", cap.Descriptor.Id);
            Assert.IsAssignableFrom<ICapability>(cap);
        }
        finally { TryDelete(dir); }
    }

    // 비-collectible ALC가 로드한 DLL 파일을 잠그므로 정리는 best-effort(임시 폴더라 무해).
    private static void TryDelete(string dir)
    {
        try { Directory.Delete(dir, recursive: true); }
        catch { /* 파일 잠금 — 임시 폴더는 OS가 나중에 회수 */ }
    }
}
