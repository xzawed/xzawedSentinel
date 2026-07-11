# Sentinel — 슬라이스 5 설계 문서 (저장소 하드닝: 이력 성장 + 정렬 컬럼)

- **작성일**: 2026-07-11
- **상태**: 구현 완료 (2026-07-11, PR #5 — 빌드 0/0, 단위/통합 103/103)
- **브랜치**: `feat/sentinel-slice5`
- **대상 범위**: 두 개의 독립적 영속-계층 하드닝 — **P1-3** 발신자 이력 조회를 전체-로드에서 서브셋-프로브로,
  **P1-4** `JobRun` 정렬을 메모리 정렬에서 SQL pushdown으로.

---

## 1. 개요 (What & Why)

개인용 도구지만 두 저장소 접근이 테이블 크기에 선형 비례해 커지는 비효율이 있다.

- **P1-3**: `EfSenderHistoryStore.GetKnownAsync`가 매 `mail.analyze` 실행마다 `SeenSenders` **테이블 전체**를
  메모리로 로드해 `newSenders`를 계산한다. 실제로 필요한 것은 "이번 실행 발신자"가 이미 알려졌는지 뿐인데,
  전체를 읽는다. 이력이 커질수록 매 실행 비용이 증가.
- **P1-4**: SQLite EF Core 공급자가 `DateTimeOffset`을 `ORDER BY`로 번역하지 못해
  `EfJobRunStore.ListRecentAsync`가 `JobRuns` **테이블 전체**를 메모리로 로드한 뒤 정렬·take 한다.

슬라이스 5는 둘 다 접근 비용을 **작업 규모(이번 실행 발신자 수 / take N)**로 제한한다.

### 비목표 (Non-goals)
- retention/가지치기(P1-3은 서브셋 프로브 선택 — 저장 상한이 아니라 쿼리 상한을 잡음; 의미 보존 우선).
- Reports 테이블 정렬 최적화(별도, 현재 정렬 조회 경로 없음).
- 기존 `JobRun` 행 `CreatedAtTicks` backfill(개인 도구 — 기존 행은 0으로 뒤 정렬, 문서에 명시).
- 대규모 페이징/커서.

---

## 2. 아키텍처 결정

### 2.1 P1-3 — 서브셋 프로브 (의미 불변) 채택
- `ISenderHistoryStore.GetKnownAsync()`(전체 로드)를 **`GetKnownSubsetAsync(IReadOnlyCollection<string> candidates)`**
  로 교체: 후보(이번 실행 발신자 주소) 중 **이미 알려진 것만** 반환.
- 대안 retention(보존 기간)은 "과거에 한 번도 안 본"이라는 `newSenders` 의미를 바꿔(오래 잠자던 발신자 재-표기)
  반려. 서브셋 프로브는 의미를 정확히 보존하면서 쿼리 비용만 낮춘다. 테이블은 디스크상 계속 커지지만(개인
  도구 규모에서 무시 가능), 매 실행 쿼리는 `WHERE Address IN (이번 실행 후보)`로 제한된다.

**동치성(정확성 근거).** 이번 실행 발신자 `s`에 대해:
- 기존: `newSenders` = this-run 발신자 중 **전체 이력**에 없는 것(`MailAnalyzer`가 `OrdinalIgnoreCase`
  HashSet으로 비교).
- 신규: `known` = this-run 후보 중 이력에 있는 서브셋. `s`는 this-run 후보이므로 `s ∈ 이력 ⟺ s ∈ 서브셋`.
- 따라서 `MailAnalyzer.Analyze(knownSenders: 서브셋)`의 `newSenders` 결과는 전체 이력을 넘길 때와 **동일**.
  → **`MailAnalyzer`는 변경하지 않는다**(순수 함수, `OrdinalIgnoreCase` 비교 유지).

### 2.2 P1-4 — 정렬용 `long` 컬럼 + SQL pushdown 채택
- `JobRun`에 정렬 전용 `long CreatedAtTicks`(= `CreatedAt.UtcTicks`)를 추가. `long`은 SQLite에서 `ORDER BY`
  번역이 자명해 `ORDER BY CreatedAtTicks DESC LIMIT take`로 밀어넣을 수 있다.
- 무용한 기존 `IX_JobRuns_CreatedAt`(DateTimeOffset — 정렬 변환 불가) 제거, `IX_JobRuns_CreatedAtTicks` 추가.
- **EF10 `PendingModelChangesWarning`**: 모델 변경과 동일 변경에 마이그레이션(`AddJobRunCreatedAtTicks`)을 포함.

### 2.3 프로젝트 변경

| 프로젝트 | 변경 | 비고 |
|---|---|---|
| `Sentinel.Abstractions` | `ISenderHistoryStore.GetKnownAsync` → `GetKnownSubsetAsync` | 심 계약 변경(모든 호출자 자체 소유) |
| `Sentinel.Infrastructure` | `EfSenderHistoryStore` 프로브 구현; `JobRun.CreatedAtTicks` + DbContext 인덱스 + 마이그레이션; `EfJobRunStore.ListRecentAsync` pushdown | |
| `Sentinel.Core` | `JobRun`에 `CreatedAtTicks` 속성 + `Create`에서 설정 | 도메인 모델 |
| `Sentinel.Modules.Mail` | `MailAnalyzeCapability`가 후보 추출 → 프로브 호출 | `MailAnalyzer` 불변 |
| `Sentinel.Tests` | 프로브/정렬/마이그레이션 테스트 | |

---

## 3. P1-3 — 심 계약 변경 (`Sentinel.Abstractions`)

```csharp
public interface ISenderHistoryStore
{
    /// <summary>후보 주소 중 이미 이력에 있는 것(소문자)만 반환. 쿼리 비용이 후보 수로 제한된다.</summary>
    Task<IReadOnlyCollection<string>> GetKnownSubsetAsync(
        IReadOnlyCollection<string> candidates, CancellationToken ct = default);

    /// <summary>주소들을 이력에 기록. 이미 존재하면 무시(first-seen 보존).</summary>
    Task RecordAsync(IEnumerable<string> addresses, DateTimeOffset now, CancellationToken ct = default);
}
```

## 4. P1-3 — `EfSenderHistoryStore` 구현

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
- `RecordAsync`는 불변(이미 이 `IN` 패턴을 존재 확인에 사용 중).

## 5. P1-3 — `MailAnalyzeCapability` 배선

기존:
```csharp
IReadOnlyCollection<string>? known = historyStore is null ? null : await historyStore.GetKnownAsync(ct);
```
교체:
```csharp
IReadOnlyCollection<string>? known = null;
if (historyStore is not null)
{
    var candidates = headers.Where(h => h.SenderAddress is not null)
                            .Select(h => h.SenderAddress!)
                            .ToList();
    known = await historyStore.GetKnownSubsetAsync(candidates, ct);
}
var report = MailAnalyzer.Analyze(headers, topN, knownSenders: known, rules: rules);
```
- 후보는 이후 `RecordAsync`가 기록하는 주소 집합과 동일(같은 추출식). read는 여전히 **best-effort 아님**
  (실패 시 전파 — `newSenders` 정확성 필수). record/notify는 그대로 best-effort.

---

## 6. P1-4 — `JobRun` 정렬 컬럼 (`Sentinel.Core`)

```csharp
public sealed class JobRun
{
    // ... 기존 속성 ...
    public DateTimeOffset CreatedAt { get; private set; }
    public long CreatedAtTicks { get; private set; }   // 정렬 전용(= CreatedAt.UtcTicks), SQLite ORDER BY 가능

    public static JobRun Create(string capabilityId, string inputJson, DateTimeOffset now) => new()
    {
        Id = Guid.NewGuid(),
        CapabilityId = capabilityId,
        InputJson = inputJson,
        Status = RunStatus.Queued,
        CreatedAt = now,
        CreatedAtTicks = now.UtcTicks,
    };
}
```

## 7. P1-4 — DbContext 인덱스 + 마이그레이션 (`Sentinel.Infrastructure`)

`SentinelDbContext.OnModelCreating`의 `JobRun` 설정:
```csharp
b.Entity<JobRun>(e =>
{
    e.HasKey(x => x.Id);
    e.Property(x => x.CapabilityId).IsRequired();
    e.Property(x => x.Status).HasConversion<string>();
    e.HasIndex(x => x.CreatedAtTicks);   // 기존 CreatedAt(DateTimeOffset) 인덱스 대체
});
```
- 마이그레이션 `AddJobRunCreatedAtTicks`: `CreatedAtTicks`(INTEGER, NOT NULL, 기본 0) 컬럼 추가,
  `IX_JobRuns_CreatedAt` 삭제, `IX_JobRuns_CreatedAtTicks` 생성. **기존 행은 `CreatedAtTicks=0`**(가장 오래된 것으로
  정렬) — 개인 도구라 backfill 생략(비목표). EF10 규칙상 모델 변경과 같은 커밋에 포함.

## 8. P1-4 — `EfJobRunStore.ListRecentAsync` pushdown

```csharp
public async Task<IReadOnlyList<JobRun>> ListRecentAsync(int take, CancellationToken ct)
{
    await using var db = await factory.CreateDbContextAsync(ct);
    return await db.JobRuns.AsNoTracking()
        .OrderByDescending(r => r.CreatedAtTicks)
        .Take(take)
        .ToListAsync(ct);   // SQL: ORDER BY CreatedAtTicks DESC LIMIT take
}
```
- 전체 테이블 메모리 로드 제거. 표시는 여전히 `CreatedAt`(DateTimeOffset) 사용.

---

## 9. 데이터 흐름

```
[P1-3] mail.analyze:
  headers → candidates(this-run 발신자, distinct) → GetKnownSubsetAsync(candidates)
    → known subset → MailAnalyzer.Analyze(knownSenders: subset) → newSenders(동일 결과)
    → RecordAsync(this-run addresses)  (best-effort)

[P1-4] 대시보드/REST /jobs:
  ListRecentAsync(take) → SELECT … ORDER BY CreatedAtTicks DESC LIMIT take → 최근 N개
```

---

## 10. 오류 처리

- P1-3 read(`GetKnownSubsetAsync`)는 **전파**(newSenders 정확성 필수 — 기존 `GetKnownAsync`와 동일 정책).
  record/notify는 best-effort 유지.
- P1-4 마이그레이션 실패는 `DbMigratorHostedService`에서 기동 실패로 표면화(기존 동작).

---

## 11. 테스트 전략 (TDD)

**단위/통합**
- `EfSenderHistoryStore.GetKnownSubsetAsync`(임시 SQLite): 이력에 A,B 기록 → `GetKnownSubsetAsync([A, C])`가
  `[A]`만 반환(대소문자 무시: `GetKnownSubsetAsync([a_upper])`도 매치), 빈 후보 → 빈 결과.
- `EfJobRunStore.ListRecentAsync`(임시 SQLite): 서로 다른 `CreatedAt`의 JobRun 여러 개 삽입 → `CreatedAtTicks`
  내림차순으로 take N개(최신 우선) 반환.
- 마이그레이션: `MigrateAsync`로 `AddJobRunCreatedAtTicks`까지 적용 시 예외 없음(EF10
  `PendingModelChangesWarning` 회귀 방지 — 모델과 마이그레이션 정합).

**회귀**
- `CrossRunNotifyTests`(실 `EfSenderHistoryStore`)가 서브셋 프로브로도 여전히 통과(1회차 newSenders>0,
  2회차 0, `OnNewSenders` 게이팅) — 의미 불변 확인.
- 인터페이스 변경의 전체 영향(모든 구현체·호출자):
  - `src/Sentinel.Abstractions/ISenderHistoryStore.cs` — 계약 교체.
  - `src/Sentinel.Infrastructure/Persistence/EfSenderHistoryStore.cs` — 실 구현 교체.
  - `src/Sentinel.Modules.Mail/MailAnalyzeCapability.cs` — 호출부 교체.
  - `tests/Sentinel.Tests/Fakes/InMemorySenderHistoryStore.cs` — **테스트 페이크도 `GetKnownSubsetAsync` 구현으로 교체**.
  - `tests/Sentinel.Tests/Infrastructure/EfSenderHistoryStoreTests.cs` — 프로브 동작 테스트로 갱신.
  - `tests/Sentinel.Tests/Mail/MailAnalyzeCapabilityNotifyTests.cs` — 페이크 사용부 확인(컴파일·의도 유지).
  - `src/Sentinel.Host/Composition/SentinelPlatformExtensions.cs` — DI 등록만(메서드 호출 없음) → 변경 불필요.

---

## 12. 범위 (YAGNI)

- **포함**: 심 프로브 교체, EF 프로브 구현, `MailAnalyzeCapability` 배선, `JobRun.CreatedAtTicks` +
  마이그레이션 + pushdown, 위 테스트, 문서 갱신.
- **미포함**: retention/가지치기, Reports 정렬, 기존 행 backfill, 페이징.

---

## 13. 이후 (참고)

- 남은 하드닝: 대시보드 인증(P1-1b). 이연 하드닝·테스트·코스메틱(P3·P4·P5)은 슬라이스 6 후보.
- 다음 큰 방향: P2(데스크톱, Discord/이메일 알림 채널, 새 capability, LLM 분류, 동적 플러그인 로딩).
