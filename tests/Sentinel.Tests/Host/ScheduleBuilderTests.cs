using System.Text.Json;
using Microsoft.Extensions.Logging.Abstractions;
using Sentinel.Abstractions;
using Sentinel.Core.Capabilities;
using Sentinel.Core.Scheduling;
using Sentinel.Host.Composition;
using Sentinel.Tests.Fakes;
using Xunit;

namespace Sentinel.Tests.Host;

public class ScheduleBuilderTests
{
    private static ICapabilityRegistry Registry() => new CapabilityRegistry(new[] { new FakeCapability("test.cap") });

    private static IReadOnlyList<ScheduledJob> Build(params ScheduleConfig[] configs)
        => ScheduleBuilder.Build(configs, Registry(), NullLogger.Instance);

    [Fact]
    public void Valid_config_is_included_with_parsed_input()
    {
        var jobs = Build(new ScheduleConfig { CapabilityId = "test.cap", Cron = "0 8 * * *", Input = "{\"topN\":10}" });
        Assert.Single(jobs);
        Assert.Equal("test.cap", jobs[0].CapabilityId);
        Assert.Equal("0 8 * * *", jobs[0].Cron);
        Assert.Equal(10, jobs[0].Input.GetProperty("topN").GetInt32());
    }

    [Fact]
    public void Unknown_capability_is_skipped()
        => Assert.Empty(Build(new ScheduleConfig { CapabilityId = "does.not.exist", Cron = "0 8 * * *", Input = "{}" }));

    [Fact]
    public void Invalid_cron_is_skipped()
        => Assert.Empty(Build(new ScheduleConfig { CapabilityId = "test.cap", Cron = "not-a-cron", Input = "{}" }));

    [Fact]
    public void Invalid_input_json_is_skipped()
        => Assert.Empty(Build(new ScheduleConfig { CapabilityId = "test.cap", Cron = "0 8 * * *", Input = "{not json" }));

    [Fact]
    public void Mixed_keeps_only_valid()
    {
        var jobs = Build(
            new ScheduleConfig { CapabilityId = "test.cap", Cron = "0 8 * * *", Input = "{}" },   // good
            new ScheduleConfig { CapabilityId = "nope",     Cron = "0 8 * * *", Input = "{}" },   // unknown cap
            new ScheduleConfig { CapabilityId = "test.cap", Cron = "bad",       Input = "{}" },   // bad cron
            new ScheduleConfig { CapabilityId = "test.cap", Cron = "0 8 * * *", Input = "{bad" });// bad json
        Assert.Single(jobs);
        Assert.Equal("test.cap", jobs[0].CapabilityId);
    }

    [Fact]
    public void Empty_input_defaults_to_object()
    {
        var jobs = Build(new ScheduleConfig { CapabilityId = "test.cap", Cron = "0 8 * * *", Input = "" });
        Assert.Single(jobs);
        Assert.Equal(JsonValueKind.Object, jobs[0].Input.ValueKind);
    }

    [Fact]
    public void Empty_configs_returns_empty()
        => Assert.Empty(Build());

    [Fact]
    public void Build_resolves_valid_timezone()
    {
        var reg = new CapabilityRegistry(new[] { (ICapability)new FakeCapability("cap.a") });
        var cfgs = new[] { new ScheduleConfig { CapabilityId = "cap.a", Cron = "0 8 * * *", Input = "{}", TimeZone = "UTC" } };
        var jobs = ScheduleBuilder.Build(cfgs, reg, NullLogger.Instance);
        Assert.Single(jobs);
        Assert.Equal(TimeZoneInfo.Utc, jobs[0].TimeZone);
    }

    [Fact]
    public void Build_falls_back_to_local_on_missing_or_invalid_timezone()
    {
        var reg = new CapabilityRegistry(new[] { (ICapability)new FakeCapability("cap.a") });
        var cfgs = new[]
        {
            new ScheduleConfig { CapabilityId = "cap.a", Cron = "0 8 * * *", Input = "{}", TimeZone = null },
            new ScheduleConfig { CapabilityId = "cap.a", Cron = "0 9 * * *", Input = "{}", TimeZone = "Not/AZone" },
        };
        var jobs = ScheduleBuilder.Build(cfgs, reg, NullLogger.Instance);
        Assert.Equal(2, jobs.Count);
        Assert.All(jobs, j => Assert.Equal(TimeZoneInfo.Local, j.TimeZone));
    }
}
