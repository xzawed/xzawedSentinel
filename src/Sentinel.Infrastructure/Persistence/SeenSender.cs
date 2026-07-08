namespace Sentinel.Infrastructure.Persistence;

/// <summary>이력에 기록된 발신자(소문자 정규화). first-seen 시각 보존.</summary>
public sealed class SeenSender
{
    public string Address { get; set; } = "";
    public DateTimeOffset FirstSeenAt { get; set; }
}
