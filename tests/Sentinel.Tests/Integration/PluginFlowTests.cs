using System.Net.Http.Json;
using System.Text.Json;
using Xunit;

namespace Sentinel.Tests.Integration;

/// <summary>엔드투엔드: plugins/ 폴더의 외부 DLL이 로드→등록→REST(/api/capabilities)에 자동 노출되는지 검증.</summary>
public class PluginFlowTests(PluginFlowFactory factory) : IClassFixture<PluginFlowFactory>
{
    private readonly PluginFlowFactory _factory = factory;

    [Fact]
    public async Task Plugin_capability_is_exposed_via_rest()
    {
        var client = _factory.CreateClient();
        var doc = await client.GetFromJsonAsync<JsonElement>("/api/capabilities");
        var ids = doc.EnumerateArray().Select(e => e.GetProperty("id").GetString()).ToArray();

        Assert.Contains("plugin.hello", ids);       // 플러그인 로드→등록→노출
        Assert.Contains("mail.analyze", ids);       // built-in도 그대로 유지
    }
}
