namespace Sentinel.Host.Composition;

/// <summary>플러그인 로딩 옵션. Directory가 상대면 AppContext.BaseDirectory 기준, 절대 경로도 허용.</summary>
public sealed class PluginOptions
{
    public const string SectionName = "Plugins";
    public string Directory { get; set; } = "plugins";
}
