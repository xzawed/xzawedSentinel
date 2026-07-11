using System.Security.Claims;
using System.Security.Cryptography;
using System.Text;
using Microsoft.AspNetCore.Authentication;
using Microsoft.AspNetCore.Authentication.Cookies;
using Microsoft.Extensions.Options;

namespace Sentinel.Host.Composition;

public static class DashboardAuthEndpoints
{
    public static IEndpointRouteBuilder MapDashboardAuthEndpoints(this IEndpointRouteBuilder app)
    {
        app.MapPost("/login", async (HttpContext ctx, IOptions<AuthOptions> options) =>
        {
            var configured = options.Value.DashboardPassword;
            var form = await ctx.Request.ReadFormAsync();
            var password = form["password"].ToString();
            var returnUrl = form["returnUrl"].ToString();
            var target = IsLocalUrl(returnUrl) ? returnUrl : "/";

            // 옵트인 off: 비밀번호 미설정이면 로그인 불필요 → 홈으로
            if (string.IsNullOrWhiteSpace(configured)) return Results.Redirect(target);

            if (!FixedTimeEquals(password, configured)) return Results.Redirect("/login?error=1");

            var principal = new ClaimsPrincipal(new ClaimsIdentity(
                new[] { new Claim(ClaimTypes.Name, "dashboard") },
                CookieAuthenticationDefaults.AuthenticationScheme));
            await ctx.SignInAsync(CookieAuthenticationDefaults.AuthenticationScheme, principal);
            return Results.Redirect(target);
        }).WithOrder(-1);

        app.MapPost("/logout", async (HttpContext ctx) =>
        {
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
