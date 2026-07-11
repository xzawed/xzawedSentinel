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
    public void Duplicate_ids_skip_first_wins()
    {
        var first = new FakeCapability("dup");
        var second = new FakeCapability("dup");
        // 중복 id는 더 이상 throw하지 않는다 — 첫 등록 우선(first-wins) + 스킵(fail-soft).
        var reg = new CapabilityRegistry(new[] { first, second });

        Assert.Single(reg.List());
        Assert.True(reg.TryGet("dup", out var found));
        Assert.Same(first, found);
    }
}
