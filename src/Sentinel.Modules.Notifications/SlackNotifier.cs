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
    private readonly SlackOptions _o = options.Value;

    public async Task SendAsync(NotificationMessage message, CancellationToken ct = default)
    {
        if (string.IsNullOrWhiteSpace(_o.WebhookUrl))
        {
            logger.LogWarning("Slack is not configured (WebhookUrl missing); skipping notification.");
            return;
        }
        // 신뢰 불가 텍스트 → 코드블록으로 mrkdwn 무력화. 코드펜스 포함 truncate + 서로게이트-세이프.
        var fenced = "```\n" + message.Text + "\n```";
        var text = fenced.Length > MaxText ? fenced[..MaxText] : fenced;
        // 서로게이트 쌍 중간에서 잘리면 외톨이 서로게이트가 남으므로 마지막 high surrogate는 버린다.
        if (text.Length > 0 && char.IsHighSurrogate(text[^1])) text = text[..^1];
        var body = JsonSerializer.Serialize(new { text, unfurl_links = false, unfurl_media = false });
        using var content = new StringContent(body, Encoding.UTF8, "application/json");
        using var resp = await http.PostAsync(_o.WebhookUrl, content, ct);
        resp.EnsureSuccessStatusCode();
    }
}
