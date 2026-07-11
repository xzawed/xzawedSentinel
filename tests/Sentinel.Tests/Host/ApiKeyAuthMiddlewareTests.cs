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
    public async Task Auth_on_missing_key_returns_401(string path)
    {
        var (mw, nextCalled) = Build(apiKey: "secret");
        var ctx = Ctx(path);
        await mw.InvokeAsync(ctx);
        Assert.Equal(401, ctx.Response.StatusCode);
        Assert.False(nextCalled());
        Assert.Equal("Bearer", ctx.Response.Headers.WWWAuthenticate.ToString());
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

    [Fact]
    public async Task Auth_on_correct_key_passes()
    {
        var (mw, nextCalled) = Build(apiKey: "secret");
        var ctx = Ctx("/api/capabilities", "Bearer secret");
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
