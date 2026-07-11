using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.AspNetCore.TestHost;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Sentinel.Infrastructure.Persistence;
using Sentinel.Modules.Mail;
using Sentinel.Tests.Fakes;

namespace Sentinel.Tests.Integration;

/// <summary>인메모리 Host: 유효 스케줄(mail.analyze) + 무효 cron 스케줄을 인메모리 config로 주입하고,
/// 실 IMAP → 페이크, 실 DB → 임시 파일 DB로 치환. Development 환경(ValidateOnBuild)으로 부팅해
/// 잘못된 스케줄이 섞여도 호스트가 크래시 없이 부트되고 유효 스케줄만 로드됨을 검증한다(fail-soft 회귀 방지).</summary>
public sealed class ScheduleBindingFactory : WebApplicationFactory<Program>
{
    private readonly string _dbFile = Path.Combine(Path.GetTempPath(), $"sentinel-sched-{Guid.NewGuid():N}.db");

    protected override void ConfigureWebHost(IWebHostBuilder builder)
    {
        builder.UseEnvironment("Development");
        builder.ConfigureAppConfiguration((_, cb) =>
        {
            cb.AddInMemoryCollection(new Dictionary<string, string?>
            {
                ["Schedules:0:CapabilityId"] = "mail.analyze",
                ["Schedules:0:Cron"] = "0 8 * * *",
                ["Schedules:0:Input"] = "{\"topN\":10}",
                ["Schedules:1:CapabilityId"] = "mail.analyze",
                ["Schedules:1:Cron"] = "not-a-valid-cron",   // 무효 → 스킵되어야 함
                ["Schedules:1:Input"] = "{}",
            });
        });
        builder.ConfigureTestServices(services =>
        {
            services.RemoveAll<IMailSource>();
            services.AddSingleton<IMailSource>(new FakeMailSource(Array.Empty<MailHeader>()));
            services.RemoveAll(typeof(IDbContextFactory<SentinelDbContext>));
            services.RemoveAll<DbContextOptions<SentinelDbContext>>();
            services.AddDbContextFactory<SentinelDbContext>(o => o.UseSqlite($"Data Source={_dbFile};Pooling=False"));
        });
    }

    protected override void Dispose(bool disposing)
    {
        base.Dispose(disposing);
        if (disposing && File.Exists(_dbFile)) File.Delete(_dbFile);
    }
}
