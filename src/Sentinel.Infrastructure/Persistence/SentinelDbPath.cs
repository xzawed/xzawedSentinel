namespace Sentinel.Infrastructure.Persistence;

public static class SentinelDbPath
{
    public static string Default()
    {
        var dir = Path.Combine(
            Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "xzawedSentinel");
        Directory.CreateDirectory(dir); // SQLite는 파일만 만들고 폴더는 안 만든다
        return Path.Combine(dir, "sentinel.db");
    }
}
