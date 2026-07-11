using Sentinel.Core.Jobs;
using Xunit;

namespace Sentinel.Tests.Core;

public class JobRunTests
{
    [Fact]
    public void New_run_starts_queued()
    {
        var run = JobRun.Create("mail.analyze", "{}", new DateTimeOffset(2026, 7, 7, 9, 0, 0, TimeSpan.Zero));
        Assert.Equal(RunStatus.Queued, run.Status);
        Assert.NotEqual(Guid.Empty, run.Id);
        Assert.Null(run.StartedAt);
    }

    [Fact]
    public void MarkSucceeded_sets_status_report_and_finished_time()
    {
        var t0 = new DateTimeOffset(2026, 7, 7, 9, 0, 0, TimeSpan.Zero);
        var run = JobRun.Create("mail.analyze", "{}", t0);

        run.MarkRunning(t0.AddSeconds(1));
        run.MarkSucceeded(t0.AddSeconds(5), reportId: "rep-1");

        Assert.Equal(RunStatus.Succeeded, run.Status);
        Assert.Equal("rep-1", run.ReportId);
        Assert.Equal(t0.AddSeconds(1), run.StartedAt);
        Assert.Equal(t0.AddSeconds(5), run.FinishedAt);
        Assert.Null(run.Error);
    }

    [Fact]
    public void MarkFailed_captures_error()
    {
        var t0 = new DateTimeOffset(2026, 7, 7, 9, 0, 0, TimeSpan.Zero);
        var run = JobRun.Create("mail.analyze", "{}", t0);
        run.MarkRunning(t0);
        run.MarkFailed(t0.AddSeconds(2), "imap down");

        Assert.Equal(RunStatus.Failed, run.Status);
        Assert.Equal("imap down", run.Error);
        Assert.Equal(t0.AddSeconds(2), run.FinishedAt);
    }

    [Fact]
    public void Create_sets_CreatedAtTicks_from_utc()
    {
        var now = new DateTimeOffset(2026, 7, 8, 9, 0, 0, TimeSpan.FromHours(9)); // +09:00
        var run = JobRun.Create("cap", "{}", now);
        Assert.Equal(now.UtcTicks, run.CreatedAtTicks);
    }
}
