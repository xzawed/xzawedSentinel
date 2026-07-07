using System.Diagnostics.CodeAnalysis;
using Sentinel.Abstractions;
namespace Sentinel.Core.Capabilities;

public sealed class CapabilityRegistry : ICapabilityRegistry
{
    private readonly IReadOnlyDictionary<string, ICapability> _byId;

    public CapabilityRegistry(IEnumerable<ICapability> capabilities)
    {
        var map = new Dictionary<string, ICapability>(StringComparer.Ordinal);
        foreach (var cap in capabilities)
        {
            if (!map.TryAdd(cap.Descriptor.Id, cap))
                throw new InvalidOperationException($"Duplicate capability id: {cap.Descriptor.Id}");
        }
        _byId = map;
    }

    public IReadOnlyList<CapabilityDescriptor> List()
        => _byId.Values.Select(c => c.Descriptor).ToList();

    public bool TryGet(string id, [NotNullWhen(true)] out ICapability? capability)
        => _byId.TryGetValue(id, out capability);
}
