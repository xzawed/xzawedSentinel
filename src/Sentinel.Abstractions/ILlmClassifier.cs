namespace Sentinel.Abstractions;

/// <summary>제목 목록을 후보 카테고리로 분류하는 LLM 심. 후보 카테고리는 구현이 소유(mail 모듈은 모름).
/// 미설정/실패 폴백은 빈 리스트(no-op).</summary>
public interface ILlmClassifier
{
    /// <returns>subjects와 인덱스 정렬된 카테고리(각각 구현의 후보 집합 원소, 아니면 "기타"). 미설정/실패 시 빈 리스트.</returns>
    Task<IReadOnlyList<string>> ClassifyAsync(IReadOnlyList<string> subjects, CancellationToken ct = default);
}
