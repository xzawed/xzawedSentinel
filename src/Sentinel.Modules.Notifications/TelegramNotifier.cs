using System.Text;
using System.Text.Json;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;
using Sentinel.Abstractions;
namespace Sentinel.Modules.Notifications;

public sealed class TelegramNotifier(HttpClient http, IOptions<TelegramOptions> options,
                                     ILogger<TelegramNotifier> logger) : INotifier
{
    private readonly TelegramOptions _o = options.Value;

    public async Task SendAsync(NotificationMessage message, CancellationToken ct = default)
    {
        if (string.IsNullOrWhiteSpace(_o.BotToken) || string.IsNullOrWhiteSpace(_o.ChatId))
        {
            logger.LogWarning("Telegram is not configured (BotToken/ChatId missing); skipping notification.");
            return;
        }
        var url = $"https://api.telegram.org/bot{_o.BotToken}/sendMessage";
        var body = JsonSerializer.Serialize(new { chat_id = _o.ChatId, text = message.Text });
        using var content = new StringContent(body, Encoding.UTF8, "application/json");
        using var resp = await http.PostAsync(url, content, ct);
        resp.EnsureSuccessStatusCode();
    }
}
