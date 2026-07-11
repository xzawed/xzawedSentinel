namespace Sentinel.Modules.Notifications;

public sealed class SlackOptions
{
    public const string SectionName = "Slack";
    public string WebhookUrl { get; set; } = "";   // secrets
}
