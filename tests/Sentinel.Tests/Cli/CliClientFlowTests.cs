using System.Text.Json;
using Sentinel.Client;
using Sentinel.Tests.Integration;
using Xunit;

namespace Sentinel.Tests.Cli;

/// <summary>실 Host를 REST 전 구간으로 구동하는 엔드투엔드 테스트:
/// fake IMailSource + 임시 DB(<see cref="SentinelWebFactory"/>) 위에서 SentinelClient를 돌린다.</summary>
public class CliClientFlowTests(SentinelWebFactory factory) : IClassFixture<SentinelWebFactory>
{
    private readonly SentinelWebFactory _factory = factory;

    private static JsonElement Json(string s)
    {
        using var doc = JsonDocument.Parse(s);
        return doc.RootElement.Clone();
    }

    [Fact]
    public async Task List_run_report_flow_against_real_host()
    {
        var client = new SentinelClient(_factory.CreateClient());

        var caps = await client.ListCapabilitiesAsync();
        Assert.Contains(caps, c => c.Id == "mail.analyze");

        var run = await client.RunAsync("mail.analyze", Json("""{"topN":10}"""));
        Assert.Equal("Succeeded", run.Status);
        Assert.False(string.IsNullOrEmpty(run.ReportId));

        var report = await client.GetReportJsonAsync(run.ReportId!);
        Assert.False(string.IsNullOrWhiteSpace(report));
        using var doc = JsonDocument.Parse(report!);
        Assert.Equal(3, doc.RootElement.GetProperty("total").GetInt32());
    }

    [Fact]
    public async Task GetReport_returns_null_for_missing_report()
    {
        var client = new SentinelClient(_factory.CreateClient());

        var report = await client.GetReportJsonAsync("does-not-exist");

        Assert.Null(report);
    }
}
