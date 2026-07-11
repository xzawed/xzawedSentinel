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
        services.Configure<DiscordOptions>(config.GetSection(DiscordOptions.SectionName));
        services.AddHttpClient<INotifier, DiscordNotifier>().RemoveAllLoggers();
        services.Configure<EmailOptions>(config.GetSection(EmailOptions.SectionName));
        services.AddSingleton<IEmailSender, MailKitEmailSender>();
        services.AddSingleton<INotifier, EmailNotifier>();
        services.Configure<SlackOptions>(config.GetSection(SlackOptions.SectionName));
        services.AddHttpClient<INotifier, SlackNotifier>().RemoveAllLoggers();
        return services;
    }
}
