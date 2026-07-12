using Sentinel.Cli;
using Xunit;

namespace Sentinel.Tests.Cli;

public class CliArgsTests
{
    private static Func<string, string?> NoEnv => _ => null;
    private static Func<string, string?> Env(params (string Key, string Value)[] pairs)
        => key => pairs.FirstOrDefault(p => p.Key == key).Value;

    [Fact]
    public void List_command_parses_with_default_host_trailing_slash()
    {
        var o = CliArgs.Parse(["list"], NoEnv);

        Assert.Null(o.Error);
        Assert.Equal("list", o.Command);
        Assert.Equal("http://localhost:5034/", o.Host);
        Assert.Null(o.ApiKey);
    }

    [Fact]
    public void Run_parses_id_input_and_report_flag()
    {
        var o = CliArgs.Parse(["run", "mail.analyze", "--input", """{"topN":20}""", "--report"], NoEnv);

        Assert.Null(o.Error);
        Assert.Equal("run", o.Command);
        Assert.Equal("mail.analyze", o.CapabilityId);
        Assert.Equal("""{"topN":20}""", o.InputJson);
        Assert.True(o.ShowReport);
    }

    [Fact]
    public void Run_defaults_input_to_empty_object()
    {
        var o = CliArgs.Parse(["run", "mail.analyze"], NoEnv);

        Assert.Null(o.Error);
        Assert.Equal("{}", o.InputJson);
        Assert.False(o.ShowReport);
    }

    [Fact]
    public void Run_reads_input_from_file()
    {
        var path = Path.Combine(Path.GetTempPath(), $"cli-input-{Guid.NewGuid():N}.json");
        File.WriteAllText(path, """{"fromFile":true}""");
        try
        {
            var o = CliArgs.Parse(["run", "mail.analyze", "--input-file", path], NoEnv);

            Assert.Null(o.Error);
            Assert.Equal("""{"fromFile":true}""", o.InputJson);
        }
        finally { File.Delete(path); }
    }

    [Fact]
    public void Report_parses_positional_id()
    {
        var o = CliArgs.Parse(["report", "mail-20260712"], NoEnv);

        Assert.Null(o.Error);
        Assert.Equal("report", o.Command);
        Assert.Equal("mail-20260712", o.ReportId);
    }

    [Fact]
    public void Host_flag_overrides_and_gets_trailing_slash()
    {
        var o = CliArgs.Parse(["list", "--host", "http://example:9000"], NoEnv);

        Assert.Equal("http://example:9000/", o.Host);
    }

    [Fact]
    public void Host_defaults_from_env_with_trailing_slash()
    {
        var o = CliArgs.Parse(["list"], Env(("SENTINEL_HOST", "http://envhost:8080")));

        Assert.Equal("http://envhost:8080/", o.Host);
    }

    [Fact]
    public void Host_flag_takes_precedence_over_env()
    {
        var o = CliArgs.Parse(["list", "--host", "http://flag:1/"], Env(("SENTINEL_HOST", "http://env:2")));

        Assert.Equal("http://flag:1/", o.Host);
    }

    [Fact]
    public void ApiKey_flag_and_env_are_read()
    {
        var fromFlag = CliArgs.Parse(["list", "--api-key", "flag-key"], NoEnv);
        Assert.Equal("flag-key", fromFlag.ApiKey);

        var fromEnv = CliArgs.Parse(["list"], Env(("SENTINEL_API_KEY", "env-key")));
        Assert.Equal("env-key", fromEnv.ApiKey);
    }

    [Theory]
    [InlineData("not-a-url")]      // 스킴 없음 → 절대 URI 아님
    [InlineData("ftp://host")]     // http/https 아님
    public void Invalid_host_url_sets_error(string host)
    {
        var o = CliArgs.Parse(["list", "--host", host], NoEnv);

        Assert.NotNull(o.Error);
        Assert.Contains("invalid host", o.Error);
    }

    [Fact]
    public void Unknown_command_sets_error()
    {
        var o = CliArgs.Parse(["frobnicate"], NoEnv);

        Assert.NotNull(o.Error);
        Assert.Contains("frobnicate", o.Error);
    }

    [Fact]
    public void Run_without_id_sets_error()
    {
        var o = CliArgs.Parse(["run"], NoEnv);

        Assert.NotNull(o.Error);
    }

    [Fact]
    public void No_args_defaults_to_help()
    {
        var o = CliArgs.Parse([], NoEnv);

        Assert.Null(o.Error);
        Assert.Equal("help", o.Command);
    }
}
