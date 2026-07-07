using System.Text.Json;
using Microsoft.Extensions.DependencyInjection;
using Sentinel.Core.Capabilities;
using Sentinel.Core.Jobs;
using Sentinel.Tests.Fakes;
using Xunit;

namespace Sentinel.Tests.Core;

public class JobWorkerTests
{
    private static (JobService svc, JobWorker worker, InMemoryJobRunStore store) Build(params Sentinel.Abstractions.ICapability[] caps)
    {
        var queue = new ChannelJobQueue();
        var store = new InMemoryJobRunStore();
        var registry = new CapabilityRegistry(caps);
        var clock = new FixedClock(new DateTimeOffset(2026, 7, 7, 9, 0, 0, TimeSpan.Zero));
        var notifier = new JobStatusNotifier();
        var services = new ServiceCollection().BuildServiceProvider();
        var svc = new JobService(queue, store, clock);
        var worker = new JobWorker(queue, registry, store, notifier, clock, services,
            Microsoft.Extensions.Logging.Abstractions.NullLogger<JobWorker>.Instance, svc.Signals);
        return (svc, worker, store);
    }

    [Fact]
    public async Task RunAndWait_executes_capability_and_reaches_succeeded()
    {
        var cap = new FakeCapability("ok", _ => Sentinel.Abstractions.CapabilityResult.Ok(artifactId: "rep-9"));
        var (svc, worker, _) = Build(cap);
        using var cts = new CancellationTokenSource(TimeSpan.FromSeconds(5));
        await worker.StartAsync(cts.Token);

        var run = await svc.RunAndWaitAsync("ok", JsonSerializer.SerializeToElement(new { }), cts.Token);

        Assert.Equal(RunStatus.Succeeded, run.Status);
        Assert.Equal("rep-9", run.ReportId);
        await worker.StopAsync(CancellationToken.None);
    }

    [Fact]
    public async Task Failing_capability_marks_run_failed_and_worker_survives()
    {
        var bad = new FakeCapability("bad", _ => throw new InvalidOperationException("kaboom"));
        var good = new FakeCapability("good");
        var (svc, worker, _) = Build(bad, good);
        using var cts = new CancellationTokenSource(TimeSpan.FromSeconds(5));
        await worker.StartAsync(cts.Token);

        var failed = await svc.RunAndWaitAsync("bad", JsonSerializer.SerializeToElement(new { }), cts.Token);
        Assert.Equal(RunStatus.Failed, failed.Status);
        Assert.Contains("kaboom", failed.Error);

        // 워커가 죽지 않고 다음 잡을 계속 처리
        var ok = await svc.RunAndWaitAsync("good", JsonSerializer.SerializeToElement(new { }), cts.Token);
        Assert.Equal(RunStatus.Succeeded, ok.Status);
        await worker.StopAsync(CancellationToken.None);
    }

    [Fact]
    public async Task Unknown_capability_fails_the_run()
    {
        var (svc, worker, _) = Build(new FakeCapability("x"));
        using var cts = new CancellationTokenSource(TimeSpan.FromSeconds(5));
        await worker.StartAsync(cts.Token);
        var run = await svc.RunAndWaitAsync("missing", JsonSerializer.SerializeToElement(new { }), cts.Token);
        Assert.Equal(RunStatus.Failed, run.Status);
        await worker.StopAsync(CancellationToken.None);
    }
}
