using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.AspNetCore.TestHost;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Sentinel.Abstractions;
using Sentinel.Infrastructure.Persistence;
using Sentinel.Modules.Mail;
using Sentinel.Tests.Fakes;

namespace Sentinel.Tests.Integration;

/// <summary>인메모리 Host: 실 IMAP → 페이크, 실 알림 → 기록용 페이크, 실 DB → 임시 파일 DB로 치환.
/// 같은 팩토리 인스턴스(=같은 임시 DB)로 두 번 실행해 크로스-런 발신자 이력을 검증한다.</summary>
public sealed class MailNotifyFactory : WebApplicationFactory<Program>
{
    private readonly string _dbFile = Path.Combine(Path.GetTempPath(), $"sentinel-xrun-{Guid.NewGuid():N}.db");
    public RecordingNotifier Notifier { get; } = new();
    public IReadOnlyList<MailHeader> Headers { get; set; } =
    [
        MailHeader.FromAddress("a@x.com", "weekly newsletter", DateTimeOffset.UtcNow),
        MailHeader.FromAddress("b@y.com", "hi", DateTimeOffset.UtcNow),
    ];

    protected override void ConfigureWebHost(IWebHostBuilder builder)
    {
        builder.UseEnvironment("Development");
        builder.ConfigureTestServices(services =>
        {
            services.RemoveAll<IMailSource>();
            services.AddSingleton<IMailSource>(new FakeMailSource(Headers));

            services.RemoveAll<INotifier>();
            services.AddSingleton<INotifier>(Notifier);

            services.RemoveAll(typeof(IDbContextFactory<SentinelDbContext>));
            services.RemoveAll<DbContextOptions<SentinelDbContext>>();
            services.AddDbContextFactory<SentinelDbContext>(o => o.UseSqlite($"Data Source={_dbFile};Pooling=False"));

            services.Configure<MailModuleOptions>(o =>
            {
                o.NotificationTrigger = NotificationTrigger.OnNewSenders;
                o.DashboardBaseUrl = "http://localhost:5034/";  // P2-6: 다이제스트 리포트 링크(끝 슬래시 → TrimEnd 경로도 구동)
            });
        });
    }

    protected override void Dispose(bool disposing)
    {
        base.Dispose(disposing);
        if (disposing && File.Exists(_dbFile)) File.Delete(_dbFile);
    }
}
