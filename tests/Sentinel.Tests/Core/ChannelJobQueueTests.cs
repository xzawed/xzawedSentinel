using System.Text.Json;
using Sentinel.Core.Jobs;
using Xunit;

namespace Sentinel.Tests.Core;

public class ChannelJobQueueTests
{
    [Fact]
    public async Task Enqueued_items_are_dequeued_in_fifo_order()
    {
        var q = new ChannelJobQueue();
        var a = new JobItem(Guid.NewGuid(), "a", default);
        var b = new JobItem(Guid.NewGuid(), "b", default);
        await q.EnqueueAsync(a);
        await q.EnqueueAsync(b);

        using var cts = new CancellationTokenSource(TimeSpan.FromSeconds(5));
        var seen = new List<string>();
        await foreach (var item in q.DequeueAllAsync(cts.Token))
        {
            seen.Add(item.CapabilityId);
            if (seen.Count == 2) break;
        }
        Assert.Equal(new[] { "a", "b" }, seen);
    }
}
