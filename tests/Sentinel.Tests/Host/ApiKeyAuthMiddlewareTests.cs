using System.Text;
using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.Logging.Abstractions;
using Microsoft.Extensions.Options;
using Sentinel.Host.Composition;
using Sentinel.Host.Middleware;
using Xunit;

namespace Sentinel.Tests.Host;

public class ApiKeyAuthMiddlewareTests
{
    private static (ApiKeyAuthMiddleware mw, Func<bool> nextCalled) Build(string? apiKey)
    {
        var called = false;
        RequestDelegate next = _ => { called = true; return Task.CompletedTask; };
        var mw = new ApiKeyAuthMiddleware(
            next,
            Options.Create(new AuthOptions { ApiKey = apiKey }),
            NullLogger<ApiKeyAuthMiddleware>.Instance);
        return (mw, () => called);
    }

    private static DefaultHttpContext Ctx(string path, string? auth = null)
    {
        var ctx = new DefaultHttpContext();
        ctx.Request.Path = path;
        if (auth is not null) ctx.Request.Headers.Authorization = auth;
        ctx.Response.Body = new MemoryStream();
        return ctx;
    }

    [Fact]
    public async Task Auth_off_passes_through_protected_path()
    {
        var (mw, nextCalled) = Build(apiKey: null);
        var ctx = Ctx("/api/capabilities");
        await mw.InvokeAsync(ctx);
        Assert.True(nextCalled());
        Assert.NotEqual(401, ctx.Response.StatusCode);
    }

    [Theory]
    [InlineData("/api/capabilities")]
    [InlineData("/mcp")]
    [InlineData("/API/capabilities")]   // 경로 검사는 OrdinalIgnoreCase (ASP.NET 라우팅과 동일) — 대문자도 보호
    [InlineData("/mcp/sse")]            // /mcp 하위 경로도 세그먼트 경계로 보호
    public async Task Auth_on_missing_key_returns_401(string path)
    {
        var (mw, nextCalled) = Build(apiKey: "secret");
        var ctx = Ctx(path);
        await mw.InvokeAsync(ctx);
        Assert.Equal(401, ctx.Response.StatusCode);
        Assert.False(nextCalled());
        Assert.Equal("Bearer", ctx.Response.Headers.WWWAuthenticate.ToString());
    }

    [Theory]
    [InlineData("Bearer")]          // 스킴만 있고 토큰 없음
    [InlineData("Basic c2VjcmV0")]  // 잘못된 스킴
    [InlineData("secret")]          // Bearer 프리픽스 없음
    public async Task Auth_on_malformed_authorization_returns_401(string authHeader)
    {
        var (mw, nextCalled) = Build(apiKey: "secret");
        var ctx = Ctx("/api/capabilities", authHeader);
        await mw.InvokeAsync(ctx);
        Assert.Equal(401, ctx.Response.StatusCode);
        Assert.False(nextCalled());
    }

    [Fact]
    public async Task Auth_on_wrong_key_returns_401()
    {
        var (mw, nextCalled) = Build(apiKey: "secret");
        var ctx = Ctx("/api/capabilities", "Bearer nope");
        await mw.InvokeAsync(ctx);
        Assert.Equal(401, ctx.Response.StatusCode);
        Assert.False(nextCalled());
    }

    [Theory]
    [InlineData("Bearer secret")]
    [InlineData("bearer secret")]   // RFC 7235: 스킴 키워드는 대소문자 무시
    [InlineData("BEARER secret")]
    public async Task Auth_on_correct_key_passes(string authHeader)
    {
        var (mw, nextCalled) = Build(apiKey: "secret");
        var ctx = Ctx("/api/capabilities", authHeader);
        await mw.InvokeAsync(ctx);
        Assert.True(nextCalled());
        Assert.NotEqual(401, ctx.Response.StatusCode);
    }

    [Fact]
    public async Task Auth_on_unprotected_path_passes_without_key()
    {
        var (mw, nextCalled) = Build(apiKey: "secret");
        var ctx = Ctx("/health");
        await mw.InvokeAsync(ctx);
        Assert.True(nextCalled());
        Assert.NotEqual(401, ctx.Response.StatusCode);
    }
}
