using System.Text.Json;
using Microsoft.Extensions.DependencyInjection;
using ModelContextProtocol.Protocol;
using ModelContextProtocol.Server;
using Sentinel.Abstractions;
using Sentinel.Core.Jobs;

namespace Sentinel.Host.Mcp;

/// <summary>런타임에 발견된 capability 1개를 MCP 툴로 노출. 호출을 잡 파이프라인으로 위임(대시보드에도 기록).</summary>
public sealed class CapabilityTool(CapabilityDescriptor descriptor) : McpServerTool
{
    public override Tool ProtocolTool => new()
    {
        Name = descriptor.Id,
        Description = descriptor.Description,
        InputSchema = descriptor.InputSchema,  // JSON Schema 2020-12, type:"object"
    };

    // 1.4.0에서 McpServerTool.Metadata는 abstract(브리핑 스니펫에 없음). 손수 만든 툴이라 부가 메타데이터 없음 → 빈 목록.
    public override IReadOnlyList<object> Metadata => [];

    public override async ValueTask<CallToolResult> InvokeAsync(
        RequestContext<CallToolRequestParams> request, CancellationToken cancellationToken = default)
    {
        var jobs = request.Services!.GetRequiredService<IJobService>();
        var input = request.Params?.Arguments is { } args
            ? JsonSerializer.SerializeToElement(args)
            : JsonSerializer.SerializeToElement(new { });

        var run = await jobs.RunAndWaitAsync(descriptor.Id, input, cancellationToken);
        var text = run.Status == RunStatus.Succeeded
            ? $"OK jobRunId={run.Id} reportId={run.ReportId}"
            : $"FAILED jobRunId={run.Id}: {run.Error}";

        return new CallToolResult
        {
            IsError = run.Status != RunStatus.Succeeded,
            Content = [new TextContentBlock { Text = text }],
        };
    }
}
