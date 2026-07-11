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
