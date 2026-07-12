using System.Collections.ObjectModel;
using System.Text.Json;
using Sentinel.Client;

namespace Sentinel.Desktop.Core;

/// <summary>The dashboard's single root ViewModel. Depends only on <see cref="ISentinelClient"/>
/// (fake-able for headless unit tests); the Avalonia View binds to it.</summary>
public sealed class MainViewModel : ViewModelBase
{
    private readonly ISentinelClient _client;
    private CapabilityInfo? _selectedCapability;
    private string _runStatus = "";
    private string? _reportText;
    private string? _errorMessage;
    private bool _isBusy;

    public MainViewModel(ISentinelClient client, string host)
    {
        _client = client;
        Host = host;
        RunCommand = new AsyncRelayCommand(RunAsync, () => SelectedCapability is not null && !IsBusy);
        RefreshCommand = new AsyncRelayCommand(LoadAsync);
    }

    public string Host { get; }

    public ObservableCollection<CapabilityInfo> Capabilities { get; } = [];
    public ObservableCollection<SchemaFormField> FormFields { get; } = [];
    public ObservableCollection<JobInfo> Jobs { get; } = [];

    public AsyncRelayCommand RunCommand { get; }
    public AsyncRelayCommand RefreshCommand { get; }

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

    public string? ReportText
    {
        get => _reportText;
        private set => SetProperty(ref _reportText, value);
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
            if (SetProperty(ref _isBusy, value))
                RunCommand.RaiseCanExecuteChanged();
        }
    }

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

    /// <summary>Run the selected capability with the schema-built input, then load its report.</summary>
    public async Task RunAsync()
    {
        var cap = SelectedCapability;
        if (cap is null) return;

        IsBusy = true;
        ErrorMessage = null;
        ReportText = null;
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
                ReportText = Pretty(json);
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

    private static string? Pretty(string? json)
    {
        if (string.IsNullOrWhiteSpace(json)) return json;
        try
        {
            using var doc = JsonDocument.Parse(json);
            return JsonSerializer.Serialize(doc.RootElement, PrettyOptions);
        }
        catch (JsonException)
        {
            return json;
        }
    }

    private static readonly JsonSerializerOptions PrettyOptions = new() { WriteIndented = true };
}
