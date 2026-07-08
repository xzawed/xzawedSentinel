namespace Sentinel.Modules.Mail;

public sealed class ImapOptions
{
    public const string SectionName = "Imap";
    public string Host { get; set; } = "";
    public int Port { get; set; } = 993;
    public string User { get; set; } = "";
    public string Password { get; set; } = "";   // 앱 비밀번호(비밀 저장소에서 주입)
    public string Folder { get; set; } = "INBOX";
}
