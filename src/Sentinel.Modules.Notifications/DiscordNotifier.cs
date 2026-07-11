using System.Text;
using System.Text.Encodings.Web;
using System.Text.Json;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;
using Sentinel.Abstractions;
namespace Sentinel.Modules.Notifications;

/// <summary>Discord 웹훅 INotifier. 플레인 content(코드블록)로 전송, 멘션 억제. TelegramNotifier와 동형.</summary>
public sealed class DiscordNotifier(HttpClient http, IOptions<DiscordOptions> options,
                                    ILogger<DiscordNotifier> logger) : INotifier
{
    private const int MaxContent = 2000;
    private readonly DiscordOptions _o = options.Value;

    // 기본 JavaScriptEncoder는 백틱(`) 등을 \uXXXX로 이스케이프한다 (HTML 임베드 대비 보수적 인코딩).
    // 이 payload는 Discord API로만 전송되고 HTML에 임베드되지 않으므로 코드펜스가 원문 그대로 전달되도록 완화된 인코더를 사용한다.
    private static readonly JsonSerializerOptions JsonOptions = new()
    {
        Encoder = JavaScriptEncoder.UnsafeRelaxedJsonEscaping,
    };

    public async Task SendAsync(NotificationMessage message, CancellationToken ct = default)
    {
        if (string.IsNullOrWhiteSpace(_o.WebhookUrl))
        {
            logger.LogWarning("Discord is not configured (WebhookUrl missing); skipping notification.");
            return;
        }
        // 신뢰 불가 텍스트 → 코드블록으로 마크다운 무력화 + 멘션 억제(allowed_mentions). 코드펜스 포함 2000자 truncate.
        var fenced = "```\n" + message.Text + "\n```";
        var content = fenced.Length > MaxContent ? fenced[..MaxContent] : fenced;
        // 서로게이트 쌍 중간에서 잘리면 외톨이 서로게이트가 남으므로 마지막 high surrogate는 버린다.
        if (content.Length > 0 && char.IsHighSurrogate(content[^1])) content = content[..^1];
        var body = JsonSerializer.Serialize(new
        {
            content,
            allowed_mentions = new { parse = Array.Empty<string>() },
        }, JsonOptions);
        using var payload = new StringContent(body, Encoding.UTF8, "application/json");
        using var resp = await http.PostAsync(_o.WebhookUrl, payload, ct);
        resp.EnsureSuccessStatusCode();
    }
}
