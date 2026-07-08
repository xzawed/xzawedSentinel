namespace Sentinel.Infrastructure.Persistence;

/// <summary>리포트 산출물. 본문은 사전 직렬화된 JSON 문자열(스키마리스, 마이그레이션 부담 없음).</summary>
public sealed class ReportRecord
{
    public string Id { get; set; } = "";
    public string CapabilityId { get; set; } = "";
    public DateTimeOffset CreatedAt { get; set; }
    public string PayloadJson { get; set; } = "";
}
