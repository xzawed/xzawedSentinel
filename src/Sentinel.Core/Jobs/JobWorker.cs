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
        await foreach (var item in queue.DequeueAllAsync(stoppingToken))
        {
            var run = await store.GetAsync(item.RunId, stoppingToken);
            if (run is null) continue;
            try
            {
                run.MarkRunning(clock.Now);
                await store.UpdateAsync(run, stoppingToken);
                notifier.Publish(run);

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

            await store.UpdateAsync(run, stoppingToken);
            notifier.Publish(run);
            if (signals.TryRemove(run.Id, out var tcs)) tcs.TrySetResult(run);
        }
    }
}
