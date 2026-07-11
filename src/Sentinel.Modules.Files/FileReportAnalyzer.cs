namespace Sentinel.Modules.Files;

public static class FileReportAnalyzer
{
    public static FileReport Analyze(FileScanResult scan, int topN)
    {
        var files = scan.Files;
        var byExt = files
            .GroupBy(f => string.IsNullOrEmpty(f.Extension) ? "(none)" : f.Extension.ToLowerInvariant())
            .Select(g => new ExtensionStat(g.Key, g.Count(), g.Sum(f => f.SizeBytes)))
            .OrderByDescending(e => e.SizeBytes).ThenBy(e => e.Extension, StringComparer.Ordinal)
            .Take(topN).ToList();
        var largest = files
            .OrderByDescending(f => f.SizeBytes).ThenBy(f => f.Name, StringComparer.Ordinal)
            .Take(topN).Select(f => new FileStat(f.Name, f.SizeBytes, f.LastModified)).ToList();
        FileStat? newest = files.Count == 0 ? null
            : files.OrderByDescending(f => f.LastModified).ThenBy(f => f.Name, StringComparer.Ordinal)
                   .Select(f => new FileStat(f.Name, f.SizeBytes, f.LastModified)).First();
        FileStat? oldest = files.Count == 0 ? null
            : files.OrderBy(f => f.LastModified).ThenBy(f => f.Name, StringComparer.Ordinal)
                   .Select(f => new FileStat(f.Name, f.SizeBytes, f.LastModified)).First();
        return new FileReport(files.Count, files.Sum(f => f.SizeBytes), byExt, largest, newest, oldest, scan.Truncated);
    }
}
