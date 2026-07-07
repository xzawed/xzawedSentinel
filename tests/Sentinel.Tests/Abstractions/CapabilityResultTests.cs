using System.Text.Json;
using Sentinel.Abstractions;
using Xunit;

namespace Sentinel.Tests.Abstractions;

public class CapabilityResultTests
{
    [Fact]
    public void Ok_sets_succeeded_status_and_no_error()
    {
        var output = JsonSerializer.SerializeToElement(new { count = 3 });
        var result = CapabilityResult.Ok(output, artifactId: "report-1");

        Assert.Equal(CapabilityStatus.Succeeded, result.Status);
        Assert.Equal("report-1", result.ArtifactId);
        Assert.Null(result.Error);
        Assert.Equal(3, result.Output!.Value.GetProperty("count").GetInt32());
    }

    [Fact]
    public void Fail_sets_failed_status_and_error_message()
    {
        var result = CapabilityResult.Fail("boom");

        Assert.Equal(CapabilityStatus.Failed, result.Status);
        Assert.Equal("boom", result.Error);
        Assert.Null(result.Output);
        Assert.Null(result.ArtifactId);
    }
}
