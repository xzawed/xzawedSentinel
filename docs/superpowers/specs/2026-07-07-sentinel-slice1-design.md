# Sentinel — 슬라이스 1 설계 문서

- **작성일**: 2026-07-07
- **상태**: ✅ 구현 완료 (WBS 26개 Task 전부 완료 — `feat/sentinel-slice1` 브랜치; 47개 단위/통합 테스트 + 2개 E2E 테스트 통과, 빌드 0 경고/0 에러)
- **대상 범위**: 슬라이스 1 (코어 + 확장 프레임워크 + 메일 분석 모듈 + Host: 워커·REST API·MCP 서버·웹 대시보드)

---

## 1. 개요 (What & Why)

**Sentinel**은 사용자 1인을 위한 **개인용 확장형 자동화 서비스 플랫폼**이다.
여러 기능(capability)을 계속 추가·보완하며 다양한 작업을 수행하는 것이 목표이므로,
**"기능을 하나 꽂으면 REST API·MCP·대시보드에 자동 노출되는 확장 심(seam)"** 을 핵심으로 설계한다.

첫 번째 기능은 **IMAP 메일함 분석 → 통계 리포트**이며, 다음 지표를 우선 제공한다:
- **발신자/도메인 분석** (Top N 발신자, 도메인별 집계, 신규 발신자 — 슬라이스 1에서는 분석 구간 내 고유 발신자 주소; 실행 간 첫 등장 탐지는 슬라이스 2)
- **주제/키워드·분류** (제목 키워드 빈도, 규칙 기반 분류)

리포트는 웹 대시보드에서 확인하고, MCP/API를 통해 에이전트나 다른 프로그램이 기능을 호출·결합할 수 있다.

### 비목표 (Non-goals, 슬라이스 1에서 제외)
- WPF/WinUI 데스크톱 앱 (→ 슬라이스 2)
- 동적 플러그인 로딩(`AssemblyLoadContext`) (→ 이후, 계약은 미리 대비)
- LLM 기반 메일 분류 (→ 이후, 슬라이스 1은 규칙 기반)
- 알림(메일/푸시) 발송, 멀티유저/인증, 클라우드 배포

---

## 2. 아키텍처

### 2.1 확장 메커니즘 결정
**접근법 A — 인프로세스 모듈러 모놀리스 + DI 등록** 채택.
- 각 기능은 `ICapability` 구현체로 DI 컨테이너에 등록.
- Host가 등록된 모든 capability를 발견하여 REST 엔드포인트 + MCP 툴 + 대시보드 카드로 자동 노출.
- 모듈은 별도 클래스 라이브러리 프로젝트로 물리적 분리.
- 장점: 단순·타입 안전·인프로세스 고속·디버깅 용이, 단일 프로세스 운영.
- **확장 경로**: `Sentinel.Abstractions`가 Host/EF에 의존하지 않게 유지 → 이후 `AssemblyLoadContext` 기반 동적 로딩(B안)으로 **모듈 코드 변경 없이** 전환 가능.

(대안 B 동적 플러그인 로딩, C 마이크로서비스는 1인 첫 슬라이스에 과함 → 보류.)

### 2.2 솔루션 구조

| 프로젝트 | 역할 | 의존성 |
|---|---|---|
| `Sentinel.Abstractions` | 플러그인 계약: `ICapability`, `CapabilityDescriptor`, 입력/결과 DTO, `CapabilityContext` | 없음 |
| `Sentinel.Core` | 기능 레지스트리, 잡 오케스트레이션·스케줄, 도메인 모델, 저장소 인터페이스 | Abstractions |
| `Sentinel.Infrastructure` | EF Core SQLite `DbContext`·리포지토리·마이그레이션 | Core |
| `Sentinel.Modules.Mail` | 메일 분석 capability (IMAP → 리포트) | Abstractions |
| `Sentinel.Host` | ASP.NET Core: `BackgroundService` 워커 + REST API + MCP 서버 + Blazor 대시보드 | 전 계층 |
| `Sentinel.Tests` | xUnit 단위 테스트 | 대상 프로젝트 |

- **런타임**: .NET 10 (LTS), C#.
- 의존성 규칙: 모듈은 오직 `Abstractions`에만 의존한다(Host/EF/Core 내부에 결합 금지). 이것이 확장 심의 안정성을 보장한다.

### 2.3 컴포넌트 다이어그램 (개념)

```
        [Blazor 대시보드]   [REST API]   [MCP 서버]      ← Sentinel.Host (상시 실행)
                \             |             /
                 \            |            /
                  v           v           v
             +---------------------------------+
             |   CapabilityRegistry (DI)       |  ← 등록된 ICapability 목록
             +---------------------------------+
                          |
                  [Job 오케스트레이터]  ← 큐 + BackgroundService 워커 + 스케줄러
                          |
                 ExecuteAsync(ctx, input)
                          |
             +---------------------------------+
             | Sentinel.Modules.Mail           |
             |  IMailSource(MailKit IMAP)      |
             |  MailAnalyzer → MailReport      |
             +---------------------------------+
                          |
                  [EF Core / SQLite]  ← Job, JobRun, Report 영속
```

---

## 3. 확장 심 계약 (`Sentinel.Abstractions`)

```csharp
public interface ICapability
{
    CapabilityDescriptor Descriptor { get; }
    Task<CapabilityResult> ExecuteAsync(
        CapabilityContext ctx, CapabilityInput input, CancellationToken ct);
}

public sealed record CapabilityDescriptor(
    string Id,                 // 안정 식별자, 예: "mail.analyze"
    string Name,               // 표시명
    string Description,        // 사람/에이전트용 설명
    ParameterSchema Parameters // 입력 파라미터 스키마(JSON Schema 유사)
);

// 입력: 스키마에 따라 검증되는 파라미터 집합(JSON 기반)
public sealed record CapabilityInput(IReadOnlyDictionary<string, JsonElement> Values);

// 결과: 상태 + 출력 페이로드(JSON) + 생성 산출물(리포트 id 등)
public sealed record CapabilityResult(
    CapabilityStatus Status, JsonElement? Output, string? ArtifactId, string? Error);

public enum CapabilityStatus { Succeeded, Failed }

// 실행 컨텍스트: 로거, 저장소 접근, 설정/비밀, 취소
public sealed class CapabilityContext { /* ILogger, IReportStore, IConfigProvider, ... */ }
```

**핵심**: `Descriptor.Parameters`(파라미터 스키마) 하나로 세 노출 지점이 모두 동작한다.
- **REST**: `POST /api/capabilities/{id}/run` 이 스키마로 입력 검증.
- **MCP**: capability → MCP 툴 1개, 스키마가 곧 툴 입력 스키마.
- **대시보드**: 스키마로 실행 폼/카드를 렌더.

→ **"한 번 등록 → 세 곳에 동시 노출"**.

---

## 4. 잡 오케스트레이션 (`Sentinel.Core`)

- **도메인 모델**
  - `Job`: id, capabilityId, 파라미터(JSON), 스케줄(옵션 cron), 생성시각.
  - `JobRun`: id, jobId, `RunStatus`(Queued/Running/Succeeded/Failed), startedAt/finishedAt, error, outputRef(리포트 id).
- **큐**: `IJobQueue` — 슬라이스 1은 in-memory `Channel<T>` + SQLite에 상태 영속.
- **워커**: `BackgroundService`가 큐 소비 → 레지스트리에서 capability 해석 → `ExecuteAsync` 실행 → `JobRun` 상태·산출물 갱신.
- **스케줄러**: `Cronos`로 cron 파싱 + 워커 타이머로 due 잡 enqueue. (Quartz.NET은 이후.)
- **레지스트리**: `ICapabilityRegistry` — DI에 등록된 모든 `ICapability`를 id로 조회, descriptor 목록 제공.

---

## 5. 메일 모듈 (`Sentinel.Modules.Mail`)

- **capability id**: `mail.analyze`
- **파라미터**: `account`(설정 키), `folder`(기본 INBOX), `since`/`until`(날짜 범위), `topN`(기본 20).
- **`IMailSource` ← `ImapMailSource`(MailKit)**
  - 접속: host/port/SSL/user/앱비밀번호(보안 저장소에서 로드).
  - **헤더만 조회**: From, Subject, Date, Folder (본문 미열람 — 속도·프라이버시).
  - 반환: `IReadOnlyList<MailMessageMeta>`.
- **`MailAnalyzer`(순수 함수)** → `MailReport`
  - **발신자/도메인**: Top N 발신자(건수), 도메인별 집계, 신규 발신자 — 슬라이스 1에서는 `knownSenders`가 null이라 분석 구간 내 고유 발신자 집합과 동일(실행 간 발신자 이력 기반 첫 등장 탐지는 슬라이스 2).
  - **주제/키워드·분류**: 제목 토큰화 → 키워드 빈도; 설정 가능한 키워드 규칙으로 버킷 분류(뉴스레터/알림/영수증/개인 등). 규칙은 `appsettings.json`에서 조정.
- **`MailReport`**: 생성시각, 대상 계정/범위, 발신자/도메인/키워드/분류 집계. JSON으로 영속.
- 순수 함수 분리로 실 IMAP 없이 단위 테스트 가능.

---

## 6. Host 인터페이스 (`Sentinel.Host`, ASP.NET Core)

- **BackgroundService 워커**: 잡 큐 + 스케줄 실행.
- **REST API (minimal API)**
  - `GET /api/capabilities` — descriptor 목록
  - `POST /api/capabilities/{id}/run` — 파라미터로 잡 실행(스키마 검증)
  - `GET /api/jobs`, `GET /api/jobs/{id}` — 잡/실행 상태
  - `GET /api/reports/{id}` — 리포트 조회
- **MCP 서버**: 공식 C# SDK(`ModelContextProtocol` + `ModelContextProtocol.AspNetCore`)로 각 capability를 MCP 툴로 노출 → 에이전트가 호출·결합.
- **웹 대시보드 (Blazor Server)**: 기능 목록/실행 폼 · 잡 실시간 상태 · 메일 리포트 차트(발신자/도메인 상위, 키워드/분류 분포).

---

## 7. 횡단 관심사

- **저장 (EF Core + SQLite)**: `Job`/`JobRun`/`Report` 엔티티. 리포트 본문은 JSON 컬럼 + 인덱스용 소수 컬럼(생성시각, capabilityId). DB 파일은 앱데이터 폴더. 마이그레이션은 EF Core.
- **설정·보안**: 비밀 아닌 값은 `appsettings.json`. IMAP 자격증명은 개발 시 .NET user-secrets, 실사용 시 DPAPI 보호 파일 또는 Windows 자격증명 관리자. **비밀은 저장소에 절대 커밋 금지.**
- **오류 처리**: 워커는 run 단위 예외를 잡아 `Failed`로 기록하고 루프는 유지. IMAP 접속은 지수 백오프 재시도. 입력 검증 실패는 REST 400 / MCP 툴 에러.
- **로깅**: `Microsoft.Extensions.Logging`(콘솔+파일), 구조화 로그. 잡/실행 상태는 대시보드에 노출.

---

## 8. 테스트 전략 — TDD + 테스트 피라미드 (`Sentinel.Tests`, xUnit)

**방법론**: 모든 작업은 **TDD(Red → Green → Refactor)** 로 진행한다. 구현 계획(WBS)의 각 Task는
"실패 테스트 작성 → 실패 확인 → 최소 구현 → 통과 확인 → 커밋"의 단계로 분해한다.

**① 단위 테스트 (unit)**
- `MailAnalyzer`(순수 함수): 정해진 `MailMessageMeta` 목록 입력 → 발신자/도메인/키워드/분류 결과 검증.
- 오케스트레이션: 잡 enqueue → 페이크 capability 실행 → `JobRun` 상태 전이(Queued→Running→Succeeded/Failed) 검증.
- 레지스트리: 등록된 capability가 descriptor 목록/파라미터 스키마로 노출되는지 검증.
- `IMailSource` 페이크로 실 IMAP 미접속.

**② 통합 테스트 (integration)**
- `WebApplicationFactory<Program>`로 Host를 인메모리 기동, 실제 서비스는 유지하되 `IMailSource`만 페이크로 오버라이드.
- REST: `POST /api/capabilities/mail.analyze/run` → 잡 생성 → 완료까지 폴링 → `GET /api/reports/{id}`가 기대 통계를 반환하는지 검증.
- 저장: EF Core SQLite(임시 파일 DB)로 마이그레이션·영속 검증.

**③ E2E 테스트 (end-to-end)**
- **웹 대시보드**: `Microsoft.Playwright`(.NET)로 실 브라우저 기동 → 기능 실행 → 잡 상태가 Succeeded로 전이되고 리포트 차트가 렌더되는지 검증.
- **MCP**: 동일 SDK의 MCP 클라이언트로 기동된 Host의 MCP 엔드포인트에 접속 → `mail.analyze` 툴 호출 → 결과 페이로드 검증.
- E2E 목표: 전체 흐름(트리거 → 워커 → 분석 → 영속 → 노출)을 페이크 IMAP 위에서 한 번에 통과.

---

## 9. 이후 슬라이스 (참고)

- **슬라이스 2**: `Sentinel.Desktop`(WPF/WinUI) — 로컬 파일 제어, Host를 REST/MCP로 호출.
- **이후**: 추가 기능 모듈, LLM 기반 메일 분류, 알림 발송, 동적 플러그인 로딩(B안), 대시보드 고도화.

---

## 10. 방법론 & 열린 질문

**방법론**: 구현 계획은 **WBS(Work Breakdown Structure)** 기반으로 Phase → Work Package → Task 계층으로
작성하며, 각 Task는 TDD 단계로 분해한다(§8). 문서는 작업 진행에 따라 최신화한다.

**확정된 사항**
- .NET 10 SDK **설치 확인됨(10.0.102)**, ASP.NET Core 10 · WindowsDesktop 10 런타임 존재(슬라이스 2 대비).

**구현 계획에서 확정할 열린 질문**
- MCP C# SDK의 현재 API 형태 및 동적 툴 등록 방식(기술 조사 반영).
- 키워드 분류 규칙의 기본 세트(뉴스레터/알림/영수증/개인 등) 초안.
- 대시보드 차트 렌더 방식(자체 포함 Blazor 차트 컴포넌트 vs SVG) 최종 택일.
