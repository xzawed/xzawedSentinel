using System;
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
            var host = Environment.GetEnvironmentVariable("SENTINEL_HOST") ?? "http://localhost:5034";
            if (!host.EndsWith('/')) host += "/";

            var http = new HttpClient { BaseAddress = new Uri(host) };
            var key = Environment.GetEnvironmentVariable("SENTINEL_API_KEY");
            if (!string.IsNullOrEmpty(key))
                http.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", key);

            var vm = new MainViewModel(new SentinelClient(http), host);
            desktop.MainWindow = new MainWindow { DataContext = vm };
            _ = vm.LoadAsync();
        }

        base.OnFrameworkInitializationCompleted();
    }
}
