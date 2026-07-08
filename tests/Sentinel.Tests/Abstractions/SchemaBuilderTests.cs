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

    [Fact]
    public void Object_includes_description_when_provided()
    {
        JsonElement schema = SchemaBuilder.Object(
            ("account", "string", true, "설정 키"));

        JsonElement account = schema.GetProperty("properties").GetProperty("account");
        Assert.True(account.TryGetProperty("description", out JsonElement description));
        Assert.Equal("설정 키", description.GetString());
    }

    [Fact]
    public void Object_omits_description_when_null()
    {
        JsonElement schema = SchemaBuilder.Object(
            ("topN", "integer", false, null));

        JsonElement topN = schema.GetProperty("properties").GetProperty("topN");
        Assert.False(topN.TryGetProperty("description", out _));
    }

    [Fact]
    public void Object_with_no_props_produces_empty_schema()
    {
        JsonElement schema = SchemaBuilder.Object();

        Assert.Equal("object", schema.GetProperty("type").GetString());
        Assert.Empty(schema.GetProperty("properties").EnumerateObject());
        Assert.Empty(schema.GetProperty("required").EnumerateArray());
    }
}
