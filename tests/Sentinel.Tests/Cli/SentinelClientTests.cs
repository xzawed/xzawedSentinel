using System.Net;
using System.Text.Json;
using Sentinel.Client;
using Xunit;

namespace Sentinel.Tests.Cli;

public class SentinelClientTests
{
    private sealed class CapturingHandler : HttpMessageHandler
    {
        public HttpRequestMessage? Request;
        public string? Body;
        public int Calls;
        public HttpStatusCode Status = HttpStatusCode.OK;
        public string ResponseJson = "{}";

        protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken ct)
        {
            Calls++;
            Request = request;
            Body = request.Content is null ? null : await request.Content.ReadAsStringAsync(ct);
            return new HttpResponseMessage(Status)
            {
                Content = new StringContent(ResponseJson),
            };
        }
    }

    private static SentinelClient New(CapturingHandler h)
        => new(new HttpClient(h) { BaseAddress = new Uri("http://localhost:5034/") });

    private static JsonElement Json(string s)
    {
        using var doc = JsonDocument.Parse(s);
        return doc.RootElement.Clone();
    }

    [Fact]
    public async Task List_parses_camelCase_keys_and_uses_relative_uri()
    {
        var h = new CapturingHandler
        {
            ResponseJson = """
            [{"id":"mail.analyze","name":"Mail Analyze","description":"Analyze a mailbox","inputSchema":{}}]
            """,
        };

        var caps = await New(h).ListCapabilitiesAsync();

        Assert.Equal(HttpMethod.Get, h.Request!.Method);
        Assert.Equal("http://localhost:5034/api/capabilities", h.Request.RequestUri!.ToString());
        var c = Assert.Single(caps);
        Assert.Equal("mail.analyze", c.Id);
        Assert.Equal("Mail Analyze", c.Name);
        Assert.Equal("Analyze a mailbox", c.Description);
    }

    [Fact]
    public async Task Run_posts_input_body_and_parses_status_and_reportId()
    {
        var h = new CapturingHandler
        {
            ResponseJson = """{"jobRunId":"abc","status":"Succeeded","reportId":"rep-1","error":null}""",
        };

        var result = await New(h).RunAsync("mail.analyze", Json("""{"topN":20}"""));

        Assert.Equal(HttpMethod.Post, h.Request!.Method);
        Assert.Equal("http://localhost:5034/api/capabilities/mail.analyze/run", h.Request.RequestUri!.ToString());
        Assert.Equal("application/json", h.Request.Content!.Headers.ContentType!.MediaType);
        Assert.Equal("""{"topN":20}""", h.Body);
        Assert.Equal("Succeeded", result.Status);
        Assert.Equal("rep-1", result.ReportId);
        Assert.Null(result.Error);
    }

    [Fact]
    public async Task Run_404_returns_NotFound_result_without_throwing()
    {
        var h = new CapturingHandler { Status = HttpStatusCode.NotFound };

        var result = await New(h).RunAsync("does.not.exist", Json("{}"));

        Assert.Equal("NotFound", result.Status);
        Assert.Null(result.ReportId);
        Assert.Contains("does.not.exist", result.Error);
    }

    [Fact]
    public async Task GetReport_200_returns_raw_body()
    {
        var h = new CapturingHandler { ResponseJson = """{"total":3}""" };

        var report = await New(h).GetReportJsonAsync("rep-1");

        Assert.Equal("http://localhost:5034/api/reports/rep-1", h.Request!.RequestUri!.ToString());
        Assert.Equal("""{"total":3}""", report);
    }

    [Fact]
    public async Task GetReport_404_returns_null()
    {
        var h = new CapturingHandler { Status = HttpStatusCode.NotFound };

        var report = await New(h).GetReportJsonAsync("missing");

        Assert.Null(report);
    }
}
