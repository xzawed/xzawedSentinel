# Sentinel — 슬라이스 11 설계 문서 (`files.report` 새 capability, P2-3)

- **작성일**: 2026-07-12
- **상태**: **구현 완료**(main 병합 대기, PR 예정) — 단위/통합 테스트 163/163 (139 + files 24), 빌드 0 경고/0 에러, E2E 2/2(무영향)
- **브랜치**: `feat/sentinel-slice11-files-report`
- **대상 범위**: **확장 심(`ICapability`) 재증명** — 메일과 전혀 다른 도메인(파일시스템)에서 두 번째 실사용
  capability를 추가한다. **읽기 전용** 디렉터리 리포트(`files.report`): 파일 개수·총 용량, 확장자별 분포,
  최대 N개 파일, 최신/최오래 파일. 등록만으로 REST/MCP/대시보드에 자동 노출.

> 메일 모듈(`Sentinel.Modules.Mail`)이 확립한 패턴(소스 심 + 순수 분석기 + capability + `IReportStore`)을
> 그대로 미러링한다. 파일시스템 특이점(경로 검증·읽기전용·열거 안전)만 새로 반영한다.

---

## 1. 개요 (What & Why)

슬라이스 1이 `ICapability` 확장 심을 만들고 `mail.analyze` 하나로 증명했다. 이 슬라이스는 **두 번째 도메인**
으로 심을 재증명한다 — 파일시스템은 IMAP과 공유 코드가 0이므로, 새 capability가 REST/MCP/대시보드에
코드 변경 없이 자동 편입되는지가 진짜로 검증된다.

`files.report`는 **읽기 전용**이다: 디렉터리를 열거해 **메타데이터만**(이름·확장자·바이트 크기·수정시각)
수집하고, 파일 **내용은 절대 읽지 않으며**, 쓰기/삭제/이동도 하지 않는다. 위임 창의 "되돌리기 어려운 작업
금지" 및 "외부 자격증명 불필요" 제약과 정합.

### 비목표 (Non-goals)
- 파일 이동/삭제/정리(destructive) — 순수 리포트만.
- 파일 내용 읽기/해시/중복 탐지 — 메타데이터만.
- 알림(digest) 팬아웃 — 메일 전용 개념, 여기선 리포트 저장까지만(스케줄은 가능하나 알림 없음).
- 실시간 감시(FileSystemWatcher) — 1회 스캔만.

---

## 2. 아키텍처 결정

### 2.1 메일 모듈 미러링
- `Sentinel.Modules.Files` 신규 프로젝트. **`Sentinel.Abstractions`에만 의존**(모듈 격리 규칙).
- **`IFileSystemSource`**(심) — 디렉터리 스캔 추상화. 페이크로 분석기/`capability`를 단위 테스트하고, 실제
  `System.IO` 열거는 `PhysicalFileSystemSource`(얇게, 통합 전용)에 격리 — `ImapMailSource`와 동일 정책.
- **`FileReportAnalyzer`**(순수, I/O 없음) — `FileEntry` 리스트 → `FileReport` 계산. 단위 테스트 대상.
- **`FileReportCapability : ICapability`** — 소스 → 분석기 → `IReportStore` 배선. 등록 시 REST/MCP/대시보드
  자동 노출(`ICapabilityRegistry`).

### 2.2 보안 — 임의 경로 스캔 방어
`files.report`는 입력 `path`로 **임의 디렉터리 목록을 노출**할 수 있다. 호스트 위협모델(로컬 트러스트,
`/api`·`/mcp`는 옵트인 Bearer)과 정합하되, 반semi-신뢰 호출자 대비 **옵트인 allow-root**를 둔다:
- **`FilesModule:Root`**(옵션, 기본 미설정). 설정 시 `path`를 그 루트 하위로 **제한** — 경로를
  `Path.GetFullPath`로 정규화 후 루트의 정규화 경로로 시작하는지 검사(`..` 트래버설 차단). 벗어나면 명확한
  오류로 **실패**(호스트는 죽지 않음). 미설정 시 임의 경로 허용(현행 로컬-트러스트 자세와 동일, 옵트인 —
  API-키/대시보드 인증 패턴과 대칭).
- **읽기 전용 불변식**: 코드 경로에 `File.Delete`/`Move`/`Write`/`OpenRead`(내용) 등 부작용 API 전무.
- **열거 안전(DoS/권한)**: `EnumerationOptions { IgnoreInaccessible = true, RecurseSubdirectories = recursive }`
  로 권한 없는 항목은 조용히 스킵(스캔 전체 실패 방지). 병적으로 큰 트리 대비 **`FilesModule:MaxFiles`**
  (기본 50,000)에서 열거를 멈추고 리포트에 `truncated:true` 표기. 심링크 루프는 알려진 잔여(§8).
- **미존재/접근불가 루트 경로** → capability 실패(명확한 예외 메시지), 호스트 무영향.

> **구현 후 추가 — 리파스포인트/정션 이스케이프 방어 (`257bd8d`, `4b7f33b`)**: 위 설계 당시엔 심링크를
> **루프**(순회가 자기 자신으로 되돌아가는 것) 관점에서만 다뤘고 `AttributesToSkip=ReparsePoint`로
> 충분하다고 간주했다. 구현 후 적대적 보안 리뷰가 별개의 실제 결함을 잡았다: `Path.GetFullPath`는
> **순수 어휘적** 정규화라 `..`는 접지만 심링크/정션은 실경로로 풀지 않는다. 따라서 `Root` 하위에
> 정션/심링크를 심어 `Root` **밖**(예: `C:\Windows`)을 가리키게 하면(`mklink /J`는 Windows에서 관리자
> 권한이 필요 없다), §3.6의 어휘적 접두사 검사(1계층)를 통과하고 열거가 그 링크를 따라 `Root` 밖으로
> 나간다 — **경로 트래버설(`..`)과는 다른, 별개의 이스케이프 벡터**. 이를 막기 위해 `ResolvePath`에
> **2계층 방어**를 구현했다:
> 1. **어휘 검사**(기존): `Path.GetFullPath` 정규화 후 `Root`(자신) 또는 `Root` 하위인지 접두사 비교.
> 2. **리파스포인트 순회 검사**(신규): 대상 경로부터 `Root`(제외)까지 각 경로 컴포넌트를 거슬러
>    올라가며 `File.GetAttributes(dir) & FileAttributes.ReparsePoint`를 확인 — 하나라도 리파스포인트면
>    `UnauthorizedAccessException`으로 거부. **최상위**(`Root` 바로 아래 정션)와 **중간**(더 깊은 경로의
>    한 컴포넌트가 정션) 이스케이프를 모두 차단한다.
>
> RED-without-fix / GREEN-with-fix로 검증: `FileReportCapabilityTests`(테스트 하드닝 커밋 `4b7f33b`)가
> 권한 불필요한 Windows 정션(`mklink /J`, 실패 시 심링크로 폴백)을 실제로 만들어 이 경로를 구동한다 —
> 표준 사용자·CI 모두에서 어서션이 실제로 실행됨을 보장.

### 2.3 리포트 뷰어 — 페이로드 형태로 분기(저장소 무변경)
`Report.razor`는 현재 메일 전용(`root.GetProperty("total")` 무조건 호출)이라 files 리포트를 열면 throw한다.
`IReportStore.GetAsync`는 `(PayloadJson, CreatedAt)`만 반환하고 **capabilityId를 노출하지 않으므로**,
저장소/인터페이스를 건드리지 않고 **페이로드의 distinctive 키로 종류를 감별**한다:
- `total` 존재 → 메일 리포트(기존 바 차트 3종).
- `totalFiles` 존재 → files 리포트(파일 요약 뷰).
- 둘 다 아니면 → "표시할 수 없는 리포트 형식"(graceful).
메일 파싱 경로를 `TryGetProperty`로 가드해 회귀 0. (capabilityId 반환 확장은 비목표 — 더 침습적.)

---

## 3. 컴포넌트

### 3.1 `FileEntry` / `IFileSystemSource`
```csharp
namespace Sentinel.Modules.Files;

/// <summary>스캔된 파일 하나의 메타데이터(내용 아님).</summary>
public sealed record FileEntry(string FullPath, string Name, string Extension, long SizeBytes, DateTimeOffset LastModified);

/// <summary>디렉터리 스캔 공급자. PhysicalFileSystemSource가 구현하며, 테스트는 페이크로 대체.</summary>
public interface IFileSystemSource
{
    /// <summary>루트가 없으면 DirectoryNotFoundException. maxFiles 초과 시 truncated=true.</summary>
    Task<FileScanResult> ScanAsync(string path, bool recursive, int maxFiles, CancellationToken ct = default);
}

public sealed record FileScanResult(IReadOnlyList<FileEntry> Files, bool Truncated);
```

### 3.2 `FileReport` (레코드)
```csharp
namespace Sentinel.Modules.Files;

public sealed record ExtensionStat(string Extension, int Count, long SizeBytes);
public sealed record FileStat(string Name, long SizeBytes, DateTimeOffset LastModified);

public sealed record FileReport(
    int TotalFiles,
    long TotalSizeBytes,
    IReadOnlyList<ExtensionStat> ByExtension,   // 크기 desc, 상위 topN
    IReadOnlyList<FileStat> LargestFiles,        // 크기 desc, 상위 topN
    FileStat? Newest,
    FileStat? Oldest,
    bool Truncated);
```

### 3.3 `FileReportAnalyzer` (순수)
```csharp
namespace Sentinel.Modules.Files;

public static class FileReportAnalyzer
{
    public static FileReport Analyze(FileScanResult scan, int topN)
    {
        var files = scan.Files;
        var byExt = files
            .GroupBy(f => string.IsNullOrEmpty(f.Extension) ? "(none)" : f.Extension.ToLowerInvariant())
            .Select(g => new ExtensionStat(g.Key, g.Count(), g.Sum(f => f.SizeBytes)))
            .OrderByDescending(e => e.SizeBytes).ThenBy(e => e.Extension, StringComparer.Ordinal)
            .Take(topN).ToList();
        var largest = files
            .OrderByDescending(f => f.SizeBytes).ThenBy(f => f.Name, StringComparer.Ordinal)
            .Take(topN).Select(f => new FileStat(f.Name, f.SizeBytes, f.LastModified)).ToList();
        FileStat? newest = files.Count == 0 ? null
            : files.OrderByDescending(f => f.LastModified).ThenBy(f => f.Name, StringComparer.Ordinal)
                   .Select(f => new FileStat(f.Name, f.SizeBytes, f.LastModified)).First();
        FileStat? oldest = files.Count == 0 ? null
            : files.OrderBy(f => f.LastModified).ThenBy(f => f.Name, StringComparer.Ordinal)
                   .Select(f => new FileStat(f.Name, f.SizeBytes, f.LastModified)).First();
        return new FileReport(files.Count, files.Sum(f => f.SizeBytes), byExt, largest, newest, oldest, scan.Truncated);
    }
}
```

### 3.4 `FilesModuleOptions`
```csharp
namespace Sentinel.Modules.Files;

public sealed class FilesModuleOptions
{
    public const string SectionName = "FilesModule";
    public string Root { get; set; } = "";     // 설정 시 path를 이 하위로 제한(옵트인)
    public int DefaultTopN { get; set; } = 10;
    public int MaxFiles { get; set; } = 50_000; // 열거 상한(DoS 방지)
}
```

### 3.5 `PhysicalFileSystemSource` (실제 I/O, 얇음)
```csharp
using Microsoft.Extensions.Options;
namespace Sentinel.Modules.Files;

/// <summary>System.IO 기반 디렉터리 열거. 읽기 전용(내용 미접근). System.IO 타입은 이 클래스 밖으로 노출 안 함.</summary>
public sealed class PhysicalFileSystemSource : IFileSystemSource
{
    public Task<FileScanResult> ScanAsync(string path, bool recursive, int maxFiles, CancellationToken ct = default)
    {
        if (!Directory.Exists(path)) throw new DirectoryNotFoundException($"Directory not found: {path}");
        var opts = new EnumerationOptions
        {
            IgnoreInaccessible = true,             // 권한 없는 항목은 스킵(전체 실패 방지)
            RecurseSubdirectories = recursive,
            AttributesToSkip = FileAttributes.ReparsePoint,   // 심링크/정션 미추적(루프 방지)
        };
        var files = new List<FileEntry>();
        var truncated = false;
        foreach (var full in Directory.EnumerateFiles(path, "*", opts))
        {
            ct.ThrowIfCancellationRequested();
            if (files.Count >= maxFiles) { truncated = true; break; }
            FileInfo info;
            try { info = new FileInfo(full); } catch { continue; }   // 열거 후 사라진 파일 등은 스킵
            files.Add(new FileEntry(full, info.Name, info.Extension, SafeLength(info), new DateTimeOffset(info.LastWriteTimeUtc, TimeSpan.Zero)));
        }
        return Task.FromResult(new FileScanResult(files, truncated));
    }

    private static long SafeLength(FileInfo info) { try { return info.Length; } catch { return 0; } }
}
```

### 3.6 `FileReportCapability`
```csharp
using System.Text.Json;
using Microsoft.Extensions.Options;
using Sentinel.Abstractions;
namespace Sentinel.Modules.Files;

public sealed class FileReportCapability(IFileSystemSource source, IOptions<FilesModuleOptions> options) : ICapability
{
    private readonly FilesModuleOptions _o = options.Value;

    public CapabilityDescriptor Descriptor { get; } = new(
        Id: "files.report",
        Name: "파일 리포트",
        Description: "디렉터리를 읽기 전용으로 스캔해 파일 개수/용량·확장자별 분포·최대 파일 리포트를 생성한다.",
        InputSchema: SchemaBuilder.Object(
            ("path", "string", true, "스캔할 디렉터리 경로"),
            ("recursive", "boolean", false, "하위 디렉터리 포함(기본 true)"),
            ("topN", "integer", false, "상위 N 개수")));

    public async Task<CapabilityResult> ExecuteAsync(CapabilityContext ctx, JsonElement input, CancellationToken ct)
    {
        var now = DateTimeOffset.UtcNow;
        var path = TryString(input, "path") ?? throw new ArgumentException("path is required");
        var recursive = TryBool(input, "recursive") ?? true;
        var topN = TryInt(input, "topN") ?? _o.DefaultTopN;

        var resolved = ResolvePath(path);   // Root 제한 검증(설정 시)

        var scan = await source.ScanAsync(resolved, recursive, _o.MaxFiles, ct);
        var report = FileReportAnalyzer.Analyze(scan, topN);

        var payload = JsonSerializer.SerializeToElement(new
        {
            path = resolved,
            recursive,
            totalFiles = report.TotalFiles,
            totalSizeBytes = report.TotalSizeBytes,
            byExtension = report.ByExtension,
            largestFiles = report.LargestFiles,
            newest = report.Newest,
            oldest = report.Oldest,
            truncated = report.Truncated,
        });

        var store = ctx.Services.GetService(typeof(IReportStore)) as IReportStore
                    ?? throw new InvalidOperationException("IReportStore not registered");
        var reportId = $"files-{now:yyyyMMddTHHmmssfff}-{Guid.NewGuid():N}";
        await store.SaveAsync(reportId, Descriptor.Id, payload.GetRawText(), now, ct);
        return CapabilityResult.Ok(payload, reportId);
    }

    /// <summary>Root 설정 시 정규화 경로가 그 하위인지 검증(트래버설 차단). 미설정 시 정규화만.</summary>
    private string ResolvePath(string path)
    {
        var full = Path.GetFullPath(path);
        if (string.IsNullOrWhiteSpace(_o.Root)) return full;
        var root = Path.GetFullPath(_o.Root);
        var rootWithSep = root.EndsWith(Path.DirectorySeparatorChar) ? root : root + Path.DirectorySeparatorChar;
        if (!full.Equals(root, StringComparison.OrdinalIgnoreCase)
            && !full.StartsWith(rootWithSep, StringComparison.OrdinalIgnoreCase))
            throw new UnauthorizedAccessException($"Path is outside the configured FilesModule:Root.");
        return full;
    }

    private static string? TryString(JsonElement i, string n)
        => i.ValueKind == JsonValueKind.Object && i.TryGetProperty(n, out var v) && v.ValueKind == JsonValueKind.String ? v.GetString() : null;
    private static int? TryInt(JsonElement i, string n)
        => i.ValueKind == JsonValueKind.Object && i.TryGetProperty(n, out var v) && v.ValueKind == JsonValueKind.Number && v.TryGetInt32(out var x) ? x : null;
    private static bool? TryBool(JsonElement i, string n)
        => i.ValueKind == JsonValueKind.Object && i.TryGetProperty(n, out var v) && (v.ValueKind is JsonValueKind.True or JsonValueKind.False) ? v.GetBoolean() : null;
}
```

### 3.7 DI 등록 (`AddFilesModule`) + 호스트 배선
```csharp
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Sentinel.Abstractions;
namespace Sentinel.Modules.Files;

public static class FilesModuleServiceCollectionExtensions
{
    public static IServiceCollection AddFilesModule(this IServiceCollection services, IConfiguration config)
    {
        services.Configure<FilesModuleOptions>(config.GetSection(FilesModuleOptions.SectionName));
        services.AddSingleton<IFileSystemSource, PhysicalFileSystemSource>();
        services.AddSingleton<ICapability, FileReportCapability>();
        return services;
    }
}
```
- `SentinelPlatformExtensions.AddSentinelPlatform`에 `services.AddFilesModule(config);` 추가(`AddMailModule` 옆).
- `Sentinel.slnx`에 프로젝트 추가, `tests/Sentinel.Tests.csproj`에 `ProjectReference` 추가.
- csproj는 `Sentinel.Modules.Mail.csproj`와 동일 스타일(단, MailKit 불필요 — `Microsoft.Extensions.Options`
  /`Configuration.Abstractions`/`Options.ConfigurationExtensions`/`DependencyInjection.Abstractions`만).

### 3.8 리포트 뷰어 분기 (`Report.razor`)
- `OnParametersSetAsync`에서 `root.TryGetProperty("total", ...)`로 메일 여부 감별 → 기존 경로.
- `root.TryGetProperty("totalFiles", ...)` → files 요약 뷰: 총 파일 수·총 용량(사람이 읽는 단위)·확장자별
  표(상위)·최대 파일 표·최신/최오래·`truncated` 배지. 바 차트는 `byExtension`(라벨=확장자, 값=Count)로 재사용
  가능(선택). **주의**: 라벨은 파일명/확장자로 신뢰도가 높으나 기존 `BarChart`의 `HtmlEncode` 방어를 그대로 사용.
- 둘 다 아니면 "표시할 수 없는 리포트 형식" 메시지.

---

## 4. 데이터 흐름
```
files.report(path, recursive, topN)  [대시보드/REST/MCP/스케줄]
  → ResolvePath(Root 검증) → IFileSystemSource.ScanAsync(읽기전용 열거, maxFiles 상한)
  → FileReportAnalyzer.Analyze(순수) → payload(JSON) → IReportStore.SaveAsync
  → CapabilityResult.Ok(payload, reportId)  → 대시보드 /report/{id}에서 files 뷰 렌더
```

## 5. 오류 처리
- `path` 누락 → `ArgumentException`(잡 실패, 명확 메시지). 루트 미존재 → `DirectoryNotFoundException`.
- `Root` 설정 + 벗어난 경로 → `UnauthorizedAccessException`(트래버설 차단). 모두 잡 Failed로 기록, 호스트 무영향.
- 개별 파일 권한/소멸 → 스킵(`IgnoreInaccessible`, try/catch). `MaxFiles` 초과 → `truncated:true`.

## 6. 리포트 JSON 케이싱 계약 (메일과 동일 규칙)
- **최상위 키 camelCase**(`path`·`recursive`·`totalFiles`·`totalSizeBytes`·`byExtension`·`largestFiles`·
  `newest`·`oldest`·`truncated`) — 익명 래퍼라 naming policy 미적용.
- **중첩 레코드 속성 PascalCase**(`Extension`·`Count`·`SizeBytes`·`Name`·`LastModified`) — 소비자
  (`Report.razor`, 테스트)는 PascalCase로 읽음. 메일 계약과 동일 패턴(고치지 말 것).

## 7. 테스트 전략 (TDD)
- **`FileReportAnalyzerTests`**(순수, 페이크 데이터): 총계·확장자 그룹핑(대소문자 통합, `(none)` 버킷)·크기 desc
  정렬 + 동점 tie-break·topN 캡·최신/최오래·빈 입력(→ null newest/oldest, 0 총계)·`truncated` 전달.
- **`FileReportCapabilityTests`**(페이크 `IFileSystemSource` + 인메모리 `IReportStore`): 페이로드 키/값,
  `recursive`/`topN` 기본값, `path` 누락 → throw, **`Root` 설정 시 벗어난 경로 → `UnauthorizedAccessException`**,
  루트 내 경로 → 통과, `MaxFiles` 전달로 `truncated`.
- **`PhysicalFileSystemSourceTests`**(임시 디렉터리, 실제 I/O): 실제 파일 몇 개 만들고 스캔 → 개수/크기/확장자
  일치, `recursive:false`면 하위 제외, `maxFiles` 상한 → `truncated`, 미존재 경로 → `DirectoryNotFoundException`.
  (읽기 전용이므로 안전 — 임시 디렉터리에서만.)
- **통합 `FilesReportFlowTests`**(`WebApplicationFactory`, 페이크 `IFileSystemSource`): `POST /api/capabilities/files.report/run`
  → 200 + reportId, `GET /report/{id}`가 files 뷰 렌더(메일 회귀 없음 — 기존 mail 리포트 뷰 테스트 유지).
- 회귀: 전체 스위트 여전히 그린, 메일 리포트 뷰 무영향.

## 8. 범위 (YAGNI) & 이후
- **포함**: `Sentinel.Modules.Files`(6 파일) + DI/호스트 배선 + `Report.razor` files 분기 + 위 테스트 + 문서.
- **미포함**: 파일 정리/삭제, 내용 해시/중복탐지, 감시, 사람이 읽는 용량 포맷의 정교화(간단 변환만).
- **알려진 잔여**: 심링크 루프는 `AttributesToSkip=ReparsePoint`로 재귀 미추적해 완화(리포트에서 링크 자체는
  제외될 수 있음). 하드링크 중복 카운트는 미처리(비목표). `Root` 이스케이프(트래버설이 아닌 정션/심링크
  경유)는 §2.2 추가분에서 설명한 2계층 방어(`257bd8d`)로 **해소됨** — YAGNI 잔여가 아니라 구현 완료 항목.
- **[Minor] 잔여 — 취소 관찰 지점**: 병적으로 거대한(수백만) 대부분-빈 하위디렉터리 트리는 스캔이 장시간
  실행될 수 있다 — `CancellationToken`은 파일 루프에서만 관찰되고(`MaxFiles`는 반환 파일 수만 제한, 순회
  디렉터리 수는 무제한) 디렉터리 열거 자체엔 취소 지점이 없다. 이론적(병적 파일시스템 + 이미 신뢰된 호출자
  필요) — 대시보드의 요청 스코프 타임아웃(슬라이스 6)으로 부분 완화. 백로그(BACKLOG.md P5)에 기록, 수정된
  것으로 간주하지 말 것.
- **이후 P2**: 알림 리포트 링크(P2-6), LLM 분류(P2-4), 데스크톱(P2-1), 동적 플러그인(P2-5), ApexCharts.
