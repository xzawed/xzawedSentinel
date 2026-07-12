using System.Net;
using System.Text;
using System.Text.Json;

namespace Sentinel.Client;

public sealed record CapabilityInfo(string Id, string Name, string Description, JsonElement InputSchema = default);
public sealed record RunResult(string Status, string? ReportId, string? Error);
public sealed record JobInfo(string CapabilityId, string Status, string? ReportId, DateTimeOffset CreatedAt);

/// <summary>Sentinel Host의 REST 표면을 감싸는 클라이언트 코어. CLI·GUI가 공유한다.
/// BaseAddress와 (선택) Bearer 인증은 호출자가 HttpClient에 구성한다.</summary>
public interface ISentinelClient
{
    Task<IReadOnlyList<CapabilityInfo>> ListCapabilitiesAsync(CancellationToken ct = default);
    Task<RunResult> RunAsync(string capabilityId, JsonElement input, CancellationToken ct = default);
    Task<string?> GetReportJsonAsync(string reportId, CancellationToken ct = default);   // 404 → null
    Task<IReadOnlyList<JobInfo>> GetJobsAsync(CancellationToken ct = default);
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
        {
            // inputSchema는 JsonDocument가 dispose되므로 Clone()해 독립 보관(스키마 기반 폼 생성용).
            var schema = e.TryGetProperty("inputSchema", out var s) ? s.Clone() : default;
            list.Add(new CapabilityInfo(Str(e, "id"), Str(e, "name"), Str(e, "description"), schema));
        }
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

    public async Task<IReadOnlyList<JobInfo>> GetJobsAsync(CancellationToken ct = default)
    {
        using var resp = await http.GetAsync("api/jobs", ct);
        resp.EnsureSuccessStatusCode();
        using var doc = JsonDocument.Parse(await resp.Content.ReadAsStringAsync(ct));
        var list = new List<JobInfo>();
        foreach (var e in doc.RootElement.EnumerateArray())
            list.Add(new JobInfo(Str(e, "capabilityId"), Str(e, "status"), NullableStr(e, "reportId"), Date(e, "createdAt")));
        return list;
    }

    private static string Str(JsonElement e, string n)
        => e.TryGetProperty(n, out var v) && v.ValueKind == JsonValueKind.String ? v.GetString() ?? "" : "";
    private static string? NullableStr(JsonElement e, string n)
        => e.TryGetProperty(n, out var v) && v.ValueKind == JsonValueKind.String ? v.GetString() : null;
    private static DateTimeOffset Date(JsonElement e, string n)
        => e.TryGetProperty(n, out var v) && v.ValueKind == JsonValueKind.String
           && DateTimeOffset.TryParse(v.GetString(), out var d) ? d : default;
}
