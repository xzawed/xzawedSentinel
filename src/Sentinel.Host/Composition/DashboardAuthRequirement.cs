using Microsoft.AspNetCore.Authorization;

namespace Sentinel.Host.Composition;

/// <summary>대시보드 페이지 보호 요건(마커). <see cref="DashboardAuthHandler"/>가 <see cref="AuthOptions.DashboardPassword"/>
/// 설정 여부에 따라 동적으로 충족/미충족을 판정한다 — 페이지의 <c>[Authorize]</c>(정책 미지정 = 기본 정책)가
/// 이 요건을 참조하도록 <see cref="SentinelPlatformExtensions"/>에서 기본 정책으로 등록한다.</summary>
public sealed class DashboardAuthRequirement : IAuthorizationRequirement;
