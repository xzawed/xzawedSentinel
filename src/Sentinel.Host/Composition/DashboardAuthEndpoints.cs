using System.Security.Claims;
using System.Security.Cryptography;
using System.Text;
using Microsoft.AspNetCore.Authentication;
using Microsoft.AspNetCore.Authentication.Cookies;
using Microsoft.AspNetCore.Mvc;
using Microsoft.Extensions.Options;

namespace Sentinel.Host.Composition;

public static class DashboardAuthEndpoints
{
    public static IEndpointRouteBuilder MapDashboardAuthEndpoints(this IEndpointRouteBuilder app)
    {
        // [FromForm] 파라미터 바인딩 → ASP.NET Core가 antiforgery 검증 메타데이터를 자동 부착
        // (POST/PUT/PATCH + 폼 바인딩 엔드포인트는 UseAntiforgery() 미들웨어가 요청을 가로채 토큰을 검증한다).
        app.MapPost("/login", async (
            [FromForm] string? password, [FromForm] string? returnUrl,
            HttpContext ctx, IOptions<AuthOptions> options) =>
        {
            var configured = options.Value.DashboardPassword;
            var target = IsLocalUrl(returnUrl) ? returnUrl! : "/";

            // 옵트인 off: 비밀번호 미설정이면 로그인 불필요 → 홈으로
            if (string.IsNullOrWhiteSpace(configured)) return Results.Redirect(target);

            if (!FixedTimeEquals(password ?? string.Empty, configured)) return Results.Redirect("/login?error=1");

            var principal = new ClaimsPrincipal(new ClaimsIdentity(
                new[] { new Claim(ClaimTypes.Name, "dashboard") },
                CookieAuthenticationDefaults.AuthenticationScheme));
            await ctx.SignInAsync(CookieAuthenticationDefaults.AuthenticationScheme, principal);
            return Results.Redirect(target);
        }).WithOrder(-1);

        // 로그아웃 폼에는 antiforgery 토큰 외 필드가 없다 — 더미 [FromForm] 파라미터로 동일한 자동 검증을 부착한다.
        app.MapPost("/logout", async (
            [FromForm] string? __RequestVerificationToken, HttpContext ctx) =>
        {
            _ = __RequestVerificationToken;
            await ctx.SignOutAsync(CookieAuthenticationDefaults.AuthenticationScheme);
            return Results.Redirect("/login");
        });

        return app;
    }

    private static bool FixedTimeEquals(string a, string? b)
    {
        if (string.IsNullOrEmpty(b)) return false;
        return CryptographicOperations.FixedTimeEquals(
            Encoding.UTF8.GetBytes(a), Encoding.UTF8.GetBytes(b));
    }

    /// <summary>로컬 상대 URL만 허용(open-redirect 방지). 프로토콜-상대(<c>//host</c>)·역슬래시(<c>/\host</c>)·절대 URL 거부.</summary>
    private static bool IsLocalUrl(string? url) =>
        !string.IsNullOrEmpty(url)
        && url[0] == '/'
        && (url.Length == 1 || (url[1] != '/' && url[1] != '\\'))
        && Uri.IsWellFormedUriString(url, UriKind.Relative);
}
