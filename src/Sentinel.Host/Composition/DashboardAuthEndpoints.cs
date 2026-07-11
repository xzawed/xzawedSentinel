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
            var target = (!string.IsNullOrEmpty(returnUrl) && Uri.IsWellFormedUriString(returnUrl, UriKind.Relative)
                          && returnUrl.StartsWith('/')) ? returnUrl : "/";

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
}
