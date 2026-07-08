# Sentinel — 슬라이스 2 설계 문서 (`mail.analyze` 실사용화)

- **작성일**: 2026-07-08
- **상태**: ✅ 구현 완료 (빌드 0/0, 단위/통합 테스트 63/63, E2E 2/2 — `feat/sentinel-slice2`)
- **브랜치**: `feat/sentinel-slice2`
- **대상 범위**: `mail.analyze`를 "매일 자동으로 유용한 알림을 주는 도구"로 실사용화
  — ① 크로스-런 발신자 이력(진짜 신규 발신자) ② 스케줄 자동 실행 ③ Telegram 알림

---

## 1. 개요 (What & Why)

슬라이스 1은 확장 심 + 첫 기능 `mail.analyze`(수동 1회 실행)를 완성했다. 그러나 "개인이 매일 쓰는
서비스"라는 목표 대비 실사용 가치가 제한적이었다: 수동 실행, 크로스-런 상태 없음, 알림 없음.

슬라이스 2는 이 격차를 메운다:
1. **크로스-런 발신자 이력** — 이전 실행에서 본 발신자를 영속하여 `newSenders`가 **진짜 첫 등장** 발신자가 되게 한다(슬라이스 1은 분석 창 내 distinct 발신자였음).
2. **스케줄 자동 실행** — `SchedulerWorker`(슬라이스 1에서 구현되었으나 스케줄 미등록)를 `appsettings`의 cron 스케줄로 구동해 `mail.analyze`를 자동 실행한다.
3. **Telegram 알림** — 새 `INotifier` 확장 심 + `TelegramNotifier`로 리포트 다이제스트를 휴대폰에 푸시한다. 트리거는 config로 전환(항상 vs 신규 발신자 등장 시).

### 비목표 (Non-goals)
- Discord/이메일 등 다른 알림 채널(→ `INotifier` 심으로 이후 추가 가능; 슬라이스 2는 Telegram 하나).
- WPF 데스크톱, LLM 분류, 동적 플러그인 로딩(→ 이후 슬라이스).
- 알림 채널의 인바운드(양방향) 상호작용 — 슬라이스 2는 아웃바운드 푸시만.
- REST/MCP 인증(별도 하드닝 슬라이스).

---

## 2. 아키텍처 결정

### 2.1 알림 트리거·배선: **접근법 A — capability 파라미터 방식** 채택
- `INotifier`를 공용 심(Abstractions)으로 두고, `mail.analyze`에 `notify`(bool) 입력 파라미터를 추가.
- 스케줄 잡은 `notify:true`로 실행, 수동/REST/MCP 실행은 기본 `notify:false` → **알림 안 감**(스팸 방지).
- 리포트 생성 직후, `notify==true`이고 트리거 조건(config `NotificationTrigger`) 충족 시 다이제스트를 `INotifier.SendAsync`로 전송.
- 대안 B(잡 완료 구독), C(별도 notify capability/파이프라인)는 이동부품 증가·과설계로 보류. A는 기존 구조 최소 확장으로 목표를 정확히 달성한다.

### 2.2 모듈 격리 유지
- 확장 심 `INotifier`, `ISenderHistoryStore`는 **`Sentinel.Abstractions`** 에 둔다 → 메일 모듈이 EF/HTTP에 결합되지 않음(슬라이스 1의 `IReportStore` 패턴과 동일).
- Telegram 구현(HTTP)은 새 모듈 `Sentinel.Modules.Notifications`(Abstractions만 의존).
- 발신자 이력 저장은 `Sentinel.Infrastructure`(EF).

### 2.3 새 프로젝트 구조 (추가/변경)

| 프로젝트 | 변경 | 의존성 |
|---|---|---|
| `Sentinel.Abstractions` | +`INotifier`, `NotificationMessage`, `ISenderHistoryStore` | 없음 |
| `Sentinel.Modules.Notifications` (신규) | `TelegramNotifier : INotifier`, `TelegramOptions`, `AddNotifications` DI 확장 | Abstractions |
| `Sentinel.Infrastructure` | +`SeenSender` 엔티티, `EfSenderHistoryStore`, `AddSenderHistory` 마이그레이션, DbContext에 `DbSet<SeenSender>` | Core |
| `Sentinel.Modules.Mail` | +`MailDigest`(순수), `NotificationTrigger` 옵션, `MailAnalyzeCapability` 확장(`notify`·이력·알림) | Abstractions |
| `Sentinel.Host` | DI 배선(notifier/history), `Schedules` config 바인딩, appsettings | 전 계층 |
| `Sentinel.Tests` | 신규 단위/통합 테스트 | 대상 |

---

## 3. 확장 심 계약 (`Sentinel.Abstractions`)

```csharp
// 알림 채널 심
public sealed record NotificationMessage(string Text);   // 평문(아래 §7 참조)

public interface INotifier
{
    Task SendAsync(NotificationMessage message, CancellationToken ct = default);
}

// 발신자 이력 심 (모듈이 EF 미의존)
public interface ISenderHistoryStore
{
    Task<IReadOnlyCollection<string>> GetKnownAsync(CancellationToken ct = default);
    Task RecordAsync(IEnumerable<string> addresses, DateTimeOffset now, CancellationToken ct = default);
}
```

---

## 4. 발신자 이력 (`Sentinel.Infrastructure`)

```csharp
public sealed class SeenSender
{
    public string Address { get; set; } = "";      // PK, 소문자 정규화
    public DateTimeOffset FirstSeenAt { get; set; }
}
```
- `SentinelDbContext`에 `DbSet<SeenSender> SeenSenders`, 키 `Address`.
- `EfSenderHistoryStore(IDbContextFactory<SentinelDbContext>) : ISenderHistoryStore` — 팩토리 기반 싱글턴(captive-dependency 회피, 슬라이스 1 패턴).
  - `GetKnownAsync` → 모든 `Address`(소문자).
  - `RecordAsync(addresses, now)` → 각 주소를 소문자 정규화, **이미 존재하면 무시**(first-seen 보존), 신규만 `FirstSeenAt=now`로 삽입.
- 마이그레이션 `AddSenderHistory` (SeenSenders 테이블).
- **정규화 계약**: 주소는 소문자로 저장/조회. `MailAnalyzer`의 `knownSenders` 비교는 `OrdinalIgnoreCase`이므로 정합.

---

## 5. Telegram 알림 (`Sentinel.Modules.Notifications`)

```csharp
public sealed class TelegramOptions
{
    public const string SectionName = "Telegram";
    public string BotToken { get; set; } = "";   // secrets
    public string ChatId  { get; set; } = "";   // secrets
}

public sealed class TelegramNotifier(HttpClient http, IOptions<TelegramOptions> opts,
                                      ILogger<TelegramNotifier> logger) : INotifier
{
    public async Task SendAsync(NotificationMessage message, CancellationToken ct = default)
    {
        // 미설정 → 경고 후 no-op (앱은 정상 동작)
        if (BotToken/ChatId 비어있음) { logger.LogWarning(...); return; }
        var url = $"https://api.telegram.org/bot{BotToken}/sendMessage";
        var payload = new { chat_id = ChatId, text = message.Text };  // parse_mode 없음(평문)
        var resp = await http.PostAsJsonAsync(url, payload, ct);
        resp.EnsureSuccessStatusCode();   // 실패 시 예외 → 호출측(capability)이 best-effort로 처리
    }
}
```
- DI: `AddNotifications(config)` — `Configure<TelegramOptions>(config.GetSection("Telegram"))` + `AddHttpClient<INotifier, TelegramNotifier>()`.
- **계약**: 미설정은 no-op(정상), 실제 전송 실패는 예외로 전달 → capability가 best-effort로 감싼다(§6).

---

## 6. 메일 capability 확장 (`Sentinel.Modules.Mail`)

### 6.1 옵션
```csharp
public enum NotificationTrigger { Always, OnNewSenders }
// MailModuleOptions += :
public NotificationTrigger NotificationTrigger { get; set; } = NotificationTrigger.Always;
```

### 6.2 다이제스트 포맷터(순수 함수)
```csharp
public static class MailDigest
{
    // 평문 다이제스트: 기간, 총량, 상위 발신자/도메인(소수), 신규 발신자 강조, 카테고리 분포
    public static string Format(MailReport report, DateTimeOffset since, DateTimeOffset until);
}
```
- **평문**(Telegram `parse_mode` 미사용): 신뢰 불가한 제목/주소가 Markdown 파싱을 깨거나 주입하는 것을 원천 차단(슬라이스 1의 SVG HtmlEncode 교훈과 동일한 안전 설계).

### 6.3 `MailAnalyzeCapability.ExecuteAsync` 흐름
1. `ctx.Services`에서 `ISenderHistoryStore` 조회(있으면) → `known = GetKnownAsync()`.
2. `MailAnalyzer.Analyze(headers, topN, knownSenders: known, rules)` → `newSenders` = 진짜 첫 등장.
3. 리포트 payload 직렬화 + `IReportStore.SaveAsync`(슬라이스 1 계약 유지: 최상위 camelCase / 중첩 PascalCase).
4. 이력 기록: `history.RecordAsync(distinct 발신자 주소, now)` — **try/catch 로그**(실패해도 리포트 유지).
5. `notify = input.notify ?? false`. `notify==true`이고
   `trigger==Always || (trigger==OnNewSenders && report.NewSenders.Count>0)` 이면 →
   `notifier = ctx.Services.GetService<INotifier>()`; `notifier!=null`이면
   `try { await notifier.SendAsync(new(MailDigest.Format(...)), ct); } catch { 경고 로그 }` (best-effort).
6. `CapabilityResult.Ok(payload, reportId)` 반환.

- 입력 스키마에 `notify`(boolean, 기본 false) 추가.
- 수동/REST/MCP 실행은 `notify` 미지정 → 알림 없음.

---

## 7. 스케줄 배선 (`Sentinel.Host`)

- 현재 `AddSingleton<IReadOnlyList<ScheduledJob>>(_ => Array.Empty<ScheduledJob>())` →
  `appsettings`의 `Schedules` 바인딩으로 교체.
- config 형태 (Input은 JSON **문자열**로 — config에서 JsonElement 직접 바인딩이 번거로워 파싱 방식 채택):
  ```jsonc
  "Schedules": [
    { "CapabilityId": "mail.analyze", "Cron": "0 8 * * *", "Input": "{\"topN\":20,\"notify\":true}" }
  ]
  ```
- 바인딩: `List<ScheduleConfig{ CapabilityId, Cron, Input }>` → 각 항목을 `new ScheduledJob(CapabilityId, Cron, JsonDocument.Parse(Input).RootElement.Clone())`로 변환해 `IReadOnlyList<ScheduledJob>` 등록.
- **기본 appsettings의 `Schedules`는 빈 목록**(미설정 IMAP으로 매일 실패하는 잡 방지). 위 예시는 README/주석으로 문서화. 스케줄 바인딩 동작은 테스트로 검증.

---

## 8. DI 배선 (`Sentinel.Host`)

`AddSentinelPlatform`에 추가:
- `services.AddSingleton<ISenderHistoryStore, EfSenderHistoryStore>();`
- `services.AddNotifications(config);` (Telegram 옵션 + `AddHttpClient<INotifier, TelegramNotifier>()`)
- `Schedules` 바인딩(§7) — 기존 빈 등록 대체.
- `MailModuleOptions.NotificationTrigger`는 기존 `MailModule` 섹션 바인딩으로 자동 반영.

---

## 9. 설정 · 보안

- `Telegram:BotToken`/`Telegram:ChatId` → **user-secrets**(appsettings 금지). 미설정 시 no-op(경고).
- `MailModule:NotificationTrigger`(기본 `Always`), `Schedules`(기본 빈 목록) → appsettings.
- 다이제스트는 평문 → 알림 채널 주입/파싱오류 없음.
- IMAP 자격증명은 슬라이스 1과 동일(user-secrets). 스케줄 자동 실행은 IMAP+Telegram 설정 후 실제 동작.

---

## 10. 오류 처리 (best-effort 알림)

- **Telegram 전송 실패**(네트워크/HTTP 오류) → capability가 catch+경고 로그, run은 **Succeeded**(리포트 이미 저장). 알림은 부가 기능.
- **이력 기록 실패** → catch+로그, 리포트 유지.
- **Telegram 미설정** → notifier가 no-op(경고). 앱 정상.
- 스케줄 잡 실행 실패(IMAP 미설정 등)는 슬라이스 1의 워커 오류 격리로 `Failed` 기록, 루프 유지.

---

## 11. 테스트 전략 (TDD + 통합)

**단위**
- `EfSenderHistoryStore`: 신규 삽입 · 중복 주소 무시(first-seen 보존) · `GetKnownAsync` 소문자 반환 · 재기록 시 FirstSeenAt 불변.
- `MailDigest.Format`: 주어진 `MailReport` → 기간·총량·상위 발신자/도메인·**신규 발신자 강조**·카테고리 포함(평문 검증).
- `MailAnalyzeCapability`(가짜 `ISenderHistoryStore`+가짜 `INotifier`):
  - 이력 반영 → `newSenders`가 이력에 없는 주소만.
  - `notify:false` → notifier 미호출.
  - `notify:true`+`Always` → 호출. `notify:true`+`OnNewSenders`+신규 없음 → 미호출. `+신규 있음` → 호출.
  - 실행 후 발신자들이 이력에 기록됨.
  - notifier가 예외를 던져도 run은 성공(best-effort).
- `TelegramNotifier`(가짜 `HttpMessageHandler`): 올바른 URL(`/bot{token}/sendMessage`)·본문(`chat_id`,`text`) POST; 미설정 → no-op; 비-200 → 예외.
- 스케줄 config 바인딩: `Schedules` config → `ScheduledJob` 목록(Cron/Input 파싱).

**통합** (`WebApplicationFactory`)
- `POST /api/capabilities/mail.analyze/run` `{topN,notify:true}` + 가짜 IMAP + 가짜 `INotifier`(기록) + 임시 SQLite(실 `EfSenderHistoryStore`):
  - 1회차: `newSenders`에 발신자 등장, notifier 1회 수신, 이력 기록됨.
  - **2회차 실행(같은 발신자): `newSenders` 비어감**(핵심 크로스-런 회귀), 트리거가 `OnNewSenders`면 notifier 미호출.

---

## 12. 데이터 흐름 (스케줄 자동 실행)

```
SchedulerWorker (cron 08:00, config)
   └─ enqueue mail.analyze {topN, notify:true}
        └─ JobWorker → MailAnalyzeCapability.ExecuteAsync
             ├─ ISenderHistoryStore.GetKnownAsync
             ├─ IMailSource.FetchHeadersAsync (헤더)
             ├─ MailAnalyzer.Analyze(knownSenders: known)  → newSenders(진짜 신규)
             ├─ IReportStore.SaveAsync (리포트)
             ├─ ISenderHistoryStore.RecordAsync (신규 발신자 이력)
             └─ if notify && trigger 충족: MailDigest.Format → INotifier.SendAsync (Telegram)
        └─ JobRun Succeeded → 대시보드 갱신
```

---

## 13. 이후 슬라이스 (참고)

- 알림 채널 추가(Discord/이메일 — 동일 `INotifier` 심), 알림에 리포트 링크(대시보드 URL) 포함.
- 인증(REST/MCP), WPF 데스크톱, LLM 분류, 동적 플러그인 로딩 등(슬라이스 1 백로그).
