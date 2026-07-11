namespace Sentinel.Modules.Files;

/// <summary>System.IO 기반 디렉터리 열거. 읽기 전용(내용 미접근). System.IO 타입은 이 클래스 밖으로 노출 안 함.</summary>
public sealed class PhysicalFileSystemSource : IFileSystemSource
{
    public Task<FileScanResult> ScanAsync(string path, bool recursive, int maxFiles, CancellationToken ct = default)
    {
        if (!Directory.Exists(path)) throw new DirectoryNotFoundException($"Directory not found: {path}");
        var opts = new EnumerationOptions
        {
            IgnoreInaccessible = true,             // 권한 없는 항목은 스킵(전체 실패 방지)
            RecurseSubdirectories = recursive,
            AttributesToSkip = FileAttributes.ReparsePoint,   // 심링크/정션 미추적(루프 방지)
        };
        var files = new List<FileEntry>();
        var truncated = false;
        foreach (var full in Directory.EnumerateFiles(path, "*", opts))
        {
            ct.ThrowIfCancellationRequested();
            if (files.Count >= maxFiles) { truncated = true; break; }
            FileInfo info;
            try { info = new FileInfo(full); } catch { continue; }   // 열거 후 사라진 파일 등은 스킵
            files.Add(new FileEntry(full, info.Name, info.Extension, SafeLength(info), new DateTimeOffset(info.LastWriteTimeUtc, TimeSpan.Zero)));
        }
        return Task.FromResult(new FileScanResult(files, truncated));
    }

    private static long SafeLength(FileInfo info) { try { return info.Length; } catch { return 0; } }
}
