using System.Net;
using Microsoft.Extensions.Logging.Abstractions;
using Microsoft.Extensions.Options;
using Sentinel.Abstractions;
using Sentinel.Modules.Notifications;
using Xunit;

namespace Sentinel.Tests.Notifications;

public class DiscordNotifierTests
{
    private sealed class CapturingHandler : HttpMessageHandler
    {
        public HttpRequestMessage? Request; public string? Body; public int Calls;
        public HttpStatusCode Status = HttpStatusCode.NoContent;   // Discord 웹훅 성공 = 204
        protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken ct)
        {
            Calls++; Request = request;
            Body = request.Content is null ? null : await request.Content.ReadAsStringAsync(ct);
            return new HttpResponseMessage(Status);
        }
    }

    private static DiscordNotifier New(CapturingHandler h, string url = "https://discord.com/api/webhooks/1/tok")
        => new(new HttpClient(h), Options.Create(new DiscordOptions { WebhookUrl = url }),
               NullLogger<DiscordNotifier>.Instance);

    [Fact]
    public async Task Sends_content_and_suppresses_mentions()
    {
        var h = new CapturingHandler();
        await New(h).SendAsync(new NotificationMessage("hello @everyone *hi*"));

        Assert.Equal(1, h.Calls);
        Assert.Equal(HttpMethod.Post, h.Request!.Method);
        Assert.Equal("https://discord.com/api/webhooks/1/tok", h.Request.RequestUri!.ToString());
        Assert.Equal("application/json", h.Request.Content!.Headers.ContentType!.MediaType);
        Assert.Contains("hello @everyone", h.Body);          // 원문 포함
        Assert.Contains("\"parse\":[]", h.Body);              // 멘션 억제
        Assert.Contains("```", h.Body);                       // 코드블록 감쌈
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
    public async Task Content_is_truncated_to_2000()
    {
        var h = new CapturingHandler();
        await New(h).SendAsync(new NotificationMessage(new string('a', 5000)));
        // body는 JSON이므로 content 필드만 검사: 2000자 이하
        using var doc = System.Text.Json.JsonDocument.Parse(h.Body!);
        var content = doc.RootElement.GetProperty("content").GetString()!;
        Assert.True(content.Length <= 2000, $"content length {content.Length} > 2000");
    }

    [Fact]
    public async Task Truncation_does_not_split_a_surrogate_pair()
    {
        var h = new CapturingHandler();
        // "x"(홀수 오프셋) + 이모지(서로게이트 쌍)로 2000 경계가 쌍 중간에 걸리게 유도.
        await New(h).SendAsync(new NotificationMessage("x" + string.Concat(Enumerable.Repeat("😀", 1500))));
        using var doc = System.Text.Json.JsonDocument.Parse(h.Body!);
        var content = doc.RootElement.GetProperty("content").GetString()!;
        Assert.True(content.Length <= 2000);
        Assert.DoesNotContain('�', content);   // 외톨이 서로게이트면 직렬화 중 U+FFFD로 대체됨 → 없어야 함
    }
}
