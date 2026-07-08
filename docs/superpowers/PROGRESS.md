# Sentinel — 진행 현황 & 재개 안내

> 이 문서는 다른 PC에서 clone 후에도 이어서 작업할 수 있도록 저장소에 포함된 진행 기록이다.
> (세션 중 실시간 렛저는 `.superpowers/sdd/progress.md`에 있으나 gitignore 대상이라 push되지 않는다.)

- **저장소**: `xzawed/xzawedSentinel` (GitHub, private)
- **기본 브랜치**: `main` (슬라이스 1 병합 완료)
- **현재 작업 브랜치**: `feat/sentinel-slice2`
- **계획서**: [plans/2026-07-07-sentinel-slice1.md](plans/2026-07-07-sentinel-slice1.md) (26 Task) ·
  [plans/2026-07-08-sentinel-slice2.md](plans/2026-07-08-sentinel-slice2.md) (10 Task)
- **설계서**: [specs/2026-07-07-sentinel-slice1-design.md](specs/2026-07-07-sentinel-slice1-design.md) ·
  [specs/2026-07-08-sentinel-slice2-design.md](specs/2026-07-08-sentinel-slice2-design.md)
- **실행 방식**: `superpowers:subagent-driven-development` (Task마다 구현 서브에이전트 → 리뷰어 → 픽스)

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

## ✅ 슬라이스 2 완료 (`feat/sentinel-slice2`, main 병합 대기)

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

## 다음에 할 일

슬라이스 2의 코드/테스트/문서 작업은 모두 끝났다. 남은 것은 `feat/sentinel-slice2` →
`main` 병합(리뷰/PR)뿐이다 — `superpowers:finishing-a-development-branch`로 진행한다.

이후 슬라이스(참고, 슬라이스 2 설계서 §13): 다른 알림 채널 추가(Discord/이메일 — 동일 `INotifier`
심), 알림에 리포트 링크(대시보드 URL) 포함, REST/MCP 인증, `Sentinel.Desktop`(WPF/WinUI), LLM 기반
메일 분류, 동적 플러그인 로딩(`AssemblyLoadContext`).

## 다른 PC에서 재개하는 법

```bash
git clone https://github.com/xzawed/xzawedSentinel.git
cd xzawedSentinel
git checkout feat/sentinel-slice2
dotnet build Sentinel.slnx -warnaserror   # 0/0 확인
dotnet test tests/Sentinel.Tests          # 63/63 확인

npx --yes playwright@1.61.0 install chromium   # 최초 1회
dotnet test tests/Sentinel.E2E            # 2/2 확인
```

그 후 이 문서를 기준으로 `feat/sentinel-slice2` → `main` 병합 절차부터 진행한다.
