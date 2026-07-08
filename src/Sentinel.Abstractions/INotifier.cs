namespace Sentinel.Abstractions;

/// <summary>알림 메시지(평문). Telegram parse_mode 미사용.</summary>
public sealed record NotificationMessage(string Text);

/// <summary>아웃바운드 알림 채널 심. 구현체는 Modules.Notifications 등에 둔다.</summary>
public interface INotifier
{
    Task SendAsync(NotificationMessage message, CancellationToken ct = default);
}
