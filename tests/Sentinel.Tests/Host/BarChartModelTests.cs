using Sentinel.Host.Components.Shared;
using Xunit;

namespace Sentinel.Tests.Host;

public class BarChartModelTests
{
    [Fact]
    public void BarWidths_scales_largest_to_max_pixels()
    {
        var widths = ChartScale.BarWidths(new[] { 5, 10, 0 }, maxPixels: 200);
        Assert.Equal(100, widths[0]);  // 5/10 * 200
        Assert.Equal(200, widths[1]);  // 최대값
        Assert.Equal(0, widths[2]);
    }

    [Fact]
    public void BarWidths_all_zero_returns_zeros_no_divide_by_zero()
    {
        var widths = ChartScale.BarWidths(new[] { 0, 0 }, maxPixels: 200);
        Assert.Equal(new[] { 0, 0 }, widths);
    }
}
