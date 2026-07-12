# Sentinel — 잔여작업 백로그

> 슬라이스 1·2 완료(main 병합) 이후의 향후 작업 목록. 출처: 최종 리뷰 지적사항 + 이연된 마이너 발견 + 설계서 §13/비목표.
> 진행 중이거나 막힌 작업은 없다 — 아래는 전부 백로그다. 우선순위별로 정리.

작성: 2026-07-08 · 최종 갱신: 2026-07-12 (슬라이스 18 데스크톱 v1.1 완료 + P5 잔여 하드닝) · 현재 상태: 빌드 0/0, 단위/통합 255/255, E2E 2/2.

---

## 🔴 P1 — 하드닝 · 보안 (실사용/노출 전 권장)

- ~~**[P1-1] REST(`/api/*`)·MCP(`/mcp`) 인증**~~ — ✅ **슬라이스 4 완료**. 옵트인 API-키(`Auth:ApiKey`) → 설정 시 `/api`·`/mcp`가 `Authorization: Bearer <key>` 요구(`ApiKeyAuthMiddleware`, `FixedTimeEquals` 상수시간), 미설정 시 개방 + 기동 경고. (PR #4)
- ~~**[P1-1b] 대시보드(`/`) 인증**~~ — ✅ **슬라이스 7 완료**. 옵트인 쿠키 로그인 — `Auth:DashboardPassword` 설정 시 `/login` 필요(config-aware DefaultPolicy + `DashboardAuthHandler`), 미설정 시 개방. antiforgery 강제(`[FromForm]`), open-redirect 방지(`IsLocalUrl`), 상수시간 비교. (PR #7)
- ~~**[P1-2] 스케줄별 실패 격리**~~ — ✅ **슬라이스 3 완료**. `ScheduleBuilder`가 bind 시점에 항목별 검증(CapabilityId/Cron/Input JSON)해 무효 항목만 경고 로그 + 스킵(fail-soft), `SchedulerWorker`가 스케줄별 루프를 예외 격리(한 스케줄 실패가 호스트를 죽이지 않음), `CronPlan.IsValid` cron 사전 검증. (PR #3)
- ~~**[P1-3] 발신자 이력 성장 제한**~~ — ✅ **슬라이스 5 완료**. `GetKnownAsync`(전체 로드) → `GetKnownSubsetAsync(candidates)`(이번 실행 후보만 `IN` 쿼리) — 쿼리 비용이 실행 규모로 제한, `newSenders` 의미 불변. (PR #5)
- ~~**[P1-4] JobRun 정렬용 컬럼**~~ — ✅ **슬라이스 5 완료**. `JobRun.CreatedAtTicks`(long = UtcTicks) + `IX_JobRuns_CreatedAtTicks` + 마이그레이션 → `ListRecentAsync`가 `ORDER BY … LIMIT` SQL pushdown(전체 로드 제거). (PR #5)

## 🟡 P2 — 새 기능 슬라이스 (원래 비전 / 설계서 §13)

- ~~**[P2-1] Host를 구동하는 클라이언트**~~ — ✅ **슬라이스 16 완료**(CLI) + **슬라이스 17 완료(데스크톱 GUI MVP)**. 슬라이스 16: `Sentinel.Cli`(`sentinel-cli`) — Host를 REST로 구동하는 독립 콘솔 클라이언트(`list`/`run`/`report`), 테스트 가능한 코어 `SentinelClient`(HttpClient 래퍼 + 경량 DTO) + 순수 손파싱 `CliArgs`. 슬라이스 17: 이연됐던 **데스크톱 GUI**를 `Sentinel.Desktop`(Avalonia 11.3, 다섯 번째 클라이언트 표면)으로 구현 — `SentinelClient`를 `Sentinel.Cli`에서 **`src/Sentinel.Client`로 추출**해 CLI·GUI가 공유(`CapabilityInfo`에 `InputSchema` 추가, `GetJobsAsync` 신설), 테스트 가능한 무-Avalonia 코어 `Sentinel.Desktop.Core`(`MainViewModel`+`SchemaForm`, fake `ISentinelClient`로 단위 테스트)에 얇은 XAML 뷰(컴파일드 바인딩)를 얹었다. **현재(MVP)**: 연결은 `SENTINEL_HOST`/`SENTINEL_API_KEY` 환경변수뿐(인앱 설정/연결 UI·영속화 없음), 리포트는 원시 JSON pretty-print(대시보드류 도형 분기 차트/표 아님). **슬라이스 18(v1.1) 완료**: 인앱 연결 설정 + **host만** 영속화(`%AppData%\Sentinel\settings.json`; 키는 **세션 전용**·`Authorization: Bearer` 헤더로만·`AppSettings`에 키 필드 없음으로 구조적 강제), 리포트 **도형 분기 뷰**(mail/files/raw, `ReportView.Parse` 순수·무예외), 내비 탭(실행/리포트/잡/설정). 적대적 검증이 실 결함 3건 발견+수정(① `ReportView.Parse` top-level `GetInt32`/`GetInt64`가 분수·초과 discriminator에 예외 → `TryGet`으로 raw 강등, ② `JsonFileSettingsStore.Save` fail-soft 비대칭 → 저장 실패가 async-void 커맨드로 앱 크래시, 대칭 수정). 단위 테스트 +20(총 255). 슬라이스 17 적대적 검증도 실 결함 1건(불리언 3상태) 수정. (스키마 없는 capability용 원시 JSON 폴백 입력은 잔류.) (슬라이스 16 = PR #16, 슬라이스 17 = PR #18, 슬라이스 18 = PR 대기)
- ~~**[P2-2] 알림 채널 추가**~~ — ✅ Discord **슬라이스 8**(`DiscordNotifier` + 모든 채널 팬아웃, PR #8), 이메일(SMTP) **슬라이스 9**(`EmailNotifier` + `IEmailSender` 심 + `MailKitEmailSender`, PR #9), Slack **슬라이스 10 완료**(`SlackNotifier` 인커밍 웹훅 + `RemoveAllLoggers` + 신뢰불가 텍스트 컨트롤문자 이스케이프로 펜스 탈출 핑/피싱 차단, 팬아웃 자동 합류·capability 무변경, PR #10). 네 채널(Telegram·Discord·Email·Slack) 완비. 추가 채널은 동일 `INotifier` 심으로 새 클래스만 추가.
- ~~**[P2-3] 새 capability 모듈**~~ — ✅ **슬라이스 11 완료**. `files.report`(`Sentinel.Modules.Files`) — 메일과 코드 공유 0인 파일시스템 도메인에서 확장 심 재증명. 읽기 전용(메타데이터만, 내용/쓰기/삭제 없음), 옵트인 `FilesModule:Root` 샌드박스(어휘 검사 + 리파스포인트/정션 이스케이프 방어 2계층 — 적대적 리뷰가 잡은 실제 우회를 수정), `FilesModule:MaxFiles` DoS 상한, `Report.razor` 페이로드 형태 분기. REST/MCP/대시보드 자동 노출, capability 등록 코드 외 변경 없음. (PR #11)
- ~~**[P2-4] LLM 기반 메일 분류**~~ — ✅ **슬라이스 13 완료**. 옵트인 `ILlmClassifier` 심(`Sentinel.Abstractions`) + `Sentinel.Modules.Llm`(`AnthropicClassifier`, Anthropic Messages API) → `mail.analyze`가 이번 실행 제목을 후보 카테고리로 분류해 리포트에 `aiCategories`를 규칙 기반 `categories`와 **나란히** 추가(대체 아님). best-effort(실패 시 aiCategories 생략, 잡 성공), 프롬프트 인젝션 방어는 출력 검증(후보 밖→기타, 길이 불일치→생략), 키는 `x-api-key` 헤더라 URL 로깅 없음(`RemoveAllLoggers` 불필요), `Llm:ApiKey`는 secret(user-secrets). 실 API 키 설정은 사용자 몫(위임 창). (PR #13)
- ~~**[P2-5] 동적 플러그인 로딩 (`AssemblyLoadContext`)**~~ — ✅ **슬라이스 15 완료**. `plugins/*.dll`을 공유 계약 ALC(`PluginLoadContext` — `Sentinel.Abstractions`는 기본 ALC로 위임해 타입 동일성 유지)로 로드해 플러그인 `ICapability`를 발견·등록 → REST/MCP/대시보드 자동 노출. 운영자 신뢰(전체 신뢰·샌드박스 없음), 옵트인(`plugins/` 없으면 no-op), fail-soft(불량 DLL·열거 실패·중복 id 스킵). `CapabilityRegistry` 중복 id는 throw→skip+warn(first-wins, built-in 우선). 확장 심의 아키텍처적 완성. (PR #15)
- ~~**[P2-6] 알림에 리포트 링크(대시보드 URL) 포함**~~ — ✅ **슬라이스 12 완료**. `MailModule:DashboardBaseUrl` 설정 시 다이제스트 끝에 `🔗 리포트: {baseUrl}/report/{reportId}`(TrimEnd로 이중슬래시 방지) — 네 채널 모두 적용, 미설정 시 링크 생략. reportId는 시스템 생성·base는 admin 설정이라 신뢰 불가 데이터 없음. (PR #12)

## 🟢 P3 — 이연 하드닝 — ✅ 슬라이스 6 완료

- ~~**[P3-1]** per-schedule `TimeZoneInfo`~~ — ✅ `ScheduleConfig.TimeZone`(IANA/Windows id) + `ScheduledJob.TimeZone`, `ScheduleBuilder`가 fail-soft 해석(무효/미지정 → Local + 경고). (PR #6)
- ~~**[P3-2]** `DbMigratorHostedService` 로깅 + 테스트~~ — ✅ 시작/완료 `LogInformation` + `StartAsync` 테스트. (PR #6)
- ~~**[P3-3]** `RunAndWaitAsync` 타임아웃 + `Home.razor` ct~~ — ✅ 컴포넌트 수명 CTS + 2분 링크드 타임아웃, 취소/시간초과 상태 표시. (PR #6)
- ~~**[P3-4]** `ImapMailSource` DisconnectAsync ct~~ — ✅ finally를 `CancellationToken.None`로. (PR #6)

## 🔵 P4 — 테스트 커버리지 — ✅ 슬라이스 6 완료 (7건 전부, 프로덕션 결함 0)

- ~~P4-1~~ throwing `RecordAsync` best-effort · ~~P4-2~~ `MailDigest` Take(10)/(5) 캡 · ~~P4-3~~ 알림 본문 검증 · ~~P4-4~~ `TelegramNotifier` Content-Type · ~~P4-5~~ `MailAnalyzer` 도메인 topN·tie-break·대소문자 · ~~P4-6~~ malformed-input(무결함 확인) · ~~P4-7~~ zero-count 분기 — **전부 완료** (PR #6). (기존 테스트 파일에 10 신규 + 1 assertion 추가, 116/116.)

## ⚪ P5 — 코스메틱 · 폴리시 — 대부분 슬라이스 6 완료

- ~~`TelegramOptions.ChatId` 이중 공백 오타~~ ✅ / ~~`MailDigest` doc 채널 결합~~ ✅(채널 독립) / ~~`Sentinel.Core`/registry XML-doc~~ ✅ / ~~`BarChart` 라벨 겹침(→ `<title>` 툴팁)·`ChartScale` rounding(→ AwayFromZero)~~ ✅ / ~~`SentinelWebFactory.Dispose` 가드·`Home.razor` 미사용 `NavigationManager`~~ ✅ / ~~`Directory.Build.props` 주석~~ ✅. (PR #6)
- ~~**ApexCharts 등 리치 대시보드**~~ — ✅ **슬라이스 14 완료**. 리포트 상세 페이지 바 차트를 자체 SVG(`BarChart.razor`, 계속 보존)에서 **ApexCharts**(v3.54.1, MIT, 로컬 벤더 — 런타임 CDN 없음)로 교체. JS interop용 신규 `ApexBarChart.razor` + `Report.razor`에 `@rendermode InteractiveServer` 추가. 적대적 보안 검증이 ApexCharts 툴팁 타이틀의 `innerHTML` XSS sink(신뢰 불가 발신자 라벨)를 실측 확인 → `tooltip.enabled=false`로 수정(`e13f8c0`), 축 라벨은 안전한 SVG 텍스트로 유지. E2E가 `.apexcharts-canvas` 가시성까지 강화 검증. (PR #14)
- **[won't-do] E2E `TimeoutException`→`PlaywrightException`** — 전제 오류로 반려: Playwright `WaitForFunctionAsync`는 이 경로에서 `System.TimeoutException`을 던지므로 `PlaywrightException`으로 바꾸면 재시도 catch가 유실돼 E2E가 깨진다. 현행 `catch (TimeoutException)`이 정확. (슬라이스 6에서 실측 확인)
- ~~**[남음]** `ScheduleBuilder` unknown-capability 스킵 로그가 빈 `CapabilityId`와 오타를 같은 템플릿으로 남김~~ — ✅ **P5 하드닝(PR #26) 완료**. 빈 id → "missing CapabilityId", 미등록 id → "unknown capability '{id}'"로 분기(+ ListLogger 테스트). (초경미 csproj 정렬/`UseStaticFiles` 배치는 잔류.)
- ~~**[남음] `SlackNotifier` 맨 URL 자동링크 잔여**~~ — ✅ **P5 하드닝(PR #26) 완료**. 백틱마다 ZWSP(U+200B) 삽입으로 신뢰 불가 텍스트가 ```를 연속 못 만들게 해 **코드펜스 탈출 자체를 차단** → 맨 URL이 코드블록 안에 갇혀 자동링크 불가. 적대적 검증(독립 변환 하네스)이 "신뢰 불가 영역에 백틱 2연속 불가"를 확인. (기존 `&<>` 이스케이프는 방어 심층화로 유지.)
- ~~**[남음, Minor] `files.report` 디렉터리 순회 취소 관찰 지점**~~ — ✅ **P5 하드닝(PR #26) 완료**. 수동 스택 순회로 취소를 **디렉터리마다** 관찰(빈 트리도 즉시 취소). 적대적 검증이 이 변경에서 **TOCTOU 회귀**(순회 중 사라지거나 접근 불가한 하위 디렉터리가 열거 루트가 되어 `IgnoreInaccessible` 미보호 → 예외 전파로 잡 실패)를 발견 → 하위 디렉터리 열거를 `catch (DNF/UAE) when (!root)`로 감싸 재귀 열거의 관용성 복원(루트 문제는 전파). (결정론적 mid-scan vanish 테스트는 파일시스템 심 없이는 불가 → 논리 추적 + 기존 회귀 테스트로 검증.)

## 🎨 UI·문서 폴리시 (슬라이스 외 · main 반영 완료)

슬라이스 17 이후의 사용성/문서 개선 — 코드 계약(`data-testid`/`data-cap` 등)·테스트 무변경, E2E 2/2 유지:

- **비개발자 온보딩** — `docs/시작하기.md` 시작 가이드(PR #19), 더블클릭 런처 `Start-Sentinel.bat`/`Start-Desktop.bat`(PR #20, 이후 안내 문구 이중언어(EN/KO)화).
- **대시보드 리디자인** — 모던 미니멀 디자인 시스템(무채색 + teal 액센트, 카드/상태 pill, 라이트/다크)(PR #21) + 상단 바 **색상 테마 4종 + 라이트/다크 토글**(`localStorage` 저장, 첫 페인트 전 적용, 차트색 액센트 연동)(PR #22).
- **문서** — CLAUDE.md 동기화(PR #23), 배치 파일 영문명 + **영/한 README**(README.md 기본 영문 + `README.ko.md` 전체 번역, 상단 언어 전환)(PR #24).

## ⚙️ 운영 — "실제로 매일 돌리기" (코드 아님, 설정)

- `dotnet user-secrets`로 `Imap:Host/Port/User/Password` + `Telegram:BotToken/ChatId` 설정.
- `appsettings`의 `Schedules`에 예시 스케줄(`mail.analyze`, `0 8 * * *`, `notify:true`) 활성화.
- (선택) `MailModule:NotificationTrigger`를 `OnNewSenders`로 — 노이즈 최소화.

---

**요약**: 막힌·진행 중 작업 0건. **P1 하드닝 전부 완료**(P1-1 인증=슬라이스 4, P1-2 스케줄 격리=슬라이스 3, P1-3·1-4 저장소=슬라이스 5, P1-1b 대시보드 인증=슬라이스 7), P3·P4·P5=슬라이스 6, **P2-2 알림 채널 완료**(Discord=슬라이스 8, 이메일=슬라이스 9, Slack=슬라이스 10 → Telegram·Discord·Email·Slack 4채널 완비), **P2-3 새 capability 모듈 완료**(`files.report`=슬라이스 11 → 확장 심을 파일시스템 도메인에서 재증명, 읽기 전용 + Root 샌드박스 2계층 방어), **P2-6 알림 리포트 링크 완료**(슬라이스 12 → `DashboardBaseUrl` 설정 시 다이제스트에 상세 링크), **P2-4 LLM 분류 완료**(슬라이스 13 → 옵트인 `ILlmClassifier` + Anthropic, `aiCategories`를 규칙 기반과 나란히, best-effort), **ApexCharts 리치 대시보드 완료**(슬라이스 14 → 로컬 벤더 인터랙티브 차트, 적대적 검증이 잡은 툴팁 `innerHTML` XSS를 `tooltip.enabled=false`로 수정), **P2-5 동적 플러그인 로딩 완료**(슬라이스 15 → 공유 계약 ALC로 `plugins/*.dll` 로드, 운영자 신뢰·옵트인·fail-soft, 확장 심의 아키텍처적 완성), **P2-1 클라이언트 완료**(슬라이스 16 → `sentinel-cli`가 Host를 REST로 구동, 테스트 가능한 `SentinelClient` 코어; 슬라이스 17 → 이연됐던 데스크톱 GUI를 `SentinelClient`를 공유 라이브러리로 추출한 `Sentinel.Client` 위에 Avalonia MVP로 구현, **다섯 번째 클라이언트 표면** 완성). **P2 전 항목 완전 소진(P2-1 포함).** 초경미 코스메틱 몇 건은 P5에 잔류.
