using System.Net.Http.Json;
using System.Text.Json;
using Xunit;

namespace Sentinel.Tests.Integration;

public class CrossRunNotifyTests(MailNotifyFactory factory) : IClassFixture<MailNotifyFactory>
{
    private readonly MailNotifyFactory _factory = factory;

    [Fact]
    public async Task Second_run_has_no_new_senders_and_skips_notify_under_on_new_senders()
    {
        var client = _factory.CreateClient();

        // 1회차: 두 발신자 모두 신규 → 알림 1회
        var r1 = await client.PostAsJsonAsync("/api/capabilities/mail.analyze/run", new { topN = 10, notify = true });
        r1.EnsureSuccessStatusCode();
        var run1 = await r1.Content.ReadFromJsonAsync<JsonElement>();
        var report1 = await client.GetFromJsonAsync<JsonElement>($"/api/reports/{run1.GetProperty("reportId").GetString()}");
        Assert.Equal(2, report1.GetProperty("newSenders").GetArrayLength());
        Assert.Single(_factory.Notifier.Sent);
        Assert.Contains("메일 리포트", _factory.Notifier.Sent.Single());   // P4-3: 다이제스트 본문 헤더

        // 2회차: 같은 발신자 → 크로스-런 이력으로 신규 0 → OnNewSenders 트리거로 알림 미발송
        var r2 = await client.PostAsJsonAsync("/api/capabilities/mail.analyze/run", new { topN = 10, notify = true });
        r2.EnsureSuccessStatusCode();
        var run2 = await r2.Content.ReadFromJsonAsync<JsonElement>();
        var report2 = await client.GetFromJsonAsync<JsonElement>($"/api/reports/{run2.GetProperty("reportId").GetString()}");
        Assert.Equal(0, report2.GetProperty("newSenders").GetArrayLength());   // 핵심: 크로스-런
        Assert.Single(_factory.Notifier.Sent);                                  // 여전히 1회(2회차 미발송)
    }
}
