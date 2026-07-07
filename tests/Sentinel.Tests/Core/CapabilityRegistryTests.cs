using Sentinel.Core.Capabilities;
using Sentinel.Tests.Fakes;
using Xunit;

namespace Sentinel.Tests.Core;

public class CapabilityRegistryTests
{
    [Fact]
    public void List_returns_descriptor_per_registered_capability()
    {
        var reg = new CapabilityRegistry(new[] { new FakeCapability("a"), new FakeCapability("b") });
        var ids = reg.List().Select(d => d.Id).OrderBy(x => x).ToArray();
        Assert.Equal(new[] { "a", "b" }, ids);
    }

    [Fact]
    public void TryGet_returns_capability_by_id()
    {
        var cap = new FakeCapability("mail.analyze");
        var reg = new CapabilityRegistry(new[] { cap });
        Assert.True(reg.TryGet("mail.analyze", out var found));
        Assert.Same(cap, found);
    }

    [Fact]
    public void TryGet_unknown_id_returns_false()
    {
        var reg = new CapabilityRegistry(new[] { new FakeCapability("a") });
        Assert.False(reg.TryGet("nope", out _));
    }

    [Fact]
    public void Duplicate_ids_throw()
    {
        Assert.Throws<InvalidOperationException>(
            () => new CapabilityRegistry(new[] { new FakeCapability("dup"), new FakeCapability("dup") }));
    }
}
