using System.Text.Json;
using Microsoft.Extensions.Options;
using Sentinel.Abstractions;
namespace Sentinel.Modules.Mail;

public sealed class MailAnalyzeCapability(IMailSource mailSource, IOptions<MailModuleOptions> options) : ICapability
{
    private readonly MailModuleOptions _o = options.Value;

    public CapabilityDescriptor Descriptor { get; } = new(
        Id: "mail.analyze",
        Name: "메일 분석",
        Description: "IMAP 메일함 헤더를 분석해 발신자/도메인·주제/키워드 통계 리포트를 생성한다.",
        InputSchema: SchemaBuilder.Object(
            ("since", "string", false, "시작일 ISO-8601 (미지정 시 기본 조회기간)"),
            ("until", "string", false, "종료일 ISO-8601 (미지정 시 현재)"),
            ("topN", "integer", false, "상위 N 개수")));

    public async Task<CapabilityResult> ExecuteAsync(CapabilityContext ctx, JsonElement input, CancellationToken ct)
    {
        var now = DateTimeOffset.UtcNow;
        var until = TryDate(input, "until") ?? now;
        var since = TryDate(input, "since") ?? now.AddDays(-_o.DefaultLookbackDays);
        var topN = TryInt(input, "topN") ?? _o.DefaultTopN;

        var headers = await mailSource.FetchHeadersAsync(since, until, ct);
        var rules = _o.Rules.Count == 0 ? null
            : _o.Rules.Select(r => new KeywordRule(r.Category, r.Keywords)).ToList();
        var report = MailAnalyzer.Analyze(headers, topN, knownSenders: null, rules: rules);

        var payload = JsonSerializer.SerializeToElement(new
        {
            total = report.Total,
            topSenders = report.TopSenders,
            topDomains = report.TopDomains,
            newSenders = report.NewSenders,
            topKeywords = report.TopKeywords,
            categories = report.Categories,
            range = new { since, until },
        });

        var store = ctx.Services.GetService(typeof(IReportStore)) as IReportStore
                    ?? throw new InvalidOperationException("IReportStore not registered");
        var reportId = $"mail-{now:yyyyMMddTHHmmssfff}-{Guid.NewGuid():N}";
        await store.SaveAsync(reportId, Descriptor.Id, payload.GetRawText(), now, ct);

        return CapabilityResult.Ok(payload, reportId);
    }

    private static DateTimeOffset? TryDate(JsonElement input, string name)
        => input.ValueKind == JsonValueKind.Object
           && input.TryGetProperty(name, out var v) && v.ValueKind == JsonValueKind.String
           && DateTimeOffset.TryParse(v.GetString(), out var d) ? d : null;

    private static int? TryInt(JsonElement input, string name)
        => input.ValueKind == JsonValueKind.Object
           && input.TryGetProperty(name, out var v) && v.ValueKind == JsonValueKind.Number
           && v.TryGetInt32(out var i) ? i : null;
}
