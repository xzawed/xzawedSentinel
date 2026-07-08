namespace Sentinel.Modules.Notifications;

public sealed class TelegramOptions
{
    public const string SectionName = "Telegram";
    public string BotToken { get; set; } = "";   // secrets
    public string ChatId  { get; set; } = "";     // secrets
}
