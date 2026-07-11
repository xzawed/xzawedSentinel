using Microsoft.AspNetCore.Authorization;
using Microsoft.Extensions.Options;

namespace Sentinel.Host.Composition;

/// <summary><see cref="DashboardAuthRequirement"/>의 실제 판정: <see cref="AuthOptions.DashboardPassword"/>가
/// 미설정이면(옵트인 off) 인증 여부와 무관하게 항상 충족(개방) — 라우팅 계층의 endpoint authorization
/// 메타데이터(<c>[Authorize]</c> → <c>app.UseAuthorization()</c>)가 Blazor 렌더 전에 무조건 챌린지하는
/// 것을 막는다. 설정되어 있으면(옵트인 on) 쿠키 인증(<c>sentinel.auth</c>)으로 인증된 사용자만 충족.</summary>
public sealed class DashboardAuthHandler(IOptions<AuthOptions> options)
    : AuthorizationHandler<DashboardAuthRequirement>
{
    protected override Task HandleRequirementAsync(
        AuthorizationHandlerContext context, DashboardAuthRequirement requirement)
    {
        var passwordConfigured = !string.IsNullOrWhiteSpace(options.Value.DashboardPassword);
        if (!passwordConfigured || context.User.Identity?.IsAuthenticated == true)
        {
            context.Succeed(requirement);
        }

        return Task.CompletedTask;
    }
}
