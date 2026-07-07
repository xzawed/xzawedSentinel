# Sentinel 슬라이스 1 구현 계획 (WBS + TDD)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** IMAP 메일함을 분석해 발신자/도메인·주제/키워드 통계 리포트를 생성하고, 이를 REST·MCP·웹 대시보드로 노출하는 개인용 확장형 자동화 플랫폼의 첫 수직 슬라이스를 만든다.

**Architecture:** `ICapability` 하나로 등록하면 REST 엔드포인트·MCP 툴·대시보드 카드에 자동 노출되는 인프로세스 모듈러 모놀리스. 상시 실행 `Sentinel.Host`(ASP.NET Core)가 Channel 기반 잡 큐 + BackgroundService 워커/스케줄러를 돌리고, 첫 기능 모듈 `mail.analyze`가 MailKit로 헤더만 읽어 `MailAnalyzer`(순수 함수)로 통계를 계산한 뒤 EF Core+SQLite에 리포트를 영속한다.

**Tech Stack:** .NET 10 / C# 14 · ASP.NET Core (Minimal API + Blazor Server) · ModelContextProtocol.AspNetCore 1.4.0 · MailKit 4.17.0 · EF Core 10.0.9 (SQLite) · Cronos 0.13.0 · xUnit v2 · Microsoft.AspNetCore.Mvc.Testing · Microsoft.Playwright.Xunit 1.61.0

---

## Global Constraints

이 섹션의 값은 **모든 Task에 암묵적으로 적용**된다.

- **런타임/언어**: `net10.0`, `Nullable=enable`, `ImplicitUsings=enable`, `TreatWarningsAsErrors=true` (루트 `Directory.Build.props`에서 일괄 적용). SDK는 설치 확인된 **10.0.102**.
- **Central Package Management(CPM)**: 모든 버전은 루트 `Directory.Packages.props`에만 기재. **csproj의 `<PackageReference>`에는 `Version=` 금지** (NU1008 오류). 템플릿이 심어놓는 인라인 버전은 스캐폴드 직후 반드시 제거해 중앙 파일로 이동.
- **솔루션 파일**: `.slnx`(XML, .NET 10 기본).
- **프로젝트 의존성 규칙**: `Abstractions`(무의존) ← `Core` ← {`Infrastructure`, `Modules.Mail`} ← `Host`. **모듈은 오직 `Abstractions`(+필요 시 `Core`)에만 의존**하며 Host/EF에 결합 금지.
- **보안**: IMAP 자격증명 등 비밀은 저장소에 절대 커밋 금지. dev는 user-secrets, 실사용은 DPAPI/Windows 자격증명. `.gitignore`가 `*.db`, `appsettings.*.Local.json`, `secrets.json`을 제외함.
- **DB 경로**: `Environment.SpecialFolder.LocalApplicationData`/`xzawedSentinel/sentinel.db`. 폴더는 `Directory.CreateDirectory`로 먼저 생성.
- **테스트 프레임워크**: xUnit **v2**(in-box `xunit` 템플릿). Playwright는 `Microsoft.Playwright.Xunit`(v2 변형).
- **패키지 버전 (2026-07 스냅샷, 핀 고정)**:
  | 패키지 | 버전 |
  |---|---|
  | `ModelContextProtocol.AspNetCore` | 1.4.0 |
  | `ModelContextProtocol` (클라이언트, 테스트) | 1.4.0 |
  | `MailKit` | 4.17.0 |
  | `Microsoft.EntityFrameworkCore.Sqlite` | 10.0.9 |
  | `Microsoft.EntityFrameworkCore.Design` | 10.0.9 (`PrivateAssets=all`) |
  | `dotnet-ef` (글로벌 툴) | 10.0.9 |
  | `Cronos` | 0.13.0 |
  | `Microsoft.AspNetCore.Mvc.Testing` | 10.0.9 |
  | `Microsoft.Playwright.Xunit` | 1.61.0 |
  | `xunit` / `xunit.runner.visualstudio` / `Microsoft.NET.Test.Sdk` | 2.9.3 / 3.1.4 / 17.14.1 |
- **커밋 규칙**: 각 Task의 마지막 스텝에서 커밋. 메시지 말미에 `Co-Authored-By: Claude Opus 4.8 (1M context) <noreply@anthropic.com>` 포함.
- **차트**: 슬라이스 1은 외부 차트 라이브러리 없이 **인라인 SVG 막대차트**(자체 포함, SSR 동작).

---

## WBS 개요 (Phase → Work Package → Task)

| Phase | Work Package | Tasks |
|---|---|---|
| **P0 기반** | 0.1 솔루션 스캐폴드 | T0.1 |
| | 0.2 CPM·공통 props·빌드 그린 | T0.2 |
| **P1 계약** | 1.1 ICapability 심 | T1.1, T1.2 |
| **P2 코어** | 2.1 도메인·상태머신 | T2.1 |
| | 2.2 Capability 레지스트리 | T2.2 |
| | 2.3 잡 큐 + 워커 | T2.3, T2.4 |
| | 2.4 스케줄러(Cronos) | T2.5 |
| **P3 인프라** | 3.1 DbContext·엔티티 | T3.1 |
| | 3.2 리포지토리(잡/리포트 저장) | T3.2 |
| | 3.3 마이그레이션·시작 마이그레이터 | T3.3 |
| **P4 메일 모듈** | 4.1 IMailSource·ImapMailSource | T4.1, T4.2 |
| | 4.2 MailAnalyzer(순수) | T4.3, T4.4 |
| | 4.3 MailAnalyzeCapability | T4.5 |
| **P5 Host** | 5.1 부트스트랩·DI·호스티드 서비스 | T5.1 |
| | 5.2 REST API | T5.2 |
| | 5.3 MCP 서버 | T5.3 |
| | 5.4 Blazor 대시보드 | T5.4, T5.5 |
| **P6 테스트** | 6.1 통합(WebApplicationFactory) | T6.1 |
| | 6.2 E2E 대시보드(Playwright) | T6.2 |
| | 6.3 E2E MCP 클라이언트 | T6.3 |
| **P7 문서** | 7.1 CLAUDE.md·README | T7.1 |

> 실행 순서는 위 Task 번호 순. 각 Task는 독립적으로 테스트 가능한 산출물로 끝난다.

---

# Phase 0 — 기반 (Repo & Solution Foundation)

## Task 0.1: 6-프로젝트 솔루션 스캐폴드

**Files:**
- Create: `Sentinel.slnx`
- Create: `src/Sentinel.Abstractions/`, `src/Sentinel.Core/`, `src/Sentinel.Infrastructure/`, `src/Sentinel.Modules.Mail/`, `src/Sentinel.Host/`, `tests/Sentinel.Tests/` (각 프로젝트 스캐폴드)

**Interfaces:**
- Consumes: 없음 (그린필드)
- Produces: 빌드되는 빈 솔루션 골격. 이후 모든 Task가 이 프로젝트들에 코드를 추가.

- [ ] **Step 1: 프로젝트 스캐폴드 (루트 `d:\Source\xzawedSentinel`에서 실행)**

```bash
dotnet new sln -n Sentinel
dotnet new classlib -n Sentinel.Abstractions   -o src/Sentinel.Abstractions   -f net10.0
dotnet new classlib -n Sentinel.Core           -o src/Sentinel.Core           -f net10.0
dotnet new classlib -n Sentinel.Infrastructure -o src/Sentinel.Infrastructure -f net10.0
dotnet new classlib -n Sentinel.Modules.Mail   -o src/Sentinel.Modules.Mail   -f net10.0
dotnet new web       -n Sentinel.Host          -o src/Sentinel.Host           -f net10.0
dotnet new xunit     -n Sentinel.Tests         -o tests/Sentinel.Tests        -f net10.0
```

- [ ] **Step 2: 솔루션에 추가 + 프로젝트 참조 연결**

```bash
dotnet sln Sentinel.slnx add \
  src/Sentinel.Abstractions src/Sentinel.Core src/Sentinel.Infrastructure \
  src/Sentinel.Modules.Mail src/Sentinel.Host tests/Sentinel.Tests

dotnet add src/Sentinel.Core reference src/Sentinel.Abstractions
dotnet add src/Sentinel.Infrastructure reference src/Sentinel.Abstractions src/Sentinel.Core
dotnet add src/Sentinel.Modules.Mail reference src/Sentinel.Abstractions src/Sentinel.Core
dotnet add src/Sentinel.Host reference src/Sentinel.Core src/Sentinel.Infrastructure src/Sentinel.Modules.Mail
dotnet add tests/Sentinel.Tests reference src/Sentinel.Core src/Sentinel.Abstractions src/Sentinel.Modules.Mail src/Sentinel.Infrastructure
```

- [ ] **Step 3: 템플릿이 생성한 더미 클래스 제거**

```bash
rm -f src/Sentinel.Abstractions/Class1.cs src/Sentinel.Core/Class1.cs \
      src/Sentinel.Infrastructure/Class1.cs src/Sentinel.Modules.Mail/Class1.cs
```

- [ ] **Step 4: 빌드로 골격 확인**

Run: `dotnet build Sentinel.slnx`
Expected: 빌드 성공(경고 있을 수 있음 — 다음 Task에서 CPM/props로 정리). `.slnx`가 생성되고 6개 프로젝트가 모두 컴파일됨.

- [ ] **Step 5: 커밋**

```bash
git add Sentinel.slnx src/ tests/
git commit -m "chore: scaffold 6-project .NET 10 solution (Sentinel)"
```

---

## Task 0.2: 공통 빌드 props + CPM + 빌드 그린

**Files:**
- Create: `Directory.Build.props`
- Create: `Directory.Packages.props`
- Modify: `tests/Sentinel.Tests/Sentinel.Tests.csproj` (인라인 버전 제거)
- Modify: 각 `*.csproj` (중복 `TargetFramework` 제거)

**Interfaces:**
- Consumes: T0.1의 솔루션
- Produces: 경고 0 · CPM 적용 · 공통 컴파일 설정. 이후 모든 패키지는 `Directory.Packages.props`에만 버전 기재.

- [ ] **Step 1: 루트 `Directory.Build.props` 작성**

```xml
<Project>
  <PropertyGroup>
    <TargetFramework>net10.0</TargetFramework>
    <Nullable>enable</Nullable>
    <ImplicitUsings>enable</ImplicitUsings>
    <TreatWarningsAsErrors>true</TreatWarningsAsErrors>
  </PropertyGroup>
</Project>
```

> `EnforceCodeStyleInBuild`은 의도적으로 제외한다: `TreatWarningsAsErrors`와 겹치면 IDE0005(불필요 using) 등 스타일 진단이 빌드를 깨 TDD 그린 리듬을 방해할 수 있다. 실제 컴파일러 경고만 오류로 승격한다.

- [ ] **Step 2: 루트 `Directory.Packages.props` 작성 (초기 — 테스트 패키지만)**

```xml
<Project>
  <PropertyGroup>
    <ManagePackageVersionsCentrally>true</ManagePackageVersionsCentrally>
    <CentralPackageTransitivePinningEnabled>true</CentralPackageTransitivePinningEnabled>
  </PropertyGroup>
  <ItemGroup>
    <PackageVersion Include="Microsoft.NET.Test.Sdk" Version="17.14.1" />
    <PackageVersion Include="xunit" Version="2.9.3" />
    <PackageVersion Include="xunit.runner.visualstudio" Version="3.1.4" />
    <PackageVersion Include="coverlet.collector" Version="6.0.4" />
  </ItemGroup>
</Project>
```

> 이후 Task들이 여기에 `PackageVersion` 항목을 추가한다(MailKit, EF Core, MCP, Cronos, Mvc.Testing, Playwright 등 — Global Constraints 표 참조).

- [ ] **Step 3: 개별 csproj에서 중복 속성/인라인 버전 제거**

각 `*.csproj`의 `<PropertyGroup>`에서 `TargetFramework`/`Nullable`/`ImplicitUsings` 라인을 제거(루트 props가 제공). `tests/Sentinel.Tests/Sentinel.Tests.csproj`의 `<PackageReference>`에서 **모든 `Version=` 속성 제거**. 예:

```xml
<!-- tests/Sentinel.Tests/Sentinel.Tests.csproj — PackageReference는 Version 없이 -->
<ItemGroup>
  <PackageReference Include="Microsoft.NET.Test.Sdk" />
  <PackageReference Include="xunit" />
  <PackageReference Include="xunit.runner.visualstudio" />
  <PackageReference Include="coverlet.collector" />
</ItemGroup>
```

- [ ] **Step 4: 클린 빌드로 경고 0 확인**

Run: `dotnet build Sentinel.slnx -warnaserror`
Expected: **0 Warning, 0 Error**. NU1008(버전 중복)이나 CS 경고가 없어야 함.

- [ ] **Step 5: 커밋**

```bash
git add Directory.Build.props Directory.Packages.props src/ tests/
git commit -m "chore: enable Central Package Management + shared build props (0 warnings)"
```

---

# Phase 1 — 계약 (`Sentinel.Abstractions`)

## Task 1.1: ICapability 계약 + DTO

**Files:**
- Create: `src/Sentinel.Abstractions/CapabilityStatus.cs`
- Create: `src/Sentinel.Abstractions/CapabilityDescriptor.cs`
- Create: `src/Sentinel.Abstractions/CapabilityResult.cs`
- Create: `src/Sentinel.Abstractions/CapabilityContext.cs`
- Create: `src/Sentinel.Abstractions/ICapability.cs`
- Test: `tests/Sentinel.Tests/Abstractions/CapabilityResultTests.cs`

**Interfaces:**
- Consumes: 없음
- Produces:
  - `CapabilityDescriptor(string Id, string Name, string Description, JsonElement InputSchema)`
  - `enum CapabilityStatus { Succeeded, Failed }`
  - `CapabilityResult(CapabilityStatus Status, JsonElement? Output, string? ArtifactId, string? Error)` + 팩토리 `Ok(...)`, `Fail(string)`
  - `CapabilityContext { ILogger Logger; IServiceProvider Services }`
  - `ICapability { CapabilityDescriptor Descriptor; Task<CapabilityResult> ExecuteAsync(CapabilityContext ctx, JsonElement input, CancellationToken ct) }`

> `Sentinel.Abstractions`는 로깅 계약(`ILogger`)을 위해 `Microsoft.Extensions.Logging.Abstractions`만 참조한다. 먼저 패키지 추가:
> - `Directory.Packages.props`에 `<PackageVersion Include="Microsoft.Extensions.Logging.Abstractions" Version="10.0.0" />` 추가
> - `dotnet add src/Sentinel.Abstractions package Microsoft.Extensions.Logging.Abstractions`

- [ ] **Step 1: 실패 테스트 작성**

```csharp
// tests/Sentinel.Tests/Abstractions/CapabilityResultTests.cs
using System.Text.Json;
using Sentinel.Abstractions;
using Xunit;

namespace Sentinel.Tests.Abstractions;

public class CapabilityResultTests
{
    [Fact]
    public void Ok_sets_succeeded_status_and_no_error()
    {
        var output = JsonSerializer.SerializeToElement(new { count = 3 });
        var result = CapabilityResult.Ok(output, artifactId: "report-1");

        Assert.Equal(CapabilityStatus.Succeeded, result.Status);
        Assert.Equal("report-1", result.ArtifactId);
        Assert.Null(result.Error);
        Assert.Equal(3, result.Output!.Value.GetProperty("count").GetInt32());
    }

    [Fact]
    public void Fail_sets_failed_status_and_error_message()
    {
        var result = CapabilityResult.Fail("boom");

        Assert.Equal(CapabilityStatus.Failed, result.Status);
        Assert.Equal("boom", result.Error);
        Assert.Null(result.Output);
        Assert.Null(result.ArtifactId);
    }
}
```

- [ ] **Step 2: 실패 확인**

Run: `dotnet test tests/Sentinel.Tests --filter FullyQualifiedName~CapabilityResultTests`
Expected: 컴파일 실패("CapabilityResult 형식을 찾을 수 없음").

- [ ] **Step 3: 계약 타입 구현**

```csharp
// src/Sentinel.Abstractions/CapabilityStatus.cs
namespace Sentinel.Abstractions;
public enum CapabilityStatus { Succeeded, Failed }
```

```csharp
// src/Sentinel.Abstractions/CapabilityDescriptor.cs
using System.Text.Json;
namespace Sentinel.Abstractions;

/// <summary>기능의 자기서술. InputSchema는 JSON Schema 2020-12 (type:"object").</summary>
public sealed record CapabilityDescriptor(
    string Id, string Name, string Description, JsonElement InputSchema);
```

```csharp
// src/Sentinel.Abstractions/CapabilityResult.cs
using System.Text.Json;
namespace Sentinel.Abstractions;

public sealed record CapabilityResult(
    CapabilityStatus Status, JsonElement? Output, string? ArtifactId, string? Error)
{
    public static CapabilityResult Ok(JsonElement? output = null, string? artifactId = null)
        => new(CapabilityStatus.Succeeded, output, artifactId, null);

    public static CapabilityResult Fail(string error)
        => new(CapabilityStatus.Failed, null, null, error);
}
```

```csharp
// src/Sentinel.Abstractions/CapabilityContext.cs
using Microsoft.Extensions.Logging;
namespace Sentinel.Abstractions;

/// <summary>실행 시 기능에 주입되는 컨텍스트(로거 + 스코프된 서비스 접근).</summary>
public sealed class CapabilityContext
{
    public required ILogger Logger { get; init; }
    public required IServiceProvider Services { get; init; }
}
```

```csharp
// src/Sentinel.Abstractions/ICapability.cs
using System.Text.Json;
namespace Sentinel.Abstractions;

/// <summary>플랫폼 확장 심. 구현체를 DI에 등록하면 REST·MCP·대시보드에 자동 노출된다.</summary>
public interface ICapability
{
    CapabilityDescriptor Descriptor { get; }
    Task<CapabilityResult> ExecuteAsync(CapabilityContext ctx, JsonElement input, CancellationToken ct);
}
```

- [ ] **Step 4: 통과 확인**

Run: `dotnet test tests/Sentinel.Tests --filter FullyQualifiedName~CapabilityResultTests`
Expected: 2 tests PASS.

- [ ] **Step 5: 커밋**

```bash
git add src/Sentinel.Abstractions tests/Sentinel.Tests Directory.Packages.props src/Sentinel.Abstractions/Sentinel.Abstractions.csproj
git commit -m "feat(abstractions): add ICapability contract + result/descriptor/context DTOs"
```

---

## Task 1.2: 파라미터 스키마 헬퍼

**Files:**
- Create: `src/Sentinel.Abstractions/SchemaBuilder.cs`
- Test: `tests/Sentinel.Tests/Abstractions/SchemaBuilderTests.cs`

**Interfaces:**
- Consumes: 없음
- Produces: `SchemaBuilder.Object(params (string name, string type, bool required, string? description)[] props)` → JSON Schema 2020-12 `JsonElement` (type:"object", properties, required). MCP·REST·대시보드가 공용으로 사용.

> MCP의 `Tool.InputSchema` 세터는 object 스키마가 아니면 `ArgumentException`을 던진다. 이 헬퍼는 항상 `"type":"object"`를 보장한다.

- [ ] **Step 1: 실패 테스트 작성**

```csharp
// tests/Sentinel.Tests/Abstractions/SchemaBuilderTests.cs
using System.Text.Json;
using Sentinel.Abstractions;
using Xunit;

namespace Sentinel.Tests.Abstractions;

public class SchemaBuilderTests
{
    [Fact]
    public void Object_builds_2020_12_object_schema_with_required_list()
    {
        JsonElement schema = SchemaBuilder.Object(
            ("account", "string", true, "설정 키"),
            ("topN", "integer", false, "상위 N"));

        Assert.Equal("object", schema.GetProperty("type").GetString());
        Assert.Equal("string", schema.GetProperty("properties").GetProperty("account").GetProperty("type").GetString());
        var required = schema.GetProperty("required").EnumerateArray().Select(e => e.GetString()).ToArray();
        Assert.Contains("account", required);
        Assert.DoesNotContain("topN", required);
    }
}
```

- [ ] **Step 2: 실패 확인**

Run: `dotnet test tests/Sentinel.Tests --filter FullyQualifiedName~SchemaBuilderTests`
Expected: 컴파일 실패("SchemaBuilder 없음").

- [ ] **Step 3: 구현**

```csharp
// src/Sentinel.Abstractions/SchemaBuilder.cs
using System.Text.Json;
using System.Text.Json.Nodes;
namespace Sentinel.Abstractions;

/// <summary>기능 파라미터용 JSON Schema 2020-12 object 스키마 빌더.</summary>
public static class SchemaBuilder
{
    public static JsonElement Object(params (string Name, string Type, bool Required, string? Description)[] props)
    {
        var properties = new JsonObject();
        var required = new JsonArray();
        foreach (var (name, type, isRequired, description) in props)
        {
            var prop = new JsonObject { ["type"] = type };
            if (description is not null) prop["description"] = description;
            properties[name] = prop;
            if (isRequired) required.Add(name);
        }
        var root = new JsonObject
        {
            ["$schema"] = "https://json-schema.org/draft/2020-12/schema",
            ["type"] = "object",
            ["properties"] = properties,
            ["required"] = required,
            ["additionalProperties"] = false,
        };
        // JsonObject -> JsonElement (독립 복제; 원본 노드 수명과 분리)
        return JsonSerializer.SerializeToElement(root);
    }
}
```

- [ ] **Step 4: 통과 확인**

Run: `dotnet test tests/Sentinel.Tests --filter FullyQualifiedName~SchemaBuilderTests`
Expected: PASS.

- [ ] **Step 5: 커밋**

```bash
git add src/Sentinel.Abstractions tests/Sentinel.Tests
git commit -m "feat(abstractions): add SchemaBuilder for capability input schemas"
```

---

# Phase 2 — 코어 (`Sentinel.Core`)

## Task 2.1: 도메인 모델 + 실행 상태

**Files:**
- Create: `src/Sentinel.Core/Jobs/RunStatus.cs`
- Create: `src/Sentinel.Core/Jobs/JobRun.cs`
- Create: `src/Sentinel.Core/Jobs/JobItem.cs`
- Test: `tests/Sentinel.Tests/Core/JobRunTests.cs`

**Interfaces:**
- Consumes: 없음
- Produces:
  - `enum RunStatus { Queued, Running, Succeeded, Failed }`
  - `class JobRun { Guid Id; string CapabilityId; string InputJson; RunStatus Status; DateTimeOffset CreatedAt; DateTimeOffset? StartedAt; DateTimeOffset? FinishedAt; string? Error; string? ReportId }` + `MarkRunning(now)`, `MarkSucceeded(now, reportId)`, `MarkFailed(now, error)`
  - `record JobItem(Guid RunId, string CapabilityId, JsonElement Input)`

- [ ] **Step 1: 실패 테스트 작성**

```csharp
// tests/Sentinel.Tests/Core/JobRunTests.cs
using Sentinel.Core.Jobs;
using Xunit;

namespace Sentinel.Tests.Core;

public class JobRunTests
{
    [Fact]
    public void New_run_starts_queued()
    {
        var run = JobRun.Create("mail.analyze", "{}", new DateTimeOffset(2026, 7, 7, 9, 0, 0, TimeSpan.Zero));
        Assert.Equal(RunStatus.Queued, run.Status);
        Assert.NotEqual(Guid.Empty, run.Id);
        Assert.Null(run.StartedAt);
    }

    [Fact]
    public void MarkSucceeded_sets_status_report_and_finished_time()
    {
        var t0 = new DateTimeOffset(2026, 7, 7, 9, 0, 0, TimeSpan.Zero);
        var run = JobRun.Create("mail.analyze", "{}", t0);

        run.MarkRunning(t0.AddSeconds(1));
        run.MarkSucceeded(t0.AddSeconds(5), reportId: "rep-1");

        Assert.Equal(RunStatus.Succeeded, run.Status);
        Assert.Equal("rep-1", run.ReportId);
        Assert.Equal(t0.AddSeconds(1), run.StartedAt);
        Assert.Equal(t0.AddSeconds(5), run.FinishedAt);
        Assert.Null(run.Error);
    }

    [Fact]
    public void MarkFailed_captures_error()
    {
        var t0 = new DateTimeOffset(2026, 7, 7, 9, 0, 0, TimeSpan.Zero);
        var run = JobRun.Create("mail.analyze", "{}", t0);
        run.MarkRunning(t0);
        run.MarkFailed(t0.AddSeconds(2), "imap down");

        Assert.Equal(RunStatus.Failed, run.Status);
        Assert.Equal("imap down", run.Error);
        Assert.Equal(t0.AddSeconds(2), run.FinishedAt);
    }
}
```

- [ ] **Step 2: 실패 확인**

Run: `dotnet test tests/Sentinel.Tests --filter FullyQualifiedName~JobRunTests`
Expected: 컴파일 실패.

- [ ] **Step 3: 구현**

```csharp
// src/Sentinel.Core/Jobs/RunStatus.cs
namespace Sentinel.Core.Jobs;
public enum RunStatus { Queued, Running, Succeeded, Failed }
```

```csharp
// src/Sentinel.Core/Jobs/JobRun.cs
namespace Sentinel.Core.Jobs;

/// <summary>기능 1회 실행의 영속 상태(대시보드/REST가 조회).</summary>
public sealed class JobRun
{
    public Guid Id { get; private set; }
    public string CapabilityId { get; private set; } = "";
    public string InputJson { get; private set; } = "";
    public RunStatus Status { get; private set; }
    public DateTimeOffset CreatedAt { get; private set; }
    public DateTimeOffset? StartedAt { get; private set; }
    public DateTimeOffset? FinishedAt { get; private set; }
    public string? Error { get; private set; }
    public string? ReportId { get; private set; }

    private JobRun() { } // EF Core

    public static JobRun Create(string capabilityId, string inputJson, DateTimeOffset now) => new()
    {
        Id = Guid.NewGuid(),
        CapabilityId = capabilityId,
        InputJson = inputJson,
        Status = RunStatus.Queued,
        CreatedAt = now,
    };

    public void MarkRunning(DateTimeOffset now) { Status = RunStatus.Running; StartedAt = now; }

    public void MarkSucceeded(DateTimeOffset now, string? reportId)
    { Status = RunStatus.Succeeded; FinishedAt = now; ReportId = reportId; }

    public void MarkFailed(DateTimeOffset now, string error)
    { Status = RunStatus.Failed; FinishedAt = now; Error = error; }
}
```

```csharp
// src/Sentinel.Core/Jobs/JobItem.cs
using System.Text.Json;
namespace Sentinel.Core.Jobs;

/// <summary>큐에 실리는 실행 단위(경량, 인메모리).</summary>
public sealed record JobItem(Guid RunId, string CapabilityId, JsonElement Input);
```

- [ ] **Step 4: 통과 확인**

Run: `dotnet test tests/Sentinel.Tests --filter FullyQualifiedName~JobRunTests`
Expected: 3 tests PASS.

- [ ] **Step 5: 커밋**

```bash
git add src/Sentinel.Core tests/Sentinel.Tests
git commit -m "feat(core): add JobRun state machine + JobItem/RunStatus domain"
```

---

## Task 2.2: Capability 레지스트리

**Files:**
- Create: `src/Sentinel.Core/Capabilities/ICapabilityRegistry.cs`
- Create: `src/Sentinel.Core/Capabilities/CapabilityRegistry.cs`
- Test: `tests/Sentinel.Tests/Core/CapabilityRegistryTests.cs`
- Create (test helper): `tests/Sentinel.Tests/Fakes/FakeCapability.cs`

**Interfaces:**
- Consumes: `ICapability`, `CapabilityDescriptor` (Abstractions)
- Produces:
  - `interface ICapabilityRegistry { IReadOnlyList<CapabilityDescriptor> List(); bool TryGet(string id, out ICapability capability) }`
  - `CapabilityRegistry(IEnumerable<ICapability>)` — id로 인덱싱, 중복 id는 예외.
  - 테스트 헬퍼 `FakeCapability(string id, Func<JsonElement, CapabilityResult> handler)`.

- [ ] **Step 1: 테스트 헬퍼 작성**

```csharp
// tests/Sentinel.Tests/Fakes/FakeCapability.cs
using System.Text.Json;
using Sentinel.Abstractions;

namespace Sentinel.Tests.Fakes;

public sealed class FakeCapability : ICapability
{
    private readonly Func<JsonElement, CapabilityResult> _handler;
    public CapabilityDescriptor Descriptor { get; }

    public FakeCapability(string id, Func<JsonElement, CapabilityResult>? handler = null)
    {
        Descriptor = new CapabilityDescriptor(id, id, $"fake {id}", SchemaBuilder.Object());
        _handler = handler ?? (_ => CapabilityResult.Ok());
    }

    public Task<CapabilityResult> ExecuteAsync(CapabilityContext ctx, JsonElement input, CancellationToken ct)
        => Task.FromResult(_handler(input));
}
```

- [ ] **Step 2: 실패 테스트 작성**

```csharp
// tests/Sentinel.Tests/Core/CapabilityRegistryTests.cs
using Sentinel.Core.Capabilities;
using Sentinel.Tests.Fakes;
using Xunit;

namespace Sentinel.Tests.Core;

public class CapabilityRegistryTests
{
    [Fact]
    public void List_returns_descriptor_per_registered_capability()
    {
        var reg = new CapabilityRegistry(new[] { new FakeCapability("a"), new FakeCapability("b") });
        var ids = reg.List().Select(d => d.Id).OrderBy(x => x).ToArray();
        Assert.Equal(new[] { "a", "b" }, ids);
    }

    [Fact]
    public void TryGet_returns_capability_by_id()
    {
        var cap = new FakeCapability("mail.analyze");
        var reg = new CapabilityRegistry(new[] { cap });
        Assert.True(reg.TryGet("mail.analyze", out var found));
        Assert.Same(cap, found);
    }

    [Fact]
    public void TryGet_unknown_id_returns_false()
    {
        var reg = new CapabilityRegistry(new[] { new FakeCapability("a") });
        Assert.False(reg.TryGet("nope", out _));
    }

    [Fact]
    public void Duplicate_ids_throw()
    {
        Assert.Throws<InvalidOperationException>(
            () => new CapabilityRegistry(new[] { new FakeCapability("dup"), new FakeCapability("dup") }));
    }
}
```

- [ ] **Step 3: 실패 확인**

Run: `dotnet test tests/Sentinel.Tests --filter FullyQualifiedName~CapabilityRegistryTests`
Expected: 컴파일 실패.

- [ ] **Step 4: 구현**

```csharp
// src/Sentinel.Core/Capabilities/ICapabilityRegistry.cs
using System.Diagnostics.CodeAnalysis;
using Sentinel.Abstractions;
namespace Sentinel.Core.Capabilities;

public interface ICapabilityRegistry
{
    IReadOnlyList<CapabilityDescriptor> List();
    bool TryGet(string id, [NotNullWhen(true)] out ICapability? capability);
}
```

```csharp
// src/Sentinel.Core/Capabilities/CapabilityRegistry.cs
using System.Diagnostics.CodeAnalysis;
using Sentinel.Abstractions;
namespace Sentinel.Core.Capabilities;

public sealed class CapabilityRegistry : ICapabilityRegistry
{
    private readonly IReadOnlyDictionary<string, ICapability> _byId;

    public CapabilityRegistry(IEnumerable<ICapability> capabilities)
    {
        var map = new Dictionary<string, ICapability>(StringComparer.Ordinal);
        foreach (var cap in capabilities)
        {
            if (!map.TryAdd(cap.Descriptor.Id, cap))
                throw new InvalidOperationException($"Duplicate capability id: {cap.Descriptor.Id}");
        }
        _byId = map;
    }

    public IReadOnlyList<CapabilityDescriptor> List()
        => _byId.Values.Select(c => c.Descriptor).ToList();

    public bool TryGet(string id, [NotNullWhen(true)] out ICapability? capability)
        => _byId.TryGetValue(id, out capability);
}
```

- [ ] **Step 5: 통과 확인 + 커밋**

Run: `dotnet test tests/Sentinel.Tests --filter FullyQualifiedName~CapabilityRegistryTests`
Expected: 4 tests PASS.

```bash
git add src/Sentinel.Core tests/Sentinel.Tests
git commit -m "feat(core): add capability registry (id lookup, duplicate detection)"
```

---

## Task 2.3: 잡 큐 (Channel 기반)

**Files:**
- Create: `src/Sentinel.Core/Jobs/IJobQueue.cs`
- Create: `src/Sentinel.Core/Jobs/ChannelJobQueue.cs`
- Test: `tests/Sentinel.Tests/Core/ChannelJobQueueTests.cs`

**Interfaces:**
- Consumes: `JobItem`
- Produces:
  - `interface IJobQueue { ValueTask EnqueueAsync(JobItem item, CancellationToken ct = default); IAsyncEnumerable<JobItem> DequeueAllAsync(CancellationToken ct) }`
  - `ChannelJobQueue` — `Channel.CreateUnbounded<JobItem>(SingleReader=true)`. 온디맨드(REST/MCP) 호출과 스케줄러가 동일 큐에 기록, 단일 워커가 소비.

- [ ] **Step 1: 실패 테스트 작성**

```csharp
// tests/Sentinel.Tests/Core/ChannelJobQueueTests.cs
using System.Text.Json;
using Sentinel.Core.Jobs;
using Xunit;

namespace Sentinel.Tests.Core;

public class ChannelJobQueueTests
{
    [Fact]
    public async Task Enqueued_items_are_dequeued_in_fifo_order()
    {
        var q = new ChannelJobQueue();
        var a = new JobItem(Guid.NewGuid(), "a", default);
        var b = new JobItem(Guid.NewGuid(), "b", default);
        await q.EnqueueAsync(a);
        await q.EnqueueAsync(b);

        using var cts = new CancellationTokenSource(TimeSpan.FromSeconds(5));
        var seen = new List<string>();
        await foreach (var item in q.DequeueAllAsync(cts.Token))
        {
            seen.Add(item.CapabilityId);
            if (seen.Count == 2) break;
        }
        Assert.Equal(new[] { "a", "b" }, seen);
    }
}
```

- [ ] **Step 2: 실패 확인**

Run: `dotnet test tests/Sentinel.Tests --filter FullyQualifiedName~ChannelJobQueueTests`
Expected: 컴파일 실패.

- [ ] **Step 3: 구현**

```csharp
// src/Sentinel.Core/Jobs/IJobQueue.cs
namespace Sentinel.Core.Jobs;

public interface IJobQueue
{
    ValueTask EnqueueAsync(JobItem item, CancellationToken ct = default);
    IAsyncEnumerable<JobItem> DequeueAllAsync(CancellationToken ct);
}
```

```csharp
// src/Sentinel.Core/Jobs/ChannelJobQueue.cs
using System.Threading.Channels;
namespace Sentinel.Core.Jobs;

/// <summary>인메모리 단일소비자 큐. 스케줄러·온디맨드 호출이 동일 인스턴스에 기록.</summary>
public sealed class ChannelJobQueue : IJobQueue
{
    private readonly Channel<JobItem> _channel =
        Channel.CreateUnbounded<JobItem>(new UnboundedChannelOptions { SingleReader = true });

    public ValueTask EnqueueAsync(JobItem item, CancellationToken ct = default)
        => _channel.Writer.WriteAsync(item, ct);

    public IAsyncEnumerable<JobItem> DequeueAllAsync(CancellationToken ct)
        => _channel.Reader.ReadAllAsync(ct);
}
```

- [ ] **Step 4: 통과 확인 + 커밋**

Run: `dotnet test tests/Sentinel.Tests --filter FullyQualifiedName~ChannelJobQueueTests`
Expected: PASS.

```bash
git add src/Sentinel.Core tests/Sentinel.Tests
git commit -m "feat(core): add Channel-based single-reader job queue"
```

---

## Task 2.4: 잡 실행기 + 워커 (상태머신 오케스트레이션)

**Files:**
- Create: `src/Sentinel.Core/Jobs/IJobRunStore.cs`
- Create: `src/Sentinel.Core/Jobs/IJobStatusNotifier.cs`
- Create: `src/Sentinel.Core/Jobs/JobStatusNotifier.cs`
- Create: `src/Sentinel.Core/Jobs/IClock.cs`
- Create: `src/Sentinel.Core/Jobs/IJobService.cs`
- Create: `src/Sentinel.Core/Jobs/JobService.cs`
- Create: `src/Sentinel.Core/Jobs/JobWorker.cs`
- Test: `tests/Sentinel.Tests/Core/JobWorkerTests.cs`
- Create (test helpers): `tests/Sentinel.Tests/Fakes/InMemoryJobRunStore.cs`, `tests/Sentinel.Tests/Fakes/FixedClock.cs`

**Interfaces:**
- Consumes: `IJobQueue`, `ICapabilityRegistry`, `JobRun`, `CapabilityContext`, `ICapability`
- Produces:
  - `interface IClock { DateTimeOffset Now { get; } }`
  - `interface IJobRunStore { Task AddAsync(JobRun run, CancellationToken ct); Task UpdateAsync(JobRun run, CancellationToken ct); Task<JobRun?> GetAsync(Guid id, CancellationToken ct); Task<IReadOnlyList<JobRun>> ListRecentAsync(int take, CancellationToken ct) }`
  - `interface IJobStatusNotifier { event Action<JobRun>? Changed; void Publish(JobRun run) }`
  - `interface IJobService { Task<Guid> EnqueueAsync(string capabilityId, JsonElement input, CancellationToken ct = default); Task<JobRun> RunAndWaitAsync(string capabilityId, JsonElement input, CancellationToken ct = default) }`
  - `JobWorker : BackgroundService` — 큐 소비 → JobRun 상태전이 → capability 실행 → 저장·알림·완료신호.

> 설계 메모: `JobService.EnqueueAsync`는 JobRun을 `Queued`로 저장하고 큐에 넣은 뒤 runId 반환(REST 202). `RunAndWaitAsync`는 enqueue 후 완료를 대기(MCP 동기 호출). 워커가 `ConcurrentDictionary<Guid, TaskCompletionSource<JobRun>>`로 완료를 신호한다.

- [ ] **Step 0: 패키지 설정 (Core + 테스트)**

`Directory.Packages.props`에 추가(중복 금지 — 한 번만):

```xml
<PackageVersion Include="Microsoft.Extensions.Hosting.Abstractions" Version="10.0.0" />
<PackageVersion Include="Microsoft.Extensions.DependencyInjection.Abstractions" Version="10.0.0" />
<PackageVersion Include="Microsoft.Extensions.DependencyInjection" Version="10.0.0" />
```

프로젝트에 참조 추가:

```bash
# Core: BackgroundService/IHostedService + IServiceProvider.CreateScope
dotnet add src/Sentinel.Core package Microsoft.Extensions.Hosting.Abstractions
dotnet add src/Sentinel.Core package Microsoft.Extensions.DependencyInjection.Abstractions
# Tests: ServiceCollection().BuildServiceProvider() + NullLogger
dotnet add tests/Sentinel.Tests package Microsoft.Extensions.DependencyInjection
dotnet add tests/Sentinel.Tests package Microsoft.Extensions.Logging.Abstractions
```

> `Microsoft.Extensions.Logging.Abstractions`는 `Sentinel.Abstractions`(T1.1)에서 이미 중앙 버전에 있으므로 `PackageVersion` 재추가 없이 참조만 더한다.

- [ ] **Step 1: 테스트 헬퍼 작성**

```csharp
// tests/Sentinel.Tests/Fakes/FixedClock.cs
using Sentinel.Core.Jobs;
namespace Sentinel.Tests.Fakes;
public sealed class FixedClock(DateTimeOffset now) : IClock { public DateTimeOffset Now { get; set; } = now; }
```

```csharp
// tests/Sentinel.Tests/Fakes/InMemoryJobRunStore.cs
using System.Collections.Concurrent;
using Sentinel.Core.Jobs;
namespace Sentinel.Tests.Fakes;

public sealed class InMemoryJobRunStore : IJobRunStore
{
    private readonly ConcurrentDictionary<Guid, JobRun> _runs = new();
    public Task AddAsync(JobRun run, CancellationToken ct) { _runs[run.Id] = run; return Task.CompletedTask; }
    public Task UpdateAsync(JobRun run, CancellationToken ct) { _runs[run.Id] = run; return Task.CompletedTask; }
    public Task<JobRun?> GetAsync(Guid id, CancellationToken ct) => Task.FromResult(_runs.GetValueOrDefault(id));
    public Task<IReadOnlyList<JobRun>> ListRecentAsync(int take, CancellationToken ct)
        => Task.FromResult<IReadOnlyList<JobRun>>(_runs.Values.OrderByDescending(r => r.CreatedAt).Take(take).ToList());
}
```

- [ ] **Step 2: 실패 테스트 작성**

```csharp
// tests/Sentinel.Tests/Core/JobWorkerTests.cs
using System.Text.Json;
using Microsoft.Extensions.DependencyInjection;
using Sentinel.Core.Capabilities;
using Sentinel.Core.Jobs;
using Sentinel.Tests.Fakes;
using Xunit;

namespace Sentinel.Tests.Core;

public class JobWorkerTests
{
    private static (JobService svc, JobWorker worker, InMemoryJobRunStore store) Build(params Sentinel.Abstractions.ICapability[] caps)
    {
        var queue = new ChannelJobQueue();
        var store = new InMemoryJobRunStore();
        var registry = new CapabilityRegistry(caps);
        var clock = new FixedClock(new DateTimeOffset(2026, 7, 7, 9, 0, 0, TimeSpan.Zero));
        var notifier = new JobStatusNotifier();
        var services = new ServiceCollection().BuildServiceProvider();
        var svc = new JobService(queue, store, clock);
        var worker = new JobWorker(queue, registry, store, notifier, clock, services,
            Microsoft.Extensions.Logging.Abstractions.NullLogger<JobWorker>.Instance, svc.Signals);
        return (svc, worker, store);
    }

    [Fact]
    public async Task RunAndWait_executes_capability_and_reaches_succeeded()
    {
        var cap = new FakeCapability("ok", _ => Sentinel.Abstractions.CapabilityResult.Ok(artifactId: "rep-9"));
        var (svc, worker, _) = Build(cap);
        using var cts = new CancellationTokenSource(TimeSpan.FromSeconds(5));
        await worker.StartAsync(cts.Token);

        var run = await svc.RunAndWaitAsync("ok", JsonSerializer.SerializeToElement(new { }), cts.Token);

        Assert.Equal(RunStatus.Succeeded, run.Status);
        Assert.Equal("rep-9", run.ReportId);
        await worker.StopAsync(CancellationToken.None);
    }

    [Fact]
    public async Task Failing_capability_marks_run_failed_and_worker_survives()
    {
        var bad = new FakeCapability("bad", _ => throw new InvalidOperationException("kaboom"));
        var good = new FakeCapability("good");
        var (svc, worker, _) = Build(bad, good);
        using var cts = new CancellationTokenSource(TimeSpan.FromSeconds(5));
        await worker.StartAsync(cts.Token);

        var failed = await svc.RunAndWaitAsync("bad", JsonSerializer.SerializeToElement(new { }), cts.Token);
        Assert.Equal(RunStatus.Failed, failed.Status);
        Assert.Contains("kaboom", failed.Error);

        // 워커가 죽지 않고 다음 잡을 계속 처리
        var ok = await svc.RunAndWaitAsync("good", JsonSerializer.SerializeToElement(new { }), cts.Token);
        Assert.Equal(RunStatus.Succeeded, ok.Status);
        await worker.StopAsync(CancellationToken.None);
    }

    [Fact]
    public async Task Unknown_capability_fails_the_run()
    {
        var (svc, worker, _) = Build(new FakeCapability("x"));
        using var cts = new CancellationTokenSource(TimeSpan.FromSeconds(5));
        await worker.StartAsync(cts.Token);
        var run = await svc.RunAndWaitAsync("missing", JsonSerializer.SerializeToElement(new { }), cts.Token);
        Assert.Equal(RunStatus.Failed, run.Status);
        await worker.StopAsync(CancellationToken.None);
    }
}
```

- [ ] **Step 3: 실패 확인**

Run: `dotnet test tests/Sentinel.Tests --filter FullyQualifiedName~JobWorkerTests`
Expected: 컴파일 실패.

- [ ] **Step 4: 구현 — 저장/알림/시계 계약**

```csharp
// src/Sentinel.Core/Jobs/IClock.cs
namespace Sentinel.Core.Jobs;
public interface IClock { DateTimeOffset Now { get; } }
public sealed class SystemClock : IClock { public DateTimeOffset Now => DateTimeOffset.UtcNow; }
```

```csharp
// src/Sentinel.Core/Jobs/IJobRunStore.cs
namespace Sentinel.Core.Jobs;

public interface IJobRunStore
{
    Task AddAsync(JobRun run, CancellationToken ct);
    Task UpdateAsync(JobRun run, CancellationToken ct);
    Task<JobRun?> GetAsync(Guid id, CancellationToken ct);
    Task<IReadOnlyList<JobRun>> ListRecentAsync(int take, CancellationToken ct);
}
```

```csharp
// src/Sentinel.Core/Jobs/IJobStatusNotifier.cs
namespace Sentinel.Core.Jobs;
public interface IJobStatusNotifier { event Action<JobRun>? Changed; void Publish(JobRun run); }
```

```csharp
// src/Sentinel.Core/Jobs/JobStatusNotifier.cs
namespace Sentinel.Core.Jobs;

/// <summary>싱글턴. 워커가 상태 전이 때 Publish → Blazor 대시보드가 구독.</summary>
public sealed class JobStatusNotifier : IJobStatusNotifier
{
    public event Action<JobRun>? Changed;
    public void Publish(JobRun run) => Changed?.Invoke(run);
}
```

- [ ] **Step 5: 구현 — JobService (완료 신호 포함)**

```csharp
// src/Sentinel.Core/Jobs/IJobService.cs
using System.Text.Json;
namespace Sentinel.Core.Jobs;

public interface IJobService
{
    Task<Guid> EnqueueAsync(string capabilityId, JsonElement input, CancellationToken ct = default);
    Task<JobRun> RunAndWaitAsync(string capabilityId, JsonElement input, CancellationToken ct = default);
}
```

```csharp
// src/Sentinel.Core/Jobs/JobService.cs
using System.Collections.Concurrent;
using System.Text.Json;
namespace Sentinel.Core.Jobs;

/// <summary>온디맨드 실행 진입점. 워커가 Signals로 완료를 통지한다.</summary>
public sealed class JobService(IJobQueue queue, IJobRunStore store, IClock clock) : IJobService
{
    /// <summary>runId → 완료 대기 TCS. 워커와 공유.</summary>
    public ConcurrentDictionary<Guid, TaskCompletionSource<JobRun>> Signals { get; } = new();

    public async Task<Guid> EnqueueAsync(string capabilityId, JsonElement input, CancellationToken ct = default)
    {
        var run = JobRun.Create(capabilityId, input.GetRawText(), clock.Now);
        await store.AddAsync(run, ct);
        await queue.EnqueueAsync(new JobItem(run.Id, capabilityId, input), ct);
        return run.Id;
    }

    public async Task<JobRun> RunAndWaitAsync(string capabilityId, JsonElement input, CancellationToken ct = default)
    {
        var run = JobRun.Create(capabilityId, input.GetRawText(), clock.Now);
        await store.AddAsync(run, ct);
        var tcs = new TaskCompletionSource<JobRun>(TaskCreationOptions.RunContinuationsAsynchronously);
        Signals[run.Id] = tcs;
        await queue.EnqueueAsync(new JobItem(run.Id, capabilityId, input), ct);
        await using (ct.Register(() => tcs.TrySetCanceled(ct)))
            return await tcs.Task;
    }
}
```

- [ ] **Step 6: 구현 — JobWorker**

```csharp
// src/Sentinel.Core/Jobs/JobWorker.cs
using System.Collections.Concurrent;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging;
using Sentinel.Abstractions;
using Sentinel.Core.Capabilities;
namespace Sentinel.Core.Jobs;

public sealed class JobWorker(
    IJobQueue queue,
    ICapabilityRegistry registry,
    IJobRunStore store,
    IJobStatusNotifier notifier,
    IClock clock,
    IServiceProvider services,
    ILogger<JobWorker> logger,
    ConcurrentDictionary<Guid, TaskCompletionSource<JobRun>> signals) : BackgroundService
{
    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        await foreach (var item in queue.DequeueAllAsync(stoppingToken))
        {
            var run = await store.GetAsync(item.RunId, stoppingToken);
            if (run is null) continue;
            try
            {
                run.MarkRunning(clock.Now);
                await store.UpdateAsync(run, stoppingToken);
                notifier.Publish(run);

                if (!registry.TryGet(item.CapabilityId, out var cap))
                    throw new InvalidOperationException($"Unknown capability: {item.CapabilityId}");

                using var scope = services.CreateScope();
                var ctx = new CapabilityContext { Logger = logger, Services = scope.ServiceProvider };
                var result = await cap.ExecuteAsync(ctx, item.Input, stoppingToken);

                if (result.Status == CapabilityStatus.Succeeded)
                    run.MarkSucceeded(clock.Now, result.ArtifactId);
                else
                    run.MarkFailed(clock.Now, result.Error ?? "capability reported failure");
            }
            catch (OperationCanceledException) when (stoppingToken.IsCancellationRequested) { throw; }
            catch (Exception ex)
            {
                logger.LogError(ex, "Job {RunId} ({Cap}) failed", item.RunId, item.CapabilityId);
                run.MarkFailed(clock.Now, ex.Message);
            }

            await store.UpdateAsync(run, stoppingToken);
            notifier.Publish(run);
            if (signals.TryRemove(run.Id, out var tcs)) tcs.TrySetResult(run);
        }
    }
}
```

- [ ] **Step 7: 통과 확인**

Run: `dotnet test tests/Sentinel.Tests --filter FullyQualifiedName~JobWorkerTests`
Expected: 3 tests PASS.

- [ ] **Step 8: 커밋**

```bash
git add src/Sentinel.Core tests/Sentinel.Tests
git commit -m "feat(core): add job service + worker with state machine, failure isolation, completion signalling"
```

---

## Task 2.5: 스케줄러 (Cronos)

**Files:**
- Create: `src/Sentinel.Core/Scheduling/ScheduledJob.cs`
- Create: `src/Sentinel.Core/Scheduling/SchedulerWorker.cs`
- Test: `tests/Sentinel.Tests/Core/CronScheduleTests.cs`
- Modify: `Directory.Packages.props` (+`Cronos 0.13.0`), `src/Sentinel.Core/Sentinel.Core.csproj` (+Cronos, +Microsoft.Extensions.Hosting.Abstractions)

**Interfaces:**
- Consumes: `IJobQueue`, `JobRun`/`JobService`, `IClock`, `Cronos.CronExpression`
- Produces:
  - `record ScheduledJob(string CapabilityId, string Cron, JsonElement Input)`
  - `SchedulerWorker : BackgroundService` — 각 등록 스케줄의 다음 발생 시각을 계산해 due 시 `IJobService.EnqueueAsync`. UTC/offset 입력 사용.
  - 순수 계산 헬퍼 `CronPlan.NextDelay(cron, from, tz)` (테스트 대상).

> `Directory.Packages.props`에 `<PackageVersion Include="Cronos" Version="0.13.0" />` 추가 후 `dotnet add src/Sentinel.Core package Cronos`. (Hosting.Abstractions는 T2.4에서 이미 추가됨.)

- [ ] **Step 1: 실패 테스트 작성 (순수 스케줄 계산)**

```csharp
// tests/Sentinel.Tests/Core/CronScheduleTests.cs
using Sentinel.Core.Scheduling;
using Xunit;

namespace Sentinel.Tests.Core;

public class CronScheduleTests
{
    [Fact]
    public void NextDelay_returns_time_until_next_daily_occurrence()
    {
        // 매일 09:00 UTC. 현재 08:30 UTC → 30분 후.
        var from = new DateTimeOffset(2026, 7, 7, 8, 30, 0, TimeSpan.Zero);
        var delay = CronPlan.NextDelay("0 9 * * *", from, TimeZoneInfo.Utc);
        Assert.Equal(TimeSpan.FromMinutes(30), delay);
    }

    [Fact]
    public void NextDelay_after_occurrence_rolls_to_next_day()
    {
        // 09:30, 다음 발생은 익일 09:00 → 23시간 30분.
        var from = new DateTimeOffset(2026, 7, 7, 9, 30, 0, TimeSpan.Zero);
        var delay = CronPlan.NextDelay("0 9 * * *", from, TimeZoneInfo.Utc);
        Assert.Equal(TimeSpan.FromHours(23) + TimeSpan.FromMinutes(30), delay);
    }
}
```

- [ ] **Step 2: 실패 확인**

Run: `dotnet test tests/Sentinel.Tests --filter FullyQualifiedName~CronScheduleTests`
Expected: 컴파일 실패.

- [ ] **Step 3: 구현 — CronPlan + ScheduledJob**

```csharp
// src/Sentinel.Core/Scheduling/ScheduledJob.cs
using System.Text.Json;
using Cronos;
namespace Sentinel.Core.Scheduling;

public sealed record ScheduledJob(string CapabilityId, string Cron, JsonElement Input);

/// <summary>순수 cron 계산(테스트 용이). Cronos는 UTC/offset 입력을 요구한다.</summary>
public static class CronPlan
{
    public static TimeSpan NextDelay(string cron, DateTimeOffset from, TimeZoneInfo tz)
    {
        var expr = CronExpression.Parse(cron);
        DateTimeOffset? next = expr.GetNextOccurrence(from, tz);
        if (next is null) return Timeout.InfiniteTimeSpan;
        var delay = next.Value - from;
        return delay < TimeSpan.Zero ? TimeSpan.Zero : delay;
    }
}
```

- [ ] **Step 4: 통과 확인**

Run: `dotnet test tests/Sentinel.Tests --filter FullyQualifiedName~CronScheduleTests`
Expected: 2 tests PASS.

- [ ] **Step 5: 구현 — SchedulerWorker**

```csharp
// src/Sentinel.Core/Scheduling/SchedulerWorker.cs
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging;
using Sentinel.Core.Jobs;
namespace Sentinel.Core.Scheduling;

/// <summary>등록된 스케줄을 cron에 맞춰 큐에 넣는 프로듀서. 단일 워커가 소비.</summary>
public sealed class SchedulerWorker(
    IReadOnlyList<ScheduledJob> schedules,
    IJobService jobs,
    IClock clock,
    ILogger<SchedulerWorker> logger) : BackgroundService
{
    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        if (schedules.Count == 0) return;
        var tz = TimeZoneInfo.Local;
        var loops = schedules.Select(s => RunScheduleAsync(s, tz, stoppingToken));
        await Task.WhenAll(loops);
    }

    private async Task RunScheduleAsync(ScheduledJob job, TimeZoneInfo tz, CancellationToken ct)
    {
        while (!ct.IsCancellationRequested)
        {
            var delay = CronPlan.NextDelay(job.Cron, clock.Now, tz);
            if (delay == Timeout.InfiniteTimeSpan) return;
            try { await Task.Delay(delay, ct); }
            catch (OperationCanceledException) { return; }
            try { await jobs.EnqueueAsync(job.CapabilityId, job.Input, ct); }
            catch (Exception ex) { logger.LogError(ex, "Failed to enqueue scheduled {Cap}", job.CapabilityId); }
        }
    }
}
```

- [ ] **Step 6: 커밋**

```bash
git add src/Sentinel.Core tests/Sentinel.Tests Directory.Packages.props src/Sentinel.Core/Sentinel.Core.csproj
git commit -m "feat(core): add Cronos-based scheduler worker + pure NextDelay calc"
```

---

# Phase 3 — 인프라 (`Sentinel.Infrastructure`, EF Core + SQLite)

## Task 3.1: DbContext + 엔티티 + 리포트 JSON

**Files:**
- Create: `src/Sentinel.Infrastructure/Persistence/ReportRecord.cs`
- Create: `src/Sentinel.Infrastructure/Persistence/SentinelDbContext.cs`
- Create: `src/Sentinel.Infrastructure/Persistence/SentinelDbPath.cs`
- Test: `tests/Sentinel.Tests/Infrastructure/SentinelDbContextTests.cs`
- Modify: `Directory.Packages.props`, `src/Sentinel.Infrastructure/Sentinel.Infrastructure.csproj`

**Interfaces:**
- Consumes: `JobRun` (Core)
- Produces:
  - `class ReportRecord { string Id; string CapabilityId; DateTimeOffset CreatedAt; string PayloadJson }`
  - `SentinelDbContext : DbContext { DbSet<JobRun> JobRuns; DbSet<ReportRecord> Reports }` — `JobRun.Id`/`ReportRecord.Id` 키, `PayloadJson`/`InputJson`은 TEXT.
  - `SentinelDbPath.Default()` → LocalApplicationData 경로 문자열.

> 패키지 추가: `Directory.Packages.props`에
> `<PackageVersion Include="Microsoft.EntityFrameworkCore.Sqlite" Version="10.0.9" />`,
> `<PackageVersion Include="Microsoft.EntityFrameworkCore.Design" Version="10.0.9" />`.
> csproj:
> ```xml
> <ItemGroup>
>   <PackageReference Include="Microsoft.EntityFrameworkCore.Sqlite" />
>   <PackageReference Include="Microsoft.EntityFrameworkCore.Design">
>     <PrivateAssets>all</PrivateAssets>
>     <IncludeAssets>runtime; build; native; contentfiles; analyzers; buildtransitive</IncludeAssets>
>   </PackageReference>
> </ItemGroup>
> ```

- [ ] **Step 1: 실패 테스트 작성 (임시 파일 SQLite)**

```csharp
// tests/Sentinel.Tests/Infrastructure/SentinelDbContextTests.cs
using Microsoft.EntityFrameworkCore;
using Sentinel.Core.Jobs;
using Sentinel.Infrastructure.Persistence;
using Xunit;

namespace Sentinel.Tests.Infrastructure;

public class SentinelDbContextTests : IDisposable
{
    private readonly string _dbFile = Path.Combine(Path.GetTempPath(), $"sentinel-test-{Guid.NewGuid():N}.db");

    private SentinelDbContext NewContext()
    {
        var opts = new DbContextOptionsBuilder<SentinelDbContext>().UseSqlite($"Data Source={_dbFile}").Options;
        var db = new SentinelDbContext(opts);
        db.Database.EnsureCreated();
        return db;
    }

    [Fact]
    public async Task JobRun_round_trips_with_status()
    {
        var t0 = new DateTimeOffset(2026, 7, 7, 9, 0, 0, TimeSpan.Zero);
        var run = JobRun.Create("mail.analyze", "{}", t0);
        run.MarkRunning(t0); run.MarkSucceeded(t0.AddSeconds(3), "rep-1");

        await using (var db = NewContext()) { db.JobRuns.Add(run); await db.SaveChangesAsync(); }
        await using (var db = NewContext())
        {
            var loaded = await db.JobRuns.FindAsync(run.Id);
            Assert.NotNull(loaded);
            Assert.Equal(RunStatus.Succeeded, loaded!.Status);
            Assert.Equal("rep-1", loaded.ReportId);
        }
    }

    [Fact]
    public async Task Report_payload_json_round_trips()
    {
        var rep = new ReportRecord { Id = "rep-json", CapabilityId = "mail.analyze",
            CreatedAt = DateTimeOffset.UtcNow, PayloadJson = """{"topSenders":[{"addr":"a@x.com","count":4}]}""" };
        await using (var db = NewContext()) { db.Reports.Add(rep); await db.SaveChangesAsync(); }
        await using (var db = NewContext())
        {
            var loaded = await db.Reports.FindAsync("rep-json");
            Assert.Contains("a@x.com", loaded!.PayloadJson);
        }
    }

    public void Dispose() { if (File.Exists(_dbFile)) File.Delete(_dbFile); }
}
```

- [ ] **Step 2: 실패 확인**

Run: `dotnet test tests/Sentinel.Tests --filter FullyQualifiedName~SentinelDbContextTests`
Expected: 컴파일 실패.

- [ ] **Step 3: 구현**

```csharp
// src/Sentinel.Infrastructure/Persistence/ReportRecord.cs
namespace Sentinel.Infrastructure.Persistence;

/// <summary>리포트 산출물. 본문은 사전 직렬화된 JSON 문자열(스키마리스, 마이그레이션 부담 없음).</summary>
public sealed class ReportRecord
{
    public string Id { get; set; } = "";
    public string CapabilityId { get; set; } = "";
    public DateTimeOffset CreatedAt { get; set; }
    public string PayloadJson { get; set; } = "";
}
```

```csharp
// src/Sentinel.Infrastructure/Persistence/SentinelDbPath.cs
namespace Sentinel.Infrastructure.Persistence;

public static class SentinelDbPath
{
    public static string Default()
    {
        var dir = Path.Combine(
            Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "xzawedSentinel");
        Directory.CreateDirectory(dir); // SQLite는 파일만 만들고 폴더는 안 만든다
        return Path.Combine(dir, "sentinel.db");
    }
}
```

```csharp
// src/Sentinel.Infrastructure/Persistence/SentinelDbContext.cs
using Microsoft.EntityFrameworkCore;
using Sentinel.Core.Jobs;
namespace Sentinel.Infrastructure.Persistence;

public sealed class SentinelDbContext(DbContextOptions<SentinelDbContext> options) : DbContext(options)
{
    public DbSet<JobRun> JobRuns => Set<JobRun>();
    public DbSet<ReportRecord> Reports => Set<ReportRecord>();

    protected override void OnModelCreating(ModelBuilder b)
    {
        b.Entity<JobRun>(e =>
        {
            e.HasKey(x => x.Id);
            e.Property(x => x.CapabilityId).IsRequired();
            e.Property(x => x.Status).HasConversion<string>(); // enum→text 가독성
            e.HasIndex(x => x.CreatedAt);
        });
        b.Entity<ReportRecord>(e =>
        {
            e.HasKey(x => x.Id);
            e.Property(x => x.PayloadJson).IsRequired();
            e.HasIndex(x => x.CreatedAt);
        });
    }
}
```

> `JobRun`의 private 세터/생성자는 EF Core가 리플렉션으로 채운다(정상). `Status` enum은 `HasConversion<string>()`로 TEXT 저장.

- [ ] **Step 4: 통과 확인 + 커밋**

Run: `dotnet test tests/Sentinel.Tests --filter FullyQualifiedName~SentinelDbContextTests`
Expected: 2 tests PASS.

```bash
git add src/Sentinel.Infrastructure tests/Sentinel.Tests Directory.Packages.props src/Sentinel.Infrastructure/Sentinel.Infrastructure.csproj
git commit -m "feat(infra): add SentinelDbContext (JobRun + ReportRecord) on SQLite"
```

---

## Task 3.2: 리포지토리 (JobRunStore + ReportStore)

**Files:**
- Create: `src/Sentinel.Infrastructure/Persistence/EfJobRunStore.cs`
- Create: `src/Sentinel.Abstractions/IReportStore.cs`
- Create: `src/Sentinel.Infrastructure/Persistence/EfReportStore.cs`
- Test: `tests/Sentinel.Tests/Infrastructure/EfStoresTests.cs`

**Interfaces:**
- Consumes: `IDbContextFactory<SentinelDbContext>`, `IJobRunStore` (Core), `ReportRecord`
- Produces:
  - `EfJobRunStore : IJobRunStore` — **`IDbContextFactory` 백엔드**(메서드마다 단기 컨텍스트 생성 → 싱글턴 등록 가능, 스레드 안전). `UpdateAsync`는 detached 인스턴스를 `Update`.
  - `interface IReportStore { Task SaveAsync(string id, string capabilityId, string payloadJson, DateTimeOffset now, CancellationToken ct); Task<(string PayloadJson, DateTimeOffset CreatedAt)?> GetAsync(string id, CancellationToken ct) }` (Abstractions에 정의 — 모듈이 참조)
  - `EfReportStore : IReportStore`

> **수명 설계**: 워커/스케줄러/`JobService`는 싱글턴(호스티드 서비스)이다. 이들이 스코프드 DbContext-기반 저장소를 생성자 주입하면 **captive-dependency**가 되어 스코프 검증에서 예외가 난다. 따라서 EF 저장소는 `IDbContextFactory<SentinelDbContext>`를 주입받아 **메서드마다 `CreateDbContext()`** 로 단기 컨텍스트를 열고, 저장소 자체는 싱글턴으로 등록한다. Host는 `AddDbContextFactory<SentinelDbContext>`(싱글턴 팩토리)를 등록한다(T5.1). 테스트는 EF Core의 `PooledDbContextFactory<SentinelDbContext>`를 직접 사용한다.
>
> `IReportStore`는 `Sentinel.Abstractions`에 두어 메일 모듈이 EF에 의존하지 않게 하고, `(string PayloadJson, DateTimeOffset CreatedAt)?`를 반환해 Abstractions가 Infrastructure에 의존하지 않게 한다.

- [ ] **Step 1: 실패 테스트 작성**

```csharp
// tests/Sentinel.Tests/Infrastructure/EfStoresTests.cs
using Microsoft.EntityFrameworkCore;
using Sentinel.Abstractions;
using Sentinel.Core.Jobs;
using Sentinel.Infrastructure.Persistence;
using Xunit;

namespace Sentinel.Tests.Infrastructure;

public class EfStoresTests : IDisposable
{
    private readonly string _dbFile = Path.Combine(Path.GetTempPath(), $"sentinel-st-{Guid.NewGuid():N}.db");
    private readonly PooledDbContextFactory<SentinelDbContext> _factory;

    public EfStoresTests()
    {
        var opts = new DbContextOptionsBuilder<SentinelDbContext>().UseSqlite($"Data Source={_dbFile}").Options;
        _factory = new PooledDbContextFactory<SentinelDbContext>(opts);
        using var db = _factory.CreateDbContext();
        db.Database.EnsureCreated();
    }

    [Fact]
    public async Task JobRunStore_add_then_update_persists_transition()
    {
        var t0 = new DateTimeOffset(2026, 7, 7, 9, 0, 0, TimeSpan.Zero);
        var run = JobRun.Create("mail.analyze", "{}", t0);
        var store = new EfJobRunStore(_factory);

        await store.AddAsync(run, default);
        run.MarkRunning(t0); run.MarkSucceeded(t0.AddSeconds(2), "rep-2");
        await store.UpdateAsync(run, default);

        var loaded = await store.GetAsync(run.Id, default);
        Assert.Equal(RunStatus.Succeeded, loaded!.Status);
        Assert.Equal("rep-2", loaded.ReportId);
    }

    [Fact]
    public async Task ReportStore_saves_and_reads_payload()
    {
        IReportStore store = new EfReportStore(_factory);
        await store.SaveAsync("rep-5", "mail.analyze", """{"k":1}""", DateTimeOffset.UtcNow, default);
        var got = await store.GetAsync("rep-5", default);
        Assert.NotNull(got);
        Assert.Contains("\"k\":1", got!.Value.PayloadJson);
    }

    public void Dispose() { if (File.Exists(_dbFile)) File.Delete(_dbFile); }
}
```

- [ ] **Step 2: 실패 확인**

Run: `dotnet test tests/Sentinel.Tests --filter FullyQualifiedName~EfStoresTests`
Expected: 컴파일 실패.

- [ ] **Step 3: 구현**

```csharp
// src/Sentinel.Abstractions/IReportStore.cs
namespace Sentinel.Abstractions;

public interface IReportStore
{
    Task SaveAsync(string id, string capabilityId, string payloadJson, DateTimeOffset now, CancellationToken ct);
    Task<(string PayloadJson, DateTimeOffset CreatedAt)?> GetAsync(string id, CancellationToken ct);
}
```

```csharp
// src/Sentinel.Infrastructure/Persistence/EfJobRunStore.cs
using Microsoft.EntityFrameworkCore;
using Sentinel.Core.Jobs;
namespace Sentinel.Infrastructure.Persistence;

public sealed class EfJobRunStore(IDbContextFactory<SentinelDbContext> factory) : IJobRunStore
{
    public async Task AddAsync(JobRun run, CancellationToken ct)
    {
        await using var db = await factory.CreateDbContextAsync(ct);
        db.JobRuns.Add(run); await db.SaveChangesAsync(ct);
    }

    public async Task UpdateAsync(JobRun run, CancellationToken ct)
    {
        await using var db = await factory.CreateDbContextAsync(ct);
        db.JobRuns.Update(run); await db.SaveChangesAsync(ct);
    }

    public async Task<JobRun?> GetAsync(Guid id, CancellationToken ct)
    {
        await using var db = await factory.CreateDbContextAsync(ct);
        return await db.JobRuns.AsNoTracking().FirstOrDefaultAsync(r => r.Id == id, ct);
    }

    public async Task<IReadOnlyList<JobRun>> ListRecentAsync(int take, CancellationToken ct)
    {
        await using var db = await factory.CreateDbContextAsync(ct);
        return await db.JobRuns.AsNoTracking().OrderByDescending(r => r.CreatedAt).Take(take).ToListAsync(ct);
    }
}
```

```csharp
// src/Sentinel.Infrastructure/Persistence/EfReportStore.cs
using Microsoft.EntityFrameworkCore;
using Sentinel.Abstractions;
namespace Sentinel.Infrastructure.Persistence;

public sealed class EfReportStore(IDbContextFactory<SentinelDbContext> factory) : IReportStore
{
    public async Task SaveAsync(string id, string capabilityId, string payloadJson, DateTimeOffset now, CancellationToken ct)
    {
        await using var db = await factory.CreateDbContextAsync(ct);
        db.Reports.Add(new ReportRecord { Id = id, CapabilityId = capabilityId, PayloadJson = payloadJson, CreatedAt = now });
        await db.SaveChangesAsync(ct);
    }

    public async Task<(string PayloadJson, DateTimeOffset CreatedAt)?> GetAsync(string id, CancellationToken ct)
    {
        await using var db = await factory.CreateDbContextAsync(ct);
        var r = await db.Reports.AsNoTracking().FirstOrDefaultAsync(x => x.Id == id, ct);
        return r is null ? null : (r.PayloadJson, r.CreatedAt);
    }
}
```

> 참고: `GetAsync`가 `AsNoTracking`이므로 `UpdateAsync`는 `Update(run)`로 detached 엔티티를 붙인다(워커가 store에서 읽은 뒤 수정하는 흐름과 정합). 각 메서드가 독립 컨텍스트를 쓰므로 싱글턴 저장소로 안전.

- [ ] **Step 4: 통과 확인 + 커밋**

Run: `dotnet test tests/Sentinel.Tests --filter FullyQualifiedName~EfStoresTests`
Expected: 2 tests PASS.

```bash
git add src/Sentinel.Infrastructure src/Sentinel.Abstractions tests/Sentinel.Tests
git commit -m "feat(infra): add EF job-run store + report store (IReportStore in abstractions)"
```

---

## Task 3.3: 마이그레이션 + 시작 마이그레이터

**Files:**
- Create: `src/Sentinel.Infrastructure/Persistence/SentinelDbContextFactory.cs` (design-time)
- Create: `src/Sentinel.Infrastructure/Persistence/DbMigratorHostedService.cs`
- Create: `src/Sentinel.Infrastructure/Migrations/*` (자동 생성)
- Test: `tests/Sentinel.Tests/Infrastructure/MigrationsTests.cs`

**Interfaces:**
- Consumes: `SentinelDbContext`, `IDbContextFactory<SentinelDbContext>`
- Produces:
  - `SentinelDbContextFactory : IDesignTimeDbContextFactory<SentinelDbContext>` (dotnet ef가 Host 없이 컨텍스트 생성)
  - `DbMigratorHostedService : IHostedService` — 시작 시 팩토리로 컨텍스트를 열어 `db.Database.MigrateAsync`. 워커보다 **먼저** 등록.
  - `InitialCreate` 마이그레이션.

- [ ] **Step 1: design-time 팩토리 작성 (마이그레이션 생성에 필요)**

```csharp
// src/Sentinel.Infrastructure/Persistence/SentinelDbContextFactory.cs
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Design;
namespace Sentinel.Infrastructure.Persistence;

public sealed class SentinelDbContextFactory : IDesignTimeDbContextFactory<SentinelDbContext>
{
    public SentinelDbContext CreateDbContext(string[] args)
    {
        var opts = new DbContextOptionsBuilder<SentinelDbContext>()
            .UseSqlite($"Data Source={SentinelDbPath.Default()}").Options;
        return new SentinelDbContext(opts);
    }
}
```

- [ ] **Step 2: 글로벌 툴 + 마이그레이션 생성**

```bash
dotnet tool install --global dotnet-ef --version 10.0.9   # 이미 있으면 update
dotnet ef migrations add InitialCreate \
  --project src/Sentinel.Infrastructure --startup-project src/Sentinel.Infrastructure
```

Expected: `src/Sentinel.Infrastructure/Migrations/*_InitialCreate.cs` 생성. (`--startup-project`를 Infrastructure로 지정하면 design-time 팩토리를 사용.)

- [ ] **Step 3: 시작 마이그레이터 구현**

```csharp
// src/Sentinel.Infrastructure/Persistence/DbMigratorHostedService.cs
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Hosting;
namespace Sentinel.Infrastructure.Persistence;

/// <summary>시작 시 대기 중 마이그레이션만 적용(현재면 no-op). 워커보다 먼저 등록.</summary>
public sealed class DbMigratorHostedService(IDbContextFactory<SentinelDbContext> factory) : IHostedService
{
    public async Task StartAsync(CancellationToken ct)
    {
        await using var db = await factory.CreateDbContextAsync(ct);
        await db.Database.MigrateAsync(ct);
    }
    public Task StopAsync(CancellationToken ct) => Task.CompletedTask;
}
```

- [ ] **Step 4: 실패 테스트 작성 (마이그레이션으로 스키마 생성)**

```csharp
// tests/Sentinel.Tests/Infrastructure/MigrationsTests.cs
using Microsoft.EntityFrameworkCore;
using Sentinel.Core.Jobs;
using Sentinel.Infrastructure.Persistence;
using Xunit;

namespace Sentinel.Tests.Infrastructure;

public class MigrationsTests : IDisposable
{
    private readonly string _dbFile = Path.Combine(Path.GetTempPath(), $"sentinel-mig-{Guid.NewGuid():N}.db");

    [Fact]
    public async Task Migrate_creates_schema_usable_for_jobruns()
    {
        var opts = new DbContextOptionsBuilder<SentinelDbContext>().UseSqlite($"Data Source={_dbFile}").Options;
        await using var db = new SentinelDbContext(opts);
        await db.Database.MigrateAsync();  // EnsureCreated가 아니라 실제 마이그레이션 적용

        var run = JobRun.Create("mail.analyze", "{}", DateTimeOffset.UtcNow);
        db.JobRuns.Add(run); await db.SaveChangesAsync();
        Assert.Equal(1, await db.JobRuns.CountAsync());
    }

    public void Dispose() { if (File.Exists(_dbFile)) File.Delete(_dbFile); }
}
```

- [ ] **Step 5: 통과 확인**

Run: `dotnet test tests/Sentinel.Tests --filter FullyQualifiedName~MigrationsTests`
Expected: PASS (마이그레이션이 스키마를 만들고 저장/조회 성공).

- [ ] **Step 6: 커밋**

```bash
git add src/Sentinel.Infrastructure tests/Sentinel.Tests
git commit -m "feat(infra): add InitialCreate migration + startup migrator + design-time factory"
```

---

# Phase 4 — 메일 모듈 (`Sentinel.Modules.Mail`)

## Task 4.1: MailHeader DTO + IMailSource 계약

**Files:**
- Create: `src/Sentinel.Modules.Mail/MailHeader.cs`
- Create: `src/Sentinel.Modules.Mail/IMailSource.cs`
- Test: `tests/Sentinel.Tests/Mail/MailHeaderTests.cs`

**Interfaces:**
- Consumes: 없음
- Produces:
  - `readonly record struct MailHeader(string? SenderAddress, string? SenderDomain, string? Subject, DateTimeOffset? Date)` + 정적 `FromAddress(string? address, string? subject, DateTimeOffset? date)` (도메인 추출 포함)
  - `interface IMailSource { Task<IReadOnlyList<MailHeader>> FetchHeadersAsync(DateTimeOffset begin, DateTimeOffset end, CancellationToken ct = default) }`

- [ ] **Step 1: 실패 테스트 작성**

```csharp
// tests/Sentinel.Tests/Mail/MailHeaderTests.cs
using Sentinel.Modules.Mail;
using Xunit;

namespace Sentinel.Tests.Mail;

public class MailHeaderTests
{
    [Theory]
    [InlineData("Alice@Example.COM", "example.com")]
    [InlineData("bob@sub.mail.co.kr", "sub.mail.co.kr")]
    public void FromAddress_extracts_lowercased_domain(string addr, string expectedDomain)
    {
        var h = MailHeader.FromAddress(addr, "hi", DateTimeOffset.UtcNow);
        Assert.Equal(expectedDomain, h.SenderDomain);
        Assert.Equal(addr, h.SenderAddress);
    }

    [Fact]
    public void FromAddress_null_address_yields_null_domain()
    {
        var h = MailHeader.FromAddress(null, "s", null);
        Assert.Null(h.SenderAddress);
        Assert.Null(h.SenderDomain);
    }

    [Fact]
    public void FromAddress_malformed_no_at_yields_null_domain()
    {
        var h = MailHeader.FromAddress("not-an-email", "s", null);
        Assert.Null(h.SenderDomain);
    }
}
```

- [ ] **Step 2: 실패 확인**

Run: `dotnet test tests/Sentinel.Tests --filter FullyQualifiedName~MailHeaderTests`
Expected: 컴파일 실패.

- [ ] **Step 3: 구현**

```csharp
// src/Sentinel.Modules.Mail/MailHeader.cs
namespace Sentinel.Modules.Mail;

/// <summary>MailKit-독립 헤더 DTO. 분석기·테스트가 공용으로 사용.</summary>
public readonly record struct MailHeader(string? SenderAddress, string? SenderDomain, string? Subject, DateTimeOffset? Date)
{
    public static MailHeader FromAddress(string? address, string? subject, DateTimeOffset? date)
    {
        string? domain = null;
        if (!string.IsNullOrWhiteSpace(address))
        {
            int at = address.LastIndexOf('@');
            if (at >= 0 && at < address.Length - 1)
                domain = address[(at + 1)..].ToLowerInvariant();
        }
        return new MailHeader(address, domain, subject, date);
    }
}
```

```csharp
// src/Sentinel.Modules.Mail/IMailSource.cs
namespace Sentinel.Modules.Mail;

/// <summary>메일 헤더 공급자. ImapMailSource가 구현하며, 테스트는 페이크로 대체.</summary>
public interface IMailSource
{
    Task<IReadOnlyList<MailHeader>> FetchHeadersAsync(
        DateTimeOffset begin, DateTimeOffset end, CancellationToken ct = default);
}
```

- [ ] **Step 4: 통과 확인 + 커밋**

Run: `dotnet test tests/Sentinel.Tests --filter FullyQualifiedName~MailHeaderTests`
Expected: 4 tests PASS.

```bash
git add src/Sentinel.Modules.Mail tests/Sentinel.Tests
git commit -m "feat(mail): add MailHeader DTO (domain extraction) + IMailSource contract"
```

---

## Task 4.2: ImapMailSource (MailKit, 헤더만)

**Files:**
- Create: `src/Sentinel.Modules.Mail/ImapOptions.cs`
- Create: `src/Sentinel.Modules.Mail/ImapMailSource.cs`
- Modify: `Directory.Packages.props` (+`MailKit 4.17.0`), `src/Sentinel.Modules.Mail/Sentinel.Modules.Mail.csproj`

**Interfaces:**
- Consumes: `IMailSource`, `MailHeader`, MailKit
- Produces:
  - `class ImapOptions { string Host; int Port=993; string User; string Password; string Folder="INBOX" }`
  - `ImapMailSource : IMailSource` — SslOnConnect/993, ReadOnly, `SearchQuery.DeliveredAfter/Before`, `FetchAsync(Envelope)`, `Envelope → MailHeader` 매핑.

> MailKit/MimeKit 타입은 이 파일 밖으로 새지 않는다. 순수 로직이 아니므로(네트워크) 단위 테스트는 T4.1의 DTO/분석기로 커버하고, 실제 접속은 통합/E2E에서 페이크로 대체. 여기서는 **빌드 + 인터페이스 계약**만 검증.
> 패키지: `Directory.Packages.props`에 추가(중복 금지):
> ```xml
> <PackageVersion Include="MailKit" Version="4.17.0" />
> <PackageVersion Include="Microsoft.Extensions.Options" Version="10.0.0" />
> ```
> `dotnet add src/Sentinel.Modules.Mail package MailKit` / `... package Microsoft.Extensions.Options` (ImapMailSource가 `IOptions<ImapOptions>` 사용).

- [ ] **Step 1: 구현 — ImapOptions**

```csharp
// src/Sentinel.Modules.Mail/ImapOptions.cs
namespace Sentinel.Modules.Mail;

public sealed class ImapOptions
{
    public const string SectionName = "Imap";
    public string Host { get; set; } = "";
    public int Port { get; set; } = 993;
    public string User { get; set; } = "";
    public string Password { get; set; } = "";   // 앱 비밀번호(비밀 저장소에서 주입)
    public string Folder { get; set; } = "INBOX";
}
```

- [ ] **Step 2: 구현 — ImapMailSource**

```csharp
// src/Sentinel.Modules.Mail/ImapMailSource.cs
using MailKit;
using MailKit.Net.Imap;
using MailKit.Search;
using MailKit.Security;
using Microsoft.Extensions.Options;
namespace Sentinel.Modules.Mail;

public sealed class ImapMailSource(IOptions<ImapOptions> options) : IMailSource
{
    private readonly ImapOptions _o = options.Value;

    public async Task<IReadOnlyList<MailHeader>> FetchHeadersAsync(
        DateTimeOffset begin, DateTimeOffset end, CancellationToken ct = default)
    {
        using var client = new ImapClient();
        await client.ConnectAsync(_o.Host, _o.Port, SecureSocketOptions.SslOnConnect, ct);
        try
        {
            await client.AuthenticateAsync(_o.User, _o.Password, ct);
            var folder = await client.GetFolderAsync(_o.Folder, ct);
            await folder.OpenAsync(FolderAccess.ReadOnly, ct);

            // 날짜범위 검색(서버 내부 수신일 기준, 일 단위 granularity)
            var query = SearchQuery.DeliveredAfter(begin.DateTime).And(SearchQuery.DeliveredBefore(end.DateTime));
            var uids = await folder.SearchAsync(query, ct);
            if (uids.Count == 0) return [];

            var summaries = await folder.FetchAsync(uids, MessageSummaryItems.Envelope, ct);
            var result = new List<MailHeader>(summaries.Count);
            foreach (var s in summaries)
            {
                var from = s.Envelope?.From.Mailboxes.FirstOrDefault();
                result.Add(MailHeader.FromAddress(from?.Address, s.Envelope?.Subject, s.Envelope?.Date));
            }
            return result;
        }
        finally
        {
            if (client.IsConnected) await client.DisconnectAsync(true, ct);
        }
    }
}
```

- [ ] **Step 3: 빌드 확인**

Run: `dotnet build src/Sentinel.Modules.Mail`
Expected: 성공(경고 0). MailKit 참조 해결.

- [ ] **Step 4: 커밋**

```bash
git add src/Sentinel.Modules.Mail Directory.Packages.props src/Sentinel.Modules.Mail/Sentinel.Modules.Mail.csproj
git commit -m "feat(mail): add ImapMailSource (MailKit, header-only, read-only INBOX)"
```

---

## Task 4.3: MailAnalyzer — 발신자/도메인 통계

**Files:**
- Create: `src/Sentinel.Modules.Mail/MailReport.cs`
- Create: `src/Sentinel.Modules.Mail/MailAnalyzer.cs`
- Test: `tests/Sentinel.Tests/Mail/MailAnalyzerSenderTests.cs`

**Interfaces:**
- Consumes: `MailHeader`
- Produces:
  - `record SenderCount(string Address, int Count)`, `record DomainCount(string Domain, int Count)`
  - `record MailReport(int Total, IReadOnlyList<SenderCount> TopSenders, IReadOnlyList<DomainCount> TopDomains, IReadOnlyList<string> NewSenders, IReadOnlyList<KeywordCount> TopKeywords, IReadOnlyList<CategoryCount> Categories)` (키워드/분류는 T4.4에서 채움)
  - `MailAnalyzer.Analyze(IReadOnlyList<MailHeader> headers, int topN, ...)` — 이 Task에서는 발신자/도메인/신규발신자.

> 이 Task는 발신자/도메인/신규발신자만 채우고 키워드/분류는 빈 리스트. T4.4에서 확장.

- [ ] **Step 1: 실패 테스트 작성**

```csharp
// tests/Sentinel.Tests/Mail/MailAnalyzerSenderTests.cs
using Sentinel.Modules.Mail;
using Xunit;

namespace Sentinel.Tests.Mail;

public class MailAnalyzerSenderTests
{
    private static MailHeader H(string addr, string subject) =>
        MailHeader.FromAddress(addr, subject, new DateTimeOffset(2026, 7, 7, 9, 0, 0, TimeSpan.Zero));

    [Fact]
    public void Counts_top_senders_and_domains_descending()
    {
        var headers = new[]
        {
            H("a@x.com", "hi"), H("a@x.com", "hi2"), H("a@x.com", "hi3"),
            H("b@y.com", "yo"),  H("c@x.com", "sup"),
        };
        var report = MailAnalyzer.Analyze(headers, topN: 10);

        Assert.Equal(5, report.Total);
        Assert.Equal("a@x.com", report.TopSenders[0].Address);
        Assert.Equal(3, report.TopSenders[0].Count);
        // x.com = 4 (a×3 + c×1), y.com = 1
        Assert.Equal("x.com", report.TopDomains[0].Domain);
        Assert.Equal(4, report.TopDomains[0].Count);
    }

    [Fact]
    public void TopN_limits_results()
    {
        var headers = new[] { H("a@x.com", "1"), H("b@y.com", "2"), H("c@z.com", "3") };
        var report = MailAnalyzer.Analyze(headers, topN: 2);
        Assert.Equal(2, report.TopSenders.Count);
    }

    [Fact]
    public void NewSenders_lists_addresses_not_seen_before()
    {
        var headers = new[] { H("new@x.com", "1"), H("known@y.com", "2") };
        var report = MailAnalyzer.Analyze(headers, topN: 10, knownSenders: new[] { "known@y.com" });
        Assert.Contains("new@x.com", report.NewSenders);
        Assert.DoesNotContain("known@y.com", report.NewSenders);
    }

    [Fact]
    public void Empty_input_yields_zero_total()
    {
        var report = MailAnalyzer.Analyze(Array.Empty<MailHeader>(), topN: 10);
        Assert.Equal(0, report.Total);
        Assert.Empty(report.TopSenders);
    }
}
```

- [ ] **Step 2: 실패 확인**

Run: `dotnet test tests/Sentinel.Tests --filter FullyQualifiedName~MailAnalyzerSenderTests`
Expected: 컴파일 실패.

- [ ] **Step 3: 구현 — MailReport + Analyze(발신자/도메인)**

```csharp
// src/Sentinel.Modules.Mail/MailReport.cs
namespace Sentinel.Modules.Mail;

public sealed record SenderCount(string Address, int Count);
public sealed record DomainCount(string Domain, int Count);
public sealed record KeywordCount(string Keyword, int Count);
public sealed record CategoryCount(string Category, int Count);

public sealed record MailReport(
    int Total,
    IReadOnlyList<SenderCount> TopSenders,
    IReadOnlyList<DomainCount> TopDomains,
    IReadOnlyList<string> NewSenders,
    IReadOnlyList<KeywordCount> TopKeywords,
    IReadOnlyList<CategoryCount> Categories);
```

```csharp
// src/Sentinel.Modules.Mail/MailAnalyzer.cs
namespace Sentinel.Modules.Mail;

/// <summary>순수 함수 분석기. 네트워크·IO 없음 → 완전 단위 테스트 가능.</summary>
public static class MailAnalyzer
{
    public static MailReport Analyze(
        IReadOnlyList<MailHeader> headers,
        int topN,
        IReadOnlyCollection<string>? knownSenders = null,
        IReadOnlyList<KeywordRule>? rules = null)
    {
        var topSenders = headers
            .Where(h => h.SenderAddress is not null)
            .GroupBy(h => h.SenderAddress!, StringComparer.OrdinalIgnoreCase)
            .Select(g => new SenderCount(g.Key, g.Count()))
            .OrderByDescending(s => s.Count).ThenBy(s => s.Address, StringComparer.Ordinal)
            .Take(topN).ToList();

        var topDomains = headers
            .Where(h => h.SenderDomain is not null)
            .GroupBy(h => h.SenderDomain!, StringComparer.OrdinalIgnoreCase)
            .Select(g => new DomainCount(g.Key, g.Count()))
            .OrderByDescending(d => d.Count).ThenBy(d => d.Domain, StringComparer.Ordinal)
            .Take(topN).ToList();

        var known = knownSenders is null
            ? new HashSet<string>(StringComparer.OrdinalIgnoreCase)
            : new HashSet<string>(knownSenders, StringComparer.OrdinalIgnoreCase);
        var newSenders = headers
            .Where(h => h.SenderAddress is not null && !known.Contains(h.SenderAddress!))
            .Select(h => h.SenderAddress!).Distinct(StringComparer.OrdinalIgnoreCase)
            .OrderBy(x => x, StringComparer.Ordinal).ToList();

        // 키워드/분류는 T4.4에서 채움 (여기선 빈 리스트)
        var (keywords, categories) = KeywordAnalysis.Compute(headers, topN, rules);

        return new MailReport(headers.Count, topSenders, topDomains, newSenders, keywords, categories);
    }
}
```

> `KeywordAnalysis`와 `KeywordRule`은 T4.4에서 만든다. 이 Task에서 컴파일을 통과시키기 위해, 임시로 아래 최소 스텁을 같은 파일 하단이 아니라 T4.4에서 생성한다. **T4.3 컴파일을 위해** 먼저 최소 스텁을 Step 3에 포함한다:

```csharp
// src/Sentinel.Modules.Mail/KeywordAnalysis.cs  (T4.3에서 최소 스텁, T4.4에서 본구현으로 대체)
namespace Sentinel.Modules.Mail;

public sealed record KeywordRule(string Category, IReadOnlyList<string> Keywords);

public static class KeywordAnalysis
{
    public static (IReadOnlyList<KeywordCount>, IReadOnlyList<CategoryCount>) Compute(
        IReadOnlyList<MailHeader> headers, int topN, IReadOnlyList<KeywordRule>? rules)
        => (Array.Empty<KeywordCount>(), Array.Empty<CategoryCount>());
}
```

- [ ] **Step 4: 통과 확인 + 커밋**

Run: `dotnet test tests/Sentinel.Tests --filter FullyQualifiedName~MailAnalyzerSenderTests`
Expected: 4 tests PASS.

```bash
git add src/Sentinel.Modules.Mail tests/Sentinel.Tests
git commit -m "feat(mail): MailAnalyzer sender/domain/new-sender stats (pure)"
```

---

## Task 4.4: MailAnalyzer — 주제/키워드 + 규칙 분류

**Files:**
- Modify: `src/Sentinel.Modules.Mail/KeywordAnalysis.cs` (스텁 → 본구현)
- Test: `tests/Sentinel.Tests/Mail/KeywordAnalysisTests.cs`

**Interfaces:**
- Consumes: `MailHeader`, `KeywordRule`, `KeywordCount`, `CategoryCount`
- Produces: `KeywordAnalysis.Compute` — 제목 토큰화 → 키워드 빈도 Top N + 규칙 기반 카테고리 집계(대소문자 무시 substring 매칭, 미매칭은 "기타").

- [ ] **Step 1: 실패 테스트 작성**

```csharp
// tests/Sentinel.Tests/Mail/KeywordAnalysisTests.cs
using Sentinel.Modules.Mail;
using Xunit;

namespace Sentinel.Tests.Mail;

public class KeywordAnalysisTests
{
    private static MailHeader S(string subject) => MailHeader.FromAddress("x@y.com", subject, null);

    private static readonly IReadOnlyList<KeywordRule> Rules = new[]
    {
        new KeywordRule("뉴스레터", new[] { "newsletter", "뉴스레터", "weekly" }),
        new KeywordRule("영수증",   new[] { "receipt", "영수증", "invoice" }),
        new KeywordRule("알림",     new[] { "alert", "알림", "notification" }),
    };

    [Fact]
    public void Counts_subject_keyword_frequency()
    {
        var headers = new[] { S("Weekly newsletter"), S("weekly digest"), S("random note") };
        var (keywords, _) = KeywordAnalysis.Compute(headers, topN: 5, Rules);
        var weekly = keywords.First(k => k.Keyword == "weekly");
        Assert.Equal(2, weekly.Count);
    }

    [Fact]
    public void Classifies_by_rule_case_insensitive()
    {
        var headers = new[] { S("Your RECEIPT #12"), S("[알림] 로그인"), S("weekly newsletter"), S("점심 뭐 먹지") };
        var (_, categories) = KeywordAnalysis.Compute(headers, topN: 5, Rules);
        var map = categories.ToDictionary(c => c.Category, c => c.Count);
        Assert.Equal(1, map["영수증"]);
        Assert.Equal(1, map["알림"]);
        Assert.Equal(1, map["뉴스레터"]);
        Assert.Equal(1, map["기타"]);   // 미매칭
    }

    [Fact]
    public void No_rules_puts_everything_in_기타()
    {
        var headers = new[] { S("a"), S("b") };
        var (_, categories) = KeywordAnalysis.Compute(headers, topN: 5, rules: null);
        Assert.Equal(2, categories.Single(c => c.Category == "기타").Count);
    }
}
```

- [ ] **Step 2: 실패 확인**

Run: `dotnet test tests/Sentinel.Tests --filter FullyQualifiedName~KeywordAnalysisTests`
Expected: FAIL (스텁이 빈 리스트 반환).

- [ ] **Step 3: 본구현으로 대체**

```csharp
// src/Sentinel.Modules.Mail/KeywordAnalysis.cs  (본구현)
using System.Text.RegularExpressions;
namespace Sentinel.Modules.Mail;

public sealed record KeywordRule(string Category, IReadOnlyList<string> Keywords);

public static partial class KeywordAnalysis
{
    [GeneratedRegex(@"[\p{L}\p{N}]+", RegexOptions.CultureInvariant)]
    private static partial Regex TokenRegex();

    private const string Uncategorized = "기타";

    public static (IReadOnlyList<KeywordCount> Keywords, IReadOnlyList<CategoryCount> Categories) Compute(
        IReadOnlyList<MailHeader> headers, int topN, IReadOnlyList<KeywordRule>? rules)
    {
        // 키워드 빈도 (2글자 이상 토큰, 소문자 정규화)
        var freq = new Dictionary<string, int>(StringComparer.OrdinalIgnoreCase);
        foreach (var h in headers)
        {
            if (string.IsNullOrWhiteSpace(h.Subject)) continue;
            foreach (Match m in TokenRegex().Matches(h.Subject))
            {
                var token = m.Value.ToLowerInvariant();
                if (token.Length < 2) continue;
                freq[token] = freq.GetValueOrDefault(token) + 1;
            }
        }
        var keywords = freq
            .Select(kv => new KeywordCount(kv.Key, kv.Value))
            .OrderByDescending(k => k.Count).ThenBy(k => k.Keyword, StringComparer.Ordinal)
            .Take(topN).ToList();

        // 규칙 기반 분류 (제목에 키워드가 substring으로 존재하면 해당 카테고리; 첫 매칭 우선; 미매칭은 기타)
        var catCounts = new Dictionary<string, int>(StringComparer.Ordinal);
        foreach (var h in headers)
        {
            var subject = h.Subject ?? "";
            var category = Classify(subject, rules) ?? Uncategorized;
            catCounts[category] = catCounts.GetValueOrDefault(category) + 1;
        }
        var categories = catCounts
            .Select(kv => new CategoryCount(kv.Key, kv.Value))
            .OrderByDescending(c => c.Count).ThenBy(c => c.Category, StringComparer.Ordinal)
            .ToList();

        return (keywords, categories);
    }

    private static string? Classify(string subject, IReadOnlyList<KeywordRule>? rules)
    {
        if (rules is null) return null;
        foreach (var rule in rules)
            foreach (var kw in rule.Keywords)
                if (subject.Contains(kw, StringComparison.OrdinalIgnoreCase))
                    return rule.Category;
        return null;
    }
}
```

- [ ] **Step 4: 통과 확인 (키워드 테스트 + 기존 발신자 테스트 회귀)**

Run: `dotnet test tests/Sentinel.Tests --filter "FullyQualifiedName~KeywordAnalysisTests|FullyQualifiedName~MailAnalyzerSenderTests"`
Expected: 모두 PASS.

- [ ] **Step 5: 커밋**

```bash
git add src/Sentinel.Modules.Mail tests/Sentinel.Tests
git commit -m "feat(mail): subject keyword frequency + rule-based classification"
```

---

## Task 4.5: MailAnalyzeCapability (모듈 조립)

**Files:**
- Create: `src/Sentinel.Modules.Mail/MailModuleOptions.cs`
- Create: `src/Sentinel.Modules.Mail/MailAnalyzeCapability.cs`
- Create: `src/Sentinel.Modules.Mail/MailModuleServiceCollectionExtensions.cs`
- Test: `tests/Sentinel.Tests/Mail/MailAnalyzeCapabilityTests.cs`
- Create (test helper): `tests/Sentinel.Tests/Fakes/FakeMailSource.cs`, `tests/Sentinel.Tests/Fakes/InMemoryReportStore.cs`

**Interfaces:**
- Consumes: `ICapability`, `IMailSource`, `IReportStore`, `MailAnalyzer`, `SchemaBuilder`
- Produces:
  - `MailAnalyzeCapability : ICapability` — id `mail.analyze`. input `{since?, until?, topN?}`. `IMailSource.FetchHeadersAsync` → `MailAnalyzer.Analyze` → JSON 직렬화 → `IReportStore.SaveAsync` → `CapabilityResult.Ok(output, artifactId=reportId)`.
  - `AddMailModule(IServiceCollection, IConfiguration)` — `IMailSource`(ImapMailSource), 옵션, capability 등록.

- [ ] **Step 0: 패키지 설정 (Modules.Mail + 테스트)**

`Directory.Packages.props`에 추가(중복 금지):

```xml
<PackageVersion Include="Microsoft.Extensions.Configuration.Abstractions" Version="10.0.0" />
<PackageVersion Include="Microsoft.Extensions.Options.ConfigurationExtensions" Version="10.0.0" />
```

참조 추가:

```bash
# 모듈: IConfiguration 바인딩(Configure<T>(GetSection)) + AddSingleton
dotnet add src/Sentinel.Modules.Mail package Microsoft.Extensions.Configuration.Abstractions
dotnet add src/Sentinel.Modules.Mail package Microsoft.Extensions.Options.ConfigurationExtensions
dotnet add src/Sentinel.Modules.Mail package Microsoft.Extensions.DependencyInjection.Abstractions
# 테스트: Options.Create(...)
dotnet add tests/Sentinel.Tests package Microsoft.Extensions.Options
```

> `Microsoft.Extensions.DependencyInjection.Abstractions`(T2.4)와 `Microsoft.Extensions.Options`(T4.2)는 이미 중앙 버전에 있으므로 `PackageVersion` 재추가 없이 참조만 더한다.

- [ ] **Step 1: 테스트 헬퍼 작성**

```csharp
// tests/Sentinel.Tests/Fakes/FakeMailSource.cs
using Sentinel.Modules.Mail;
namespace Sentinel.Tests.Fakes;

public sealed class FakeMailSource(IReadOnlyList<MailHeader> headers) : IMailSource
{
    public Task<IReadOnlyList<MailHeader>> FetchHeadersAsync(DateTimeOffset begin, DateTimeOffset end, CancellationToken ct = default)
        => Task.FromResult(headers);
}
```

```csharp
// tests/Sentinel.Tests/Fakes/InMemoryReportStore.cs
using System.Collections.Concurrent;
using Sentinel.Abstractions;
namespace Sentinel.Tests.Fakes;

public sealed class InMemoryReportStore : IReportStore
{
    public ConcurrentDictionary<string, string> Saved { get; } = new();
    public Task SaveAsync(string id, string capabilityId, string payloadJson, DateTimeOffset now, CancellationToken ct)
    { Saved[id] = payloadJson; return Task.CompletedTask; }
    public Task<(string PayloadJson, DateTimeOffset CreatedAt)?> GetAsync(string id, CancellationToken ct)
        => Task.FromResult(Saved.TryGetValue(id, out var p) ? (p, DateTimeOffset.UtcNow) : ((string, DateTimeOffset)?)null);
}
```

- [ ] **Step 2: 실패 테스트 작성**

```csharp
// tests/Sentinel.Tests/Mail/MailAnalyzeCapabilityTests.cs
using System.Text.Json;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging.Abstractions;
using Sentinel.Abstractions;
using Sentinel.Modules.Mail;
using Sentinel.Tests.Fakes;
using Xunit;

namespace Sentinel.Tests.Mail;

public class MailAnalyzeCapabilityTests
{
    private static CapabilityContext Ctx(IReportStore store)
    {
        var sp = new ServiceCollection().AddSingleton(store).BuildServiceProvider();
        return new CapabilityContext { Logger = NullLogger.Instance, Services = sp };
    }

    [Fact]
    public void Descriptor_id_is_mail_analyze_with_object_schema()
    {
        var cap = new MailAnalyzeCapability(new FakeMailSource(Array.Empty<MailHeader>()), Microsoft.Extensions.Options.Options.Create(new MailModuleOptions()));
        Assert.Equal("mail.analyze", cap.Descriptor.Id);
        Assert.Equal("object", cap.Descriptor.InputSchema.GetProperty("type").GetString());
    }

    [Fact]
    public async Task Execute_analyzes_and_saves_report_with_artifact_id()
    {
        var headers = new[]
        {
            MailHeader.FromAddress("a@x.com", "weekly newsletter", DateTimeOffset.UtcNow),
            MailHeader.FromAddress("a@x.com", "receipt #1", DateTimeOffset.UtcNow),
        };
        var store = new InMemoryReportStore();
        var cap = new MailAnalyzeCapability(new FakeMailSource(headers), Microsoft.Extensions.Options.Options.Create(new MailModuleOptions()));
        var input = JsonSerializer.SerializeToElement(new { topN = 10 });

        var result = await cap.ExecuteAsync(Ctx(store), input, default);

        Assert.Equal(CapabilityStatus.Succeeded, result.Status);
        Assert.NotNull(result.ArtifactId);
        Assert.True(store.Saved.ContainsKey(result.ArtifactId!));
        Assert.Equal(2, result.Output!.Value.GetProperty("total").GetInt32());
    }
}
```

- [ ] **Step 3: 실패 확인**

Run: `dotnet test tests/Sentinel.Tests --filter FullyQualifiedName~MailAnalyzeCapabilityTests`
Expected: 컴파일 실패.

- [ ] **Step 4: 구현 — 옵션 + capability**

```csharp
// src/Sentinel.Modules.Mail/MailModuleOptions.cs
namespace Sentinel.Modules.Mail;

public sealed class MailModuleOptions
{
    public const string SectionName = "MailModule";
    public int DefaultTopN { get; set; } = 20;
    public int DefaultLookbackDays { get; set; } = 30;
    public List<KeywordRuleConfig> Rules { get; set; } = new();
}

/// <summary>appsettings 바인딩용 (KeywordRule은 IReadOnlyList라 별도 config 타입).</summary>
public sealed class KeywordRuleConfig
{
    public string Category { get; set; } = "";
    public List<string> Keywords { get; set; } = new();
}
```

```csharp
// src/Sentinel.Modules.Mail/MailAnalyzeCapability.cs
using System.Text.Json;
using Microsoft.Extensions.Options;
using Sentinel.Abstractions;
namespace Sentinel.Modules.Mail;

public sealed class MailAnalyzeCapability(IMailSource mailSource, IOptions<MailModuleOptions> options) : ICapability
{
    private readonly MailModuleOptions _o = options.Value;

    public CapabilityDescriptor Descriptor { get; } = new(
        Id: "mail.analyze",
        Name: "메일 분석",
        Description: "IMAP 메일함 헤더를 분석해 발신자/도메인·주제/키워드 통계 리포트를 생성한다.",
        InputSchema: SchemaBuilder.Object(
            ("since", "string", false, "시작일 ISO-8601 (미지정 시 기본 조회기간)"),
            ("until", "string", false, "종료일 ISO-8601 (미지정 시 현재)"),
            ("topN", "integer", false, "상위 N 개수")));

    public async Task<CapabilityResult> ExecuteAsync(CapabilityContext ctx, JsonElement input, CancellationToken ct)
    {
        var now = DateTimeOffset.UtcNow;
        var until = TryDate(input, "until") ?? now;
        var since = TryDate(input, "since") ?? now.AddDays(-_o.DefaultLookbackDays);
        var topN = TryInt(input, "topN") ?? _o.DefaultTopN;

        var headers = await mailSource.FetchHeadersAsync(since, until, ct);
        var rules = _o.Rules.Count == 0 ? null
            : _o.Rules.Select(r => new KeywordRule(r.Category, r.Keywords)).ToList();
        var report = MailAnalyzer.Analyze(headers, topN, knownSenders: null, rules: rules);

        var payload = JsonSerializer.SerializeToElement(new
        {
            total = report.Total,
            topSenders = report.TopSenders,
            topDomains = report.TopDomains,
            newSenders = report.NewSenders,
            topKeywords = report.TopKeywords,
            categories = report.Categories,
            range = new { since, until },
        });

        var store = ctx.Services.GetService(typeof(IReportStore)) as IReportStore
                    ?? throw new InvalidOperationException("IReportStore not registered");
        var reportId = $"mail-{now:yyyyMMddTHHmmssfff}-{Guid.NewGuid():N}";
        await store.SaveAsync(reportId, Descriptor.Id, payload.GetRawText(), now, ct);

        return CapabilityResult.Ok(payload, reportId);
    }

    private static DateTimeOffset? TryDate(JsonElement input, string name)
        => input.ValueKind == JsonValueKind.Object
           && input.TryGetProperty(name, out var v) && v.ValueKind == JsonValueKind.String
           && DateTimeOffset.TryParse(v.GetString(), out var d) ? d : null;

    private static int? TryInt(JsonElement input, string name)
        => input.ValueKind == JsonValueKind.Object
           && input.TryGetProperty(name, out var v) && v.ValueKind == JsonValueKind.Number
           && v.TryGetInt32(out var i) ? i : null;
}
```

- [ ] **Step 5: 구현 — DI 확장**

```csharp
// src/Sentinel.Modules.Mail/MailModuleServiceCollectionExtensions.cs
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Sentinel.Abstractions;
namespace Sentinel.Modules.Mail;

public static class MailModuleServiceCollectionExtensions
{
    public static IServiceCollection AddMailModule(this IServiceCollection services, IConfiguration config)
    {
        services.Configure<ImapOptions>(config.GetSection(ImapOptions.SectionName));
        services.Configure<MailModuleOptions>(config.GetSection(MailModuleOptions.SectionName));
        services.AddSingleton<IMailSource, ImapMailSource>();
        services.AddSingleton<ICapability, MailAnalyzeCapability>();
        return services;
    }
}
```

- [ ] **Step 6: 통과 확인 + 커밋**

Run: `dotnet test tests/Sentinel.Tests --filter FullyQualifiedName~MailAnalyzeCapabilityTests`
Expected: 2 tests PASS.

```bash
git add src/Sentinel.Modules.Mail tests/Sentinel.Tests
git commit -m "feat(mail): MailAnalyzeCapability wiring analyzer+source+report store + DI ext"
```

---

# Phase 5 — Host (`Sentinel.Host`, ASP.NET Core)

> Program.cs를 작게 유지하기 위해 **컴포지션 확장 메서드**로 분리한다: `AddSentinelPlatform`(DI), `MapSentinelApi`(REST), MCP 등록, Blazor 등록. 각 Task가 자기 확장만 추가하므로 Program.cs 중복이 없다.

## Task 5.1: Host 부트스트랩 + DI 컴포지션 + 호스티드 서비스

**Files:**
- Create: `src/Sentinel.Host/Composition/SentinelPlatformExtensions.cs`
- Modify: `src/Sentinel.Host/Program.cs`
- Create: `src/Sentinel.Host/appsettings.json` (수정), `src/Sentinel.Host/wwwroot/app.css`
- Modify: `Directory.Packages.props`, `src/Sentinel.Host/Sentinel.Host.csproj`

**Interfaces:**
- Consumes: 모든 이전 산출물 (`ICapabilityRegistry`, `IJobQueue`, `JobService`, `IJobStatusNotifier`, `IClock`, `IJobRunStore`, `IReportStore`, `SentinelDbContext`, `AddMailModule`, `DbMigratorHostedService`, `JobWorker`, `SchedulerWorker`)
- Produces:
  - `IServiceCollection.AddSentinelPlatform(IConfiguration)` — 플랫폼 전체 DI 배선.
  - `public partial class Program` (WebApplicationFactory용).
  - 기동되는 Host: 마이그레이션 적용 → 워커/스케줄러 실행.

> csproj/패키지: Host는 이미 `Microsoft.NET.Sdk.Web`. `Sentinel.Infrastructure`가 EF를 참조하므로 Host도 EF 타입(`AddDbContextFactory`) 사용 위해 `Microsoft.EntityFrameworkCore.Sqlite`를 참조에 포함(이미 Infrastructure 통해 전이되지만 명시적 `using` 위해 프로젝트 참조로 충분). 별도 NuGet 불필요.

- [ ] **Step 1: DI 컴포지션 확장 작성**

```csharp
// src/Sentinel.Host/Composition/SentinelPlatformExtensions.cs
using System.Collections.Concurrent;
using Microsoft.EntityFrameworkCore;
using Sentinel.Abstractions;
using Sentinel.Core.Capabilities;
using Sentinel.Core.Jobs;
using Sentinel.Core.Scheduling;
using Sentinel.Infrastructure.Persistence;
using Sentinel.Modules.Mail;

namespace Sentinel.Host.Composition;

public static class SentinelPlatformExtensions
{
    public static IServiceCollection AddSentinelPlatform(this IServiceCollection services, IConfiguration config)
    {
        // --- 영속 (팩토리 → 싱글턴 저장소, captive-dependency 회피) ---
        services.AddDbContextFactory<SentinelDbContext>(o => o.UseSqlite($"Data Source={SentinelDbPath.Default()}"));
        services.AddSingleton<IJobRunStore, EfJobRunStore>();
        services.AddSingleton<IReportStore, EfReportStore>();

        // --- 코어 ---
        services.AddSingleton<IClock, SystemClock>();
        services.AddSingleton<IJobQueue, ChannelJobQueue>();
        services.AddSingleton<ICapabilityRegistry, CapabilityRegistry>();
        services.AddSingleton<IJobStatusNotifier, JobStatusNotifier>();
        services.AddSingleton<JobService>();
        services.AddSingleton<IJobService>(sp => sp.GetRequiredService<JobService>());
        services.AddSingleton<ConcurrentDictionary<Guid, TaskCompletionSource<JobRun>>>(
            sp => sp.GetRequiredService<JobService>().Signals);

        // --- 스케줄 (슬라이스1 기본 없음; 이후 config 바인딩) ---
        services.AddSingleton<IReadOnlyList<ScheduledJob>>(_ => Array.Empty<ScheduledJob>());

        // --- 모듈 (ICapability 등록) ---
        services.AddMailModule(config);

        // --- 호스티드 서비스: 마이그레이터가 워커보다 먼저 ---
        services.AddHostedService<DbMigratorHostedService>();
        services.AddHostedService<JobWorker>();
        services.AddHostedService<SchedulerWorker>();
        return services;
    }
}
```

- [ ] **Step 2: Program.cs 작성 (베이스)**

```csharp
// src/Sentinel.Host/Program.cs
using Sentinel.Host.Composition;

var builder = WebApplication.CreateBuilder(args);
builder.Services.AddSentinelPlatform(builder.Configuration);

var app = builder.Build();

app.MapGet("/health", () => Results.Ok(new { status = "ok" }));

app.Run();

// WebApplicationFactory<Program> 용
public partial class Program { }
```

- [ ] **Step 3: appsettings.json 기본값 + wwwroot 자리**

```jsonc
// src/Sentinel.Host/appsettings.json
{
  "Logging": { "LogLevel": { "Default": "Information", "Microsoft.AspNetCore": "Warning" } },
  "AllowedHosts": "*",
  "MailModule": {
    "DefaultTopN": 20,
    "DefaultLookbackDays": 30,
    "Rules": [
      { "Category": "뉴스레터", "Keywords": ["newsletter", "뉴스레터", "weekly", "digest"] },
      { "Category": "영수증",   "Keywords": ["receipt", "영수증", "invoice", "결제"] },
      { "Category": "알림",     "Keywords": ["alert", "알림", "notification", "notice"] }
    ]
  }
  // Imap 자격증명은 여기 두지 말 것 — user-secrets/환경변수/DPAPI 사용
}
```

```css
/* src/Sentinel.Host/wwwroot/app.css */
body { font-family: system-ui, sans-serif; margin: 1.5rem; }
```

- [ ] **Step 4: 기동 스모크 확인**

Run: `dotnet run --project src/Sentinel.Host --urls http://localhost:5080 &` 후 `curl -s http://localhost:5080/health` (또는 브라우저). 확인 후 프로세스 종료.
Expected: `{"status":"ok"}` 응답. 최초 기동 시 `%LocalAppData%\xzawedSentinel\sentinel.db`가 생성되고 마이그레이션이 적용됨(로그에 `Applied migration InitialCreate`).

- [ ] **Step 5: 커밋**

```bash
git add src/Sentinel.Host Directory.Packages.props
git commit -m "feat(host): bootstrap ASP.NET Core host + platform DI + hosted services (migrate/worker/scheduler)"
```

---

## Task 5.2: REST API (Minimal API)

**Files:**
- Create: `src/Sentinel.Host/Api/SentinelApi.cs`
- Modify: `src/Sentinel.Host/Program.cs` (+`app.MapSentinelApi();`)
- Test: (통합 테스트는 T6.1에서)

**Interfaces:**
- Consumes: `ICapabilityRegistry`, `IJobService`, `IJobRunStore`, `IReportStore`
- Produces: `IEndpointRouteBuilder.MapSentinelApi()` — 엔드포인트:
  - `GET /api/capabilities` → descriptor 목록
  - `POST /api/capabilities/{id}/run` → 입력 JSON으로 실행·대기, 200 `{jobRunId,status,reportId}` / 404
  - `GET /api/jobs` / `GET /api/jobs/{id}` → 실행 상태
  - `GET /api/reports/{id}` → 리포트 payload

- [ ] **Step 1: 엔드포인트 구현**

```csharp
// src/Sentinel.Host/Api/SentinelApi.cs
using System.Text.Json;
using Sentinel.Abstractions;
using Sentinel.Core.Capabilities;
using Sentinel.Core.Jobs;

namespace Sentinel.Host.Api;

public static class SentinelApi
{
    public static IEndpointRouteBuilder MapSentinelApi(this IEndpointRouteBuilder app)
    {
        var g = app.MapGroup("/api");

        g.MapGet("/capabilities", (ICapabilityRegistry reg) =>
            Results.Ok(reg.List().Select(d => new
            {
                d.Id, d.Name, d.Description, InputSchema = d.InputSchema
            })));

        g.MapPost("/capabilities/{id}/run", async (
            string id, JsonElement body, ICapabilityRegistry reg, IJobService jobs, CancellationToken ct) =>
        {
            if (!reg.TryGet(id, out _)) return Results.NotFound(new { error = $"unknown capability: {id}" });
            var input = body.ValueKind == JsonValueKind.Undefined ? JsonSerializer.SerializeToElement(new { }) : body;
            var run = await jobs.RunAndWaitAsync(id, input, ct);
            return Results.Ok(new { jobRunId = run.Id, status = run.Status.ToString(), reportId = run.ReportId, error = run.Error });
        });

        g.MapGet("/jobs", async (IJobRunStore store, CancellationToken ct) =>
            Results.Ok((await store.ListRecentAsync(50, ct)).Select(Project)));

        g.MapGet("/jobs/{id:guid}", async (Guid id, IJobRunStore store, CancellationToken ct) =>
        {
            var run = await store.GetAsync(id, ct);
            return run is null ? Results.NotFound() : Results.Ok(Project(run));
        });

        g.MapGet("/reports/{id}", async (string id, IReportStore store, CancellationToken ct) =>
        {
            var rep = await store.GetAsync(id, ct);
            return rep is null
                ? Results.NotFound()
                : Results.Content(rep.Value.PayloadJson, "application/json");
        });

        return app;
    }

    private static object Project(JobRun r) => new
    {
        r.Id, r.CapabilityId, status = r.Status.ToString(),
        r.CreatedAt, r.StartedAt, r.FinishedAt, r.ReportId, r.Error
    };
}
```

- [ ] **Step 2: Program.cs에 매핑 추가**

`app.MapGet("/health", ...)` 아래에 추가:

```csharp
app.MapSentinelApi();
```

(파일 상단에 `using Sentinel.Host.Api;` 추가.)

- [ ] **Step 3: 수동 확인**

Run: Host 기동 후 `curl -s http://localhost:5080/api/capabilities`
Expected: `mail.analyze` descriptor가 JSON 배열로 반환(InputSchema 포함).

- [ ] **Step 4: 커밋**

```bash
git add src/Sentinel.Host
git commit -m "feat(host): REST API for capabilities/jobs/reports (minimal API)"
```

---

## Task 5.3: MCP 서버 (동적 capability 툴)

**Files:**
- Create: `src/Sentinel.Host/Mcp/CapabilityTool.cs`
- Create: `src/Sentinel.Host/Composition/McpExtensions.cs`
- Modify: `src/Sentinel.Host/Program.cs`
- Modify: `Directory.Packages.props`, `src/Sentinel.Host/Sentinel.Host.csproj`

**Interfaces:**
- Consumes: `CapabilityDescriptor`, `ICapabilityRegistry`, `IJobService`, MCP SDK (`McpServerTool`, `Tool`, `CallToolResult`, `TextContentBlock`, `RequestContext<CallToolRequestParams>`)
- Produces:
  - `CapabilityTool : McpServerTool` — descriptor로 `ProtocolTool` 노출, 호출 시 `IJobService.RunAndWaitAsync(id, input)` → 텍스트 결과.
  - `AddSentinelMcp(builder)` — 등록된 capability descriptor마다 툴 생성, `app.MapMcp("/mcp")`.

> 패키지: `Directory.Packages.props`에 `<PackageVersion Include="ModelContextProtocol.AspNetCore" Version="1.4.0" />`, `dotnet add src/Sentinel.Host package ModelContextProtocol.AspNetCore`.
> ⚠️ **verify-at-impl**: MCP SDK 1.4.0의 정확한 네임스페이스(`ModelContextProtocol.Server`/`.Protocol`)와 `RequestContext.Services` 존재 여부를 구현 시 확인(Open risk 참조). 아래는 브리핑 기준 형태.

- [ ] **Step 1: CapabilityTool 구현**

```csharp
// src/Sentinel.Host/Mcp/CapabilityTool.cs
using System.Text.Json;
using Microsoft.Extensions.DependencyInjection;
using ModelContextProtocol.Protocol;
using ModelContextProtocol.Server;
using Sentinel.Abstractions;
using Sentinel.Core.Jobs;

namespace Sentinel.Host.Mcp;

/// <summary>런타임에 발견된 capability 1개를 MCP 툴로 노출. 호출을 잡 파이프라인으로 위임(대시보드에도 기록).</summary>
public sealed class CapabilityTool(CapabilityDescriptor descriptor) : McpServerTool
{
    public override Tool ProtocolTool => new()
    {
        Name = descriptor.Id,
        Description = descriptor.Description,
        InputSchema = descriptor.InputSchema,  // JSON Schema 2020-12, type:"object"
    };

    public override async ValueTask<CallToolResult> InvokeAsync(
        RequestContext<CallToolRequestParams> request, CancellationToken ct = default)
    {
        var jobs = request.Services!.GetRequiredService<IJobService>();
        var input = request.Params?.Arguments is { } args
            ? JsonSerializer.SerializeToElement(args)
            : JsonSerializer.SerializeToElement(new { });

        var run = await jobs.RunAndWaitAsync(descriptor.Id, input, ct);
        var text = run.Status == RunStatus.Succeeded
            ? $"OK jobRunId={run.Id} reportId={run.ReportId}"
            : $"FAILED jobRunId={run.Id}: {run.Error}";

        return new CallToolResult
        {
            IsError = run.Status != RunStatus.Succeeded,
            Content = [new TextContentBlock { Text = text }],
        };
    }
}
```

- [ ] **Step 2: MCP 등록 확장 구현**

```csharp
// src/Sentinel.Host/Composition/McpExtensions.cs
using ModelContextProtocol.Server;
using Sentinel.Core.Capabilities;
using Sentinel.Host.Mcp;

namespace Sentinel.Host.Composition;

public static class McpExtensions
{
    /// <summary>등록된 capability descriptor로 MCP 툴을 만들어 서버에 등록.</summary>
    public static WebApplicationBuilder AddSentinelMcp(this WebApplicationBuilder builder)
    {
        // 임시 프로바이더로 descriptor만 수집(툴은 호출 시 request.Services에서 IJobService 해석 → provider 캡처 불필요)
        McpServerTool[] tools;
        using (var tmp = builder.Services.BuildServiceProvider())
        {
            var registry = tmp.GetRequiredService<ICapabilityRegistry>();
            tools = registry.List().Select(d => (McpServerTool)new CapabilityTool(d)).ToArray();
        }

        builder.Services.AddMcpServer()
            .WithHttpTransport(o => o.Stateless = true)   // Streamable HTTP(stateless)
            .WithTools(tools);

        return builder;
    }
}
```

- [ ] **Step 3: Program.cs 배선**

`var app = builder.Build();` **이전**에:

```csharp
builder.AddSentinelMcp();
```

`app.Run();` **이전**(다른 Map 뒤)에:

```csharp
app.MapMcp("/mcp");
```

(상단에 `using Sentinel.Host.Composition;` — 이미 있으면 생략.)

- [ ] **Step 4: 빌드 + 기동 확인**

Run: `dotnet build src/Sentinel.Host` 후 Host 기동. MCP 엔드포인트 존재 확인(프로토콜 호출은 T6.3 E2E에서 검증).
Expected: 빌드 성공, 기동 시 예외 없음. `/mcp`가 매핑됨.

- [ ] **Step 5: 커밋**

```bash
git add src/Sentinel.Host Directory.Packages.props
git commit -m "feat(host): expose each capability as an MCP tool over /mcp (streamable http)"
```

---

## Task 5.4: Blazor 대시보드 — 인프라 + 기능/잡 페이지

**Files:**
- Create: `src/Sentinel.Host/Components/App.razor`, `Routes.razor`, `_Imports.razor`
- Create: `src/Sentinel.Host/Components/Layout/MainLayout.razor`
- Create: `src/Sentinel.Host/Components/Pages/Home.razor`
- Create: `src/Sentinel.Host/Components/Pages/Jobs.razor`
- Modify: `src/Sentinel.Host/Program.cs` (Blazor 등록)

**Interfaces:**
- Consumes: `ICapabilityRegistry`, `IJobService`, `IJobRunStore`, `IJobStatusNotifier`
- Produces: Blazor Server UI. `/` = 기능 목록 + 실행, `/jobs` = 실시간 잡 상태.

> 최신 호스트 모델: `App.razor` + `blazor.web.js` + `@rendermode InteractiveServer`. `MapBlazorHub` 호출 금지(자동). `UseAntiforgery()` 필수.

- [ ] **Step 1: Blazor 등록 (Program.cs)**

`AddSentinelPlatform` 뒤에 추가:

```csharp
builder.Services.AddRazorComponents().AddInteractiveServerComponents();
```

`app.Run();` 이전, 라우팅 뒤에 추가:

```csharp
app.UseStaticFiles();
app.UseAntiforgery();
app.MapRazorComponents<Sentinel.Host.Components.App>().AddInteractiveServerRenderMode();
```

- [ ] **Step 2: 셸 컴포넌트**

```razor
@* src/Sentinel.Host/Components/App.razor *@
<!DOCTYPE html>
<html lang="ko">
<head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <base href="/" />
    <link rel="stylesheet" href="app.css" />
    <HeadOutlet />
</head>
<body>
    <Routes />
    <script src="_framework/blazor.web.js"></script>
</body>
</html>
```

```razor
@* src/Sentinel.Host/Components/Routes.razor *@
<Router AppAssembly="@typeof(Program).Assembly">
    <Found Context="routeData">
        <RouteView RouteData="@routeData" DefaultLayout="@typeof(Layout.MainLayout)" />
    </Found>
    <NotFound><p>Not found</p></NotFound>
</Router>
```

```razor
@* src/Sentinel.Host/Components/_Imports.razor *@
@using System.Text.Json
@using Microsoft.AspNetCore.Components.Routing
@using Microsoft.AspNetCore.Components.Web
@using Sentinel.Host.Components
@using Sentinel.Host.Components.Layout
@using Sentinel.Abstractions
@using Sentinel.Core.Capabilities
@using Sentinel.Core.Jobs
```

```razor
@* src/Sentinel.Host/Components/Layout/MainLayout.razor *@
@inherits LayoutComponentBase
<nav style="margin-bottom:1rem;display:flex;gap:1rem">
    <a href="/">기능</a>
    <a href="/jobs">작업</a>
</nav>
<main>@Body</main>
```

- [ ] **Step 3: Home 페이지 (기능 목록 + 실행)**

```razor
@* src/Sentinel.Host/Components/Pages/Home.razor *@
@page "/"
@rendermode InteractiveServer
@inject ICapabilityRegistry Registry
@inject IJobService Jobs
@inject NavigationManager Nav

<h1>기능 (Capabilities)</h1>
<ul>
@foreach (var cap in Registry.List())
{
    <li>
        <strong>@cap.Name</strong> <code>@cap.Id</code> — @cap.Description
        <button data-cap="@cap.Id" disabled="@_running" @onclick="() => RunAsync(cap.Id)">실행</button>
    </li>
}
</ul>

@if (_lastReportId is not null)
{
    <p data-testid="last-report">
        완료: <a href="@($"/report/{_lastReportId}")">리포트 보기</a> (@_lastStatus)
    </p>
}

@code {
    private bool _running;
    private string? _lastReportId;
    private string? _lastStatus;

    private async Task RunAsync(string id)
    {
        _running = true;
        try
        {
            var run = await Jobs.RunAndWaitAsync(id, JsonSerializer.SerializeToElement(new { }));
            _lastStatus = run.Status.ToString();
            _lastReportId = run.ReportId;
        }
        finally { _running = false; }
    }
}
```

- [ ] **Step 4: Jobs 페이지 (실시간)**

```razor
@* src/Sentinel.Host/Components/Pages/Jobs.razor *@
@page "/jobs"
@rendermode InteractiveServer
@implements IDisposable
@inject IJobRunStore Store
@inject IJobStatusNotifier Notifier

<h1>작업 (Jobs)</h1>
<table data-testid="jobs-table">
    <thead><tr><th>capability</th><th>status</th><th>report</th></tr></thead>
    <tbody>
    @foreach (var r in _runs)
    {
        <tr><td>@r.CapabilityId</td><td data-status="@r.Status">@r.Status</td><td>@r.ReportId</td></tr>
    }
    </tbody>
</table>

@code {
    private IReadOnlyList<JobRun> _runs = Array.Empty<JobRun>();

    protected override async Task OnInitializedAsync()
    {
        _runs = await Store.ListRecentAsync(50, default);
        Notifier.Changed += OnChanged;
    }

    private async void OnChanged(JobRun _)
        => await InvokeAsync(async () => { _runs = await Store.ListRecentAsync(50, default); StateHasChanged(); });

    public void Dispose() => Notifier.Changed -= OnChanged;
}
```

- [ ] **Step 5: 빌드 + 수동 확인**

Run: Host 기동 후 브라우저로 `http://localhost:5080/` → "실행" 클릭(단, 실제 IMAP 미설정 시 실패 표시가 정상) → `/jobs`에서 상태 확인.
Expected: 페이지 렌더, 실행 버튼 동작, 잡이 목록에 실시간 반영. (IMAP 자격증명 없으면 status=Failed로 표시되며 이는 정상 — 연결 계약 검증은 E2E에서 페이크로.)

- [ ] **Step 6: 커밋**

```bash
git add src/Sentinel.Host
git commit -m "feat(host): Blazor Server dashboard — capabilities + live jobs pages"
```

---

## Task 5.5: 리포트 페이지 + 인라인 SVG 막대차트

**Files:**
- Create: `src/Sentinel.Host/Components/Shared/BarChart.razor`
- Create: `src/Sentinel.Host/Components/Pages/Report.razor`
- Test: `tests/Sentinel.Tests/Host/BarChartModelTests.cs`

**Interfaces:**
- Consumes: `IReportStore`
- Produces:
  - `BarChart`(파라미터 `Items: IReadOnlyList<(string Label,int Value)>`, `Title`) — 자체 포함 SVG, JS 없음.
  - `/report/{id}` 페이지 — payload JSON 파싱 → 발신자/도메인/카테고리 차트.
  - 순수 헬퍼 `ChartScale.BarWidths(values, maxPixels)` (테스트 대상).

- [ ] **Step 1: 실패 테스트 작성 (순수 스케일 계산)**

```csharp
// tests/Sentinel.Tests/Host/BarChartModelTests.cs
using Sentinel.Host.Components.Shared;
using Xunit;

namespace Sentinel.Tests.Host;

public class BarChartModelTests
{
    [Fact]
    public void BarWidths_scales_largest_to_max_pixels()
    {
        var widths = ChartScale.BarWidths(new[] { 5, 10, 0 }, maxPixels: 200);
        Assert.Equal(100, widths[0]);  // 5/10 * 200
        Assert.Equal(200, widths[1]);  // 최대값
        Assert.Equal(0, widths[2]);
    }

    [Fact]
    public void BarWidths_all_zero_returns_zeros_no_divide_by_zero()
    {
        var widths = ChartScale.BarWidths(new[] { 0, 0 }, maxPixels: 200);
        Assert.Equal(new[] { 0, 0 }, widths);
    }
}
```

> ⚠️ **이 Task에서 먼저 설정**: `Sentinel.Host`는 `Microsoft.NET.Sdk.Web` 프로젝트라, 테스트가 그 타입(`ChartScale`)을 참조하려면 `tests/Sentinel.Tests/Sentinel.Tests.csproj`에 아래를 **지금** 추가한다(T6.1도 이 참조를 재사용):
> ```xml
> <ItemGroup>
>   <FrameworkReference Include="Microsoft.AspNetCore.App" />
>   <ProjectReference Include="..\..\src\Sentinel.Host\Sentinel.Host.csproj" />
> </ItemGroup>
> ```
> `ChartScale`은 순수 C# 클래스지만, web SDK 어셈블리를 로드하려면 `FrameworkReference`가 필요하다.

- [ ] **Step 2: 실패 확인**

Run: `dotnet test tests/Sentinel.Tests --filter FullyQualifiedName~BarChartModelTests`
Expected: 컴파일 실패.

- [ ] **Step 3: ChartScale + BarChart 구현**

```csharp
// src/Sentinel.Host/Components/Shared/ChartScale.cs
namespace Sentinel.Host.Components.Shared;

public static class ChartScale
{
    /// <summary>값 배열을 최대값 기준 maxPixels로 정규화한 막대 폭(px, 정수) 배열로.</summary>
    public static int[] BarWidths(IReadOnlyList<int> values, int maxPixels)
    {
        int max = values.Count == 0 ? 0 : values.Max();
        if (max <= 0) return new int[values.Count];
        return values.Select(v => (int)Math.Round((double)v / max * maxPixels)).ToArray();
    }
}
```

```razor
@* src/Sentinel.Host/Components/Shared/BarChart.razor *@
@using Sentinel.Host.Components.Shared
@if (Items.Count > 0)
{
    var widths = ChartScale.BarWidths(Items.Select(i => i.Value).ToArray(), 240);
    <div data-testid="chart-@Title">
        <h3>@Title</h3>
        <svg width="420" height="@(Items.Count * 26 + 8)" role="img" aria-label="@Title">
        @for (int i = 0; i < Items.Count; i++)
        {
            var y = i * 26 + 4;
            <text x="0" y="@(y + 14)" font-size="12">@Items[i].Label (@Items[i].Value)</text>
            <rect x="170" y="@y" width="@widths[i]" height="18" fill="#4c78a8"></rect>
        }
        </svg>
    </div>
}

@code {
    [Parameter, EditorRequired] public string Title { get; set; } = "";
    [Parameter, EditorRequired] public IReadOnlyList<(string Label, int Value)> Items { get; set; } = Array.Empty<(string, int)>();
}
```

- [ ] **Step 4: 통과 확인 (스케일)**

Run: `dotnet test tests/Sentinel.Tests --filter FullyQualifiedName~BarChartModelTests`
Expected: 2 tests PASS.

- [ ] **Step 5: Report 페이지 구현**

```razor
@* src/Sentinel.Host/Components/Pages/Report.razor *@
@page "/report/{Id}"
@inject Sentinel.Abstractions.IReportStore Store
@using Sentinel.Host.Components.Shared

<h1>리포트 @Id</h1>
@if (_notFound)
{
    <p data-testid="report-missing">리포트를 찾을 수 없습니다.</p>
}
else
{
    <p>총 메일 수: <span data-testid="report-total">@_total</span></p>
    <BarChart Title="TopSenders" Items="_senders" />
    <BarChart Title="TopDomains" Items="_domains" />
    <BarChart Title="Categories" Items="_categories" />
}

@code {
    [Parameter] public string Id { get; set; } = "";
    private bool _notFound;
    private int _total;
    private IReadOnlyList<(string, int)> _senders = Array.Empty<(string, int)>();
    private IReadOnlyList<(string, int)> _domains = Array.Empty<(string, int)>();
    private IReadOnlyList<(string, int)> _categories = Array.Empty<(string, int)>();

    protected override async Task OnParametersSetAsync()
    {
        var rep = await Store.GetAsync(Id, default);
        if (rep is null) { _notFound = true; return; }
        using var doc = JsonDocument.Parse(rep.Value.PayloadJson);
        var root = doc.RootElement;
        _total = root.GetProperty("total").GetInt32();
        _senders = Read(root, "topSenders", "address", "count");
        _domains = Read(root, "topDomains", "domain", "count");
        _categories = Read(root, "categories", "category", "count");
    }

    private static IReadOnlyList<(string, int)> Read(JsonElement root, string arr, string labelProp, string valProp)
    {
        if (!root.TryGetProperty(arr, out var a) || a.ValueKind != JsonValueKind.Array) return Array.Empty<(string, int)>();
        var list = new List<(string, int)>();
        foreach (var e in a.EnumerateArray())
            list.Add((e.GetProperty(labelProp).GetString() ?? "", e.GetProperty(valProp).GetInt32()));
        return list;
    }
}
```

> 참고: 페이로드의 배열 프로퍼티명은 `MailAnalyzeCapability`가 직렬화한 `topSenders/topDomains/categories`와 record 프로퍼티명(camelCase: `address`,`count`,`domain`,`category`)에 맞춘다. `System.Text.Json` 기본은 PascalCase이므로, 직렬화 시 `JsonSerializerOptions(PropertyNamingPolicy=CamelCase)`를 쓰거나 페이지에서 PascalCase 프로퍼티명(`Address`,`Count`,`Domain`,`Category`)으로 읽는다. **일관성 위해**: `MailAnalyzeCapability`의 익명객체는 이미 camelCase 키(`total`,`topSenders`)를 쓰되, 내부 record(`SenderCount.Address`)는 STJ 기본 PascalCase로 직렬화됨 → 여기서는 `"Address"`,`"Count"`,`"Domain"`,`"Category"`(PascalCase)로 읽어야 함. 아래 Step 6에서 이 일치를 통합 테스트로 고정한다.

- [ ] **Step 6: 프로퍼티명 일치 고정 (직렬화 계약 테스트)**

`Read(...)`의 프로퍼티명을 실제 직렬화 결과에 맞춘다. `MailAnalyzeCapability`가 `JsonSerializer.SerializeToElement(new { total, topSenders = report.TopSenders, ... })`로 만들 때, `report.TopSenders`는 `List<SenderCount>`이고 `SenderCount(string Address,int Count)`는 STJ 기본으로 `"Address"`,`"Count"` 키가 된다. 따라서 `Report.razor`의 `Read` 호출을 다음으로 수정:

```csharp
_senders = Read(root, "topSenders", "Address", "Count");
_domains = Read(root, "topDomains", "Domain", "Count");
_categories = Read(root, "categories", "Category", "Count");
```

이 계약은 T6.1 통합 테스트에서 `GET /api/reports/{id}` 응답의 키를 단언해 고정한다.

- [ ] **Step 7: 커밋**

```bash
git add src/Sentinel.Host tests/Sentinel.Tests
git commit -m "feat(host): report page with self-contained inline SVG bar charts"
```

---

# Phase 6 — 테스트 (통합 + E2E)

## Task 6.1: 통합 테스트 — WebApplicationFactory + 페이크 IMAP (REST 전 흐름)

**Files:**
- Create: `tests/Sentinel.Tests/Integration/SentinelWebFactory.cs`
- Create: `tests/Sentinel.Tests/Integration/RestFlowTests.cs`
- Modify: `Directory.Packages.props`, `tests/Sentinel.Tests/Sentinel.Tests.csproj`

**Interfaces:**
- Consumes: `WebApplicationFactory<Program>`, `IMailSource`(페이크로 오버라이드), `IDbContextFactory<SentinelDbContext>`(임시 DB로 오버라이드)
- Produces: 인메모리 Host로 `POST /api/capabilities/mail.analyze/run` → `GET /api/reports/{id}` 전 흐름 검증.

> 패키지: `Directory.Packages.props`에 `<PackageVersion Include="Microsoft.AspNetCore.Mvc.Testing" Version="10.0.9" />`.
> csproj: `FrameworkReference`와 Host `ProjectReference`는 **T5.5에서 이미 추가됨**. 여기서는 패키지만 추가(중복 방지):
> ```xml
> <ItemGroup>
>   <PackageReference Include="Microsoft.AspNetCore.Mvc.Testing" />
> </ItemGroup>
> ```

- [ ] **Step 1: 커스텀 팩토리 (페이크 IMAP + 임시 DB)**

```csharp
// tests/Sentinel.Tests/Integration/SentinelWebFactory.cs
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Sentinel.Infrastructure.Persistence;
using Sentinel.Modules.Mail;
using Sentinel.Tests.Fakes;

namespace Sentinel.Tests.Integration;

public sealed class SentinelWebFactory : WebApplicationFactory<Program>
{
    private readonly string _dbFile = Path.Combine(Path.GetTempPath(), $"sentinel-it-{Guid.NewGuid():N}.db");
    public IReadOnlyList<MailHeader> Headers { get; set; } = new[]
    {
        MailHeader.FromAddress("a@x.com", "weekly newsletter", DateTimeOffset.UtcNow),
        MailHeader.FromAddress("a@x.com", "receipt #7",       DateTimeOffset.UtcNow),
        MailHeader.FromAddress("b@y.com", "안녕하세요",         DateTimeOffset.UtcNow),
    };

    protected override void ConfigureWebHost(IWebHostBuilder builder)
    {
        builder.ConfigureTestServices(services =>
        {
            // 실 IMAP → 페이크
            services.RemoveAll<IMailSource>();
            services.AddSingleton<IMailSource>(new FakeMailSource(Headers));

            // 실 DB → 임시 파일 DB
            services.RemoveAll<DbContextOptions<SentinelDbContext>>();
            services.RemoveAll(typeof(Microsoft.EntityFrameworkCore.IDbContextFactory<SentinelDbContext>));
            services.AddDbContextFactory<SentinelDbContext>(o => o.UseSqlite($"Data Source={_dbFile}"));
        });
    }

    protected override void Dispose(bool disposing)
    {
        base.Dispose(disposing);
        if (File.Exists(_dbFile)) File.Delete(_dbFile);
    }
}
```

- [ ] **Step 2: 실패 테스트 작성**

```csharp
// tests/Sentinel.Tests/Integration/RestFlowTests.cs
using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using Xunit;

namespace Sentinel.Tests.Integration;

public class RestFlowTests : IClassFixture<SentinelWebFactory>
{
    private readonly SentinelWebFactory _factory;
    public RestFlowTests(SentinelWebFactory factory) => _factory = factory;

    [Fact]
    public async Task Capabilities_endpoint_lists_mail_analyze()
    {
        var client = _factory.CreateClient();
        var doc = await client.GetFromJsonAsync<JsonElement>("/api/capabilities");
        var ids = doc.EnumerateArray().Select(e => e.GetProperty("id").GetString()).ToArray();
        Assert.Contains("mail.analyze", ids);
    }

    [Fact]
    public async Task Run_then_fetch_report_returns_expected_stats()
    {
        var client = _factory.CreateClient();

        var runResp = await client.PostAsJsonAsync("/api/capabilities/mail.analyze/run", new { topN = 10 });
        runResp.EnsureSuccessStatusCode();
        var run = await runResp.Content.ReadFromJsonAsync<JsonElement>();
        Assert.Equal("Succeeded", run.GetProperty("status").GetString());
        var reportId = run.GetProperty("reportId").GetString();
        Assert.False(string.IsNullOrEmpty(reportId));

        var report = await client.GetFromJsonAsync<JsonElement>($"/api/reports/{reportId}");
        Assert.Equal(3, report.GetProperty("total").GetInt32());
        // 발신자 a@x.com이 2건으로 최상위 (직렬화 키 계약: PascalCase Address/Count)
        var topSender = report.GetProperty("topSenders")[0];
        Assert.Equal("a@x.com", topSender.GetProperty("Address").GetString());
        Assert.Equal(2, topSender.GetProperty("Count").GetInt32());
        // 도메인 x.com이 2건
        Assert.Equal("x.com", report.GetProperty("topDomains")[0].GetProperty("Domain").GetString());
    }

    [Fact]
    public async Task Unknown_capability_returns_404()
    {
        var client = _factory.CreateClient();
        var resp = await client.PostAsJsonAsync("/api/capabilities/does.not.exist/run", new { });
        Assert.Equal(HttpStatusCode.NotFound, resp.StatusCode);
    }
}
```

- [ ] **Step 3: 실패 확인**

Run: `dotnet test tests/Sentinel.Tests --filter FullyQualifiedName~RestFlowTests`
Expected: 컴파일 또는 어서션 실패(키 계약 불일치 시 여기서 드러남 → Report.razor `Read` 키와 일치시킴).

- [ ] **Step 4: 통과 확인**

Run: `dotnet test tests/Sentinel.Tests --filter FullyQualifiedName~RestFlowTests`
Expected: 3 tests PASS. (실패 시 직렬화 키(PascalCase)와 테스트/Report.razor의 키 일치 여부 점검.)

- [ ] **Step 5: 커밋**

```bash
git add tests/Sentinel.Tests Directory.Packages.props
git commit -m "test(integration): REST run→report flow via WebApplicationFactory + fake IMAP"
```

---

## Task 6.2: E2E — Playwright 대시보드

**Files:**
- Create: `tests/Sentinel.E2E/Sentinel.E2E.csproj`
- Create: `tests/Sentinel.E2E/KestrelWebFactory.cs`
- Create: `tests/Sentinel.E2E/DashboardE2ETests.cs`
- Modify: `Sentinel.slnx`, `Directory.Packages.props`

**Interfaces:**
- Consumes: `WebApplicationFactory<Program>`(실 Kestrel 포트), Playwright, 페이크 IMAP
- Produces: 실 브라우저로 `/` → 실행 → `/jobs` Succeeded → `/report/{id}` SVG 렌더 검증.

> 별도 E2E 프로젝트(브라우저 테스트 격리). 패키지: `Directory.Packages.props`에
> `<PackageVersion Include="Microsoft.Playwright.Xunit" Version="1.61.0" />`.
> 브라우저 설치(빌드 후, 1회):
> ```bash
> dotnet tool install --global PowerShell            # pwsh 확보 (환경에 pwsh 없음)
> dotnet build tests/Sentinel.E2E
> pwsh tests/Sentinel.E2E/bin/Debug/net10.0/playwright.ps1 install chromium
> # 대안(node 존재 시): npx playwright@1.61.0 install chromium
> ```

- [ ] **Step 1: E2E 프로젝트 생성 + 솔루션/참조**

```bash
dotnet new xunit -n Sentinel.E2E -o tests/Sentinel.E2E -f net10.0
dotnet sln Sentinel.slnx add tests/Sentinel.E2E
dotnet add tests/Sentinel.E2E reference src/Sentinel.Host src/Sentinel.Modules.Mail src/Sentinel.Infrastructure src/Sentinel.Core src/Sentinel.Abstractions
```

csproj에 web 프레임워크 참조 + 패키지(버전 없이, CPM):

```xml
<!-- tests/Sentinel.E2E/Sentinel.E2E.csproj -->
<ItemGroup>
  <FrameworkReference Include="Microsoft.AspNetCore.App" />
  <PackageReference Include="Microsoft.Playwright.Xunit" />
  <PackageReference Include="Microsoft.AspNetCore.Mvc.Testing" />
</ItemGroup>
```

`Directory.Packages.props`에 `Microsoft.Playwright.Xunit`, (이미 있는) `Microsoft.AspNetCore.Mvc.Testing`, 테스트 SDK/xunit PackageVersion이 포함되어 있어야 함.

- [ ] **Step 2: 실 Kestrel 포트 팩토리**

```csharp
// tests/Sentinel.E2E/KestrelWebFactory.cs
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Sentinel.Infrastructure.Persistence;
using Sentinel.Modules.Mail;

namespace Sentinel.E2E;

public sealed class KestrelWebFactory : WebApplicationFactory<Program>
{
    private readonly string _dbFile = Path.Combine(Path.GetTempPath(), $"sentinel-e2e-{Guid.NewGuid():N}.db");
    public string BaseUrl { get; private set; } = "";

    public static readonly IReadOnlyList<MailHeader> Headers = new[]
    {
        MailHeader.FromAddress("a@x.com", "weekly newsletter", DateTimeOffset.UtcNow),
        MailHeader.FromAddress("a@x.com", "receipt #7",       DateTimeOffset.UtcNow),
    };

    protected override void ConfigureWebHost(IWebHostBuilder builder)
    {
        UseKestrel(0); // 실 동적 포트 (StartServer/CreateClient 이전)
        builder.ConfigureTestServices(services =>
        {
            services.RemoveAll<IMailSource>();
            services.AddSingleton<IMailSource>(new FakeMailSource(Headers));
            services.RemoveAll(typeof(IDbContextFactory<SentinelDbContext>));
            services.AddDbContextFactory<SentinelDbContext>(o => o.UseSqlite($"Data Source={_dbFile}"));
        });
    }

    public void Start()
    {
        StartServer();
        BaseUrl = ClientOptions.BaseAddress.ToString().TrimEnd('/');
    }

    protected override void Dispose(bool disposing)
    {
        base.Dispose(disposing);
        if (File.Exists(_dbFile)) File.Delete(_dbFile);
    }
}
```

> `FakeMailSource`는 T4.5의 것을 이 프로젝트에 복제하거나 공용 테스트 지원 프로젝트로 추출. 슬라이스1에서는 `tests/Sentinel.E2E/FakeMailSource.cs`에 동일 구현을 둔다(작은 클래스).

- [ ] **Step 3: 실패 E2E 테스트 작성**

```csharp
// tests/Sentinel.E2E/DashboardE2ETests.cs
using Microsoft.Playwright;
using Microsoft.Playwright.Xunit;
using Xunit;

namespace Sentinel.E2E;

public class DashboardE2ETests : PageTest, IAsyncLifetime
{
    private readonly KestrelWebFactory _factory = new();
    public Task InitializeAsync() { _factory.Start(); return Task.CompletedTask; }
    public new Task DisposeAsync() { _factory.Dispose(); return Task.CompletedTask; }

    [Fact]
    public async Task Run_capability_shows_succeeded_job_and_renders_report_chart()
    {
        await Page.GotoAsync(_factory.BaseUrl + "/");
        // mail.analyze 실행 버튼 클릭
        await Page.ClickAsync("button[data-cap='mail.analyze']");
        // 완료 링크 노출 대기
        var link = Page.Locator("[data-testid='last-report'] a");
        await Expect(link).ToBeVisibleAsync(new() { Timeout = 15000 });

        // 리포트 페이지로 이동, 차트 SVG 렌더 확인
        await link.ClickAsync();
        await Expect(Page.Locator("[data-testid='report-total']")).ToHaveTextAsync("2");
        await Expect(Page.Locator("[data-testid='chart-TopSenders'] svg")).ToBeVisibleAsync();

        // 작업 페이지에서 Succeeded 확인
        await Page.GotoAsync(_factory.BaseUrl + "/jobs");
        await Expect(Page.Locator("td[data-status='Succeeded']").First).ToBeVisibleAsync(new() { Timeout = 10000 });
    }
}
```

- [ ] **Step 4: 실패 확인 → 브라우저 설치 → 통과**

Run: `dotnet test tests/Sentinel.E2E`
Expected(최초): 브라우저 미설치로 실패 → Step 1 노트의 `playwright.ps1 install chromium` 실행 → 재실행 시 PASS.

- [ ] **Step 5: 커밋**

```bash
git add tests/Sentinel.E2E Sentinel.slnx Directory.Packages.props
git commit -m "test(e2e): Playwright dashboard flow (run → succeeded → report chart)"
```

---

## Task 6.3: E2E — MCP 클라이언트로 툴 호출

**Files:**
- Create: `tests/Sentinel.E2E/McpE2ETests.cs`
- Modify: `Directory.Packages.props`, `tests/Sentinel.E2E/Sentinel.E2E.csproj`

**Interfaces:**
- Consumes: MCP 클라이언트(`HttpClientTransport`, `McpClient`), `KestrelWebFactory`
- Produces: 기동된 Host의 `/mcp`에 접속 → `ListToolsAsync` → `mail.analyze` `CallToolAsync` → 결과 텍스트에 reportId 포함 검증.

> 패키지: `Directory.Packages.props`에 `<PackageVersion Include="ModelContextProtocol" Version="1.4.0" />`, csproj에 `<PackageReference Include="ModelContextProtocol" />`.
> ⚠️ verify-at-impl: 클라이언트 API는 `HttpClientTransport`/`HttpClientTransportOptions`/`McpClient.CreateAsync` (1.4.0). 구식 `SseClientTransport`/`McpClientFactory`는 사용 금지.

- [ ] **Step 1: 실패 E2E 테스트 작성**

```csharp
// tests/Sentinel.E2E/McpE2ETests.cs
using ModelContextProtocol.Client;
using Xunit;

namespace Sentinel.E2E;

public class McpE2ETests : IAsyncLifetime
{
    private readonly KestrelWebFactory _factory = new();
    public Task InitializeAsync() { _factory.Start(); return Task.CompletedTask; }
    public Task DisposeAsync() { _factory.Dispose(); return Task.CompletedTask; }

    [Fact]
    public async Task Mcp_lists_and_calls_mail_analyze_tool()
    {
        var transport = new HttpClientTransport(new HttpClientTransportOptions
        {
            Endpoint = new Uri(_factory.BaseUrl + "/mcp"),
            TransportMode = HttpTransportMode.StreamableHttp,
        });
        await using var mcp = await McpClient.CreateAsync(transport);

        var tools = await mcp.ListToolsAsync();
        Assert.Contains(tools, t => t.Name == "mail.analyze");

        var result = await mcp.CallToolAsync("mail.analyze",
            new Dictionary<string, object?> { ["topN"] = 10 });

        var text = string.Join(" ", result.Content.OfType<ModelContextProtocol.Protocol.TextContentBlock>().Select(c => c.Text));
        Assert.Contains("reportId=", text);
        Assert.False(result.IsError);
    }
}
```

- [ ] **Step 2: 실패 확인**

Run: `dotnet test tests/Sentinel.E2E --filter FullyQualifiedName~McpE2ETests`
Expected: 컴파일 실패(패키지 추가 전) 또는 API 형태 조정 필요.

- [ ] **Step 3: 패키지 추가 + API 정합 후 통과**

`ModelContextProtocol` 패키지 추가 후 재실행. (필요 시 1.4.0 클라이언트 API 시그니처에 맞춰 `CallToolAsync` 인자/반환 타입 조정 — verify-at-impl.)

Run: `dotnet test tests/Sentinel.E2E --filter FullyQualifiedName~McpE2ETests`
Expected: PASS — 툴 목록에 `mail.analyze`가 있고 호출 결과에 `reportId=`가 포함.

- [ ] **Step 4: 커밋**

```bash
git add tests/Sentinel.E2E Directory.Packages.props
git commit -m "test(e2e): MCP client lists + calls mail.analyze tool over /mcp"
```

---

# Phase 7 — 문서

## Task 7.1: CLAUDE.md + README

**Files:**
- Create: `CLAUDE.md`
- Create: `README.md`
- Modify: `docs/superpowers/specs/2026-07-07-sentinel-slice1-design.md` (상태 → 구현 완료 반영)

**Interfaces:**
- Consumes: 완성된 코드베이스(실제 파일 구조·명령)
- Produces: 미래 세션용 CLAUDE.md(구조·명령·gotcha), 사용자용 README.

- [ ] **Step 1: CLAUDE.md 작성 (실제 구조 기준)**

`/init` 규칙 헤더로 시작하고, 실제로 존재하는 것만 기술한다:
- 헤더: `# CLAUDE.md` + Claude Code 안내 문구.
- 빌드/테스트 명령: `dotnet build Sentinel.slnx`, `dotnet test tests/Sentinel.Tests`, 단일 테스트 `dotnet test --filter FullyQualifiedName~<Name>`, E2E `dotnet test tests/Sentinel.E2E`(브라우저 설치 선행), 실행 `dotnet run --project src/Sentinel.Host`, 마이그레이션 `dotnet ef migrations add <Name> --project src/Sentinel.Infrastructure --startup-project src/Sentinel.Infrastructure`.
- 아키텍처 요약: ICapability 심 → REST/MCP/대시보드 자동 노출; Channel 큐 + 워커/스케줄러; EF Core factory 기반 싱글턴 저장소; 모듈은 Abstractions에만 의존.
- Gotchas: CPM(Version 금지), captive-dependency(팩토리 사용 이유), 직렬화 키(PascalCase), IMAP 비밀은 커밋 금지, MCP `/mcp` 경로 일치, Playwright 브라우저 설치 필요.

- [ ] **Step 2: README.md 작성**

- 개요(개인 확장형 자동화 플랫폼), 첫 기능(메일 분석), 요구사항(.NET 10 SDK), 설정(user-secrets로 Imap:Host/User/Password), 실행 방법, 대시보드/REST/MCP 사용법, 확장(새 ICapability 추가법 3단계).

- [ ] **Step 3: 전체 문서 최신화 (전역 규칙 준수)**

스펙 문서 상태를 "구현 완료"로 갱신하고, 테스트 수/구조 트리를 실제와 동기화.

- [ ] **Step 4: 최종 그린 검증**

Run: `dotnet build Sentinel.slnx -warnaserror && dotnet test tests/Sentinel.Tests`
Expected: 0 경고, 전체 단위/통합 테스트 PASS. (E2E는 브라우저 설치 환경에서 별도 실행.)

- [ ] **Step 5: 커밋**

```bash
git add CLAUDE.md README.md docs/
git commit -m "docs: add CLAUDE.md + README + sync spec (slice 1 complete)"
```

---

## 실행 순서 요약 (WBS 롤업)

```
P0: T0.1 → T0.2
P1: T1.1 → T1.2
P2: T2.1 → T2.2 → T2.3 → T2.4 → T2.5
P3: T3.1 → T3.2 → T3.3
P4: T4.1 → T4.2 → T4.3 → T4.4 → T4.5
P5: T5.1 → T5.2 → T5.3 → T5.4 → T5.5
P6: T6.1 → T6.2 → T6.3
P7: T7.1
```

각 Task는 실패 테스트 → 구현 → 통과 → 커밋의 TDD 리듬을 따른다(스캐폴드/문서 Task는 산출물 검증 스텝으로 대체).

