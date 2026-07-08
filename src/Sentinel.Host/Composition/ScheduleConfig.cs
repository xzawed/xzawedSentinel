namespace Sentinel.Host.Composition;

/// <summary>appsettings "Schedules" 항목. Input은 capability 입력 JSON 문자열.</summary>
public sealed class ScheduleConfig
{
    public string CapabilityId { get; set; } = "";
    public string Cron { get; set; } = "";
    public string Input { get; set; } = "{}";
}
