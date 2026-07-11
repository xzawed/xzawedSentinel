namespace Sentinel.Core.Jobs;

/// <summary>기능 1회 실행의 영속 상태(대시보드/REST가 조회).</summary>
public sealed class JobRun
{
    public Guid Id { get; private set; }
    public string CapabilityId { get; private set; } = "";
    public string InputJson { get; private set; } = "";
    public RunStatus Status { get; private set; }
    public DateTimeOffset CreatedAt { get; private set; }
    public long CreatedAtTicks { get; private set; }   // 정렬 전용(= CreatedAt.UtcTicks), SQLite ORDER BY 가능
    public DateTimeOffset? StartedAt { get; private set; }
    public DateTimeOffset? FinishedAt { get; private set; }
    public string? Error { get; private set; }
    public string? ReportId { get; private set; }

    private JobRun() { } // EF Core

    public static JobRun Create(string capabilityId, string inputJson, DateTimeOffset now) => new()
    {
        Id = Guid.NewGuid(),
        CapabilityId = capabilityId,
        InputJson = inputJson,
        Status = RunStatus.Queued,
        CreatedAt = now,
        CreatedAtTicks = now.UtcTicks,
    };

    public void MarkRunning(DateTimeOffset now) { Status = RunStatus.Running; StartedAt = now; }

    public void MarkSucceeded(DateTimeOffset now, string? reportId)
    { Status = RunStatus.Succeeded; FinishedAt = now; ReportId = reportId; }

    public void MarkFailed(DateTimeOffset now, string error)
    { Status = RunStatus.Failed; FinishedAt = now; Error = error; }
}
