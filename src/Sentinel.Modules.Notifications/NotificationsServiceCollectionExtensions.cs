using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Sentinel.Abstractions;
namespace Sentinel.Modules.Notifications;

public static class NotificationsServiceCollectionExtensions
{
    public static IServiceCollection AddNotifications(this IServiceCollection services, IConfiguration config)
    {
        services.Configure<TelegramOptions>(config.GetSection(TelegramOptions.SectionName));
        services.AddHttpClient<INotifier, TelegramNotifier>().RemoveAllLoggers();
        return services;
    }
}
