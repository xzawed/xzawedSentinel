namespace Sentinel.Modules.Files;

public sealed record ExtensionStat(string Extension, int Count, long SizeBytes);
public sealed record FileStat(string Name, long SizeBytes, DateTimeOffset LastModified);

public sealed record FileReport(
    int TotalFiles,
    long TotalSizeBytes,
    IReadOnlyList<ExtensionStat> ByExtension,   // 크기 desc, 상위 topN
    IReadOnlyList<FileStat> LargestFiles,        // 크기 desc, 상위 topN
    FileStat? Newest,
    FileStat? Oldest,
    bool Truncated);
