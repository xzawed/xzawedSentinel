namespace Sentinel.Cli;

public sealed record CliOptions(
    string Command,            // "list" | "run" | "report" | "help"
    string Host,               // 기본 http://localhost:5034/ (끝 슬래시 보장)
    string? ApiKey,
    string? CapabilityId,      // run
    string? InputJson,         // run --input (기본 "{}")
    bool ShowReport,           // run --report → 실행 후 리포트도 출력
    string? ReportId,          // report
    string? Error);            // 파싱 오류 메시지(있으면 Command 무시하고 오류 출력)

public static class CliArgs
{
    private const string DefaultHost = "http://localhost:5034";

    /// <summary>순수 인자 파서. <paramref name="env"/>는 환경변수 조회 함수
    /// (SENTINEL_HOST / SENTINEL_API_KEY) — 테스트에서 fake 주입.</summary>
    public static CliOptions Parse(string[] args, Func<string, string?> env)
    {
        string host = EnsureTrailingSlash(NonEmpty(env("SENTINEL_HOST")) ?? DefaultHost);
        string? apiKey = NonEmpty(env("SENTINEL_API_KEY"));

        string? command = null;
        string? capabilityId = null;
        string? reportId = null;
        string? inputJson = null;
        string? inputFile = null;
        bool showReport = false;

        var positionals = new List<string>();

        for (var i = 0; i < args.Length; i++)
        {
            var a = args[i];
            switch (a)
            {
                case "--host":
                    if (!TryValue(args, ref i, out var h)) return Err(host, apiKey, "missing value for --host");
                    host = EnsureTrailingSlash(h);
                    break;
                case "--api-key":
                    if (!TryValue(args, ref i, out var k)) return Err(host, apiKey, "missing value for --api-key");
                    apiKey = k;
                    break;
                case "--input":
                    if (!TryValue(args, ref i, out var inp)) return Err(host, apiKey, "missing value for --input");
                    inputJson = inp;
                    break;
                case "--input-file":
                    if (!TryValue(args, ref i, out var f)) return Err(host, apiKey, "missing value for --input-file");
                    inputFile = f;
                    break;
                case "--report":
                    showReport = true;
                    break;
                default:
                    if (a.StartsWith("--", StringComparison.Ordinal))
                        return Err(host, apiKey, $"unknown option: {a}");
                    if (command is null) command = a;
                    else positionals.Add(a);
                    break;
            }
        }

        if (command is null) command = "help";

        // host가 잘 형성된 절대 http/https URI인지 검증 → Program의 new Uri(host)가 던지지 않도록(사용법 오류로 조기 반환).
        if (!Uri.TryCreate(host, UriKind.Absolute, out var hostUri)
            || (hostUri.Scheme != Uri.UriSchemeHttp && hostUri.Scheme != Uri.UriSchemeHttps))
            return Err(host, apiKey, $"invalid host URL: {host}");

        switch (command)
        {
            case "help":
            case "list":
                return new CliOptions(command, host, apiKey, null, null, false, null, null);

            case "run":
                if (positionals.Count == 0)
                    return Err(host, apiKey, "run requires a capability id");
                capabilityId = positionals[0];
                if (inputJson is not null && inputFile is not null)
                    return Err(host, apiKey, "--input and --input-file are mutually exclusive");
                if (inputFile is not null)
                {
                    if (!File.Exists(inputFile))
                        return Err(host, apiKey, $"input file not found: {inputFile}");
                    try { inputJson = File.ReadAllText(inputFile); }
                    catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
                    { return Err(host, apiKey, $"cannot read input file: {inputFile}"); }
                }
                inputJson ??= "{}";
                return new CliOptions("run", host, apiKey, capabilityId, inputJson, showReport, null, null);

            case "report":
                if (positionals.Count == 0)
                    return Err(host, apiKey, "report requires a report id");
                reportId = positionals[0];
                return new CliOptions("report", host, apiKey, null, null, false, reportId, null);

            default:
                return Err(host, apiKey, $"unknown command: {command}");
        }
    }

    private static CliOptions Err(string host, string? apiKey, string message)
        => new("help", host, apiKey, null, null, false, null, message);

    private static bool TryValue(string[] args, ref int i, out string value)
    {
        if (i + 1 < args.Length)
        {
            value = args[++i];
            return true;
        }
        value = "";
        return false;
    }

    private static string? NonEmpty(string? s) => string.IsNullOrWhiteSpace(s) ? null : s;

    private static string EnsureTrailingSlash(string s)
        => s.EndsWith('/') ? s : s + "/";
}
