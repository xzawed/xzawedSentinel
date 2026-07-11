namespace Sentinel.Modules.Files;

/// <summary>스캔된 파일 하나의 메타데이터(내용 아님).</summary>
public sealed record FileEntry(string FullPath, string Name, string Extension, long SizeBytes, DateTimeOffset LastModified);

/// <summary>디렉터리 스캔 공급자. PhysicalFileSystemSource가 구현하며, 테스트는 페이크로 대체.</summary>
public interface IFileSystemSource
{
    /// <summary>루트가 없으면 DirectoryNotFoundException. maxFiles 초과 시 truncated=true.</summary>
    Task<FileScanResult> ScanAsync(string path, bool recursive, int maxFiles, CancellationToken ct = default);
}

public sealed record FileScanResult(IReadOnlyList<FileEntry> Files, bool Truncated);
