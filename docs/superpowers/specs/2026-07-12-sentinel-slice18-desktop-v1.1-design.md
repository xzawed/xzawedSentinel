# Sentinel 슬라이스 18 — 데스크톱 GUI v1.1 설계

> 슬라이스 17(데스크톱 MVP, PR #18)에서 v1.1로 이연했던 세 항목을 구현한다:
> 인앱 연결 설정 + 영속화, 리포트 도형(shape) 뷰, 내비 탭. + 스키마 없는 capability용 원시 JSON 입력 폴백.
> 작성: 2026-07-12.

## 1. 목표와 비목표

**목표**
- **인앱 연결 설정 + 영속화** — 환경변수 전용에서 벗어나 앱 안에서 host URL을 바꾸고 저장(재시작 복원)한다.
- **리포트 도형 뷰** — 원시 JSON pretty-print 대신 페이로드 형태에 따라 mail/files 뷰로 분기(대시보드 `Report.razor`와 동일 규칙), 알 수 없는 형태는 원시 JSON 폴백.
- **내비 탭** — `실행 | 리포트 | 잡 | 설정` 탭 구조.
- (선택) 스키마 없는 capability(빈 properties)용 **원시 JSON 입력** 폴백.

**비목표**
- 리포트 차트를 대시보드의 ApexCharts처럼 인터랙티브 JS 차트로 렌더(그건 Blazor/JS 전용). 데스크톱은 **네이티브 표 + 단순 막대**로 표현한다.
- 다중 host 프로파일 관리, 자동 폴링/실시간 갱신.

## 2. 핵심 보안 결정 — API 키는 영속화하지 않는다

사용자 보안 규칙("API 키는 절대 영속화·로깅·UI 바인딩 금지")이 백로그의 "키 영속화"보다 우선한다.
- **host URL만** 디스크에 저장한다(비밀 아님).
- **API 키는 세션 전용** — 앱 내 마스킹 입력(메모리 전용), 디스크 미저장, 로그 미출력. 초기값은 `SENTINEL_API_KEY` 환경변수(있으면). 재시작 시 재입력 필요.
- **구조적 강제:** 영속화 모델 `AppSettings`에 **키 필드를 두지 않는다** → 실수로도 키를 저장할 수 없다. 키는 오직 `SentinelClientFactory(host, apiKey)`를 통해 `HttpClient`의 `Bearer` 헤더로만 흐른다(슬라이스 16/17과 동일 규약).

## 3. 아키텍처

기존 원칙 유지: **모든 로직은 `Sentinel.Desktop.Core`(무-Avalonia)** 에 두고 fake로 단위 테스트, `Sentinel.Desktop`은 얇은 XAML(컴파일드 바인딩)만.

### 3.1 `Sentinel.Desktop.Core` 신규/변경

- **`AppSettings`** (record) — `{ string Host }` (기본 `http://localhost:5034`). **키 필드 없음(의도적).**
- **`ISettingsStore`** — `AppSettings Load()` / `void Save(AppSettings settings)`.
- **`JsonFileSettingsStore(string path)`** — `%AppData%\Sentinel\settings.json`에 host를 JSON으로 저장/복원. 파일 없음/파싱 실패 → 기본값(fail-soft). 경로는 생성자 주입 → 임시 파일로 왕복 단위 테스트.
- **`SentinelClientFactory`** (delegate) — `ISentinelClient Create(string host, string? apiKey)`. Avalonia 앱이 실제 구현(HttpClient + BaseAddress + 선택적 Bearer) 제공, 테스트는 fake 반환.
- **`ReportView` (순수 파서)** — `static ReportView Parse(string? json)`:
  - `total`(숫자) 존재 → **`MailReportView`**: `Total`, `TopSenders`/`TopDomains`/`Categories`/`AiCategories`(각 `IReadOnlyList<ReportRow(Label, Count)>`).
  - `totalFiles`(숫자) 존재 → **`FilesReportView`**: `TotalFiles`, `TotalSizeBytes`(+`HumanSize`), `ByExtension`(`IReadOnlyList<ExtRow>`), `LargestFiles`(`IReadOnlyList<FileRow>`), `Newest`/`Oldest`, `Truncated`.
  - 그 외/`null`/파싱 실패 → **`RawReportView`**: `Json`(pretty). 
  - 셋은 공통 기반 `abstract record ReportView`. 형태 판정은 `Report.razor`와 동일(casing 계약 동일: 최상위 camelCase, 중첩 PascalCase).
- **`MainViewModel`** 확장:
  - 상태: `Host`(get/set), `ApiKey`(get/set, 세션 전용), `ConnectStatus`, `SelectedTabIndex`, `CurrentReport`(`ReportView?`), 기존(Capabilities/FormFields/Jobs/…).
  - 커맨드: `ConnectCommand` → `ConnectAsync()`: `_client = _factory(Host, ApiKey)`; `_settings.Save(new AppSettings(Host))`(**host만**); `await LoadAsync()`; 상태 반영. `RunAsync`는 리포트 수신 후 `CurrentReport = ReportView.Parse(json)` + 탭을 리포트로 전환.
  - 생성자: `MainViewModel(SentinelClientFactory factory, ISettingsStore settings, string? initialApiKey)`. 초기 `Host = settings.Load().Host`, `ApiKey = initialApiKey`, `_client = factory(Host, ApiKey)`.

### 3.2 `Sentinel.Desktop` (Avalonia) 변경

- `App.axaml.cs` — `SENTINEL_HOST`/`SENTINEL_API_KEY` 환경변수를 읽어: (1) 설정 파일이 없고 env host가 있으면 1회 시드 저장, (2) 실제 `SentinelClientFactory`(HttpClient+Bearer) + `JsonFileSettingsStore`(%AppData%) + `initialApiKey`(env)로 `MainViewModel` 구성.
- `MainWindow.axaml` — `TabControl` 4탭:
  - **실행** — 기존 기능 목록 + 스키마 폼 + 실행(스키마 없으면 원시 JSON 입력 폴백).
  - **리포트** — `ContentControl {Binding CurrentReport}` + 타입별 `DataTemplate`(Mail/Files/Raw)로 표·막대 렌더.
  - **잡** — 기존 잡 표.
  - **설정** — host 입력(TextBox) + API 키 입력(`PasswordChar` 마스킹) + `연결` 버튼 + 상태. "API 키는 저장되지 않습니다" 안내.
- 컴파일드 바인딩 유지(모든 `x:DataType`), 단순 막대는 네이티브(예: `ProgressBar`/`Rectangle` width 비례).

## 4. 테스트 (Sentinel.Desktop.Core, fake 기반)

- `ReportViewTests` — mail 형태→`MailReportView`(총계/발신자 파싱), files 형태→`FilesReportView`(파일수/확장자/최대), 알 수 없는 형태/`null`/깨진 JSON→`RawReportView`, casing 계약(PascalCase 중첩) 준수.
- `JsonFileSettingsStoreTests` — 임시 파일 왕복(Save→Load), 파일 없음→기본값, 깨진 파일→기본값(fail-soft), **저장 파일에 키가 존재하지 않음(보안 회귀 가드)**.
- `MainViewModelTests`(확장) — `ConnectAsync`가 factory로 클라이언트 재구성 + `Save`를 **host만**으로 호출(키 미저장) + `LoadAsync` 재호출; 실행 후 `CurrentReport`가 올바른 뷰 타입; 연결 실패 시 `ErrorMessage`.

## 5. 검증

- `dotnet build Sentinel.slnx -warnaserror` 0/0 (컴파일드 바인딩이 XAML 바인딩을 컴파일 타임 검증).
- `dotnet test tests/Sentinel.Tests` 그린(신규 데스크톱 테스트 포함), E2E 2/2 불변(데스크톱은 E2E 대상 아님).
- 적대적 검증 패스: (a) 키가 어떤 경로로도 디스크/로그에 남지 않음, (b) `ReportView.Parse`가 임의/악성 JSON에 견고(예외/오분류 없음), (c) 연결 전환 시 이전 클라이언트/HttpClient 자원 처리.

## 6. 구현 순서(WBS)

1. Core: `AppSettings` + `ISettingsStore` + `JsonFileSettingsStore` (+테스트).
2. Core: `ReportView` 계층 + `Parse` (+테스트).
3. Core: `MainViewModel` 확장(연결/탭/리포트) + `SentinelClientFactory` (+테스트).
4. Avalonia: `App.axaml.cs` 배선 + `MainWindow.axaml` 탭/설정/리포트 뷰.
5. 빌드/테스트/적대적 검증 → PR/병합. 문서(README·CLAUDE·BACKLOG) 최신화.
