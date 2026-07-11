# 슬라이스 4 (P1-1 인증) 구현 계획 — REST/MCP 옵트인 API-키 인증

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** `/api/*`(REST)·`/mcp`(MCP) 표면에 옵트인 정적 API-키(Bearer) 인증을 추가한다 — `Auth:ApiKey` 설정 시 보호, 미설정 시 개방(현행 유지).

**Architecture:** `Sentinel.Host`에 경량 미들웨어 `ApiKeyAuthMiddleware` 1개를 추가한다. 이 미들웨어는 경로 프리픽스 `/api`·`/mcp` 요청에만 `Authorization: Bearer <key>`를 상수시간 비교로 검사하고, 키 미설정 시 no-op(개방)이며 기동 시 경고를 남긴다. 나머지 표면(`/`, `/health`, 정적/Blazor)은 통과.

**Tech Stack:** ASP.NET Core 미들웨어(신규 NuGet 패키지 0), `System.Security.Cryptography.CryptographicOperations.FixedTimeEquals`, `IOptions<AuthOptions>`, xUnit + `WebApplicationFactory<Program>`.

## Global Constraints

- Central Package Management: 어떤 `PackageReference`에도 인라인 `Version=` 금지(NU1008=오류). **신규 패키지 추가 금지**.
- 경고는 오류: `dotnet build Sentinel.slnx -warnaserror`는 0 경고 / 0 오류여야 함.
- .NET 10, Nullable enable, ImplicitUsings enable. `Microsoft.NET.Sdk.Web`의 implicit usings에는 `Microsoft.AspNetCore.Http`, `Microsoft.AspNetCore.Builder`, `Microsoft.Extensions.Logging`, `Microsoft.Extensions.DependencyInjection`이 포함됨(`RequestDelegate`/`HttpContext`/`StatusCodes`/`PathString`/`ILogger<>`/`IServiceCollection`은 별도 using 불필요). `IOptions<>`는 `Microsoft.Extensions.Options`, `FixedTimeEquals`는 `System.Security.Cryptography`, `Encoding`은 `System.Text` using 필요.
- 옵트인 모델: `Auth:ApiKey` 미설정 시 인증 OFF → 기존 79 단위/통합 테스트 + 2 E2E가 **무수정** 통과해야 함(키를 주입하지 않으므로 개방 경로).
- 비밀은 절대 로그·응답 본문에 남기지 않음(키 값 로깅 금지).
- 기존 통합 테스트 팩토리 패턴(`SentinelWebFactory`): `UseEnvironment("Development")`, `RemoveAll<IMailSource>` + fake, `RemoveAll(typeof(IDbContextFactory<SentinelDbContext>))` + `RemoveAll<DbContextOptions<SentinelDbContext>>()` + 임시 SQLite(`;Pooling=False`), `Dispose(disposing)`에서 파일 삭제.

---

## 파일 구조

- `src/Sentinel.Host/Composition/AuthOptions.cs` (신규) — `Auth` 설정 바인딩 옵션.
- `src/Sentinel.Host/Middleware/ApiKeyAuthMiddleware.cs` (신규) — 인증 미들웨어(핵심 로직).
- `src/Sentinel.Host/Composition/SentinelPlatformExtensions.cs` (수정) — `Configure<AuthOptions>` 바인딩.
- `src/Sentinel.Host/Program.cs` (수정) — `UseMiddleware<ApiKeyAuthMiddleware>()` 배선.
- `tests/Sentinel.Tests/Host/ApiKeyAuthMiddlewareTests.cs` (신규) — 미들웨어 단위 테스트.
- `tests/Sentinel.Tests/Integration/AuthFactory.cs` (신규) — 인증 ON 팩토리.
- `tests/Sentinel.Tests/Integration/AuthTests.cs` (신규) — 인증 ON/OFF 통합 테스트.

---

## Task 1: `AuthOptions` + `ApiKeyAuthMiddleware` + 단위 테스트

**Files:**
- Create: `src/Sentinel.Host/Composition/AuthOptions.cs`
- Create: `src/Sentinel.Host/Middleware/ApiKeyAuthMiddleware.cs`
- Test: `tests/Sentinel.Tests/Host/ApiKeyAuthMiddlewareTests.cs`

**Interfaces:**
- Consumes: `IOptions<AuthOptions>`, `RequestDelegate`, `HttpContext`(ASP.NET Core), `CryptographicOperations.FixedTimeEquals`.
- Produces: `AuthOptions { const string SectionName="Auth"; string? ApiKey }`; `ApiKeyAuthMiddleware`(생성자 `(RequestDelegate next, IOptions<AuthOptions> options, ILogger<ApiKeyAuthMiddleware> logger)`, 메서드 `Task InvokeAsync(HttpContext ctx)`). 보호 경로 = `/api`·`/mcp`(세그먼트 경계). 키 미설정 시 통과 + 기동 경고. 설정 시 `/api`·`/mcp`에서 `Authorization: Bearer <key>` 불일치/누락 → 401 + `WWW-Authenticate: Bearer` + `{"error":"unauthorized"}`.

- [ ] **Step 1: 옵션 클래스 작성**

`src/Sentinel.Host/Composition/AuthOptions.cs`:
```csharp
namespace Sentinel.Host.Composition;

/// <summary>API-키 인증 설정. <c>Auth:ApiKey</c>(user-secrets 전용, appsettings 금지)가 비면 인증 OFF.</summary>
public sealed class AuthOptions
{
    public const string SectionName = "Auth";
    public string? ApiKey { get; set; }
}
```

- [ ] **Step 2: 실패 테스트 작성**

`tests/Sentinel.Tests/Host/ApiKeyAuthMiddlewareTests.cs`:
```csharp
using System.Text;
using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.Logging.Abstractions;
using Microsoft.Extensions.Options;
using Sentinel.Host.Composition;
using Sentinel.Host.Middleware;
using Xunit;

namespace Sentinel.Tests.Host;

public class ApiKeyAuthMiddlewareTests
{
    private static (ApiKeyAuthMiddleware mw, Func<bool> nextCalled) Build(string? apiKey)
    {
        var called = false;
        RequestDelegate next = _ => { called = true; return Task.CompletedTask; };
        var mw = new ApiKeyAuthMiddleware(
            next,
            Options.Create(new AuthOptions { ApiKey = apiKey }),
            NullLogger<ApiKeyAuthMiddleware>.Instance);
        return (mw, () => called);
    }

    private static DefaultHttpContext Ctx(string path, string? auth = null)
    {
        var ctx = new DefaultHttpContext();
        ctx.Request.Path = path;
        if (auth is not null) ctx.Request.Headers.Authorization = auth;
        ctx.Response.Body = new MemoryStream();
        return ctx;
    }

    [Fact]
    public async Task Auth_off_passes_through_protected_path()
    {
        var (mw, nextCalled) = Build(apiKey: null);
        var ctx = Ctx("/api/capabilities");
        await mw.InvokeAsync(ctx);
        Assert.True(nextCalled());
        Assert.NotEqual(401, ctx.Response.StatusCode);
    }

    [Theory]
    [InlineData("/api/capabilities")]
    [InlineData("/mcp")]
    public async Task Auth_on_missing_key_returns_401(string path)
    {
        var (mw, nextCalled) = Build(apiKey: "secret");
        var ctx = Ctx(path);
        await mw.InvokeAsync(ctx);
        Assert.Equal(401, ctx.Response.StatusCode);
        Assert.False(nextCalled());
        Assert.Equal("Bearer", ctx.Response.Headers.WWWAuthenticate.ToString());
    }

    [Fact]
    public async Task Auth_on_wrong_key_returns_401()
    {
        var (mw, nextCalled) = Build(apiKey: "secret");
        var ctx = Ctx("/api/capabilities", "Bearer nope");
        await mw.InvokeAsync(ctx);
        Assert.Equal(401, ctx.Response.StatusCode);
        Assert.False(nextCalled());
    }

    [Fact]
    public async Task Auth_on_correct_key_passes()
    {
        var (mw, nextCalled) = Build(apiKey: "secret");
        var ctx = Ctx("/api/capabilities", "Bearer secret");
        await mw.InvokeAsync(ctx);
        Assert.True(nextCalled());
        Assert.NotEqual(401, ctx.Response.StatusCode);
    }

    [Fact]
    public async Task Auth_on_unprotected_path_passes_without_key()
    {
        var (mw, nextCalled) = Build(apiKey: "secret");
        var ctx = Ctx("/health");
        await mw.InvokeAsync(ctx);
        Assert.True(nextCalled());
        Assert.NotEqual(401, ctx.Response.StatusCode);
    }
}
```

- [ ] **Step 3: 실패 확인**

Run: `dotnet test tests/Sentinel.Tests --filter FullyQualifiedName~ApiKeyAuthMiddlewareTests`
Expected: FAIL — `ApiKeyAuthMiddleware`/`AuthOptions` 미정의로 컴파일 오류(CS0246 등).

- [ ] **Step 4: 미들웨어 구현**

`src/Sentinel.Host/Middleware/ApiKeyAuthMiddleware.cs`:
```csharp
using System.Security.Cryptography;
using System.Text;
using Microsoft.Extensions.Options;
using Sentinel.Host.Composition;

namespace Sentinel.Host.Middleware;

/// <summary>옵트인 API-키 인증. <c>Auth:ApiKey</c> 설정 시 <c>/api</c>·<c>/mcp</c> 요청에
/// <c>Authorization: Bearer &lt;key&gt;</c>를 상수시간 비교로 강제. 미설정 시 no-op(개방) + 기동 경고.</summary>
public sealed class ApiKeyAuthMiddleware
{
    private readonly RequestDelegate _next;
    private readonly byte[]? _keyBytes;   // null이면 인증 OFF

    public ApiKeyAuthMiddleware(
        RequestDelegate next, IOptions<AuthOptions> options, ILogger<ApiKeyAuthMiddleware> logger)
    {
        _next = next;
        var key = options.Value.ApiKey;
        if (string.IsNullOrWhiteSpace(key))
        {
            _keyBytes = null;
            logger.LogWarning(
                "API auth disabled — /api and /mcp are unauthenticated. Set Auth:ApiKey (user-secrets) to enable.");
        }
        else
        {
            _keyBytes = Encoding.UTF8.GetBytes(key);
        }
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

- [ ] **Step 5: 통과 확인 + 커밋**

Run: `dotnet test tests/Sentinel.Tests --filter FullyQualifiedName~ApiKeyAuthMiddlewareTests`
Expected: PASS (6 테스트 — Theory 2 포함). `dotnet build Sentinel.slnx -warnaserror`도 0/0.

```bash
git add src/Sentinel.Host tests/Sentinel.Tests
git commit -m "feat(host): opt-in API-key auth middleware for /api and /mcp"
```

---

## Task 2: DI 바인딩 + Program.cs 배선 + 통합 테스트

**Files:**
- Modify: `src/Sentinel.Host/Composition/SentinelPlatformExtensions.cs` (`Configure<AuthOptions>` 추가)
- Modify: `src/Sentinel.Host/Program.cs` (`UseMiddleware<ApiKeyAuthMiddleware>()` 추가)
- Create: `tests/Sentinel.Tests/Integration/AuthFactory.cs`
- Create: `tests/Sentinel.Tests/Integration/AuthTests.cs`

**Interfaces:**
- Consumes: Task 1의 `AuthOptions`/`ApiKeyAuthMiddleware`; 기존 `WebApplicationFactory<Program>` 패턴, `FakeMailSource`, `SentinelWebFactory`.
- Produces: 실 호스트 파이프라인에서 `/api`·`/mcp` 보호(키 ON), `/health`·인증 OFF 개방. 테스트 팩토리 `AuthFactory`(공개 상수 `ApiKey`).

- [ ] **Step 1: 실패 통합 테스트 + 팩토리 작성**

`tests/Sentinel.Tests/Integration/AuthFactory.cs`:
```csharp
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.AspNetCore.TestHost;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Sentinel.Infrastructure.Persistence;
using Sentinel.Modules.Mail;
using Sentinel.Tests.Fakes;

namespace Sentinel.Tests.Integration;

/// <summary>Auth:ApiKey를 인메모리 config로 주입해 API-키 인증 ON 상태를 검증하는 인메모리 Host.
/// 실 IMAP → 페이크, 실 DB → 임시 파일 DB로 치환. (SentinelWebFactory와 동일 패턴 + Auth 주입.)</summary>
public sealed class AuthFactory : WebApplicationFactory<Program>
{
    public const string ApiKey = "test-api-key-123";
    private readonly string _dbFile = Path.Combine(Path.GetTempPath(), $"sentinel-auth-{Guid.NewGuid():N}.db");

    protected override void ConfigureWebHost(IWebHostBuilder builder)
    {
        builder.UseEnvironment("Development");
        builder.ConfigureAppConfiguration((_, cb) =>
        {
            cb.AddInMemoryCollection(new Dictionary<string, string?> { ["Auth:ApiKey"] = ApiKey });
        });
        builder.ConfigureTestServices(services =>
        {
            services.RemoveAll<IMailSource>();
            services.AddSingleton<IMailSource>(new FakeMailSource(Array.Empty<MailHeader>()));
            services.RemoveAll(typeof(IDbContextFactory<SentinelDbContext>));
            services.RemoveAll<DbContextOptions<SentinelDbContext>>();
            services.AddDbContextFactory<SentinelDbContext>(o => o.UseSqlite($"Data Source={_dbFile};Pooling=False"));
        });
    }

    protected override void Dispose(bool disposing)
    {
        base.Dispose(disposing);
        if (disposing && File.Exists(_dbFile)) File.Delete(_dbFile);
    }
}
```

`tests/Sentinel.Tests/Integration/AuthTests.cs`:
```csharp
using System.Net;
using System.Net.Http.Headers;
using Xunit;

namespace Sentinel.Tests.Integration;

// 인증 ON (AuthFactory: Auth:ApiKey 주입됨)
public class AuthOnTests : IClassFixture<AuthFactory>
{
    private readonly AuthFactory _factory;
    public AuthOnTests(AuthFactory factory) => _factory = factory;

    [Fact]
    public async Task Api_without_key_is_401()
    {
        var client = _factory.CreateClient();
        var resp = await client.GetAsync("/api/capabilities");
        Assert.Equal(HttpStatusCode.Unauthorized, resp.StatusCode);
    }

    [Fact]
    public async Task Api_with_wrong_key_is_401()
    {
        var client = _factory.CreateClient();
        client.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", "wrong");
        var resp = await client.GetAsync("/api/capabilities");
        Assert.Equal(HttpStatusCode.Unauthorized, resp.StatusCode);
    }

    [Fact]
    public async Task Api_with_correct_key_is_200()
    {
        var client = _factory.CreateClient();
        client.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", AuthFactory.ApiKey);
        var resp = await client.GetAsync("/api/capabilities");
        resp.EnsureSuccessStatusCode();   // 200
    }

    [Fact]
    public async Task Mcp_without_key_is_401()
    {
        var client = _factory.CreateClient();
        var resp = await client.GetAsync("/mcp");   // 미들웨어가 MCP 핸들러 도달 전 401로 단락 (SSE hang 없음)
        Assert.Equal(HttpStatusCode.Unauthorized, resp.StatusCode);
    }

    [Fact]
    public async Task Health_is_open_without_key()
    {
        var client = _factory.CreateClient();
        var resp = await client.GetAsync("/health");
        resp.EnsureSuccessStatusCode();   // 200 — 비보호
    }
}

// 인증 OFF (SentinelWebFactory: Auth:ApiKey 미설정 = 기존 팩토리) — 회귀 방지
public class AuthOffTests : IClassFixture<SentinelWebFactory>
{
    private readonly SentinelWebFactory _factory;
    public AuthOffTests(SentinelWebFactory factory) => _factory = factory;

    [Fact]
    public async Task Api_open_when_key_not_configured()
    {
        var client = _factory.CreateClient();
        var resp = await client.GetAsync("/api/capabilities");
        resp.EnsureSuccessStatusCode();   // 200 — 인증 OFF
    }
}
```

- [ ] **Step 2: 실패 확인**

Run: `dotnet test tests/Sentinel.Tests --filter FullyQualifiedName~AuthOnTests`
Expected: FAIL — 미들웨어가 아직 파이프라인에 배선되지 않아 `/api`가 키 없이도 200 → `Api_without_key_is_401`이 실패(401 기대, 200 수신).

- [ ] **Step 3: DI 바인딩 추가**

`src/Sentinel.Host/Composition/SentinelPlatformExtensions.cs` — `AddSentinelPlatform` 본문 상단(영속 등록 위 또는 아래, 반환 전이면 무방)에 추가:
```csharp
        // --- 인증 (Auth:ApiKey, 옵트인 — 미설정 시 개방) ---
        services.Configure<AuthOptions>(config.GetSection(AuthOptions.SectionName));
```
> `Configure<TOptions>(IConfiguration)` 확장은 `Microsoft.Extensions.DependencyInjection` 네임스페이스(Web SDK implicit usings에 포함)로 제공되어 별도 using 불필요. `AuthOptions`는 같은 네임스페이스(`Sentinel.Host.Composition`)라 using도 불필요.

- [ ] **Step 4: Program.cs 배선**

`src/Sentinel.Host/Program.cs` — `var app = builder.Build();` 직후, 엔드포인트 매핑보다 **먼저** 미들웨어를 등록:
```csharp
var app = builder.Build();

app.UseMiddleware<Sentinel.Host.Middleware.ApiKeyAuthMiddleware>();

app.MapGet("/health", () => Results.Ok(new { status = "ok" }));
app.MapSentinelApi();
app.MapMcp("/mcp");

app.UseStaticFiles();
app.UseAntiforgery();
app.MapRazorComponents<Sentinel.Host.Components.App>().AddInteractiveServerRenderMode();

app.Run();
```
> 미들웨어는 경로 프리픽스만 검사하므로 라우팅 이전에 두어도 정확히 동작한다(엔드포인트 실행보다 앞서 단락). `/health`는 `IsProtected`에서 제외되어 통과.

- [ ] **Step 5: 통과 확인 + 커밋**

Run: `dotnet test tests/Sentinel.Tests --filter FullyQualifiedName~AuthOnTests`
그리고: `dotnet test tests/Sentinel.Tests --filter FullyQualifiedName~AuthOffTests`
Expected: 둘 다 PASS. 이어서 전체 `dotnet test tests/Sentinel.Tests` 통과(기존 79 + 신규), `dotnet build Sentinel.slnx -warnaserror` 0/0.

```bash
git add src/Sentinel.Host tests/Sentinel.Tests
git commit -m "feat(host): wire API-key auth middleware into the pipeline + Auth options binding"
```

---

## Task 3: 문서 최신화

**Files:**
- Modify: `CLAUDE.md`, `README.md`, `docs/superpowers/BACKLOG.md`
- Modify: `docs/superpowers/specs/2026-07-11-sentinel-slice4-auth-design.md` (상태 → 구현 완료)
- Modify: `docs/superpowers/PROGRESS.md`

- [ ] **Step 1: CLAUDE.md 갱신**
  - 기존 gotcha **"Unauthenticated surface (localhost only)"**를 갱신: `/api`·`/mcp`는 이제 **옵트인 API-키 인증**(`Auth:ApiKey` 설정 시 `Authorization: Bearer <key>` 필수, 미설정 시 개방 + 기동 경고). 대시보드(`/`)·`/health`는 비보호(로컬/1인 전용 인간 표면). 미들웨어 = `ApiKeyAuthMiddleware`(경로 프리픽스 `/api`·`/mcp`, `FixedTimeEquals` 상수시간 비교).
  - Architecture/데이터 흐름에 인증 미들웨어 한 줄 추가. Secrets gotcha에 `Auth:ApiKey`(user-secrets 전용) 추가.
  - 테스트 수 갱신(실제 수치로).

- [ ] **Step 2: README.md 갱신**
  - Setup에 `dotnet user-secrets set "Auth:ApiKey" "<랜덤 키>" --project src/Sentinel.Host` 추가.
  - REST 호출 예시에 `-H "Authorization: Bearer <key>"` 추가(설정한 경우). "미설정 시 localhost 개방" 명시.
  - MCP 클라이언트에서 `Authorization: Bearer <key>` 헤더 전달법 한 줄.
  - 테스트 수 갱신.

- [ ] **Step 3: BACKLOG.md 갱신**
  - `[P1-1] REST·MCP 인증`을 완료 처리(✅ 슬라이스 4). 요약의 "다음 1순위"를 P1-3(이력 성장)·P1-4(정렬 컬럼)로 갱신. 헤더 테스트 수/날짜 갱신.
  - 비목표였던 대시보드 인증을 후속 항목으로 남김(P2 또는 신규 P1 후보로 한 줄).

- [ ] **Step 4: 스펙/PROGRESS 동기화**
  - 슬라이스 4 스펙 상태 → "구현 완료".
  - `PROGRESS.md`: 슬라이스 3 섹션 아래에 슬라이스 4 섹션(옵트인 API-키 인증, ApiKeyAuthMiddleware, /api·/mcp 보호) + Task 표 + 갱신된 테스트 수 + 재개 블록 브랜치/카운트 갱신.

- [ ] **Step 5: 최종 그린 검증**

Run: `dotnet build Sentinel.slnx -warnaserror && dotnet test tests/Sentinel.Tests`
Expected: 0 경고, 전체 단위/통합 테스트 PASS. (E2E는 인증 미설정으로 무영향 — 필요 시 `dotnet test tests/Sentinel.E2E`로 2/2 확인.)

- [ ] **Step 6: 커밋**

```bash
git add CLAUDE.md README.md docs/
git commit -m "docs: update CLAUDE.md + README + BACKLOG + sync spec/PROGRESS (slice 4 auth complete)"
```

---

## 실행 순서 요약

```
T1 (미들웨어+단위) → T2 (배선+통합) → T3 (문서)
```

각 Task는 실패 테스트 → 구현 → 통과 → 커밋의 TDD 리듬을 따른다(문서 Task는 검증 스텝으로 대체).

## 기존 E2E 영향 (참고)

E2E(`KestrelWebFactory`)는 `Auth:ApiKey`를 설정하지 않으므로 인증 OFF 경로로 동작 — `/mcp`·`/api` 모두 개방, 2/2 무영향. T3에서 `dotnet test tests/Sentinel.E2E` 2/2 확인.
