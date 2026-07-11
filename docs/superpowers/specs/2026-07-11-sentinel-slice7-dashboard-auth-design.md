# Sentinel — 슬라이스 7 설계 문서 (대시보드 인증, P1-1b)

- **작성일**: 2026-07-11
- **상태**: 구현 완료 (2026-07-11, PR #7 — 빌드 0/0, 단위/통합 123/123, E2E 2/2)
- **브랜치**: `feat/sentinel-slice7`
- **대상 범위**: Blazor 대시보드(`/`, `/jobs`, `/report/{id}`)에 **옵트인 쿠키 로그인 인증** 추가 — 슬라이스 4의
  인증 스토리(현재 `/api`·`/mcp`만 Bearer 보호)를 인간/브라우저 표면까지 완성(P1-1b).

---

## 1. 개요 (What & Why)

슬라이스 4가 프로그램적 표면(`/api`·`/mcp`)을 옵트인 API-키(Bearer)로 보호했다. 그러나 **Blazor 대시보드는
여전히 미인증**이라, 호스트를 비-localhost로 노출하면 대시보드가 그대로 열린다. 슬라이스 7은 대시보드에
**옵트인 쿠키 로그인**을 추가한다: `Auth:DashboardPassword`(user-secrets)가 설정되면 로그인 페이지를 통해
인증해야 대시보드에 접근할 수 있고, 미설정이면 지금처럼 개방(localhost 신뢰)된다.

두 인증 표면은 **독립적**이다: `/api`·`/mcp` = Bearer API-키(기계 클라이언트), 대시보드 = 쿠키 로그인(사람).
각기 다른 시크릿(`Auth:ApiKey` / `Auth:DashboardPassword`), 각기 옵트인.

### 비목표 (Non-goals)
- 다중 사용자 / 역할(role) / 사용자 DB / 비밀번호 해시 저장(단일 설정 시크릿).
- 계정 잠금 / remember-me / 비밀번호 재설정 / 2FA.
- HTTPS 강제(배포 관심사 — 실제 노출 시 리버스 프록시/Kestrel HTTPS).
- `/api`·`/mcp` 인증 변경(슬라이스 4 그대로).

---

## 2. 아키텍처 결정

### 2.1 접근법: **쿠키 인증 + 로그인 페이지** (옵트인)
- ASP.NET Core 쿠키 인증(`Microsoft.AspNetCore.Authentication.Cookies` — **프레임워크 제공, 신규 패키지 0**).
- 로그인/로그아웃은 **평범한 HTTP form-post 엔드포인트**로 처리 — Blazor Server 대화형 컴포넌트는 SignalR
  서킷 도중 쿠키를 심을 수 없으므로, 실제 HTTP 요청(`POST /login`)에서 `SignInAsync`로 쿠키를 발급한다.
- 대안 Basic 인증(미들웨어)은 UX 투박(매 요청 자격증명·로그아웃 없음·브라우저 프롬프트)해서 반려. 쿠키가
  세션·로그아웃·로그인 페이지를 제공해 대시보드 UX에 적합.

### 2.2 옵트인 구현 (핵심)

> **구현 노트(T2 실측 반영)**: 아래의 `Routes.razor` 조건부(`AuthorizeRouteView`/`RouteView`)만으로는 옵트인이
> **불충분**했다. `@attribute [Authorize]`가 Razor 페이지 엔드포인트에 **무조건** authorization 메타데이터를
> 노출해, 단순 `AddAuthorization()`이면 비밀번호 미설정에도 `UseAuthorization()`이 `/login`으로 리다이렉트했다
> (E2E도 실패). 실제 옵트인 enforcement는 **config-aware `DefaultPolicy`**(`DashboardAuthRequirement` +
> `DashboardAuthHandler`: 비밀번호 없으면 auto-succeed, 있으면 require-authenticated)로 구현했다. `Routes.razor`
> 조건부는 심층 방어로 유지(대화형 서킷 내 클라이언트 네비게이션). 자세한 근거는 `.superpowers/sdd/task-2-*.md`
> 및 CLAUDE.md의 대시보드 인증 gotcha 참고.

- `Routes.razor`가 `AuthOptions.DashboardPassword` 설정 여부에 따라 **`AuthorizeRouteView`(보호) vs
  `RouteView`(개방)** 를 조건부로 렌더한다. 대시보드 페이지는 `@attribute [Authorize]`를 갖는다:
  - 비밀번호 **설정** → `AuthorizeRouteView`가 `[Authorize]`를 강제 → 미인증은 `/login`으로 리다이렉트.
  - 비밀번호 **미설정** → `RouteView`가 `[Authorize]`를 무시 → 개방(기존 동작, E2E 무영향).
- `UseAuthentication`/`UseAuthorization`·쿠키 스킴·로그인 엔드포인트는 **항상** 배선(비밀번호 미설정 시
  아무도 챌린지하지 않아 무해). 조건 분기는 `Routes.razor` 한 곳에 국한.

### 2.3 프로젝트 변경 (Sentinel.Host에 국한)

| 파일 | 변경 |
|---|---|
| `Composition/AuthOptions.cs` | +`string? DashboardPassword` |
| `Composition/SentinelPlatformExtensions.cs` | 쿠키 인증/인가/CascadingAuthenticationState 등록 |
| `Composition/DashboardAuthEndpoints.cs` (신규) | `POST /login`·`POST /logout` 매핑 |
| `Program.cs` | `UseAuthentication`/`UseAuthorization` + 엔드포인트 매핑 배선 |
| `Components/Pages/Login.razor` (신규) | 로그인 폼(정적 SSR, `[AllowAnonymous]`) |
| `Components/Pages/{Home,Jobs,Report}.razor` | `@attribute [Authorize]` |
| `Components/Routes.razor` | `CascadingAuthenticationState` + 조건부 `AuthorizeRouteView`/`RouteView` |
| `Components/Layout/MainLayout.razor` | 인증 시 로그아웃 버튼(폼 POST /logout) |
| `Components/_Imports.razor` | `@using Microsoft.AspNetCore.Authorization` 등 |

---

## 3. 컴포넌트

### 3.1 `AuthOptions` 확장
```csharp
public sealed class AuthOptions
{
    public const string SectionName = "Auth";
    public string? ApiKey { get; set; }             // /api·/mcp Bearer (슬라이스 4)
    public string? DashboardPassword { get; set; }  // 대시보드 쿠키 로그인 (슬라이스 7), user-secrets 전용
}
```

### 3.2 DI 등록 (`SentinelPlatformExtensions`)
```csharp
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
- `Auth` 섹션은 이미 `Configure<AuthOptions>`로 바인딩됨(슬라이스 4) → `DashboardPassword` 자동 포함.

### 3.3 로그인/로그아웃 엔드포인트 (`DashboardAuthEndpoints`)
```csharp
// POST /login  (form: password, returnUrl?)
//   - 비밀번호 미설정 → 즉시 "/"로(옵트인 off, 로그인 불필요)
//   - FixedTimeEquals(password, DashboardPassword) 성공 → SignInAsync(cookie, ClaimsPrincipal("dashboard")) → returnUrl|"/"
//   - 실패 → "/login?error=1"
// POST /logout → SignOutAsync(cookie) → "/login"
```
- 상수시간 비교는 슬라이스 4의 `CryptographicOperations.FixedTimeEquals`(UTF8 바이트) 재사용.
- `returnUrl`은 **로컬 URL만 허용**(`Url.IsLocalUrl` 검사 — open-redirect 방지); 아니면 `/`.
- 비밀번호는 로그·리다이렉트 URL에 절대 미포함.

### 3.4 로그인 페이지 (`Login.razor`)
```razor
@page "/login"
@attribute [AllowAnonymous]
@* 정적 SSR — 대화형 불필요. 평범한 form이 /login으로 POST. *@
<form method="post" action="/login">
    <AntiforgeryToken />
    <label>비밀번호 <input type="password" name="password" /></label>
    <button type="submit">로그인</button>
    @if (Error) { <p role="alert">잘못된 비밀번호</p> }
</form>
```
- `@code`에서 `[SupplyParameterFromQuery] bool Error`. `app.UseAntiforgery()`가 폼 토큰 검증(이미 파이프라인).

### 3.5 라우트 보호 (`Routes.razor`)
```razor
@inject Microsoft.Extensions.Options.IOptions<AuthOptions> Auth
<CascadingAuthenticationState>
    <Router AppAssembly="@typeof(Program).Assembly">
        <Found Context="routeData">
            @if (!string.IsNullOrWhiteSpace(Auth.Value.DashboardPassword))
            {
                <AuthorizeRouteView RouteData="@routeData" DefaultLayout="@typeof(Layout.MainLayout)">
                    <NotAuthorized>@{ Nav.NavigateTo($"/login?returnUrl={Uri.EscapeDataString(Nav.Uri)}", true); }</NotAuthorized>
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
```
- 대시보드 페이지(`Home`/`Jobs`/`Report`)는 `@attribute [Authorize]`. `Login`은 `[AllowAnonymous]`.

### 3.6 파이프라인 (`Program.cs`)
```csharp
app.UseMiddleware<ApiKeyAuthMiddleware>();   // /api·/mcp Bearer (슬라이스 4)
app.MapGet("/health", ...);
app.MapSentinelApi();
app.MapMcp("/mcp");
app.UseAuthentication();     // ← 추가 (쿠키)
app.UseAuthorization();      // ← 추가
app.UseStaticFiles();
app.UseAntiforgery();
app.MapDashboardAuthEndpoints();   // ← 추가 (POST /login·/logout)
app.MapRazorComponents<App>().AddInteractiveServerRenderMode();
```

---

## 4. 데이터 흐름

```
[Auth:DashboardPassword 설정]
GET / (쿠키 없음) → AuthorizeRouteView → NotAuthorized → /login?returnUrl=/
GET /login → 로그인 폼(익명)
POST /login {password} → FixedTimeEquals → SignInAsync(sentinel.auth 쿠키) → returnUrl|"/"
GET / (쿠키) → [Authorize] 통과 → 대시보드
POST /logout → SignOutAsync → /login
오답 → /login?error=1 → "잘못된 비밀번호"

[미설정] → RouteView → 대시보드 개방(옵트인 off)
```

---

## 5. 오류 처리 / 보안

- 오답 → `/login?error=1`(비밀번호 미포함). 상수시간 비교(타이밍 누출 회피). 비밀번호 무로깅.
- 쿠키: `HttpOnly`, `SameSite=Lax`, `SecurePolicy=SameAsRequest`(HTTPS면 Secure). 로그인 폼은 antiforgery 토큰.
- `returnUrl` open-redirect 방지(`IsLocalUrl`).
- `/health`·`/api`·`/mcp`는 대시보드 인증과 무관(전자는 개방, 후자는 Bearer 유지).

---

## 6. 테스트 전략 (TDD)

**통합** (`DashboardAuthFactory`: `Auth:DashboardPassword` 주입 + fake `IMailSource` + 임시 SQLite;
`CreateClient(AllowAutoRedirect=false)`):
- `GET /` 쿠키 없음 → **302** Location `/login...`.
- `GET /login` → **200**(익명).
- `POST /login` 정답(+antiforgery) → **302** `/` + `Set-Cookie: sentinel.auth=...`.
- `POST /login` 오답 → **302** `/login?error=1`, 인증 쿠키 없음.
- 발급 쿠키로 `GET /` → **200**.
- `POST /logout` → **302** `/login`, 쿠키 만료.
- `GET /health` → **200**(비보호). `GET /api/capabilities` 쿠키 없음 → 여전히 슬라이스 4 규칙(키 미설정이면 200).

**옵트인 OFF 회귀** (`SentinelWebFactory`, 비밀번호 미설정): `GET /` → **200**(개방). 기존 통합/E2E 무수정 통과.

**E2E**: `KestrelWebFactory`는 `Auth:DashboardPassword`를 설정하지 않음 → 대시보드 개방 → 2/2 무영향.

> **실측 검증 필요(Blazor Web App SSR 인증은 .NET 버전 민감)** — 구현 초기에 실제 응답을 관찰해 테스트를
> 맞춘다:
> 1. **미인증 리다이렉트**: `[Authorize]` 페이지에 대한 미인증 `GET /`가 (a) 쿠키 미들웨어 자동 챌린지로
>    302→`/login`이 되는지, (b) `AuthorizeRouteView`의 `NotAuthorized`에서 SSR `NavigateTo(forceLoad)`가
>    던지는 `NavigationException`이 302로 변환되는지 — 어느 경로든 **최종 관찰은 302→/login**. 실제 상태코드를
>    확인해 assert를 고정.
> 2. **antiforgery**: `POST /login` 통합 테스트는 먼저 `GET /login`으로 토큰 쿠키+폼 필드를 얻어 재전송(권장).
>    UseAntiforgery가 폼 토큰을 요구하면 그 경로로, 마찰이 크면 `/login`에 한해 `.DisableAntiforgery()` +
>    SameSite로 대체(토큰 경로 우선).

---

## 7. 범위 (YAGNI)

- **포함**: `DashboardPassword`, 쿠키 인증/인가, `Login.razor`, `/login`·`/logout` 엔드포인트, 라우트 보호
  (조건부), 로그아웃 버튼, 위 테스트, 문서.
- **미포함**: 다중 사용자·역할·해시·잠금·2FA·HTTPS 강제·비번 재설정.

---

## 8. 이후 (참고)

- P1(하드닝) 완전 소진 후 남는 건 P2 새 기능(데스크톱, Discord/이메일 채널, 새 capability, LLM 분류,
  동적 플러그인, ApexCharts) — 각 별도 브레인스토밍.
