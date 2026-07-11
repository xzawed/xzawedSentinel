using Sentinel.Host.Api;
using Sentinel.Host.Composition;

var builder = WebApplication.CreateBuilder(args);
builder.Services.AddSentinelPlatform(builder.Configuration);
builder.Services.AddRazorComponents().AddInteractiveServerComponents();
builder.AddSentinelMcp();

var app = builder.Build();

app.UseMiddleware<Sentinel.Host.Middleware.ApiKeyAuthMiddleware>();

app.MapGet("/health", () => Results.Ok(new { status = "ok" }));
app.MapSentinelApi();
app.MapMcp("/mcp");

app.UseAuthentication();
app.UseAuthorization();

app.UseStaticFiles();
app.UseAntiforgery();
app.MapDashboardAuthEndpoints();
app.MapRazorComponents<Sentinel.Host.Components.App>().AddInteractiveServerRenderMode();

app.Run();

// WebApplicationFactory<Program> 용
public partial class Program { }
