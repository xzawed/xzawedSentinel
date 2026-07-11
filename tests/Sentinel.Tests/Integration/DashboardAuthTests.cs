using System.Net;
using Microsoft.AspNetCore.Mvc.Testing;
using Xunit;

namespace Sentinel.Tests.Integration;

public class DashboardAuthTests : IClassFixture<DashboardAuthFactory>
{
    private readonly DashboardAuthFactory _factory;
    public DashboardAuthTests(DashboardAuthFactory factory) => _factory = factory;

    private HttpClient NoRedirectClient() =>
        _factory.CreateClient(new WebApplicationFactoryClientOptions { AllowAutoRedirect = false });

    [Fact]
    public async Task Dashboard_without_cookie_redirects_to_login()
    {
        // 실측: Razor Components 엔드포인트는 [Authorize] 메타데이터를 라우팅에 노출하므로
        // 쿠키 인증 미들웨어(app.UseAuthorization())가 Blazor 렌더링 전에 자동 챌린지한다.
        // Location은 상대 "/login"이 아니라 절대 URI(예: "http://localhost/login?ReturnUrl=%2F") —
        // CookieAuthenticationOptions 기본 ReturnUrlParameter("ReturnUrl")를 사용한다
        // (Routes.razor의 AuthorizeRouteView NotAuthorized의 커스텀 "returnUrl" 리다이렉트는
        // 여기까지 도달하지 못한다 — 이 계층에서 이미 302로 단락됨).
        var client = NoRedirectClient();
        var resp = await client.GetAsync("/");
        Assert.Equal(HttpStatusCode.Redirect, resp.StatusCode);   // 302
        Assert.Equal("/login", resp.Headers.Location!.AbsolutePath);
    }

    [Fact]
    public async Task Login_page_is_anonymous()
    {
        var client = NoRedirectClient();
        var resp = await client.GetAsync("/login");
        resp.EnsureSuccessStatusCode();   // 200
    }

    [Fact]
    public async Task Health_is_open_without_cookie()
    {
        var client = NoRedirectClient();
        var resp = await client.GetAsync("/health");
        resp.EnsureSuccessStatusCode();
    }

    [Fact]
    public async Task Wrong_password_does_not_authenticate()
    {
        var client = NoRedirectClient();
        var resp = await PostLoginAsync(client, "nope");
        Assert.Equal(HttpStatusCode.Redirect, resp.StatusCode);
        Assert.StartsWith("/login", resp.Headers.Location!.ToString());
        Assert.DoesNotContain(resp.Headers.TryGetValues("Set-Cookie", out var c) ? c : Array.Empty<string>(),
                              s => s.Contains("sentinel.auth"));
    }

    [Fact]
    public async Task Correct_password_authenticates_and_dashboard_loads()
    {
        var client = NoRedirectClient();
        var login = await PostLoginAsync(client, DashboardAuthFactory.Password);
        Assert.Equal(HttpStatusCode.Redirect, login.StatusCode);
        Assert.Equal("/", login.Headers.Location!.ToString());
        var cookie = ExtractAuthCookie(login);
        Assert.NotNull(cookie);

        var req = new HttpRequestMessage(HttpMethod.Get, "/");
        req.Headers.Add("Cookie", cookie!);
        var home = await client.SendAsync(req);
        home.EnsureSuccessStatusCode();   // 200 — 인증됨
    }

    [Fact]
    public async Task Login_without_antiforgery_token_is_rejected()
    {
        // antiforgery 강제 검증 회귀 가드: 유효 쿠키가 있어도 폼 토큰이 없으면 UseAntiforgery가 400으로 거부한다.
        // (T1 리뷰 — 수동 ReadFormAsync로 되돌리면 메타데이터가 사라져 CSRF 방어가 무력화되는데, 이 테스트가 그걸 잡는다.)
        var client = NoRedirectClient();
        var page = await client.GetAsync("/login");
        var afCookie = ExtractSetCookie(page, ".AspNetCore.Antiforgery");

        var form = new FormUrlEncodedContent(new[]
        {
            new KeyValuePair<string, string>("password", DashboardAuthFactory.Password),
            new KeyValuePair<string, string>("returnUrl", "/"),
            // __RequestVerificationToken 의도적으로 누락
        });
        var req = new HttpRequestMessage(HttpMethod.Post, "/login") { Content = form };
        if (afCookie is not null) req.Headers.Add("Cookie", afCookie);
        var resp = await client.SendAsync(req);

        Assert.Equal(HttpStatusCode.BadRequest, resp.StatusCode);   // 400 — antiforgery 검증 실패
        Assert.DoesNotContain(resp.Headers.TryGetValues("Set-Cookie", out var c) ? c : Array.Empty<string>(),
                              s => s.Contains("sentinel.auth"));     // 인증 쿠키 미발급
    }

    // GET /login으로 antiforgery 토큰(쿠키 + 폼 필드) 획득 후 재전송
    private static async Task<HttpResponseMessage> PostLoginAsync(HttpClient client, string password)
    {
        var page = await client.GetAsync("/login");
        var html = await page.Content.ReadAsStringAsync();
        var token = ExtractAntiforgeryField(html);
        var afCookie = ExtractSetCookie(page, ".AspNetCore.Antiforgery");

        var form = new List<KeyValuePair<string, string>>
        {
            new("password", password),
            new("returnUrl", "/"),
        };
        if (token is not null) form.Add(new("__RequestVerificationToken", token));

        var req = new HttpRequestMessage(HttpMethod.Post, "/login") { Content = new FormUrlEncodedContent(form) };
        if (afCookie is not null) req.Headers.Add("Cookie", afCookie);
        return await client.SendAsync(req);
    }

    private static string? ExtractAntiforgeryField(string html)
    {
        const string marker = "name=\"__RequestVerificationToken\"";
        var i = html.IndexOf(marker, StringComparison.Ordinal);
        if (i < 0) return null;
        var v = html.IndexOf("value=\"", i, StringComparison.Ordinal);
        if (v < 0) return null;
        v += 7;
        var end = html.IndexOf('"', v);
        return html[v..end];
    }

    private static string? ExtractSetCookie(HttpResponseMessage resp, string namePrefix)
        => resp.Headers.TryGetValues("Set-Cookie", out var cs)
           ? cs.FirstOrDefault(c => c.StartsWith(namePrefix, StringComparison.Ordinal))?.Split(';')[0]
           : null;

    private static string? ExtractAuthCookie(HttpResponseMessage resp)
        => ExtractSetCookie(resp, "sentinel.auth");
}
