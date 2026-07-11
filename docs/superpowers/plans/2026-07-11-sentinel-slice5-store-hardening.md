# 슬라이스 5 (저장소 하드닝) 구현 계획 — 이력 서브셋 프로브 + JobRun 정렬 컬럼

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 두 영속-계층 접근을 테이블 크기가 아니라 작업 규모로 제한한다 — 발신자 이력은 서브셋 프로브(P1-3), JobRun 정렬은 SQL pushdown(P1-4).

**Architecture:** P1-3은 `ISenderHistoryStore.GetKnownAsync`(전체 로드)를 `GetKnownSubsetAsync(candidates)`(이번 실행 후보만 IN 쿼리)로 교체하고 `MailAnalyzeCapability`가 후보를 넘긴다(`MailAnalyzer` 불변, 의미 동일). P1-4는 `JobRun`에 `long CreatedAtTicks`를 추가하고 인덱스·마이그레이션을 더해 `ListRecentAsync`를 `ORDER BY … LIMIT`로 밀어넣는다.

**Tech Stack:** .NET 10, EF Core 10.0.9 + SQLite, `dotnet ef` 10.0.9, xUnit.

## Global Constraints

- Central Package Management: 어떤 `PackageReference`에도 인라인 `Version=` 금지(NU1008=오류). **신규 패키지 추가 금지**.
- 경고는 오류: `dotnet build Sentinel.slnx -warnaserror`는 0 경고 / 0 오류.
- .NET 10, Nullable enable, ImplicitUsings enable.
- **EF10 규칙**: DbContext 모델 변경(엔티티/속성/인덱스) 시 **같은 변경에 마이그레이션 포함** — 안 하면 `MigrateAsync` 기반 테스트가 `PendingModelChangesWarning`으로 실패.
- 마이그레이션 추가: `dotnet ef migrations add <Name> --project src/Sentinel.Infrastructure --startup-project src/Sentinel.Infrastructure`.
- `newSenders` 의미 불변: "과거에 한 번도 안 본 발신자". P1-3 read(`GetKnownSubsetAsync`)는 **전파**(best-effort 아님); record/notify는 best-effort 유지.
- 임시 SQLite 테스트는 `;Pooling=False`(Windows 파일 잠금 회피). `MailAnalyzer`(순수 함수)는 변경하지 않는다.

---

## 파일 구조

- `src/Sentinel.Abstractions/ISenderHistoryStore.cs` (수정) — `GetKnownAsync` → `GetKnownSubsetAsync`.
- `src/Sentinel.Infrastructure/Persistence/EfSenderHistoryStore.cs` (수정) — 프로브 구현.
- `src/Sentinel.Modules.Mail/MailAnalyzeCapability.cs` (수정) — 후보 추출 → 프로브 호출.
- `tests/Sentinel.Tests/Fakes/InMemorySenderHistoryStore.cs` (수정) — 페이크 프로브 구현.
- `tests/Sentinel.Tests/Infrastructure/EfSenderHistoryStoreTests.cs` (수정) — 프로브 테스트.
- `src/Sentinel.Core/Jobs/JobRun.cs` (수정) — `CreatedAtTicks` 속성.
- `src/Sentinel.Infrastructure/Persistence/SentinelDbContext.cs` (수정) — 인덱스 교체.
- `src/Sentinel.Infrastructure/Migrations/*_AddJobRunCreatedAtTicks.cs` (신규, ef 도구 생성).
- `src/Sentinel.Infrastructure/Persistence/EfJobRunStore.cs` (수정) — `ListRecentAsync` pushdown.
- `tests/Sentinel.Tests/Core/JobRunTests.cs` (수정) — `CreatedAtTicks` 테스트.
- `tests/Sentinel.Tests/Infrastructure/EfJobRunStoreTests.cs` (신규) — 정렬 + 마이그레이션 테스트.

---

## Task 1: P1-3 — 발신자 이력 서브셋 프로브

**Files:**
- Modify: `src/Sentinel.Abstractions/ISenderHistoryStore.cs`, `src/Sentinel.Infrastructure/Persistence/EfSenderHistoryStore.cs`, `src/Sentinel.Modules.Mail/MailAnalyzeCapability.cs`, `tests/Sentinel.Tests/Fakes/InMemorySenderHistoryStore.cs`
- Test: `tests/Sentinel.Tests/Infrastructure/EfSenderHistoryStoreTests.cs`

**Interfaces:**
- Consumes: `SeenSender`(EF), `MailHeader.SenderAddress`, `MailAnalyzer.Analyze(headers, topN, knownSenders, rules)`(불변).
- Produces: `ISenderHistoryStore.GetKnownSubsetAsync(IReadOnlyCollection<string> candidates, CancellationToken) : Task<IReadOnlyCollection<string>>` — 후보 중 이미 이력에 있는 주소(소문자)만. `GetKnownAsync`는 제거.

> 인터페이스 변경이 전 계층에 동시에 퍼지므로 컴파일-실패가 RED다. 모든 구현체(EF 실 store + 페이크)·호출부(capability)를 함께 바꾼 뒤 GREEN.

- [ ] **Step 1: 실패 테스트 작성 (프로브)**

`tests/Sentinel.Tests/Infrastructure/EfSenderHistoryStoreTests.cs`의 기존 3개 `[Fact]`(`Record_then_get_returns_lowercased_addresses`, `Record_existing_address_is_ignored_first_seen_preserved`, `Record_empty_or_whitespace_is_skipped`)를 아래 5개로 **교체**(생성자/Dispose/필드는 유지):

```csharp
    [Fact]
    public async Task GetKnownSubset_returns_only_known_addresses_lowercased()
    {
        var store = new EfSenderHistoryStore(_factory);
        var t0 = new DateTimeOffset(2026, 7, 8, 9, 0, 0, TimeSpan.Zero);
        await store.RecordAsync(new[] { "Alice@X.com", "bob@y.com" }, t0);

        var known = await store.GetKnownSubsetAsync(new[] { "alice@x.com", "bob@y.com", "carol@z.com" });
        Assert.Contains("alice@x.com", known);
        Assert.Contains("bob@y.com", known);
        Assert.DoesNotContain("carol@z.com", known);   // 미기록 후보 제외
        Assert.Equal(2, known.Count);
    }

    [Fact]
    public async Task GetKnownSubset_is_case_insensitive()
    {
        var store = new EfSenderHistoryStore(_factory);
        await store.RecordAsync(new[] { "alice@x.com" }, DateTimeOffset.UtcNow);
        var known = await store.GetKnownSubsetAsync(new[] { "ALICE@X.com" });   // 대문자 후보도 매치
        Assert.Single(known);
        Assert.Contains("alice@x.com", known);
    }

    [Fact]
    public async Task GetKnownSubset_empty_or_whitespace_candidates_returns_empty()
    {
        var store = new EfSenderHistoryStore(_factory);
        await store.RecordAsync(new[] { "a@x.com" }, DateTimeOffset.UtcNow);
        var known = await store.GetKnownSubsetAsync(new[] { "", "  " });
        Assert.Empty(known);
    }

    [Fact]
    public async Task Record_existing_address_is_ignored_first_seen_preserved()
    {
        var store = new EfSenderHistoryStore(_factory);
        var t0 = new DateTimeOffset(2026, 7, 8, 9, 0, 0, TimeSpan.Zero);
        await store.RecordAsync(new[] { "a@x.com" }, t0);
        await store.RecordAsync(new[] { "A@X.COM", "c@z.com" }, t0.AddDays(1));

        var known = await store.GetKnownSubsetAsync(new[] { "a@x.com", "c@z.com" });
        Assert.Equal(2, known.Count);           // a@x.com(중복 무시) + c@z.com

        await using var db = _factory.CreateDbContext();
        var a = await db.SeenSenders.FindAsync("a@x.com");
        Assert.Equal(t0, a!.FirstSeenAt);       // first-seen 보존
    }

    [Fact]
    public async Task Record_empty_or_whitespace_is_skipped()
    {
        var store = new EfSenderHistoryStore(_factory);
        await store.RecordAsync(new[] { "", "  ", "ok@x.com" }, DateTimeOffset.UtcNow);
        var known = await store.GetKnownSubsetAsync(new[] { "ok@x.com", "nope@x.com" });
        Assert.Single(known);
        Assert.Contains("ok@x.com", known);
    }
```

- [ ] **Step 2: 실패 확인**

Run: `dotnet build tests/Sentinel.Tests 2>&1 | head -20`
Expected: 컴파일 실패 — `GetKnownSubsetAsync` 미정의(CS1061 등). (이 시점엔 인터페이스/구현이 아직 옛 시그니처.)

- [ ] **Step 3: 인터페이스 교체**

`src/Sentinel.Abstractions/ISenderHistoryStore.cs`:
```csharp
namespace Sentinel.Abstractions;

/// <summary>크로스-런 발신자 이력. 모듈이 EF에 의존하지 않고 "이미 본 발신자"를 조회/기록.</summary>
public interface ISenderHistoryStore
{
    /// <summary>후보 주소 중 이미 이력에 있는 것(소문자)만 반환. 쿼리 비용이 후보 수로 제한된다.</summary>
    Task<IReadOnlyCollection<string>> GetKnownSubsetAsync(
        IReadOnlyCollection<string> candidates, CancellationToken ct = default);

    /// <summary>주소들을 이력에 기록. 이미 존재하면 무시(first-seen 보존).</summary>
    Task RecordAsync(IEnumerable<string> addresses, DateTimeOffset now, CancellationToken ct = default);
}
```

- [ ] **Step 4: EF 실 구현 교체**

`src/Sentinel.Infrastructure/Persistence/EfSenderHistoryStore.cs`의 `GetKnownAsync` 메서드를 아래로 교체(`RecordAsync`는 그대로):
```csharp
    public async Task<IReadOnlyCollection<string>> GetKnownSubsetAsync(
        IReadOnlyCollection<string> candidates, CancellationToken ct = default)
    {
        var normalized = candidates
            .Where(a => !string.IsNullOrWhiteSpace(a))
            .Select(a => a.ToLowerInvariant())
            .Distinct()
            .ToList();
        if (normalized.Count == 0) return Array.Empty<string>();

        await using var db = await factory.CreateDbContextAsync(ct);
        return await db.SeenSenders.AsNoTracking()
            .Where(s => normalized.Contains(s.Address))
            .Select(s => s.Address)
            .ToListAsync(ct);
    }
```

- [ ] **Step 5: 페이크 교체**

`tests/Sentinel.Tests/Fakes/InMemorySenderHistoryStore.cs`의 `GetKnownAsync`를 교체(`Seen`/`RecordAsync` 유지):
```csharp
    public Task<IReadOnlyCollection<string>> GetKnownSubsetAsync(
        IReadOnlyCollection<string> candidates, CancellationToken ct = default)
    {
        IReadOnlyCollection<string> result = candidates
            .Where(a => !string.IsNullOrWhiteSpace(a))
            .Select(a => a.ToLowerInvariant())
            .Distinct()
            .Where(Seen.ContainsKey)
            .ToList();
        return Task.FromResult(result);
    }
```

- [ ] **Step 6: 호출부 교체 (`MailAnalyzeCapability`)**

`src/Sentinel.Modules.Mail/MailAnalyzeCapability.cs`에서 아래 한 줄:
```csharp
        var historyStore = ctx.Services.GetService(typeof(ISenderHistoryStore)) as ISenderHistoryStore;
        IReadOnlyCollection<string>? known = historyStore is null ? null : await historyStore.GetKnownAsync(ct);
```
을 다음으로 교체:
```csharp
        var historyStore = ctx.Services.GetService(typeof(ISenderHistoryStore)) as ISenderHistoryStore;
        IReadOnlyCollection<string>? known = null;
        if (historyStore is not null)
        {
            var candidates = headers.Where(h => h.SenderAddress is not null)
                                    .Select(h => h.SenderAddress!)
                                    .ToList();
            known = await historyStore.GetKnownSubsetAsync(candidates, ct);
        }
```
> 나머지(`MailAnalyzer.Analyze(... knownSenders: known ...)`, 이후 `RecordAsync`)는 그대로. 후보 추출식은 아래 `RecordAsync`의 `senders` 추출식과 동일.

- [ ] **Step 7: 통과 확인 + 커밋**

Run: `dotnet test tests/Sentinel.Tests --filter FullyQualifiedName~EfSenderHistoryStoreTests`
그리고 회귀: `dotnet test tests/Sentinel.Tests --filter FullyQualifiedName~CrossRunNotifyTests`
Expected: 둘 다 PASS. 전체 `dotnet test tests/Sentinel.Tests`도 통과(의미 불변 — 1회차 newSenders>0, 2회차 0). `dotnet build Sentinel.slnx -warnaserror` 0/0.

```bash
git add src/Sentinel.Abstractions src/Sentinel.Infrastructure src/Sentinel.Modules.Mail tests/Sentinel.Tests
git commit -m "perf(history): sender-history subset probe (query bounded by run size, semantics unchanged)"
```

---

## Task 2: P1-4 — JobRun 정렬 컬럼 + 마이그레이션 + pushdown

**Files:**
- Modify: `src/Sentinel.Core/Jobs/JobRun.cs`, `src/Sentinel.Infrastructure/Persistence/SentinelDbContext.cs`, `src/Sentinel.Infrastructure/Persistence/EfJobRunStore.cs`
- Create: 마이그레이션(ef 도구 생성), `tests/Sentinel.Tests/Infrastructure/EfJobRunStoreTests.cs`
- Modify: `tests/Sentinel.Tests/Core/JobRunTests.cs`

**Interfaces:**
- Consumes: `JobRun.Create(capabilityId, inputJson, now)`, `SentinelDbContext.JobRuns`, `EfJobRunStore`, `PooledDbContextFactory<SentinelDbContext>`.
- Produces: `JobRun.CreatedAtTicks : long`(= `CreatedAt.UtcTicks`, `Create`에서 설정); `EfJobRunStore.ListRecentAsync`가 `ORDER BY CreatedAtTicks DESC LIMIT take`로 pushdown; 마이그레이션 `AddJobRunCreatedAtTicks`.

- [ ] **Step 1: 실패 테스트 작성 (모델)**

`tests/Sentinel.Tests/Core/JobRunTests.cs` 클래스에 추가:
```csharp
    [Fact]
    public void Create_sets_CreatedAtTicks_from_utc()
    {
        var now = new DateTimeOffset(2026, 7, 8, 9, 0, 0, TimeSpan.FromHours(9)); // +09:00
        var run = JobRun.Create("cap", "{}", now);
        Assert.Equal(now.UtcTicks, run.CreatedAtTicks);
    }
```

- [ ] **Step 2: 실패 확인**

Run: `dotnet build tests/Sentinel.Tests 2>&1 | head -20`
Expected: 컴파일 실패 — `JobRun.CreatedAtTicks` 미정의(CS1061).

- [ ] **Step 3: 모델 속성 추가**

`src/Sentinel.Core/Jobs/JobRun.cs`: `CreatedAt` 속성 아래에 추가하고, `Create`에서 설정.
```csharp
    public DateTimeOffset CreatedAt { get; private set; }
    public long CreatedAtTicks { get; private set; }   // 정렬 전용(= CreatedAt.UtcTicks), SQLite ORDER BY 가능
```
`Create` 객체 초기화에 `CreatedAtTicks = now.UtcTicks,` 추가:
```csharp
    public static JobRun Create(string capabilityId, string inputJson, DateTimeOffset now) => new()
    {
        Id = Guid.NewGuid(),
        CapabilityId = capabilityId,
        InputJson = inputJson,
        Status = RunStatus.Queued,
        CreatedAt = now,
        CreatedAtTicks = now.UtcTicks,
    };
```

- [ ] **Step 4: DbContext 인덱스 교체**

`src/Sentinel.Infrastructure/Persistence/SentinelDbContext.cs`의 `JobRun` 설정에서 `e.HasIndex(x => x.CreatedAt);`를 `e.HasIndex(x => x.CreatedAtTicks);`로 교체:
```csharp
        b.Entity<JobRun>(e =>
        {
            e.HasKey(x => x.Id);
            e.Property(x => x.CapabilityId).IsRequired();
            e.Property(x => x.Status).HasConversion<string>(); // enum→text 가독성
            e.HasIndex(x => x.CreatedAtTicks);
        });
```

- [ ] **Step 5: 마이그레이션 생성 (ef 도구)**

Run:
```bash
dotnet ef migrations add AddJobRunCreatedAtTicks --project src/Sentinel.Infrastructure --startup-project src/Sentinel.Infrastructure
```
Expected: `src/Sentinel.Infrastructure/Migrations/*_AddJobRunCreatedAtTicks.cs` 생성 — `CreatedAtTicks`(INTEGER NOT NULL, 기본 0) 컬럼 추가, `IX_JobRuns_CreatedAt` 삭제, `IX_JobRuns_CreatedAtTicks` 생성. **손으로 수정하지 말 것**(도구가 모델 diff로 생성). 스냅샷도 함께 갱신됨.

- [ ] **Step 6: 정렬 + 마이그레이션 테스트 작성**

`tests/Sentinel.Tests/Infrastructure/EfJobRunStoreTests.cs` (신규):
```csharp
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Infrastructure;
using Sentinel.Core.Jobs;
using Sentinel.Infrastructure.Persistence;
using Xunit;

namespace Sentinel.Tests.Infrastructure;

public class EfJobRunStoreTests : IDisposable
{
    private readonly string _dbFile = Path.Combine(Path.GetTempPath(), $"sentinel-jobs-{Guid.NewGuid():N}.db");
    private readonly PooledDbContextFactory<SentinelDbContext> _factory;

    public EfJobRunStoreTests()
    {
        var opts = new DbContextOptionsBuilder<SentinelDbContext>()
            .UseSqlite($"Data Source={_dbFile};Pooling=False").Options;
        _factory = new PooledDbContextFactory<SentinelDbContext>(opts);
        using var db = _factory.CreateDbContext();
        db.Database.EnsureCreated();
    }

    [Fact]
    public async Task ListRecent_returns_newest_first_and_limits_take()
    {
        var store = new EfJobRunStore(_factory);
        var t0 = new DateTimeOffset(2026, 7, 8, 9, 0, 0, TimeSpan.Zero);
        var older = JobRun.Create("mail.analyze", "{}", t0);
        var newer = JobRun.Create("mail.analyze", "{}", t0.AddMinutes(5));
        var newest = JobRun.Create("mail.analyze", "{}", t0.AddMinutes(10));
        await store.AddAsync(older, default);
        await store.AddAsync(newest, default);   // 삽입 순서 섞음
        await store.AddAsync(newer, default);

        var recent = await store.ListRecentAsync(2, default);
        Assert.Equal(2, recent.Count);           // take 제한
        Assert.Equal(newest.Id, recent[0].Id);   // 최신 우선
        Assert.Equal(newer.Id, recent[1].Id);
    }

    [Fact]
    public async Task Migrations_apply_cleanly()   // EF10 PendingModelChangesWarning 회귀 방지
    {
        var mfile = Path.Combine(Path.GetTempPath(), $"sentinel-mig-{Guid.NewGuid():N}.db");
        try
        {
            var opts = new DbContextOptionsBuilder<SentinelDbContext>()
                .UseSqlite($"Data Source={mfile};Pooling=False").Options;
            await using var db = new SentinelDbContext(opts);
            await db.Database.MigrateAsync();               // AddJobRunCreatedAtTicks 포함 — 예외 없어야 함
            Assert.Empty(await db.JobRuns.ToListAsync());   // 스키마 쿼리 가능 확인
        }
        finally { if (File.Exists(mfile)) File.Delete(mfile); }
    }

    public void Dispose() { if (File.Exists(_dbFile)) File.Delete(_dbFile); }
}
```

- [ ] **Step 7: `ListRecentAsync` pushdown**

`src/Sentinel.Infrastructure/Persistence/EfJobRunStore.cs`의 `ListRecentAsync`를 교체:
```csharp
    public async Task<IReadOnlyList<JobRun>> ListRecentAsync(int take, CancellationToken ct)
    {
        await using var db = await factory.CreateDbContextAsync(ct);
        // long 컬럼이라 SQLite가 ORDER BY … LIMIT을 SQL로 번역 (전체 로드 제거).
        return await db.JobRuns.AsNoTracking()
            .OrderByDescending(r => r.CreatedAtTicks)
            .Take(take)
            .ToListAsync(ct);
    }
```

- [ ] **Step 8: 통과 확인 + 커밋**

Run: `dotnet test tests/Sentinel.Tests --filter FullyQualifiedName~EfJobRunStoreTests`
그리고 모델: `dotnet test tests/Sentinel.Tests --filter FullyQualifiedName~JobRunTests`
Expected: 둘 다 PASS. 전체 `dotnet test tests/Sentinel.Tests` 통과(기존 통합 테스트 — `RestFlowTests`의 `/jobs` 조회 회귀 없음). `dotnet build Sentinel.slnx -warnaserror` 0/0.

```bash
git add src/Sentinel.Core src/Sentinel.Infrastructure tests/Sentinel.Tests
git commit -m "perf(jobs): sortable CreatedAtTicks column + ORDER BY…LIMIT pushdown for ListRecent"
```

---

## Task 3: 문서 최신화

**Files:**
- Modify: `CLAUDE.md`, `README.md`, `docs/superpowers/BACKLOG.md`
- Modify: `docs/superpowers/specs/2026-07-11-sentinel-slice5-store-hardening-design.md` (상태 → 구현 완료)
- Modify: `docs/superpowers/PROGRESS.md`

- [ ] **Step 1: CLAUDE.md 갱신**
  - Gotchas의 **SQLite `ORDER BY` DateTimeOffset** 항목 갱신: `ListRecentAsync`가 더는 전체 로드/메모리 정렬이 아니라 `long CreatedAtTicks` 컬럼으로 `ORDER BY … LIMIT` pushdown(인덱스 `IX_JobRuns_CreatedAtTicks`). 표시는 여전히 `CreatedAt`. 기존 행은 `CreatedAtTicks=0`(backfill 생략).
  - `ISenderHistoryStore` 설명 갱신: `GetKnownAsync`(전체) → `GetKnownSubsetAsync(candidates)`(이번 실행 후보만 IN 쿼리). `newSenders` 의미 불변.
  - migrations 목록에 `AddJobRunCreatedAtTicks` 추가. 테스트 수 갱신(실제 수치로).
- [ ] **Step 2: README.md 갱신** — 테스트 수 갱신. (사용자 노출 동작 변화 없음 — 필요 시 프로젝트 표 유지.)
- [ ] **Step 3: BACKLOG.md 갱신** — `[P1-3]`·`[P1-4]` 완료 처리(✅ 슬라이스 5). 헤더 테스트 수/요약 갱신. 남은 P1은 P1-1b(대시보드 인증).
- [ ] **Step 4: 스펙/PROGRESS 동기화** — 슬라이스 5 스펙 상태 → 구현 완료. `PROGRESS.md`에 슬라이스 4 아래 슬라이스 5 섹션(서브셋 프로브 + 정렬 컬럼) + Task 표 + 테스트 수 + 재개 블록 브랜치/카운트 갱신.
- [ ] **Step 5: 최종 그린 검증**

Run: `dotnet build Sentinel.slnx -warnaserror && dotnet test tests/Sentinel.Tests`
Expected: 0 경고, 전체 PASS. (E2E는 무영향 — 필요 시 `dotnet test tests/Sentinel.E2E` 2/2.)

- [ ] **Step 6: 커밋**

```bash
git add CLAUDE.md README.md docs/
git commit -m "docs: update CLAUDE.md + BACKLOG + sync spec/PROGRESS (slice 5 store hardening complete)"
```

---

## 실행 순서 요약

```
T1 (P1-3 서브셋 프로브) → T2 (P1-4 정렬 컬럼+마이그레이션+pushdown) → T3 (문서)
```

각 코드 Task는 실패 테스트 → 구현 → 통과 → 커밋의 TDD 리듬. T1은 인터페이스 교체라 컴파일-실패가 RED, T2는 모델 속성 컴파일-실패 + 마이그레이션 정합(`Migrations_apply_cleanly`)이 RED.

## 기존 E2E 영향 (참고)

E2E(`KestrelWebFactory`)는 `EnsureCreated`/실 흐름을 쓰며 스키마는 모델에서 생성 — `CreatedAtTicks` 포함. `/jobs` 조회 경로는 정렬 결과가 동일하므로 무영향(2/2). 발신자 이력 프로브도 의미 동일.
