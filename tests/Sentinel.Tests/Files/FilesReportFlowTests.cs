using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.AspNetCore.TestHost;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Sentinel.Infrastructure.Persistence;
using Sentinel.Modules.Files;
using Sentinel.Modules.Mail;
using Sentinel.Tests.Fakes;
using Xunit;

namespace Sentinel.Tests.Files;

/// <summary>인메모리 Host: 실 IMAP + 실 파일시스템 열거를 페이크로 치환, DB는 임시 파일.</summary>
public sealed class FilesReportWebFactory : WebApplicationFactory<Program>
{
    private readonly string _dbFile = Path.Combine(Path.GetTempPath(), $"sentinel-files-it-{Guid.NewGuid():N}.db");

    private static readonly DateTimeOffset T0 = new(2026, 1, 1, 0, 0, 0, TimeSpan.Zero);

    private sealed class FakeFileSystemSource : IFileSystemSource
    {
        public Task<FileScanResult> ScanAsync(string path, bool recursive, int maxFiles, CancellationToken ct = default)
            => Task.FromResult(new FileScanResult(new[]
            {
                new FileEntry(path + "/a.txt", "a.txt", ".txt", 100, T0),
                new FileEntry(path + "/b.txt", "b.txt", ".txt", 300, T0.AddDays(2)),
                new FileEntry(path + "/c.log", "c.log", ".log", 50, T0.AddDays(1)),
            }, Truncated: false));
    }

    protected override void ConfigureWebHost(IWebHostBuilder builder)
    {
        builder.UseEnvironment("Development");
        builder.ConfigureTestServices(services =>
        {
            services.RemoveAll<IMailSource>();
            services.AddSingleton<IMailSource>(new FakeMailSource(Array.Empty<MailHeader>()));

            services.RemoveAll<IFileSystemSource>();
            services.AddSingleton<IFileSystemSource, FakeFileSystemSource>();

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

public class FilesReportFlowTests(FilesReportWebFactory factory) : IClassFixture<FilesReportWebFactory>
{
    private readonly FilesReportWebFactory _factory = factory;

    [Fact]
    public async Task Capabilities_endpoint_lists_files_report()
    {
        var client = _factory.CreateClient();
        var doc = await client.GetFromJsonAsync<JsonElement>("/api/capabilities");
        var ids = doc.EnumerateArray().Select(e => e.GetProperty("id").GetString()).ToArray();
        Assert.Contains("files.report", ids);
    }

    [Fact]
    public async Task Run_files_report_returns_200_with_reportId_and_stored_payload()
    {
        var client = _factory.CreateClient();

        var runResp = await client.PostAsJsonAsync("/api/capabilities/files.report/run",
            new { path = Path.GetTempPath(), recursive = true, topN = 10 });
        runResp.EnsureSuccessStatusCode();
        var run = await runResp.Content.ReadFromJsonAsync<JsonElement>();
        Assert.Equal("Succeeded", run.GetProperty("status").GetString());
        var reportId = run.GetProperty("reportId").GetString();
        Assert.False(string.IsNullOrEmpty(reportId));
        Assert.StartsWith("files-", reportId);

        var report = await client.GetFromJsonAsync<JsonElement>($"/api/reports/{reportId}");
        Assert.Equal(3, report.GetProperty("totalFiles").GetInt32());
        Assert.Equal(450, report.GetProperty("totalSizeBytes").GetInt64());
        // largest first: b.txt (300) — PascalCase nested keys
        Assert.Equal("b.txt", report.GetProperty("largestFiles")[0].GetProperty("Name").GetString());
        Assert.Equal("b.txt", report.GetProperty("newest").GetProperty("Name").GetString());
        Assert.Equal("a.txt", report.GetProperty("oldest").GetProperty("Name").GetString());
    }

    [Fact]
    public async Task Report_page_renders_files_view()
    {
        var client = _factory.CreateClient();
        var runResp = await client.PostAsJsonAsync("/api/capabilities/files.report/run",
            new { path = Path.GetTempPath() });
        runResp.EnsureSuccessStatusCode();
        var reportId = (await runResp.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("reportId").GetString();

        var html = await client.GetStringAsync($"/report/{reportId}");
        Assert.Contains("report-total-files", html);
    }
}
