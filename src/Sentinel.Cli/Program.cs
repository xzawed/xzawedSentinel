using System.Net.Http.Headers;
using System.Text.Json;
using Sentinel.Cli;
using Sentinel.Client;

var opts = CliArgs.Parse(args, Environment.GetEnvironmentVariable);

if (opts.Error is not null)
{
    Console.Error.WriteLine($"error: {opts.Error}");
    Console.Error.WriteLine();
    PrintUsage(Console.Error);
    return 2;
}

if (opts.Command == "help")
{
    PrintUsage(Console.Out);
    return 0;
}

// run 명령의 입력 JSON을 먼저 검증(사용법 오류로 조기 반환) — 네트워크 호출 전에.
JsonElement runInput = default;
if (opts.Command == "run")
{
    try
    {
        using var doc = JsonDocument.Parse(opts.InputJson!);
        runInput = doc.RootElement.Clone();
    }
    catch (JsonException ex)
    {
        Console.Error.WriteLine($"error: invalid input JSON: {ex.Message}");
        return 2;
    }
}

using var http = new HttpClient { BaseAddress = new Uri(opts.Host) };
if (opts.ApiKey is not null)
    http.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", opts.ApiKey);

var client = new SentinelClient(http);

try
{
    switch (opts.Command)
    {
        case "list":
        {
            var caps = await client.ListCapabilitiesAsync();
            if (caps.Count == 0)
                Console.WriteLine("(no capabilities)");
            foreach (var c in caps)
                Console.WriteLine($"{c.Id} — {c.Name}: {c.Description}");
            return 0;
        }

        case "run":
        {
            var result = await client.RunAsync(opts.CapabilityId!, runInput);
            Console.WriteLine($"status: {result.Status}");
            if (result.ReportId is not null)
                Console.WriteLine($"reportId: {result.ReportId}");
            if (result.Error is not null)
                Console.Error.WriteLine($"error: {result.Error}");

            if (result.Status != "Succeeded")
                return 1;

            if (opts.ShowReport && result.ReportId is not null)
            {
                var report = await client.GetReportJsonAsync(result.ReportId);
                if (report is null)
                {
                    Console.Error.WriteLine($"error: report not found: {result.ReportId}");
                    return 1;
                }
                Console.WriteLine(report);
            }
            return 0;
        }

        case "report":
        {
            var report = await client.GetReportJsonAsync(opts.ReportId!);
            if (report is null)
            {
                Console.Error.WriteLine($"error: report not found: {opts.ReportId}");
                return 1;
            }
            Console.WriteLine(report);
            return 0;
        }

        default:
            PrintUsage(Console.Error);
            return 2;
    }
}
catch (HttpRequestException ex)
{
    // 명확한 사람 메시지만(스택트레이스·비밀 노출 없음). StatusCode가 있으면 호스트에 도달했으나 오류 응답,
    // 없으면 연결 자체 실패로 구분(오해 소지 있는 "could not reach host" 방지).
    Console.Error.WriteLine(ex.StatusCode is { } status
        ? $"error: host {opts.Host} returned HTTP {(int)status} {status}"
        : $"error: could not reach host {opts.Host} ({ex.Message})");
    return 1;
}
catch (TaskCanceledException)
{
    Console.Error.WriteLine($"error: request to host {opts.Host} timed out");
    return 1;
}
catch (JsonException)
{
    // 2xx인데 JSON이 아닌 본문(예: 프록시의 HTML 오류 페이지) — 스택트레이스 없이 명확히.
    Console.Error.WriteLine($"error: unexpected (non-JSON) response from host {opts.Host}");
    return 1;
}

static void PrintUsage(TextWriter w)
{
    w.WriteLine("sentinel-cli — drive the Sentinel host over REST");
    w.WriteLine();
    w.WriteLine("Usage:");
    w.WriteLine("  sentinel-cli list");
    w.WriteLine("  sentinel-cli run <capabilityId> [--input '{\"k\":v}'] [--input-file <path>] [--report]");
    w.WriteLine("  sentinel-cli report <reportId>");
    w.WriteLine("  sentinel-cli help");
    w.WriteLine();
    w.WriteLine("Global options:");
    w.WriteLine("  --host <url>      host base URL (env SENTINEL_HOST, default http://localhost:5034)");
    w.WriteLine("  --api-key <key>   bearer API key (env SENTINEL_API_KEY)");
}
