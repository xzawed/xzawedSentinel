using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using Xunit;

namespace Sentinel.Tests.Integration;

public class RestFlowTests(SentinelWebFactory factory) : IClassFixture<SentinelWebFactory>
{
    private readonly SentinelWebFactory _factory = factory;

    [Fact]
    public async Task Capabilities_endpoint_lists_mail_analyze()
    {
        var client = _factory.CreateClient();
        var doc = await client.GetFromJsonAsync<JsonElement>("/api/capabilities");
        var ids = doc.EnumerateArray().Select(e => e.GetProperty("id").GetString()).ToArray();
        Assert.Contains("mail.analyze", ids);
    }

    [Fact]
    public async Task Run_then_fetch_report_returns_expected_stats()
    {
        var client = _factory.CreateClient();

        var runResp = await client.PostAsJsonAsync("/api/capabilities/mail.analyze/run", new { topN = 10 });
        runResp.EnsureSuccessStatusCode();
        var run = await runResp.Content.ReadFromJsonAsync<JsonElement>();
        Assert.Equal("Succeeded", run.GetProperty("status").GetString());
        var reportId = run.GetProperty("reportId").GetString();
        Assert.False(string.IsNullOrEmpty(reportId));

        var report = await client.GetFromJsonAsync<JsonElement>($"/api/reports/{reportId}");
        Assert.Equal(3, report.GetProperty("total").GetInt32());
        // 발신자 a@x.com이 2건으로 최상위 (직렬화 키 계약: PascalCase Address/Count)
        var topSender = report.GetProperty("topSenders")[0];
        Assert.Equal("a@x.com", topSender.GetProperty("Address").GetString());
        Assert.Equal(2, topSender.GetProperty("Count").GetInt32());
        // 도메인 x.com이 2건
        Assert.Equal("x.com", report.GetProperty("topDomains")[0].GetProperty("Domain").GetString());
    }

    [Fact]
    public async Task Unknown_capability_returns_404()
    {
        var client = _factory.CreateClient();
        var resp = await client.PostAsJsonAsync("/api/capabilities/does.not.exist/run", new { });
        Assert.Equal(HttpStatusCode.NotFound, resp.StatusCode);
    }
}
