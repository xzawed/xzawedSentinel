# Sentinel — 잔여작업 백로그

> 슬라이스 1·2 완료(main 병합) 이후의 향후 작업 목록. 출처: 최종 리뷰 지적사항 + 이연된 마이너 발견 + 설계서 §13/비목표.
> 진행 중이거나 막힌 작업은 없다 — 아래는 전부 백로그다. 우선순위별로 정리.

작성: 2026-07-08 · 최종 갱신: 2026-07-11 (슬라이스 5 완료) · 현재 상태: 빌드 0/0, 단위/통합 103/103, E2E 2/2.

---

## 🔴 P1 — 하드닝 · 보안 (실사용/노출 전 권장)

- ~~**[P1-1] REST(`/api/*`)·MCP(`/mcp`) 인증**~~ — ✅ **슬라이스 4 완료**. 옵트인 API-키(`Auth:ApiKey`) → 설정 시 `/api`·`/mcp`가 `Authorization: Bearer <key>` 요구(`ApiKeyAuthMiddleware`, `FixedTimeEquals` 상수시간), 미설정 시 개방 + 기동 경고. (PR #4)
- **[P1-1b] 대시보드(`/`) 인증** — 슬라이스 4는 프로그램적 표면(`/api`·`/mcp`)만 보호. Blazor Server 대시보드는 여전히 미인증(쿠키/로그인 필요) → 실제 비-localhost 노출 전 필수. (슬라이스 4 비목표)
- ~~**[P1-2] 스케줄별 실패 격리**~~ — ✅ **슬라이스 3 완료**. `ScheduleBuilder`가 bind 시점에 항목별 검증(CapabilityId/Cron/Input JSON)해 무효 항목만 경고 로그 + 스킵(fail-soft), `SchedulerWorker`가 스케줄별 루프를 예외 격리(한 스케줄 실패가 호스트를 죽이지 않음), `CronPlan.IsValid` cron 사전 검증. (PR #3)
- ~~**[P1-3] 발신자 이력 성장 제한**~~ — ✅ **슬라이스 5 완료**. `GetKnownAsync`(전체 로드) → `GetKnownSubsetAsync(candidates)`(이번 실행 후보만 `IN` 쿼리) — 쿼리 비용이 실행 규모로 제한, `newSenders` 의미 불변. (PR #5)
- ~~**[P1-4] JobRun 정렬용 컬럼**~~ — ✅ **슬라이스 5 완료**. `JobRun.CreatedAtTicks`(long = UtcTicks) + `IX_JobRuns_CreatedAtTicks` + 마이그레이션 → `ListRecentAsync`가 `ORDER BY … LIMIT` SQL pushdown(전체 로드 제거). (PR #5)

## 🟡 P2 — 새 기능 슬라이스 (원래 비전 / 설계서 §13)

- **[P2-1] `Sentinel.Desktop` (WPF/WinUI)** — 로컬 파일 제어 데스크톱 클라이언트, Host를 REST/MCP로 호출. (원래 슬라이스-2 비전)
- **[P2-2] 알림 채널 추가 (Discord/이메일)** — 동일 `INotifier` 심 재사용, 새 모듈만 추가.
- **[P2-3] 새 capability 모듈** — 확장 심 재증명(파일 정리/감시, 웹·RSS 요약, 캘린더 등).
- **[P2-4] LLM 기반 메일 분류** — 규칙 기반 → LLM 보강/대체.
- **[P2-5] 동적 플러그인 로딩 (`AssemblyLoadContext`)** — 슬라이스 1 설계 B안. `plugins/*.dll` 스캔(계약 불변으로 전환 가능하게 설계됨).
- **[P2-6] 알림에 리포트 링크(대시보드 URL) 포함** — Telegram 다이제스트 → 상세 리포트로 이동.

## 🟢 P3 — 이연 하드닝 (소규모)

- **[P3-1]** per-schedule `TimeZoneInfo` (현재 `SchedulerWorker`가 `TimeZoneInfo.Local` 하드코딩). (슬라이스 1)
- **[P3-2]** `DbMigratorHostedService` 시작/완료 로깅 + `StartAsync` 테스트. (슬라이스 1)
- **[P3-3]** `RunAndWaitAsync` 타임아웃 경계 + `Home.razor`에서 요청 스코프 `ct` 전달. (슬라이스 1)
- **[P3-4]** `ImapMailSource` finally의 `DisconnectAsync`를 `CancellationToken.None`로. (슬라이스 1)

## 🔵 P4 — 테스트 커버리지 (이연 마이너)

- **[P4-1]** throwing `RecordAsync` best-effort 경로 테스트(코드는 정확, 미커버). (슬라이스 2 T4.2)
- **[P4-2]** `MailDigest` Take(10)/Take(5) 절단 캡 테스트. (슬라이스 2 T4.1)
- **[P4-3]** `CrossRunNotifyTests`에 알림 본문 검증 추가(현재 횟수만). (슬라이스 2 T6.1)
- **[P4-4]** `TelegramNotifier` Content-Type 헤더 검증. (슬라이스 2 T3.1)
- **[P4-5]** `MailAnalyzer` 테스트 보강(도메인 topN·ordinal tie-break·대소문자 무시). (슬라이스 1 T4.3)
- **[P4-6]** `MailAnalyzeCapability` malformed-input 방어 경로 테스트. (슬라이스 1 T4.5)
- **[P4-7]** `EfSenderHistoryStore`/`SchedulerWorker` zero-count 분기 테스트. (슬라이스 2 T2.1)

## ⚪ P5 — 코스메틱 · 폴리시

- `TelegramOptions.cs`의 `ChatId` 접근자 앞 이중 공백 오타.
- `MailDigest` 문서 주석이 포맷터를 "Telegram"에 이름으로 결합(채널 독립인데).
- `Sentinel.Core`/registry XML-doc 요약 주석 부재.
- `BarChart` 긴 라벨-막대 겹침, `ChartScale` banker's rounding.
- ApexCharts 등 리치 대시보드(현재 자체 SVG).
- E2E `TimeoutException` catch를 `PlaywrightException`로(업그레이드 견고성).
- `SentinelWebFactory.Dispose(false)` 파일 삭제 가드, csproj 정렬/개행, `Home.razor` 미사용 `NavigationManager`, `UseStaticFiles` 배치.
- `Directory.Build.props` NuGetAuditSuppress 주석 문구.
- `ScheduleBuilder` unknown-capability 스킵 로그가 빈 `CapabilityId`와 오타를 같은 템플릿(`unknown capability '{Cap}'`)으로 남김 — 빈 값은 `''`로 구분은 되나 "누락 vs 오타" 뉘앙스는 미노출(코스메틱). (슬라이스 3 최종 리뷰)

## ⚙️ 운영 — "실제로 매일 돌리기" (코드 아님, 설정)

- `dotnet user-secrets`로 `Imap:Host/Port/User/Password` + `Telegram:BotToken/ChatId` 설정.
- `appsettings`의 `Schedules`에 예시 스케줄(`mail.analyze`, `0 8 * * *`, `notify:true`) 활성화.
- (선택) `MailModule:NotificationTrigger`를 `OnNewSenders`로 — 노이즈 최소화.

---

**요약**: 막힌·진행 중 작업 0건. P1-2(스케줄 실패 격리)=슬라이스 3, P1-1(REST/MCP 인증)=슬라이스 4, P1-3·P1-4(이력/정렬 하드닝)=슬라이스 5 완료 — P1 하드닝 대부분 소진. 남은 P1은 대시보드 인증(P1-1b, 실제 외부 노출 전 필수)뿐. 다음 슬라이스 후보는 **이연 하드닝·테스트·코스메틱(P3·P4·P5) 일괄**, 이후 큰 방향은 P2(데스크톱/채널/새 기능).
