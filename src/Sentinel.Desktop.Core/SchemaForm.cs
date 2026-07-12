using System.Globalization;
using System.Text.Json;

namespace Sentinel.Desktop.Core;

/// <summary>Pure schema→form mapping (and back). Testable, no I/O, no Avalonia.</summary>
public static class SchemaForm
{
    /// <summary>Build form fields from a capability's <c>InputSchema</c>.
    /// Reads <c>properties</c> (object) + <c>required</c> (array); empty/undefined schema → empty list.</summary>
    public static IReadOnlyList<SchemaFormField> Build(JsonElement schema)
    {
        if (schema.ValueKind != JsonValueKind.Object
            || !schema.TryGetProperty("properties", out var props)
            || props.ValueKind != JsonValueKind.Object)
            return [];

        var required = new HashSet<string>(StringComparer.Ordinal);
        if (schema.TryGetProperty("required", out var req) && req.ValueKind == JsonValueKind.Array)
            foreach (var r in req.EnumerateArray())
                if (r.ValueKind == JsonValueKind.String) required.Add(r.GetString()!);

        var fields = new List<SchemaFormField>();
        foreach (var p in props.EnumerateObject())
        {
            var type = p.Value.TryGetProperty("type", out var t) && t.ValueKind == JsonValueKind.String
                ? t.GetString() ?? "string"
                : "string";
            var description = p.Value.TryGetProperty("description", out var d) && d.ValueKind == JsonValueKind.String
                ? d.GetString()
                : null;
            fields.Add(new SchemaFormField
            {
                Name = p.Name,
                Type = type,
                Required = required.Contains(p.Name),
                Description = description,
            });
        }
        return fields;
    }

    /// <summary>Assemble filled fields into a JSON input object.
    /// boolean→Bool; integer/number→parsed Text (included only when non-empty &amp; numeric); string→Text (when non-empty).</summary>
    public static JsonElement ToJson(IEnumerable<SchemaFormField> fields)
    {
        using var stream = new MemoryStream();
        using (var w = new Utf8JsonWriter(stream))
        {
            w.WriteStartObject();
            foreach (var f in fields)
            {
                switch (f.Type)
                {
                    case "boolean":
                        // null(미설정/three-state indeterminate) → 생략해 서버 기본값이 적용되게 한다.
                        if (f.Bool.HasValue)
                            w.WriteBoolean(f.Name, f.Bool.Value);
                        break;
                    case "integer":
                        if (long.TryParse(f.Text, NumberStyles.Integer, CultureInfo.InvariantCulture, out var l))
                            w.WriteNumber(f.Name, l);
                        break;
                    case "number":
                        if (double.TryParse(f.Text, NumberStyles.Float, CultureInfo.InvariantCulture, out var dbl))
                            w.WriteNumber(f.Name, dbl);
                        break;
                    default:
                        if (!string.IsNullOrEmpty(f.Text))
                            w.WriteString(f.Name, f.Text);
                        break;
                }
            }
            w.WriteEndObject();
        }
        using var doc = JsonDocument.Parse(stream.ToArray());
        return doc.RootElement.Clone();
    }
}
