using System.Text.Json;
using Microsoft.Extensions.Options;
using Sentinel.Abstractions;
namespace Sentinel.Modules.Files;

public sealed class FileReportCapability(IFileSystemSource source, IOptions<FilesModuleOptions> options) : ICapability
{
    private readonly FilesModuleOptions _o = options.Value;

    public CapabilityDescriptor Descriptor { get; } = new(
        Id: "files.report",
        Name: "파일 리포트",
        Description: "디렉터리를 읽기 전용으로 스캔해 파일 개수/용량·확장자별 분포·최대 파일 리포트를 생성한다.",
        InputSchema: SchemaBuilder.Object(
            ("path", "string", true, "스캔할 디렉터리 경로"),
            ("recursive", "boolean", false, "하위 디렉터리 포함(기본 true)"),
            ("topN", "integer", false, "상위 N 개수")));

    public async Task<CapabilityResult> ExecuteAsync(CapabilityContext ctx, JsonElement input, CancellationToken ct)
    {
        var now = DateTimeOffset.UtcNow;
        var path = TryString(input, "path") ?? throw new ArgumentException("path is required");
        var recursive = TryBool(input, "recursive") ?? true;
        var topN = TryInt(input, "topN") ?? _o.DefaultTopN;

        var resolved = ResolvePath(path);   // Root 제한 검증(설정 시)

        var scan = await source.ScanAsync(resolved, recursive, _o.MaxFiles, ct);
        var report = FileReportAnalyzer.Analyze(scan, topN);

        var payload = JsonSerializer.SerializeToElement(new
        {
            path = resolved,
            recursive,
            totalFiles = report.TotalFiles,
            totalSizeBytes = report.TotalSizeBytes,
            byExtension = report.ByExtension,
            largestFiles = report.LargestFiles,
            newest = report.Newest,
            oldest = report.Oldest,
            truncated = report.Truncated,
        });

        var store = ctx.Services.GetService(typeof(IReportStore)) as IReportStore
                    ?? throw new InvalidOperationException("IReportStore not registered");
        var reportId = $"files-{now:yyyyMMddTHHmmssfff}-{Guid.NewGuid():N}";
        await store.SaveAsync(reportId, Descriptor.Id, payload.GetRawText(), now, ct);
        return CapabilityResult.Ok(payload, reportId);
    }

    /// <summary>Root 설정 시 정규화 경로가 그 하위인지 검증(트래버설 차단). 미설정 시 정규화만.</summary>
    private string ResolvePath(string path)
    {
        var full = Path.GetFullPath(path);
        if (string.IsNullOrWhiteSpace(_o.Root)) return full;
        var root = Path.GetFullPath(_o.Root);
        var rootWithSep = root.EndsWith(Path.DirectorySeparatorChar) ? root : root + Path.DirectorySeparatorChar;
        if (!full.Equals(root, StringComparison.OrdinalIgnoreCase)
            && !full.StartsWith(rootWithSep, StringComparison.OrdinalIgnoreCase))
            throw new UnauthorizedAccessException($"Path is outside the configured FilesModule:Root.");
        return full;
    }

    private static string? TryString(JsonElement i, string n)
        => i.ValueKind == JsonValueKind.Object && i.TryGetProperty(n, out var v) && v.ValueKind == JsonValueKind.String ? v.GetString() : null;
    private static int? TryInt(JsonElement i, string n)
        => i.ValueKind == JsonValueKind.Object && i.TryGetProperty(n, out var v) && v.ValueKind == JsonValueKind.Number && v.TryGetInt32(out var x) ? x : null;
    private static bool? TryBool(JsonElement i, string n)
        => i.ValueKind == JsonValueKind.Object && i.TryGetProperty(n, out var v) && (v.ValueKind is JsonValueKind.True or JsonValueKind.False) ? v.GetBoolean() : null;
}
