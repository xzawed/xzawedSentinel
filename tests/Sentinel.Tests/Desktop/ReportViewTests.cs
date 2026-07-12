using Sentinel.Desktop.Core;
using Xunit;

namespace Sentinel.Tests.Desktop;

public sealed class ReportViewTests
{
    [Fact]
    public void Mail_shape_parses_total_and_rows()
    {
        var json = """
        {"total":42,
         "topSenders":[{"Address":"a@x.com","Count":10},{"Address":"b@y.com","Count":5}],
         "topDomains":[{"Domain":"x.com","Count":15}],
         "categories":[{"Category":"newsletter","Count":7}],
         "aiCategories":[{"Category":"업무","Count":3}]}
        """;
        var v = Assert.IsType<MailReportView>(ReportView.Parse(json));
        Assert.Equal(42, v.Total);
        Assert.Equal(2, v.TopSenders.Count);
        Assert.Equal("a@x.com", v.TopSenders[0].Label);
        Assert.Equal(10, v.TopSenders[0].Count);
        Assert.Equal("x.com", v.TopDomains[0].Label);
        Assert.Equal("newsletter", v.Categories[0].Label);
        Assert.True(v.HasAiCategories);
        Assert.Equal("업무", v.AiCategories[0].Label);
    }

    [Fact]
    public void Files_shape_parses_summary_and_lists()
    {
        var json = """
        {"totalFiles":3,"totalSizeBytes":2048,"truncated":true,
         "byExtension":[{"Extension":".txt","Count":2,"SizeBytes":1024}],
         "largestFiles":[{"Name":"big.bin","SizeBytes":2000,"LastModified":"2026-07-12T00:00:00+00:00"}],
         "newest":{"Name":"new.txt","SizeBytes":10,"LastModified":"2026-07-12T01:00:00+00:00"},
         "oldest":{"Name":"old.txt","SizeBytes":5,"LastModified":"2020-01-01T00:00:00+00:00"}}
        """;
        var v = Assert.IsType<FilesReportView>(ReportView.Parse(json));
        Assert.Equal(3, v.TotalFiles);
        Assert.Equal(2048, v.TotalSizeBytes);
        Assert.Equal("2 KB", v.HumanTotalSize);
        Assert.True(v.Truncated);
        Assert.Equal(".txt", v.ByExtension[0].Extension);
        Assert.Equal("big.bin", v.LargestFiles[0].Name);
        Assert.Equal("new.txt", v.Newest?.Name);
        Assert.Equal("old.txt", v.Oldest?.Name);
    }

    [Fact]
    public void Unknown_shape_is_raw()
    {
        var v = Assert.IsType<RawReportView>(ReportView.Parse("""{"hello":"world"}"""));
        Assert.Contains("hello", v.Json);
    }

    [Theory]
    [InlineData(null)]
    [InlineData("")]
    [InlineData("   ")]
    [InlineData("{not json")]
    [InlineData("[1,2,3]")]
    [InlineData("\"just a string\"")]
    [InlineData("""{"total":1.5}""")]              // 분수 discriminator → GetInt32 예외 대신 raw
    [InlineData("""{"total":9999999999999}""")]    // int32 초과 → raw
    [InlineData("""{"totalFiles":3.14}""")]        // 분수 → raw
    public void Malformed_or_non_object_is_raw_and_never_throws(string? json)
        => Assert.IsType<RawReportView>(ReportView.Parse(json));   // 예외 없이 raw로 강등

    [Fact]
    public void Mail_with_wrong_typed_or_missing_fields_degrades_gracefully()
    {
        // total은 숫자지만 topSenders가 문자열, categories 누락 → 빈 리스트, 예외 없음.
        var v = Assert.IsType<MailReportView>(ReportView.Parse("""{"total":1,"topSenders":"nope"}"""));
        Assert.Equal(1, v.Total);
        Assert.Empty(v.TopSenders);
        Assert.Empty(v.Categories);
        Assert.False(v.HasAiCategories);
    }

    [Fact]
    public void Files_with_oversized_size_field_degrades_to_zero_without_throwing()
    {
        // totalFiles는 유효(→files 뷰)하지만 totalSizeBytes가 Int64 초과 → 0으로 강등, 예외 없음.
        var v = Assert.IsType<FilesReportView>(ReportView.Parse("""{"totalFiles":2,"totalSizeBytes":1e30}"""));
        Assert.Equal(2, v.TotalFiles);
        Assert.Equal(0, v.TotalSizeBytes);
    }

    [Fact]
    public void HumanSize_formats_units()
    {
        Assert.Equal("512 B", ReportView.HumanSize(512));
        Assert.Equal("1 KB", ReportView.HumanSize(1024));
        Assert.Equal("1.5 KB", ReportView.HumanSize(1536));
    }
}
