using System.Threading.Channels;
namespace Sentinel.Core.Jobs;

/// <summary>인메모리 단일소비자 큐. 스케줄러·온디맨드 호출이 동일 인스턴스에 기록.</summary>
public sealed class ChannelJobQueue : IJobQueue
{
    private readonly Channel<JobItem> _channel =
        Channel.CreateUnbounded<JobItem>(new UnboundedChannelOptions { SingleReader = true });

    public ValueTask EnqueueAsync(JobItem item, CancellationToken ct = default)
        => _channel.Writer.WriteAsync(item, ct);

    public IAsyncEnumerable<JobItem> DequeueAllAsync(CancellationToken ct)
        => _channel.Reader.ReadAllAsync(ct);
}
