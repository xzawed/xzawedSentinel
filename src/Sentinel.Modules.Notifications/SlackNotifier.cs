using System.Text;
using System.Text.Json;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;
using Sentinel.Abstractions;
namespace Sentinel.Modules.Notifications;

/// <summary>Slack 인커밍 웹훅 INotifier. 코드블록 text로 전송, 링크 언펄 억제. DiscordNotifier와 동형.</summary>
public sealed class SlackNotifier(HttpClient http, IOptions<SlackOptions> options,
                                  ILogger<SlackNotifier> logger) : INotifier
{
    private const int MaxText = 3900;

    // U+200B ZERO WIDTH SPACE. 신뢰 불가 텍스트의 백틱마다 삽입해 ```가 연속되지 못하게 한다.
    // (char)0x200B로 선언 — 소스에 보이지 않는 문자를 넣지 않기 위함.
    private const char Zwsp = (char)0x200B;

    private readonly SlackOptions _o = options.Value;

    public async Task SendAsync(NotificationMessage message, CancellationToken ct = default)
    {
        if (string.IsNullOrWhiteSpace(_o.WebhookUrl))
        {
            logger.LogWarning("Slack is not configured (WebhookUrl missing); skipping notification.");
            return;
        }
        // 신뢰 불가 텍스트(메일 제목 등, 공격자 제어) → Slack 컨트롤 문자(&,<,>)를 먼저 이스케이프한다.
        // 코드블록은 펜스(```) 탈출이 가능해(제목에 ```가 들어오면 mrkdwn 컨텍스트로 복귀) 단독 방어로 불충분:
        // 이스케이프하면 <!channel> 브로드캐스트 핑·<url|text> 피싱 링크 등 위험 구문(모두 '<'로 시작)이 무력화된다.
        // Slack 규칙: & → &amp;, < → &lt;, > → &gt; (& 먼저).
        // 추가로 백틱마다 ZWSP를 삽입해 코드펜스 탈출을 막는다 → 뒤따르는 '맨(꺾쇠 없는) URL' 자동링크 잔여까지 차단.
        // 마지막에 코드펜스 포함 truncate + 서로게이트-세이프.
        var safe = message.Text
            .Replace("&", "&amp;").Replace("<", "&lt;").Replace(">", "&gt;")
            .Replace("`", "`" + Zwsp);
        var fenced = "```\n" + safe + "\n```";
        var text = fenced.Length > MaxText ? fenced[..MaxText] : fenced;
        // 서로게이트 쌍 중간에서 잘리면 외톨이 서로게이트가 남으므로 마지막 high surrogate는 버린다.
        if (text.Length > 0 && char.IsHighSurrogate(text[^1])) text = text[..^1];
        var body = JsonSerializer.Serialize(new { text, unfurl_links = false, unfurl_media = false });
        using var content = new StringContent(body, Encoding.UTF8, "application/json");
        using var resp = await http.PostAsync(_o.WebhookUrl, content, ct);
        resp.EnsureSuccessStatusCode();
    }
}
