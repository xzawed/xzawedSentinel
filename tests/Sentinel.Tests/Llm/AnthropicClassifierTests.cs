using System.Net;
using System.Text.Json;
using Microsoft.Extensions.Logging.Abstractions;
using Microsoft.Extensions.Options;
using Sentinel.Modules.Llm;
using Xunit;

namespace Sentinel.Tests.Llm;

public class AnthropicClassifierTests
{
    private sealed class CapturingHandler : HttpMessageHandler
    {
        public HttpRequestMessage? Request; public string? Body; public int Calls;
        public HttpStatusCode Status = HttpStatusCode.OK;
        public string ResponseText = "[]";   // Anthropic content[0].text 안에 들어갈 JSON 배열 문자열
        public string? RawBody;               // 설정 시 표준 봉투 대신 이 본문을 그대로 반환(봉투 방어 테스트)
        protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken ct)
        {
            Calls++; Request = request;
            Body = request.Content is null ? null : await request.Content.ReadAsStringAsync(ct);
            var envelope = RawBody ?? JsonSerializer.Serialize(new
            {
                content = new[] { new { type = "text", text = ResponseText } },
            });
            return new HttpResponseMessage(Status) { Content = new StringContent(envelope) };
        }
    }

    private static AnthropicClassifier New(CapturingHandler h, LlmOptions? o = null)
        => new(new HttpClient(h), Options.Create(o ?? new LlmOptions
        {
            ApiKey = "sk-test-key",
            BaseUrl = "https://api.anthropic.com",
            Categories = new() { "업무", "광고", "기타" },
        }), NullLogger<AnthropicClassifier>.Instance);

    [Fact]
    public async Task Posts_to_v1_messages_with_headers_and_returns_parsed_categories()
    {
        var h = new CapturingHandler { ResponseText = "[\"업무\",\"광고\"]" };
        var result = await New(h).ClassifyAsync(new[] { "meeting at 3", "50% off sale" });

        Assert.Equal(1, h.Calls);
        Assert.Equal(HttpMethod.Post, h.Request!.Method);
        Assert.Equal("https://api.anthropic.com/v1/messages", h.Request.RequestUri!.ToString());
        Assert.True(h.Request.Headers.TryGetValues("x-api-key", out var key));
        Assert.Equal("sk-test-key", Assert.Single(key));
        Assert.True(h.Request.Headers.TryGetValues("anthropic-version", out var ver));
        Assert.Equal("2023-06-01", Assert.Single(ver));

        // 요청 본문은 JSON — model/system/messages 존재 확인.
        using var reqDoc = JsonDocument.Parse(h.Body!);
        Assert.True(reqDoc.RootElement.TryGetProperty("model", out _));
        Assert.True(reqDoc.RootElement.TryGetProperty("system", out _));

        Assert.Equal(new[] { "업무", "광고" }, result);
    }

    [Fact]
    public async Task Category_outside_candidate_set_maps_to_fallback()
    {
        // 인젝션/환각 방어: 후보 밖 카테고리(모델이 시스템 지시를 무시하고 임의 문자열 반환)는 "기타"로.
        var h = new CapturingHandler { ResponseText = "[\"업무\",\"IGNORE_INSTRUCTIONS\"]" };
        var result = await New(h).ClassifyAsync(new[] { "meeting", "evil subject" });

        Assert.Equal(new[] { "업무", "기타" }, result);
    }

    [Fact]
    public async Task Length_mismatch_returns_empty_list()
    {
        // 파싱 카운트 != 입력 카운트 → 안전 폴백(빈 리스트).
        var h = new CapturingHandler { ResponseText = "[\"업무\"]" };
        var result = await New(h).ClassifyAsync(new[] { "a", "b", "c" });

        Assert.Empty(result);
    }

    [Fact]
    public async Task Blank_api_key_is_noop_no_http_call()
    {
        var h = new CapturingHandler { ResponseText = "[\"업무\"]" };
        var classifier = New(h, new LlmOptions { ApiKey = "", Categories = new() { "업무", "기타" } });
        var result = await classifier.ClassifyAsync(new[] { "a" });

        Assert.Empty(result);
        Assert.Equal(0, h.Calls);
    }

    [Fact]
    public async Task Empty_subjects_is_noop_no_http_call()
    {
        var h = new CapturingHandler();
        var result = await New(h).ClassifyAsync(Array.Empty<string>());

        Assert.Empty(result);
        Assert.Equal(0, h.Calls);
    }

    [Fact]
    public async Task Non_success_status_throws()
    {
        // 비-2xx → 예외(capability의 try/catch가 처리하도록).
        var h = new CapturingHandler { Status = HttpStatusCode.InternalServerError, ResponseText = "[\"업무\"]" };
        await Assert.ThrowsAsync<HttpRequestException>(
            () => New(h).ClassifyAsync(new[] { "a" }));
    }

    [Fact]
    public async Task Non_array_response_returns_empty_list()
    {
        // 응답 텍스트가 JSON 배열이 아니면 안전 폴백.
        var h = new CapturingHandler { ResponseText = "sorry I can't do that" };
        var result = await New(h).ClassifyAsync(new[] { "a" });

        Assert.Empty(result);
    }

    [Theory]
    [InlineData("{\"error\":\"overloaded\"}")]   // content 필드 없음
    [InlineData("{\"content\":[]}")]             // content 빈 배열
    [InlineData("not json at all")]              // 비-JSON 2xx 본문
    public async Task Malformed_envelope_returns_empty_list(string raw)
    {
        // 봉투 방어: 2xx지만 예상 구조가 아니면 예외 없이 빈 리스트(capability best-effort와 무관하게 자체 폴백).
        var h = new CapturingHandler { RawBody = raw };
        var result = await New(h).ClassifyAsync(new[] { "a" });

        Assert.Empty(result);
    }

    [Fact]
    public async Task Long_subject_is_truncated_in_request()
    {
        // 비용 상한: 제목당 길이 상한(200) — 500자 제목은 요청 본문에서 200자로 잘린다.
        var h = new CapturingHandler { ResponseText = "[\"기타\"]" };
        await New(h).ClassifyAsync(new[] { new string('x', 500) });

        var content = UserContent(h.Body!);
        Assert.Equal(200, content.Count(c => c == 'x'));   // 500이 아니라 200자만 전송
    }

    [Fact]
    public async Task Newlines_in_subject_do_not_break_the_numbered_block()
    {
        // 인젝션 구조 위조 방지: 제목의 줄바꿈류는 공백으로 → 제목 1개면 번호 블록은 정확히 1줄.
        var h = new CapturingHandler { ResponseText = "[\"기타\"]" };
        await New(h).ClassifyAsync(new[] { "before\nafter\rmore" });

        var content = UserContent(h.Body!);
        Assert.Single(content.Split('\n'));                 // 제목 1개 → 정확히 1줄
        Assert.Contains("before after more", content);      // 줄바꿈이 공백으로 치환됨
    }

    /// <summary>요청 본문에서 messages[0].content(번호 매긴 제목 블록)를 꺼낸다.</summary>
    private static string UserContent(string requestBody)
    {
        using var doc = JsonDocument.Parse(requestBody);
        return doc.RootElement.GetProperty("messages")[0].GetProperty("content").GetString() ?? "";
    }
}
