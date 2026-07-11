using System.Text.Json;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging.Abstractions;
using Microsoft.Extensions.Options;
using Sentinel.Abstractions;
using Sentinel.Modules.Mail;
using Sentinel.Tests.Fakes;
using Xunit;

namespace Sentinel.Tests.Mail;

public class MailAnalyzeCapabilityFanoutTests
{
    private sealed class RecordingNotifier : INotifier
    {
        public int Calls;
        public Task SendAsync(NotificationMessage message, CancellationToken ct = default)
        { Calls++; return Task.CompletedTask; }
    }

    private sealed class ThrowingNotifier : INotifier
    {
        public int Calls;
        public Task SendAsync(NotificationMessage message, CancellationToken ct = default)
        { Calls++; throw new InvalidOperationException("boom"); }
    }

    private static CapabilityContext Ctx(params INotifier[] notifiers)
    {
        var services = new ServiceCollection();
        foreach (var n in notifiers) services.AddSingleton(n);
        services.AddSingleton<IReportStore>(new InMemoryReportStore());
        return new CapabilityContext { Logger = NullLogger.Instance, Services = services.BuildServiceProvider() };
    }

    [Fact]
    public async Task Fans_out_to_all_notifiers_and_one_failure_does_not_stop_others_or_the_run()
    {
        var ok = new RecordingNotifier();
        var bad = new ThrowingNotifier();
        var cap = new MailAnalyzeCapability(
            new FakeMailSource(new[] { MailHeader.FromAddress("a@x.com", "hi", DateTimeOffset.UtcNow) }),
            Options.Create(new MailModuleOptions { NotificationTrigger = NotificationTrigger.Always }));

        var input = JsonSerializer.SerializeToElement(new { topN = 10, notify = true });
        var result = await cap.ExecuteAsync(Ctx(bad, ok), input, default);

        Assert.Equal(CapabilityStatus.Succeeded, result.Status);  // 채널 실패가 잡을 죽이지 않음
        Assert.Equal(1, ok.Calls);          // 정상 채널은 여전히 수신
        Assert.Equal(1, bad.Calls);         // 던진 채널도 호출됨
    }
}
