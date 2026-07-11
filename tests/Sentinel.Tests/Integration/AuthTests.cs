using System.Net;
using System.Net.Http.Headers;
using Microsoft.AspNetCore.Mvc.Testing;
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

    // 회귀 방지: Razor Components 라우팅은 페이지의 [Authorize] 속성을 endpoint 메타데이터로 노출하므로
    // (Routes.razor의 RouteView/AuthorizeRouteView 분기와 무관하게) app.UseAuthorization()이 항상 개입한다 —
    // DashboardAuthHandler가 DashboardPassword 미설정 시 정책을 무조건 충족시키지 않으면 대시보드가
    // "개방"이 아니라 /login으로 302 되어 옵트인이 깨진다(슬라이스 7 T2에서 실측으로 발견).
    [Fact]
    public async Task Dashboard_home_open_when_password_not_configured()
    {
        var client = _factory.CreateClient(new WebApplicationFactoryClientOptions { AllowAutoRedirect = false });
        var resp = await client.GetAsync("/");
        resp.EnsureSuccessStatusCode();   // 200 — 대시보드 개방 (옵트인 off)
    }
}
