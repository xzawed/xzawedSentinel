# Sentinel — 슬라이스 4 설계 문서 (REST/MCP 인증, P1-1)

- **작성일**: 2026-07-11
- **상태**: 구현 완료 (2026-07-11, PR #4 — 빌드 0/0, 단위/통합 96/96)
- **브랜치**: `feat/sentinel-slice4`
- **대상 범위**: 현재 미인증인 `/api/*`(REST)·`/mcp`(MCP) 표면에 **옵트인 API-키 인증** 추가 — 외부 노출 전 하드닝(P1-1)

---

## 1. 개요 (What & Why)

슬라이스 1~3까지 `/api/*`(REST)와 `/mcp`(MCP) 엔드포인트는 **인증/인가가 전혀 없다**. CLAUDE.md도
"localhost/1인 전용 — 비-localhost 노출 전 authN/authZ 추가"라고 명시한다. 슬라이스 4는 그 하드닝을
수행한다: 설정된 **정적 API 키**(Bearer 토큰)를 요구하는 경량 미들웨어를 추가해, 프로그램적으로
호출되는 표면(`/api`·`/mcp`)을 보호한다.

**옵트인 모델**: `Auth:ApiKey`(user-secrets)가 **설정되면** 인증이 켜지고, **미설정이면** 지금처럼
개방(localhost 신뢰)된다. 이로써 로컬 무설정 개발 경험과 기존 79개 단위/통합 테스트 + 2개 E2E가
**무수정으로** 그대로 통과하며, 사용자가 키를 설정하는 순간 보호가 활성화된다. 인증이 꺼진 상태는
기동 시 경고 로그로 알린다.

### 비목표 (Non-goals)
- **대시보드(`/`) 로그인·쿠키 인증** — Blazor Server 대화형 표면은 별도의 무거운 작업(로그인 페이지/쿠키).
  실제 비-localhost 노출 시 후속 슬라이스로. (본 슬라이스는 프로그램적 표면만.)
- 다중 키 / 역할(role) / 사용자 DB / OAuth / OIDC.
- `/health`(라이브니스) 보호.
- fail-closed(항상 필수) 모드 — 사용자가 옵트인(fail-open) 선택.

---

## 2. 아키텍처 결정

### 2.1 접근법: **A — 경량 API-키 미들웨어** 채택
- `Auth:ApiKey`를 읽어 `/api`·`/mcp` **경로 프리픽스**의 요청에만 `Authorization: Bearer <key>`를 검사하는
  단일 미들웨어. 키 미설정 시 no-op(개방). 상수시간 비교로 타이밍 공격 회피.
- 프레임워크 인증 스택(`AuthenticationHandler` + `RequireAuthorization`) 불필요 — 옵트인(조건부 활성화)이
  경로 프리픽스 미들웨어로 가장 단순하며, `/mcp`(일반 minimal-API 엔드포인트 그룹이 아니라 엔드포인트
  필터를 붙이기 까다로운 표면)도 경로만으로 그대로 커버된다.
- 대안 B(프레임워크 AuthN/AuthZ): 더 idiomatic하고 다중키/역할 확장에 유리하나, 옵트인 조건부 활성화가
  어색하고 `/mcp` 통합이 까다로워 이 규모엔 과함(YAGNI). 대안 C(리버스 프록시/외부): 앱 내 처리 원함 → 반려.
- **신규 NuGet 패키지 없음** — 순수 ASP.NET Core 미들웨어 + `System.Security.Cryptography.CryptographicOperations`(BCL).

### 2.2 프로젝트 변경 (기존 구조 최소 확장)

| 프로젝트 | 변경 | 비고 |
|---|---|---|
| `Sentinel.Host` | +`AuthOptions`, +`ApiKeyAuthMiddleware`(+`UseSentinelApiKeyAuth` 확장), `Program.cs` 배선 | 컴포지션/파이프라인 경계 |
| `Sentinel.Tests` | 신규 통합 테스트(`AuthFactory` + `AuthTests`) | |

---

## 3. 컴포넌트

### 3.1 `AuthOptions`
```csharp
namespace Sentinel.Host.Composition;

public sealed class AuthOptions
{
    public const string SectionName = "Auth";
    public string? ApiKey { get; set; }   // user-secrets 전용, appsettings 금지
}
```
- `AddSentinelPlatform`(또는 Program.cs)에서 `config.GetSection("Auth")` 바인딩. 값이 비면 인증 OFF.

### 3.2 `ApiKeyAuthMiddleware`
경로 프리픽스 `/api`·`/mcp` 요청에만 Bearer 키를 강제:
```csharp
public sealed class ApiKeyAuthMiddleware
{
    private readonly RequestDelegate _next;
    private readonly byte[]? _keyBytes;   // null이면 인증 OFF

    public ApiKeyAuthMiddleware(RequestDelegate next, IOptions<AuthOptions> options, ILogger<ApiKeyAuthMiddleware> logger)
    {
        _next = next;
        var key = options.Value.ApiKey;
        if (string.IsNullOrWhiteSpace(key))
        {
            _keyBytes = null;
            logger.LogWarning(
                "API auth disabled — /api and /mcp are unauthenticated. Set Auth:ApiKey (user-secrets) to enable.");
        }
        else _keyBytes = Encoding.UTF8.GetBytes(key);
    }

    public async Task InvokeAsync(HttpContext ctx)
    {
        if (_keyBytes is not null && IsProtected(ctx.Request.Path) && !IsAuthorized(ctx.Request))
        {
            ctx.Response.StatusCode = StatusCodes.Status401Unauthorized;
            ctx.Response.Headers.WWWAuthenticate = "Bearer";
            await ctx.Response.WriteAsJsonAsync(new { error = "unauthorized" });
            return;
        }
        await _next(ctx);
    }

    private static bool IsProtected(PathString path) =>
        path.StartsWithSegments("/api") || path.StartsWithSegments("/mcp");

    private bool IsAuthorized(HttpRequest req)
    {
        var header = req.Headers.Authorization.ToString();
        const string prefix = "Bearer ";
        if (!header.StartsWith(prefix, StringComparison.Ordinal)) return false;
        var presented = Encoding.UTF8.GetBytes(header[prefix.Length..].Trim());
        return CryptographicOperations.FixedTimeEquals(presented, _keyBytes!);
    }
}
```
- **미들웨어는 싱글턴 인스턴스**(ASP.NET Core 미들웨어 클래스는 앱 수명당 1회 생성) → 키/경고 계산은 1회.
  `FixedTimeEquals`는 길이가 다르면 즉시 false지만 상수시간 비교 자체는 동일 길이 기준 — 여기서는 타이밍
  누출 위험이 실질적으로 없다(개인 도구, 단일 키).
- `StartsWithSegments`는 `/api`와 `/apix`를 구분(세그먼트 경계) → 오보호 없음.

### 3.3 배선 (`Program.cs`)
```csharp
var app = builder.Build();

app.MapGet("/health", () => Results.Ok(new { status = "ok" }));
app.UseMiddleware<ApiKeyAuthMiddleware>();   // 라우팅 이후·엔드포인트 실행 이전
app.MapSentinelApi();
app.MapMcp("/mcp");
...
```
- `/health` 매핑은 미들웨어 앞이 아니라 **경로 기반 통과**로 비보호(미들웨어가 `/api`·`/mcp`만 검사).
  순서상 `UseMiddleware`는 엔드포인트 매핑 전에 등록하면 모든 엔드포인트에 적용되지만, `IsProtected`가
  경로를 걸러 실제 강제는 `/api`·`/mcp`에만 발생.
- `AuthOptions` 바인딩은 `AddSentinelPlatform`에 추가(`services.Configure<AuthOptions>(config.GetSection("Auth"))`).

---

## 4. 데이터 흐름

```
요청
 → ApiKeyAuthMiddleware
     ├─ 키 미설정(OFF) → 통과
     ├─ 경로 ∉ {/api,/mcp} → 통과 (/, /health, 정적, _framework)
     ├─ 경로 ∈ {/api,/mcp} && Bearer 일치 → 통과
     └─ 경로 ∈ {/api,/mcp} && (헤더 없음|불일치) → 401 {"error":"unauthorized"} + WWW-Authenticate: Bearer
 → 기존 엔드포인트(REST/MCP)
```

---

## 5. 오류 처리

- 미인증 → `401` + JSON `{ "error": "unauthorized" }` + `WWW-Authenticate: Bearer`.
- 키 검증은 예외 없이 boolean(`FixedTimeEquals`). 헤더 파싱 실패도 false로 귀결.
- 인증 OFF(키 미설정) → 기동 시 `LogWarning` 1회로 관측성 확보.
- 비밀은 절대 로그에 남기지 않음(키 값·프리젠트 값 로깅 금지). 401 응답 본문에도 키 미포함.

---

## 6. 테스트 전략 (TDD)

**통합** (`WebApplicationFactory<Program>` + in-memory config 주입, 기존 통합 테스트 패턴 재사용):
신규 `AuthFactory`(= `SentinelWebFactory`류에 `Auth:ApiKey` 주입 + fake `IMailSource` + 임시 SQLite):
- 인증 ON:
  - `GET /api/capabilities` — 헤더 없음 → **401**, `Authorization: Bearer wrong` → **401**,
    `Authorization: Bearer <key>` → **200**.
  - `GET /mcp`(또는 MCP initialize) — 헤더 없음 → **401**.
  - `GET /health` — 헤더 없이 **200**(비보호 확인). `GET /`(대시보드) — **200**.
- 인증 OFF(키 미설정 = 기존 `SentinelWebFactory`):
  - `GET /api/capabilities` — 헤더 없이 **200** (기존 79테스트/E2E 무수정 통과 회귀 보장).

**단위(선택)**: 미들웨어 경로/헤더 매트릭스(`IsProtected`, Bearer 파싱, FixedTimeEquals 경계)를 `DefaultHttpContext`로.

**회귀 안전**: 기존 `RestFlowTests`/`CrossRunNotifyTests`/E2E는 키를 주입하지 않으므로 인증 OFF 경로로 그대로 통과.

---

## 7. 범위 (YAGNI)

- **포함**: `AuthOptions`, `ApiKeyAuthMiddleware`(+확장), Program/DI 배선, 위 테스트, 문서 갱신.
- **미포함(백로그/후속)**: 대시보드 로그인·쿠키 인증, 다중 키/역할, OAuth/OIDC, `/health` 보호,
  fail-closed 모드, 키 로테이션 UI.

---

## 8. 문서 (구현 후 T5에서)

- **CLAUDE.md**: "미인증 표면(localhost only)" gotcha → "**옵트인 API-키 인증**"으로 갱신
  (설정 시 `/api`·`/mcp` Bearer 필수, 미설정 시 개방 + 기동 경고, 대시보드/health 비보호).
- **README**: Setup에 `dotnet user-secrets set "Auth:ApiKey" "<랜덤 키>"` 추가, 호출 예시에
  `Authorization: Bearer <key>` 헤더 추가, MCP 클라이언트에 헤더 전달법.
- **BACKLOG**: P1-1 완료 처리(✅ 슬라이스 4). 요약의 "다음 1순위" 갱신.
- **스펙/PROGRESS**: 슬라이스 4 상태 → 구현 완료, PROGRESS에 슬라이스 4 섹션.

---

## 9. 이후 (참고)

- 실제 비-localhost 노출 시 **대시보드 인증**(쿠키/로그인)이 다음 하드닝 후보.
- 이후 P1: 발신자 이력 성장 제한(P1-3), JobRun 정렬 컬럼(P1-4). 그 뒤 P2(데스크톱/채널/새 기능).
