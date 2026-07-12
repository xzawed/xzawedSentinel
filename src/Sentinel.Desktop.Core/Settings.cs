using System.Text.Json;

namespace Sentinel.Desktop.Core;

/// <summary>Persisted desktop settings. <b>Host only, by design</b> — there is deliberately no API-key
/// field, so a key can never be written to disk (the security rule: keys are session-only, never
/// persisted; they travel only via <see cref="SentinelClientFactory"/> → HttpClient Bearer header).</summary>
public sealed record AppSettings(string Host = "http://localhost:5034");

/// <summary>Load/save the (host-only) <see cref="AppSettings"/>. Fake-able for tests.</summary>
public interface ISettingsStore
{
    AppSettings Load();
    void Save(AppSettings settings);
}

/// <summary>Stores <see cref="AppSettings"/> as JSON at a path (e.g. %AppData%\Sentinel\settings.json).
/// Fail-soft: a missing/corrupt file loads defaults rather than throwing.</summary>
public sealed class JsonFileSettingsStore(string path) : ISettingsStore
{
    public AppSettings Load()
    {
        try
        {
            if (!File.Exists(path)) return new AppSettings();
            var settings = JsonSerializer.Deserialize<AppSettings>(File.ReadAllText(path));
            return settings is null || string.IsNullOrWhiteSpace(settings.Host) ? new AppSettings() : settings;
        }
        catch (Exception ex) when (ex is IOException or JsonException or UnauthorizedAccessException)
        {
            return new AppSettings();   // fail-soft
        }
    }

    public void Save(AppSettings settings)
    {
        try
        {
            var dir = Path.GetDirectoryName(path);
            if (!string.IsNullOrEmpty(dir)) Directory.CreateDirectory(dir);
            File.WriteAllText(path, JsonSerializer.Serialize(settings));
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
        {
            // fail-soft(대칭: Load도 fail-soft): 저장 실패가 재연결/기동을 막거나 앱을 죽이지 않는다.
            // 호스트는 이번 세션엔 유효하며, 다음 저장 시 복구될 수 있다.
        }
    }
}
