using System.Diagnostics.CodeAnalysis;
using Sentinel.Abstractions;
namespace Sentinel.Core.Capabilities;

/// <summary>등록된 모든 ICapability를 나열/식별하는 레지스트리 — REST/MCP/대시보드가 공통으로 참조.</summary>
public interface ICapabilityRegistry
{
    IReadOnlyList<CapabilityDescriptor> List();
    bool TryGet(string id, [NotNullWhen(true)] out ICapability? capability);
}
