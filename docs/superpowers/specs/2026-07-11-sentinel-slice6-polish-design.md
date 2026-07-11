# Sentinel — 슬라이스 6 설계 문서 (이연 하드닝 · 테스트 커버리지 · 코스메틱)

- **작성일**: 2026-07-11
- **상태**: 구현 완료 (2026-07-11, PR #6 — 빌드 0/0, 단위/통합 116/116, E2E 2/2)
- **브랜치**: `feat/sentinel-slice6`
- **대상 범위**: 백로그 P3(이연 하드닝 4건) + P4(테스트 커버리지 7건) + P5(코스메틱 다수)를 일괄 정리.
  ApexCharts 리치 대시보드는 **제외**(코스메틱이 아니라 새 기능 → P2 유지).

---

## 1. 개요 (What & Why)

기능 슬라이스가 아니라 **품질 정리 슬라이스**다. 이전 리뷰에서 이연된 소규모 하드닝, 미커버 테스트,
코스메틱 정리를 한데 모아 처리한다. 각 항목은 독립적이고 대부분 기계적이다. 사용자 노출 동작 변화는
최소이며(P3-1 타임존·P3-3 타임아웃은 옵트인/무해), 나머지는 내부 품질.

### 비목표 (Non-goals)
- ApexCharts 등 리치 대시보드(P2 기능).
- 대시보드 인증(P1-1b — 별도).
- 새 capability/채널/데스크톱(P2).

---

## 2. P3 — 이연 하드닝

### P3-1 per-schedule TimeZoneInfo
현재 `SchedulerWorker`가 `TimeZoneInfo.Local` 하드코딩. 스케줄별 타임존을 허용한다(옵트인, 기본 Local).
- `ScheduleConfig`(Host)에 `string? TimeZone` 추가(IANA 또는 Windows id, 예 `"Asia/Seoul"`).
- `ScheduledJob`(Core) 레코드에 `TimeZoneInfo TimeZone` 추가.
- `ScheduleBuilder`가 `TimeZone` 문자열을 `TimeZoneInfo.FindSystemTimeZoneById`로 해석 — 미지정/무효면
  **fail-soft로 `TimeZoneInfo.Local`** 사용(경고 로그, 슬라이스 3 정책 일관). 유효 항목만 그 타임존으로.
- `SchedulerWorker.RunScheduleAsync`가 공유 `tz` 대신 `job.TimeZone` 사용(`ExecuteAsync`의 `tz` 지역변수 제거).

### P3-2 DbMigratorHostedService 로깅 + StartAsync 테스트
현재 조용히 `MigrateAsync`만 호출. 관측성 추가.
- `ILogger<DbMigratorHostedService>` 주입. 적용 전/후 `LogInformation`("Applying pending migrations…" /
  "Database migrations applied."). 예외는 그대로 전파(기동 실패 표면화).
- 테스트: 임시 SQLite로 `StartAsync` 호출 시 예외 없이 완료 + 스키마 생성됨(마이그레이션 적용) 확인.

### P3-3 RunAndWaitAsync 타임아웃 경계 + Home.razor 요청 스코프 ct
`JobService.RunAndWaitAsync`는 이미 전달 `ct`를 존중(`ct.Register(TrySetCanceled)`). 문제는 대시보드
`Home.razor`가 ct 없이(`CancellationToken.None`) 호출 → 잡이 멈추면 영원히 대기, 컴포넌트 폐기 시 누수.
- `Home.razor`: `@implements IDisposable`, 컴포넌트 수명 `CancellationTokenSource _cts` 추가(폐기 시 취소).
  실행마다 링크드 CTS로 타임아웃 경계(`CreateLinkedTokenSource(_cts.Token)` + `CancelAfter(2분)`), 그 토큰을
  `RunAndWaitAsync`에 전달. `OperationCanceledException`은 잡아 `_lastStatus = "취소/시간초과"`로 표시.
- `IJobService`/`RunAndWaitAsync` 시그니처는 그대로(이미 ct 인자 존재). 코어 변경 없음.

### P3-4 ImapMailSource DisconnectAsync를 CancellationToken.None로
`finally`의 `DisconnectAsync(true, ct)`가 취소된 ct면 즉시 throw해 우아한 종료를 건너뛴다.
- `finally { if (client.IsConnected) await client.DisconnectAsync(true, CancellationToken.None); }`로 변경.
  (`using var client`가 dispose는 보장하나, 명시적 graceful disconnect가 취소 시에도 완료되게.)

---

## 3. P4 — 테스트 커버리지 (프로덕션 코드 변경 없음, 테스트만 추가)

- **P4-1** throwing `RecordAsync` best-effort 경로: 던지는 페이크 `ISenderHistoryStore`로 `mail.analyze` 실행 →
  잡은 여전히 Succeeded, 리포트 저장됨(기록 실패가 런을 죽이지 않음).
- **P4-2** `MailDigest` 절단 캡: 신규발신자 12명·상위발신자 7명 리포트 → 다이제스트에 신규 10명·발신자 5명만.
- **P4-3** `CrossRunNotifyTests` 알림 본문 검증: 현재 횟수만 → 전송된 `NotificationMessage.Text`에 "메일 리포트"
  등 핵심 문자열 포함 확인.
- **P4-4** `TelegramNotifier` Content-Type: 페이크 `HttpMessageHandler`로 POST 요청의 `Content-Type`이
  `application/json`인지 확인.
- **P4-5** `MailAnalyzer` 보강: 도메인 topN 절단, ordinal tie-break(동일 count 시 주소 정렬), 대소문자 무시
  그룹핑.
- **P4-6** `MailAnalyzeCapability` malformed-input 방어: `topN`이 문자열/음수 등일 때 기본값 폴백, 크래시 없음.
- **P4-7** zero-count 분기: `EfSenderHistoryStore.RecordAsync` 빈 입력 시 no-op; `SchedulerWorker`
  스케줄 0건 시 즉시 반환(이미 있음 — 명시 테스트).

> 테스트가 프로덕션 결함을 드러내면(예: P4-6이 실제 크래시) 최소 수정으로 고치고 별도 기록. 기본 가정은
> "코드는 정확, 커버리지만 부족".

---

## 4. P5 — 코스메틱 · 폴리시

- `TelegramOptions.ChatId`의 이중 공백 오타(`ChatId  {`) → 단일 공백.
- `MailDigest` 클래스 doc 주석이 "Telegram 평문 다이제스트"로 채널에 결합 → "채널 독립 평문 다이제스트"로.
- `Sentinel.Core`/registry 등 공개 타입 XML-doc `<summary>` 보강(주요 공개 API 몇 곳).
- `BarChart` 긴 라벨-막대 겹침 완화(라벨 truncate 또는 위치 조정), `ChartScale` 반올림 방식 명확화(주석/보정).
- E2E `TimeoutException` catch를 `PlaywrightException`로(업그레이드 견고성) — 해당 catch가 있는 곳.
- `SentinelWebFactory.Dispose(false)` 파일 삭제 가드(이미 `ScheduleBindingFactory`/`AuthFactory`는 `disposing`
  가드 있음 — `SentinelWebFactory`/`MailNotifyFactory`에도 동일 적용), `Home.razor` 미사용 `NavigationManager`
  주입 제거(위 P3-3에서 Home.razor 손대므로 함께), csproj 정렬/개행 정리.
- `Directory.Build.props` NuGetAuditSuppress 주석 문구 명확화.

> P5는 무해한 정리만. 동작 변화 있는 항목은 없음(주입 제거·오타·주석·테스트-팩토리 정리).

---

## 5. 아키텍처 결정 (요약)

- 대부분 국소 변경. 유일하게 계약이 바뀌는 곳은 `ScheduledJob`(record +`TimeZoneInfo`)와 `ScheduleConfig`
  (+`string? TimeZone`) — 둘 다 소유 코드(Core/Host)만 사용. `IJobService`/`ISenderHistoryStore` 등 심은 불변.
- fail-soft 원칙 재사용(P3-1 무효 타임존 → Local + 경고).
- 프로젝트 경계 유지(모듈은 `Sentinel.Abstractions`에만 의존).

## 6. 오류 처리

- P3-1 무효/미지정 타임존 → Local 폴백 + 경고(fail-soft). P3-2 마이그레이션 예외 전파(기동 실패).
  P3-3 타임아웃/취소 → UI에 상태 표시(크래시 없음). P3-4 disconnect는 `CancellationToken.None`로 항상 시도.

## 7. 테스트 전략 (TDD)

- P3-1: `ScheduleBuilder`가 유효 타임존 해석, 무효/미지정 → Local(경고). 단위.
- P3-2: `DbMigratorHostedService.StartAsync`가 임시 DB에 마이그레이션 적용 완료(예외 없음).
- P3-3: (UI 중심 — 기존 E2E가 해피패스 커버) `RunAndWaitAsync`가 취소 토큰에 `OperationCanceledException`
  전파하는지 단위(이미 동작 — 명시 테스트로 고정).
- P3-4: (동작 고정 어려움 — 코드 리뷰로 충분, 필요 시 생략) 최소 변경.
- P4: 위 §3의 7개.
- 회귀: 전체 스위트 + E2E 무영향.

## 8. 범위 (YAGNI)

- **포함**: 위 P3(4)·P4(7)·P5(다수).
- **미포함**: ApexCharts 리치 대시보드, 대시보드 인증, 새 기능(P2).

## 9. 이후 (참고)

- 남은 것: 대시보드 인증(P1-1b), 그리고 P2 방향(데스크톱, Discord/이메일 채널, 새 capability, LLM 분류,
  동적 플러그인 로딩) — 각 P2는 별도 브레인스토밍 필요.
