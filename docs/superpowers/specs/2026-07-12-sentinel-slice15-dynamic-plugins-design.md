# Sentinel — 슬라이스 15 설계 문서 (동적 플러그인 로딩, P2-5)

- **작성일**: 2026-07-12
- **상태**: 구현 완료 (PR 병합 대기) — 빌드 0/0, 단위/통합 194/194, E2E 2/2. 적대적 검증 통과(spec/correctness Approved, security Approved). 사용자가 P2-5 선택 + 신뢰 모델 "운영자 신뢰 플러그인" 확정.
- **브랜치**: `feat/sentinel-slice15-dynamic-plugins`
- **대상 범위**: 확장 심의 **아키텍처적 완성** — `plugins/` 폴더의 `*.dll`을 `AssemblyLoadContext`로 로드해
  플러그인이 제공하는 `ICapability`를 발견·등록한다. 그러면 슬라이스 1의 자동 노출(REST/MCP/대시보드)이
  **재컴파일 없이** 서드파티 capability에도 적용된다. 옵트인·fail-soft·**운영자 신뢰**.

> `Sentinel.Abstractions`가 의존성 0인 이유(슬라이스 1 설계 B안)가 이 슬라이스에서 결실을 맺는다.

---

## 1. 개요 (What & Why)
지금까지 capability는 솔루션 내 모듈을 컴파일해야 추가됐다. 이 슬라이스는 **외부 DLL**을 런타임에 로드해
`ICapability` 구현을 host DI에 합류시킨다 → `ICapabilityRegistry`가 built-in과 동일하게 노출. 계약 심
(`Sentinel.Abstractions`)만 참조하면 누구나 플러그인을 만들 수 있다.

### 신뢰 모델 (확정: 운영자 신뢰 플러그인)
플러그인은 운영자가 **직접 `plugins/`에 넣은 신뢰 코드**다. **전체 신뢰**로 실행(샌드박스 없음 — .NET엔
실질적 인-프로세스 샌드박스가 없다; CAS 폐지). VS Code 확장·MSBuild 태스크와 동일한 표준 모델. 문서에
**"신뢰하는 플러그인만 설치 — 플러그인은 host가 할 수 있는 모든 것을 할 수 있다"**를 명시. 옵트인(`plugins/`
없으면 미동작), fail-soft(불량 DLL은 경고 로그 + 스킵, host는 계속 실행).

### 비목표
- 샌드박싱/권한 격리, 별도 프로세스 격리(무거움·개인 도구엔 과함). 서명 검증(운영자 신뢰로 충분). 핫 리로드/
  언로드(collectible ALC — 시작 시 1회 스캔이면 충분, YAGNI). 플러그인이 자체 DI 서비스 등록(`IPlugin`
  엔트리포인트 — 향후; 지금은 `ICapability`만). NuGet 의존 해석(플러그인은 자기 폴더에 의존성 동봉).

---

## 2. 아키텍처 결정

### 2.1 공유 계약 ALC (타입 동일성)
- **`PluginLoadContext : AssemblyLoadContext`**(비-collectible) — `AssemblyDependencyResolver`로 플러그인
  **자기 폴더**의 의존성을 해석하되, **공유 계약 어셈블리(`Sentinel.Abstractions`)는 기본 ALC로 위임**
  (`Load`에서 null 반환 → 런타임이 host의 이미 로드된 사본을 제공). 이래야 플러그인의 `ICapability`가 host의
  `ICapability`와 **동일 타입**이 되어 DI/registry가 인식한다. (플러그인이 실수로 `Sentinel.Abstractions.dll`을
  동봉해도 무시 — 두 번째 사본 로드로 인한 타입 불일치 방지.)

### 2.2 로더 2분할 (테스트 용이)
- **`PluginLoader.LoadFromDirectory(dir, logger)`** — 얇은 파일+ALC 파트: `dir`의 `*.dll`을 각각
  `PluginLoadContext`로 로드(파일별 try/catch → fail-soft). 디렉터리 없으면 빈 리스트(옵트인). 로드된
  `Assembly` 리스트 반환.
- **`PluginLoader.DiscoverCapabilities(assemblies, logger)`** — 순수 로직(어셈블리 목록 → `ICapability` 목록):
  각 어셈블리에서 구체 `ICapability` 타입을 반사로 찾아 **`Activator.CreateInstance`**(파라미터리스)로 인스턴스화,
  타입별 try/catch → fail-soft. `ReflectionTypeLoadException`은 로드 가능한 타입만 사용. **DLL 없이 단위
  테스트 가능**(임의 `Assembly` 주입).

### 2.3 플러그인 capability 계약
- 플러그인 `ICapability`는 **public 파라미터리스 생성자**를 가진다(로더가 `Activator.CreateInstance`로 생성).
  실행 시 필요한 서비스(`IReportStore` 등)는 **`CapabilityContext.Services`에서 해석**한다 — `MailAnalyzeCapability`가
  이미 `IReportStore`/`INotifier`/`ILlmClassifier`를 `ctx.Services`로 해석하는 것과 동일 패턴. (생성자 주입이
  필요한 플러그인은 향후 `IPlugin` 엔트리포인트로 — 지금은 비목표.) 파라미터리스가 아니면 인스턴스화 실패 →
  fail-soft 스킵(경고 로그).

### 2.4 중복 id — registry를 fail-soft로 (throw → skip+warn)
플러그인이 있으면 **중복 id가 런타임 현실**이 된다(플러그인이 built-in id 재사용, 두 플러그인 충돌). 현재
`CapabilityRegistry`는 중복 시 **throw**(한 플러그인이 host 전체를 죽임 — fail-soft 위반). 이 슬라이스에서
**첫 등록 우선(first-wins) + 경고 로그 + 스킵**으로 변경(옵셔널 `ILogger` 주입). built-in 모듈이 `AddPlugins`
**앞**에서 등록되므로 built-in이 우선 → 플러그인이 built-in id를 가로챌 수 없다. (스케줄 fail-soft 철학과 일관.)

---

## 3. 컴포넌트

### 3.1 `PluginOptions`
```csharp
namespace Sentinel.Host.Composition;

public sealed class PluginOptions
{
    public const string SectionName = "Plugins";
    public string Directory { get; set; } = "plugins";   // 상대면 AppContext.BaseDirectory 기준, 절대 경로도 허용
}
```

### 3.2 `PluginLoadContext`
```csharp
using System.Reflection;
using System.Runtime.Loader;
namespace Sentinel.Host.Composition;

/// <summary>플러그인 전용 ALC. 자기 폴더 의존성은 해석하되 공유 계약(Sentinel.Abstractions)은 기본 ALC로 위임.</summary>
internal sealed class PluginLoadContext : AssemblyLoadContext
{
    private static readonly HashSet<string> Shared = new(StringComparer.OrdinalIgnoreCase) { "Sentinel.Abstractions" };
    private readonly AssemblyDependencyResolver _resolver;

    public PluginLoadContext(string pluginDllPath) : base(isCollectible: false)
        => _resolver = new AssemblyDependencyResolver(pluginDllPath);

    protected override Assembly? Load(AssemblyName name)
    {
        // 공유 계약 → null 반환 → 기본 ALC가 host의 사본 제공(타입 동일성). 그 외는 플러그인 폴더에서 해석.
        if (name.Name is not null && Shared.Contains(name.Name)) return null;
        var path = _resolver.ResolveAssemblyToPath(name);
        return path is null ? null : LoadFromAssemblyPath(path);
    }
}
```

### 3.3 `PluginLoader`
```csharp
using System.Reflection;
using Microsoft.Extensions.Logging;
using Sentinel.Abstractions;
namespace Sentinel.Host.Composition;

public static class PluginLoader
{
    public static IReadOnlyList<Assembly> LoadFromDirectory(string directory, ILogger logger)
    {
        if (!Directory.Exists(directory)) return Array.Empty<Assembly>();   // 옵트인 no-op
        var loaded = new List<Assembly>();
        foreach (var dll in Directory.EnumerateFiles(directory, "*.dll"))
        {
            try
            {
                var alc = new PluginLoadContext(dll);
                loaded.Add(alc.LoadFromAssemblyPath(dll));
            }
            catch (Exception ex) { logger.LogWarning(ex, "Failed to load plugin assembly {Dll}; skipping.", dll); }
        }
        return loaded;
    }

    public static IReadOnlyList<ICapability> DiscoverCapabilities(IEnumerable<Assembly> assemblies, ILogger logger)
    {
        var caps = new List<ICapability>();
        foreach (var asm in assemblies)
        {
            Type?[] types;
            try { types = asm.GetTypes(); }
            catch (ReflectionTypeLoadException ex) { types = ex.Types; logger.LogWarning(ex, "Partial type load from {Asm}.", asm.GetName().Name); }
            catch (Exception ex) { logger.LogWarning(ex, "Cannot read types from {Asm}; skipping.", asm.GetName().Name); continue; }
            foreach (var t in types)
            {
                if (t is null || !typeof(ICapability).IsAssignableFrom(t) || t.IsAbstract || t.IsInterface) continue;
                try
                {
                    var cap = (ICapability)Activator.CreateInstance(t)!;
                    caps.Add(cap);
                    logger.LogInformation("Loaded plugin capability '{Id}' from {Asm}.", cap.Descriptor.Id, asm.GetName().Name);
                }
                catch (Exception ex) { logger.LogWarning(ex, "Failed to instantiate plugin capability {Type}; skipping.", t.FullName); }
            }
        }
        return caps;
    }
}
```

### 3.4 DI 등록 (`AddPlugins`) + 호스트 배선
```csharp
public static IServiceCollection AddPlugins(this IServiceCollection services, IConfiguration config)
{
    var opts = config.GetSection(PluginOptions.SectionName).Get<PluginOptions>() ?? new PluginOptions();
    var dir = Path.IsPathRooted(opts.Directory) ? opts.Directory : Path.Combine(AppContext.BaseDirectory, opts.Directory);
    using var lf = LoggerFactory.Create(b => b.AddConsole());   // 부트스트랩 로거(호스트 로깅 구성 전)
    var logger = lf.CreateLogger("Sentinel.Plugins");
    var caps = PluginLoader.DiscoverCapabilities(PluginLoader.LoadFromDirectory(dir, logger), logger);
    foreach (var cap in caps) services.AddSingleton<ICapability>(cap);   // 인스턴스 등록(이미 생성됨)
    logger.LogInformation("Loaded {Count} plugin capability(ies) from {Dir}.", caps.Count, dir);
    return services;
}
```
- `SentinelPlatformExtensions.AddSentinelPlatform`에서 **built-in 모듈 등록 뒤**(AddMailModule/AddFilesModule/
  AddNotifications/AddLlmModule 다음), 호스티드 서비스 앞에 `services.AddPlugins(config);` 추가 → built-in이
  first-wins.

### 3.5 `CapabilityRegistry` 변경 (throw → skip+warn)
```csharp
public CapabilityRegistry(IEnumerable<ICapability> capabilities, ILogger<CapabilityRegistry>? logger = null)
{
    var map = new Dictionary<string, ICapability>(StringComparer.Ordinal);
    foreach (var cap in capabilities)
        if (!map.TryAdd(cap.Descriptor.Id, cap))   // 첫 등록 우선
            logger?.LogWarning("Duplicate capability id '{Id}' — keeping the first, skipping the duplicate.", cap.Descriptor.Id);
    _byId = map;
}
```
- 옵셔널 `logger`라 기존 테스트 생성자 호출(`new CapabilityRegistry(caps)`) 무변경. DI가 실제 로거 주입.

---

## 4. 데이터 흐름
```
호스트 시작 → AddSentinelPlatform → (built-in ICapability 등록) → AddPlugins:
   LoadFromDirectory(plugins/) → PluginLoadContext로 각 *.dll 로드(공유 Abstractions)
   → DiscoverCapabilities → ICapability 인스턴스 → services.AddSingleton<ICapability>(instance)
→ CapabilityRegistry(IEnumerable<ICapability>: built-in + plugin, 중복 skip+warn)
→ REST(/api/capabilities)·MCP·대시보드에 플러그인 capability 자동 노출
```

## 5. 오류 처리
- `plugins/` 없음/빈 → no-op(옵트인). 불량/비-PE DLL → 로드 실패 경고 + 스킵. 반사/인스턴스화 실패
  (파라미터리스 아님 등) → 경고 + 스킵. 중복 id → 첫 등록 우선 + 경고. **어떤 경우도 host를 죽이지 않음.**

## 6. 테스트 전략 (TDD)
- **`PluginLoaderDiscoverTests`**(DLL 없이, 인메모리): `DiscoverCapabilities`에 테스트 어셈블리 주입 →
  테스트용 `ICapability`(파라미터리스) 발견; 추상/인터페이스 스킵; 생성자 throw 타입 → 스킵하고 나머지는 발견
  (fail-soft); 빈 입력 → 빈 결과. (테스트 프로젝트에 `SamplePluginCapability`(정상) + `ThrowingPluginCapability`
  (ctor throw) 추가.)
- **`PluginLoaderDirectoryTests`**: 미존재/빈 디렉터리 → 빈 리스트; 가비지 `.dll`(비-PE 바이트) → 스킵(throw 없음).
- **`PluginLoaderRoslynTests`**(공유 계약 실증): Roslyn(`Microsoft.CodeAnalysis.CSharp`)으로 `Sentinel.Abstractions`
  참조하는 최소 플러그인(`plugin.hello`)을 임시 폴더에 컴파일 → `LoadFromDirectory`+`DiscoverCapabilities` →
  capability 1개, `Descriptor.Id=="plugin.hello"`, **host의 `ICapability`로 assignable**(ALC가 Abstractions 공유
  증명). 참조는 TPA 목록(`AppContext.GetData("TRUSTED_PLATFORM_ASSEMBLIES")`) + Abstractions.dll.
- **`CapabilityRegistryTests`**: `Duplicate_ids_throw` → **`Duplicate_ids_skip_first_wins`**(첫 등록 우선, `List()`
  단일, throw 없음)로 교체.
- **통합 `PluginFlowTests`**(`WebApplicationFactory`): 인메모리 config `Plugins:Directory`=임시 폴더(Roslyn 컴파일
  플러그인 포함) → `GET /api/capabilities`에 `plugin.hello` 포함(엔드투엔드: 로드→등록→REST 노출).
- 회귀: `plugins/` 없는 기존 테스트/E2E 무영향(옵트인 no-op).

## 7. 문서 — 플러그인 작성법 (README)
샘플 플러그인 + 빌드/설치 절차 + **신뢰 경고**:
```csharp
// MyPlugin.csproj: classlib, net10.0, <PackageReference/ProjectReference> Sentinel.Abstractions (Private=false 권장)
using System.Text.Json;
using Sentinel.Abstractions;
public sealed class HelloCapability : ICapability
{
    public CapabilityDescriptor Descriptor { get; } =
        new("plugin.hello", "Hello", "샘플 플러그인 capability.", SchemaBuilder.Object());
    public Task<CapabilityResult> ExecuteAsync(CapabilityContext ctx, JsonElement input, CancellationToken ct)
        => Task.FromResult(CapabilityResult.Ok(JsonSerializer.SerializeToElement(new { message = "hello from plugin" })));
}
```
`dotnet build` → 산출 DLL(+의존성)을 host의 `plugins/`에 복사 → host 재시작 → `/api/capabilities`·MCP·대시보드에
자동 등장. **⚠️ 플러그인은 전체 신뢰로 실행된다 — 신뢰하는 플러그인만 설치할 것.**

## 8. 범위 (YAGNI) & 이후
- **포함**: `PluginOptions`/`PluginLoadContext`/`PluginLoader`/`AddPlugins` + registry fail-soft 변경 + 호스트 배선
  + 위 테스트 + README 플러그인 가이드 + 문서.
- **미포함**: 샌드박스, 서명 검증, collectible/핫 리로드, `IPlugin` 서비스 등록 엔트리포인트, 생성자 주입 플러그인.
- **이후 P2(대형)**: P2-1 데스크톱 클라이언트(마지막 남은 항목).
