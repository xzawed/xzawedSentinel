using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging;
using Sentinel.Core.Jobs;
namespace Sentinel.Core.Scheduling;

/// <summary>등록된 스케줄을 cron에 맞춰 큐에 넣는 프로듀서. 단일 워커가 소비.</summary>
public sealed class SchedulerWorker(
    IReadOnlyList<ScheduledJob> schedules,
    IJobService jobs,
    IClock clock,
    ILogger<SchedulerWorker> logger) : BackgroundService
{
    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        if (schedules.Count == 0) return;
        var tz = TimeZoneInfo.Local;
        var loops = schedules.Select(s => RunScheduleAsync(s, tz, stoppingToken));
        await Task.WhenAll(loops);
    }

    private async Task RunScheduleAsync(ScheduledJob job, TimeZoneInfo tz, CancellationToken ct)
    {
        try
        {
            while (!ct.IsCancellationRequested)
            {
                var delay = CronPlan.NextDelay(job.Cron, clock.Now, tz);
                if (delay == Timeout.InfiniteTimeSpan) return;
                try { await Task.Delay(delay, ct); }
                catch (OperationCanceledException) { return; }
                try { await jobs.EnqueueAsync(job.CapabilityId, job.Input, ct); }
                catch (OperationCanceledException) when (ct.IsCancellationRequested) { return; }
                catch (Exception ex) { logger.LogError(ex, "Failed to enqueue scheduled {Cap}", job.CapabilityId); }
            }
        }
        catch (OperationCanceledException) when (ct.IsCancellationRequested) { /* 종료 */ }
        catch (Exception ex)
        {
            logger.LogError(ex, "Schedule loop for {Cap} terminated unexpectedly.", job.CapabilityId);
        }
    }
}
