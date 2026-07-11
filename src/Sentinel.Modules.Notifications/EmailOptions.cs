namespace Sentinel.Modules.Notifications;

public sealed class EmailOptions
{
    public const string SectionName = "Email";
    public string SmtpHost { get; set; } = "";
    public int SmtpPort { get; set; } = 587;
    public string SmtpUser { get; set; } = "";
    public string SmtpPassword { get; set; } = "";   // secrets
    public string From { get; set; } = "";
    public string To { get; set; } = "";
}
