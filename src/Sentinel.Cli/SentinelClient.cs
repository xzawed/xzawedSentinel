using System.Net;
using System.Text;
using System.Text.Json;

namespace Sentinel.Cli;

public sealed record CapabilityInfo(string Id, string Name, string Description);
public sealed record RunResult(string Status, string? ReportId, string? Error);

public interface ISentinelClient
{
    Task<IReadOnlyList<CapabilityInfo>> ListCapabilitiesAsync(CancellationToken ct = default);
    Task<RunResult> RunAsync(string capabilityId, JsonElement input, CancellationToken ct = default);
    Task<string?> GetReportJsonAsync(string reportId, CancellationToken ct = default);   // 404 → null
}

public sealed class SentinelClient(HttpClient http) : ISentinelClient
{
    public async Task<IReadOnlyList<CapabilityInfo>> ListCapabilitiesAsync(CancellationToken ct = default)
    {
        using var resp = await http.GetAsync("api/capabilities", ct);
        resp.EnsureSuccessStatusCode();
        using var doc = JsonDocument.Parse(await resp.Content.ReadAsStringAsync(ct));
        var list = new List<CapabilityInfo>();
        foreach (var e in doc.RootElement.EnumerateArray())
            list.Add(new CapabilityInfo(Str(e, "id"), Str(e, "name"), Str(e, "description")));
        return list;
    }

    public async Task<RunResult> RunAsync(string capabilityId, JsonElement input, CancellationToken ct = default)
    {
        using var content = new StringContent(input.GetRawText(), Encoding.UTF8, "application/json");
        using var resp = await http.PostAsync($"api/capabilities/{capabilityId}/run", content, ct);
        if (resp.StatusCode == HttpStatusCode.NotFound)
            return new RunResult("NotFound", null, $"unknown capability: {capabilityId}");
        resp.EnsureSuccessStatusCode();
        using var doc = JsonDocument.Parse(await resp.Content.ReadAsStringAsync(ct));
        var r = doc.RootElement;
        return new RunResult(Str(r, "status"), NullableStr(r, "reportId"), NullableStr(r, "error"));
    }

    public async Task<string?> GetReportJsonAsync(string reportId, CancellationToken ct = default)
    {
        using var resp = await http.GetAsync($"api/reports/{reportId}", ct);
        if (resp.StatusCode == HttpStatusCode.NotFound) return null;
        resp.EnsureSuccessStatusCode();
        return await resp.Content.ReadAsStringAsync(ct);
    }

    private static string Str(JsonElement e, string n)
        => e.TryGetProperty(n, out var v) && v.ValueKind == JsonValueKind.String ? v.GetString() ?? "" : "";
    private static string? NullableStr(JsonElement e, string n)
        => e.TryGetProperty(n, out var v) && v.ValueKind == JsonValueKind.String ? v.GetString() : null;
}
