using System.Collections.Concurrent;
using Microsoft.AspNetCore.Authentication.Cookies;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Http;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging;
using Sentinel.Abstractions;
using Sentinel.Core.Capabilities;
using Sentinel.Core.Jobs;
using Sentinel.Core.Scheduling;
using Sentinel.Infrastructure.Persistence;
using Sentinel.Modules.Files;
using Sentinel.Modules.Llm;
using Sentinel.Modules.Mail;
using Sentinel.Modules.Notifications;

namespace Sentinel.Host.Composition;

public static class SentinelPlatformExtensions
{
    public static IServiceCollection AddSentinelPlatform(this IServiceCollection services, IConfiguration config)
    {
        // --- 인증 (Auth:ApiKey, 옵트인 — 미설정 시 개방) ---
        services.Configure<AuthOptions>(config.GetSection(AuthOptions.SectionName));

        // --- 대시보드 쿠키 인증 (슬라이스 7, 옵트인 — DashboardPassword 미설정 시 Routes가 개방) ---
        services.AddAuthentication(CookieAuthenticationDefaults.AuthenticationScheme)
            .AddCookie(o =>
            {
                o.Cookie.Name = "sentinel.auth";
                o.Cookie.HttpOnly = true;
                o.Cookie.SameSite = SameSiteMode.Lax;
                o.Cookie.SecurePolicy = CookieSecurePolicy.SameAsRequest;
                o.LoginPath = "/login";
                o.LogoutPath = "/logout";
            });
        // 기본 정책(정책명 미지정 [Authorize])을 DashboardAuthRequirement로 교체 — Razor Components
        // 라우팅이 페이지의 [Authorize] C# 속성을 endpoint authorization 메타데이터로 노출하므로
        // (Routes.razor의 AuthorizeRouteView/RouteView 분기와 무관하게) app.UseAuthorization()이
        // Blazor 렌더 전에 항상 개입한다 — DashboardPassword 미설정 시에도 진짜 개방이 되려면
        // 정책 판정 자체가 그 값을 참조해야 한다(DashboardAuthHandler).
        services.AddSingleton<IAuthorizationHandler, DashboardAuthHandler>();
        services.AddAuthorization(o =>
            o.DefaultPolicy = new AuthorizationPolicyBuilder()
                .AddRequirements(new DashboardAuthRequirement())
                .Build());
        services.AddCascadingAuthenticationState();

        // --- 영속 (팩토리 → 싱글턴 저장소, captive-dependency 회피) ---
        services.AddDbContextFactory<SentinelDbContext>(o => o.UseSqlite($"Data Source={SentinelDbPath.Default()}"));
        services.AddSingleton<IJobRunStore, EfJobRunStore>();
        services.AddSingleton<IReportStore, EfReportStore>();
        services.AddSingleton<ISenderHistoryStore, EfSenderHistoryStore>();

        // --- 코어 ---
        services.AddSingleton<IClock, SystemClock>();
        services.AddSingleton<IJobQueue, ChannelJobQueue>();
        // 레지스트리 = built-in ICapability(먼저) + 플러그인 capability(뒤). first-wins라 built-in이
        // 플러그인과 id 충돌 시 우선한다. 플러그인은 지연 로드(PluginCapabilities)로 config 확정 후 읽힌다.
        services.AddSingleton<ICapabilityRegistry>(sp => new CapabilityRegistry(
            sp.GetServices<ICapability>().Concat(sp.GetRequiredService<PluginCapabilities>().Items),
            sp.GetService<ILogger<CapabilityRegistry>>()));
        services.AddSingleton<IJobStatusNotifier, JobStatusNotifier>();
        services.AddSingleton<JobService>();
        services.AddSingleton<IJobService>(sp => sp.GetRequiredService<JobService>());
        services.AddSingleton<ConcurrentDictionary<Guid, TaskCompletionSource<JobRun>>>(
            sp => sp.GetRequiredService<JobService>().Signals);

        // --- 스케줄 (appsettings "Schedules" → ScheduledJob 바인딩, fail-soft 검증) ---
        services.AddSingleton<IReadOnlyList<ScheduledJob>>(sp =>
            ScheduleBuilder.Build(
                config.GetSection("Schedules").Get<List<ScheduleConfig>>() ?? new List<ScheduleConfig>(),
                sp.GetRequiredService<ICapabilityRegistry>(),
                sp.GetRequiredService<ILoggerFactory>().CreateLogger("Sentinel.Schedules")));

        // --- 모듈 (ICapability 등록) ---
        services.AddMailModule(config);
        services.AddFilesModule(config);
        services.AddNotifications(config);
        services.AddLlmModule(config);

        // --- 플러그인 (외부 DLL의 ICapability, 옵트인·fail-soft) — built-in 뒤에 등록해 first-wins ---
        services.AddPlugins(config);

        // --- 호스티드 서비스: 마이그레이터가 워커보다 먼저 ---
        services.AddHostedService<DbMigratorHostedService>();
        services.AddHostedService<JobWorker>();
        services.AddHostedService<SchedulerWorker>();
        return services;
    }
}
