using System.Diagnostics.CodeAnalysis;
using Microsoft.Extensions.Logging;
using Sentinel.Abstractions;
namespace Sentinel.Core.Capabilities;

public sealed class CapabilityRegistry : ICapabilityRegistry
{
    private readonly IReadOnlyDictionary<string, ICapability> _byId;

    // logger는 옵셔널 — 기존 생성자 호출(new CapabilityRegistry(caps))은 무변경, DI가 실제 로거 주입.
    public CapabilityRegistry(IEnumerable<ICapability> capabilities, ILogger<CapabilityRegistry>? logger = null)
    {
        var map = new Dictionary<string, ICapability>(StringComparer.Ordinal);
        foreach (var cap in capabilities)
        {
            // 첫 등록 우선(first-wins) — built-in이 AddPlugins 앞에서 등록되므로 플러그인이 built-in id를
            // 가로챌 수 없다. 중복은 fail-soft로 스킵(스케줄 fail-soft 철학과 일관).
            if (!map.TryAdd(cap.Descriptor.Id, cap))
                logger?.LogWarning("Duplicate capability id '{Id}' — keeping the first, skipping the duplicate.",
                    cap.Descriptor.Id);
        }
        _byId = map;
    }

    public IReadOnlyList<CapabilityDescriptor> List()
        => _byId.Values.Select(c => c.Descriptor).ToList();

    public bool TryGet(string id, [NotNullWhen(true)] out ICapability? capability)
        => _byId.TryGetValue(id, out capability);
}
