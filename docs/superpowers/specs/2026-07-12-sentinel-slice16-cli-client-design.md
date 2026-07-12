# Sentinel — 슬라이스 16 설계 문서 (`Sentinel.Cli` 콘솔 클라이언트, P2-1)

- **작성일**: 2026-07-12
- **상태**: 구현 완료 (슬라이스 16 — GUI 대신 검증 가능한 CLI 클라이언트로 P2-1 충족; GUI는 이연) · 테스트 213/213 · 빌드 0/0
- **브랜치**: `feat/sentinel-slice16-cli-client`
- **대상 범위**: Host를 REST로 호출하는 **콘솔 클라이언트** — capability 목록 조회, 실행(입력 전달), 리포트
  조회. P2-1의 "Host를 구동하는 클라이언트" 의도를 **완전히 테스트·검증 가능한** 형태로 충족한다.

> 원래 P2-1 비전은 WPF/WinUI 데스크톱 GUI지만, GUI는 헤드리스 품질 검증이 어렵다(이번 세션의 적대적 검증
> 기준 미달). **핵심은 테스트 가능한 REST 클라이언트 코어(`SentinelClient`)** — 후일 GUI를 원하면 그 위에
> UI만 얹으면 된다. GUI(Avalonia 등)는 이연.

---

## 1. 개요 (What & Why)
Host는 대시보드·REST·MCP 세 표면을 노출한다. 이 슬라이스는 **네 번째 클라이언트 표면**인 CLI를 더한다 —
스크립트·원격 트리거·터미널 사용에 적합하고, 자동화 플랫폼 성격에 자연스럽다. 코어는 `SentinelClient`
(REST 래퍼)로 **fake HttpMessageHandler + 실 Host(`WebApplicationFactory`) 양쪽으로 테스트**한다.

### 비목표
- GUI(WPF/WinUI/Avalonia) — 이연. MCP 클라이언트 모드(REST만). 대화형 REPL·자동완성. 인증 secret 저장
  (env/플래그로 전달만). 스트리밍/폴링 진행률(동기 `RunAndWaitAsync` 결과만).

---

## 2. 아키텍처 결정
- **독립 콘솔 프로젝트** `src/Sentinel.Cli`(net10.0, Exe). Sentinel 프로젝트 **무참조**(순수 HTTP 클라이언트 —
  응답은 익명 JSON이라 자체 경량 DTO로 파싱). 격리·단순.
- **`SentinelClient : ISentinelClient`** — `HttpClient` 래퍼(BaseAddress + 선택 Bearer는 호출자가 구성).
  `ListCapabilitiesAsync`/`RunAsync`/`GetReportJsonAsync`. fake 핸들러로 단위 테스트, 실 Host HttpClient로 통합.
- **`CliArgs.Parse`** — 순수 인자 파서(테스트 용이). **`Program`** — 파싱 → 클라이언트 구성 → 명령 디스패치 →
  출력 → 종료코드(0 성공/비-0 실패).
- **인증**: Host가 `Auth:ApiKey` 설정 시 `--api-key`(또는 env `SENTINEL_API_KEY`)로 Bearer 전달. Host URL은
  `--host`(또는 env `SENTINEL_HOST`, 기본 `http://localhost:5034`).
- **REST 응답 케이싱**: ASP.NET Core 기본 직렬화는 **camelCase**(`id`/`name`/`description`, `jobRunId`/`status`/
  `reportId`/`error`) — CLI는 camelCase 키로 파싱. 리포트 페이로드는 원본 그대로 출력(파싱 안 함).

---

## 3. 컴포넌트

### 3.1 `ISentinelClient` + DTO + `SentinelClient`
```csharp
using System.Net;
using System.Text;
using System.Text.Json;
namespace Sentinel.Cli;

public sealed record CapabilityInfo(string Id, string Name, string Description);
public sealed record RunResult(string Status, string? ReportId, string? Error);

public interface ISentinelClient
{
    Task<IReadOnlyList<CapabilityInfo>> ListCapabilitiesAsync(CancellationToken ct = default);
    Task<RunResult> RunAsync(string capabilityId, JsonElement input, CancellationToken ct = default);
    Task<string?> GetReportJsonAsync(string reportId, CancellationToken ct = default);   // 404 → null
}

public sealed class SentinelClient(HttpClient http) : ISentinelClient
{
    public async Task<IReadOnlyList<CapabilityInfo>> ListCapabilitiesAsync(CancellationToken ct = default)
    {
        using var resp = await http.GetAsync("api/capabilities", ct);
        resp.EnsureSuccessStatusCode();
        using var doc = JsonDocument.Parse(await resp.Content.ReadAsStringAsync(ct));
        var list = new List<CapabilityInfo>();
        foreach (var e in doc.RootElement.EnumerateArray())
            list.Add(new CapabilityInfo(Str(e, "id"), Str(e, "name"), Str(e, "description")));
        return list;
    }

    public async Task<RunResult> RunAsync(string capabilityId, JsonElement input, CancellationToken ct = default)
    {
        using var content = new StringContent(input.GetRawText(), Encoding.UTF8, "application/json");
        using var resp = await http.PostAsync($"api/capabilities/{capabilityId}/run", content, ct);
        if (resp.StatusCode == HttpStatusCode.NotFound)
            return new RunResult("NotFound", null, $"unknown capability: {capabilityId}");
        resp.EnsureSuccessStatusCode();
        using var doc = JsonDocument.Parse(await resp.Content.ReadAsStringAsync(ct));
        var r = doc.RootElement;
        return new RunResult(Str(r, "status"), NullableStr(r, "reportId"), NullableStr(r, "error"));
    }

    public async Task<string?> GetReportJsonAsync(string reportId, CancellationToken ct = default)
    {
        using var resp = await http.GetAsync($"api/reports/{reportId}", ct);
        if (resp.StatusCode == HttpStatusCode.NotFound) return null;
        resp.EnsureSuccessStatusCode();
        return await resp.Content.ReadAsStringAsync(ct);
    }

    private static string Str(JsonElement e, string n)
        => e.TryGetProperty(n, out var v) && v.ValueKind == JsonValueKind.String ? v.GetString() ?? "" : "";
    private static string? NullableStr(JsonElement e, string n)
        => e.TryGetProperty(n, out var v) && v.ValueKind == JsonValueKind.String ? v.GetString() : null;
}
```

### 3.2 `CliArgs` (순수 파서)
```csharp
namespace Sentinel.Cli;

public sealed record CliOptions(
    string Command,            // "list" | "run" | "report" | "help"
    string Host,               // 기본 http://localhost:5034/ (끝 슬래시 보장)
    string? ApiKey,
    string? CapabilityId,      // run
    string? InputJson,         // run --input (기본 "{}")
    bool ShowReport,           // run --report → 실행 후 리포트도 출력
    string? ReportId,          // report
    string? Error);            // 파싱 오류 메시지(있으면 Command 무시하고 오류 출력)

public static class CliArgs
{
    // env: 환경변수 조회 함수(SENTINEL_HOST / SENTINEL_API_KEY). 테스트에서 fake 주입.
    public static CliOptions Parse(string[] args, Func<string, string?> env)
    {
        // --host/--api-key/--input/--input-file/--report 플래그 + 위치 인자(command, id/reportId).
        // 기본 host = env("SENTINEL_HOST") ?? "http://localhost:5034"; 끝에 '/' 보장.
        // 기본 apiKey = --api-key ?? env("SENTINEL_API_KEY").
        // 알 수 없는 명령/누락 인자 → Error 설정.
        // (구현 시 최소 손파싱; System.CommandLine 등 신규 의존 없이.)
    }
}
```

### 3.3 `Program`
```
args 파싱(CliArgs.Parse, Environment.GetEnvironmentVariable)
 → Error면 stderr 출력 + 사용법 + exit 2
 → HttpClient { BaseAddress = host } (+ ApiKey면 Authorization: Bearer)
 → SentinelClient
 → switch(command):
      list   → 목록 출력(Id — Name: Description)
      run    → RunAsync → status/reportId 출력; --report면 GetReportJson도 출력; status!=Succeeded면 exit 1
      report → GetReportJson → 출력(없으면 "not found" + exit 1)
      help   → 사용법
 → 네트워크/HTTP 예외 → stderr에 명확한 메시지 + exit 1(스택트레이스 노출 안 함)
```

---

## 4. 명령 (UX)
```
sentinel-cli list
sentinel-cli run mail.analyze --input '{"topN":20}' [--report]
sentinel-cli run mail.analyze --input-file input.json
sentinel-cli report mail-20260712...
# 전역: --host http://host:5034  --api-key <key>   (env: SENTINEL_HOST / SENTINEL_API_KEY)
```

## 5. 오류 처리
- 알 수 없는 명령/인자 → 사용법 + exit 2. 네트워크 실패(연결 거부 등) → "호스트에 연결 실패: {host}" + exit 1.
- 비-2xx → 상태코드 메시지 + exit 1. `run` 결과 `status != Succeeded` → 오류 출력 + exit 1. 리포트 404 → "리포트
  없음" + exit 1. **스택트레이스·비밀 노출 없음.**

## 6. 테스트 전략 (TDD)
- **`SentinelClientTests`**(fake `HttpMessageHandler`, `SlackNotifierTests` 패턴): `list` 응답 파싱(camelCase);
  `run`이 입력 본문 POST + 결과 파싱; `run` 404 → `RunResult("NotFound", ...)`; `report` 200 → 원문, 404 → null;
  BaseAddress·상대 URI 정상.
- **`CliArgsTests`**(fake env): `list`/`run id --input .../--report`/`report id` 파싱; `--host`/env 기본값·끝
  슬래시; `--api-key`/env; 알 수 없는 명령 → Error; `run` id 누락 → Error.
- **통합 `CliClientFlowTests`**(`WebApplicationFactory` 재사용 — `RestFlowTests`의 fake `IMailSource` 팩토리):
  팩토리의 `CreateClient()` HttpClient로 `SentinelClient` 구성 → `ListCapabilitiesAsync`에 `mail.analyze` 포함,
  `RunAsync("mail.analyze", {...})` → `Succeeded` + reportId, `GetReportJsonAsync(reportId)` → 리포트 JSON.
  실 Host REST를 전 구간 구동(엔드투엔드).
- 회귀: 기존 테스트/E2E 무영향(신규 프로젝트).

## 7. 범위 (YAGNI) & 이후
- **포함**: `src/Sentinel.Cli`(`SentinelClient`/`ISentinelClient`/`CliArgs`/`Program`) + slnx·테스트 참조 +
  위 테스트 + README CLI 사용법 + 문서.
- **미포함**: GUI, MCP 클라이언트 모드, REPL, 진행률 스트리밍, 자격증명 저장.
- **이후**: (선택) Avalonia GUI를 `SentinelClient` 코어 위에 — 사용자가 원할 때. P2 백로그 소진.
