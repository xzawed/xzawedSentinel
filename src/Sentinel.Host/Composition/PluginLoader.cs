using System.Reflection;
using Microsoft.Extensions.Logging;
using Sentinel.Abstractions;

namespace Sentinel.Host.Composition;

/// <summary>plugins/ 폴더의 *.dll을 ALC로 로드하고(파일별 fail-soft), 각 어셈블리에서 구체
/// ICapability를 반사로 발견해 파라미터리스 생성자로 인스턴스화한다(타입별 fail-soft).</summary>
public static class PluginLoader
{
    /// <summary>디렉터리의 *.dll을 각각 PluginLoadContext로 로드. 디렉터리 없으면 빈 리스트(옵트인).
    /// 파일 로드 실패는 경고 로그 + 스킵(fail-soft).</summary>
    public static IReadOnlyList<Assembly> LoadFromDirectory(string directory, ILogger logger)
    {
        if (!Directory.Exists(directory)) return Array.Empty<Assembly>();   // 옵트인 no-op
        var loaded = new List<Assembly>();
        List<string> dlls;
        // 디렉터리 열거 자체도 fail-soft: ACL 오류나 Exists 검사~열거 사이 TOCTOU(폴더 삭제)로 던질 수 있으므로
        // try 안에서 즉시 materialize(ToList)해 잡는다. 실패 시 경고 + 빈 리스트(호스트를 죽이지 않음).
        try { dlls = Directory.EnumerateFiles(directory, "*.dll").ToList(); }
        catch (Exception ex)
        {
            logger.LogWarning(ex, "Failed to enumerate plugin directory {Dir}; skipping.", directory);
            return Array.Empty<Assembly>();
        }
        foreach (var dll in dlls)
        {
            try
            {
                var alc = new PluginLoadContext(dll);
                loaded.Add(alc.LoadFromAssemblyPath(dll));
            }
            catch (Exception ex)
            {
                logger.LogWarning(ex, "Failed to load plugin assembly {Dll}; skipping.", dll);
            }
        }
        return loaded;
    }

    /// <summary>어셈블리 목록에서 구체 ICapability 타입을 반사로 찾아 Activator.CreateInstance(파라미터리스)로
    /// 인스턴스화. 타입별 fail-soft. ReflectionTypeLoadException은 로드 가능한 타입만 사용.</summary>
    public static IReadOnlyList<ICapability> DiscoverCapabilities(IEnumerable<Assembly> assemblies, ILogger logger)
    {
        var caps = new List<ICapability>();
        foreach (var asm in assemblies)
        {
            Type?[] types;
            try
            {
                types = asm.GetTypes();
            }
            catch (ReflectionTypeLoadException ex)
            {
                types = ex.Types;
                logger.LogWarning(ex, "Partial type load from {Asm}.", asm.GetName().Name);
            }
            catch (Exception ex)
            {
                logger.LogWarning(ex, "Cannot read types from {Asm}; skipping.", asm.GetName().Name);
                continue;
            }

            foreach (var t in types)
            {
                if (t is null || !typeof(ICapability).IsAssignableFrom(t) || t.IsAbstract || t.IsInterface) continue;
                try
                {
                    var cap = (ICapability)Activator.CreateInstance(t)!;
                    caps.Add(cap);
                    logger.LogInformation("Loaded plugin capability '{Id}' from {Asm}.",
                        cap.Descriptor.Id, asm.GetName().Name);
                }
                catch (Exception ex)
                {
                    logger.LogWarning(ex, "Failed to instantiate plugin capability {Type}; skipping.", t.FullName);
                }
            }
        }
        return caps;
    }
}
