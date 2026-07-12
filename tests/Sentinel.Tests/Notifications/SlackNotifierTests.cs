using System.Net;
using System.Text.Json;
using Microsoft.Extensions.Logging.Abstractions;
using Microsoft.Extensions.Options;
using Sentinel.Abstractions;
using Sentinel.Modules.Notifications;
using Xunit;

namespace Sentinel.Tests.Notifications;

public class SlackNotifierTests
{
    private sealed class CapturingHandler : HttpMessageHandler
    {
        public HttpRequestMessage? Request; public string? Body; public int Calls;
        public HttpStatusCode Status = HttpStatusCode.OK;   // Slack 웹훅 성공 = 200 "ok"
        protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken ct)
        {
            Calls++; Request = request;
            Body = request.Content is null ? null : await request.Content.ReadAsStringAsync(ct);
            return new HttpResponseMessage(Status);
        }
    }

    private static SlackNotifier New(CapturingHandler h, string url = "https://hooks.slack.com/services/T0/B0/tok")
        => new(new HttpClient(h), Options.Create(new SlackOptions { WebhookUrl = url }),
               NullLogger<SlackNotifier>.Instance);

    [Fact]
    public async Task Sends_code_block_text_and_suppresses_unfurl()
    {
        var h = new CapturingHandler();
        await New(h).SendAsync(new NotificationMessage("hello https://example.com *hi*"));

        Assert.Equal(1, h.Calls);
        Assert.Equal(HttpMethod.Post, h.Request!.Method);
        Assert.Equal("https://hooks.slack.com/services/T0/B0/tok", h.Request.RequestUri!.ToString());
        Assert.Equal("application/json", h.Request.Content!.Headers.ContentType!.MediaType);

        using var doc = JsonDocument.Parse(h.Body!);
        var text = doc.RootElement.GetProperty("text").GetString()!;
        Assert.StartsWith("```", text);                          // 코드블록으로 감쌈
        Assert.EndsWith("```", text);
        Assert.Contains("hello https://example.com *hi*", text); // 원문 포함
        Assert.False(doc.RootElement.GetProperty("unfurl_links").GetBoolean());
        Assert.False(doc.RootElement.GetProperty("unfurl_media").GetBoolean());
    }

    [Fact]
    public async Task Missing_webhook_is_noop_no_http_call()
    {
        var h = new CapturingHandler();
        await New(h, url: "").SendAsync(new NotificationMessage("x"));
        Assert.Equal(0, h.Calls);
    }

    [Fact]
    public async Task Non_success_status_throws()
    {
        var h = new CapturingHandler { Status = HttpStatusCode.BadRequest };
        await Assert.ThrowsAsync<HttpRequestException>(
            () => New(h).SendAsync(new NotificationMessage("x")));
    }

    [Fact]
    public async Task Escapes_slack_control_chars_so_fence_breakout_cannot_ping_or_link()
    {
        var h = new CapturingHandler();
        // 공격자 제어 제목: ```로 코드펜스를 탈출한 뒤 브로드캐스트 핑 + 피싱 링크를 주입 시도.
        await New(h).SendAsync(new NotificationMessage(
            "digest\n```\n<!channel> <https://evil.example|Login here>"));

        using var doc = JsonDocument.Parse(h.Body!);
        var text = doc.RootElement.GetProperty("text").GetString()!;
        // 위험 구문은 모두 '<'로 시작 → 이스케이프되어 원형이 남지 않아야 한다(핑/링크 무력화).
        Assert.DoesNotContain("<!channel>", text);
        Assert.DoesNotContain("<https://evil.example|Login here>", text);
        Assert.Contains("&lt;!channel&gt;", text);          // 리터럴로 렌더(핑 안 됨)
        Assert.Contains("&lt;https://evil.example|Login here&gt;", text);
    }

    [Fact]
    public async Task Neutralizes_code_fence_breakout_so_bare_url_stays_inside_the_block()
    {
        var h = new CapturingHandler();
        // 공격자 제어 제목: ```로 코드펜스를 탈출한 뒤 맨(꺾쇠 없는) URL을 두어 자동링크(피싱)를 노림.
        // 꺾쇠(<>)가 없어 기존 &lt;/&gt; 이스케이프로는 안 잡히는 잔여 프리미티브.
        await New(h).SendAsync(new NotificationMessage(
            "digest\n```\nnow visit http://evil.example for a prize"));

        using var doc = JsonDocument.Parse(h.Body!);
        var text = doc.RootElement.GetProperty("text").GetString()!;

        // 우리가 감싼 여는/닫는 펜스(맨 앞·맨 뒤) 외에는 ``` 연속이 남지 않아야 한다
        // → 제목의 ```가 블록을 닫지 못하므로 뒤따르는 맨 URL도 코드블록 안에 갇혀 자동링크되지 않는다.
        Assert.StartsWith("```", text);
        Assert.EndsWith("```", text);
        Assert.Equal(2, CountOccurrences(text, "```"));
    }

    private static int CountOccurrences(string haystack, string needle)
    {
        int count = 0, i = 0;
        while ((i = haystack.IndexOf(needle, i, StringComparison.Ordinal)) >= 0) { count++; i += needle.Length; }
        return count;
    }

    [Fact]
    public async Task Truncation_caps_at_3900_and_does_not_split_a_surrogate_pair()
    {
        var h = new CapturingHandler();
        // "x"(홀수 오프셋) + 이모지(서로게이트 쌍)로 3900 경계가 쌍 중간에 걸리게 유도.
        await New(h).SendAsync(new NotificationMessage("x" + string.Concat(Enumerable.Repeat("😀", 3000))));
        using var doc = JsonDocument.Parse(h.Body!);
        var text = doc.RootElement.GetProperty("text").GetString()!;
        Assert.True(text.Length <= 3900, $"text length {text.Length} > 3900");
        Assert.DoesNotContain('�', text);   // 외톨이 서로게이트면 직렬화 중 U+FFFD로 대체됨 → 없어야 함
    }
}
