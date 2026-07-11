# Sentinel — 슬라이스 8 설계 문서 (Discord 알림 채널, P2-2)

- **작성일**: 2026-07-12
- **상태**: 구현 완료 (2026-07-12, PR #8 — 빌드 0/0, 단위/통합 129/129)
- **브랜치**: `feat/sentinel-slice8`
- **대상 범위**: 기존 `INotifier` 심을 재사용해 **Discord 웹훅 알림 채널**을 추가하고,
  `mail.analyze` 다이제스트를 **설정된 모든 채널로 팬아웃** 전송.

---

## 1. 개요 (What & Why)

슬라이스 2가 `INotifier` 심 + `TelegramNotifier`로 다이제스트 알림을 붙였다. 이 슬라이스는 **확장 심을
재증명**하며 두 번째 채널(Discord)을 추가한다: 새 아키텍처 없이 `Sentinel.Modules.Notifications`에
`DiscordNotifier`만 더하고, 두 채널을 모두 `INotifier`로 등록해 `MailAnalyzeCapability`가 **모든**
notifier로 팬아웃 전송한다. 각 notifier는 자신의 설정이 없으면 no-op(기존 Telegram 패턴) — 둘 다 설정하면
둘 다, 하나만 설정하면 그것만.

### 비목표 (Non-goals)
- Discord embeds / 리치 포맷(플레인 `content`만).
- 채널별 메시지 커스터마이즈 / 채널별 트리거.
- Slack·이메일 등 타 채널(후속 슬라이스, 동일 심).
- 재시도 / rate-limit 백오프(429는 best-effort 실패로 처리).

---

## 2. 아키텍처 결정

### 2.1 접근법: **팬아웃(설정된 모든 채널)** 채택
- `TelegramNotifier` + `DiscordNotifier`를 **둘 다** `INotifier`로 등록(각자 typed `HttpClient`).
- `MailAnalyzeCapability`가 `GetService`(하나) → **`GetServices`(전부)**로 바꿔 각 `INotifier`에 전송.
  채널별 독립 best-effort — 한 채널 실패가 잡·다른 채널을 막지 않는다.
- 대안(설정으로 단일 채널 선택)은 선택 로직 추가 + "채널 추가"의 자연스러움 상실 → 반려.

### 2.2 메시지 안전 (신뢰 불가 입력)
메일 제목/주소는 신뢰 불가. Discord `content`는 마크다운을 렌더링하므로:
- **`allowed_mentions: { parse: [] }`** — 모든 멘션/핑 억제. 제목에 `@everyone`이 있어도 서버 핑 없음
  (실제 위험 차단).
- 다이제스트를 **펜스 코드블록(```` ``` ````)**으로 감싸 마크다운 해석/깨짐 방지 — Telegram `parse_mode`
  미사용과 동형(프로젝트의 "신뢰 불가 데이터에 마크업 파서 미적용" 원칙 일관, `Report.razor` HtmlEncode·
  `MailDigest` 플레인텍스트 gotcha와 같은 계열).
- Discord `content` 2000자 제한 → **코드펜스 포함** truncate.

### 2.3 프로젝트 변경 (기존 구조 최소 확장)

| 프로젝트 | 변경 |
|---|---|
| `Sentinel.Modules.Notifications` | +`DiscordOptions`, +`DiscordNotifier`, `AddNotifications`에 Discord 등록 |
| `Sentinel.Modules.Mail` | `MailAnalyzeCapability` 단일 → 팬아웃 전송 |
| `Sentinel.Tests` | `DiscordNotifierTests` + 팬아웃 테스트 |

`INotifier`/`NotificationMessage`/`MailDigest`는 **불변**. `DiscordNotifier`는 `Sentinel.Abstractions`에만
의존(모듈 격리 규칙, `TelegramNotifier`와 동일).

---

## 3. 컴포넌트

### 3.1 `DiscordOptions`
```csharp
namespace Sentinel.Modules.Notifications;

public sealed class DiscordOptions
{
    public const string SectionName = "Discord";
    public string WebhookUrl { get; set; } = "";   // user-secrets 전용
}
```

### 3.2 `DiscordNotifier`
```csharp
public sealed class DiscordNotifier(HttpClient http, IOptions<DiscordOptions> options,
                                    ILogger<DiscordNotifier> logger) : INotifier
{
    private const int MaxContent = 2000;

    public async Task SendAsync(NotificationMessage message, CancellationToken ct = default)
    {
        if (string.IsNullOrWhiteSpace(_o.WebhookUrl))
        {
            logger.LogWarning("Discord is not configured (WebhookUrl missing); skipping notification.");
            return;
        }
        // 신뢰 불가 텍스트 → 코드블록 + 멘션 억제. 코드펜스 포함 2000자 truncate.
        var fenced = "```\n" + message.Text + "\n```";
        var content = fenced.Length > MaxContent ? fenced[..MaxContent] : fenced;
        var body = JsonSerializer.Serialize(new
        {
            content,
            allowed_mentions = new { parse = Array.Empty<string>() },
        });
        using var payload = new StringContent(body, Encoding.UTF8, "application/json");
        using var resp = await http.PostAsync(_o.WebhookUrl, payload, ct);
        resp.EnsureSuccessStatusCode();
    }
}
```
- `_o = options.Value`. 미설정 시 no-op(throw 안 함), 비-성공 응답 → throw(호출부 best-effort로 잡음).

### 3.3 DI 등록 (`AddNotifications`)
```csharp
services.Configure<TelegramOptions>(config.GetSection(TelegramOptions.SectionName));
services.AddHttpClient<INotifier, TelegramNotifier>().RemoveAllLoggers();
services.Configure<DiscordOptions>(config.GetSection(DiscordOptions.SectionName));
services.AddHttpClient<INotifier, DiscordNotifier>().RemoveAllLoggers();   // ← 추가
```
- **`RemoveAllLoggers` 필수**: Discord 웹훅 URL은 경로에 토큰(`https://discord.com/api/webhooks/{id}/{token}`)을
  담아, 기본 `IHttpClientFactory` 로깅이 요청 URI를 Information으로 남기면 토큰이 로그에 유출된다
  (Telegram bot token gotcha와 동일 이유). 제거하지 말 것.

### 3.4 `MailAnalyzeCapability` 팬아웃
기존:
```csharp
if (shouldSend && ctx.Services.GetService(typeof(INotifier)) is INotifier notifier)
{
    try { var text = MailDigest.Format(report, since, until); await notifier.SendAsync(new NotificationMessage(text), ct); }
    catch (Exception ex) { ctx.Logger.LogWarning(ex, "Failed to send notification"); }
}
```
교체:
```csharp
if (shouldSend)
{
    var msg = new NotificationMessage(MailDigest.Format(report, since, until));
    foreach (var notifier in ctx.Services.GetServices(typeof(INotifier)).OfType<INotifier>())
    {
        try { await notifier.SendAsync(msg, ct); }
        catch (Exception ex) { ctx.Logger.LogWarning(ex, "Failed to send notification via {Notifier}.", notifier.GetType().Name); }
    }
}
```
- 채널별 독립 try/catch(한 채널 실패가 다음 채널·잡을 막지 않음). 다이제스트는 1회 포맷 후 공유.

---

## 4. 데이터 흐름
```
mail.analyze (notify:true, 트리거 충족)
  → MailDigest.Format → NotificationMessage
  → foreach INotifier (Telegram, Discord, …)
       SendAsync → 미설정이면 no-op / 설정이면 전송, 실패는 채널별 경고(best-effort)
```

## 5. 오류 처리
- notifier 미설정 → 경고 + no-op(throw 안 함).
- 전송 실패(네트워크/비-성공 응답) → **채널별** 경고 로그, 잡·다른 채널 무영향.
- 웹훅 URL·토큰 무로깅(`RemoveAllLoggers`).

## 6. 테스트 전략 (TDD)
- `DiscordNotifierTests`(fake `HttpMessageHandler`, `TelegramNotifierTests` 패턴):
  - 설정됨 → 웹훅 URL로 POST, body에 `"content"`(코드블록 감쌈)·`"allowed_mentions":{"parse":[]}` 포함,
    Content-Type `application/json`.
  - `WebhookUrl` 미설정 → HTTP 호출 0(no-op).
  - 비-성공 상태(400/429) → `HttpRequestException` throw.
  - 2000자 초과 입력 → content가 2000자로 truncate.
- 팬아웃: fake `INotifier` 2개를 `ctx.Services`에 등록 → `mail.analyze` 실행 시 둘 다 `SendAsync` 수신;
  한쪽이 throw해도 다른쪽 전송 + 잡 Succeeded(채널별 best-effort). (`MailAnalyzeCapabilityNotifyTests` 확장
  또는 신규.)
- 회귀: `CrossRunNotifyTests`(단일 fake `INotifier`)가 `GetServices`로도 통과.

## 7. 범위 (YAGNI)
- **포함**: `DiscordOptions`/`DiscordNotifier`/DI 등록, 팬아웃, 위 테스트, 문서.
- **미포함**: embeds/리치 포맷, 채널별 트리거, 타 채널, 재시도/백오프.

## 8. 이후 (참고)
- 동일 심으로 이메일(SMTP)·Slack 등 추가 가능(각 별도 슬라이스). 남은 P2: 데스크톱, 새 capability, LLM 분류,
  동적 플러그인, ApexCharts.
