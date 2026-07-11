namespace Sentinel.Abstractions;

/// <summary>크로스-런 발신자 이력. 모듈이 EF에 의존하지 않고 "이미 본 발신자"를 조회/기록.</summary>
public interface ISenderHistoryStore
{
    /// <summary>후보 주소 중 이미 이력에 있는 것(소문자)만 반환. 쿼리 비용이 후보 수로 제한된다.</summary>
    Task<IReadOnlyCollection<string>> GetKnownSubsetAsync(
        IReadOnlyCollection<string> candidates, CancellationToken ct = default);

    /// <summary>주소들을 이력에 기록. 이미 존재하면 무시(first-seen 보존).</summary>
    Task RecordAsync(IEnumerable<string> addresses, DateTimeOffset now, CancellationToken ct = default);
}
