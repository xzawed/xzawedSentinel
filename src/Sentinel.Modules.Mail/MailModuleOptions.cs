namespace Sentinel.Modules.Mail;

public sealed class MailModuleOptions
{
    public const string SectionName = "MailModule";
    public int DefaultTopN { get; set; } = 20;
    public int DefaultLookbackDays { get; set; } = 30;
    public NotificationTrigger NotificationTrigger { get; set; } = NotificationTrigger.Always;
    public List<KeywordRuleConfig> Rules { get; set; } = new();
}

/// <summary>appsettings 바인딩용 (KeywordRule은 IReadOnlyList라 별도 config 타입).</summary>
public sealed class KeywordRuleConfig
{
    public string Category { get; set; } = "";
    public List<string> Keywords { get; set; } = new();
}
