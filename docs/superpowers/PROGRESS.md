# Sentinel — 진행 현황 & 재개 안내

> 이 문서는 다른 PC에서 clone 후에도 이어서 작업할 수 있도록 저장소에 포함된 진행 기록이다.
> (세션 중 실시간 렛저는 `.superpowers/sdd/progress.md`에 있으나 gitignore 대상이라 push되지 않는다.)

- **저장소**: `xzawed/xzawedSentinel` (GitHub, private)
- **기본 브랜치**: `main` (슬라이스 1~18 제품 전부 병합 완료; 협업 워크플로우 PR #28 병합 — 머지 `a3ec521`)
- **현재 상태**: 열린 작업 브랜치 없음. 제품 백로그 소진 — 새 작업은 Grok↔Claude 핑퐁 핸드오프 루프로 진행([handoff/PROTOCOL.md](handoff/PROTOCOL.md))
- **계획서**: [plans/2026-07-07-sentinel-slice1.md](plans/2026-07-07-sentinel-slice1.md) (26 Task) ·
  [plans/2026-07-08-sentinel-slice2.md](plans/2026-07-08-sentinel-slice2.md) (10 Task) ·
  [plans/2026-07-08-sentinel-slice3.md](plans/2026-07-08-sentinel-slice3.md) (5 Task) ·
  [plans/2026-07-11-sentinel-slice4-auth.md](plans/2026-07-11-sentinel-slice4-auth.md) (3 Task) ·
  [plans/2026-07-11-sentinel-slice5-store-hardening.md](plans/2026-07-11-sentinel-slice5-store-hardening.md) (3 Task) ·
  [plans/2026-07-11-sentinel-slice6-polish.md](plans/2026-07-11-sentinel-slice6-polish.md) (6 Task) ·
  [plans/2026-07-11-sentinel-slice7-dashboard-auth.md](plans/2026-07-11-sentinel-slice7-dashboard-auth.md) (3 Task) ·
  [plans/2026-07-12-sentinel-slice8-discord-channel.md](plans/2026-07-12-sentinel-slice8-discord-channel.md) (3 Task) ·
  [plans/2026-07-12-sentinel-slice9-email-channel.md](plans/2026-07-12-sentinel-slice9-email-channel.md) (3 Task)
- **설계서**: [specs/2026-07-07-sentinel-slice1-design.md](specs/2026-07-07-sentinel-slice1-design.md) ·
  [specs/2026-07-08-sentinel-slice2-design.md](specs/2026-07-08-sentinel-slice2-design.md) ·
  [specs/2026-07-08-sentinel-slice3-design.md](specs/2026-07-08-sentinel-slice3-design.md) ·
  [specs/2026-07-11-sentinel-slice4-auth-design.md](specs/2026-07-11-sentinel-slice4-auth-design.md) ·
  [specs/2026-07-11-sentinel-slice5-store-hardening-design.md](specs/2026-07-11-sentinel-slice5-store-hardening-design.md) ·
  [specs/2026-07-11-sentinel-slice6-polish-design.md](specs/2026-07-11-sentinel-slice6-polish-design.md) ·
  [specs/2026-07-11-sentinel-slice7-dashboard-auth-design.md](specs/2026-07-11-sentinel-slice7-dashboard-auth-design.md) ·
  [specs/2026-07-12-sentinel-slice8-discord-channel-design.md](specs/2026-07-12-sentinel-slice8-discord-channel-design.md) ·
  [specs/2026-07-12-sentinel-slice9-email-channel-design.md](specs/2026-07-12-sentinel-slice9-email-channel-design.md) ·
  [specs/2026-07-12-sentinel-slice10-slack-channel-design.md](specs/2026-07-12-sentinel-slice10-slack-channel-design.md) (스펙이 완전한 코드를 담아 계획 겸용) ·
  [specs/2026-07-12-sentinel-slice11-files-report-design.md](specs/2026-07-12-sentinel-slice11-files-report-design.md) ·
  [specs/2026-07-12-sentinel-slice12-report-link-design.md](specs/2026-07-12-sentinel-slice12-report-link-design.md) ·
  [specs/2026-07-12-sentinel-slice13-llm-classification-design.md](specs/2026-07-12-sentinel-slice13-llm-classification-design.md) ·
  [specs/2026-07-12-sentinel-slice14-apexcharts-design.md](specs/2026-07-12-sentinel-slice14-apexcharts-design.md)
- **실행 방식**: 슬라이스 1~9는 `superpowers:subagent-driven-development`(Task마다 구현 서브에이전트 → 리뷰어 → 픽스). 슬라이스 10~14는 **Workflow 오케스트레이션**(구현 1 에이전트 TDD → 적대적 검증 병렬[스펙·보안·정확성] → 문서, ultracode)

## ✅ 슬라이스 1 완료 (main 병합됨)

WBS 26개 Task 전부 구현+리뷰 통과. 확장 심(`ICapability`) + 첫 기능 `mail.analyze`(수동 1회 실행,
분석 창 내 distinct 발신자 기준 `newSenders`) + REST/MCP/Blazor 대시보드. 최종 상태: 빌드 0 경고/0
에러, 단위/통합 테스트 46/46, E2E(Playwright 대시보드 + MCP 클라이언트) 2/2, 워킹 트리 클린.

| Task | 커밋 | 내용 |
|---|---|---|
| T0.1 | `ff22c96` | 6-프로젝트 .NET 10 솔루션 스캐폴드 |
| T0.2 | `87c5d7e` | CPM + 공통 build props (0 경고) |
| T1.1 | `6a2e83a` | `ICapability` 계약 + result/descriptor/context DTO |
| T1.2 | `0c1542f` (+`4493ded`) | `SchemaBuilder` (입력 스키마 빌더) |
| T2.1 | `f058eb0` | `JobRun` 상태머신 + `JobItem`/`RunStatus` |
| T2.2 | `e6079e0` | `CapabilityRegistry` (id 조회, 중복 검출) |
| T2.3 | `1859d98` | `ChannelJobQueue` (단일소비자 인메모리 큐) |
| T2.4 | `538b7a6` (+`45d9f30`) | `JobService`/`JobWorker` (상태전이·완료신호·오류격리) |
| T2.5 | `d13e6f4` (+`bb82a2c`) | `SchedulerWorker` (Cronos 기반 cron 계산) |
| T3.1 | `dfd0bc3` | `SentinelDbContext` (JobRun+ReportRecord, SQLite) |
| T3.2 | `b743607` | EF `IJobRunStore`/`IReportStore` 구현체 |
| T3.3 | `19dbdb3` | InitialCreate 마이그레이션 + 시작시 마이그레이터 + design-time factory |
| T4.1 | `00caa10` (+`a99fa17`) | `MailHeader` DTO + `IMailSource` 계약 |
| T4.2 | `f303b3e` | `ImapMailSource` (MailKit, 헤더 전용 read-only) |
| T4.3 | `9c81aff` | `MailAnalyzer` 발신자/도메인/신규발신자 통계 (순수 함수) |
| T4.4 | `18e887c` | 제목 키워드 빈도 + 규칙 기반 분류 |
| T4.5 | `38a4cff` | `MailAnalyzeCapability` (source+analyzer+report store 결선) + DI 확장 |
| T5.1 | `4549f1f` | ASP.NET Core Host 부트스트랩 + 플랫폼 DI + hosted services |
| T5.2 | `647b1d6` | REST API (capabilities/jobs/reports, minimal API) |
| T5.3 | `4d9ce53` | 각 capability를 MCP 툴로 노출 (`/mcp`, streamable HTTP) |
| T5.4 | `f387e58` | Blazor Server 대시보드 (기능 목록 + 실시간 작업 현황) |
| T5.5 | `4a0e0bf` | 리포트 페이지 + 자체 포함 SVG 바 차트 |
| T6.1 | `e1e90bd` | REST 통합 테스트 (WebApplicationFactory + fake IMAP) |
| T6.2 | `bbba46a` | Playwright 대시보드 E2E (실행→Succeeded→리포트 차트) |
| T6.3 | `d1caa5c` | MCP 클라이언트 E2E (`/mcp` 실 프로토콜로 tools/call) |
| T7.1 | `43231eb` | `CLAUDE.md` + `README.md` 작성, 문서 동기화 |

`feat/sentinel-slice1` → `main` 병합 완료(PR #1, 병합 커밋 `146fe09`). 병합 전후 하드닝 커밋
`73d7ab2`(JobWorker 읽기 경로 보강), `e1d3db5`(mail 모듈이 Sentinel.Core를 더는 참조하지 않도록 정리)도
포함.

## ✅ 슬라이스 2 완료 (main 병합됨 — PR #2)

**목표**: `mail.analyze`를 "매일 자동으로 유용한 알림을 주는 도구"로 실사용화 — ① 크로스-런 발신자
이력(진짜 신규 발신자) ② 스케줄 자동 실행 ③ Telegram 알림. 설계/계획 커밋: `5b9066c`(설계서),
`16f4108`(WBS+TDD 계획서, 10 Task).

WBS 10개 Task 전부 구현+리뷰 통과. 최종 상태: 빌드 0 경고/0 에러
(`dotnet build Sentinel.slnx -warnaserror`), 단위/통합 테스트 63/63 통과
(`dotnet test tests/Sentinel.Tests`), E2E(Playwright 대시보드 + MCP 클라이언트) 2/2 통과
(`dotnet test tests/Sentinel.E2E`, 슬라이스 2는 `Sentinel.E2E`를 변경하지 않음 — 회귀 없음 확인),
워킹 트리 클린.

| Task | 커밋 | 내용 |
|---|---|---|
| T1.1 | `e6a2ef1` | `INotifier` + `NotificationMessage` 심 (Abstractions) |
| T1.2 | `0d8238d` | `ISenderHistoryStore` 심 (Abstractions) |
| T2.1 | `80456e2` | `SeenSender` 엔티티 + `EfSenderHistoryStore` (크로스-런 발신자 이력) |
| T2.2 | `7ceca3f` | `AddSeenSenders` 마이그레이션 (SeenSenders 테이블) |
| T3.1 | `f0dd5d8` | `Sentinel.Modules.Notifications` + `TelegramNotifier` + `AddNotifications` |
| T4.1 | `9f53fb8` | `MailDigest` 평문 포맷터 (순수 함수) |
| T4.2 | `15f77af` | `notify` 파라미터 + 이력 기반 `newSenders` + best-effort 알림 발송 |
| T5.1 | `93ac62e` | Host DI 배선(이력/알림) + `Schedules` config 바인딩 |
| T6.1 | `ccd4b8a` | 크로스-런(1회차→2회차) + `OnNewSenders` 게이팅 통합 테스트 |
| T7.1 | (본 커밋) | `CLAUDE.md` + `README.md` + 스펙/PROGRESS 문서 동기화 |

핵심 결과물:
- **새 심**(`Sentinel.Abstractions`): `INotifier`/`NotificationMessage`, `ISenderHistoryStore`.
- **새 모듈** `Sentinel.Modules.Notifications`: `TelegramNotifier`(typed `HttpClient`, 평문 전송,
  미설정 시 no-op), `TelegramOptions`(user-secrets 전용), `AddNotifications`. Abstractions에만 의존.
- **`Sentinel.Infrastructure`**: `SeenSender`/`SentinelDbContext.SeenSenders`/`EfSenderHistoryStore`
  (소문자 정규화, first-seen 보존), `AddSeenSenders` 마이그레이션.
- **`Sentinel.Modules.Mail`**: `MailDigest.Format`(순수), `NotificationTrigger`
  (`Always`/`OnNewSenders`, 기본 `Always`), `MailAnalyzeCapability`가 이력에서 `knownSenders`를 읽어
  진짜 첫 등장 `newSenders`를 계산하고, 실행 후 발신자를 이력에 기록(best-effort)하며, 입력
  `notify:true` + 트리거 충족 시 다이제스트를 `INotifier`로 전송(best-effort). 수동 실행은
  `notify` 미지정(=false)이라 알림 경로를 타지 않음.
- **`Sentinel.Host`**: `ScheduleConfig` + appsettings `Schedules`(`{CapabilityId, Cron, Input}`,
  `Input`은 JSON 문자열) → `IReadOnlyList<ScheduledJob>` 바인딩(기존 빈 배열 등록 대체, 기본값은
  여전히 빈 목록 — IMAP/Telegram 미설정 상태로 매일 실패하는 잡을 만들지 않기 위함).

세부 리뷰 이력·마이너 발견사항은 `.superpowers/sdd/task-*.md` (브리핑/리포트, gitignore 대상 아님)와
`.superpowers/sdd/progress.md`(세션 렛저, gitignore 대상)를 참고.

## ✅ 슬라이스 3 완료 (main 병합됨 — PR #3, 병합 커밋 `959b32e`)

**목표**: 스케줄 신뢰성 하드닝 — 잘못된 스케줄 설정 하나가 호스트 전체를 죽이지 않게 **fail-soft**로.
슬라이스 2까지는 bad Cron이 `SchedulerWorker`를 fault → `BackgroundService` StopHost로 대시보드·REST·MCP
포함 전체 종료, bad Input JSON은 기동 팩토리에서 throw. 슬라이스 3은 항목별 검증·스킵 + 런타임 예외 격리로
바꿨다. 설계/계획 커밋: `64fc9ce`(설계서), `0e78f2a`(WBS+TDD 계획서, 5 Task).

WBS 5개 Task 전부 구현+리뷰 통과. 최종 상태: 빌드 0 경고/0 에러, 단위/통합 테스트 79/79 통과,
E2E 2/2(슬라이스 3은 `Sentinel.E2E`를 변경하지 않음 — 기본 `Schedules: []`에서 동작 동일), 워킹 트리 클린.

| Task | 커밋 | 내용 |
|---|---|---|
| T1 | `ec8ca49` | `CronPlan.IsValid` (cron 검증, NextDelay와 동일 5-field 파싱) |
| T2 | `96af909` | `ScheduleBuilder` (CapabilityId/Cron/Input JSON 항목별 검증·스킵·로그) + DI 등록 교체 |
| T3 | `8012be3` (+`a9d8573`) | `SchedulerWorker` 스케줄별 예외 격리 (심층 방어) + 테스트 하드닝 |
| T4 | `b65f4ee` (+`fd1efb1`) | bad+good 스케줄 부트 통합 테스트 (호스트 부트 + 유효 스케줄만 로드) |
| T5 | (본 커밋) | `CLAUDE.md` + `BACKLOG.md` + 스펙/PROGRESS 문서 동기화 |

핵심 결과물:
- **`Sentinel.Core`**: `CronPlan.IsValid`(NextDelay와 같은 파싱이라 bind 통과 cron은 런타임에 재-throw 안 함),
  `SchedulerWorker.RunScheduleAsync`가 스케줄별 루프를 바깥 try/catch로 감싸 한 스케줄의 예외가
  `Task.WhenAll`(= `BackgroundService.ExecuteTask`)을 fault시키지 않게 격리.
- **`Sentinel.Host`**: `Composition/ScheduleBuilder.Build`가 `Schedules`를 항목별로 검증(등록된
  CapabilityId → 유효 Cron → 파싱 가능한 Input JSON) — 무효 항목은 경고 로그 + 스킵, 유효만 `ScheduledJob`로.
  DI 등록(`IReadOnlyList<ScheduledJob>`)이 기존 인라인 팩토리(무효 시 throw) 대신 `ScheduleBuilder.Build`
  호출로 교체(둘 다 싱글턴 — captive-dependency 없음).
- **테스트 메커니즘 주의**: `SchedulerWorkerTests`는 .NET 10에서 `StartAsync`가 `ExecuteAsync` fault를
  동기 재-throw하지 않으므로, 공개 프로퍼티 `BackgroundService.ExecuteTask.IsFaulted`로 검증하고
  `Task.WhenAny(ExecuteTask, Delay)`로 fault 정착을 기다린 뒤 관찰한다(StopAsync 먼저 부르면 취소가
  fault를 Canceled로 가림). 자세한 근거는 `.superpowers/sdd/task-3-*.md`.

세부 리뷰 이력·마이너 발견사항은 `.superpowers/sdd/task-*.md`(브리핑/리포트, gitignore 대상 아님)와
`.superpowers/sdd/progress.md`(세션 렛저, gitignore 대상)를 참고.

## ✅ 슬라이스 4 완료 (main 병합됨 — PR #4, 병합 커밋 `3ac97ac`)

**목표**: REST/MCP 인증(P1-1) — 미인증이던 `/api/*`·`/mcp`에 **옵트인 API-키**(Bearer) 인증 추가.
`Auth:ApiKey`(user-secrets) 설정 시 보호, 미설정 시 개방(현행 유지 — 기존 테스트/E2E 무수정 통과).
설계/계획 커밋: `b49eeb1`(설계서), `1e4e202`(WBS+TDD 계획서, 3 Task).

WBS 3개 Task 전부 구현+리뷰 통과(T1은 opus 보안 리뷰). 최종 상태: 빌드 0 경고/0 에러,
단위/통합 테스트 98/98 통과, E2E 2/2(인증 미설정으로 무영향), 워킹 트리 클린.

| Task | 커밋 | 내용 |
|---|---|---|
| T1 | `3699a66` (+`892e898`) | `AuthOptions` + `ApiKeyAuthMiddleware`(옵트인, `/api`·`/mcp`, `FixedTimeEquals`) + 단위 테스트 + 하드닝 |
| T2 | `5e3aa7b` | `Configure<AuthOptions>` DI + `Program.cs` 미들웨어 배선 + 통합 테스트(`AuthFactory`) |
| T3 | (본 커밋) | `CLAUDE.md` + `README` + `BACKLOG` + 스펙/PROGRESS 문서 동기화 |

핵심 결과물:
- **`Sentinel.Host`**: `Composition/AuthOptions`(`Auth:ApiKey`), `Middleware/ApiKeyAuthMiddleware` —
  경로 프리픽스 `/api`·`/mcp`에만 `Authorization: Bearer <key>`를 **상수시간**(`CryptographicOperations.FixedTimeEquals`)
  비교로 강제. 키 미설정 시 no-op(개방) + 기동 경고 1회. 401 → `WWW-Authenticate: Bearer` + `{"error":"unauthorized"}`.
  대시보드(`/`)·`/health`는 비보호(로컬 인간/라이브니스 표면).
- **보안 검토**: T1을 opus로 적대적 리뷰 — 상수시간 비교, 경로 프리픽스 우회 불가(`StartsWithSegments`
  대소문자 무시·세그먼트 경계), fail-closed 파싱, 비밀 무유출 4축 모두 통과. 대칭 `.Trim()` + 경로/헤더
  엣지 테스트 하드닝 반영.
- **옵트인 보장**: `AuthOffTests`(`SentinelWebFactory`, 키 미설정)가 `/api` 개방을 검증 — 기존 테스트/E2E가
  키 없이 그대로 통과하는 회귀 가드.

세부 리뷰 이력·마이너 발견사항은 `.superpowers/sdd/task-*.md`와 `.superpowers/sdd/progress.md`를 참고.

## ✅ 슬라이스 5 완료 (main 병합됨 — PR #5, 병합 커밋 `d69460b`)

**목표**: 저장소 하드닝 — 두 저장소 접근을 테이블 크기가 아니라 작업 규모로 제한. **P1-3** 발신자 이력
전체-로드 → 서브셋-프로브, **P1-4** JobRun 메모리 정렬 → SQL pushdown. 설계/계획 커밋: `821910a`(설계서),
`df35796`(WBS+TDD 계획서, 3 Task).

WBS 3개 Task 전부 구현+리뷰 통과. 최종 상태: 빌드 0 경고/0 에러, 단위/통합 테스트 103/103 통과,
E2E 2/2(무영향), 워킹 트리 클린.

| Task | 커밋 | 내용 |
|---|---|---|
| T1 | `64def00` | P1-3: `ISenderHistoryStore.GetKnownAsync` → `GetKnownSubsetAsync(candidates)`(이번 실행 후보만 IN 쿼리), 의미 불변 |
| T2 | `0c1b95e` | P1-4: `JobRun.CreatedAtTicks`(long=UtcTicks) + 인덱스 + 마이그레이션 + `ListRecentAsync` ORDER BY…LIMIT pushdown |
| T3 | (본 커밋) | `CLAUDE.md` + `README` + `BACKLOG` + 스펙/PROGRESS 문서 동기화 |

핵심 결과물:
- **P1-3 서브셋 프로브**: `MailAnalyzeCapability`가 이번 실행 발신자 주소를 뽑아 `GetKnownSubsetAsync`로
  프로브 → 알려진 서브셋을 `knownSenders`로 전달. this-run 발신자에 대해 "전체 이력"과 "서브셋"은 동치
  (`MailAnalyzer`는 `OrdinalIgnoreCase`로 this-run 발신자만 검사) → `newSenders` 결과 동일. `MailAnalyzer` 불변.
  리뷰어가 `MailAnalyzer.cs`에서 동치성 독립 재유도. read는 비-best-effort 유지.
- **P1-4 정렬 컬럼**: `long CreatedAtTicks` + `IX_JobRuns_CreatedAtTicks` + 마이그레이션 `AddJobRunCreatedAtTicks`
  → `ListRecentAsync`가 전체 로드 대신 `ORDER BY CreatedAtTicks DESC LIMIT take`. `Migrations_apply_cleanly`가
  EF10 `PendingModelChangesWarning` 회귀 방지. 기존 행 `CreatedAtTicks=0`(backfill 생략, 비목표).

세부 리뷰 이력·마이너 발견사항은 `.superpowers/sdd/task-*.md`와 `.superpowers/sdd/progress.md`를 참고.

## ✅ 슬라이스 6 완료 (main 병합됨 — PR #6, 병합 커밋 `dae85c6`)

**목표**: 품질 정리 — 백로그 P3(이연 하드닝)·P4(테스트 커버리지)·P5(코스메틱) 일괄. ApexCharts 리치
대시보드는 새 기능이라 제외(P2). 설계/계획 커밋: `b9d39e2`(설계서), `be92524`(WBS+TDD 계획서, 6 Task).

WBS 6개 Task 전부 구현+리뷰 통과. 최종 상태: 빌드 0 경고/0 에러, 단위/통합 테스트 116/116 통과,
E2E 2/2, 워킹 트리 클린.

| Task | 커밋 | 내용 |
|---|---|---|
| T1 | `6cab2b8` | P3-1: per-schedule 타임존(`ScheduleConfig.TimeZone` + `ScheduledJob.TimeZone`, fail-soft Local) |
| T2 | `7f4694f` | P3-2 마이그레이터 시작/완료 로깅(+테스트) + P3-4 IMAP `DisconnectAsync(CancellationToken.None)` |
| T3 | `1fdc43d` | P3-3 `Home.razor` 요청 스코프 CTS + 2분 타임아웃, 미사용 `NavigationManager` 제거 |
| T4 | `d27a8a1` | P4 테스트 7건(10 신규 + 1 assertion, 프로덕션 결함 0) |
| T5 | `8455e5e` | P5 코스메틱(오타·doc·dispose 가드·ChartScale·BarChart 툴팁·XML-doc·props 주석) |
| T6 | (본 커밋) | `CLAUDE.md` + `README` + `BACKLOG` + 스펙/PROGRESS 문서 동기화 |

주의: P5의 **E2E `TimeoutException`→`PlaywrightException`** 항목은 전제 오류로 반려(won't-do) — Playwright
`WaitForFunctionAsync`가 이 경로에서 `System.TimeoutException`을 던져, 바꾸면 재시도 catch가 유실돼 E2E가
깨진다(실측 확인). 현행 catch가 정확. BACKLOG P5에 기록.

세부 리뷰 이력·마이너 발견사항은 `.superpowers/sdd/task-*.md`와 `.superpowers/sdd/progress.md`를 참고.

## ✅ 슬라이스 7 완료 (main 병합됨 — PR #7, 병합 커밋 `b2962ac`)

**목표**: 대시보드 인증(P1-1b) — 슬라이스 4의 인증 스토리를 인간/브라우저 표면까지 완성. Blazor 대시보드에
**옵트인 쿠키 로그인**. `Auth:DashboardPassword` 설정 시 `/login` 필요, 미설정 시 개방(기존/E2E 무영향).
설계/계획 커밋: `3d5d3ff`(설계서), `ed69d2f`(WBS+TDD 계획서, 3 Task).

WBS 3개 Task 전부 구현+리뷰 통과(T1·T2 opus 보안 리뷰). 최종 상태: 빌드 0 경고/0 에러, 단위/통합 테스트
123/123 통과, E2E 2/2, 워킹 트리 클린.

| Task | 커밋 | 내용 |
|---|---|---|
| T1 | `c090597` (+`fb34b63`, `06376d6`) | 쿠키 기계: `AuthOptions.DashboardPassword`, 쿠키 DI, `/login`·`/logout` 엔드포인트, `Login.razor`, 파이프라인 (+라우트 충돌 fix, open-redirect fix) |
| T2 | `4eb0402` (+`7dc9e1b`) | 페이지 `[Authorize]` + config-aware DefaultPolicy(옵트인) + antiforgery `[FromForm]` 강제 + 통합 테스트(+negative antiforgery 가드) |
| T3 | (본 커밋) | `CLAUDE.md` + `README` + `BACKLOG` + 스펙/PROGRESS 문서 동기화 |

핵심/주의:
- **옵트인 메커니즘**: `@attribute [Authorize]`가 Razor 페이지에 **무조건** 엔드포인트 authorization 메타데이터를
  노출해, 단순 `AddAuthorization()`이면 비밀번호 미설정에도 대시보드가 `/login`으로 리다이렉트돼 옵트인이
  깨진다(E2E도 실패). → **config-aware DefaultPolicy**(`DashboardAuthRequirement`/`DashboardAuthHandler`:
  비밀번호 없으면 auto-succeed, 있으면 require-authenticated)로 해결. opus 리뷰가 비가역·정확 범위(3 페이지만,
  `/api`·`/mcp`·`/health`·`/login` 무영향) 확인.
- **antiforgery 강제**: `/login`·`/logout`이 `[FromForm]` 바인딩 → `UseAntiforgery()`가 실제 토큰 검증(수동
  `ReadFormAsync`면 메타데이터 없어 무검증). 토큰 누락 → 400 회귀 가드 테스트 추가.
- **미인증 리다이렉트**: 쿠키 미들웨어 자동 챌린지로 302 절대 URI(`/login?ReturnUrl=`) — 실측 확인.
- **보안 리뷰 지적 처리**: open-redirect(`IsLocalUrl`로 `//host`·`/\host` 거부, commit `06376d6`), antiforgery
  강제(T2), negative-token 400 가드(commit `7dc9e1b`). 두 인증 표면 독립(`/api`·`/mcp` Bearer, 대시보드 쿠키).

세부 리뷰 이력·마이너 발견사항은 `.superpowers/sdd/task-*.md`와 `.superpowers/sdd/progress.md`를 참고.

## ✅ 슬라이스 8 완료 (main 병합됨 — PR #8, 병합 커밋 `a3a0e43`)

**목표**: 알림 채널 추가(P2-2) — 기존 `INotifier` 심 재사용해 **Discord 웹훅 채널** 추가 + 다이제스트를 설정된
**모든 채널로 팬아웃**. 설계/계획 커밋: `0ebf2a3`(설계서), `4e5cab6`(WBS+TDD 계획서, 3 Task).

> ⚠️ 이 슬라이스부터는 사용자 **8시간 위임 창**(2026-07-12, 취침) 하에 자율 진행 — 승인 필요 결정은 권장방안으로,
> main 병합 포함 작업 승인 위임. 품질 게이트(서브에이전트/보안/최종 리뷰)는 유지.

WBS 3개 Task 전부 구현+리뷰 통과. 최종 상태: 빌드 0 경고/0 에러, 단위/통합 테스트 129/129 통과, E2E 2/2,
워킹 트리 클린.

| Task | 커밋 | 내용 |
|---|---|---|
| T1 | `970d374` (+`5e80d9a`) | `DiscordNotifier`(웹훅, 코드블록+`allowed_mentions:{parse:[]}`, 2000 truncate) + 단위 테스트 (+서로게이트-세이프 truncate) |
| T2 | `2692dbd` | Discord DI 등록(`RemoveAllLoggers` — 웹훅 토큰이 URL 경로에) + `MailAnalyzeCapability` `GetServices` 팬아웃(채널별 best-effort) |
| T3 | (본 커밋) | `CLAUDE.md` + `README` + `BACKLOG` + 스펙/PROGRESS 문서 동기화 |

핵심/주의:
- **팬아웃**: `MailAnalyzeCapability`가 `GetService`(단일) → `GetServices`(전부)로 모든 `INotifier`에 전송,
  채널별 try/catch(한 채널 실패가 잡·다른 채널 무영향). 각 notifier는 미설정 시 no-op. DI 등록+팬아웃을
  같은 커밋에 묶어 전환 중 Telegram 유실 방지.
- **보안**: Discord 웹훅 URL은 경로에 토큰을 담아 `RemoveAllLoggers()` 필수(Telegram bot token gotcha와 동일).
  신뢰 불가 메일 제목 → 코드블록 + `allowed_mentions:{parse:[]}`로 마크다운/핑 무력화(fence-breakout은 핑이
  이미 억제돼 코스메틱으로 수용).
- **인코더**: `content`에 백틱을 원문 전달하려 `JavaScriptEncoder.UnsafeRelaxedJsonEscaping`(HTML sink 아님 → 안전, 리뷰 확인).

세부 리뷰 이력·마이너 발견사항은 `.superpowers/sdd/task-*.md`와 `.superpowers/sdd/progress.md`를 참고.

## ✅ 슬라이스 9 완료 (main 병합됨 — PR #9, 병합 커밋 `f40859e`)

**목표**: 알림 채널 추가(P2-2 후속) — **이메일(SMTP) 채널** 추가. `IEmailSender` 심으로 SMTP 전송을 분리해
`EmailNotifier`의 로직(미설정 skip, 제목/본문 구성)을 fake sender로 단위 테스트하고, 슬라이스 8이 확립한
팬아웃(`GetServices(typeof(INotifier))`)에 자동 합류시켜 `MailAnalyzeCapability`는 **무변경**으로 유지.
설계/계획 커밋: `bc73017`(설계서), `5a0e623`(WBS+TDD 계획서, 3 Task).

WBS 3개 Task 전부 구현+리뷰 통과. 최종 상태: 빌드 0 경고/0 에러, 단위/통합 테스트 134/134 통과, E2E 2/2,
워킹 트리 클린.

| Task | 커밋 | 내용 |
|---|---|---|
| T1 | `9744472` | `EmailOptions` + `IEmailSender` 심 + `EmailNotifier`(미설정 skip, 제목=본문 첫 줄) + 단위 테스트 |
| T2 | `7d49acd` | `MailKitEmailSender`(MailKit SMTP) + MailKit 패키지 참조 + DI 등록(`INotifier` 팬아웃 합류) |
| T3 | (본 커밋) | `CLAUDE.md` + `README` + `BACKLOG` + 스펙/PROGRESS 문서 동기화 |

핵심/주의:
- **팬아웃 자동 합류**: 슬라이스 8의 `MailAnalyzeCapability`가 이미 `GetServices(typeof(INotifier))`로 등록된
  모든 채널에 전송하므로, `EmailNotifier`를 `INotifier`로 등록하는 것만으로 Telegram·Discord·Email 트리오가
  완성됐다 — **capability 코드 변경 0**. 각 notifier는 여전히 자기 설정이 없으면 no-op.
- **`IEmailSender` 심**: `EmailNotifier`는 `IEmailSender` + `IOptions<EmailOptions>`에만 의존해 fake sender로
  단위 테스트(설정됨/미설정 skip/첫 줄 공백 시 기본 제목 3가지 케이스). 실제 SMTP 전송(`MailKitEmailSender`)은
  `ImapMailSource`와 동일 정책으로 통합 전용·단위 미테스트, MailKit/MimeKit 타입을 클래스 밖으로 노출하지 않음.
- **로깅**: `EmailNotifier`는 typed `HttpClient`가 아니라 `AddSingleton<INotifier, EmailNotifier>()`로 등록 —
  SMTP는 URL에 토큰이 없어 Telegram/Discord와 달리 `RemoveAllLoggers()`가 불필요.
- 이 슬라이스도 슬라이스 8과 같은 사용자 **위임 창** 하에 자율 진행(품질 게이트는 유지).

세부 리뷰 이력·마이너 발견사항은 `.superpowers/sdd/task-*.md`와 `.superpowers/sdd/progress.md`를 참고.

## ✅ 슬라이스 10 완료 (`feat/sentinel-slice10-slack`, main 병합 대기 — PR #10)

**목표**: 알림 채널 추가(P2-2 후속) — **Slack 인커밍 웹훅 채널** 추가. `DiscordNotifier`와 거의 동형인
검증된 패턴으로, 슬라이스 8이 확립한 팬아웃(`GetServices(typeof(INotifier))`)에 자동 합류시켜
`MailAnalyzeCapability`는 **무변경**. 스펙(`cd65763`)이 완전한 코드를 담아 계획 겸용.

**실행 방식이 이전 슬라이스와 다름 — Workflow 오케스트레이션(ultracode)**: 구현 1 에이전트(TDD RED→GREEN,
커밋) → **적대적 검증 3 병렬**(스펙 준수 / 보안 / 정확성) → 문서(검증 클린 시에만 게이트). 검증이 보안
지적을 잡아 문서 단계가 정확히 게이트-오프됐고, 픽스 후 재검증까지 통과시켜 반영했다.

최종 상태: 빌드 0 경고/0 에러, 단위/통합 테스트 **139/139** 통과(134 + Slack 5), E2E 2/2, 워킹 트리 클린.

| 단계 | 커밋 | 내용 |
|---|---|---|
| 구현 | `19472a8` | `SlackOptions` + `SlackNotifier`(인커밍 웹훅, 코드블록 text, `unfurl_links`/`unfurl_media` 억제, 3900 서로게이트-세이프 truncate) + DI 등록(`RemoveAllLoggers` — 웹훅 토큰이 URL 경로에) + 단위 테스트 4건(TDD) |
| 보안 픽스 | `8f26fe0` | 적대적 보안 검증 지적 반영: 신뢰불가 텍스트의 Slack 컨트롤문자(`&`·`<`·`>`) 이스케이프(`&` 먼저) — 코드펜스 탈출 시 `<!channel>` 브로드캐스트 핑·`<url|text>` 피싱 링크 차단. 회귀 테스트 1건 추가(총 5건) |
| 문서 | (본 커밋) | `CLAUDE.md` + `README` + `BACKLOG` + 스펙/PROGRESS 문서 동기화 |

핵심/주의:
- **팬아웃 자동 합류**: `SlackNotifier`를 `INotifier`로 등록하는 것만으로 Telegram·Discord·Email·Slack **4채널**
  완성 — capability 코드 변경 0. 각 notifier는 자기 설정(`Slack:WebhookUrl`)이 없으면 no-op.
- **보안(적대적 검증이 잡은 실제 결함)**: Slack `text`는 mrkdwn을 렌더하고 **코드펜스는 탈출 가능**(제목에 ```가
  들어오면 mrkdwn 컨텍스트로 복귀). Discord는 `allowed_mentions:{parse:[]}`(서버측·내용 무관)로 면역이지만
  Slack엔 등가물이 없어, 이스케이프 없이는 공격자 제어 제목이 채널 브로드캐스트 핑·피싱 링크를 주입할 수 있었다.
  위험 구문은 모두 `<`로 시작 → `&`·`<`·`>` 이스케이프로 내용 무관하게 무력화(Slack 공식 규칙). 잔여(백로그):
  `<>` 없는 맨 URL 자동링크(더 약한 프리미티브, 스푸핑 불가).
- **인코더**: Discord와 달리 기본 `JsonSerializer`(별도 옵션 없음) — 테스트가 raw substring이 아니라 **JSON을
  파싱**해 디코드된 `text`를 검사하므로 백틱 이스케이프가 문제되지 않는다(슬라이스 8 Discord 이슈 회피).
- 이 슬라이스도 사용자 **위임 창** 하에 자율 진행(품질 게이트 유지: Workflow 구현 → 적대적 검증 → 보안 픽스
  → 재검증 → 문서 동기화 후 main 병합).

세부 리뷰 이력은 Workflow 저널(`subagents/workflows/wf_2b10219f-f8b/journal.jsonl`)과
`.superpowers/sdd/progress.md`를 참고.

## ✅ 슬라이스 11 완료 (main 병합됨 — PR #11, 병합 커밋 `c978feb`)

**목표**: 새 capability 모듈(P2-3) — 확장 심(`ICapability`)을 메일과 완전히 다른 도메인(파일시스템)에서
재증명한다. **읽기 전용** 디렉터리 리포트 `files.report`(`Sentinel.Modules.Files`, 메일 모듈과 공유 코드
0): 파일 개수·총 용량, 확장자별 분포, 최대 N개 파일, 최신/최오래 파일. 등록만으로 REST/MCP/대시보드에
자동 노출 — 슬라이스 1이 `mail.analyze`로 준 증명을 독립적으로 재확인한다. 설계 커밋: `2354a67`(스펙이
완전한 코드를 담아 계획 겸용).

**실행 방식은 슬라이스 10과 동일 — Workflow 오케스트레이션(ultracode)**: 구현 1 에이전트(TDD RED→GREEN,
커밋) → **적대적 검증**(스펙 준수·보안·정확성) → 문서(검증 클린 시에만 게이트). 이번에도 검증이 실제
보안 결함(아래)을 잡았고, 픽스 + 회귀 테스트 하드닝 후 재검증까지 통과시켜 반영했다. 사용자 위임 창 하에
자율 진행(품질 게이트는 유지).

최종 상태: 빌드 0 경고/0 에러, 단위/통합 테스트 **163/163** 통과(139 + files 24), E2E 2/2(무영향),
워킹 트리 클린.

| 단계 | 커밋 | 내용 |
|---|---|---|
| 구현 | `5652d82` | `FileEntry`/`IFileSystemSource`/`FileScanResult` + `FileReportAnalyzer`(순수 코어, TDD) |
| 구현 | `8129cde` | `PhysicalFileSystemSource`(System.IO, 읽기전용 메타데이터만) + `FileReportCapability`(id `files.report`) + DI/호스트 배선(`AddFilesModule`) |
| 구현 | `5669e42` | `Report.razor`에 files 리포트 뷰 추가(페이로드 형태 분기 — `totalFiles` 존재 시) |
| 테스트 | `4d20ebd` | 분석기 + capability + physical source + 통합 플로우 테스트 23건 |
| 보안 픽스 | `257bd8d` | 적대적 보안 검증 지적 반영: `FilesModule:Root` 샌드박스의 리파스포인트/정션 이스케이프 거부(어휘 검사만으론 불충분 — 상세는 스펙 §2.2 추가분) |
| 테스트 하드닝 | `4b7f33b` | 권한 불필요한 Windows 정션(`mklink /J`)으로 Root 심링크 이스케이프 방어를 실제 구동하는 회귀 테스트 |
| 문서 | (본 커밋) | `CLAUDE.md` + `README` + `BACKLOG` + 스펙/PROGRESS 문서 동기화 |

핵심/주의:
- **확장 심 재증명**: `Sentinel.Modules.Files`는 `Sentinel.Abstractions`에만 의존(모듈 격리 규칙 유지),
  `mail.analyze`와 코드 공유 0. `AddFilesModule`을 `AddSentinelPlatform`에 추가하고 `Sentinel.slnx`/
  `Sentinel.Host.csproj`/`tests/Sentinel.Tests.csproj`에 프로젝트 참조만 더한 것으로 REST
  (`/api/capabilities/files.report/run`)·MCP·대시보드 카드에 자동 노출 — 슬라이스 1의 증명이 두 번째
  도메인에서도 성립함을 확인했다.
- **읽기 전용 불변식**: 디렉터리 열거 + `FileInfo` 메타데이터(Name/Extension/Length/LastWriteTimeUtc)만
  읽는다 — 파일 **내용**은 절대 읽지 않고, 쓰기/삭제/이동 API를 전혀 사용하지 않는다.
- **보안(적대적 검증이 잡은 실제 결함)**: 옵트인 `FilesModule:Root` 샌드박스의 원래 구현은 `Path.GetFullPath`
  어휘 정규화 + 접두사 검사 1계층뿐이었다 — 이는 `..` 트래버설은 막지만, `Root` 하위에 심어진 정션/심링크가
  `Root` 밖을 가리키는 경우(`mklink /J`는 Windows에서 관리자 권한 불필요)는 막지 못했다(어휘적 검사는
  링크를 실경로로 풀지 않으므로). 적대적 리뷰가 이 우회(최상위·중간 컴포넌트 이스케이프 모두)를 잡았고,
  `ResolvePath`에 2번째 계층 — `Root`부터 대상까지 각 경로 컴포넌트의 리파스포인트 속성 검사 — 를 추가해
  닫았다. RED-without-fix / GREEN-with-fix로 검증(권한 불필요한 실제 Windows 정션 생성).
  자세한 근거는 스펙 §2.2 "구현 후 추가" 절.
- **리포트 뷰어 페이로드 형태 분기**: `IReportStore.GetAsync`가 capabilityId를 노출하지 않으므로, 저장소
  인터페이스를 건드리지 않고 `Report.razor`가 페이로드의 distinctive 키(`total` vs `totalFiles`)로 뷰를
  고른다 — 메일 파싱 경로는 `TryGetProperty` 가드로 회귀 0.
- **알려진 잔여(Minor, 백로그)**: 병적으로 거대한 대부분-빈 하위디렉터리 트리는 스캔이 장시간 실행될 수
  있음 — 취소는 파일 루프에서만 관찰(`MaxFiles`는 파일 수만 제한, 디렉터리 순회는 무제한). 이론적,
  대시보드 요청 스코프 타임아웃(슬라이스 6)으로 부분 완화. BACKLOG.md P5 참고.

세부 검증 이력은 Workflow 저널과 `.superpowers/sdd/progress.md`를 참고.

## ✅ 슬라이스 12 완료 (`feat/sentinel-slice12-report-link`, main 병합 대기 — PR 예정)

**목표**: 알림 다이제스트에 **대시보드 리포트 링크** 한 줄 추가(P2-6) — `MailModule:DashboardBaseUrl` 설정 시
`🔗 리포트: {baseUrl}/report/{reportId}`로 수신자가 상세 리포트로 바로 이동. 미설정 시 링크 생략(기존 불변).
설계 커밋: `597ea91` 이전(스펙 `docs/.../slice12-report-link-design.md`).

작고 저위험한 슬라이스 — 인라인 구현 + 적대적 리뷰 1회(APPROVED). 최종 상태: 빌드 0/0, 단위/통합 **167/167**
(163 + 다이제스트 4), E2E 2/2, 워킹 트리 클린.

| 커밋 | 내용 |
|---|---|
| `ca78328` | `MailModuleOptions.DashboardBaseUrl`(비밀 아님) + `MailDigest.Format` 선택 `reportUrl` 인자 + `MailAnalyzeCapability` URL 배선(`TrimEnd('/')`로 이중슬래시 방지) + 단위/통합 테스트 |
| `597ea91` | 리뷰 지적(트림 경로 무커버) 반영: 팩토리 base에 끝 슬래시 → 정확한 단일-슬래시 URL 어서션(회귀 가드) |
| (본 커밋) | `CLAUDE.md`+`README`+`appsettings`+`BACKLOG`+스펙/PROGRESS 문서 동기화 |

핵심/주의:
- **보안**: URL 두 조각(admin 설정 base + 시스템 생성 `reportId`) 모두 신뢰 입력 → 신뢰 불가 데이터 없음.
  다이제스트는 여전히 플레인 텍스트(각 채널 마크업 무력화와 충돌 없음). 링크는 마지막 줄이라 Discord 2000자·
  Slack 3900자 상한에서 가장 먼저 잘릴 수 있음(기존 truncation, 이 슬라이스가 도입한 것 아님).
- 위임 창 하에 자율 진행(품질 게이트: 구현 → 적대적 리뷰 → 문서 → 병합).

## ✅ 슬라이스 13 완료 (`feat/sentinel-slice13-llm-classification`, main 병합 대기 — PR 예정)

**목표**: LLM 기반 메일 분류(P2-4) — 규칙 기반 분류(`KeywordAnalysis`)를 **LLM으로 보강**(대체 아님).
옵트인 `ILlmClassifier` 심으로 `mail.analyze`가 이번 실행 제목을 후보 카테고리로 분류해 리포트에
`aiCategories`를 규칙 기반 `categories`와 **나란히** 추가한다. 미설정 시 기존 동작 불변. 알림/발신자
이력과 같은 **옵트인 심 + best-effort** 패턴. 설계 커밋: `327610c`(설계서).

**실행 방식은 슬라이스 10~12와 동일 — Workflow 오케스트레이션 + 적대적 검증**: 구현(TDD) → 적대적
검증(스펙 준수·보안·정확성) → 문서(검증 클린 시에만 게이트). 사용자 **위임 창** 하에 자율 진행(품질
게이트 유지). 실 Anthropic API 키 설정은 사용자 몫(페이크 테스트 + 문서화로 대체).

최종 상태: 빌드 0 경고/0 에러, 단위/통합 테스트 **184/184** 통과(167 + LLM 17: 신규 12 + 하드닝 5), E2E 2/2(무영향),
워킹 트리 클린.

| 커밋 | 내용 |
|---|---|
| `ad42a15` | `ILlmClassifier` 옵트인 LLM 분류 심(`Sentinel.Abstractions`, `INotifier`/`ISenderHistoryStore`와 나란히) |
| `7713f0c` | `Sentinel.Modules.Llm` — `LlmOptions` + `AnthropicClassifier`(Anthropic Messages API, typed `HttpClient`, 키 미설정 no-op, 출력 후보셋 검증) + `AddLlmModule` |
| `390937e` | `MailAnalyzeCapability` best-effort `aiCategories`(`ctx.Services`에서 `ILlmClassifier` 해석, 실패 시 생략·잡 성공) + 호스트 배선(`AddLlmModule`) + `Report.razor` AI 분류 뷰 |
| `1cada28` | `AnthropicClassifier` + `MailAnalyzeCapability` aiCategories 테스트 |
| `b20ee01` | 하드닝(적대적 검증 Minor 반영): 제목 줄바꿈류 전부 정규화(구조 위조 방지)·제목당 200자 상한(토큰 비용)·응답 봉투 방어 파싱(구조 불일치 시 빈 리스트) + 테스트 5건 |
| (문서 커밋) | `CLAUDE.md`+`README`+`BACKLOG`+`appsettings`+스펙/PROGRESS 문서 동기화 |

핵심/주의:
- **옵트인 심**: `Sentinel.Modules.Llm`은 `Sentinel.Abstractions`에만 의존(모듈 격리). mail 모듈은 후보
  카테고리셋을 모른다 — 분류기가 소유. `MailAnalyzeCapability`는 `ctx.Services`에서 해석(미등록/미설정 시 스킵).
- **프롬프트 인젝션 방어 = 출력 검증**: 메일 제목은 공격자 제어 데이터. 시스템 프롬프트로 역할 고정 + 응답
  파싱 후 각 카테고리가 후보 집합 밖이면 `기타`로 매핑, 길이가 제목 수와 다르면 전체 안전 폴백(빈 리스트 →
  `aiCategories` 생략). 인젝션이 성공해도 최악은 오분류(리포트 값)뿐 — 코드 실행/유출 경로 없음.
- **키는 헤더 → `RemoveAllLoggers` 불필요**: Anthropic은 키를 `x-api-key` **헤더**에 싣고 URL엔 없다 →
  기본 `IHttpClientFactory` URL 로깅에 키가 남지 않음(Telegram/Discord/Slack의 URL-토큰 채널과 대조 —
  그쪽은 `RemoveAllLoggers` 필수). `Llm:ApiKey`는 secret(user-secrets), appsettings/repo 금지.
- **best-effort**: LLM 실패(HTTP 오류·파싱 실패·길이 불일치)는 경고 로그 + `aiCategories` 생략, 잡은 성공
  (리포트 이미 저장). `MailAnalyzer`(순수)와 규칙 기반 `categories`는 무변경.

## ✅ 슬라이스 14 완료 (`feat/sentinel-slice14-apexcharts`, main 병합 대기 — PR 예정)

**목표**: 리치 대시보드(백로그 P5 잔류 항목, 실제로는 새 기능이라 P2 성격) — 리포트 상세 페이지
(`/report/{id}`)의 자체 SVG 바 차트(`BarChart.razor`)를 **ApexCharts**(인터랙티브 JS 차트)로 렌더링하는
`ApexBarChart` 컴포넌트로 교체. ApexCharts v3.54.1(MIT)은 **로컬 벤더**(런타임 CDN 없음, 오프라인 동작).
`BarChart.razor`/`ChartScale`은 의존성 없는 SSR 컴포넌트로 **보존**(삭제 아님). 설계 커밋: `23bd3e6`(설계서
+ ApexCharts 벤더 JS).

**실행 방식은 슬라이스 10~13과 동일 — Workflow 오케스트레이션 + 적대적 검증**: 구현(TDD) → 적대적
검증(스펙 준수·보안·정확성) → 문서(검증 클린 시에만 게이트). 이번에도 검증이 실제 **Critical 보안 결함**
(아래)을 잡았고, 픽스 후 재검증까지 통과시켜 반영했다. 사용자 위임 창 하에 자율 진행(품질 게이트 유지).

최종 상태: 빌드 0 경고/0 에러, 단위/통합 테스트 **184/184**(이 슬라이스는 E2E로 커버 — 신규 단위 테스트
없음, `BarChart`/`ChartScale` 기존 테스트는 무변경 유지), E2E **2/2**(Chromium, `.apexcharts-canvas` 가시성
단언 추가로 강화), 워킹 트리 클린.

| 커밋 | 내용 |
|---|---|
| `23bd3e6` | 설계서 + ApexCharts v3.54.1 벤더(MIT, 로컬 오프라인) |
| `982cf15` | `wwwroot/js/sentinel-charts.js` — ApexCharts interop 래퍼(`renderBar`/`dispose`) |
| `bd66b21` | `Components/Shared/ApexBarChart.razor` — Blazor interop 컴포넌트(`IJSRuntime`, `OnAfterRenderAsync`/`DisposeAsync` 가드) |
| `28883d5` | `App.razor` 스크립트 로드(`blazor.web.js` 뒤) + `Report.razor` `@rendermode InteractiveServer` + `<BarChart>` → `<ApexBarChart>` 교체 |
| `8a9ebf5` | E2E 강화 — `[data-testid='chart-TopSenders'] svg` **및** `.apexcharts-canvas` 가시성 단언(실제 ApexCharts 렌더 엔드투엔드 가드) |
| `e13f8c0` | **보안 픽스**: 적대적 검증이 실측 확인한 Critical XSS(아래) 반영 — ApexCharts 툴팁 비활성화(`tooltip.enabled=false`) |
| (문서 커밋) | `CLAUDE.md`+`README`+`BACKLOG`+스펙/PROGRESS 문서 동기화 |

핵심/주의:
- **로컬 벤더 + interop**: `wwwroot/js/apexcharts.min.js`(v3.54.1, MIT) + `wwwroot/js/sentinel-charts.js`
  (얇은 래퍼)를 `App.razor`가 `blazor.web.js` 뒤에 로드 — 런타임 외부 의존/공급망 리스크 0, 오프라인 동작.
  새 NuGet 래퍼(Blazor-ApexCharts 등)는 쓰지 않음(.NET 10 호환 리스크 회피).
- **`InteractiveServer` 필수**: JS interop은 정적 SSR에서 실행되지 않으므로 `Report.razor`에
  `@rendermode InteractiveServer`를 추가(`Jobs.razor`와 동일 패턴). `ApexBarChart.OnAfterRenderAsync`가
  회로 연결 후에만 `sentinelCharts.renderBar`를 호출.
- **보안(적대적 검증이 잡은 실제 Critical 결함)**: 원 설계는 "라벨을 데이터로만 전달하면 ApexCharts가 SVG
  텍스트로 렌더해 HTML sink가 없다"고 가정했다 — **축 라벨에는 맞았지만 툴팁 경로를 놓쳤다**. 적대적
  보안 검증이 Chromium에서 실측 확인: ApexCharts는 **툴팁 타이틀을 passthrough formatter로 `innerHTML`에
  쓴다** — 메일 발신자 `Address`/`Domain`(`From` 헤더, 공격자 제어) 라벨이 `/report/{id}`에서 호버 시
  `<img src=x onerror=...>`를 실행하는 **Critical 저장형/DOM XSS**였다. **수정**(`e13f8c0`):
  `tooltip.enabled=false`로 툴팁을 통째로 비활성화해 유일한 `innerHTML` sink를 제거 — 축 라벨은 여전히
  안전한 SVG 텍스트(`textContent`), 값은 on-bar `dataLabels`로 계속 표시. 재검증이 수정 후 어떤
  `innerHTML` sink에도 라벨이 도달하지 않음을 확인. **툴팁을 라벨 sink 이스케이프 없이 재활성화하지
  말 것** — `CLAUDE.md` Gotchas + 스펙 §2.2에 정정 기록.
- **`BarChart` 보존**: 의존성 없는 SSR SVG 차트(`BarChart.razor` + `ChartScale`)와 그 기존 단위 테스트는
  삭제하지 않고 그대로 유지 — `Report.razor`만 `ApexBarChart`로 교체.
- **E2E가 실제 통합 가드**: `ApexBarChart`는 JS interop이라 bUnit 없이 단위 테스트가 부적합해 E2E로만
  커버(프로젝트 관례). 강화된 `.apexcharts-canvas` 가시성 단언이 interop·벤더 JS 로드·실제 렌더 전 구간을
  검증(Chromium에서 2/2 그린 확인).

세부 검증 이력(툴팁 XSS 발견 경위 포함)은 Workflow 저널과 `.superpowers/sdd/progress.md`를 참고.

---

## 슬라이스 15 — 동적 플러그인 로딩 (완료, P2-5)

**브랜치**: `feat/sentinel-slice15-dynamic-plugins` · **설계**:
[specs/2026-07-12-sentinel-slice15-dynamic-plugins-design.md](specs/2026-07-12-sentinel-slice15-dynamic-plugins-design.md)

확장 심의 **아키텍처적 완성**: `plugins/` 폴더의 외부 `*.dll`을 `AssemblyLoadContext`로 로드해
`ICapability`를 반사로 발견·등록 → 재컴파일 없이 REST/MCP/대시보드에 자동 노출. 옵트인·fail-soft·운영자 신뢰.

- **`PluginLoadContext`**(비-collectible ALC): `AssemblyDependencyResolver`로 플러그인 자기 폴더 의존성을
  해석하되 **공유 계약 `Sentinel.Abstractions`는 `Load`에서 null 반환** → 기본 ALC가 host 사본 제공 →
  플러그인의 `ICapability`가 host의 `ICapability`와 **동일 타입**(타입 동일성). 플러그인이 Abstractions를
  동봉해도 무시.
- **`PluginLoader`** 2분할: `LoadFromDirectory`(파일별 fail-soft, 디렉터리 없으면 빈 리스트) +
  `DiscoverCapabilities`(순수 반사 로직, `Activator.CreateInstance` 파라미터리스, 타입별 fail-soft,
  `ReflectionTypeLoadException` 처리) — DLL 없이 단위 테스트 가능.
- **`CapabilityRegistry`** 중복 id: throw → **skip+warn(first-wins)**, 옵셔널 `ILogger` 주입. built-in이
  플러그인보다 먼저 합쳐지므로 플러그인이 built-in id를 가로챌 수 없음.
- **지연 로드(설계 대비 편차)**: `AddPlugins`는 등록 시점에 즉시 로드하지 않고 `PluginCapabilities` 팩토리를
  등록해 **resolution 시점**(호스트 빌드 후)에 config를 읽어 로드한다 — `WebApplicationFactory`가 주입한
  인메모리 `Plugins:Directory`는 `Program.cs`의 동기 `AddSentinelPlatform(config)` 시점엔 아직 미적용이라
  즉시 읽으면 놓치기 때문(스케줄 바인딩과 동일 패턴). 레지스트리 DI 팩토리가 built-in `ICapability`(먼저) +
  `PluginCapabilities.Items`(뒤)를 합쳐 first-wins 유지.
- **신뢰 모델**: 전체 신뢰·샌드박스 없음(VS Code 확장 모델). "신뢰하는 플러그인만 설치"를 README·CLAUDE.md에 명시.
- **테스트(+10, 총 194)**: `PluginLoaderDiscoverTests`(인메모리 발견/스킵/fail-soft),
  `PluginLoaderDirectoryTests`(미존재·빈·가비지 DLL), `PluginLoaderRoslynTests`(Roslyn으로 실 DLL 컴파일 →
  ALC 공유 계약 타입 동일성 실증; 비-collectible ALC가 DLL을 잠그므로 임시 폴더 정리는 best-effort),
  `CapabilityRegistryTests.Duplicate_ids_skip_first_wins`(교체), 통합 `PluginFlowTests`(인메모리
  `Plugins:Directory` 주입 → `GET /api/capabilities`에 `plugin.hello` 노출). `Microsoft.CodeAnalysis.CSharp`
  5.0.0을 CPM에 추가.
- **적대적 검증 후속(2건)**: (1) 정확성 리뷰가 공유-계약 테스트가 가드를 실제로 구동하지 않음을 실측 발견
  (Roslyn 플러그인엔 deps.json이 없어 resolver가 항상 null) → 플러그인 폴더에 자기 `Sentinel.Abstractions.dll`
  사본 + deps.json을 심는 테스트 추가(`Shared_guard_wins_...`), 가드 제거 시 RED / 있으면 GREEN 실증(`fab09c1`).
  (2) 보안 리뷰(APPROVED)가 `LoadFromDirectory`의 `EnumerateFiles`가 try 밖이라 열거 실패(ACL/TOCTOU)가
  호스트를 죽일 수 있음(Minor) → try 안에서 materialize하는 fail-soft 수정(`56e302d`).

## 슬라이스 16 — CLI 클라이언트 (완료, P2-1)

**브랜치**: `feat/sentinel-slice16-cli-client` · **설계**:
[specs/2026-07-12-sentinel-slice16-cli-client-design.md](specs/2026-07-12-sentinel-slice16-cli-client-design.md)

**네 번째 클라이언트 표면**: Host를 REST로 구동하는 독립 콘솔 앱 `sentinel-cli`. P2-1("Host를 구동하는
클라이언트")을 **완전히 테스트 가능한** 형태로 충족 — 데스크톱 GUI는 이연.

- **`src/Sentinel.Cli`**(net10.0, `OutputType=Exe`, 어셈블리 `sentinel-cli`): Sentinel 프로젝트 **무참조** —
  응답은 익명 JSON이라 자체 경량 DTO로 파싱. slnx에 추가, `tests/Sentinel.Tests`가 이 프로젝트를 참조.
- **`SentinelClient : ISentinelClient`**(`HttpClient` 래퍼): `ListCapabilitiesAsync` /
  `RunAsync(id, JsonElement)` / `GetReportJsonAsync`. camelCase 키 파싱(`id`/`name`/`description`,
  `jobRunId`/`status`/`reportId`/`error`), 404 → `null` / `RunResult("NotFound", …)`. 리포트는 원문 그대로.
- **`CliArgs.Parse`**(순수·손파싱, 신규 의존 **없음** — `System.CommandLine` 등 미사용): 명령
  `list`/`run`/`report`/`help`, `--host`(env `SENTINEL_HOST`, 기본 `localhost:5034`, 끝 슬래시 보장),
  `--api-key`(env `SENTINEL_API_KEY`), run `--input`/`--input-file`/`--report`; 알 수 없는 명령·누락 인자 →
  `Error`.
- **`Program`**: 파싱 → `Error`면 stderr 사용법 + exit 2 → `HttpClient{BaseAddress}` (+ ApiKey면 Bearer) →
  디스패치 → 종료코드 0(성공)/1(런타임 실패: run≠Succeeded·리포트 404·네트워크/HTTP 오류)/2(사용법). 네트워크
  예외는 사람이 읽을 메시지로만 — **스택트레이스·비밀 노출 없음**. API 키는 오직 `Authorization: Bearer`
  헤더로만 이동, 어디에도 출력·로깅 안 함.
- **테스트(+21, 총 215)**: `Cli/SentinelClientTests`(fake `HttpMessageHandler`: camelCase 파싱, run 본문
  POST, 404 처리), `Cli/CliArgsTests`(fake env: 명령/플래그/env 우선순위·끝 슬래시·오류·무효 host), 통합
  `Cli/CliClientFlowTests`(실 Host `SentinelWebFactory` 위 `list`→`run`→`report` 엔드투엔드). 빌드 0/0.
- **적대적 검증 후속(에러 위생 Minor 4건, `5fd0bd1`)**: API 키 유출은 없었으나 무처리 예외가 스택트레이스를
  찍을 수 있어 정리 — 무효 `--host` URI는 `CliArgs`에서 검증(exit 2), 2xx 비-JSON 응답은 `JsonException`
  캐치(깨끗한 메시지), input-file은 `UnauthorizedAccessException`도 캐치, HTTP 오류는 `StatusCode` 유무로
  "도달했으나 오류" vs "연결 실패" 구분.

## 슬라이스 17 — 데스크톱 GUI (Avalonia) MVP 완료 (P2-1 후속)

**브랜치**: `feat/sentinel-desktop-gui` · **설계**:
[specs/2026-07-12-sentinel-slice17-desktop-gui-design.md](specs/2026-07-12-sentinel-slice17-desktop-gui-design.md)

**다섯 번째 클라이언트 표면**: 슬라이스 16이 이연했던 데스크톱 GUI를 `Sentinel.Desktop`(Avalonia 11.3)으로
구현 — capability 목록·스키마 기반 입력 폼·실행·리포트·잡 현황을 그래픽으로 제공한다. `Sentinel.Cli`가
확립한 `SentinelClient` REST 코어를 재사용(공유)하는 것이 이 슬라이스의 핵심 아키텍처 결정이다.

빌드 진행 순서(커밋 순): `Sentinel.Client` 추출 → Avalonia 빌드 가능성 확인 → 테스트 가능한
`Sentinel.Desktop.Core`(ViewModel+SchemaForm) → Avalonia 뷰 → 불리언 기본값 버그 수정. Workflow
오케스트레이션(구현 TDD → 적대적 검증[스펙·보안·정확성] 병렬 → 문서)으로 진행했다.

최종 상태: 빌드 0 경고/0 에러(Avalonia XAML 포함), 단위/통합 테스트 **227/227**(215 + 데스크톱 12), E2E
2/2(무영향 — `Sentinel.E2E`는 이 슬라이스에서 변경하지 않음), 워킹 트리 클린.

| 커밋 | 내용 |
|---|---|
| `982961a` | `Sentinel.Client` 추출 — `SentinelClient`/`ISentinelClient`/DTO를 `Sentinel.Cli`에서 신규 공유 라이브러리로 이동, CLI는 참조만 조정(회귀 없음) |
| `c4d3c24` | `Sentinel.Desktop` Avalonia 앱 스켈레톤(빌드 0/0 on .NET 10) + `Tmds.DBus.Protocol` 감사 억제(SQLite 억제와 동일 사유·형식) |
| `0ad2322` | `Sentinel.Client`의 `CapabilityInfo`에 `InputSchema` 추가 — 스키마 기반 폼을 구동하는 데 필요 |
| `6c227c3` | `Sentinel.Desktop.Core` 테스트 가능한 MVVM 코어 — `ViewModelBase`, `RelayCommand`/`AsyncRelayCommand`(순수 손구현, 신규 MVVM 패키지 없음), `SchemaForm`(`Build`/`ToJson` 순수 함수) |
| `b9f3182` | Avalonia `MainWindow` 레이아웃 + 앱 배선(`App.axaml.cs`가 `SENTINEL_HOST`/`SENTINEL_API_KEY` env var로 `HttpClient`+`MainViewModel` 구성) |
| `9c39cab` | `SchemaForm`(양방향) + `MainViewModel`(load/select/run/error, fake `ISentinelClient`) 단위 테스트 12건 |
| `699941f` | **버그 수정**: `SchemaForm.ToJson`이 미조작 불리언 필드도 항상 내보내 서버 기본값을 침묵 무시하던 결함 → `bool?` 3상태로 변경, 미설정 시 생략 |
| (본 커밋) | `CLAUDE.md` + `README` + `BACKLOG` + 스펙/PROGRESS 문서 동기화 |

핵심/주의:
- **REST 코어 공유**: `Sentinel.Client`(신규)를 `Sentinel.Cli`·`Sentinel.Desktop`이 함께 참조 — CLI는
  이 슬라이스에서 로직 변경 없이 참조만 `Sentinel.Client`로 바뀌었다(기존 CLI 테스트 무회귀 통과).
- **GUI 품질 전략**: 로직은 Avalonia 미참조 `Sentinel.Desktop.Core`의 `MainViewModel`/`SchemaForm`에만
  두고 fake `ISentinelClient`로 단위 테스트 — XAML 뷰는 얇은 바인딩만. Avalonia **컴파일드 바인딩**
  (`AvaloniaUseCompiledBindingsByDefault=true`)이 `x:DataType` 오탈자를 빌드 에러로 잡아주므로, 헤드리스
  렌더가 어려운 GUI에서도 "빌드 0/0"이 바인딩 정합성의 실질적 증거가 된다.
- **적대적 검증 결과**: 보안 **APPROVED**(API 키는 Bearer 헤더에만 존재 — UI 바인딩·로그·영속화 없음;
  신뢰 불가 리포트/라벨 데이터는 텍스트 컨트롤에만 표시), 스펙 **APPROVED**, 정확성 리뷰가 실 결함 1건
  발견 → 즉시 수정(`699941f`, 아래).
- **불리언 3상태(`bool?`) 버그와 수정**: `CapabilityDescriptor.InputSchema`는 JSON-Schema `default`를
  담지 않아 GUI가 서버측 실제 기본값을 알 수 없다. 수정 전 `SchemaForm.ToJson`은 체크박스를 항상 값으로
  내보내(미조작 시 `false`), 예를 들어 `files.report`의 `recursive=true` 서버 기본값을 GUI 실행 경로에서
  침묵 무시했다. 수정 후 `SchemaFormField.Bool`은 `bool?`(3상태)이고 `null`(미조작)은 `ToJson`에서
  **생략**돼 서버 기본값이 그대로 적용된다 — 명시적 `true`/`false`만 전송.
- **MVP 경계(설계 대비 축소, §9 참고 — 미구현이지 결함 아님)**: 연결은 `SENTINEL_HOST`/`SENTINEL_API_KEY`
  env var뿐(인앱 설정/host 전환/영속화 없음); 리포트는 pretty-print 원시 JSON(대시보드류 도형 분기
  차트/표 아님); 단일 `MainViewModel`(내비 탭·다중 VM 분할·스키마 없는 capability용 원시 JSON 폴백 없음).
  설계서 §9 "MVP 범위 vs 이후(v1.1)"에 정리.

## 협업 워크플로우 — Grok↔Claude 핑퐁 핸드오프 (PR #28, 머지 `a3ec521`)

제품 슬라이스가 아니라 **개발 프로세스** 추가. Claude(구현)와 Grok(독립 적대검증)이 git 추적
스레드 위에서 왕복(빌드→적대검증→수정/반박→재검증→승인)으로 협업하도록 프로토콜+대칭 스킬을 세웠다.

- **단일 진실원** `docs/superpowers/handoff/PROTOCOL.md`(🎾 배너·7상태 기계·라운드 규칙·반박 규율·트리거);
  두 스킬(`.claude/skills/handoff/`, `.grok/skills/adversarial-review/`)은 이 문서를 링크만(규칙 복제 0, DRY).
- 슬라이스당 스레드 + 🎾 한 줄 배너("차례/상태/라운드/updated_by") + **배너 우선 확인**(공이 내 것 아니면 정지).
- Claude에 **반박 권리**(맹종 아닌 증거 기반 양방향); Grok은 적대검증 역할 유지(역할 안 섞음).
- `GROK_ROLE.md` §8 신설 + §4 연동, `CLAUDE.md` Agent roles 포인터, `handoff/TEMPLATE.md`.
- docs/프로세스 전용(코드 0). 검증: 태스크별 grep 정합성 + 신선 에이전트 드라이런(따라 하기 가능성) +
  opus 최종 전체브랜치 리뷰(1 Important+4 Minor 전부 해소). 서브에이전트 구동(태스크별 구현+리뷰 게이트).
- **사용법:** Claude에 `핸드오프 <슬라이스>` → Grok에 `적대검증` → Claude에 `네 차례` → Grok에 `적대검증`
  → `approve` → 사용자 머지. 각 CLI는 "네 차례"만 넛지하면 배너로 자동 라우팅.

## 다음에 할 일

슬라이스 1~18(제품) 전부 main 병합 완료. 이후 **개발 프로세스**로 Grok↔Claude 핑퐁 핸드오프
협업 루프를 세웠다(위 "협업 워크플로우" 섹션, PR #28). 이제 새 작업은 그 루프
(`핸드오프` → `적대검증` → `네 차례` …)로 진행하며, 열린 제품 백로그는 없다([BACKLOG.md](BACKLOG.md)).

**P1 하드닝 전부 소진**([BACKLOG.md](BACKLOG.md) 참고). **P2 전 항목 소진** — P2-2 알림 채널 4종(슬라이스
8~10), P2-3 `files.report`(슬라이스 11), P2-6 리포트 링크(슬라이스 12), P2-4 LLM 분류(슬라이스 13), 리치
대시보드(슬라이스 14, ApexCharts), P2-5 동적 플러그인 로딩(슬라이스 15), P2-1 CLI 클라이언트(슬라이스 16),
**P2-1 후속 데스크톱 GUI MVP(슬라이스 17) 완료** — 다섯 번째 클라이언트 표면까지 갖춰 P2-1이 완전히
소진됐다.

## 다른 PC에서 재개하는 법

```bash
git clone https://github.com/xzawed/xzawedSentinel.git
cd xzawedSentinel
git checkout main
dotnet build Sentinel.slnx -warnaserror   # 0/0 확인
dotnet test tests/Sentinel.Tests          # 255/255 확인

npx --yes playwright@1.61.0 install chromium   # 최초 1회
dotnet test tests/Sentinel.E2E            # 2/2 확인
```

제품 백로그는 전부 소진됐고 슬라이스 1~18은 모두 main에 병합됐다. 새 작업은 위 "협업 워크플로우"의
Grok↔Claude 핑퐁 핸드오프 루프(`핸드오프` → `적대검증` → `네 차례` …)로 진행한다.
