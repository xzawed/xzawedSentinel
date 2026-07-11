namespace Sentinel.Modules.Mail;

public sealed class MailModuleOptions
{
    public const string SectionName = "MailModule";
    public int DefaultTopN { get; set; } = 20;
    public int DefaultLookbackDays { get; set; } = 30;
    public NotificationTrigger NotificationTrigger { get; set; } = NotificationTrigger.Always;
    /// <summary>설정 시 다이제스트에 대시보드 리포트 링크(<c>{DashboardBaseUrl}/report/{reportId}</c>)를 덧붙인다. 비밀 아님(URL). 미설정 시 링크 생략.</summary>
    public string DashboardBaseUrl { get; set; } = "";
    public List<KeywordRuleConfig> Rules { get; set; } = new();
}

/// <summary>appsettings 바인딩용 (KeywordRule은 IReadOnlyList라 별도 config 타입).</summary>
public sealed class KeywordRuleConfig
{
    public string Category { get; set; } = "";
    public List<string> Keywords { get; set; } = new();
}
