using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using Sentinel.Abstractions;

namespace Sentinel.Host.Composition;

/// <summary>plugins/ 폴더의 외부 DLL에서 ICapability를 로드·발견해 DI에 인스턴스로 등록.
/// 옵트인(폴더 없으면 no-op) · fail-soft(불량 DLL/타입은 스킵). ⚠️ 플러그인은 전체 신뢰로 실행된다 —
/// 신뢰하는 플러그인만 설치할 것(플러그인은 host가 할 수 있는 모든 것을 할 수 있다).</summary>
public static class PluginServiceCollectionExtensions
{
    public static IServiceCollection AddPlugins(this IServiceCollection services, IConfiguration config)
    {
        var opts = config.GetSection(PluginOptions.SectionName).Get<PluginOptions>() ?? new PluginOptions();
        var dir = Path.IsPathRooted(opts.Directory)
            ? opts.Directory
            : Path.Combine(AppContext.BaseDirectory, opts.Directory);

        // 호스트 로깅 구성 전이므로 부트스트랩 콘솔 로거 사용.
        using var lf = LoggerFactory.Create(b => b.AddConsole());
        var logger = lf.CreateLogger("Sentinel.Plugins");

        var caps = PluginLoader.DiscoverCapabilities(PluginLoader.LoadFromDirectory(dir, logger), logger);
        foreach (var cap in caps) services.AddSingleton<ICapability>(cap);   // 이미 생성된 인스턴스 등록
        logger.LogInformation("Loaded {Count} plugin capability(ies) from {Dir}.", caps.Count, dir);
        return services;
    }
}
