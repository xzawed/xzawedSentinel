using System.Text.Json;
using Sentinel.Abstractions;

namespace Sentinel.Tests.Fakes;

public sealed class FakeCapability : ICapability
{
    private readonly Func<JsonElement, CapabilityResult> _handler;
    public CapabilityDescriptor Descriptor { get; }

    public FakeCapability(string id, Func<JsonElement, CapabilityResult>? handler = null)
    {
        Descriptor = new CapabilityDescriptor(id, id, $"fake {id}", SchemaBuilder.Object());
        _handler = handler ?? (_ => CapabilityResult.Ok());
    }

    public Task<CapabilityResult> ExecuteAsync(CapabilityContext ctx, JsonElement input, CancellationToken ct)
        => Task.FromResult(_handler(input));
}
