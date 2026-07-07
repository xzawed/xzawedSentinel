using System.Text.Json;
using System.Text.Json.Nodes;
namespace Sentinel.Abstractions;

/// <summary>기능 파라미터용 JSON Schema 2020-12 object 스키마 빌더.</summary>
public static class SchemaBuilder
{
    public static JsonElement Object(params (string Name, string Type, bool Required, string? Description)[] props)
    {
        var properties = new JsonObject();
        var required = new JsonArray();
        foreach (var (name, type, isRequired, description) in props)
        {
            var prop = new JsonObject { ["type"] = type };
            if (description is not null) prop["description"] = description;
            properties[name] = prop;
            if (isRequired) required.Add(name);
        }
        var root = new JsonObject
        {
            ["$schema"] = "https://json-schema.org/draft/2020-12/schema",
            ["type"] = "object",
            ["properties"] = properties,
            ["required"] = required,
            ["additionalProperties"] = false,
        };
        // JsonObject -> JsonElement (독립 복제; 원본 노드 수명과 분리)
        return JsonSerializer.SerializeToElement(root);
    }
}
