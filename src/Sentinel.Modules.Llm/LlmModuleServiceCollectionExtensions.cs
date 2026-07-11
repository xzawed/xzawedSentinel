using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Sentinel.Abstractions;
namespace Sentinel.Modules.Llm;

public static class LlmModuleServiceCollectionExtensions
{
    public static IServiceCollection AddLlmModule(this IServiceCollection services, IConfiguration config)
    {
        services.Configure<LlmOptions>(config.GetSection(LlmOptions.SectionName));
        // 키는 헤더(x-api-key)에 실림 → URL 로깅에 노출 없음 → RemoveAllLoggers 불필요(Telegram/Discord/Slack과 대비).
        services.AddHttpClient<ILlmClassifier, AnthropicClassifier>();
        return services;
    }
}
