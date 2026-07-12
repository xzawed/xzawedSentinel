using System.Collections.ObjectModel;
using Sentinel.Client;

namespace Sentinel.Desktop.Core;

/// <summary>Builds an <see cref="ISentinelClient"/> for a host + (session-only) API key. The Avalonia app
/// supplies the real implementation (HttpClient + optional Bearer); tests supply a fake.</summary>
public delegate ISentinelClient SentinelClientFactory(string host, string? apiKey);

/// <summary>The desktop app's single root ViewModel. Depends only on <see cref="SentinelClientFactory"/>
/// and <see cref="ISettingsStore"/> (both fake-able for headless unit tests); the Avalonia views bind to it.</summary>
public sealed class MainViewModel : ViewModelBase
{
    private const int ReportTab = 1;   // MainWindow TabControl: 0 실행 / 1 리포트 / 2 잡 / 3 설정

    private readonly SentinelClientFactory _factory;
    private readonly ISettingsStore _settings;

    private ISentinelClient _client;
    private CapabilityInfo? _selectedCapability;
    private string _host;
    private string? _apiKey;
    private string _connectStatus = "";
    private int _selectedTabIndex;
    private string _runStatus = "";
    private ReportView? _currentReport;
    private string? _errorMessage;
    private bool _isBusy;

    public MainViewModel(SentinelClientFactory factory, ISettingsStore settings, string? initialApiKey = null)
    {
        _factory = factory;
        _settings = settings;
        _host = settings.Load().Host;
        if (!IsValidHost(_host)) _host = "http://localhost:5034";   // 손상된 설정도 기동을 막지 않는다
        _apiKey = initialApiKey;
        _client = factory(_host, _apiKey);

        RunCommand = new AsyncRelayCommand(RunAsync, () => SelectedCapability is not null && !IsBusy);
        RefreshCommand = new AsyncRelayCommand(LoadAsync);
        ConnectCommand = new AsyncRelayCommand(ConnectAsync, () => !IsBusy);
    }

    public ObservableCollection<CapabilityInfo> Capabilities { get; } = [];
    public ObservableCollection<SchemaFormField> FormFields { get; } = [];
    public ObservableCollection<JobInfo> Jobs { get; } = [];

    public AsyncRelayCommand RunCommand { get; }
    public AsyncRelayCommand RefreshCommand { get; }
    public AsyncRelayCommand ConnectCommand { get; }

    /// <summary>Host URL — editable and persisted (via <see cref="ConnectAsync"/>).</summary>
    public string Host
    {
        get => _host;
        set => SetProperty(ref _host, value);
    }

    /// <summary>API key — <b>session-only</b>: held in memory, never persisted or logged; flows only into
    /// the HttpClient Bearer header via the factory on <see cref="ConnectAsync"/>.</summary>
    public string? ApiKey
    {
        get => _apiKey;
        set => SetProperty(ref _apiKey, value);
    }

    public string ConnectStatus
    {
        get => _connectStatus;
        private set => SetProperty(ref _connectStatus, value);
    }

    public int SelectedTabIndex
    {
        get => _selectedTabIndex;
        set => SetProperty(ref _selectedTabIndex, value);
    }

    public CapabilityInfo? SelectedCapability
    {
        get => _selectedCapability;
        set
        {
            if (!SetProperty(ref _selectedCapability, value)) return;
            FormFields.Clear();
            if (value is not null)
                foreach (var f in SchemaForm.Build(value.InputSchema))
                    FormFields.Add(f);
            RunCommand.RaiseCanExecuteChanged();
        }
    }

    public string RunStatus
    {
        get => _runStatus;
        private set => SetProperty(ref _runStatus, value);
    }

    /// <summary>The last run's report, parsed into a shape-branched view (mail/files/raw) for the Report tab.</summary>
    public ReportView? CurrentReport
    {
        get => _currentReport;
        private set => SetProperty(ref _currentReport, value);
    }

    public string? ErrorMessage
    {
        get => _errorMessage;
        private set => SetProperty(ref _errorMessage, value);
    }

    public bool IsBusy
    {
        get => _isBusy;
        private set
        {
            if (!SetProperty(ref _isBusy, value)) return;
            RunCommand.RaiseCanExecuteChanged();
            ConnectCommand.RaiseCanExecuteChanged();
        }
    }

    /// <summary>Rebuild the client for the current <see cref="Host"/>/<see cref="ApiKey"/>, persist the
    /// <b>host only</b> (never the key), then reload. A bad host URL surfaces as <see cref="ErrorMessage"/>.</summary>
    public async Task ConnectAsync()
    {
        if (!IsValidHost(Host))
        {
            ErrorMessage = $"유효하지 않은 host URL: {Host}";
            ConnectStatus = "연결 실패";
            return;
        }
        _client = _factory(Host, ApiKey);
        _settings.Save(new AppSettings(Host));   // 호스트만 저장 — 키는 절대 영속화하지 않는다.
        await LoadAsync();
        ConnectStatus = ErrorMessage is null ? "연결됨" : "연결 실패";
    }

    private static bool IsValidHost(string? host)
        => Uri.TryCreate(host, UriKind.Absolute, out var u)
           && (u.Scheme == Uri.UriSchemeHttp || u.Scheme == Uri.UriSchemeHttps);

    /// <summary>Best-effort load: list capabilities + jobs, select the first capability.
    /// On failure sets <see cref="ErrorMessage"/>; clears it on success.</summary>
    public async Task LoadAsync()
    {
        try
        {
            var caps = await _client.ListCapabilitiesAsync();
            var jobs = await _client.GetJobsAsync();

            Capabilities.Clear();
            foreach (var c in caps) Capabilities.Add(c);
            Jobs.Clear();
            foreach (var j in jobs) Jobs.Add(j);

            SelectedCapability = Capabilities.Count > 0 ? Capabilities[0] : null;
            ErrorMessage = null;
        }
        catch (Exception ex)
        {
            ErrorMessage = ex.Message;
        }
    }

    /// <summary>Run the selected capability with the schema-built input, parse its report, and
    /// switch to the Report tab.</summary>
    public async Task RunAsync()
    {
        var cap = SelectedCapability;
        if (cap is null) return;

        IsBusy = true;
        ErrorMessage = null;
        CurrentReport = null;
        RunStatus = "Running…";
        try
        {
            var input = SchemaForm.ToJson(FormFields);
            var res = await _client.RunAsync(cap.Id, input);
            RunStatus = res.Status;
            if (res.Error is not null) ErrorMessage = res.Error;
            if (res.ReportId is not null)
            {
                var json = await _client.GetReportJsonAsync(res.ReportId);
                CurrentReport = ReportView.Parse(json);
                SelectedTabIndex = ReportTab;   // 실행 후 리포트 탭으로 전환
            }
        }
        catch (Exception ex)
        {
            ErrorMessage = ex.Message;
        }
        finally
        {
            IsBusy = false;
            RunCommand.RaiseCanExecuteChanged();
        }
    }
}
