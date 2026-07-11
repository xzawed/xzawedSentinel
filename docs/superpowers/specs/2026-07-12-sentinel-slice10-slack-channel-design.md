# Sentinel — 슬라이스 10 설계 문서 (Slack 알림 채널, P2-2 후속)

- **작성일**: 2026-07-12
- **상태**: 구현 완료 (2026-07-12, PR #10 — 빌드 0/0, 단위/통합 139/139, E2E 2/2). Workflow 오케스트레이션(구현→적대적 검증 3렌즈→문서)으로 실행; 보안 검증이 코드펜스-탈출 주입을 잡아 컨트롤문자 이스케이프 픽스(`8f26fe0`) 반영.
- **브랜치**: `feat/sentinel-slice10-slack`
- **대상 범위**: 네 번째 `INotifier`인 **Slack 인커밍 웹훅 채널**을 추가. 팬아웃(슬라이스 8)이 이미 모든
  `INotifier`로 전송하므로 **capability 변경 0** — 등록만 하면 Telegram·Discord·Email·Slack.

> 이 슬라이스는 `DiscordNotifier`(슬라이스 8)와 거의 동형인 검증된 패턴이다. Slack 특이점만 반영한다.

---

## 1. 개요 (What & Why)
`INotifier` 심 + 팬아웃이 확립돼 있어 채널 추가는 새 클래스 하나 + DI 등록이면 된다. 이 슬라이스는 Slack
인커밍 웹훅 채널을 더한다. 미설정 시 no-op.

### 비목표
- Slack Block Kit/리치 포맷(플레인 `text`만), 스레드/반응, `chat.postMessage` API(웹훅만), 재시도/백오프.

---

## 2. 아키텍처 결정
- **`SlackNotifier : INotifier`**(typed `HttpClient`) — `DiscordNotifier`와 동형. 인커밍 웹훅 URL로
  `{ "text": <코드블록>, "unfurl_links": false, "unfurl_media": false }` POST.
- **보안**: Slack 웹훅 URL은 경로에 토큰을 담음(`https://hooks.slack.com/services/T…/B…/xxx`) →
  `AddHttpClient<INotifier, SlackNotifier>().RemoveAllLoggers()` **필수**(Telegram/Discord와 동일).
- **신뢰 불가 텍스트**: Slack `text`는 mrkdwn을 렌더 → 다이제스트를 **펜스 코드블록(```)**으로 감싸고,
  **추가로 신뢰불가 텍스트의 Slack 컨트롤문자(`&`·`<`·`>`)를 이스케이프**(`&` 먼저)한 뒤 감싼다.
  `unfurl_links:false`/`unfurl_media:false`로 링크 언펄 억제.
  > ⚠️ **보안 픽스(`8f26fe0`, 적대적 검증에서 발견)**: 코드블록 단독은 불충분하다 — 공격자 제어 메일 제목에
  > ```가 들어오면 펜스를 **탈출**해 mrkdwn 컨텍스트로 복귀, `<!channel>` 브로드캐스트 핑·`<url|text>` 피싱
  > 링크가 렌더된다(`unfurl_links:false`는 프리뷰 카드만 억제, 명시적 링크는 못 막음). Discord는
  > `allowed_mentions:{parse:[]}`(서버측·내용 무관)로 면역이나 Slack엔 등가물이 없다. 위험 구문은 모두 `<`로
  > 시작하므로 `&`·`<`·`>` 이스케이프가 내용 무관하게 무력화한다(Slack 공식 규칙). 잔여(백로그): `<>` 없는
  > 맨 URL 자동링크(더 약한 프리미티브 — 표시 텍스트=실제 목적지라 스푸핑 불가).
- **인코더**: 기본 `JsonSerializer`(별도 옵션 없음). 백틱은 ```로 이스케이프되지만 Slack이 역이스케이프해
  코드블록으로 렌더 → 기능상 정상. 테스트는 **JSON을 파싱해 디코드된 `text`를 검사**(슬라이스 8 Discord의
  raw-substring 이슈 회피).
- **길이**: Slack `text`는 여유가 크나(≈40k) 안전을 위해 **3900자로 truncate**(코드펜스 포함, 서로게이트-세이프).
- 팬아웃 재사용 → `MailAnalyzeCapability` **무변경**.

---

## 3. 컴포넌트

### 3.1 `SlackOptions`
```csharp
namespace Sentinel.Modules.Notifications;

public sealed class SlackOptions
{
    public const string SectionName = "Slack";
    public string WebhookUrl { get; set; } = "";   // secrets
}
```

### 3.2 `SlackNotifier`
```csharp
using System.Text;
using System.Text.Json;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;
using Sentinel.Abstractions;
namespace Sentinel.Modules.Notifications;

/// <summary>Slack 인커밍 웹훅 INotifier. 코드블록 text로 전송, 링크 언펄 억제. DiscordNotifier와 동형.</summary>
public sealed class SlackNotifier(HttpClient http, IOptions<SlackOptions> options,
                                  ILogger<SlackNotifier> logger) : INotifier
{
    private const int MaxText = 3900;
    private readonly SlackOptions _o = options.Value;

    public async Task SendAsync(NotificationMessage message, CancellationToken ct = default)
    {
        if (string.IsNullOrWhiteSpace(_o.WebhookUrl))
        {
            logger.LogWarning("Slack is not configured (WebhookUrl missing); skipping notification.");
            return;
        }
        // 신뢰 불가 텍스트(메일 제목 등, 공격자 제어) → Slack 컨트롤문자(&,<,>)를 먼저 이스케이프(& 먼저).
        // 코드펜스는 탈출 가능하므로 단독 방어 불충분: 이스케이프하면 위험 구문(모두 '<'로 시작)이 무력화된다.
        var safe = message.Text.Replace("&", "&amp;").Replace("<", "&lt;").Replace(">", "&gt;");
        var fenced = "```\n" + safe + "\n```";
        var text = fenced.Length > MaxText ? fenced[..MaxText] : fenced;
        if (text.Length > 0 && char.IsHighSurrogate(text[^1])) text = text[..^1];
        var body = JsonSerializer.Serialize(new { text, unfurl_links = false, unfurl_media = false });
        using var content = new StringContent(body, Encoding.UTF8, "application/json");
        using var resp = await http.PostAsync(_o.WebhookUrl, content, ct);
        resp.EnsureSuccessStatusCode();
    }
}
```

### 3.3 DI 등록 (`AddNotifications`에 추가)
```csharp
services.Configure<SlackOptions>(config.GetSection(SlackOptions.SectionName));
services.AddHttpClient<INotifier, SlackNotifier>().RemoveAllLoggers();
```

---

## 4. 데이터 흐름
```
mail.analyze(notify:true, 트리거) → MailDigest.Format → NotificationMessage
  → foreach INotifier (Telegram, Discord, Email, Slack)   // 슬라이스 8 팬아웃, 무변경
       SlackNotifier.SendAsync → 미설정이면 no-op / 설정이면 웹훅 POST(best-effort)
```

## 5. 오류 처리
- 미설정 → 경고 + no-op. 전송 실패/비-성공 응답 → 예외 전파 → 팬아웃 채널별 try/catch가 잡음. 웹훅 URL 무로깅.

## 6. 테스트 전략 (TDD)
- `SlackNotifierTests`(fake `HttpMessageHandler`, `DiscordNotifierTests` 패턴):
  - 설정됨 → 웹훅 URL POST, JSON 파싱해 `text`가 코드블록으로 감싸졌고 원문 포함, `unfurl_links`/`unfurl_media`=false,
    Content-Type `application/json`.
  - `WebhookUrl` 미설정 → HTTP 호출 0.
  - 비-성공(400) → `HttpRequestException`.
  - 3900자 초과 → `text` ≤ 3900, 서로게이트 미분리(U+FFFD 없음).
  - **(보안 픽스)** ```로 펜스 탈출 후 `<!channel>`·`<url|text>` 주입 → 원형 부재 + 이스케이프형(`&lt;!channel&gt;` 등) 존재.
- 회귀: 기존 팬아웃/알림 테스트 무영향(Slack 미설정 skip).

## 7. 범위 (YAGNI)
- **포함**: `SlackOptions`/`SlackNotifier`/DI 등록, `SlackNotifierTests`, 문서.
- **미포함**: Block Kit, 스레드, chat.postMessage, 재시도.

## 8. 이후 (참고)
- 남은 P2: 새 capability 모듈(파일 리포트 등), 알림 리포트 링크(P2-6), LLM 분류, 데스크톱, 동적 플러그인, ApexCharts.
