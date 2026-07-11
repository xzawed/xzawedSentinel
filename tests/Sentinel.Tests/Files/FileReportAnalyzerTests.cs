using Sentinel.Modules.Files;
using Xunit;

namespace Sentinel.Tests.Files;

public class FileReportAnalyzerTests
{
    private static FileEntry F(string name, string ext, long size, DateTimeOffset modified)
        => new($"C:/x/{name}", name, ext, size, modified);

    private static readonly DateTimeOffset T0 = new(2026, 1, 1, 0, 0, 0, TimeSpan.Zero);

    [Fact]
    public void Empty_input_yields_zero_totals_and_null_newest_oldest()
    {
        var report = FileReportAnalyzer.Analyze(new FileScanResult(Array.Empty<FileEntry>(), false), 10);

        Assert.Equal(0, report.TotalFiles);
        Assert.Equal(0, report.TotalSizeBytes);
        Assert.Empty(report.ByExtension);
        Assert.Empty(report.LargestFiles);
        Assert.Null(report.Newest);
        Assert.Null(report.Oldest);
        Assert.False(report.Truncated);
    }

    [Fact]
    public void Totals_and_extension_grouping_are_case_insensitive_with_none_bucket()
    {
        var files = new[]
        {
            F("a.TXT", ".TXT", 100, T0),
            F("b.txt", ".txt", 200, T0),
            F("readme", "", 50, T0),          // no extension → "(none)"
            F("c.log", ".log", 10, T0),
        };

        var report = FileReportAnalyzer.Analyze(new FileScanResult(files, false), 10);

        Assert.Equal(4, report.TotalFiles);
        Assert.Equal(360, report.TotalSizeBytes);
        // .txt group (case-folded) = 300 bytes / 2 files, largest by size first
        var txt = Assert.Single(report.ByExtension, e => e.Extension == ".txt");
        Assert.Equal(2, txt.Count);
        Assert.Equal(300, txt.SizeBytes);
        Assert.Contains(report.ByExtension, e => e.Extension == "(none)" && e.Count == 1 && e.SizeBytes == 50);
        // ordered by SizeBytes desc: .txt(300) first
        Assert.Equal(".txt", report.ByExtension[0].Extension);
    }

    [Fact]
    public void Largest_files_sorted_by_size_desc_with_name_tiebreak_and_topN_cap()
    {
        var files = new[]
        {
            F("big.bin", ".bin", 500, T0),
            F("mid-b.bin", ".bin", 200, T0),
            F("mid-a.bin", ".bin", 200, T0),   // tie with mid-b at 200 → name Ordinal tiebreak
            F("small.bin", ".bin", 10, T0),
        };

        var report = FileReportAnalyzer.Analyze(new FileScanResult(files, false), 2);

        Assert.Equal(2, report.LargestFiles.Count);   // topN cap
        Assert.Equal("big.bin", report.LargestFiles[0].Name);
        Assert.Equal("mid-a.bin", report.LargestFiles[1].Name);   // 'a' before 'b' at equal size
    }

    [Fact]
    public void Newest_and_oldest_pick_the_extreme_last_modified()
    {
        var files = new[]
        {
            F("old.txt", ".txt", 1, T0),
            F("new.txt", ".txt", 1, T0.AddDays(10)),
            F("mid.txt", ".txt", 1, T0.AddDays(5)),
        };

        var report = FileReportAnalyzer.Analyze(new FileScanResult(files, false), 10);

        Assert.Equal("new.txt", report.Newest!.Name);
        Assert.Equal(T0.AddDays(10), report.Newest.LastModified);
        Assert.Equal("old.txt", report.Oldest!.Name);
        Assert.Equal(T0, report.Oldest.LastModified);
    }

    [Fact]
    public void Truncated_flag_is_passed_through()
    {
        var files = new[] { F("a.txt", ".txt", 1, T0) };

        var report = FileReportAnalyzer.Analyze(new FileScanResult(files, true), 10);

        Assert.True(report.Truncated);
    }

    [Fact]
    public void ByExtension_size_tie_breaks_by_extension_ordinal()
    {
        var files = new[]
        {
            F("a.b", ".b", 100, T0),
            F("a.a", ".a", 100, T0),   // equal total size → ".a" before ".b"
        };

        var report = FileReportAnalyzer.Analyze(new FileScanResult(files, false), 10);

        Assert.Equal(".a", report.ByExtension[0].Extension);
        Assert.Equal(".b", report.ByExtension[1].Extension);
    }
}
