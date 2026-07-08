using System.Text.Json;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging.Abstractions;
using Microsoft.Extensions.Options;
using Sentinel.Abstractions;
using Sentinel.Modules.Mail;
using Sentinel.Tests.Fakes;
using Xunit;

namespace Sentinel.Tests.Mail;

public class MailAnalyzeCapabilityNotifyTests
{
    private static (MailAnalyzeCapability cap, CapabilityContext ctx, RecordingNotifier notifier, InMemorySenderHistoryStore history)
        Build(NotificationTrigger trigger, IReadOnlyList<MailHeader> headers)
    {
        var notifier = new RecordingNotifier();
        var history = new InMemorySenderHistoryStore();
        var store = new InMemoryReportStore();
        var sp = new ServiceCollection()
            .AddSingleton<IReportStore>(store)
            .AddSingleton<ISenderHistoryStore>(history)
            .AddSingleton<INotifier>(notifier)
            .BuildServiceProvider();
        var ctx = new CapabilityContext { Logger = NullLogger.Instance, Services = sp };
        var opts = Options.Create(new MailModuleOptions { NotificationTrigger = trigger });
        var cap = new MailAnalyzeCapability(new FakeMailSource(headers), opts);
        return (cap, ctx, notifier, history);
    }

    private static JsonElement Input(bool notify) => JsonSerializer.SerializeToElement(new { topN = 10, notify });

    private static readonly MailHeader[] Headers =
    {
        MailHeader.FromAddress("a@x.com", "weekly newsletter", DateTimeOffset.UtcNow),
        MailHeader.FromAddress("b@y.com", "hi", DateTimeOffset.UtcNow),
    };

    [Fact]
    public async Task Notify_false_does_not_call_notifier()
    {
        var (cap, ctx, notifier, _) = Build(NotificationTrigger.Always, Headers);
        await cap.ExecuteAsync(ctx, Input(notify: false), default);
        Assert.Empty(notifier.Sent);
    }

    [Fact]
    public async Task Notify_true_always_sends_and_records_history()
    {
        var (cap, ctx, notifier, history) = Build(NotificationTrigger.Always, Headers);
        await cap.ExecuteAsync(ctx, Input(notify: true), default);
        Assert.Single(notifier.Sent);
        Assert.Contains("a@x.com", history.Seen.Keys);
        Assert.Contains("b@y.com", history.Seen.Keys);
    }

    [Fact]
    public async Task OnNewSenders_skips_when_no_new_senders()
    {
        var (cap, ctx, notifier, history) = Build(NotificationTrigger.OnNewSenders, Headers);
        // 이력에 이미 두 발신자가 있으면 신규 없음 → 미전송
        await history.RecordAsync(new[] { "a@x.com", "b@y.com" }, DateTimeOffset.UtcNow);
        await cap.ExecuteAsync(ctx, Input(notify: true), default);
        Assert.Empty(notifier.Sent);
    }

    [Fact]
    public async Task OnNewSenders_sends_when_new_present()
    {
        var (cap, ctx, notifier, _) = Build(NotificationTrigger.OnNewSenders, Headers);
        await cap.ExecuteAsync(ctx, Input(notify: true), default);   // 이력 비어있음 → 둘 다 신규
        Assert.Single(notifier.Sent);
    }

    [Fact]
    public async Task Notifier_failure_does_not_fail_run()
    {
        var (cap, ctx, notifier, _) = Build(NotificationTrigger.Always, Headers);
        notifier.Throw = true;
        var result = await cap.ExecuteAsync(ctx, Input(notify: true), default);
        Assert.Equal(CapabilityStatus.Succeeded, result.Status);   // best-effort
    }
}
