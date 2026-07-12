using System.Text.Json;
using Sentinel.Client;
using Sentinel.Desktop.Core;

namespace Sentinel.Tests.Desktop;

public sealed class MainViewModelTests
{
    private static JsonElement Schema(string json) => JsonDocument.Parse(json).RootElement.Clone();

    private sealed class FakeClient : ISentinelClient
    {
        public List<CapabilityInfo> Capabilities { get; } = [];
        public List<JobInfo> Jobs { get; } = [];
        public RunResult RunResult { get; set; } = new("Succeeded", "report-1", null);
        public string? ReportJson { get; set; } = """{"total":5}""";
        public Exception? ListThrows { get; set; }
        public Exception? RunThrows { get; set; }

        public Task<IReadOnlyList<CapabilityInfo>> ListCapabilitiesAsync(CancellationToken ct = default)
            => ListThrows is not null
               ? throw ListThrows
               : Task.FromResult<IReadOnlyList<CapabilityInfo>>(Capabilities);

        public Task<IReadOnlyList<JobInfo>> GetJobsAsync(CancellationToken ct = default)
            => Task.FromResult<IReadOnlyList<JobInfo>>(Jobs);

        public Task<RunResult> RunAsync(string capabilityId, JsonElement input, CancellationToken ct = default)
            => RunThrows is not null ? throw RunThrows : Task.FromResult(RunResult);

        public Task<string?> GetReportJsonAsync(string reportId, CancellationToken ct = default)
            => Task.FromResult(ReportJson);
    }

    private static FakeClient MakeClient()
    {
        var c = new FakeClient();
        c.Capabilities.Add(new CapabilityInfo("mail.analyze", "Mail", "Analyze mail",
            Schema("""{"properties":{"topN":{"type":"integer"}}}""")));
        c.Capabilities.Add(new CapabilityInfo("files.scan", "Files", "Scan files",
            Schema("""{"properties":{"path":{"type":"string"}}}""")));
        c.Jobs.Add(new JobInfo("mail.analyze", "Succeeded", "report-1", DateTimeOffset.UtcNow));
        return c;
    }

    [Fact]
    public async Task LoadAsync_populates_and_selects_first()
    {
        var vm = new MainViewModel(MakeClient(), "http://localhost:5034/");

        await vm.LoadAsync();

        Assert.Equal(2, vm.Capabilities.Count);
        Assert.Single(vm.Jobs);
        Assert.Equal("mail.analyze", vm.SelectedCapability?.Id);
        Assert.Null(vm.ErrorMessage);
        // first capability's schema built one field
        Assert.Single(vm.FormFields);
        Assert.Equal("topN", vm.FormFields[0].Name);
    }

    [Fact]
    public void SelectedCapability_rebuilds_form_fields()
    {
        var client = MakeClient();
        var vm = new MainViewModel(client, "http://h/");

        vm.SelectedCapability = client.Capabilities[1]; // files.scan → path

        Assert.Single(vm.FormFields);
        Assert.Equal("path", vm.FormFields[0].Name);
        Assert.Equal("string", vm.FormFields[0].Type);
    }

    [Fact]
    public async Task RunAsync_sets_status_and_report()
    {
        var client = MakeClient();
        var vm = new MainViewModel(client, "http://h/");
        await vm.LoadAsync();

        await vm.RunAsync();

        Assert.Equal("Succeeded", vm.RunStatus);
        Assert.NotNull(vm.ReportText);
        Assert.Contains("total", vm.ReportText);
        Assert.False(vm.IsBusy);
        Assert.Null(vm.ErrorMessage);
    }

    [Fact]
    public async Task RunAsync_on_throw_sets_error_and_resets_busy()
    {
        var client = MakeClient();
        client.RunThrows = new InvalidOperationException("boom");
        var vm = new MainViewModel(client, "http://h/");
        await vm.LoadAsync();

        await vm.RunAsync();

        Assert.Equal("boom", vm.ErrorMessage);
        Assert.False(vm.IsBusy);
    }

    [Fact]
    public async Task LoadAsync_on_throw_sets_error_message()
    {
        var client = MakeClient();
        client.ListThrows = new HttpRequestException("offline");
        var vm = new MainViewModel(client, "http://h/");

        await vm.LoadAsync();

        Assert.Equal("offline", vm.ErrorMessage);
        Assert.Empty(vm.Capabilities);
    }
}
