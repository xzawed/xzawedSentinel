using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Hosting.Server.Features;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.AspNetCore.TestHost;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Sentinel.Infrastructure.Persistence;
using Sentinel.Modules.Mail;

namespace Sentinel.E2E;

/// <summary>실 Kestrel 포트(동적) + 라이브 SignalR 서킷으로 대시보드를 브라우저가 실제로 구동할 수 있게 한다.
/// 인메모리 TestServer는 포트가 없어 Blazor Server SignalR 서킷을 붙일 수 없으므로, .NET 9+의
/// WebApplicationFactory.UseKestrel/StartServer로 실 서버를 띄운다. 실 IMAP→페이크, 실 DB→임시 파일 SQLite.</summary>
public sealed class KestrelWebFactory : WebApplicationFactory<Program>
{
    private readonly string _dbFile = Path.Combine(Path.GetTempPath(), $"sentinel-e2e-{Guid.NewGuid():N}.db");

    public string BaseUrl { get; private set; } = "";

    public static readonly IReadOnlyList<MailHeader> Headers =
    [
        MailHeader.FromAddress("a@x.com", "weekly newsletter", DateTimeOffset.UtcNow),
        MailHeader.FromAddress("a@x.com", "receipt #7", DateTimeOffset.UtcNow),
    ];

    protected override void ConfigureWebHost(IWebHostBuilder builder)
    {
        // 실 동적 포트 (StartServer/CreateClient 이전에 호출)
        UseKestrel(0);

        builder.ConfigureTestServices(services =>
        {
            // 실 IMAP → 페이크 (고정 헤더 2건 → report total==2, topSenders a@x.com)
            services.RemoveAll<IMailSource>();
            services.AddSingleton<IMailSource>(new FakeMailSource(Headers));

            // 실 DB → 임시 파일 SQLite (Pooling=False: Windows 파일 핸들 잠금으로 인한 정리 실패 회피)
            services.RemoveAll(typeof(IDbContextFactory<SentinelDbContext>));
            services.RemoveAll<DbContextOptions<SentinelDbContext>>();
            services.AddDbContextFactory<SentinelDbContext>(
                o => o.UseSqlite($"Data Source={_dbFile};Pooling=False"));
        });
    }

    /// <summary>실 Kestrel 서버를 기동하고 브라우저가 접속할 BaseUrl을 확정한다.</summary>
    public void Start()
    {
        StartServer();

        var baseAddress = ClientOptions.BaseAddress.ToString().TrimEnd('/');
        // BaseAddress가 기본값(https://localhost)일 경우 실제 바인딩된 주소로 대체.
        if (baseAddress.EndsWith("localhost", StringComparison.OrdinalIgnoreCase))
        {
            var addresses = Server.Features.Get<IServerAddressesFeature>()?.Addresses;
            if (addresses is { Count: > 0 })
                baseAddress = addresses.First().TrimEnd('/');
        }

        BaseUrl = baseAddress;
    }

    protected override void Dispose(bool disposing)
    {
        base.Dispose(disposing);
        if (File.Exists(_dbFile))
            File.Delete(_dbFile);
    }
}
