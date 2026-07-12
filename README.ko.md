# Sentinel

[English](README.md) · **한국어**

Sentinel은 **.NET 10** 기반으로 만든 개인용 확장형 자동화 플랫폼입니다. 일회성 스크립트 대신,
각각의 자동화 단위("기능", capability)가 하나의 확장 지점에 꽂히면 곧바로 다섯 가지 클라이언트
인터페이스에서 사용할 수 있습니다 — **웹 대시보드**, **REST API**, AI 에이전트가 호출할 수 있는
**MCP 서버**, **CLI**, 그리고 **데스크톱 GUI**입니다.

> **🚀 처음이신가요?** 비개발자도 단계별 **[비개발자용 시작 가이드](docs/시작하기.md)**(한국어)를
> 따라가면 설치부터 첫 실행까지 약 5분이면 끝낼 수 있습니다.

## 주요 기능

- **확장 지점(Extension seam)** — `ICapability`를 구현하고 한 번만 등록하면 대시보드, REST API,
  MCP 서버에 자동으로 나타납니다. 인터페이스마다 따로 연결할 필요가 없습니다.
- **`mail.analyze`** — IMAP 메일함 헤더 분석(본문은 절대 읽지 않음): 상위 발신자/도메인, 진짜로
  처음 본 신규 발신자(실행 간 이력 유지), 제목 키워드, 그리고 규칙 기반 + 선택적 **LLM** 분류.
  수동 실행 또는 cron 스케줄로 동작합니다.
- **`files.report`** — **읽기 전용** 디렉터리 리포트(파일 수, 크기, 확장자별 분류, 최대/최신/최오래된
  파일). 메일 모듈과 코드를 전혀 공유하지 않는 별도 모듈로, 여러 도메인에 걸쳐 확장 지점이
  동작함을 증명합니다. 선택적 `FilesModule:Root` 경로 샌드박스 지원.
- **알림(Notifications)** — 스케줄 실행 시 평문 다이제스트를 **Telegram, Discord, 이메일, Slack**으로
  팬아웃합니다(원하는 만큼만; 설정하지 않은 채널은 no-op).
- **동적 플러그인(Dynamic plugins)** — 외부 `*.dll`을 `plugins/`에 넣기만 하면 호스트를 다시
  컴파일하지 않고도 시작 시 해당 기능이 로드됩니다(opt-in, fail-soft, 완전 신뢰).
- **선택적 인증(Opt-in auth)** — `/api` · `/mcp`용 API 키 Bearer 인증, 대시보드용 쿠키 로그인.
  설정하지 않으면 로컬호스트에서 개방 상태입니다.
- **풍부한 대시보드** — 인터랙티브 ApexCharts 리포트 차트(로컬 번들, CDN 없음), 실시간 작업 상태.
- **데스크톱 GUI (Avalonia, MVP)** — 스키마 기반 기능 입력 폼을 갖춘 크로스 플랫폼 데스크톱 앱으로,
  CLI와 동일한 REST 클라이언트 코어 위에 만들어졌습니다.

## 목차

- [요구 사항](#요구-사항)
- [빠른 시작](#빠른-시작)
- [설정과 시크릿](#설정과-시크릿) — [IMAP](#imap-mailanalyze) · [알림](#알림-채널) · [LLM](#llm-분류-선택) · [인증](#인증-선택)
- [클라이언트 인터페이스](#클라이언트-인터페이스) — [대시보드](#대시보드) · [REST](#rest-api) · [MCP](#mcp) · [CLI](#cli-클라이언트) · [데스크톱 GUI](#데스크톱-gui-avalonia)
- [스케줄링](#스케줄링)
- [새 기능 추가하기](#새-기능-추가하기) · [플러그인](#플러그인-외부-dll로-기능-동적-추가)
- [테스트](#테스트) · [프로젝트 구조](#프로젝트-구조)

## 요구 사항

- **.NET 10 SDK** (필수)
- 활성화하는 연동에 따라 선택: **IMAP** 계정/앱 비밀번호(`mail.analyze`), 다이제스트를 위한
  **Telegram / Discord / 이메일 / Slack** 채널, **Anthropic** API 키(LLM 분류), Playwright를 통한
  **Chromium** 설치(E2E 테스트 전용 — [테스트](#테스트) 참고)

모든 선택 연동은 **opt-in**입니다 — 아무것도 설정하지 않아도 Sentinel은 빌드되고 실행됩니다.

## 빠른 시작

**Windows, 타이핑 없이:** 프로젝트 폴더에서 **`Start-Sentinel.bat`**을 더블클릭하세요 — 호스트를
시작하고 브라우저에서 대시보드를 자동으로 엽니다. (데스크톱 앱: **`Start-Desktop.bat`**.)
비개발자용 안내는 **[docs/시작하기.md](docs/시작하기.md)**(한국어)에 있습니다.

**터미널에서:**

```bash
dotnet run --project src/Sentinel.Host      # build + run the host
```

호스트는 `http://localhost:5034`에서 시작합니다(`src/Sentinel.Host/Properties/launchSettings.json`
참고). 시작 시 `%LocalAppData%\xzawedSentinel\sentinel.db`에 있는 SQLite 데이터베이스에 대기 중인
EF Core 마이그레이션을 적용한 뒤, 작업 워커와 스케줄러를 시작합니다. 대시보드는 `/`에서 확인하세요.

## 설정과 시크릿

**시크릿은 절대 `appsettings.json`에 넣지 마세요.** 개발 중에는 .NET user-secrets를 사용하고(실제
운영에는 DPAPI / Windows 자격 증명 관리자 사용). 한 번만 초기화하면 됩니다:

```bash
dotnet user-secrets init --project src/Sentinel.Host
```

시크릿이 아닌 설정(메일 기본값, 키워드→분류 규칙, 알림 트리거, LLM 모델, 플러그인 디렉터리, 스케줄)은
`src/Sentinel.Host/appsettings.json`에 있습니다.

### IMAP (`mail.analyze`)

```bash
dotnet user-secrets set "Imap:Host" "imap.example.com" --project src/Sentinel.Host
dotnet user-secrets set "Imap:Port" "993" --project src/Sentinel.Host
dotnet user-secrets set "Imap:User" "you@example.com" --project src/Sentinel.Host
dotnet user-secrets set "Imap:Password" "your-app-password" --project src/Sentinel.Host
```

폴더 기본값은 `INBOX`입니다(`Imap:Folder`로 재정의).

### 알림 채널

`notify:true`로 실행되는 스케줄 `mail.analyze`는 다이제스트를 설정된 모든 채널로 **팬아웃**합니다 —
원하는 만큼만 설정하세요. 각 채널은 시크릿이 없으면 **조용히 no-op**이 되며, 한 채널이 실패해도
다른 채널이나 작업을 막지 않습니다. 사용하려는 채널의 시크릿을 설정하세요:

| 채널 | user-secrets 키 | 얻는 방법 |
|---|---|---|
| **Telegram** | `Telegram:BotToken`, `Telegram:ChatId` | [@BotFather](https://t.me/BotFather)에게 메시지 → `/newbot`으로 토큰 발급; 봇에게 한 번 메시지를 보낸 뒤 `https://api.telegram.org/bot<token>/getUpdates`에서 `message.chat.id` 확인 |
| **Discord** | `Discord:WebhookUrl` | 서버 설정 → 연동(Integrations) → 웹후크 → 새 웹후크 → URL 복사 |
| **이메일 (SMTP)** | `Email:SmtpHost`, `SmtpPort`, `SmtpUser`, `SmtpPassword`, `From`, `To` | 사용 중인 메일 서비스의 SMTP 자격 증명 |
| **Slack** | `Slack:WebhookUrl` | Slack 앱 → Incoming Webhooks → Add New Webhook to Workspace → URL 복사 |

```bash
# example: Slack
dotnet user-secrets set "Slack:WebhookUrl" "https://hooks.slack.com/services/T…/B…/…" --project src/Sentinel.Host
```

다이제스트는 평문이며, 각 채널은 신뢰할 수 없는 메일 제목의 마크업을 자신의 형식에 맞게
무력화합니다(Slack/Discord 이스케이프, HTML 없음). 트리거와 리포트 링크 옵션은
[스케줄링](#스케줄링)을 참고하세요.

### LLM 분류 (선택)

`mail.analyze`는 이번 실행의 제목들을 Anthropic Messages API로 분류하여, 규칙 기반 `categories`와
**함께** **LLM 기반** `aiCategories`를 리포트에 추가할 수 있습니다. Opt-in이며 — 키가 없으면
`aiCategories`는 없고 동작도 그대로입니다:

```bash
dotnet user-secrets set "Llm:ApiKey" "sk-ant-..." --project src/Sentinel.Host
```

키는 `x-api-key` 헤더로 전송됩니다(URL에는 절대 들어가지 않으므로 로그에도 남지 않음). `Model` /
`BaseUrl` / `MaxSubjects` / `MaxTokens` / `Categories`는 `appsettings.json`의 `Llm` 아래에 시크릿이
아닌 기본값으로 있습니다. 분류는 **best-effort**이며(실패 시 `aiCategories`는 생략되고 작업은
성공함), 메일 제목은 신뢰할 수 없으므로 — LLM 출력은 후보 집합과 대조해 검증합니다(집합 밖 →
`기타`, "기타" 버킷; 개수 불일치 → 생략). 따라서 프롬프트 인젝션이 성공해도 잘못 분류하는 정도가
최악이며, 코드 실행이나 데이터 유출은 일어날 수 없습니다.

### 인증 (선택)

서로 독립적인 두 개의 opt-in 시크릿입니다. 호스트를 로컬호스트가 아닌 인터페이스에 바인딩하기 전에
**둘 다** 설정하세요. 설정하지 않으면 해당 인터페이스는 개방 상태(로컬호스트 신뢰)이며 호스트가
시작 경고를 남깁니다. `/health`는 항상 개방되어 있습니다.

```bash
# machine clients: /api/* and /mcp require Authorization: Bearer <key>
dotnet user-secrets set "Auth:ApiKey" "$(openssl rand -hex 32)" --project src/Sentinel.Host

# humans: the dashboard (/, /jobs, /report/{id}) requires a cookie login (redirects to /login)
dotnet user-secrets set "Auth:DashboardPassword" "your-dashboard-password" --project src/Sentinel.Host
```

## 클라이언트 인터페이스

### 대시보드

`/`를 열면 등록된 모든 기능이 **Run** 버튼과 함께 표시됩니다. 실행 후 리포트 링크를 따라
`/report/{id}`로 가면 발신자/도메인/분류 막대 차트를 볼 수 있습니다 — **ApexCharts**(인터랙티브,
반응형)로 렌더링되며 `src/Sentinel.Host/wwwroot/js/` 아래에 로컬로 번들되어 있습니다(런타임 CDN
없음, 설정 없음, 시크릿 없음). `/jobs`는 최근 작업 실행과 상태를 실시간으로 보여줍니다(페이지 새로고침
없음).

### REST API

- `GET /api/capabilities` — 기능 목록과 각 입력 JSON 스키마
- `POST /api/capabilities/{id}/run` — 파라미터 JSON 본문으로 실행; 작업이 끝날 때까지 블록하고
  `{ jobRunId, status, reportId, error }`를 반환
- `GET /api/jobs`, `GET /api/jobs/{id}` — 작업 실행 상태
- `GET /api/reports/{id}` — 리포트 페이로드(JSON)

```bash
curl -X POST http://localhost:5034/api/capabilities/mail.analyze/run \
  -H "Content-Type: application/json" -d "{\"topN\": 10}"
# with auth: add  -H "Authorization: Bearer <your-key>"
```

### MCP

MCP 서버가 `/mcp`에 마운트되어 있습니다(Streamable HTTP). 모든 기능은 자신의 id를 이름으로 하는
MCP 도구 하나로 노출되며(예: `mail.analyze`), REST와 동일한 입력 스키마를 사용합니다. 아무 MCP
클라이언트나 `http://localhost:5034/mcp`로 연결하세요(`Auth:ApiKey`가 설정되어 있으면
`Authorization: Bearer <key>`를 함께 보냄).

### CLI 클라이언트

`sentinel-cli`(`src/Sentinel.Cli`)는 실행 중인 호스트를 REST로 제어합니다:

```bash
dotnet run --project src/Sentinel.Cli -- list
dotnet run --project src/Sentinel.Cli -- run mail.analyze --input '{"topN":20}' --report
dotnet run --project src/Sentinel.Cli -- run files.report --input-file input.json
dotnet run --project src/Sentinel.Cli -- report mail-20260712-...
# remote host / API key (or env SENTINEL_HOST / SENTINEL_API_KEY):
dotnet run --project src/Sentinel.Cli -- list --host http://server:5034 --api-key <key>
```

API 키는 `Authorization: Bearer` 헤더로만 전송되며 — 출력되거나 로그에 남지 않습니다. 종료 코드:
`0` 성공, `1` 런타임 실패(실행이 `Succeeded`가 아님, 리포트 404, 네트워크/HTTP 오류), `2` 사용법 오류.

### 데스크톱 GUI (Avalonia)

`Sentinel.Desktop`은 CLI와 동일한 REST 클라이언트 코어(`Sentinel.Client`) 위에 만든 크로스 플랫폼
데스크톱 앱(Avalonia 11.3)입니다:

```bash
dotnet run --project src/Sentinel.Desktop
```

최초 실행 시 `SENTINEL_HOST` / `SENTINEL_API_KEY` 환경 변수로 초기값을 잡고, 화면을 탭
(**실행 / 리포트 / 잡 / 설정**)으로 구성합니다. 기능 목록을 나열하고, **각 기능의 JSON Schema로부터**
입력 폼을 만들며(text/number/boolean 필드, `required` 표시), 실행한 뒤 리포트와 최근 작업을 보여줍니다.

**v1.1(이번 슬라이스) 추가:**

- **인앱 연결 설정** — **설정** 탭에 host URL 입력란과 API 키 입력란 + **연결** 버튼이 있습니다.
  **host는 `%AppData%\Sentinel\settings.json`에 저장**되어 다음 실행에 복원됩니다(저장 후에는
  `SENTINEL_HOST`보다 우선).
- **API 키는 세션 전용** — 마스킹 입력, 메모리에만 보관, `Authorization: Bearer` 헤더로만 전송됩니다.
  **디스크에 저장되거나 로그에 남지 않습니다** — 저장 설정 모델에 키 필드 자체가 없어 구조적으로 강제됩니다.
- **형태별 리포트 뷰** — **리포트** 탭이 페이로드 형태에 따라 렌더링합니다(메일 발신자/도메인/분류/
  AI 분류, 또는 파일 요약 + 표). 대시보드의 `/report/{id}`와 동일한 규칙이며, 알 수 없는 형태는 원시
  JSON으로 폴백합니다. `ReportView.Parse`는 순수 함수로 어떤 입력에도 예외를 던지지 않습니다.

(대시보드의 인터랙티브 ApexCharts 대신 네이티브 표를 씁니다 — 그건 Blazor/JS 전용입니다.)

## 스케줄링

`mail.analyze`는 cron 스케줄로 실행할 수 있고, `notify:true`이면 다이제스트를 푸시합니다.
`appsettings.json`에서 설정하세요:

```jsonc
{
  "MailModule": {
    "NotificationTrigger": "Always",
    "DashboardBaseUrl": "http://localhost:5034"   // optional: adds a 🔗 report link to the digest
  },
  "Schedules": [
    { "CapabilityId": "mail.analyze", "Cron": "0 8 * * *", "Input": "{\"topN\":20,\"notify\":true}" }
  ]
}
```

- **`Schedules`** — `{ CapabilityId, Cron, Input, TimeZone? }`의 목록이며, `Input`은 **JSON 문자열**
  입니다(따옴표가 이스케이프된 점에 유의). `TimeZone`은 선택적 IANA/Windows id(예: `"Asia/Seoul"`)로,
  생략하면 서버 로컬 시간대를 사용하고 인식할 수 없는 id는 경고와 함께 로컬로 폴백합니다. 기본 목록은
  비어 있습니다(자동으로 실행되는 것은 없음). 수동 실행은 절대 `notify:true`를 전달하지 않으므로 알림도
  보내지 않습니다.
- **Fail-soft** — 각 항목은 시작 시 검증됩니다(등록된 CapabilityId, 유효한 Cron, 파싱 가능한 Input).
  유효하지 않은 항목은 경고와 함께 건너뛰고 나머지는 실행됩니다 — 오타 하나가 호스트를 멈추지 않습니다.
- **`NotificationTrigger`** — `"Always"`(기본값)는 매번 보내고, `"OnNewSenders"`는 실행에서 진짜
  신규 발신자를 발견했을 때만 보냅니다.
- **`DashboardBaseUrl`**(시크릿 아님) — 설정하면 다이제스트 끝에
  `🔗 리포트: {DashboardBaseUrl}/report/{reportId}` 링크가 붙습니다.
- 알림과 발신자 이력 기록은 **best-effort**입니다 — 실패해도 로그만 남고 작업은 성공합니다.

## 새 기능 추가하기

1. `Sentinel.Abstractions`를 참조하는 프로젝트에서 `ICapability`를 구현합니다: `SchemaBuilder.Object(...)`로
   만든 `Descriptor`와, `CapabilityResult`를 반환하는 `ExecuteAsync(ctx, input, ct)`.
2. 등록합니다: `services.AddSingleton<ICapability, YourCapability>()`(
   `src/Sentinel.Modules.Mail/MailModuleServiceCollectionExtensions.cs` 또는 `…Files/…Extensions.cs`
   참고). 그리고 그 확장을 `AddSentinelPlatform`
   (`src/Sentinel.Host/Composition/SentinelPlatformExtensions.cs`)에 연결합니다.
3. 끝 — 이제 `GET /api/capabilities`에, MCP 도구로, 그리고 대시보드 카드로 나타납니다. REST, MCP,
   Blazor 코드는 전혀 바꿀 필요가 없습니다.

## 플러그인 (외부 DLL로 기능 동적 추가)

컴파일된 DLL을 호스트 바이너리 옆의 `plugins/` 폴더에 넣기만 하면 **호스트를 다시 컴파일하지 않고도**
기능을 추가할 수 있습니다(`Plugins:Directory`로 설정 가능; 상대 경로는 앱 기준 디렉터리를 기준으로
해석됨). 시작 시 호스트는 이 폴더를 스캔해 각 `*.dll`을 자체 `AssemblyLoadContext`로 로드하고,
리플렉션으로 구체(concrete) `ICapability` 타입을 찾아 등록합니다 — 플러그인 기능은 내장 기능과 똑같이
REST / MCP / 대시보드로 자동 노출됩니다.

> **⚠️ 신뢰 경고 — 플러그인은 완전 신뢰(FULL TRUST)로 실행됩니다.** 플러그인은 호스트의 권한으로
> 임의의 프로세스 내 코드를 실행합니다(표준 VS Code 확장 / MSBuild 작업 모델; 샌드박스가 없습니다).
> **신뢰하는 플러그인만 설치하세요 — 플러그인은 호스트가 할 수 있는 모든 일을 할 수 있습니다.**

플러그인은 `Sentinel.Abstractions`만 참조하는 `net10.0` 클래스 라이브러리입니다. 해당 기능에는
**public 매개변수 없는 생성자**가 필요하며, 서비스는 런타임에 `CapabilityContext.Services`에서
해석합니다.

```csharp
using System.Text.Json;
using Sentinel.Abstractions;

public sealed class HelloCapability : ICapability
{
    public CapabilityDescriptor Descriptor { get; } =
        new("plugin.hello", "Hello", "sample plugin capability.", SchemaBuilder.Object());

    public Task<CapabilityResult> ExecuteAsync(CapabilityContext ctx, JsonElement input, CancellationToken ct)
        => Task.FromResult(CapabilityResult.Ok(
            JsonSerializer.SerializeToElement(new { message = "hello from plugin" })));
}
```

빌드한 뒤 출력 DLL(과 그 자체의 의존성)을 `plugins/`에 복사하고 재시작하세요. 모든 것은 **opt-in이며
fail-soft**입니다: `plugins/` 폴더가 없으면 → 아무것도 로드되지 않고, 잘못된 DLL, 리플렉션 실패,
매개변수 없는 생성자 누락, 또는 내장 기능과 충돌하는 id(내장이 항상 우선)는 로그를 남기고 건너뜁니다 —
호스트는 절대 죽지 않습니다.

## 테스트

```bash
dotnet test tests/Sentinel.Tests               # unit + integration (255 tests)

npx --yes playwright@1.61.0 install chromium    # one-time browser install
dotnet test tests/Sentinel.E2E                 # real-browser dashboard + MCP client E2E (2 tests)
```

## 프로젝트 구조

| 프로젝트 | 역할 |
|---|---|
| `src/Sentinel.Abstractions` | 확장 지점 계약(`ICapability`, `IReportStore`, `INotifier`, `ISenderHistoryStore`, `ILlmClassifier`, `SchemaBuilder`, DTO) — 의존성 없음 |
| `src/Sentinel.Core` | 작업 도메인/오케스트레이션: 큐, 워커, 스케줄러, 기능 레지스트리 |
| `src/Sentinel.Infrastructure` | EF Core + SQLite 영속성 및 마이그레이션(작업 실행, 리포트, 발신자 이력) |
| `src/Sentinel.Modules.Mail` | `mail.analyze` 기능(IMAP → 분석 → 리포트 → 선택적 다이제스트) |
| `src/Sentinel.Modules.Files` | `files.report` 기능(읽기 전용 디렉터리 스캔 → 리포트) |
| `src/Sentinel.Modules.Notifications` | `INotifier` 구현: Telegram, Discord, 이메일(MailKit를 통한 SMTP), Slack |
| `src/Sentinel.Modules.Llm` | `ILlmClassifier`: `AnthropicClassifier`(opt-in, best-effort 제목 분류 → `aiCategories`) |
| `src/Sentinel.Host` | ASP.NET Core 프로세스: REST API, MCP 서버, Blazor Server 대시보드, 플러그인 로더 |
| `src/Sentinel.Client` | CLI와 데스크톱 GUI가 함께 쓰는 공유 REST 클라이언트 코어(`ISentinelClient`/`SentinelClient` + DTO) |
| `src/Sentinel.Cli` | `Sentinel.Client` + 순수 `CliArgs`로 호스트를 REST로 제어하는 독립 콘솔 클라이언트(`sentinel-cli`) |
| `src/Sentinel.Desktop.Core` | 테스트 가능한 데스크톱 GUI 코어(Avalonia 없음): `MainViewModel`, `SchemaForm`, 커맨드 — `ISentinelClient`에만 의존 |
| `src/Sentinel.Desktop` | Avalonia 11.3 데스크톱 앱(MVP) — `Sentinel.Desktop.Core`의 `MainViewModel`에 바인딩된 얇은 XAML 뷰 |
| `tests/Sentinel.Tests` | xUnit 단위 + 통합 테스트(255) |
| `tests/Sentinel.E2E` | Playwright 대시보드 E2E + MCP 클라이언트 E2E(2) |

아키텍처 세부 사항과 개발 시 주의점은 `CLAUDE.md`를, 슬라이스별 설계 문서는 `docs/superpowers/specs/`를
참고하세요.
