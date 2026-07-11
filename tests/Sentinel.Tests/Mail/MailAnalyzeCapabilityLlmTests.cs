using System.Text.Json;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging.Abstractions;
using Sentinel.Abstractions;
using Sentinel.Modules.Mail;
using Sentinel.Tests.Fakes;
using Xunit;

namespace Sentinel.Tests.Mail;

public class MailAnalyzeCapabilityLlmTests
{
    /// <summary>인덱스별 고정 카테고리를 돌려주는 페이크 분류기.</summary>
    private sealed class FakeClassifier(IReadOnlyList<string> categories) : ILlmClassifier
    {
        public int Calls;
        public IReadOnlyList<string>? LastSubjects;
        public Task<IReadOnlyList<string>> ClassifyAsync(IReadOnlyList<string> subjects, CancellationToken ct = default)
        {
            Calls++; LastSubjects = subjects;
            return Task.FromResult(categories);
        }
    }

    private sealed class ThrowingClassifier : ILlmClassifier
    {
        public Task<IReadOnlyList<string>> ClassifyAsync(IReadOnlyList<string> subjects, CancellationToken ct = default)
            => throw new InvalidOperationException("llm boom");
    }

    private static CapabilityContext Ctx(IReportStore store, ILlmClassifier? classifier)
    {
        var services = new ServiceCollection().AddSingleton(store);
        if (classifier is not null) services.AddSingleton(classifier);
        return new CapabilityContext { Logger = NullLogger.Instance, Services = services.BuildServiceProvider() };
    }

    private static MailAnalyzeCapability NewCap(params MailHeader[] headers)
        => new(new FakeMailSource(headers), Microsoft.Extensions.Options.Options.Create(new MailModuleOptions()));

    private static IReadOnlyList<(string Category, int Count)> ReadAi(JsonElement output)
    {
        var list = new List<(string, int)>();
        foreach (var e in output.GetProperty("aiCategories").EnumerateArray())
            list.Add((e.GetProperty("Category").GetString()!, e.GetProperty("Count").GetInt32()));
        return list;
    }

    [Fact]
    public async Task Classifier_registered_aggregates_aiCategories()
    {
        var headers = new[]
        {
            MailHeader.FromAddress("a@x.com", "meeting", DateTimeOffset.UtcNow),
            MailHeader.FromAddress("b@x.com", "sale", DateTimeOffset.UtcNow),
            MailHeader.FromAddress("c@x.com", "meeting 2", DateTimeOffset.UtcNow),
        };
        var store = new InMemoryReportStore();
        // 3개 제목 → 업무/광고/업무 → aiCategories = [업무:2, 광고:1] (count desc).
        var classifier = new FakeClassifier(new[] { "업무", "광고", "업무" });
        var input = JsonSerializer.SerializeToElement(new { topN = 10 });

        var result = await NewCap(headers).ExecuteAsync(Ctx(store, classifier), input, default);

        Assert.Equal(CapabilityStatus.Succeeded, result.Status);
        Assert.Equal(1, classifier.Calls);
        Assert.Equal(new[] { "meeting", "sale", "meeting 2" }, classifier.LastSubjects);
        var ai = ReadAi(result.Output!.Value);
        Assert.Equal(("업무", 2), ai[0]);
        Assert.Equal(("광고", 1), ai[1]);
        // 규칙 기반 categories는 그대로 존재해야 한다(대체 아님).
        Assert.True(result.Output!.Value.TryGetProperty("categories", out _));
    }

    [Fact]
    public async Task Classifier_not_registered_yields_empty_aiCategories()
    {
        var headers = new[] { MailHeader.FromAddress("a@x.com", "hi", DateTimeOffset.UtcNow) };
        var store = new InMemoryReportStore();
        var input = JsonSerializer.SerializeToElement(new { topN = 10 });

        var result = await NewCap(headers).ExecuteAsync(Ctx(store, classifier: null), input, default);

        Assert.Equal(CapabilityStatus.Succeeded, result.Status);
        // 항상 배열로 포함되지만 비어 있음 → 뷰어는 차트 미표시.
        Assert.Empty(result.Output!.Value.GetProperty("aiCategories").EnumerateArray());
    }

    [Fact]
    public async Task Classifier_throws_job_still_succeeds_and_aiCategories_empty()
    {
        // best-effort: 분류기 예외는 잡혀 경고 로그 → 리포트는 저장되고 잡 성공, aiCategories 생략(빈 배열).
        var headers = new[] { MailHeader.FromAddress("a@x.com", "hi", DateTimeOffset.UtcNow) };
        var store = new InMemoryReportStore();
        var input = JsonSerializer.SerializeToElement(new { topN = 10 });

        var result = await NewCap(headers).ExecuteAsync(Ctx(store, new ThrowingClassifier()), input, default);

        Assert.Equal(CapabilityStatus.Succeeded, result.Status);
        Assert.NotNull(result.ArtifactId);
        Assert.True(store.Saved.ContainsKey(result.ArtifactId!));
        Assert.Empty(result.Output!.Value.GetProperty("aiCategories").EnumerateArray());
    }

    [Fact]
    public async Task Classifier_returns_empty_yields_empty_aiCategories()
    {
        // 길이 불일치 등으로 분류기가 빈 리스트 반환 → aiCategories 생략(빈 배열).
        var headers = new[] { MailHeader.FromAddress("a@x.com", "hi", DateTimeOffset.UtcNow) };
        var store = new InMemoryReportStore();
        var classifier = new FakeClassifier(Array.Empty<string>());
        var input = JsonSerializer.SerializeToElement(new { topN = 10 });

        var result = await NewCap(headers).ExecuteAsync(Ctx(store, classifier), input, default);

        Assert.Equal(CapabilityStatus.Succeeded, result.Status);
        Assert.Empty(result.Output!.Value.GetProperty("aiCategories").EnumerateArray());
    }

    [Fact]
    public async Task Only_non_empty_subjects_are_sent_to_classifier()
    {
        var headers = new[]
        {
            MailHeader.FromAddress("a@x.com", "keep", DateTimeOffset.UtcNow),
            MailHeader.FromAddress("b@x.com", "   ", DateTimeOffset.UtcNow),
            MailHeader.FromAddress("c@x.com", null, DateTimeOffset.UtcNow),
        };
        var store = new InMemoryReportStore();
        var classifier = new FakeClassifier(new[] { "업무" });
        var input = JsonSerializer.SerializeToElement(new { topN = 10 });

        await NewCap(headers).ExecuteAsync(Ctx(store, classifier), input, default);

        Assert.Equal(new[] { "keep" }, classifier.LastSubjects);
    }
}
