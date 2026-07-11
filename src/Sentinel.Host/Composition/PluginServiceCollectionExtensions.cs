using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using Sentinel.Abstractions;

namespace Sentinel.Host.Composition;

/// <summary>결과 래퍼 — plugins/ 폴더에서 발견된 ICapability 목록. 빈 목록이면 플러그인 없음(옵트인).</summary>
public sealed class PluginCapabilities
{
    public IReadOnlyList<ICapability> Items { get; }
    public PluginCapabilities(IReadOnlyList<ICapability> items) => Items = items;
}

/// <summary>plugins/ 폴더의 외부 DLL에서 ICapability를 로드·발견해 DI에 등록.
/// 옵트인(폴더 없으면 no-op) · fail-soft(불량 DLL/타입은 스킵). ⚠️ 플러그인은 전체 신뢰로 실행된다 —
/// 신뢰하는 플러그인만 설치할 것(플러그인은 host가 할 수 있는 모든 것을 할 수 있다).</summary>
public static class PluginServiceCollectionExtensions
{
    public static IServiceCollection AddPlugins(this IServiceCollection services, IConfiguration config)
    {
        // 로딩은 resolution 시점으로 지연한다 — config(예: 테스트가 주입한 Plugins:Directory)는
        // 호스트 빌드가 끝난 뒤에야 최종 확정되므로, 등록 시점에 즉시 읽으면 놓친다(Schedules 바인딩과 동일 패턴).
        services.AddSingleton(sp =>
        {
            var opts = config.GetSection(PluginOptions.SectionName).Get<PluginOptions>() ?? new PluginOptions();
            var dir = Path.IsPathRooted(opts.Directory)
                ? opts.Directory
                : Path.Combine(AppContext.BaseDirectory, opts.Directory);

            var logger = sp.GetRequiredService<ILoggerFactory>().CreateLogger("Sentinel.Plugins");
            var caps = PluginLoader.DiscoverCapabilities(PluginLoader.LoadFromDirectory(dir, logger), logger);
            logger.LogInformation("Loaded {Count} plugin capability(ies) from {Dir}.", caps.Count, dir);
            return new PluginCapabilities(caps);
        });
        return services;
    }
}
