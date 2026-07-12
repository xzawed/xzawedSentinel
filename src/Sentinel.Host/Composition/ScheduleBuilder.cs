using System.Text.Json;
using Microsoft.Extensions.Logging;
using Sentinel.Core.Capabilities;
using Sentinel.Core.Scheduling;
namespace Sentinel.Host.Composition;

/// <summary>appsettings Schedules를 검증해 유효한 ScheduledJob만 만든다(fail-soft: 무효는 스킵·경고).</summary>
public static class ScheduleBuilder
{
    public static IReadOnlyList<ScheduledJob> Build(
        IEnumerable<ScheduleConfig> configs, ICapabilityRegistry registry, ILogger logger)
    {
        var jobs = new List<ScheduledJob>();
        var skipped = 0;
        foreach (var c in configs)
        {
            if (string.IsNullOrWhiteSpace(c.CapabilityId))
            { logger.LogWarning("Skipping schedule: missing CapabilityId."); skipped++; continue; }

            if (!registry.TryGet(c.CapabilityId, out _))
            { logger.LogWarning("Skipping schedule: unknown capability '{Cap}'.", c.CapabilityId); skipped++; continue; }

            if (!CronPlan.IsValid(c.Cron))
            { logger.LogWarning("Skipping schedule for '{Cap}': invalid cron '{Cron}'.", c.CapabilityId, c.Cron); skipped++; continue; }

            JsonElement input;
            try
            {
                using var doc = JsonDocument.Parse(string.IsNullOrWhiteSpace(c.Input) ? "{}" : c.Input);
                input = doc.RootElement.Clone();
            }
            catch (JsonException ex)
            { logger.LogWarning(ex, "Skipping schedule for '{Cap}': invalid Input JSON.", c.CapabilityId); skipped++; continue; }

            var tz = ResolveTimeZone(c.TimeZone, c.CapabilityId, logger);
            jobs.Add(new ScheduledJob(c.CapabilityId, c.Cron, input, tz));
        }
        logger.LogInformation("Loaded {Count} schedule(s); skipped {Skipped} invalid.", jobs.Count, skipped);
        return jobs;
    }

    private static TimeZoneInfo ResolveTimeZone(string? id, string cap, ILogger logger)
    {
        if (string.IsNullOrWhiteSpace(id)) return TimeZoneInfo.Local;
        try { return TimeZoneInfo.FindSystemTimeZoneById(id); }
        catch (Exception ex) when (ex is TimeZoneNotFoundException or InvalidTimeZoneException)
        {
            logger.LogWarning("Schedule for '{Cap}': unknown time zone '{Tz}', using Local.", cap, id);
            return TimeZoneInfo.Local;
        }
    }
}
