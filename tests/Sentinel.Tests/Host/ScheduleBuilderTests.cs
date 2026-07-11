using System.Text.Json;
using Microsoft.Extensions.Logging.Abstractions;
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
}
