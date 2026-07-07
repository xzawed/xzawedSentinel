using ModelContextProtocol.Client;
using ModelContextProtocol.Protocol;

namespace Sentinel.E2E;

/// <summary>실 MCP 프로토콜(Streamable HTTP)로 기동된 Host의 /mcp에 접속해
/// 툴 목록에 mail.analyze가 있는지, 실제 tools/call로 호출 시 결과 텍스트에 reportId=가 포함되는지 검증.
/// CapabilityTool → IJobService.RunAndWaitAsync → MailAnalyzer → report 파이프라인을 페이크 IMAP 위에서 전 구간 구동한다.</summary>
public class McpE2ETests : IAsyncLifetime
{
    private readonly KestrelWebFactory _factory = new();

    public Task InitializeAsync()
    {
        _factory.Start();
        return Task.CompletedTask;
    }

    public Task DisposeAsync()
    {
        _factory.Dispose();
        return Task.CompletedTask;
    }

    [Fact]
    public async Task Mcp_lists_and_calls_mail_analyze_tool()
    {
        var transport = new HttpClientTransport(new HttpClientTransportOptions
        {
            Endpoint = new Uri(_factory.BaseUrl + "/mcp"),
            TransportMode = HttpTransportMode.StreamableHttp,
        });
        await using var mcp = await McpClient.CreateAsync(transport);

        var tools = await mcp.ListToolsAsync();
        Assert.Contains(tools, t => t.Name == "mail.analyze");

        var result = await mcp.CallToolAsync(
            "mail.analyze",
            new Dictionary<string, object?> { ["topN"] = 10 });

        var text = string.Join(
            " ",
            result.Content.OfType<TextContentBlock>().Select(c => c.Text));

        Assert.False(result.IsError);
        Assert.Contains("reportId=", text);
    }
}
