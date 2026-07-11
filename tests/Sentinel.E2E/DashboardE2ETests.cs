using Microsoft.Playwright;
using Microsoft.Playwright.Xunit;

namespace Sentinel.E2E;

/// <summary>실 브라우저로 대시보드 전체 흐름을 구동: / 에서 mail.analyze 실행 → 완료 리포트 링크 →
/// 리포트 페이지의 SVG 차트/총계 검증 → /jobs에서 Succeeded 확인.</summary>
public class DashboardE2ETests : PageTest
{
    private readonly KestrelWebFactory _factory = new();

    // PageTest는 IAsyncLifetime을 이미 구현(InitializeAsync에서 Page 생성)하므로,
    // base를 반드시 호출해 브라우저/Page를 만든 뒤 팩토리를 기동/정리한다.
    public override async Task InitializeAsync()
    {
        await base.InitializeAsync();
        _factory.Start();
    }

    public override async Task DisposeAsync()
    {
        _factory.Dispose();
        await base.DisposeAsync();
    }

    [Fact]
    public async Task Run_capability_shows_succeeded_job_and_renders_report_chart()
    {
        // Blazor Server: @onclick 핸들러는 SignalR 서킷 연결 + 최초 대화형 렌더 배치가 적용된
        // 뒤에야 배선된다. WebSocket 생성 직후엔 그 사이 짧은 공백이 있어 조기 클릭이 유실된다.
        // 서킷 WebSocket을 먼저 기다린 뒤(임의 sleep이 아닌 실제 신호),
        await Page.RunAndWaitForWebSocketAsync(async () =>
        {
            await Page.GotoAsync(_factory.BaseUrl + "/");
        });

        var button = Page.Locator("button[data-cap='mail.analyze']");
        var link = Page.Locator("[data-testid='last-report'] a");

        // 클릭이 "처리됨"을 실제 조건으로 확인하며 재시도한다: 핸들러가 _running=true로
        // 버튼을 비활성화하거나 완료 링크가 나타나면 클릭이 회로에 도달한 것이다(유실 아님).
        for (var attempt = 0; attempt < 30; attempt++)
        {
            await button.ClickAsync();
            try
            {
                await Page.WaitForFunctionAsync(
                    "() => document.querySelector(\"button[data-cap='mail.analyze']\")?.disabled " +
                    "|| document.querySelector(\"[data-testid='last-report'] a\")",
                    null,
                    new PageWaitForFunctionOptions { Timeout = 1000 });
                break;
            }
            catch (TimeoutException)
            {
                // 아직 대화형이 아니라 클릭이 유실됨 → 재시도.
            }
        }

        // 완료 링크 노출 대기 (SignalR 서킷을 통한 서버 렌더 갱신)
        await Expect(link).ToBeVisibleAsync(new() { Timeout = 15000 });

        // 리포트 페이지로 이동, 총계 + 차트 SVG 렌더 확인
        await link.ClickAsync();
        await Expect(Page.Locator("[data-testid='report-total']")).ToHaveTextAsync("2");
        await Expect(Page.Locator("[data-testid='chart-TopSenders'] svg")).ToBeVisibleAsync();
        // ApexCharts 특정성: interop + 벤더 JS가 실제로 렌더했음을 증명(.apexcharts-canvas).
        await Expect(Page.Locator("[data-testid='chart-TopSenders'] .apexcharts-canvas")).ToBeVisibleAsync();

        // 작업 페이지에서 Succeeded 확인
        await Page.GotoAsync(_factory.BaseUrl + "/jobs");
        await Expect(Page.Locator("td[data-status='Succeeded']").First)
            .ToBeVisibleAsync(new() { Timeout = 10000 });
    }
}
