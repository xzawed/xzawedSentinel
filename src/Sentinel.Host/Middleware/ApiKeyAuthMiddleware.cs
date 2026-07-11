using System.Security.Cryptography;
using System.Text;
using Microsoft.Extensions.Options;
using Sentinel.Host.Composition;

namespace Sentinel.Host.Middleware;

/// <summary>옵트인 API-키 인증. <c>Auth:ApiKey</c> 설정 시 <c>/api</c>·<c>/mcp</c> 요청에
/// <c>Authorization: Bearer &lt;key&gt;</c>를 상수시간 비교로 강제. 미설정 시 no-op(개방) + 기동 경고.</summary>
public sealed class ApiKeyAuthMiddleware
{
    private readonly RequestDelegate _next;
    private readonly byte[]? _keyBytes;   // null이면 인증 OFF

    public ApiKeyAuthMiddleware(
        RequestDelegate next, IOptions<AuthOptions> options, ILogger<ApiKeyAuthMiddleware> logger)
    {
        _next = next;
        var key = options.Value.ApiKey;
        if (string.IsNullOrWhiteSpace(key))
        {
            _keyBytes = null;
            logger.LogWarning(
                "API auth disabled — /api and /mcp are unauthenticated. Set Auth:ApiKey (user-secrets) to enable.");
        }
        else
        {
            // 제시 토큰도 Trim하므로 저장 키도 Trim해 대칭 유지(설정에 실수로 들어간 앞뒤 공백 footgun 회피).
            _keyBytes = Encoding.UTF8.GetBytes(key.Trim());
        }
    }

    public async Task InvokeAsync(HttpContext ctx)
    {
        if (_keyBytes is not null && IsProtected(ctx.Request.Path) && !IsAuthorized(ctx.Request))
        {
            ctx.Response.StatusCode = StatusCodes.Status401Unauthorized;
            ctx.Response.Headers.WWWAuthenticate = "Bearer";
            await ctx.Response.WriteAsJsonAsync(new { error = "unauthorized" });
            return;
        }
        await _next(ctx);
    }

    private static bool IsProtected(PathString path) =>
        path.StartsWithSegments("/api") || path.StartsWithSegments("/mcp");

    private bool IsAuthorized(HttpRequest req)
    {
        var header = req.Headers.Authorization.ToString();
        const string prefix = "Bearer ";
        // RFC 7235/6750: 인증 스킴 토큰은 대소문자 무시. 스킴 키워드만 무시하고 키 자체는 아래 상수시간 비교로 정확 검증.
        if (!header.StartsWith(prefix, StringComparison.OrdinalIgnoreCase)) return false;
        var presented = Encoding.UTF8.GetBytes(header[prefix.Length..].Trim());
        return CryptographicOperations.FixedTimeEquals(presented, _keyBytes!);
    }
}
