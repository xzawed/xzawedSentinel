using System.Collections.Concurrent;
using Microsoft.AspNetCore.Authentication.Cookies;
using Microsoft.AspNetCore.Http;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging;
using Sentinel.Abstractions;
using Sentinel.Core.Capabilities;
using Sentinel.Core.Jobs;
using Sentinel.Core.Scheduling;
using Sentinel.Infrastructure.Persistence;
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
        services.AddAuthorization();
        services.AddCascadingAuthenticationState();

        // --- 영속 (팩토리 → 싱글턴 저장소, captive-dependency 회피) ---
        services.AddDbContextFactory<SentinelDbContext>(o => o.UseSqlite($"Data Source={SentinelDbPath.Default()}"));
        services.AddSingleton<IJobRunStore, EfJobRunStore>();
        services.AddSingleton<IReportStore, EfReportStore>();
        services.AddSingleton<ISenderHistoryStore, EfSenderHistoryStore>();

        // --- 코어 ---
        services.AddSingleton<IClock, SystemClock>();
        services.AddSingleton<IJobQueue, ChannelJobQueue>();
        services.AddSingleton<ICapabilityRegistry, CapabilityRegistry>();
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
        services.AddNotifications(config);

        // --- 호스티드 서비스: 마이그레이터가 워커보다 먼저 ---
        services.AddHostedService<DbMigratorHostedService>();
        services.AddHostedService<JobWorker>();
        services.AddHostedService<SchedulerWorker>();
        return services;
    }
}
