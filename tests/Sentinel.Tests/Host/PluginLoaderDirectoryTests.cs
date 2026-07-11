using Microsoft.Extensions.Logging.Abstractions;
using Sentinel.Host.Composition;
using Xunit;

namespace Sentinel.Tests.Host;

/// <summary>LoadFromDirectory의 파일 수준 fail-soft 검증: 미존재/빈 디렉터리 → 빈 리스트,
/// 비-PE 가비지 .dll → 스킵(throw 없음).</summary>
public class PluginLoaderDirectoryTests
{
    [Fact]
    public void Missing_directory_returns_empty()
    {
        var dir = Path.Combine(Path.GetTempPath(), $"sentinel-plugins-missing-{Guid.NewGuid():N}");
        var loaded = PluginLoader.LoadFromDirectory(dir, NullLogger.Instance);
        Assert.Empty(loaded);
    }

    [Fact]
    public void Empty_directory_returns_empty()
    {
        var dir = Path.Combine(Path.GetTempPath(), $"sentinel-plugins-empty-{Guid.NewGuid():N}");
        Directory.CreateDirectory(dir);
        try
        {
            var loaded = PluginLoader.LoadFromDirectory(dir, NullLogger.Instance);
            Assert.Empty(loaded);
        }
        finally { Directory.Delete(dir, recursive: true); }
    }

    [Fact]
    public void Garbage_dll_is_skipped_without_throwing()
    {
        var dir = Path.Combine(Path.GetTempPath(), $"sentinel-plugins-garbage-{Guid.NewGuid():N}");
        Directory.CreateDirectory(dir);
        try
        {
            File.WriteAllBytes(Path.Combine(dir, "x.dll"), new byte[] { 0x00, 0x01, 0x02, 0x03, 0x04 });
            var loaded = PluginLoader.LoadFromDirectory(dir, NullLogger.Instance);   // throw 없어야 함
            Assert.Empty(loaded);
        }
        finally { Directory.Delete(dir, recursive: true); }
    }
}
