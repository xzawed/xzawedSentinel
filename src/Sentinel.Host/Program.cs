using Sentinel.Host.Api;
using Sentinel.Host.Composition;

var builder = WebApplication.CreateBuilder(args);
builder.Services.AddSentinelPlatform(builder.Configuration);
builder.AddSentinelMcp();

var app = builder.Build();

app.MapGet("/health", () => Results.Ok(new { status = "ok" }));
app.MapSentinelApi();
app.MapMcp("/mcp");

app.Run();

// WebApplicationFactory<Program> 용
public partial class Program { }
