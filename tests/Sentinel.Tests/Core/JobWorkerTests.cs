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
        var store = new InMemoryJobRunStore();
        var (svc, worker) = Build(store, new JobStatusNotifier(), caps);
        return (svc, worker, store);
    }

    private static (JobService svc, JobWorker worker) Build(
        IJobRunStore store, JobStatusNotifier notifier, params Sentinel.Abstractions.ICapability[] caps)
    {
        var queue = new ChannelJobQueue();
        var registry = new CapabilityRegistry(caps);
        var clock = new FixedClock(new DateTimeOffset(2026, 7, 7, 9, 0, 0, TimeSpan.Zero));
        var services = new ServiceCollection().BuildServiceProvider();
        var svc = new JobService(queue, store, clock);
        var worker = new JobWorker(queue, registry, store, notifier, clock, services,
            Microsoft.Extensions.Logging.Abstractions.NullLogger<JobWorker>.Instance, svc.Signals);
        return (svc, worker);
    }

    /// <summary>Store whose terminal (Succeeded/Failed) UpdateAsync throws a bounded number of times.</summary>
    private sealed class ThrowingTerminalUpdateStore(int terminalThrows) : IJobRunStore
    {
        private readonly InMemoryJobRunStore _inner = new();
        private int _throwsRemaining = terminalThrows;

        public Task AddAsync(JobRun run, CancellationToken ct) => _inner.AddAsync(run, ct);

        public Task UpdateAsync(JobRun run, CancellationToken ct)
        {
            if (run.Status is RunStatus.Succeeded or RunStatus.Failed && _throwsRemaining > 0)
            {
                _throwsRemaining--;
                throw new InvalidOperationException("terminal update failed (simulated store fault)");
            }
            return _inner.UpdateAsync(run, ct);
        }

        public Task<JobRun?> GetAsync(Guid id, CancellationToken ct) => _inner.GetAsync(id, ct);
        public Task<IReadOnlyList<JobRun>> ListRecentAsync(int take, CancellationToken ct)
            => _inner.ListRecentAsync(take, ct);
    }

    /// <summary>Store whose GetAsync throws a bounded number of times (transient load fault).</summary>
    private sealed class ThrowingGetStore(int getThrows) : IJobRunStore
    {
        private readonly InMemoryJobRunStore _inner = new();
        private int _throwsRemaining = getThrows;

        public Task AddAsync(JobRun run, CancellationToken ct) => _inner.AddAsync(run, ct);
        public Task UpdateAsync(JobRun run, CancellationToken ct) => _inner.UpdateAsync(run, ct);

        public Task<JobRun?> GetAsync(Guid id, CancellationToken ct)
        {
            if (_throwsRemaining > 0)
            {
                _throwsRemaining--;
                throw new InvalidOperationException("GetAsync failed (simulated transient store fault)");
            }
            return _inner.GetAsync(id, ct);
        }

        public Task<IReadOnlyList<JobRun>> ListRecentAsync(int take, CancellationToken ct)
            => _inner.ListRecentAsync(take, ct);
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

    [Fact]
    public async Task Throwing_notifier_subscriber_does_not_break_run_or_worker()
    {
        var notifier = new JobStatusNotifier();
        // The Blazor dashboard subscribes synchronously; a faulting subscriber must not fault
        // the worker loop nor leave the awaiting caller hung.
        notifier.Changed += _ => throw new InvalidOperationException("subscriber boom");
        var (svc, worker) = Build(new InMemoryJobRunStore(), notifier,
            new FakeCapability("ok"), new FakeCapability("ok2"));
        using var cts = new CancellationTokenSource(TimeSpan.FromSeconds(5));
        await worker.StartAsync(cts.Token);

        var run = await svc.RunAndWaitAsync("ok", JsonSerializer.SerializeToElement(new { }), cts.Token);
        Assert.Equal(RunStatus.Succeeded, run.Status);

        // 워커가 죽지 않고 다음 잡을 계속 처리 (subscriber throw on every transition)
        var next = await svc.RunAndWaitAsync("ok2", JsonSerializer.SerializeToElement(new { }), cts.Token);
        Assert.Equal(RunStatus.Succeeded, next.Status);

        await worker.StopAsync(CancellationToken.None);
    }

    [Fact]
    public async Task Throwing_terminal_update_does_not_hang_caller_or_kill_loop()
    {
        // Terminal UpdateAsync throws once (transient store fault). The caller must still get a
        // completed run (no hang), and the worker loop must survive for the next job.
        var store = new ThrowingTerminalUpdateStore(terminalThrows: 1);
        var (svc, worker) = Build(store, new JobStatusNotifier(),
            new FakeCapability("ok"), new FakeCapability("ok2"));
        using var cts = new CancellationTokenSource(TimeSpan.FromSeconds(5));
        await worker.StartAsync(cts.Token);

        var run = await svc.RunAndWaitAsync("ok", JsonSerializer.SerializeToElement(new { }), cts.Token);
        Assert.Equal(RunStatus.Succeeded, run.Status);

        // 워커가 죽지 않고 다음 잡을 계속 처리 (store now persists normally)
        var next = await svc.RunAndWaitAsync("ok2", JsonSerializer.SerializeToElement(new { }), cts.Token);
        Assert.Equal(RunStatus.Succeeded, next.Status);

        await worker.StopAsync(CancellationToken.None);
    }

    [Fact]
    public async Task Throwing_get_does_not_hang_caller_or_kill_loop()
    {
        // GetAsync throws once (transient store fault) on the FIRST item, BEFORE the run is loaded.
        // The caller must not hang (it faults fast), and the worker loop must survive so a
        // subsequent good job still reaches Succeeded. A bounded CTS makes a regression fail fast.
        var store = new ThrowingGetStore(getThrows: 1);
        var (svc, worker) = Build(store, new JobStatusNotifier(),
            new FakeCapability("ok"), new FakeCapability("ok2"));
        using var cts = new CancellationTokenSource(TimeSpan.FromSeconds(5));
        await worker.StartAsync(cts.Token);

        // (a) The failing item's caller completes instead of hanging — a faulted TCS is fine.
        await Assert.ThrowsAsync<InvalidOperationException>(
            () => svc.RunAndWaitAsync("ok", JsonSerializer.SerializeToElement(new { }), cts.Token));

        // (b) The worker survived and still processes a subsequent good job to Succeeded.
        var next = await svc.RunAndWaitAsync("ok2", JsonSerializer.SerializeToElement(new { }), cts.Token);
        Assert.Equal(RunStatus.Succeeded, next.Status);

        await worker.StopAsync(CancellationToken.None);
    }
}
