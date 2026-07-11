namespace Sentinel.Host.Components.Shared;

public static class ChartScale
{
    /// <summary>값 배열을 최대값 기준 maxPixels로 정규화한 막대 폭(px, 정수) 배열로.</summary>
    public static int[] BarWidths(IReadOnlyList<int> values, int maxPixels)
    {
        int max = values.Count == 0 ? 0 : values.Max();
        if (max <= 0) return new int[values.Count];
        return values.Select(v => (int)Math.Round((double)v / max * maxPixels, MidpointRounding.AwayFromZero)).ToArray();
    }
}
