using ModelContextProtocol.Server;
using Sentinel.Core.Capabilities;
using Sentinel.Host.Mcp;

namespace Sentinel.Host.Composition;

public static class McpExtensions
{
    /// <summary>등록된 capability descriptor로 MCP 툴을 만들어 서버에 등록.</summary>
    public static WebApplicationBuilder AddSentinelMcp(this WebApplicationBuilder builder)
    {
        // 임시 프로바이더로 descriptor만 수집(툴은 호출 시 request.Services에서 IJobService 해석 → provider 캡처 불필요)
        McpServerTool[] tools;
        using (var tmp = builder.Services.BuildServiceProvider())
        {
            var registry = tmp.GetRequiredService<ICapabilityRegistry>();
            tools = registry.List().Select(d => (McpServerTool)new CapabilityTool(d)).ToArray();
        }

        builder.Services.AddMcpServer()
            .WithHttpTransport(o => o.Stateless = true)   // Streamable HTTP(stateless)
            .WithTools(tools);

        return builder;
    }
}
