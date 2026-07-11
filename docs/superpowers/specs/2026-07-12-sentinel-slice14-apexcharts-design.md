# Sentinel — 슬라이스 14 설계 문서 (ApexCharts 리치 대시보드)

- **작성일**: 2026-07-12
- **상태**: 구현 완료 (PR 병합 대기) — 위임 창 하에 자율 진행(사용자가 "다음 방향"으로 ApexCharts 선택)
- **브랜치**: `feat/sentinel-slice14-apexcharts`
- **대상 범위**: 리포트 상세 페이지의 자체 SVG 바 차트(`BarChart.razor`)를 **ApexCharts**(인터랙티브 JS 차트)
  로 렌더링하는 `ApexBarChart` 컴포넌트로 교체. 벤더된 로컬 JS(오프라인·자기완결), JS interop.

> ApexCharts는 로컬 벤더(runtime CDN 의존 없음). 신뢰 불가 라벨(메일 제목·발신자 주소/도메인)은
> **데이터로만** 전달되어 ApexCharts가 축 라벨은 SVG 텍스트로 안전하게 렌더한다. **정정(구현 후)**: 다만
> ApexCharts 자체의 **툴팁 타이틀**은 `innerHTML` sink였다 — 적대적 검증이 Critical XSS로 실측 확인,
> `tooltip.enabled=false`로 수정(§2.2 참고). "HTML sink 없음"이라는 최초 결론은 툴팁 경로를 놓친 것이었다.

---

## 1. 개요 (What & Why)
현재 리포트 차트는 자체 SVG(`BarChart.razor` + `ChartScale`)로 정적·비인터랙티브다. 이 슬라이스는
ApexCharts로 인터랙티브(호버 툴팁·데이터 라벨·반응형) 바 차트를 제공한다. 라이브러리는 **로컬 벤더**
(`wwwroot/js/apexcharts.min.js`, v3.54.1, MIT)로 두어 런타임 외부 의존/공급망 리스크 0, 오프라인 동작.

### 비목표
- 새 NuGet 의존(Blazor-ApexCharts 등) — .NET 10 호환/warnings-as-errors 리스크 회피, 벤더 JS로 대체.
- 대시보드 홈/Jobs 페이지 차트화(리포트 상세만). 새 차트 종류(파이/라인 등)·테마 토글. 런타임 CDN.

---

## 2. 아키텍처 결정

### 2.1 벤더 JS + 얇은 interop (NuGet 래퍼 미사용)
- `wwwroot/js/apexcharts.min.js`(v3.54.1, MIT, 벤더). `wwwroot/js/sentinel-charts.js`(얇은 래퍼:
  `renderBar`/`dispose`). `App.razor`가 두 스크립트를 `blazor.web.js` 뒤에 로드.
- **`ApexBarChart.razor`**(`Components/Shared`): `IJSRuntime`로 `OnAfterRenderAsync`에서 `renderBar` 호출,
  `DisposeAsync`에서 `dispose` 호출(회로 종료 예외 가드). 래퍼 `div[data-testid=chart-{Title}]` + 캔버스 `div`.
- **`Report.razor`**: `@rendermode InteractiveServer` 추가(JS interop은 정적 SSR 불가 — `Jobs.razor`와 동일 패턴),
  `<BarChart>` → `<ApexBarChart>` 교체(동일 `Items`).
- **`BarChart.razor`/`ChartScale` + 그 테스트는 유지**(의존성 없는 SSR 컴포넌트로 보존 — 삭제 아님).

### 2.2 보안 — 신뢰 불가 라벨(메일 제목)

> **⚠️ 구현 후 정정 (원래 설계 가정이 불완전했음)**: 아래 원 설계 문단은 "라벨을 데이터로만 전달하면
> XSS sink가 없다"고 결론지었으나, 이는 **ApexCharts의 축(axis) 라벨 렌더링 경로에만 해당**하는 사실이었다.
> 적대적 보안 검증(Chromium 실측)이 구현 직후 **ApexCharts 툴팁 타이틀은 passthrough formatter로 `innerHTML`에
> 쓰인다**는 것을 발견 — 발신자 `Address`/`Domain` 라벨(메일 `From` 헤더, 공격자 제어)이 툴팁으로 흘러들어가
> `<img src=x onerror=...>` 라벨이 `/report/{id}` 호버 시 실행되는 **Critical 저장형/DOM XSS**였다(실측 확인).
> **수정**(`e13f8c0`): `sentinel-charts.js`에서 **`tooltip: { enabled: false }`**로 설정 — 유일한 `innerHTML`
> sink를 완전히 제거. 축 라벨은 여전히 안전한 SVG 텍스트 노드(`textContent`)이고, 값은 on-bar `dataLabels`로
> 계속 보인다. 재검증이 수정 후 공격자 제어 라벨이 어떤 `innerHTML` sink에도 도달하지 않음을 확인(툴팁 DOM
> 자체가 생성되지 않음; `dataLabels`는 숫자 값만 표시; 범례/툴바는 라벨 콘텐츠를 담지 않음). **툴팁을
> 라벨 sink를 HTML-이스케이프하지 않고 재활성화하지 말 것.**
>
> 아래는 원래(구현 전) 설계 문단 — 축 라벨 부분은 여전히 유효하나 "XSS sink 없음"이라는 결론은 툴팁을
> 놓쳤으므로 위 정정을 우선한다.

- 라벨은 `InvokeVoidAsync(..., labels, values, title)`로 **JS 데이터(문자열 배열)**로 전달 → ApexCharts가
  `xaxis.categories`/`series`로 받아 **SVG 텍스트 노드**로 렌더(textContent). `sentinel-charts.js`는
  **`innerHTML`을 신뢰 불가 데이터에 절대 사용하지 않는다** → ~~XSS sink 없음~~ (정정: 축 라벨 경로에는
  sink 없음이 맞으나, ApexCharts 자체의 **툴팁 타이틀** 렌더 경로가 별도의 `innerHTML` sink였다 — 위 정정
  박스 참고). (기존 `BarChart`는 SVG `<text>`를 `MarkupString`으로 수동 `HtmlEncode`했는데, 데이터 바인딩은
  그 필요 자체를 없앤다.)
- ApexCharts 툴팁/데이터라벨은 **HTML 포매터 미사용**(기본 텍스트 렌더)이라 가정했으나, ApexCharts의 **기본
  툴팁 자체**가 라이브러리 내부에서 타이틀을 `innerHTML`로 쓴다는 사실을 놓쳤다 — 커스텀 `formatter`를 쓰지
  않아도 sink가 존재했다. 최종 구현은 툴팁을 **비활성화**(`tooltip.enabled=false`)해 이 경로를 통째로 제거.
- 벤더 JS는 **버전 고정**(v3.54.1) + 로컬 → 런타임 공급망 리스크 0. (무결성은 커밋된 파일로 고정.) 이 사실은
  정정 이후에도 유효 — 공급망 리스크와 XSS sink는 별개 축이다.

### 2.3 E2E가 진짜 통합 가드
기존 E2E(`DashboardE2ETests`)는 `[data-testid='chart-TopSenders'] svg`의 가시성을 기다린다. ApexCharts는
대상 div 안에 `<svg class="apexcharts-svg">`를 렌더하므로 **이 단언이 그대로 ApexCharts 렌더의 엔드투엔드
가드가 된다**(interop이 안 되면 svg가 없어 실패 → 실제 회귀 검출). ApexCharts 특정성을 위해
`.apexcharts-canvas` 가시성 단언을 **추가**한다.

---

## 3. 컴포넌트

### 3.1 `wwwroot/js/sentinel-charts.js` (interop 래퍼)

> **구현 후 갱신**: 아래는 `e13f8c0`(툴팁 XSS 수정) 반영 후, 실제로 병합될 최종 코드다. 원래 초안은
> `tooltip: { enabled: true }`였으나 §2.2 정정 박스에서 설명한 Critical XSS 때문에 `false`로 변경됐다.

```javascript
// 신뢰 불가 라벨(발신자 주소/도메인, 제목)은 데이터로만 전달 — ApexCharts는 축(axis) 라벨을 안전한 SVG
// 텍스트 노드(textContent)로 렌더한다. 하지만 툴팁 타이틀은 라이브러리 내부에서 innerHTML로 쓰여
// 공격자 제어 라벨의 XSS sink였다(호버 시 `<img src=x onerror=...>` 실행, Chromium 실측 확인). 따라서
// 툴팁을 비활성화(tooltip.enabled=false)해 그 유일한 innerHTML sink를 제거한다. 값은 on-bar
// dataLabels로 계속 보인다. **라벨 sink를 HTML-이스케이프하지 않고 툴팁을 재활성화하지 말 것.**
window.sentinelCharts = (function () {
  function renderBar(canvasId, labels, values, title) {
    var el = document.getElementById(canvasId);
    if (!el || typeof ApexCharts === 'undefined') return;   // 스크립트 미로드 시 안전 무동작
    if (el._apexChart) { el._apexChart.destroy(); el._apexChart = null; }
    var options = {
      chart: { type: 'bar', height: Math.max(140, labels.length * 34 + 40),
               toolbar: { show: false }, animations: { enabled: false } },
      plotOptions: { bar: { horizontal: true, borderRadius: 3, barHeight: '70%' } },
      series: [{ name: title, data: values }],
      xaxis: { categories: labels },
      dataLabels: { enabled: true },
      colors: ['#4c78a8'],
      tooltip: { enabled: false }   // 보안: 툴팁 타이틀 innerHTML sink(신뢰 불가 라벨 XSS) — 비활성화, §2.2 참고
    };
    var chart = new ApexCharts(el, options);
    chart.render();
    el._apexChart = chart;
  }
  function dispose(canvasId) {
    var el = document.getElementById(canvasId);
    if (el && el._apexChart) { el._apexChart.destroy(); el._apexChart = null; }
  }
  return { renderBar: renderBar, dispose: dispose };
})();
```

### 3.2 `Components/Shared/ApexBarChart.razor`
```razor
@using Microsoft.JSInterop
@inject IJSRuntime JS
@implements IAsyncDisposable
@if (Items.Count > 0)
{
    <div data-testid="chart-@Title">
        <h3>@Title</h3>
        <div id="@_canvasId"></div>
    </div>
}
@code {
    [Parameter, EditorRequired] public string Title { get; set; } = "";
    [Parameter, EditorRequired] public IReadOnlyList<(string Label, int Value)> Items { get; set; } = Array.Empty<(string, int)>();
    private readonly string _canvasId = "apex-" + Guid.NewGuid().ToString("N");

    protected override async Task OnAfterRenderAsync(bool firstRender)
    {
        if (Items.Count == 0) return;
        var labels = Items.Select(i => i.Label).ToArray();
        var values = Items.Select(i => i.Value).ToArray();
        // OnAfterRender는 프리렌더 중엔 실행되지 않으므로 interop 안전(회로 연결 후 실행).
        await JS.InvokeVoidAsync("sentinelCharts.renderBar", _canvasId, labels, values, Title);
    }

    public async ValueTask DisposeAsync()
    {
        try { await JS.InvokeVoidAsync("sentinelCharts.dispose", _canvasId); }
        catch (JSDisconnectedException) { }        // 회로 종료 후 dispose
        catch (InvalidOperationException) { }       // 프리렌더/미연결
    }
}
```

### 3.3 `Components/App.razor` (스크립트 로드)
```razor
<body>
    <Routes />
    <script src="_framework/blazor.web.js"></script>
    <script src="js/apexcharts.min.js"></script>
    <script src="js/sentinel-charts.js"></script>
</body>
```
- 로드 순서: interop은 렌더 후 호출되므로 `blazor.web.js` 뒤에 두 스크립트를 두면 충분(호출 시점엔 모두 로드됨).

### 3.4 `Components/Pages/Report.razor`
- 상단에 `@rendermode InteractiveServer` 추가(`Jobs.razor`와 동일).
- 메일 리포트 뷰의 `<BarChart Title="..." Items="..." />` 3~4개(TopSenders/TopDomains/Categories/aiCategories)를
  `<ApexBarChart Title="..." Items="..." />`로 교체. files 리포트 뷰의 차트(있으면)도 동일 교체. 페이로드 읽기·
  분기 로직은 **무변경**.

---

## 4. 데이터 흐름
```
/report/{id} (InteractiveServer) → 프리렌더(SSR, 차트 캔버스 div만) → 회로 연결
  → ApexBarChart.OnAfterRenderAsync → JS.InvokeVoidAsync("sentinelCharts.renderBar", canvasId, labels, values, title)
  → ApexCharts가 캔버스 div에 <svg> 렌더(라벨=SVG 텍스트)
```

## 5. 오류 처리
- ApexCharts 미로드 → `renderBar` 안전 무동작(차트 미표시, 페이지는 정상). interop 실패/회로 종료 →
  `DisposeAsync` 예외 가드. `Items` 비면 컴포넌트가 아무것도 렌더 안 함.

## 6. 테스트 전략
- **E2E(주 테스트)**: `DashboardE2ETests`가 `[data-testid='chart-TopSenders'] svg` 가시성 + **`.apexcharts-canvas`**
  가시성을 단언 → interop·벤더 JS·렌더 전 구간 가드(JS 렌더 차트의 올바른 테스트 레벨; 이 프로젝트는 Razor UI를
  E2E로 검증). Chromium 최초 1회 설치 필요.
- **단위**: `BarChart`/`ChartScale` 기존 테스트 유지(보존된 SSR 컴포넌트). `ApexBarChart`는 JS interop이라
  bUnit 없이 단위 테스트 부적합 → E2E로 커버(프로젝트 관례와 일치).
- 회귀: 리포트 페이로드/분기·다른 페이지 무영향. `report-total` 등 서버 렌더 단언 유지.

## 7. 범위 (YAGNI) & 이후
- **포함**: 벤더 `apexcharts.min.js` + `sentinel-charts.js` + `ApexBarChart.razor` + `App.razor` 스크립트 +
  `Report.razor` 교체(`@rendermode` 포함) + E2E 강화 + 문서.
- **미포함**: NuGet 래퍼, 홈/Jobs 차트화, 파이/라인, 테마 토글, CDN, `BarChart` 삭제.
- **이후 P2(대형)**: P2-1 데스크톱, P2-5 동적 플러그인.
