namespace Sentinel.Host.Composition;

/// <summary>API-키 인증 설정. <c>Auth:ApiKey</c>(user-secrets 전용, appsettings 금지)가 비면 인증 OFF.</summary>
public sealed class AuthOptions
{
    public const string SectionName = "Auth";
    public string? ApiKey { get; set; }
}
