namespace Sentinel.Core.Jobs;

/// <summary>JobRun의 영속 저장소 — 생성/갱신/단건 조회/최근 목록 조회를 제공한다.</summary>
public interface IJobRunStore
{
    Task AddAsync(JobRun run, CancellationToken ct);
    Task UpdateAsync(JobRun run, CancellationToken ct);
    Task<JobRun?> GetAsync(Guid id, CancellationToken ct);
    Task<IReadOnlyList<JobRun>> ListRecentAsync(int take, CancellationToken ct);
}
