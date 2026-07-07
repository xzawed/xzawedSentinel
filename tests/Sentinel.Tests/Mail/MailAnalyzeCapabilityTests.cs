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
    private static CapabilityContext Ctx(IReportStore store)
    {
        var sp = new ServiceCollection().AddSingleton(store).BuildServiceProvider();
        return new CapabilityContext { Logger = NullLogger.Instance, Services = sp };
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
}
