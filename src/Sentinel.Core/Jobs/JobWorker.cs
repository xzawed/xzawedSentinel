using System.Collections.Concurrent;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging;
using Sentinel.Abstractions;
using Sentinel.Core.Capabilities;
namespace Sentinel.Core.Jobs;

public sealed class JobWorker(
    IJobQueue queue,
    ICapabilityRegistry registry,
    IJobRunStore store,
    IJobStatusNotifier notifier,
    IClock clock,
    IServiceProvider services,
    ILogger<JobWorker> logger,
    ConcurrentDictionary<Guid, TaskCompletionSource<JobRun>> signals) : BackgroundService
{
    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        try
        {
            await foreach (var item in queue.DequeueAllAsync(stoppingToken))
                await ProcessItemAsync(item, stoppingToken);
        }
        finally
        {
            // Shutdown (or an unexpected fault) exited the loop. Release every pending awaiter
            // so no RunAndWaitAsync caller — including one that passed CancellationToken.None —
            // hangs forever waiting for a completion signal that will never come.
            foreach (var runId in signals.Keys)
                if (signals.TryRemove(runId, out var tcs))
                    tcs.TrySetCanceled(stoppingToken);
        }
    }

    private async Task ProcessItemAsync(JobItem item, CancellationToken stoppingToken)
    {
        JobRun? run;
        try
        {
            run = await store.GetAsync(item.RunId, stoppingToken);
        }
        catch (OperationCanceledException) when (stoppingToken.IsCancellationRequested)
        {
            // Clean shutdown: rethrow so the loop exits and the finally-drain releases awaiters.
            throw;
        }
        catch (Exception ex)
        {
            // Transient store fault while loading the run must not fault the loop (which would
            // stop the whole host). Log, release any pending awaiter so it fails fast rather than
            // hanging, and move on to the next queued item.
            logger.LogError(ex, "Failed to load job run {RunId} ({Cap})", item.RunId, item.CapabilityId);
            CompleteSignal(item.RunId, null);
            return;
        }

        if (run is null)
        {
            // Store inconsistency: the queued item has no persisted run. Release the pending
            // signal (if any) instead of leaking it so the caller fails fast rather than hanging.
            logger.LogError("Job {RunId} ({Cap}) had no persisted run; skipping", item.RunId, item.CapabilityId);
            CompleteSignal(item.RunId, null);
            return;
        }

        try
        {
            run.MarkRunning(clock.Now);
            await SafeUpdateAndNotify(run, stoppingToken);

            if (!registry.TryGet(item.CapabilityId, out var cap))
                throw new InvalidOperationException($"Unknown capability: {item.CapabilityId}");

            using var scope = services.CreateScope();
            var ctx = new CapabilityContext { Logger = logger, Services = scope.ServiceProvider };
            var result = await cap.ExecuteAsync(ctx, item.Input, stoppingToken);

            if (result.Status == CapabilityStatus.Succeeded)
                run.MarkSucceeded(clock.Now, result.ArtifactId);
            else
                run.MarkFailed(clock.Now, result.Error ?? "capability reported failure");
        }
        catch (OperationCanceledException) when (stoppingToken.IsCancellationRequested) { throw; }
        catch (Exception ex)
        {
            logger.LogError(ex, "Job {RunId} ({Cap}) failed", item.RunId, item.CapabilityId);
            run.MarkFailed(clock.Now, ex.Message);
        }

        // Terminal persist + notify must never fault the loop or leave the caller hung: persist
        // is fault-tolerant (rethrows only on shutdown) and the signal is ALWAYS completed.
        await SafeUpdateAndNotify(run, stoppingToken);
        CompleteSignal(run.Id, run);
    }

    /// <summary>
    /// Persist the run's current state and notify subscribers without letting a transient store
    /// error or a faulting subscriber kill the worker loop. Rethrows only when the store throws
    /// due to shutdown cancellation, so a clean stop still exits the loop.
    /// </summary>
    private async Task SafeUpdateAndNotify(JobRun run, CancellationToken ct)
    {
        try
        {
            await store.UpdateAsync(run, ct);
        }
        catch (OperationCanceledException) when (ct.IsCancellationRequested)
        {
            throw;
        }
        catch (Exception ex)
        {
            logger.LogError(ex, "Persisting job {RunId} state {Status} failed", run.Id, run.Status);
        }

        // Notifier is itself fault-isolated (per-subscriber try/catch), so this never throws.
        notifier.Publish(run);
    }

    /// <summary>
    /// Remove and complete a pending RunAndWaitAsync signal exactly once. Completes with the run
    /// when available, or faults it on store inconsistency so the caller does not hang.
    /// </summary>
    private void CompleteSignal(Guid runId, JobRun? run)
    {
        if (!signals.TryRemove(runId, out var tcs)) return;
        if (run is not null)
            tcs.TrySetResult(run);
        else
            tcs.TrySetException(new InvalidOperationException($"Job run {runId} was not found in the store."));
    }
}
