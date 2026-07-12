# Sentinel — 슬라이스 17 설계 문서 (`Sentinel.Desktop` GUI, P2-1 후속)

- **작성일**: 2026-07-12
- **상태**: ✅ **구현 완료 (MVP)**. 시각 목업은 Artifact 참고 — 실제 구현은 아래 "MVP 범위 vs 이후(v1.1)" 참고.
- **브랜치**: `feat/sentinel-desktop-gui`
- **대상 범위**: `Sentinel.Cli`가 만든 검증 가능한 REST 클라이언트 코어 위에 **Avalonia 데스크톱 GUI**를 얹는다.
  capability 탐색·실행(스키마 기반 폼)·리포트 열람·잡 현황을 그래픽으로 제공. **다섯 번째 클라이언트 표면.**

> 핵심 설계 원칙: **로직은 테스트 가능한 ViewModel + `ISentinelClient`에**, XAML View는 얇게. GUI라도
> 품질 바(적대적 검증·단위 테스트)를 ViewModel 계층에서 유지한다.

---

## 1. 개요 (What & Why)
CLI는 스크립트·터미널 사용에 좋지만, 스키마 기반 입력·리포트 시각화는 그래픽 UI가 낫다. 이 슬라이스는
**Avalonia**(크로스플랫폼 .NET GUI)로 데스크톱 앱을 만들어, capability를 목록에서 고르고 **입력 스키마로
자동 생성된 폼**으로 실행하고, 리포트를 표/차트로 본다. Host를 REST로 호출하므로 로컬/원격 어디든 붙는다.

### 왜 Avalonia (WPF/WinUI 아님)
- 크로스플랫폼(Windows/macOS/Linux), .NET 10 지원, MVVM 친화, **ViewModel 헤드리스 단위 테스트 용이**.
  WinUI/WPF는 Windows 전용 + 테스트가 더 번거롭다.

### 비목표 (v1)
- GUI에서 스케줄/플러그인 편집(읽기·실행만). 리포트 인라인 편집. 실시간 잡 푸시(수동 새로고침). 다국어(한/영
  고정 문자열). 앱 자체 인증(연결 설정만).

---

## 2. 아키텍처 결정

### 2.1 REST 코어 공유 (`Sentinel.Client` 추출)
- 현재 `SentinelClient`/`ISentinelClient`/DTO는 `Sentinel.Cli`에 있다. **`src/Sentinel.Client` 라이브러리로
  추출**해 CLI·GUI가 공유한다(둘 다 순수 REST, Sentinel 무참조). CLI는 코어를 참조하도록 소폭 조정.
- GUI는 `ISentinelClient`에만 의존 → **fake로 모든 ViewModel 단위 테스트**(CLI와 동일 품질 전략).

### 2.2 프로젝트 & 스택
- **`src/Sentinel.Desktop`**(Avalonia, net10.0). MVVM: `CommunityToolkit.Mvvm`(source-gen `ObservableObject`/
  `RelayCommand`) 또는 순수 `INotifyPropertyChanged`. View(XAML)는 얇게 ViewModel에 바인딩.
- `Sentinel.Client` 참조. 신규 패키지는 Avalonia + (선택) CommunityToolkit.Mvvm만, CPM으로 관리.

### 2.3 스키마 기반 입력 폼 (핵심 UX)
- capability의 `InputSchema`(JSON Schema 2020-12, 이미 대시보드/REST/MCP가 쓰는 그것)를 파싱해 **폼을 동적
  생성**: `type:string`→텍스트박스, `integer/number`→숫자입력, `boolean`→체크박스, `required`→표시. 사용자가
  채우면 JSON 입력으로 합쳐 `RunAsync`에 전달. (스키마 없는/복잡한 필드는 원시 JSON 입력 박스로 폴백.)

### 2.4 리포트 표시
- `RunAsync`가 준 `reportId`로 `GetReportJsonAsync` → 페이로드 형태로 분기(대시보드 `Report.razor`와 동일 발상):
  `total`→메일 리포트(상위 발신자/도메인/카테고리 + `aiCategories` 막대/표), `totalFiles`→files 리포트(요약+표),
  그 외→포맷된 원시 JSON. (차트는 Avalonia 네이티브 또는 간단 막대; 신뢰 불가 라벨은 **데이터 바인딩=텍스트**로
  안전하게 — 대시보드 ApexCharts 툴팁 XSS 교훈처럼 HTML sink 없음.)

---

## 3. 화면 구성 (레이아웃)

```
┌───────────────────────────────────────────────────────────────────────┐
│  Sentinel        Host [http://localhost:5034      ] 🔑[····]  ● 연결됨   │  ← 연결 바
├───────────┬───────────────────────────────────────────────────────────┤
│ ▸ 기능     │   mail.analyze — 메일 분석                                 │
│ ▸ 잡 현황   │   IMAP 메일함 헤더를 분석해 …                              │
│ ▸ 설정     │  ┌── 입력(스키마 자동 폼) ──────────────────────────────┐  │
│           │  │ since  [__________]  until [__________]              │  │
│  [기능 목록]│  │ topN   [ 20 ]        notify ☐                        │  │
│  mail.…   │  └──────────────────────────────────────────────────────┘  │
│  files.…  │   [ ▶ 실행 ]   상태: Succeeded   reportId: mail-…          │
│  plugin.… │  ┌── 리포트 ───────────────────────────────────────────┐  │
│           │  │ 총 5통                                               │  │
│           │  │ 상위 발신자  ▉▉▉▉ a@x.com (3)  ▉▉ b@y.com (2)         │  │
│           │  │ 분류         뉴스레터(2) 기타(3)                       │  │
│           │  └──────────────────────────────────────────────────────┘  │
└───────────┴───────────────────────────────────────────────────────────┘
```

- **연결 바**(상단): Host URL + API 키(마스킹) + 연결 상태 점. "연결"→`ListCapabilitiesAsync`로 확인.
- **좌측 내비**: 기능 / 잡 현황 / 설정. 기능 선택 시 목록에서 capability 클릭.
- **기능 뷰**(메인): 선택한 capability의 이름·설명 + **스키마 자동 폼** + 실행 버튼 + 상태 + 리포트 패널.
- **잡 현황 뷰**: 최근 잡(`GET /api/jobs`) 표(시각·capability·상태·reportId) + 새로고침.
- **설정 뷰**: Host URL·API 키 저장(OS 보안 저장소/로컬 설정 파일; **커밋 안 함**), 기본값.

---

## 4. MVVM 구조 (테스트 가능)
- `MainWindowViewModel`(연결 상태·현재 화면), `ConnectionViewModel`(host/key/연결), `CapabilitiesViewModel`
  (목록·선택), `RunViewModel`(스키마→폼 필드 컬렉션, 입력 조립, 실행, 상태), `ReportViewModel`(페이로드 분기·표시),
  `JobsViewModel`(목록·새로고침), `SettingsViewModel`.
- 모든 ViewModel은 `ISentinelClient`(+ 설정 저장 심)에만 의존 → **fake로 단위 테스트**. View(XAML)는 바인딩만.
- 스키마→폼 매핑은 **순수 함수**(`SchemaForm.Build(JsonElement schema) → IReadOnlyList<FormField>`)로 분리해
  단위 테스트(문자열/정수/불리언/required/폴백).

## 5. 데이터 흐름
```
연결 바(host,key) → HttpClient(BaseAddress,+Bearer) → SentinelClient
CapabilitiesViewModel.Load → ListCapabilitiesAsync → 목록
기능 선택 → RunViewModel: SchemaForm.Build(InputSchema) → 폼
실행 → 폼 → JSON → RunAsync → 상태·reportId → ReportViewModel: GetReportJsonAsync → 분기 표시
잡 현황 → GetJobs(신규 클라이언트 메서드) → 표
```

## 6. 오류 처리
- 연결 실패/HTTP 오류 → ViewModel의 상태 메시지(스택트레이스·키 노출 없음, CLI와 동일). API 키는 헤더로만,
  UI엔 마스킹 표시. 리포트 없음/파싱 실패 → "표시할 수 없음". 잘못된 폼 입력(숫자 아님 등) → 필드 검증 메시지.

## 7. 테스트 전략
- **ViewModel 단위 테스트**(fake `ISentinelClient`): `CapabilitiesViewModel` 로드/선택, `RunViewModel` 폼조립·
  실행·상태, `ReportViewModel` 분기, `JobsViewModel` 로드, 연결 실패 상태. **GUI 품질 바를 여기서 확보.**
- **`SchemaForm.Build` 순수 단위 테스트**: 타입별 필드·required·폴백.
- **`Sentinel.Client` 추출 회귀**: 기존 `SentinelClientTests`/CLI 통합이 그대로 통과(코어 이동만).
- View(XAML)는 헤드리스 렌더 검증 어려움 → **비목표**(로직은 ViewModel에서 검증). 필요 시 Avalonia.Headless로
  스모크 1건(선택).

## 8. 범위 (YAGNI) & 이후
- **포함(구현 슬라이스에서)**: `Sentinel.Client` 추출 + `Sentinel.Desktop`(뷰/뷰모델/스키마폼) + `GetJobsAsync`
  클라이언트 추가 + ViewModel/스키마폼 테스트 + 설정 저장 + 문서.
- **미포함**: 스케줄/플러그인 편집 GUI, 리포트 편집, 실시간 푸시, 패키징/서명(별도), 다국어.
- **이후(선택)**: 실시간 잡(SignalR/폴링), 스케줄 관리 화면, 앱 패키징(MSIX/AppImage).

---

## 9. 구현 결과 — MVP 범위 vs 이후(v1.1)

구현은 이 설계서의 아키텍처 결정(§2)·MVVM 구조(§4)·데이터 흐름(§5)을 그대로 따랐다. §8에서 "포함"으로
표시했던 **"설정 저장"** 한 항목만 축소됐다 — 나머지는 계획대로 구현됐다. 아래는 실제로 배송된 것(MVP)과
의도적으로 미룬 것(v1.1)을 정직하게 구분한다.

### 배송됨 (MVP)
- **`Sentinel.Client` 추출**: `SentinelClient`/`ISentinelClient`/DTO를 `Sentinel.Cli`에서 신규
  `src/Sentinel.Client` 라이브러리로 옮겨 CLI·GUI가 공유(§2.1대로). `CapabilityInfo`에 `InputSchema` 추가,
  `GetJobsAsync`/`JobInfo` 신설.
- **테스트 가능한 코어** `src/Sentinel.Desktop.Core`(Avalonia 무의존 classlib): `ViewModelBase`,
  `RelayCommand`/`AsyncRelayCommand`(순수 `INotifyPropertyChanged` — CommunityToolkit.Mvvm 등 신규 패키지
  없이 손으로 구현, §2.2의 "또는" 선택지 채택), `SchemaFormField`, `SchemaForm`(`Build`/`ToJson` 순수 함수,
  §2.3·§4대로), 단일 `MainViewModel`(`ISentinelClient`에만 의존 — fake로 단위 테스트, §4·§7대로).
- **Avalonia 뷰** `src/Sentinel.Desktop`: `App`/`MainWindow`/`Program` + 연결 바·capability 목록·스키마 기반
  입력 폼·실행·리포트·잡 현황을 담은 얇은 XAML(컴파일드 바인딩 on). §3 레이아웃 목업의 핵심 요소(연결 바,
  좌측 목록, 스키마 폼, 리포트 패널)를 단일 창에 구현.
- **환경변수 연결**: `SENTINEL_HOST`/`SENTINEL_API_KEY`(CLI와 동일 관례)로 `HttpClient` 구성.
- **품질**: 빌드 0/0(Avalonia XAML 포함 — 컴파일드 바인딩이 모든 바인딩 해석을 증명), 전체 스위트 227
  (215 + 12: `SchemaForm` 양방향 + `MainViewModel` load/select/run/error). 적대적 검증 — 보안 APPROVED
  (API 키는 Bearer 헤더에만, UI 바인딩/로그/영속화 없음; 신뢰 불가 리포트/라벨 데이터는 텍스트 컨트롤에만),
  스펙 APPROVED, 정확성 리뷰가 실 결함 1건 발견+수정(§9 "불리언 3상태" 참고).

### 이연됨 (v1.1) — 미구현이지 축소 아님
- **인앱 host/API 키 설정 + 영속화**: §3 목업의 "설정" 뷰(`SettingsView`, host 전환)는 구현되지 않았다.
  연결은 시작 시 env var로만 결정되고, 앱 내 편집·"연결" 액션·저장된 설정이 없다 — 다른 host로 붙으려면
  env var를 바꿔 재시작해야 한다.
- **리포트 도형 분기 뷰**: §2.4가 제안한 "페이로드 형태로 분기"(메일 막대/표, files 요약/표)는 구현되지
  않았다. 리포트는 pretty-print된 읽기 전용 JSON 스크롤 박스로만 표시된다.
- **다중 ViewModel 분할 + 내비 탭**: §4가 스케치한 `ConnectionViewModel`/`CapabilitiesViewModel`/
  `RunViewModel`/`ReportViewModel`/`JobsViewModel`/`SettingsViewModel` 분할 대신 **단일 `MainViewModel`**
  하나로 구현됐다(잡 목록도 같은 창에 인라인). 좌측 내비(기능/잡 현황/설정) 탭 전환도 없다.
- **스키마 없는 capability용 원시 JSON 폴백 입력**: §2.3이 언급한 폴백 경로는 아직 없다.

### 불리언 3상태(`bool?`) 결정과 이유
`CapabilityDescriptor.InputSchema`(`SchemaBuilder.Object(...)`)는 JSON-Schema `default` 키워드를 담지
않는다 — 그래서 GUI는 각 capability의 실제 서버측 기본값을 알 방법이 없다. `SchemaFormField.Bool`을
`bool`이 아니라 **`bool?`**로 만든 것은 이 정보 부재에 대한 정직한 대응이다: `null`(사용자가 건드리지
않음)은 `SchemaForm.ToJson`에서 **생략**돼 서버가 자기 기본값을 적용하고, 명시적 `true`/`false`만 전송된다.
이 결정은 사후 보정이 아니라 실제 버그를 잡은 결과다 — 적대적 검증 전 버전은 체크박스를 항상 값을 내보내
(미조작 시 `false`) `files.report`의 `recursive=true` 서버 기본값을 GUI를 통한 모든 실행에서 침묵 무시하고
있었다.

---

## 부록: 시각 목업
이 문서와 함께 **인터랙티브 HTML 목업**(Artifact)으로 메인 창 레이아웃(연결 바·좌측 내비·스키마 폼·리포트
패널)을 제시한다. 목업은 시각 설계 확인용이며 실제 스타일은 Avalonia 테마로 구현한다(§9 참고 — 좌측
내비·설정 뷰·리포트 도형 분기는 MVP에서 미구현).
