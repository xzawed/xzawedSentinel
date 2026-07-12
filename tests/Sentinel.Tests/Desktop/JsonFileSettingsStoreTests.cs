using Sentinel.Desktop.Core;
using Xunit;

namespace Sentinel.Tests.Desktop;

public sealed class JsonFileSettingsStoreTests : IDisposable
{
    private readonly string _path =
        Path.Combine(Path.GetTempPath(), "sentinel-settings-" + Guid.NewGuid().ToString("N") + ".json");

    public void Dispose()
    {
        try { if (File.Exists(_path)) File.Delete(_path); } catch { /* best-effort */ }
    }

    [Fact]
    public void Save_then_Load_round_trips_host()
    {
        new JsonFileSettingsStore(_path).Save(new AppSettings("http://myhost:1234/"));
        Assert.Equal("http://myhost:1234/", new JsonFileSettingsStore(_path).Load().Host);
    }

    [Fact]
    public void Missing_file_loads_default()
        => Assert.Equal("http://localhost:5034", new JsonFileSettingsStore(_path).Load().Host);

    [Fact]
    public void Corrupt_file_loads_default_fail_soft()
    {
        File.WriteAllText(_path, "{ this is not valid json ");
        Assert.Equal("http://localhost:5034", new JsonFileSettingsStore(_path).Load().Host);
    }

    [Fact]
    public void Save_is_fail_soft_when_target_is_unwritable()
    {
        // 경로가 실제로는 디렉터리 → File.WriteAllText는 던지지만 Save는 삼켜야 한다(앱 크래시 방지).
        var dirAsPath = Path.Combine(Path.GetTempPath(), "sentinel-settings-dir-" + Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(dirAsPath);
        try
        {
            var ex = Record.Exception(() => new JsonFileSettingsStore(dirAsPath).Save(new AppSettings("http://h/")));
            Assert.Null(ex);   // 예외 없이 조용히 실패
        }
        finally
        {
            try { Directory.Delete(dirAsPath, true); } catch { /* best-effort */ }
        }
    }

    [Fact]
    public void Saved_file_never_contains_an_api_key()
    {
        // 구조적 보안 가드: AppSettings에 키 필드가 없어 저장 파일에 키가 담길 수 없다.
        new JsonFileSettingsStore(_path).Save(new AppSettings("http://h/"));
        var content = File.ReadAllText(_path);
        Assert.DoesNotContain("apikey", content, StringComparison.OrdinalIgnoreCase);
        Assert.DoesNotContain("bearer", content, StringComparison.OrdinalIgnoreCase);
        Assert.Contains("http://h/", content);
    }
}
