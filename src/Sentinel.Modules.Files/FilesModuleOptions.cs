namespace Sentinel.Modules.Files;

public sealed class FilesModuleOptions
{
    public const string SectionName = "FilesModule";
    public string Root { get; set; } = "";     // 설정 시 path를 이 하위로 제한(옵트인)
    public int DefaultTopN { get; set; } = 10;
    public int MaxFiles { get; set; } = 50_000; // 열거 상한(DoS 방지)
}
