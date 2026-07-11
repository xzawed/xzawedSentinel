using System.Net;
using System.Net.Http.Headers;
using Xunit;

namespace Sentinel.Tests.Integration;

// 인증 ON (AuthFactory: Auth:ApiKey 주입됨)
public class AuthOnTests : IClassFixture<AuthFactory>
{
    private readonly AuthFactory _factory;
    public AuthOnTests(AuthFactory factory) => _factory = factory;

    [Fact]
    public async Task Api_without_key_is_401()
    {
        var client = _factory.CreateClient();
        var resp = await client.GetAsync("/api/capabilities");
        Assert.Equal(HttpStatusCode.Unauthorized, resp.StatusCode);
    }

    [Fact]
    public async Task Api_with_wrong_key_is_401()
    {
        var client = _factory.CreateClient();
        client.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", "wrong");
        var resp = await client.GetAsync("/api/capabilities");
        Assert.Equal(HttpStatusCode.Unauthorized, resp.StatusCode);
    }

    [Fact]
    public async Task Api_with_correct_key_is_200()
    {
        var client = _factory.CreateClient();
        client.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", AuthFactory.ApiKey);
        var resp = await client.GetAsync("/api/capabilities");
        resp.EnsureSuccessStatusCode();   // 200
    }

    [Fact]
    public async Task Mcp_without_key_is_401()
    {
        var client = _factory.CreateClient();
        var resp = await client.GetAsync("/mcp");   // 미들웨어가 MCP 핸들러 도달 전 401로 단락 (SSE hang 없음)
        Assert.Equal(HttpStatusCode.Unauthorized, resp.StatusCode);
    }

    [Fact]
    public async Task Health_is_open_without_key()
    {
        var client = _factory.CreateClient();
        var resp = await client.GetAsync("/health");
        resp.EnsureSuccessStatusCode();   // 200 — 비보호
    }
}

// 인증 OFF (SentinelWebFactory: Auth:ApiKey 미설정 = 기존 팩토리) — 회귀 방지
public class AuthOffTests : IClassFixture<SentinelWebFactory>
{
    private readonly SentinelWebFactory _factory;
    public AuthOffTests(SentinelWebFactory factory) => _factory = factory;

    [Fact]
    public async Task Api_open_when_key_not_configured()
    {
        var client = _factory.CreateClient();
        var resp = await client.GetAsync("/api/capabilities");
        resp.EnsureSuccessStatusCode();   // 200 — 인증 OFF
    }
}
