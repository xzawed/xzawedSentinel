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
using Sentinel.Tests.Host;

namespace Sentinel.Tests.Integration;

/// <summary>인메모리 Host: Roslyn으로 컴파일한 plugin.hello DLL이 담긴 임시 폴더를
/// Plugins:Directory로 주입 → 로드→등록→REST 노출까지 엔드투엔드 검증.
/// 실 IMAP → 페이크, 실 DB → 임시 파일 DB로 치환.</summary>
public sealed class PluginFlowFactory : WebApplicationFactory<Program>
{
    private readonly string _dbFile = Path.Combine(Path.GetTempPath(), $"sentinel-plugin-{Guid.NewGuid():N}.db");
    private readonly string _pluginDir = PluginCompiler.CompileHelloPluginToTempDir();

    protected override void ConfigureWebHost(IWebHostBuilder builder)
    {
        builder.UseEnvironment("Development");
        builder.ConfigureAppConfiguration((_, cb) =>
        {
            cb.AddInMemoryCollection(new Dictionary<string, string?>
            {
                ["Plugins:Directory"] = _pluginDir,   // 절대 경로 → 그대로 스캔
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
        if (disposing)
        {
            if (File.Exists(_dbFile)) File.Delete(_dbFile);
            // 비-collectible ALC가 로드한 DLL 파일을 잠그므로 정리는 best-effort(임시 폴더라 무해).
            try { if (Directory.Exists(_pluginDir)) Directory.Delete(_pluginDir, recursive: true); }
            catch { /* 파일 잠금 — OS가 나중에 회수 */ }
        }
    }
}
