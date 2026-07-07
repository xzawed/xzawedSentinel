using System.Text.Json;
using Sentinel.Abstractions;
using Xunit;

namespace Sentinel.Tests.Abstractions;

public class SchemaBuilderTests
{
    [Fact]
    public void Object_builds_2020_12_object_schema_with_required_list()
    {
        JsonElement schema = SchemaBuilder.Object(
            ("account", "string", true, "설정 키"),
            ("topN", "integer", false, "상위 N"));

        Assert.Equal("object", schema.GetProperty("type").GetString());
        Assert.Equal("string", schema.GetProperty("properties").GetProperty("account").GetProperty("type").GetString());
        var required = schema.GetProperty("required").EnumerateArray().Select(e => e.GetString()).ToArray();
        Assert.Contains("account", required);
        Assert.DoesNotContain("topN", required);
    }
}
