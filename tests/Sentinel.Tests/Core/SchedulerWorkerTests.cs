using Microsoft.Extensions.Logging.Abstractions;
using Sentinel.Core.Jobs;
using Sentinel.Core.Scheduling;
using Sentinel.Tests.Fakes;
using Xunit;

namespace Sentinel.Tests.Core;

public class SchedulerWorkerTests
{
    [Fact]
    public async Task Worker_isolates_invalid_cron_schedule_from_host_task()
    {
        // 무효 cron을 가진 ScheduledJob이 워커에 들어와도(검증 우회 가정) 스케줄 루프의 예외가
        // BackgroundService.ExecuteTask(= Task.WhenAll)를 fault시키면 안 된다.
        // ExecuteTask가 Faulted면 Generic Host의 기본 StopHost 동작으로 전체 호스트가 종료된다.
        var jobs = new FakeJobService();
        var worker = new SchedulerWorker(
            new[] { new ScheduledJob("test.cap", "not-a-valid-cron", default, TimeZoneInfo.Utc) },
            jobs,
            new FixedClock(new DateTimeOffset(2026, 7, 8, 9, 0, 0, TimeSpan.Zero)),
            NullLogger<SchedulerWorker>.Instance);

        await worker.StartAsync(CancellationToken.None);

        // 무효 cron의 fault는 StartAsync 반환 직후 한 틱 뒤에 비동기로 ExecuteTask로 전파된다.
        // ExecuteTask가 정착(완료)할 때까지 기다린 뒤 관찰해야 한다 — StopAsync를 먼저 부르면
        // 그 토큰 취소가 아직 정착 안 된 fault를 Canceled로 덮어써 IsFaulted를 가린다.
        // Delay는 hang 방지용 상한일 뿐(예외는 CPU-only라 즉시 정착). 상한에 먼저 걸리면
        // settled != ExecuteTask 이므로 아래 Assert.Same이 조용한 false-green 대신 큰 소리로 실패한다.
        var settled = await Task.WhenAny(worker.ExecuteTask!, Task.Delay(TimeSpan.FromSeconds(2)));
        Assert.Same(worker.ExecuteTask, settled);   // 상한이 아니라 ExecuteTask가 실제로 정착했는지 보장
        _ = worker.ExecuteTask!.Exception;          // fault를 관찰해 UnobservedTaskException을 남기지 않음
        await worker.StopAsync(CancellationToken.None);

        Assert.False(worker.ExecuteTask!.IsFaulted,
            "per-schedule failure must be isolated, not fault the host's ExecuteTask");
        Assert.Equal(0, jobs.EnqueueCount);   // 무효 cron → enqueue 도달 안 함
    }

    [Fact]
    public async Task Worker_with_zero_schedules_completes_immediately_without_enqueuing()
    {
        // P4-7: 스케줄 0건이면 ExecuteAsync가 즉시 반환(Task.WhenAll(빈 시퀀스))되어야 한다.
        var jobs = new FakeJobService();
        var worker = new SchedulerWorker(
            Array.Empty<ScheduledJob>(),
            jobs,
            new FixedClock(new DateTimeOffset(2026, 7, 8, 9, 0, 0, TimeSpan.Zero)),
            NullLogger<SchedulerWorker>.Instance);

        await worker.StartAsync(CancellationToken.None);

        var settled = await Task.WhenAny(worker.ExecuteTask!, Task.Delay(TimeSpan.FromSeconds(2)));
        Assert.Same(worker.ExecuteTask, settled);
        await worker.StopAsync(CancellationToken.None);

        Assert.True(worker.ExecuteTask!.IsCompletedSuccessfully);
        Assert.Equal(0, jobs.EnqueueCount);
    }
}
