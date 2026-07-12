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

    private sealed class FakeSettings(string host) : ISettingsStore
    {
        public AppSettings Saved { get; private set; } = new(host);
        public int SaveCount { get; private set; }
        public AppSettings Load() => Saved;
        public void Save(AppSettings settings) { Saved = settings; SaveCount++; }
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

    private static MainViewModel Vm(ISentinelClient client, string host = "http://localhost:5034/", string? key = null)
        => new((h, k) => client, new FakeSettings(host), key);

    [Fact]
    public async Task LoadAsync_populates_and_selects_first()
    {
        var vm = Vm(MakeClient());

        await vm.LoadAsync();

        Assert.Equal(2, vm.Capabilities.Count);
        Assert.Single(vm.Jobs);
        Assert.Equal("mail.analyze", vm.SelectedCapability?.Id);
        Assert.Null(vm.ErrorMessage);
        Assert.Single(vm.FormFields);
        Assert.Equal("topN", vm.FormFields[0].Name);
    }

    [Fact]
    public void SelectedCapability_rebuilds_form_fields()
    {
        var client = MakeClient();
        var vm = Vm(client);

        vm.SelectedCapability = client.Capabilities[1]; // files.scan → path

        Assert.Single(vm.FormFields);
        Assert.Equal("path", vm.FormFields[0].Name);
        Assert.Equal("string", vm.FormFields[0].Type);
    }

    [Fact]
    public async Task RunAsync_parses_report_and_switches_to_report_tab()
    {
        var vm = Vm(MakeClient());   // ReportJson = {"total":5} → mail shape
        await vm.LoadAsync();

        await vm.RunAsync();

        Assert.Equal("Succeeded", vm.RunStatus);
        var mail = Assert.IsType<MailReportView>(vm.CurrentReport);
        Assert.Equal(5, mail.Total);
        Assert.Equal(1, vm.SelectedTabIndex);   // 리포트 탭으로 전환
        Assert.False(vm.IsBusy);
        Assert.Null(vm.ErrorMessage);
    }

    [Fact]
    public async Task RunAsync_on_throw_sets_error_and_resets_busy()
    {
        var client = MakeClient();
        client.RunThrows = new InvalidOperationException("boom");
        var vm = Vm(client);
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
        var vm = Vm(client);

        await vm.LoadAsync();

        Assert.Equal("offline", vm.ErrorMessage);
        Assert.Empty(vm.Capabilities);
    }

    [Fact]
    public void Ctor_loads_host_from_settings()
    {
        var vm = new MainViewModel((h, k) => MakeClient(), new FakeSettings("http://saved:7000/"), null);
        Assert.Equal("http://saved:7000/", vm.Host);
    }

    [Fact]
    public async Task ConnectAsync_rebuilds_client_saves_host_only_and_reloads()
    {
        var client = MakeClient();
        var settings = new FakeSettings("http://old/");
        string? factoryHost = null, factoryKey = null;
        var vm = new MainViewModel((h, k) => { factoryHost = h; factoryKey = k; return client; }, settings, null);

        vm.Host = "http://new:9000/";
        vm.ApiKey = "session-key";
        await vm.ConnectAsync();

        Assert.Equal("http://new:9000/", factoryHost);   // 새 host/key로 클라이언트 재구성
        Assert.Equal("session-key", factoryKey);
        Assert.Equal("http://new:9000/", settings.Saved.Host);   // host 저장
        Assert.Equal(2, vm.Capabilities.Count);          // 재로드됨
        Assert.Equal("연결됨", vm.ConnectStatus);
    }

    [Fact]
    public async Task ConnectAsync_does_not_persist_the_api_key()
    {
        var settings = new FakeSettings("http://old/");
        var vm = new MainViewModel((h, k) => MakeClient(), settings, null);
        vm.Host = "http://h/";
        vm.ApiKey = "SUPER-SECRET-KEY";

        await vm.ConnectAsync();

        // AppSettings에 키 필드가 없어 구조적으로 저장 불가 — 직렬화해도 키가 나오지 않아야 한다.
        var serialized = JsonSerializer.Serialize(settings.Saved);
        Assert.DoesNotContain("SUPER-SECRET-KEY", serialized);
        Assert.Equal("http://h/", settings.Saved.Host);
    }

    [Fact]
    public async Task ConnectAsync_rejects_invalid_host_without_rebuilding_or_saving()
    {
        var settings = new FakeSettings("http://old/");
        var factoryCalls = 0;
        var vm = new MainViewModel((h, k) => { factoryCalls++; return MakeClient(); }, settings, null);
        var callsAfterCtor = factoryCalls;   // ctor built the initial client once

        vm.Host = "not a url";
        await vm.ConnectAsync();

        Assert.Equal(callsAfterCtor, factoryCalls);   // 팩토리 재호출 없음
        Assert.Equal(0, settings.SaveCount);          // 저장 없음
        Assert.Equal("연결 실패", vm.ConnectStatus);
        Assert.NotNull(vm.ErrorMessage);
    }

    [Fact]
    public void Ctor_falls_back_to_localhost_on_corrupt_persisted_host()
    {
        // 손상된 설정(빈 호스트가 아니라 유효하지 않은 URL)이어도 ctor가 던지지 않고 기본값으로 폴백.
        var vm = new MainViewModel((h, k) => MakeClient(), new FakeSettings("::not-a-uri::"), null);
        Assert.Equal("http://localhost:5034", vm.Host);
    }
}
