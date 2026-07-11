using Microsoft.Extensions.DependencyInjection;
using Sentinel.Core.Scheduling;
using Xunit;

namespace Sentinel.Tests.Integration;

public class ScheduleBindingTests : IClassFixture<ScheduleBindingFactory>
{
    private readonly ScheduleBindingFactory _factory;
    public ScheduleBindingTests(ScheduleBindingFactory factory) => _factory = factory;

    [Fact]
    public void Host_boots_with_bad_schedule_and_loads_only_valid()
    {
        _ = _factory.CreateClient();   // 호스트 빌드/기동 — 잘못된 스케줄이 섞여도 크래시 없어야 함
        var schedules = _factory.Services.GetRequiredService<IReadOnlyList<ScheduledJob>>();

        Assert.Single(schedules);                      // 무효 cron 항목은 스킵
        Assert.Equal("mail.analyze", schedules[0].CapabilityId);
        Assert.Equal("0 8 * * *", schedules[0].Cron);
    }
}
