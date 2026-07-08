using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Sentinel.Abstractions;
namespace Sentinel.Modules.Mail;

public static class MailModuleServiceCollectionExtensions
{
    public static IServiceCollection AddMailModule(this IServiceCollection services, IConfiguration config)
    {
        services.Configure<ImapOptions>(config.GetSection(ImapOptions.SectionName));
        services.Configure<MailModuleOptions>(config.GetSection(MailModuleOptions.SectionName));
        services.AddSingleton<IMailSource, ImapMailSource>();
        services.AddSingleton<ICapability, MailAnalyzeCapability>();
        return services;
    }
}
