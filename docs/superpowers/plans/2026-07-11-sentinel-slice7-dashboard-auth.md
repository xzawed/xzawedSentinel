# 슬라이스 7 (P1-1b 대시보드 인증) 구현 계획 — 옵트인 쿠키 로그인

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Blazor 대시보드에 옵트인 쿠키 로그인 인증을 추가한다 — `Auth:DashboardPassword` 설정 시 `/login`을 통해 인증해야 대시보드 접근 가능, 미설정 시 개방(현행).

**Architecture:** ASP.NET Core 쿠키 인증(프레임워크 제공, 신규 패키지 0) + 평범한 `POST /login`·`/logout` 폼 엔드포인트(Blazor 서킷은 쿠키를 못 심음). 옵트인은 `Routes.razor`가 비밀번호 설정 여부로 `AuthorizeRouteView`(보호) vs `RouteView`(개방)를 조건부 렌더. 변경은 `Sentinel.Host`에 국한.

**Tech Stack:** .NET 10, ASP.NET Core Cookie Auth, Blazor Web App(SSR + InteractiveServer), xUnit + `WebApplicationFactory<Program>`.

## Global Constraints

- Central Package Management: 인라인 `Version=` 금지, **신규 패키지 금지**(쿠키 인증은 `Microsoft.AspNetCore.App` 프레임워크).
- 경고는 오류: `dotnet build Sentinel.slnx -warnaserror` 0/0.
- .NET 10, Nullable enable, ImplicitUsings enable.
- **옵트인**: `Auth:DashboardPassword` 미설정 시 대시보드 개방 → 기존 통합 테스트 + 2 E2E가 **무수정** 통과.
- 비밀번호는 로그·리다이렉트 URL·응답 본문에 절대 미포함. 상수시간 비교(`CryptographicOperations.FixedTimeEquals`, 슬라이스 4 패턴).
- 슬라이스 4의 `ApiKeyAuthMiddleware`(/api·/mcp Bearer)는 변경 금지.
- **Blazor Web App SSR 인증은 .NET 버전 민감** — T2에서 실제 응답(302 vs 200)을 관찰해 assert를 고정한다.

---

## 파일 구조

- `src/Sentinel.Host/Composition/AuthOptions.cs` (수정) — +`DashboardPassword`.
- `src/Sentinel.Host/Composition/SentinelPlatformExtensions.cs` (수정) — 쿠키 인증/인가/CascadingAuthenticationState 등록.
- `src/Sentinel.Host/Composition/DashboardAuthEndpoints.cs` (신규) — `POST /login`·`/logout` + `MapDashboardAuthEndpoints`.
- `src/Sentinel.Host/Program.cs` (수정) — `UseAuthentication`/`UseAuthorization` + 엔드포인트 배선.
- `src/Sentinel.Host/Components/Pages/Login.razor` (신규) — 로그인 폼(정적 SSR, `[AllowAnonymous]`).
- `src/Sentinel.Host/Components/Pages/{Home,Jobs,Report}.razor` (수정) — `@attribute [Authorize]`.
- `src/Sentinel.Host/Components/Routes.razor` (수정) — 조건부 보호.
- `src/Sentinel.Host/Components/Layout/MainLayout.razor` (수정) — 로그아웃 버튼.
- `src/Sentinel.Host/Components/_Imports.razor` (수정) — auth using.
- `tests/Sentinel.Tests/Integration/DashboardAuthFactory.cs` + `DashboardAuthTests.cs` (신규).

---

## Task 1: 쿠키 인증 기계 — 옵션·DI·엔드포인트·로그인 페이지·파이프라인

**Files:**
- Modify: `Composition/AuthOptions.cs`, `Composition/SentinelPlatformExtensions.cs`, `Program.cs`, `Components/_Imports.razor`
- Create: `Composition/DashboardAuthEndpoints.cs`, `Components/Pages/Login.razor`

**Interfaces:**
- Produces: `AuthOptions.DashboardPassword`; 쿠키 스킴(`sentinel.auth`, LoginPath `/login`); `MapDashboardAuthEndpoints`(`POST /login`·`/logout`); `/login` 로그인 페이지. (이 태스크까지는 페이지 보호 없음 — 대시보드 여전히 개방, `/login` 동작.)

- [ ] **Step 1: `AuthOptions`에 `DashboardPassword` 추가**

`AuthOptions.cs`:
```csharp
public sealed class AuthOptions
{
    public const string SectionName = "Auth";
    public string? ApiKey { get; set; }             // /api·/mcp Bearer (슬라이스 4)
    public string? DashboardPassword { get; set; }  // 대시보드 쿠키 로그인 (슬라이스 7), user-secrets 전용
}
```

- [ ] **Step 2: DI 등록 (`SentinelPlatformExtensions.AddSentinelPlatform`)**

기존 `services.Configure<AuthOptions>(...)` 근처에 추가(필요 using: `Microsoft.AspNetCore.Authentication.Cookies`, `Microsoft.AspNetCore.Http`):
```csharp
        // --- 대시보드 쿠키 인증 (슬라이스 7, 옵트인 — DashboardPassword 미설정 시 Routes가 개방) ---
        services.AddAuthentication(CookieAuthenticationDefaults.AuthenticationScheme)
            .AddCookie(o =>
            {
                o.Cookie.Name = "sentinel.auth";
                o.Cookie.HttpOnly = true;
                o.Cookie.SameSite = SameSiteMode.Lax;
                o.Cookie.SecurePolicy = CookieSecurePolicy.SameAsRequest;
                o.LoginPath = "/login";
                o.LogoutPath = "/logout";
            });
        services.AddAuthorization();
        services.AddCascadingAuthenticationState();
```

- [ ] **Step 3: 로그인/로그아웃 엔드포인트**

`src/Sentinel.Host/Composition/DashboardAuthEndpoints.cs` (신규):
```csharp
using System.Security.Claims;
using System.Security.Cryptography;
using System.Text;
using Microsoft.AspNetCore.Authentication;
using Microsoft.AspNetCore.Authentication.Cookies;
using Microsoft.Extensions.Options;

namespace Sentinel.Host.Composition;

public static class DashboardAuthEndpoints
{
    public static IEndpointRouteBuilder MapDashboardAuthEndpoints(this IEndpointRouteBuilder app)
    {
        app.MapPost("/login", async (HttpContext ctx, IOptions<AuthOptions> options) =>
        {
            var configured = options.Value.DashboardPassword;
            var form = await ctx.Request.ReadFormAsync();
            var password = form["password"].ToString();
            var returnUrl = form["returnUrl"].ToString();
            var target = (!string.IsNullOrEmpty(returnUrl) && Uri.IsWellFormedUriString(returnUrl, UriKind.Relative)
                          && returnUrl.StartsWith('/')) ? returnUrl : "/";

            // 옵트인 off: 비밀번호 미설정이면 로그인 불필요 → 홈으로
            if (string.IsNullOrWhiteSpace(configured)) return Results.Redirect(target);

            if (!FixedTimeEquals(password, configured)) return Results.Redirect("/login?error=1");

            var principal = new ClaimsPrincipal(new ClaimsIdentity(
                new[] { new Claim(ClaimTypes.Name, "dashboard") },
                CookieAuthenticationDefaults.AuthenticationScheme));
            await ctx.SignInAsync(CookieAuthenticationDefaults.AuthenticationScheme, principal);
            return Results.Redirect(target);
        });

        app.MapPost("/logout", async (HttpContext ctx) =>
        {
            await ctx.SignOutAsync(CookieAuthenticationDefaults.AuthenticationScheme);
            return Results.Redirect("/login");
        });

        return app;
    }

    private static bool FixedTimeEquals(string a, string? b)
    {
        if (string.IsNullOrEmpty(b)) return false;
        return CryptographicOperations.FixedTimeEquals(
            Encoding.UTF8.GetBytes(a), Encoding.UTF8.GetBytes(b));
    }
}
```
> open-redirect 방지: `returnUrl`은 `/`로 시작하는 로컬 상대 URL만 허용.

- [ ] **Step 4: 로그인 페이지 `Login.razor`**

`src/Sentinel.Host/Components/Pages/Login.razor` (신규):
```razor
@* src/Sentinel.Host/Components/Pages/Login.razor *@
@page "/login"
@attribute [AllowAnonymous]

<h1>로그인</h1>
<form method="post" action="/login">
    <AntiforgeryToken />
    <input type="hidden" name="returnUrl" value="@ReturnUrl" />
    <p><label>비밀번호 <input type="password" name="password" autofocus /></label></p>
    <button type="submit">로그인</button>
    @if (Error)
    {
        <p role="alert" style="color:#b00">잘못된 비밀번호</p>
    }
</form>

@code {
    [SupplyParameterFromQuery(Name = "error")] public string? ErrorFlag { get; set; }
    [SupplyParameterFromQuery(Name = "returnUrl")] public string? ReturnUrl { get; set; }
    private bool Error => ErrorFlag == "1";
}
```
> `AntiforgeryToken`은 `Microsoft.AspNetCore.Components.Forms`(_Imports에서 using). 정적 SSR(대화형 지시 없음).

- [ ] **Step 5: `_Imports.razor` using 추가**

`src/Sentinel.Host/Components/_Imports.razor`에 추가:
```razor
@using Microsoft.AspNetCore.Authorization
@using Microsoft.AspNetCore.Components.Authorization
@using Microsoft.AspNetCore.Components.Forms
@using Sentinel.Host.Composition
```

- [ ] **Step 6: 파이프라인 배선 (`Program.cs`)**

`app.MapMcp("/mcp");` 다음, `app.UseStaticFiles();` 앞뒤로 인증 미들웨어 + 엔드포인트 추가:
```csharp
app.MapGet("/health", () => Results.Ok(new { status = "ok" }));
app.MapSentinelApi();
app.MapMcp("/mcp");

app.UseAuthentication();
app.UseAuthorization();

app.UseStaticFiles();
app.UseAntiforgery();
app.MapDashboardAuthEndpoints();
app.MapRazorComponents<Sentinel.Host.Components.App>().AddInteractiveServerRenderMode();
```

- [ ] **Step 7: 빌드 + 스모크 + 커밋**

Run: `dotnet build Sentinel.slnx -warnaserror`(0/0), `dotnet test tests/Sentinel.Tests`(기존 전부 통과 — 아직 페이지 보호 없어 회귀 없음).
Expected: 0/0, 전체 PASS. (이 태스크는 기계만 — 페이지 보호는 T2.)
```bash
git add src/Sentinel.Host
git commit -m "feat(dashboard): cookie auth machinery — options, DI, login/logout endpoints, login page"
```

---

## Task 2: 페이지 보호 (조건부 옵트인) + 통합 테스트

**Files:**
- Modify: `Components/Pages/Home.razor`, `Components/Pages/Jobs.razor`, `Components/Pages/Report.razor`, `Components/Routes.razor`, `Components/Layout/MainLayout.razor`
- Create: `tests/Sentinel.Tests/Integration/DashboardAuthFactory.cs`, `tests/Sentinel.Tests/Integration/DashboardAuthTests.cs`

**Interfaces:**
- Consumes: T1의 쿠키 스킴/엔드포인트, `AuthOptions.DashboardPassword`.
- Produces: 비밀번호 설정 시 대시보드 페이지 보호(미인증 → /login), 미설정 시 개방. 로그아웃 버튼.

- [ ] **Step 1: 페이지에 `[Authorize]` 추가**

`Home.razor`·`Jobs.razor`·`Report.razor` 각 `@page ...` 줄 아래에:
```razor
@attribute [Authorize]
```

- [ ] **Step 2: `Routes.razor` 조건부 보호**

`src/Sentinel.Host/Components/Routes.razor`를 교체:
```razor
@* src/Sentinel.Host/Components/Routes.razor *@
@inject Microsoft.Extensions.Options.IOptions<Sentinel.Host.Composition.AuthOptions> Auth
@inject NavigationManager Nav
<CascadingAuthenticationState>
    <Router AppAssembly="@typeof(Program).Assembly">
        <Found Context="routeData">
            @if (AuthEnabled)
            {
                <AuthorizeRouteView RouteData="@routeData" DefaultLayout="@typeof(Layout.MainLayout)">
                    <NotAuthorized>
                        @{ Nav.NavigateTo($"/login?returnUrl={Uri.EscapeDataString(new Uri(Nav.Uri).PathAndQuery)}", forceLoad: true); }
                    </NotAuthorized>
                </AuthorizeRouteView>
            }
            else
            {
                <RouteView RouteData="@routeData" DefaultLayout="@typeof(Layout.MainLayout)" />
            }
        </Found>
        <NotFound><p>Not found</p></NotFound>
    </Router>
</CascadingAuthenticationState>

@code {
    private bool AuthEnabled => !string.IsNullOrWhiteSpace(Auth.Value.DashboardPassword);
}
```

- [ ] **Step 3: `MainLayout`에 로그아웃 버튼**

`src/Sentinel.Host/Components/Layout/MainLayout.razor`:
```razor
@* src/Sentinel.Host/Components/Layout/MainLayout.razor *@
@inherits LayoutComponentBase
<nav style="margin-bottom:1rem;display:flex;gap:1rem;align-items:center">
    <a href="/">기능</a>
    <a href="/jobs">작업</a>
    <AuthorizeView>
        <Authorized>
            <form method="post" action="/logout" style="margin-left:auto">
                <AntiforgeryToken />
                <button type="submit">로그아웃</button>
            </form>
        </Authorized>
    </AuthorizeView>
</nav>
<main>@Body</main>
```

- [ ] **Step 4: 통합 팩토리 + 실패 테스트 작성**

`tests/Sentinel.Tests/Integration/DashboardAuthFactory.cs`:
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

/// <summary>Auth:DashboardPassword를 주입한 인메모리 Host — 대시보드 쿠키 인증 ON 검증.</summary>
public sealed class DashboardAuthFactory : WebApplicationFactory<Program>
{
    public const string Password = "dash-pass-123";
    private readonly string _dbFile = Path.Combine(Path.GetTempPath(), $"sentinel-dashauth-{Guid.NewGuid():N}.db");

    protected override void ConfigureWebHost(IWebHostBuilder builder)
    {
        builder.UseEnvironment("Development");
        builder.ConfigureAppConfiguration((_, cb) =>
            cb.AddInMemoryCollection(new Dictionary<string, string?> { ["Auth:DashboardPassword"] = Password }));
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

`tests/Sentinel.Tests/Integration/DashboardAuthTests.cs`:
```csharp
using System.Net;
using Microsoft.AspNetCore.Mvc.Testing;
using Xunit;

namespace Sentinel.Tests.Integration;

public class DashboardAuthTests : IClassFixture<DashboardAuthFactory>
{
    private readonly DashboardAuthFactory _factory;
    public DashboardAuthTests(DashboardAuthFactory factory) => _factory = factory;

    private HttpClient NoRedirectClient() =>
        _factory.CreateClient(new WebApplicationFactoryClientOptions { AllowAutoRedirect = false });

    [Fact]
    public async Task Dashboard_without_cookie_redirects_to_login()
    {
        var client = NoRedirectClient();
        var resp = await client.GetAsync("/");
        Assert.Equal(HttpStatusCode.Redirect, resp.StatusCode);   // 302
        Assert.StartsWith("/login", resp.Headers.Location!.ToString());
    }

    [Fact]
    public async Task Login_page_is_anonymous()
    {
        var client = NoRedirectClient();
        var resp = await client.GetAsync("/login");
        resp.EnsureSuccessStatusCode();   // 200
    }

    [Fact]
    public async Task Health_is_open_without_cookie()
    {
        var client = NoRedirectClient();
        var resp = await client.GetAsync("/health");
        resp.EnsureSuccessStatusCode();
    }

    [Fact]
    public async Task Wrong_password_does_not_authenticate()
    {
        var client = NoRedirectClient();
        var resp = await PostLoginAsync(client, "nope");
        Assert.Equal(HttpStatusCode.Redirect, resp.StatusCode);
        Assert.StartsWith("/login", resp.Headers.Location!.ToString());
        Assert.DoesNotContain(resp.Headers.TryGetValues("Set-Cookie", out var c) ? c : Array.Empty<string>(),
                              s => s.Contains("sentinel.auth"));
    }

    [Fact]
    public async Task Correct_password_authenticates_and_dashboard_loads()
    {
        var client = NoRedirectClient();
        var login = await PostLoginAsync(client, DashboardAuthFactory.Password);
        Assert.Equal(HttpStatusCode.Redirect, login.StatusCode);
        Assert.Equal("/", login.Headers.Location!.ToString());
        var cookie = ExtractAuthCookie(login);
        Assert.NotNull(cookie);

        var req = new HttpRequestMessage(HttpMethod.Get, "/");
        req.Headers.Add("Cookie", cookie!);
        var home = await client.SendAsync(req);
        home.EnsureSuccessStatusCode();   // 200 — 인증됨
    }

    // GET /login으로 antiforgery 토큰(쿠키 + 폼 필드) 획득 후 재전송
    private static async Task<HttpResponseMessage> PostLoginAsync(HttpClient client, string password)
    {
        var page = await client.GetAsync("/login");
        var html = await page.Content.ReadAsStringAsync();
        var token = ExtractAntiforgeryField(html);
        var afCookie = ExtractSetCookie(page, ".AspNetCore.Antiforgery");

        var form = new List<KeyValuePair<string, string>>
        {
            new("password", password),
            new("returnUrl", "/"),
        };
        if (token is not null) form.Add(new("__RequestVerificationToken", token));

        var req = new HttpRequestMessage(HttpMethod.Post, "/login") { Content = new FormUrlEncodedContent(form) };
        if (afCookie is not null) req.Headers.Add("Cookie", afCookie);
        return await client.SendAsync(req);
    }

    private static string? ExtractAntiforgeryField(string html)
    {
        const string marker = "name=\"__RequestVerificationToken\"";
        var i = html.IndexOf(marker, StringComparison.Ordinal);
        if (i < 0) return null;
        var v = html.IndexOf("value=\"", i, StringComparison.Ordinal);
        if (v < 0) return null;
        v += 7;
        var end = html.IndexOf('"', v);
        return html[v..end];
    }

    private static string? ExtractSetCookie(HttpResponseMessage resp, string namePrefix)
        => resp.Headers.TryGetValues("Set-Cookie", out var cs)
           ? cs.FirstOrDefault(c => c.StartsWith(namePrefix, StringComparison.Ordinal))?.Split(';')[0]
           : null;

    private static string? ExtractAuthCookie(HttpResponseMessage resp)
        => ExtractSetCookie(resp, "sentinel.auth");
}
```

- [ ] **Step 5: 실패 확인 → 실측 → 통과**

Run: `dotnet test tests/Sentinel.Tests --filter FullyQualifiedName~DashboardAuthTests`
**실측 검증(중요)**: 이 시점에 실제 응답을 관찰한다.
- `Dashboard_without_cookie_redirects_to_login`이 302가 아니면(예: 200 + 콘텐츠), Blazor SSR 미인증 처리
  방식이 다른 것 → 실제 상태코드/헤더를 확인해 assert를 그에 맞게 고정(302 Location `/login` 관찰이 목표).
  `Routes.razor`의 `NotAuthorized`가 `NavigateTo(forceLoad)`로 302를 내는지 확인. 필요하면 쿠키 미들웨어
  자동 챌린지 경로(엔드포인트에 authorization 메타데이터)로 조정.
- `Correct_password...`의 antiforgery 재전송이 실패하면(419/400), `GET /login` HTML의 실제 토큰 필드명·쿠키명을
  확인해 추출 로직을 맞추거나, `/login` 엔드포인트에 한해 `.DisableAntiforgery()`로 대체(그 경우 SameSite=Lax로
  CSRF 완화 — 로그인 전 폼이라 위험 낮음). 프로덕션 코드 조정 시 리포트에 명시.
Expected(교정 후): 5 테스트 전부 PASS.

- [ ] **Step 6: 옵트인 OFF 회귀 + 전체 + 커밋**

Run: `dotnet test tests/Sentinel.Tests`(기존 `RestFlowTests` 등은 `SentinelWebFactory` — 비밀번호 미설정 →
대시보드 개방 → 통과). `dotnet build Sentinel.slnx -warnaserror`(0/0). `dotnet test tests/Sentinel.E2E`(2/2 —
`KestrelWebFactory`는 비밀번호 미설정이라 대시보드 개방, 무영향).
Expected: 전체 PASS, E2E 2/2.
```bash
git add src/Sentinel.Host tests/Sentinel.Tests
git commit -m "feat(dashboard): protect pages when DashboardPassword set (opt-in), logout button, integration tests"
```

---

## Task 3: 문서 최신화

**Files:** `CLAUDE.md`, `README.md`, `docs/superpowers/BACKLOG.md`, `docs/superpowers/specs/2026-07-11-sentinel-slice7-dashboard-auth-design.md`, `docs/superpowers/PROGRESS.md`

- [ ] **Step 1: CLAUDE.md** — 인증 gotcha 갱신: 대시보드(`/`)도 이제 **옵트인 쿠키 로그인**(`Auth:DashboardPassword` 설정 시 `/login` 필요, 미설정 시 개방). "대시보드는 NOT protected" 문구 수정. Secrets에 `Auth:DashboardPassword` 추가. 프로젝트 구조에 `DashboardAuthEndpoints`·`Login.razor`. 테스트 수 갱신.
- [ ] **Step 2: README** — Setup에 `dotnet user-secrets set "Auth:DashboardPassword" ...`, 대시보드 로그인 설명, 테스트 수 갱신.
- [ ] **Step 3: BACKLOG** — P1-1b 완료 처리(✅ 슬라이스 7). 헤더/요약 갱신 — **P1 하드닝 완전 소진**, 남은 건 P2뿐.
- [ ] **Step 4: 스펙/PROGRESS** — 슬라이스 7 스펙 상태 → 구현 완료. PROGRESS에 슬라이스 6 병합 표기 + 슬라이스 7 섹션 + Task 표 + 테스트 수 + 재개 블록.
- [ ] **Step 5: 최종 그린** — `dotnet build Sentinel.slnx -warnaserror && dotnet test tests/Sentinel.Tests`, `dotnet test tests/Sentinel.E2E`(2/2).
- [ ] **Step 6: 커밋**
```bash
git add CLAUDE.md README.md docs/
git commit -m "docs: update CLAUDE.md + README + BACKLOG + sync spec/PROGRESS (slice 7 dashboard auth complete)"
```

---

## 실행 순서 요약

```
T1 (쿠키 기계: 옵션·DI·엔드포인트·로그인 페이지·파이프라인) → T2 (페이지 보호 + 통합 테스트, 실측 검증) → T3 (문서)
```

T1은 기계만(보호 없음, /login 동작) — 빌드+회귀로 검증. T2가 보호를 켜고 실제 302/쿠키 흐름을 실측해 assert 고정. 계약 변경 없음(모두 Host 내부).

## 기존 E2E 영향 (참고)

`KestrelWebFactory`·`SentinelWebFactory`·다른 통합 팩토리는 `Auth:DashboardPassword`를 설정하지 않으므로 대시보드 개방 — 기존 대시보드 흐름/E2E 무영향(2/2). 오직 `DashboardAuthFactory`만 인증 ON.
