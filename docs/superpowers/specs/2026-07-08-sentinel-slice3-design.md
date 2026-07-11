# Sentinel — 슬라이스 3 설계 문서 (스케줄 신뢰성 하드닝)

- **작성일**: 2026-07-08
- **상태**: 구현 완료 (2026-07-11, PR #3 — 빌드 0/0, 단위/통합 79/79)
- **브랜치**: `feat/sentinel-slice3`
- **대상 범위**: 잘못된 스케줄 설정이 호스트를 죽이지 않게 — 항목별 **fail-soft 검증**(무효만 스킵·로그) + `SchedulerWorker` 런타임 안전망

---

## 1. 개요 (What & Why)

슬라이스 2가 "스케줄 자동 실행"을 핵심 기능으로 추가했다. 그러나 현재는 **잘못된 스케줄 항목 하나가
전체 호스트를 종료**시킨다:
- **bad Cron** → `SchedulerWorker.RunScheduleAsync`의 `CronPlan.NextDelay` → `CronExpression.Parse`가
  예외 → `Task.WhenAll` fault → `BackgroundService` 기본 `StopHost`로 **대시보드·REST·MCP·워커 전부 종료**.
- **잘못된 Input JSON** → `IReadOnlyList<ScheduledJob>` 팩토리의 `JsonDocument.Parse`가 예외 → 기동 실패.
- **알 수 없는 CapabilityId** → 크래시는 아니지만 매 cron tick마다 실패 잡을 생성(노이즈).

매일 백그라운드로 도는 개인 도구에 치명적인 신뢰성 결함이다. 슬라이스 3은 이를 **fail-soft**로 바꾼다:
잘못된 항목만 **스킵하고 경고 로그**를 남기며, 유효한 스케줄과 호스트는 정상 동작한다.

### 비목표 (Non-goals)
- per-schedule TimeZone, 마이그레이터 로깅, 이력/정렬 하드닝(백로그 P3-1/P3-2/P1-3/P1-4로 유지).
- 스케줄 상태를 대시보드/REST로 노출(로그로 충분 — 개인 도구).
- fail-fast(엄격) 모드(사용자가 fail-soft 선택).

---

## 2. 아키텍처 결정

### 2.1 접근법: **A — bind 시 검증 + 런타임 안전망** 채택
- 스케줄을 만드는 시점(`IReadOnlyList<ScheduledJob>` 구성)에 항목별로 검증해 무효 항목을 **스킵·로그**하고,
  유효 `ScheduledJob`만 워커에 전달한다. 알 수 없는 CapabilityId도 여기서 걸러 "매 tick 실패 잡" 노이즈 제거.
- 심층 방어로 `SchedulerWorker`의 스케줄별 루프를 예외 격리해, 예기치 못한 예외가 `Task.WhenAll`을
  fault시켜 호스트를 죽이지 않게 한다.
- 대안 B(런타임 검증만)는 무효 스케줄이 남아 매번 로그·CapabilityId 검증이 지저분. 대안 C(fail-fast)는 반려.

### 2.2 프로젝트 변경 (기존 구조 최소 확장)

| 프로젝트 | 변경 | 비고 |
|---|---|---|
| `Sentinel.Core` | +`CronPlan.IsValid`, `SchedulerWorker` 스케줄별 예외 격리 | Cronos 지식은 Core에 유지 |
| `Sentinel.Host` | +`ScheduleBuilder`(검증·스킵·로그), DI 등록 교체 | 컴포지션 경계에서 fail-soft |
| `Sentinel.Tests` | 신규 단위/통합 테스트 | |

---

## 3. Core — Cron 검증 헬퍼

`Sentinel.Core.Scheduling`(기존 `CronPlan`)에 추가:

```csharp
public static class CronPlan
{
    // 기존 NextDelay(...)와 동일한 파싱(5-field 기본)으로 유효성만 검사.
    public static bool IsValid(string cron)
    {
        if (string.IsNullOrWhiteSpace(cron)) return false;
        try { CronExpression.Parse(cron); return true; }
        catch (CronFormatException) { return false; }
    }
}
```
- `NextDelay`가 쓰는 `CronExpression.Parse(cron)`(5-field)와 **동일한 파싱**을 사용해, IsValid를 통과한 cron은
  NextDelay에서 다시 던지지 않는다(계약 정합).

---

## 4. Host — 스케줄 빌더 (검증·스킵·로그)

`Sentinel.Host.Composition`에 신규:

```csharp
public static class ScheduleBuilder
{
    public static IReadOnlyList<ScheduledJob> Build(
        IEnumerable<ScheduleConfig> configs, ICapabilityRegistry registry, ILogger logger)
    {
        var jobs = new List<ScheduledJob>();
        int skipped = 0;
        foreach (var c in configs)
        {
            // 1) CapabilityId 등록 여부
            if (string.IsNullOrWhiteSpace(c.CapabilityId) || !registry.TryGet(c.CapabilityId, out _))
            { logger.LogWarning("Skipping schedule: unknown capability '{Cap}'.", c.CapabilityId); skipped++; continue; }
            // 2) Cron 유효성
            if (!CronPlan.IsValid(c.Cron))
            { logger.LogWarning("Skipping schedule for '{Cap}': invalid cron '{Cron}'.", c.CapabilityId, c.Cron); skipped++; continue; }
            // 3) Input JSON 파싱
            JsonElement input;
            try
            {
                using var doc = JsonDocument.Parse(string.IsNullOrWhiteSpace(c.Input) ? "{}" : c.Input);
                input = doc.RootElement.Clone();   // JsonDocument 수명과 분리
            }
            catch (JsonException ex)
            { logger.LogWarning(ex, "Skipping schedule for '{Cap}': invalid Input JSON.", c.CapabilityId); skipped++; continue; }

            jobs.Add(new ScheduledJob(c.CapabilityId, c.Cron, input));
        }
        logger.LogInformation("Loaded {Count} schedule(s); skipped {Skipped} invalid.", jobs.Count, skipped);
        return jobs;
    }
}
```
- 순수에 가까운 함수(로거 제외) → 단위 테스트 용이.
- 검증 순서: CapabilityId → Cron → Input. 어느 하나라도 무효면 경고 로그 + 스킵.

---

## 5. Host — DI 등록 교체 (`SentinelPlatformExtensions`)

기존:
```csharp
services.AddSingleton<IReadOnlyList<ScheduledJob>>(_ =>
{
    var configs = config.GetSection("Schedules").Get<List<ScheduleConfig>>() ?? new List<ScheduleConfig>();
    var jobs = new List<ScheduledJob>();
    foreach (var c in configs) { using var doc = JsonDocument.Parse(...); jobs.Add(new ScheduledJob(...)); }  // 무효 시 throw
    return jobs;
});
```
교체:
```csharp
services.AddSingleton<IReadOnlyList<ScheduledJob>>(sp =>
    ScheduleBuilder.Build(
        config.GetSection("Schedules").Get<List<ScheduleConfig>>() ?? new List<ScheduleConfig>(),
        sp.GetRequiredService<ICapabilityRegistry>(),
        sp.GetRequiredService<ILoggerFactory>().CreateLogger("Sentinel.Schedules")));
```
- `ICapabilityRegistry`(싱글턴)를 여기서 해석 → 등록된 capability로 CapabilityId 검증. captive-dependency 없음
  (둘 다 싱글턴). `using Microsoft.Extensions.Logging;` 필요.

---

## 6. Core — `SchedulerWorker` 런타임 안전망 (심층 방어)

`RunScheduleAsync`의 루프 전체를 try/catch로 감싸, 예기치 못한 예외가 스케줄별 태스크를 fault시켜
`Task.WhenAll`→`ExecuteAsync`→StopHost로 번지지 않게 한다:

```csharp
private async Task RunScheduleAsync(ScheduledJob job, TimeZoneInfo tz, CancellationToken ct)
{
    try
    {
        while (!ct.IsCancellationRequested)
        {
            var delay = CronPlan.NextDelay(job.Cron, clock.Now, tz);
            if (delay == Timeout.InfiniteTimeSpan) return;
            try { await Task.Delay(delay, ct); } catch (OperationCanceledException) { return; }
            try { await jobs.EnqueueAsync(job.CapabilityId, job.Input, ct); }
            catch (OperationCanceledException) when (ct.IsCancellationRequested) { return; }
            catch (Exception ex) { logger.LogError(ex, "Failed to enqueue scheduled {Cap}.", job.CapabilityId); }
        }
    }
    catch (OperationCanceledException) when (ct.IsCancellationRequested) { /* 종료 */ }
    catch (Exception ex) { logger.LogError(ex, "Schedule loop for {Cap} terminated unexpectedly.", job.CapabilityId); }
}
```
- bind 검증이 1차 방어(무효 cron이 애초에 워커에 안 옴), 이 try/catch가 2차 방어.
- 한 스케줄 루프가 어떤 이유로 예외를 던져도 해당 스케줄만 종료되고 다른 스케줄·호스트는 유지된다.

---

## 7. 데이터 흐름 (기동)

```
appsettings.Schedules
   → config.Get<List<ScheduleConfig>>()
   → ScheduleBuilder.Build(configs, ICapabilityRegistry, ILogger)   // 항목별 검증
        ├─ 무효(unknown cap / bad cron / bad JSON) → 경고 로그 + 스킵
        └─ 유효 → ScheduledJob(id, cron, input.Clone())
   → IReadOnlyList<ScheduledJob> (유효만)
   → SchedulerWorker (스케줄별 예외 격리)
   → 정상 스케줄링. 무효 항목은 로그로만.
```

---

## 8. 오류 처리

- **bind**: 무효 항목 스킵 + 경고 로그, 호스트 정상 기동(fail-soft).
- **runtime**: 한 스케줄의 예외는 격리·로그, 나머지 스케줄·호스트 유지.
- 로드/스킵 개수 요약 로그로 관측성 확보.

---

## 9. 테스트 전략 (TDD)

**단위**
- `CronPlan.IsValid`: 유효 cron(`"0 8 * * *"`)→true; 쓰레기(`"nope"`)→false; 빈/공백/null→false.
- `ScheduleBuilder.Build`(가짜 `CapabilityRegistry` + `NullLogger`):
  - 유효(등록된 cap + 유효 cron + 유효 Input) → 잡 1개.
  - bad cron → 스킵(결과 비어있음).
  - 잘못된 Input JSON → 스킵.
  - 알 수 없는 CapabilityId → 스킵.
  - 혼합(1 good + 3 bad) → good 1개만.
  - empty/null → empty.

**통합** (`WebApplicationFactory` + in-memory config 주입)
- `Schedules`에 good(`mail.analyze`, 유효 cron) + bad(잘못된 cron) 주입 → **호스트가 예외 없이 부트**,
  `IReadOnlyList<ScheduledJob>`(root provider에서 해석)에 **good 1개만** 존재. (원 결함 = 부트 크래시의 회귀 방지.)
- DbContextFactory는 임시 SQLite로 오버라이드(기존 통합 테스트 패턴), IMailSource는 페이크(스케줄 실행은
  이 테스트에서 발생하지 않지만 부트 안정성 위해).

---

## 10. 범위 (YAGNI)

- **포함**: `CronPlan.IsValid`, `ScheduleBuilder`, DI 교체, `SchedulerWorker` 안전망 + 위 테스트.
- **미포함(백로그 유지)**: per-schedule TimeZone(P3-1), 마이그레이터 로깅(P3-2), 이력 성장 제한(P1-3),
  JobRun 정렬 컬럼(P1-4), REST/MCP 인증(P1-1).

---

## 11. 이후 (참고)
- 실사용 노출 대비 **REST/MCP 인증**(P1-1)이 다음 하드닝 후보.
- 이후 새 기능 방향: 알림 채널 추가(Discord/이메일), 데스크톱(WPF), 동적 플러그인 로딩 등(BACKLOG.md).
