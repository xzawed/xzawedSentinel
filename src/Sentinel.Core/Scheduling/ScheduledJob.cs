using System.Text.Json;
using Cronos;
namespace Sentinel.Core.Scheduling;

public sealed record ScheduledJob(string CapabilityId, string Cron, JsonElement Input, TimeZoneInfo TimeZone);

/// <summary>순수 cron 계산(테스트 용이). Cronos는 UTC/offset 입력을 요구한다.</summary>
public static class CronPlan
{
    public static TimeSpan NextDelay(string cron, DateTimeOffset from, TimeZoneInfo tz)
    {
        var expr = CronExpression.Parse(cron);
        DateTimeOffset? next = expr.GetNextOccurrence(from, tz);
        if (next is null) return Timeout.InfiniteTimeSpan;
        var delay = next.Value - from;
        return delay < TimeSpan.Zero ? TimeSpan.Zero : delay;
    }

    /// <summary>NextDelay와 동일한 파싱(5-field)으로 cron 유효성만 검사.</summary>
    public static bool IsValid(string cron)
    {
        if (string.IsNullOrWhiteSpace(cron)) return false;
        try { CronExpression.Parse(cron); return true; }
        catch (CronFormatException) { return false; }
    }
}
