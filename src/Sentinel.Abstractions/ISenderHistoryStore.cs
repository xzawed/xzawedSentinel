namespace Sentinel.Abstractions;

/// <summary>크로스-런 발신자 이력. 모듈이 EF에 의존하지 않고 "이미 본 발신자"를 조회/기록.</summary>
public interface ISenderHistoryStore
{
    /// <summary>지금까지 본 발신자 주소(소문자) 전체.</summary>
    Task<IReadOnlyCollection<string>> GetKnownAsync(CancellationToken ct = default);

    /// <summary>주소들을 이력에 기록. 이미 존재하면 무시(first-seen 보존).</summary>
    Task RecordAsync(IEnumerable<string> addresses, DateTimeOffset now, CancellationToken ct = default);
}
