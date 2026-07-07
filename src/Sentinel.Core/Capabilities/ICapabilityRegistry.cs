using System.Diagnostics.CodeAnalysis;
using Sentinel.Abstractions;
namespace Sentinel.Core.Capabilities;

public interface ICapabilityRegistry
{
    IReadOnlyList<CapabilityDescriptor> List();
    bool TryGet(string id, [NotNullWhen(true)] out ICapability? capability);
}
