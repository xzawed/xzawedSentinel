using System.Text.Json;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging.Abstractions;
using Microsoft.Extensions.Options;
using Sentinel.Abstractions;
using Sentinel.Modules.Files;
using Sentinel.Tests.Fakes;
using Xunit;

namespace Sentinel.Tests.Files;

public class FileReportCapabilityTests
{
    /// <summary>지정한 결과를 그대로 반환하는 페이크 소스. 마지막 호출 인자를 기록해 전달 검증.</summary>
    private sealed class FakeFileSystemSource(FileScanResult result) : IFileSystemSource
    {
        public string? LastPath { get; private set; }
        public bool LastRecursive { get; private set; }
        public int LastMaxFiles { get; private set; }

        public Task<FileScanResult> ScanAsync(string path, bool recursive, int maxFiles, CancellationToken ct = default)
        {
            LastPath = path;
            LastRecursive = recursive;
            LastMaxFiles = maxFiles;
            return Task.FromResult(result);
        }
    }

    private static readonly DateTimeOffset T0 = new(2026, 1, 1, 0, 0, 0, TimeSpan.Zero);

    private static FileScanResult Sample(bool truncated = false) => new(
        new[]
        {
            new FileEntry("C:/x/a.txt", "a.txt", ".txt", 100, T0),
            new FileEntry("C:/x/b.log", "b.log", ".log", 50, T0.AddDays(1)),
        }, truncated);

    private static CapabilityContext Ctx(IReportStore store)
    {
        var sp = new ServiceCollection().AddSingleton(store).BuildServiceProvider();
        return new CapabilityContext { Logger = NullLogger.Instance, Services = sp };
    }

    private static FileReportCapability Cap(IFileSystemSource source, FilesModuleOptions? o = null)
        => new(source, Options.Create(o ?? new FilesModuleOptions()));

    [Fact]
    public void Descriptor_id_is_files_report_with_object_schema()
    {
        var cap = Cap(new FakeFileSystemSource(Sample()));
        Assert.Equal("files.report", cap.Descriptor.Id);
        Assert.Equal("object", cap.Descriptor.InputSchema.GetProperty("type").GetString());
    }

    [Fact]
    public async Task Execute_saves_report_and_payload_has_camelcase_keys()
    {
        var source = new FakeFileSystemSource(Sample());
        var store = new InMemoryReportStore();
        var input = JsonSerializer.SerializeToElement(new { path = "C:/x", topN = 10 });

        var result = await Cap(source).ExecuteAsync(Ctx(store), input, default);

        Assert.Equal(CapabilityStatus.Succeeded, result.Status);
        Assert.NotNull(result.ArtifactId);
        Assert.StartsWith("files-", result.ArtifactId);
        Assert.True(store.Saved.ContainsKey(result.ArtifactId!));

        var p = result.Output!.Value;
        Assert.Equal(2, p.GetProperty("totalFiles").GetInt32());
        Assert.Equal(150, p.GetProperty("totalSizeBytes").GetInt64());
        Assert.False(p.GetProperty("truncated").GetBoolean());
        // nested record properties are PascalCase (casing contract)
        var largest = p.GetProperty("largestFiles")[0];
        Assert.Equal("a.txt", largest.GetProperty("Name").GetString());
        Assert.Equal(100, largest.GetProperty("SizeBytes").GetInt64());
        var ext = p.GetProperty("byExtension")[0];
        Assert.Equal(".txt", ext.GetProperty("Extension").GetString());
        Assert.Equal(1, ext.GetProperty("Count").GetInt32());
    }

    [Fact]
    public async Task Execute_defaults_recursive_true_and_topN_from_options()
    {
        var source = new FakeFileSystemSource(Sample());
        var store = new InMemoryReportStore();
        var input = JsonSerializer.SerializeToElement(new { path = "C:/x" });   // no recursive/topN

        var result = await Cap(source, new FilesModuleOptions { DefaultTopN = 7, MaxFiles = 1234 }).ExecuteAsync(Ctx(store), input, default);

        Assert.Equal(CapabilityStatus.Succeeded, result.Status);
        Assert.True(source.LastRecursive);                 // default true
        Assert.Equal(1234, source.LastMaxFiles);           // MaxFiles passed through
        Assert.True(result.Output!.Value.GetProperty("recursive").GetBoolean());
    }

    [Fact]
    public async Task Execute_passes_recursive_false_when_specified()
    {
        var source = new FakeFileSystemSource(Sample());
        var store = new InMemoryReportStore();
        var input = JsonSerializer.SerializeToElement(new { path = "C:/x", recursive = false });

        await Cap(source).ExecuteAsync(Ctx(store), input, default);

        Assert.False(source.LastRecursive);
    }

    [Fact]
    public async Task Execute_truncated_is_reflected_in_payload()
    {
        var source = new FakeFileSystemSource(Sample(truncated: true));
        var store = new InMemoryReportStore();
        var input = JsonSerializer.SerializeToElement(new { path = "C:/x" });

        var result = await Cap(source).ExecuteAsync(Ctx(store), input, default);

        Assert.True(result.Output!.Value.GetProperty("truncated").GetBoolean());
    }

    [Fact]
    public async Task Execute_without_path_throws_ArgumentException()
    {
        var source = new FakeFileSystemSource(Sample());
        var input = JsonSerializer.SerializeToElement(new { topN = 10 });   // no path

        await Assert.ThrowsAsync<ArgumentException>(
            () => Cap(source).ExecuteAsync(Ctx(new InMemoryReportStore()), input, default));
    }

    [Fact]
    public async Task Execute_with_Root_set_and_outside_path_throws_UnauthorizedAccess()
    {
        var root = Path.Combine(Path.GetTempPath(), "sentinel-root-" + Guid.NewGuid().ToString("N"));
        var outside = Path.Combine(Path.GetTempPath(), "sentinel-other-" + Guid.NewGuid().ToString("N"));
        var source = new FakeFileSystemSource(Sample());
        var input = JsonSerializer.SerializeToElement(new { path = outside });

        var cap = Cap(source, new FilesModuleOptions { Root = root });

        await Assert.ThrowsAsync<UnauthorizedAccessException>(
            () => cap.ExecuteAsync(Ctx(new InMemoryReportStore()), input, default));
    }

    [Fact]
    public async Task Execute_with_Root_set_and_traversal_path_throws_UnauthorizedAccess()
    {
        var root = Path.Combine(Path.GetTempPath(), "sentinel-root-" + Guid.NewGuid().ToString("N"));
        var source = new FakeFileSystemSource(Sample());
        // ..\ traversal escapes the root even though it textually starts under it
        var input = JsonSerializer.SerializeToElement(new { path = Path.Combine(root, "..", "escape") });

        var cap = Cap(source, new FilesModuleOptions { Root = root });

        await Assert.ThrowsAsync<UnauthorizedAccessException>(
            () => cap.ExecuteAsync(Ctx(new InMemoryReportStore()), input, default));
    }

    /// <summary>Windows 정션 생성(mklink /J, 무권한). 성공 시 true. 비-Windows/실패 시 false → 호출부가 심링크로 폴백.</summary>
    private static bool TryCreateJunction(string link, string target)
    {
        try
        {
            var psi = new System.Diagnostics.ProcessStartInfo("cmd.exe", $"/c mklink /J \"{link}\" \"{target}\"")
            {
                UseShellExecute = false,
                CreateNoWindow = true,
                RedirectStandardOutput = true,
                RedirectStandardError = true,
            };
            using var p = System.Diagnostics.Process.Start(psi);
            if (p is null) return false;
            p.WaitForExit(10_000);
            return p.HasExited && p.ExitCode == 0 && Directory.Exists(link);
        }
        catch { return false; }   // cmd.exe 없음(비-Windows) 등
    }

    [Fact]
    public async Task Execute_with_Root_set_rejects_symlink_escaping_root()
    {
        // Root 하위에 심어진 심링크/정션이 Root 밖을 가리키면 어휘 접두 검사는 통과하지만
        // 실경로가 샌드박스를 벗어나므로 거부돼야 한다(리파스포인트 방어).
        var baseDir = Path.Combine(Path.GetTempPath(), "sentinel-fx-" + Guid.NewGuid().ToString("N"));
        var root = Path.Combine(baseDir, "root");
        var outside = Path.Combine(baseDir, "outside");
        Directory.CreateDirectory(root);
        Directory.CreateDirectory(outside);
        var link = Path.Combine(root, "escape");   // Root 하위 경로지만 실제로는 outside를 가리킴
        try
        {
            // 정션(mklink /J)은 Windows에서 권한이 필요 없어 먼저 시도 → 표준 사용자·CI에서도 어서션이 실제로 실행된다.
            // 실패하면(비-Windows 등) 심링크로 폴백(리눅스는 무권한), 둘 다 안 되면 스킵.
            if (!TryCreateJunction(link, outside))
            {
                try { Directory.CreateSymbolicLink(link, outside); }
                catch (Exception ex) when (ex is IOException or UnauthorizedAccessException or PlatformNotSupportedException)
                {
                    return;   // 이 환경에선 리파스포인트 생성 불가 → 스킵
                }
            }

            var source = new FakeFileSystemSource(Sample());
            var input = JsonSerializer.SerializeToElement(new { path = link });
            var cap = Cap(source, new FilesModuleOptions { Root = root });

            await Assert.ThrowsAsync<UnauthorizedAccessException>(
                () => cap.ExecuteAsync(Ctx(new InMemoryReportStore()), input, default));
            Assert.Null(source.LastPath);   // 스캔에 도달하기 전에 거부돼야 함
        }
        finally
        {
            try { if (Directory.Exists(link)) Directory.Delete(link); } catch { /* best-effort */ }
            try { Directory.Delete(baseDir, recursive: true); } catch { /* best-effort */ }
        }
    }

    [Fact]
    public async Task Execute_with_Root_set_and_inside_path_succeeds()
    {
        var root = Path.Combine(Path.GetTempPath(), "sentinel-root-" + Guid.NewGuid().ToString("N"));
        var inside = Path.Combine(root, "sub");
        var source = new FakeFileSystemSource(Sample());
        var input = JsonSerializer.SerializeToElement(new { path = inside });

        var cap = Cap(source, new FilesModuleOptions { Root = root });
        var result = await cap.ExecuteAsync(Ctx(new InMemoryReportStore()), input, default);

        Assert.Equal(CapabilityStatus.Succeeded, result.Status);
        Assert.Equal(Path.GetFullPath(inside), source.LastPath);
    }
}
