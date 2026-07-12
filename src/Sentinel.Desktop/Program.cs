using Avalonia;

namespace Sentinel.Desktop;

internal static class Program
{
    // Avalonia 초기화는 다른 것보다 먼저. 비주얼라이저(디자인 타임)도 이 API를 쓴다.
    [STAThread]
    public static void Main(string[] args)
        => BuildAvaloniaApp().StartWithClassicDesktopLifetime(args);

    public static AppBuilder BuildAvaloniaApp()
        => AppBuilder.Configure<App>()
            .UsePlatformDetect()
            .LogToTrace();
}
