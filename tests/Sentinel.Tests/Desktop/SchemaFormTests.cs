using System.Text.Json;
using Sentinel.Desktop.Core;

namespace Sentinel.Tests.Desktop;

public sealed class SchemaFormTests
{
    private static JsonElement Parse(string json) => JsonDocument.Parse(json).RootElement.Clone();

    [Fact]
    public void Build_reads_properties_with_types()
    {
        var schema = Parse("""
            {"properties":{"since":{"type":"string"},"topN":{"type":"integer"},"notify":{"type":"boolean"}},"required":[]}
            """);

        var fields = SchemaForm.Build(schema);

        Assert.Equal(3, fields.Count);
        Assert.Equal("string", fields.Single(f => f.Name == "since").Type);
        Assert.Equal("integer", fields.Single(f => f.Name == "topN").Type);
        Assert.Equal("boolean", fields.Single(f => f.Name == "notify").Type);
        Assert.True(fields.Single(f => f.Name == "notify").IsBool);
        Assert.True(fields.Single(f => f.Name == "since").IsText);
    }

    [Fact]
    public void Build_marks_required_fields()
    {
        var schema = Parse("""
            {"properties":{"a":{"type":"string"},"b":{"type":"string"}},"required":["a"]}
            """);

        var fields = SchemaForm.Build(schema);

        Assert.True(fields.Single(f => f.Name == "a").Required);
        Assert.False(fields.Single(f => f.Name == "b").Required);
    }

    [Fact]
    public void Build_empty_or_default_schema_yields_empty_list()
    {
        Assert.Empty(SchemaForm.Build(default));
        Assert.Empty(SchemaForm.Build(Parse("{}")));
        Assert.Empty(SchemaForm.Build(Parse("""{"properties":{}}""")));
    }

    [Fact]
    public void ToJson_emits_typed_values_and_omits_empty_strings()
    {
        var fields = SchemaForm.Build(Parse("""
            {"properties":{"since":{"type":"string"},"topN":{"type":"integer"},"notify":{"type":"boolean"}}}
            """));
        fields.Single(f => f.Name == "topN").Text = "20";
        fields.Single(f => f.Name == "notify").Bool = true;
        fields.Single(f => f.Name == "since").Text = "";

        var json = SchemaForm.ToJson(fields);

        Assert.Equal(JsonValueKind.Number, json.GetProperty("topN").ValueKind);
        Assert.Equal(20, json.GetProperty("topN").GetInt32());
        Assert.Equal(JsonValueKind.True, json.GetProperty("notify").ValueKind);
        Assert.False(json.TryGetProperty("since", out _));
    }

    [Fact]
    public void ToJson_includes_non_empty_string_field()
    {
        var fields = SchemaForm.Build(Parse("""{"properties":{"folder":{"type":"string"}}}"""));
        fields.Single(f => f.Name == "folder").Text = "INBOX";

        var json = SchemaForm.ToJson(fields);

        Assert.Equal("INBOX", json.GetProperty("folder").GetString());
    }

    [Fact]
    public void ToJson_omits_boolean_left_unset_but_keeps_explicit_false()
    {
        // 미설정 boolean(null)은 생략 → 서버가 자기 기본값을 적용(예: files.report recursive=true).
        // 사용자가 명시적으로 false로 둔 것은 그대로 전송.
        var fields = SchemaForm.Build(Parse("""
            {"properties":{"recursive":{"type":"boolean"},"notify":{"type":"boolean"}}}
            """));
        fields.Single(f => f.Name == "notify").Bool = false;   // recursive는 건드리지 않음(null)

        var json = SchemaForm.ToJson(fields);

        Assert.False(json.TryGetProperty("recursive", out _));                     // 미설정 → 생략
        Assert.Equal(JsonValueKind.False, json.GetProperty("notify").ValueKind);   // 명시적 false → 전송
    }

    [Fact]
    public void ToJson_omits_non_numeric_integer_text()
    {
        var fields = SchemaForm.Build(Parse("""{"properties":{"topN":{"type":"integer"}}}"""));
        fields.Single(f => f.Name == "topN").Text = "abc";

        var json = SchemaForm.ToJson(fields);

        Assert.False(json.TryGetProperty("topN", out _));
    }
}
