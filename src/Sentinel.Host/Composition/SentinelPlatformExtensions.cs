using System.Collections.Concurrent;
using System.Text.Json;
using Microsoft.EntityFrameworkCore;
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

        // --- 스케줄 (appsettings "Schedules" → ScheduledJob 바인딩) ---
        services.AddSingleton<IReadOnlyList<ScheduledJob>>(_ =>
        {
            var configs = config.GetSection("Schedules").Get<List<ScheduleConfig>>() ?? new List<ScheduleConfig>();
            var jobs = new List<ScheduledJob>();
            foreach (var c in configs)
            {
                using var doc = JsonDocument.Parse(string.IsNullOrWhiteSpace(c.Input) ? "{}" : c.Input);
                jobs.Add(new ScheduledJob(c.CapabilityId, c.Cron, doc.RootElement.Clone()));
            }
            return jobs;
        });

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
