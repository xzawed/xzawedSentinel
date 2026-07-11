using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.AspNetCore.TestHost;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Sentinel.Infrastructure.Persistence;
using Sentinel.Modules.Mail;
using Sentinel.Tests.Fakes;

namespace Sentinel.Tests.Integration;

/// <summary>인메모리 Host: 실 IMAP → 페이크, 실 DB → 임시 파일 DB로 치환.
/// Development 환경으로 부팅해 DI ValidateScopes/ValidateOnBuild를 켠 채 전체 그래프를 검증한다.</summary>
public sealed class SentinelWebFactory : WebApplicationFactory<Program>
{
    private readonly string _dbFile = Path.Combine(Path.GetTempPath(), $"sentinel-it-{Guid.NewGuid():N}.db");
    public IReadOnlyList<MailHeader> Headers { get; set; } =
    [
        MailHeader.FromAddress("a@x.com", "weekly newsletter", DateTimeOffset.UtcNow),
        MailHeader.FromAddress("a@x.com", "receipt #7", DateTimeOffset.UtcNow),
        MailHeader.FromAddress("b@y.com", "안녕하세요", DateTimeOffset.UtcNow),
    ];

    protected override void ConfigureWebHost(IWebHostBuilder builder)
    {
        // Development: DI scope validation (ValidateScopes/ValidateOnBuild) 활성화 —
        // 슬라이스1 T5.1의 Production 부팅 스모크가 놓친 captive-dependency 결함을 여기서 잡는다.
        builder.UseEnvironment("Development");

        builder.ConfigureTestServices(services =>
        {
            // 실 IMAP → 페이크
            services.RemoveAll<IMailSource>();
            services.AddSingleton<IMailSource>(new FakeMailSource(Headers));

            // 실 DB → 임시 파일 DB (Pooling=False: Windows 파일 핸들 잠금으로 인한 정리 실패 회피)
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
