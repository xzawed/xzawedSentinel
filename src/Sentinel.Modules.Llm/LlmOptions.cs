namespace Sentinel.Modules.Llm;

public sealed class LlmOptions
{
    public const string SectionName = "Llm";
    public string ApiKey { get; set; } = "";                       // secret (user-secrets)
    public string Model { get; set; } = "claude-haiku-4-5-20251001";
    public string BaseUrl { get; set; } = "https://api.anthropic.com";
    public int MaxSubjects { get; set; } = 100;                    // 비용 상한
    public int MaxTokens { get; set; } = 1024;
    public List<string> Categories { get; set; } = new()           // 후보 카테고리(기본셋)
        { "뉴스레터", "영수증", "알림", "업무", "개인", "광고", "기타" };
}
