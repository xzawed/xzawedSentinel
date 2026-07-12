using System.Globalization;
using System.Text.Json;

namespace Sentinel.Desktop.Core;

/// <summary>Parsed, shape-branched view of a report payload — mirrors the dashboard's
/// <c>Report.razor</c> shape detection so the desktop can render tables instead of raw JSON.
/// <see cref="Parse"/> is pure and defensive: any malformed/unexpected JSON degrades to
/// <see cref="RawReportView"/> and never throws.</summary>
public abstract record ReportView
{
    /// <summary>Detect the payload shape: a numeric <c>total</c> → mail; a numeric <c>totalFiles</c> →
    /// files; anything else (or null/blank/invalid JSON) → raw.</summary>
    public static ReportView Parse(string? json)
    {
        if (string.IsNullOrWhiteSpace(json)) return new RawReportView("");
        JsonDocument doc;
        try { doc = JsonDocument.Parse(json); }
        catch (JsonException) { return new RawReportView(json); }
        using (doc)
        {
            var root = doc.RootElement;
            if (root.ValueKind == JsonValueKind.Object)
            {
                // TryGetInt32 so a fractional/out-of-range discriminator degrades to raw instead of throwing.
                if (root.TryGetProperty("total", out var t) && t.ValueKind == JsonValueKind.Number && t.TryGetInt32(out var total))
                    return ParseMail(root, total);
                if (root.TryGetProperty("totalFiles", out var tf) && tf.ValueKind == JsonValueKind.Number && tf.TryGetInt32(out var totalFiles))
                    return ParseFiles(root, totalFiles);
            }
            return new RawReportView(Pretty(root));
        }
    }

    /// <summary>Human-readable byte size (B/KB/MB/…), same rounding as the dashboard.</summary>
    public static string HumanSize(long bytes)
    {
        string[] units = { "B", "KB", "MB", "GB", "TB", "PB" };
        double size = bytes;
        int u = 0;
        while (size >= 1024 && u < units.Length - 1) { size /= 1024; u++; }
        return u == 0 ? $"{bytes} {units[0]}" : $"{size:0.##} {units[u]}";
    }

    private static MailReportView ParseMail(JsonElement root, int total) => new(
        total,
        ReadRows(root, "topSenders", "Address"),
        ReadRows(root, "topDomains", "Domain"),
        ReadRows(root, "categories", "Category"),
        ReadRows(root, "aiCategories", "Category"));

    private static FilesReportView ParseFiles(JsonElement root, int totalFiles) => new(
        totalFiles,
        // TryGetInt64 (mirrors the Long helper) so a fractional/out-of-range size degrades to 0, not a throw.
        root.TryGetProperty("totalSizeBytes", out var ts) && ts.ValueKind == JsonValueKind.Number && ts.TryGetInt64(out var totalSize) ? totalSize : 0,
        ReadExt(root, "byExtension"),
        ReadFiles(root, "largestFiles"),
        ReadFile(root, "newest"),
        ReadFile(root, "oldest"),
        root.TryGetProperty("truncated", out var tr) && tr.ValueKind == JsonValueKind.True);

    // 최상위 키는 camelCase, 중첩 record 속성은 PascalCase (mail.analyze/files.report의 casing 계약).
    private static IReadOnlyList<ReportRow> ReadRows(JsonElement root, string arr, string labelProp)
    {
        var list = new List<ReportRow>();
        if (root.TryGetProperty(arr, out var a) && a.ValueKind == JsonValueKind.Array)
            foreach (var e in a.EnumerateArray())
                list.Add(new ReportRow(Str(e, labelProp), Int(e, "Count")));
        return list;
    }

    private static IReadOnlyList<ExtRow> ReadExt(JsonElement root, string arr)
    {
        var list = new List<ExtRow>();
        if (root.TryGetProperty(arr, out var a) && a.ValueKind == JsonValueKind.Array)
            foreach (var e in a.EnumerateArray())
                list.Add(new ExtRow(Str(e, "Extension"), Int(e, "Count"), Long(e, "SizeBytes")));
        return list;
    }

    private static IReadOnlyList<FileRow> ReadFiles(JsonElement root, string arr)
    {
        var list = new List<FileRow>();
        if (root.TryGetProperty(arr, out var a) && a.ValueKind == JsonValueKind.Array)
            foreach (var e in a.EnumerateArray())
                if (e.ValueKind == JsonValueKind.Object)
                    list.Add(ToFileRow(e));
        return list;
    }

    private static FileRow? ReadFile(JsonElement root, string prop)
        => root.TryGetProperty(prop, out var e) && e.ValueKind == JsonValueKind.Object ? ToFileRow(e) : null;

    private static FileRow ToFileRow(JsonElement e)
        => new(Str(e, "Name"), Long(e, "SizeBytes"), DateOff(e, "LastModified"));

    private static string Str(JsonElement e, string n)
        => e.TryGetProperty(n, out var v) && v.ValueKind == JsonValueKind.String ? v.GetString() ?? "" : "";
    private static int Int(JsonElement e, string n)
        => e.TryGetProperty(n, out var v) && v.ValueKind == JsonValueKind.Number && v.TryGetInt32(out var i) ? i : 0;
    private static long Long(JsonElement e, string n)
        => e.TryGetProperty(n, out var v) && v.ValueKind == JsonValueKind.Number && v.TryGetInt64(out var l) ? l : 0;
    private static DateTimeOffset DateOff(JsonElement e, string n)
        => e.TryGetProperty(n, out var v) && v.ValueKind == JsonValueKind.String
           && DateTimeOffset.TryParse(v.GetString(), CultureInfo.InvariantCulture, DateTimeStyles.RoundtripKind, out var d)
           ? d : default;

    private static string Pretty(JsonElement root)
        => JsonSerializer.Serialize(root, PrettyOptions);

    private static readonly JsonSerializerOptions PrettyOptions = new() { WriteIndented = true };
}

public sealed record ReportRow(string Label, int Count);

public sealed record ExtRow(string Extension, int Count, long SizeBytes)
{
    public string HumanSize => ReportView.HumanSize(SizeBytes);
}

public sealed record FileRow(string Name, long SizeBytes, DateTimeOffset LastModified)
{
    public string HumanSize => ReportView.HumanSize(SizeBytes);
}

public sealed record MailReportView(
    int Total,
    IReadOnlyList<ReportRow> TopSenders,
    IReadOnlyList<ReportRow> TopDomains,
    IReadOnlyList<ReportRow> Categories,
    IReadOnlyList<ReportRow> AiCategories) : ReportView
{
    public bool HasAiCategories => AiCategories.Count > 0;
}

public sealed record FilesReportView(
    int TotalFiles,
    long TotalSizeBytes,
    IReadOnlyList<ExtRow> ByExtension,
    IReadOnlyList<FileRow> LargestFiles,
    FileRow? Newest,
    FileRow? Oldest,
    bool Truncated) : ReportView
{
    public string HumanTotalSize => HumanSize(TotalSizeBytes);
}

public sealed record RawReportView(string Json) : ReportView;
