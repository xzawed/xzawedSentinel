using System.Text.Json;
using Sentinel.Abstractions;
using Sentinel.Core.Capabilities;
using Sentinel.Core.Jobs;

namespace Sentinel.Host.Api;

public static class SentinelApi
{
    public static IEndpointRouteBuilder MapSentinelApi(this IEndpointRouteBuilder app)
    {
        var g = app.MapGroup("/api");

        g.MapGet("/capabilities", (ICapabilityRegistry reg) =>
            Results.Ok(reg.List().Select(d => new
            {
                d.Id, d.Name, d.Description, InputSchema = d.InputSchema
            })));

        g.MapPost("/capabilities/{id}/run", async (
            string id, JsonElement body, ICapabilityRegistry reg, IJobService jobs, CancellationToken ct) =>
        {
            if (!reg.TryGet(id, out _)) return Results.NotFound(new { error = $"unknown capability: {id}" });
            var input = body.ValueKind == JsonValueKind.Undefined ? JsonSerializer.SerializeToElement(new { }) : body;
            var run = await jobs.RunAndWaitAsync(id, input, ct);
            return Results.Ok(new { jobRunId = run.Id, status = run.Status.ToString(), reportId = run.ReportId, error = run.Error });
        });

        g.MapGet("/jobs", async (IJobRunStore store, CancellationToken ct) =>
            Results.Ok((await store.ListRecentAsync(50, ct)).Select(Project)));

        g.MapGet("/jobs/{id:guid}", async (Guid id, IJobRunStore store, CancellationToken ct) =>
        {
            var run = await store.GetAsync(id, ct);
            return run is null ? Results.NotFound() : Results.Ok(Project(run));
        });

        g.MapGet("/reports/{id}", async (string id, IReportStore store, CancellationToken ct) =>
        {
            var rep = await store.GetAsync(id, ct);
            return rep is null
                ? Results.NotFound()
                : Results.Content(rep.Value.PayloadJson, "application/json");
        });

        return app;
    }

    private static object Project(JobRun r) => new
    {
        r.Id, r.CapabilityId, status = r.Status.ToString(),
        r.CreatedAt, r.StartedAt, r.FinishedAt, r.ReportId, r.Error
    };
}
