using Sentinel.Modules.Files;
using Xunit;

namespace Sentinel.Tests.Files;

/// <summary>실제 임시 디렉터리에서만 동작하는 읽기 전용 스캔 테스트(파일 생성/삭제는 fixture 셋업/정리 한정).</summary>
public sealed class PhysicalFileSystemSourceTests : IDisposable
{
    private readonly string _dir = Path.Combine(Path.GetTempPath(), "sentinel-fs-" + Guid.NewGuid().ToString("N"));

    public PhysicalFileSystemSourceTests() => Directory.CreateDirectory(_dir);

    public void Dispose()
    {
        try { if (Directory.Exists(_dir)) Directory.Delete(_dir, recursive: true); } catch { /* best-effort cleanup */ }
    }

    private void WriteFile(string relative, string content)
    {
        var full = Path.Combine(_dir, relative);
        Directory.CreateDirectory(Path.GetDirectoryName(full)!);
        File.WriteAllText(full, content);   // test fixture setup only — the source under test never writes
    }

    [Fact]
    public async Task Scan_returns_counts_sizes_and_extensions()
    {
        WriteFile("a.txt", "hello");        // 5 bytes
        WriteFile("b.log", "world!!");      // 7 bytes

        var scan = await new PhysicalFileSystemSource().ScanAsync(_dir, recursive: true, maxFiles: 1000);

        Assert.False(scan.Truncated);
        Assert.Equal(2, scan.Files.Count);
        var a = Assert.Single(scan.Files, f => f.Name == "a.txt");
        Assert.Equal(".txt", a.Extension);
        Assert.Equal(5, a.SizeBytes);
        var b = Assert.Single(scan.Files, f => f.Name == "b.log");
        Assert.Equal(7, b.SizeBytes);
    }

    [Fact]
    public async Task Scan_non_recursive_excludes_subdirectories()
    {
        WriteFile("top.txt", "x");
        WriteFile(Path.Combine("sub", "nested.txt"), "y");

        var scan = await new PhysicalFileSystemSource().ScanAsync(_dir, recursive: false, maxFiles: 1000);

        Assert.Single(scan.Files);
        Assert.Equal("top.txt", scan.Files[0].Name);
    }

    [Fact]
    public async Task Scan_recursive_includes_subdirectories()
    {
        WriteFile("top.txt", "x");
        WriteFile(Path.Combine("sub", "nested.txt"), "y");

        var scan = await new PhysicalFileSystemSource().ScanAsync(_dir, recursive: true, maxFiles: 1000);

        Assert.Equal(2, scan.Files.Count);
    }

    [Fact]
    public async Task Scan_stops_at_maxFiles_and_sets_truncated()
    {
        for (int i = 0; i < 5; i++) WriteFile($"f{i}.txt", "x");

        var scan = await new PhysicalFileSystemSource().ScanAsync(_dir, recursive: false, maxFiles: 3);

        Assert.True(scan.Truncated);
        Assert.Equal(3, scan.Files.Count);
    }

    [Fact]
    public async Task Scan_observes_cancellation_during_directory_traversal_even_with_no_files()
    {
        // 파일 없이 하위 디렉터리만 있는 트리. 옛 구현은 취소를 파일 루프에서만 관찰하므로
        // (EnumerateFiles가 파일을 하나도 내지 않으면) 취소를 놓친다 — 디렉터리 순회 중에도 관찰해야 한다.
        Directory.CreateDirectory(Path.Combine(_dir, "a", "b", "c"));
        Directory.CreateDirectory(Path.Combine(_dir, "d", "e"));
        using var cts = new CancellationTokenSource();
        cts.Cancel();   // 이미 취소된 토큰

        await Assert.ThrowsAnyAsync<OperationCanceledException>(
            () => new PhysicalFileSystemSource().ScanAsync(_dir, recursive: true, maxFiles: 1000, cts.Token));
    }

    [Fact]
    public async Task Scan_missing_directory_throws_DirectoryNotFound()
    {
        var missing = Path.Combine(_dir, "does-not-exist");

        await Assert.ThrowsAsync<DirectoryNotFoundException>(
            () => new PhysicalFileSystemSource().ScanAsync(missing, recursive: false, maxFiles: 10));
    }
}
