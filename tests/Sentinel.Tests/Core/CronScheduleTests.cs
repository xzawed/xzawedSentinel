using Sentinel.Core.Scheduling;
using Xunit;

namespace Sentinel.Tests.Core;

public class CronScheduleTests
{
    [Fact]
    public void NextDelay_returns_time_until_next_daily_occurrence()
    {
        // 매일 09:00 UTC. 현재 08:30 UTC → 30분 후.
        var from = new DateTimeOffset(2026, 7, 7, 8, 30, 0, TimeSpan.Zero);
        var delay = CronPlan.NextDelay("0 9 * * *", from, TimeZoneInfo.Utc);
        Assert.Equal(TimeSpan.FromMinutes(30), delay);
    }

    [Fact]
    public void NextDelay_after_occurrence_rolls_to_next_day()
    {
        // 09:30, 다음 발생은 익일 09:00 → 23시간 30분.
        var from = new DateTimeOffset(2026, 7, 7, 9, 30, 0, TimeSpan.Zero);
        var delay = CronPlan.NextDelay("0 9 * * *", from, TimeZoneInfo.Utc);
        Assert.Equal(TimeSpan.FromHours(23) + TimeSpan.FromMinutes(30), delay);
    }

    [Theory]
    [InlineData("0 8 * * *", true)]
    [InlineData("*/5 * * * *", true)]
    [InlineData("not-a-cron", false)]
    [InlineData("0 8 * *", false)]   // 필드 부족
    [InlineData("", false)]
    [InlineData("   ", false)]
    public void IsValid_distinguishes_valid_and_invalid(string cron, bool expected)
        => Assert.Equal(expected, CronPlan.IsValid(cron));

    [Fact]
    public void IsValid_null_is_false()
        => Assert.False(CronPlan.IsValid(null!));
}
