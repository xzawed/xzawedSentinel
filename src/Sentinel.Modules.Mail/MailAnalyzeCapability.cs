using System.Text.Json;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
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
            ("topN", "integer", false, "상위 N 개수"),
            ("notify", "boolean", false, "true면 다이제스트를 알림 채널로 전송(스케줄용)")));

    public async Task<CapabilityResult> ExecuteAsync(CapabilityContext ctx, JsonElement input, CancellationToken ct)
    {
        var now = DateTimeOffset.UtcNow;
        var until = TryDate(input, "until") ?? now;
        var since = TryDate(input, "since") ?? now.AddDays(-_o.DefaultLookbackDays);
        var topN = TryInt(input, "topN") ?? _o.DefaultTopN;

        var headers = await mailSource.FetchHeadersAsync(since, until, ct);
        var rules = _o.Rules.Count == 0 ? null
            : _o.Rules.Select(r => new KeywordRule(r.Category, r.Keywords)).ToList();

        var historyStore = ctx.Services.GetService(typeof(ISenderHistoryStore)) as ISenderHistoryStore;
        IReadOnlyCollection<string>? known = null;
        if (historyStore is not null)
        {
            var candidates = headers.Where(h => h.SenderAddress is not null)
                                    .Select(h => h.SenderAddress!)
                                    .ToList();
            known = await historyStore.GetKnownSubsetAsync(candidates, ct);
        }

        var report = MailAnalyzer.Analyze(headers, topN, knownSenders: known, rules: rules);

        // LLM 분류 (옵트인 + best-effort) — 규칙 기반 categories와 나란히 aiCategories를 추가한다.
        // 후보 카테고리는 분류기가 소유하므로 mail 모듈은 카테고리셋을 모른다(격리). 실패는 경고 로그 후 빈 배열로
        // 폴백 → 잡은 성공. payload에는 항상 배열로 포함(없으면 빈 배열; 뷰어는 비어있으면 차트 미표시).
        IReadOnlyList<CategoryCount>? aiCategories = null;
        var classifier = ctx.Services.GetService(typeof(ILlmClassifier)) as ILlmClassifier;
        if (classifier is not null)
        {
            try
            {
                var subjects = headers.Select(h => h.Subject ?? "")
                                      .Where(s => !string.IsNullOrWhiteSpace(s)).ToList();
                var cats = await classifier.ClassifyAsync(subjects, ct);   // 분류기가 MaxSubjects 캡·후보셋 적용
                if (cats.Count > 0)
                    aiCategories = cats.GroupBy(c => c).Select(g => new CategoryCount(g.Key, g.Count()))
                                       .OrderByDescending(c => c.Count).ThenBy(c => c.Category, StringComparer.Ordinal).ToList();
            }
            catch (Exception ex) { ctx.Logger.LogWarning(ex, "LLM classification failed; omitting aiCategories."); }
        }

        var payload = JsonSerializer.SerializeToElement(new
        {
            total = report.Total,
            topSenders = report.TopSenders,
            topDomains = report.TopDomains,
            newSenders = report.NewSenders,
            topKeywords = report.TopKeywords,
            categories = report.Categories,
            aiCategories = aiCategories ?? (IReadOnlyList<CategoryCount>)Array.Empty<CategoryCount>(),
            range = new { since, until },
        });

        var store = ctx.Services.GetService(typeof(IReportStore)) as IReportStore
                    ?? throw new InvalidOperationException("IReportStore not registered");
        var reportId = $"mail-{now:yyyyMMddTHHmmssfff}-{Guid.NewGuid():N}";
        await store.SaveAsync(reportId, Descriptor.Id, payload.GetRawText(), now, ct);

        // 이력 기록 (best-effort)
        if (historyStore is not null)
        {
            try
            {
                var senders = headers.Where(h => h.SenderAddress is not null).Select(h => h.SenderAddress!);
                await historyStore.RecordAsync(senders, now, ct);
            }
            catch (Exception ex) { ctx.Logger.LogWarning(ex, "Failed to record sender history"); }
        }

        // 알림 (best-effort) — 수동 실행은 notify 미지정 → 전송 안 함
        var notify = TryBool(input, "notify") ?? false;
        if (notify)
        {
            var shouldSend = _o.NotificationTrigger == NotificationTrigger.Always
                || (_o.NotificationTrigger == NotificationTrigger.OnNewSenders && report.NewSenders.Count > 0);
            if (shouldSend)
            {
                var reportUrl = string.IsNullOrWhiteSpace(_o.DashboardBaseUrl)
                    ? null
                    : $"{_o.DashboardBaseUrl.TrimEnd('/')}/report/{reportId}";
                var msg = new NotificationMessage(MailDigest.Format(report, since, until, reportUrl));
                foreach (var notifier in ctx.Services.GetServices(typeof(INotifier)).OfType<INotifier>())
                {
                    try { await notifier.SendAsync(msg, ct); }
                    catch (Exception ex) { ctx.Logger.LogWarning(ex, "Failed to send notification via {Notifier}.", notifier.GetType().Name); }
                }
            }
        }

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

    private static bool? TryBool(JsonElement input, string name)
        => input.ValueKind == JsonValueKind.Object
           && input.TryGetProperty(name, out var v)
           && (v.ValueKind == JsonValueKind.True || v.ValueKind == JsonValueKind.False)
           ? v.GetBoolean() : null;
}
