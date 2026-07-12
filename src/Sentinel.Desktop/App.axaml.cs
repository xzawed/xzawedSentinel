using System;
using System.IO;
using System.Net.Http;
using System.Net.Http.Headers;
using Avalonia;
using Avalonia.Controls.ApplicationLifetimes;
using Avalonia.Markup.Xaml;
using Sentinel.Client;
using Sentinel.Desktop.Core;

namespace Sentinel.Desktop;

public partial class App : Application
{
    public override void Initialize() => AvaloniaXamlLoader.Load(this);

    public override void OnFrameworkInitializationCompleted()
    {
        if (ApplicationLifetime is IClassicDesktopStyleApplicationLifetime desktop)
        {
            var settingsPath = Path.Combine(
                Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData),
                "Sentinel", "settings.json");
            var store = new JsonFileSettingsStore(settingsPath);

            var envHost = Environment.GetEnvironmentVariable("SENTINEL_HOST");
            var envKey = Environment.GetEnvironmentVariable("SENTINEL_API_KEY");

            // 최초 실행(설정 파일 없음) + env host가 있으면 1회 시드(host는 비밀 아님).
            if (!File.Exists(settingsPath) && !string.IsNullOrWhiteSpace(envHost))
                store.Save(new AppSettings(envHost!));

            // 실제 클라이언트 팩토리: host로 HttpClient, (세션) 키가 있으면 Bearer 헤더로만 전달한다.
            // 키는 어디에도 저장/로깅하지 않는다.
            SentinelClientFactory factory = (host, key) =>
            {
                var baseUrl = host.EndsWith('/') ? host : host + "/";
                var http = new HttpClient { BaseAddress = new Uri(baseUrl) };
                if (!string.IsNullOrEmpty(key))
                    http.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", key);
                return new SentinelClient(http);
            };

            var vm = new MainViewModel(factory, store, envKey);   // envKey = 세션 초기 키(저장 안 됨)
            desktop.MainWindow = new MainWindow { DataContext = vm };
            _ = vm.LoadAsync();
        }

        base.OnFrameworkInitializationCompleted();
    }
}
