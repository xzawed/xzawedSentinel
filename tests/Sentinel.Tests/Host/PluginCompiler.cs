using System.Reflection;
using Microsoft.CodeAnalysis;
using Microsoft.CodeAnalysis.CSharp;
using Sentinel.Abstractions;

namespace Sentinel.Tests.Host;

/// <summary>Roslyn으로 Sentinel.Abstractions를 참조하는 최소 플러그인 DLL을 임시 폴더에 컴파일한다.
/// 실 DLL을 ALC로 로드해 공유 계약(타입 동일성)을 실증하기 위한 테스트 헬퍼.</summary>
internal static class PluginCompiler
{
    private const string HelloPluginSource = """
        using System.Text.Json;
        using System.Threading;
        using System.Threading.Tasks;
        using Sentinel.Abstractions;

        namespace HelloPlugin;

        public sealed class HelloCapability : ICapability
        {
            public CapabilityDescriptor Descriptor { get; } =
                new("plugin.hello", "Hello", "sample plugin capability.", SchemaBuilder.Object());

            public Task<CapabilityResult> ExecuteAsync(CapabilityContext ctx, JsonElement input, CancellationToken ct)
                => Task.FromResult(CapabilityResult.Ok(
                    JsonSerializer.SerializeToElement(new { message = "hello from plugin" })));
        }
        """;

    /// <summary>plugin.hello capability를 담은 DLL을 새 임시 폴더에 컴파일하고 그 폴더 경로를 반환한다.</summary>
    public static string CompileHelloPluginToTempDir()
    {
        var dir = Path.Combine(Path.GetTempPath(), $"sentinel-plugin-{Guid.NewGuid():N}");
        Directory.CreateDirectory(dir);

        var references = BuildReferences();
        var syntaxTree = CSharpSyntaxTree.ParseText(HelloPluginSource);
        var compilation = CSharpCompilation.Create(
            assemblyName: "HelloPlugin",
            syntaxTrees: new[] { syntaxTree },
            references: references,
            options: new CSharpCompilationOptions(OutputKind.DynamicallyLinkedLibrary));

        var dllPath = Path.Combine(dir, "HelloPlugin.dll");
        var result = compilation.Emit(dllPath);
        if (!result.Success)
        {
            var diagnostics = string.Join(Environment.NewLine,
                result.Diagnostics.Where(d => d.Severity == DiagnosticSeverity.Error));
            throw new InvalidOperationException($"Plugin compilation failed:{Environment.NewLine}{diagnostics}");
        }
        return dir;
    }

    /// <summary>HelloPlugin.dll 컴파일 + 플러그인 폴더에 host의 Sentinel.Abstractions.dll 사본과
    /// 그것을 런타임 의존성으로 나열한 HelloPlugin.deps.json을 함께 배치한다. 이러면
    /// AssemblyDependencyResolver가 로컬 Abstractions 사본을 해석할 수 있게 되어, PluginLoadContext의
    /// 공유 계약 가드(Shared)가 없으면 두 번째 사본이 로드되어 타입 동일성이 깨지는 시나리오를 만든다.
    /// (가드가 있으면 host 사본이 강제돼 타입 동일성 유지.)</summary>
    public static string CompileHelloPluginWithLocalAbstractions()
    {
        var dir = CompileHelloPluginToTempDir();
        // 플러그인 폴더에 계약 어셈블리 사본을 심는다(플러그인이 자기 사본을 동봉한 상황 모사).
        File.Copy(typeof(ICapability).Assembly.Location, Path.Combine(dir, "Sentinel.Abstractions.dll"), overwrite: true);
        // deps.json이 있어야 AssemblyDependencyResolver가 로컬 사본을 해석한다(없으면 항상 null).
        var deps = """
            {
              "runtimeTarget": { "name": ".NETCoreApp,Version=v10.0", "signature": "" },
              "compilationOptions": {},
              "targets": {
                ".NETCoreApp,Version=v10.0": {
                  "HelloPlugin/1.0.0": {
                    "dependencies": { "Sentinel.Abstractions": "1.0.0" },
                    "runtime": { "HelloPlugin.dll": {} }
                  },
                  "Sentinel.Abstractions/1.0.0": {
                    "runtime": { "Sentinel.Abstractions.dll": {} }
                  }
                }
              },
              "libraries": {
                "HelloPlugin/1.0.0": { "type": "project", "serviceable": false, "sha512": "" },
                "Sentinel.Abstractions/1.0.0": { "type": "reference", "serviceable": false, "sha512": "" }
              }
            }
            """;
        File.WriteAllText(Path.Combine(dir, "HelloPlugin.deps.json"), deps);
        return dir;
    }

    private static IReadOnlyList<MetadataReference> BuildReferences()
    {
        var refs = new List<MetadataReference>();
        // TPA 목록 = 런타임의 신뢰 플랫폼 어셈블리(System.*, netstandard 등).
        if (AppContext.GetData("TRUSTED_PLATFORM_ASSEMBLIES") is string tpa)
        {
            foreach (var path in tpa.Split(Path.PathSeparator))
                if (!string.IsNullOrEmpty(path) && File.Exists(path))
                    refs.Add(MetadataReference.CreateFromFile(path));
        }
        // 공유 계약 어셈블리(host의 사본).
        refs.Add(MetadataReference.CreateFromFile(typeof(ICapability).Assembly.Location));
        return refs;
    }
}
