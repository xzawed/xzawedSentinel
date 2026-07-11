using System.Text.Json;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging.Abstractions;
using Sentinel.Abstractions;
using Sentinel.Modules.Mail;
using Sentinel.Tests.Fakes;
using Xunit;

namespace Sentinel.Tests.Mail;

public class MailAnalyzeCapabilityTests
{
    private static CapabilityContext Ctx(IReportStore store, ISenderHistoryStore? history = null)
    {
        var services = new ServiceCollection().AddSingleton(store);
        if (history is not null) services.AddSingleton(history);
        var sp = services.BuildServiceProvider();
        return new CapabilityContext { Logger = NullLogger.Instance, Services = sp };
    }

    /// <summary>P4-1: 이력 조회는 정상(빈 결과)이지만 기록(RecordAsync)이 실패하는 페이크.
    /// 기록은 best-effort이므로 런은 여전히 성공해야 한다.</summary>
    private sealed class ThrowingRecordHistoryStore : ISenderHistoryStore
    {
        public Task<IReadOnlyCollection<string>> GetKnownSubsetAsync(
            IReadOnlyCollection<string> candidates, CancellationToken ct = default)
            => Task.FromResult<IReadOnlyCollection<string>>(Array.Empty<string>());

        public Task RecordAsync(IEnumerable<string> addresses, DateTimeOffset now, CancellationToken ct = default)
            => throw new InvalidOperationException("record failed");
    }

    [Fact]
    public void Descriptor_id_is_mail_analyze_with_object_schema()
    {
        var cap = new MailAnalyzeCapability(new FakeMailSource(Array.Empty<MailHeader>()), Microsoft.Extensions.Options.Options.Create(new MailModuleOptions()));
        Assert.Equal("mail.analyze", cap.Descriptor.Id);
        Assert.Equal("object", cap.Descriptor.InputSchema.GetProperty("type").GetString());
    }

    [Fact]
    public async Task Execute_analyzes_and_saves_report_with_artifact_id()
    {
        var headers = new[]
        {
            MailHeader.FromAddress("a@x.com", "weekly newsletter", DateTimeOffset.UtcNow),
            MailHeader.FromAddress("a@x.com", "receipt #1", DateTimeOffset.UtcNow),
        };
        var store = new InMemoryReportStore();
        var cap = new MailAnalyzeCapability(new FakeMailSource(headers), Microsoft.Extensions.Options.Options.Create(new MailModuleOptions()));
        var input = JsonSerializer.SerializeToElement(new { topN = 10 });

        var result = await cap.ExecuteAsync(Ctx(store), input, default);

        Assert.Equal(CapabilityStatus.Succeeded, result.Status);
        Assert.NotNull(result.ArtifactId);
        Assert.True(store.Saved.ContainsKey(result.ArtifactId!));
        Assert.Equal(2, result.Output!.Value.GetProperty("total").GetInt32());
    }

    [Fact]
    public async Task Execute_succeeds_even_when_history_record_throws()
    {
        // P4-1: RecordAsync는 best-effort — 실패해도 런은 성공 + reportId를 반환해야 한다.
        var headers = new[] { MailHeader.FromAddress("a@x.com", "hi", DateTimeOffset.UtcNow) };
        var store = new InMemoryReportStore();
        var cap = new MailAnalyzeCapability(new FakeMailSource(headers), Microsoft.Extensions.Options.Options.Create(new MailModuleOptions()));
        var input = JsonSerializer.SerializeToElement(new { topN = 10 });

        var result = await cap.ExecuteAsync(Ctx(store, new ThrowingRecordHistoryStore()), input, default);

        Assert.Equal(CapabilityStatus.Succeeded, result.Status);
        Assert.NotNull(result.ArtifactId);
        Assert.True(store.Saved.ContainsKey(result.ArtifactId!));
    }

    [Fact]
    public async Task Execute_topN_as_json_string_falls_back_to_default_without_throwing()
    {
        // P4-6: TryInt는 Number만 허용 → 문자열이면 null → MailModuleOptions.DefaultTopN 폴백.
        var headers = new[] { MailHeader.FromAddress("a@x.com", "hi", DateTimeOffset.UtcNow) };
        var store = new InMemoryReportStore();
        var cap = new MailAnalyzeCapability(new FakeMailSource(headers), Microsoft.Extensions.Options.Options.Create(new MailModuleOptions()));
        var input = JsonSerializer.SerializeToElement(new { topN = "20" });

        var result = await cap.ExecuteAsync(Ctx(store), input, default);

        Assert.Equal(CapabilityStatus.Succeeded, result.Status);
        Assert.Equal(1, result.Output!.Value.GetProperty("total").GetInt32());
    }

    [Fact]
    public async Task Execute_negative_topN_yields_empty_top_lists_without_throwing()
    {
        // P4-6: 음수 topN은 그대로 Take()에 전달되며 .NET Take는 음수를 빈 시퀀스로 처리(예외 없음).
        var headers = new[] { MailHeader.FromAddress("a@x.com", "hi", DateTimeOffset.UtcNow) };
        var store = new InMemoryReportStore();
        var cap = new MailAnalyzeCapability(new FakeMailSource(headers), Microsoft.Extensions.Options.Options.Create(new MailModuleOptions()));
        var input = JsonSerializer.SerializeToElement(new { topN = -5 });

        var result = await cap.ExecuteAsync(Ctx(store), input, default);

        Assert.Equal(CapabilityStatus.Succeeded, result.Status);
        Assert.Equal(1, result.Output!.Value.GetProperty("total").GetInt32());
        Assert.Empty(result.Output!.Value.GetProperty("topSenders").EnumerateArray());
    }
}
