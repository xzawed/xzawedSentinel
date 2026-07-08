using System.Collections.Concurrent;
using Sentinel.Abstractions;
namespace Sentinel.Tests.Fakes;

public sealed class RecordingNotifier : INotifier
{
    public ConcurrentQueue<string> Sent { get; } = new();
    public bool Throw { get; set; }
    public Task SendAsync(NotificationMessage message, CancellationToken ct = default)
    {
        if (Throw) throw new InvalidOperationException("notify failed");
        Sent.Enqueue(message.Text);
        return Task.CompletedTask;
    }
}
