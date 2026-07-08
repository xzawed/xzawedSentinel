using System.Text;

namespace Sentinel.Modules.Mail;

/// <summary>MailReport → Telegram 평문 다이제스트(순수 함수). parse_mode 미사용.</summary>
public static class MailDigest
{
    public static string Format(MailReport report, DateTimeOffset since, DateTimeOffset until)
    {
        var sb = new StringBuilder();
        sb.AppendLine($"📬 메일 리포트 ({since:yyyy-MM-dd} ~ {until:yyyy-MM-dd})");
        sb.AppendLine($"총 {report.Total}통");

        if (report.NewSenders.Count > 0)
            sb.AppendLine($"🆕 신규 발신자 {report.NewSenders.Count}: " + string.Join(", ", report.NewSenders.Take(10)));

        if (report.TopSenders.Count > 0)
            sb.AppendLine("상위 발신자: " + string.Join(", ", report.TopSenders.Take(5).Select(s => $"{s.Address}({s.Count})")));

        if (report.TopDomains.Count > 0)
            sb.AppendLine("상위 도메인: " + string.Join(", ", report.TopDomains.Take(5).Select(d => $"{d.Domain}({d.Count})")));

        if (report.Categories.Count > 0)
            sb.AppendLine("분류: " + string.Join(", ", report.Categories.Select(c => $"{c.Category}({c.Count})")));

        return sb.ToString().TrimEnd();
    }
}
