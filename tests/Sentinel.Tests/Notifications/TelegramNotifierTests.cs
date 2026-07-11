using System.Net;
using Microsoft.Extensions.Logging.Abstractions;
using Microsoft.Extensions.Options;
using Sentinel.Abstractions;
using Sentinel.Modules.Notifications;
using Xunit;

namespace Sentinel.Tests.Notifications;

public class TelegramNotifierTests
{
    private sealed class CapturingHandler : HttpMessageHandler
    {
        public HttpRequestMessage? Request; public string? Body;
        public HttpStatusCode Status = HttpStatusCode.OK;
        public int Calls;
        protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken ct)
        {
            Calls++; Request = request;
            Body = request.Content is null ? null : await request.Content.ReadAsStringAsync(ct);
            return new HttpResponseMessage(Status);
        }
    }

    private static TelegramNotifier New(CapturingHandler h, string token = "TKN", string chat = "42")
        => new(new HttpClient(h), Options.Create(new TelegramOptions { BotToken = token, ChatId = chat }),
               NullLogger<TelegramNotifier>.Instance);

    [Fact]
    public async Task Sends_post_to_telegram_with_chat_and_text()
    {
        var h = new CapturingHandler();
        await New(h).SendAsync(new NotificationMessage("hello world"));

        Assert.Equal(1, h.Calls);
        Assert.Equal(HttpMethod.Post, h.Request!.Method);
        Assert.Equal("https://api.telegram.org/botTKN/sendMessage", h.Request.RequestUri!.ToString());
        Assert.Contains("\"chat_id\":\"42\"", h.Body);
        Assert.Contains("hello world", h.Body);
    }

    [Fact]
    public async Task Missing_config_is_noop_no_http_call()
    {
        var h = new CapturingHandler();
        await New(h, token: "", chat: "").SendAsync(new NotificationMessage("x"));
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
    public async Task SendAsync_posts_json_content_type()
    {
        var h = new CapturingHandler();
        await New(h).SendAsync(new NotificationMessage("hi"));

        Assert.NotNull(h.Request);
        Assert.Equal(HttpMethod.Post, h.Request!.Method);
        Assert.Equal("application/json", h.Request.Content!.Headers.ContentType!.MediaType);
    }
}
