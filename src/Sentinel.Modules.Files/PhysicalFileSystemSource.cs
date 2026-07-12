namespace Sentinel.Modules.Files;

/// <summary>System.IO 기반 디렉터리 열거. 읽기 전용(내용 미접근). System.IO 타입은 이 클래스 밖으로 노출 안 함.</summary>
public sealed class PhysicalFileSystemSource : IFileSystemSource
{
    public Task<FileScanResult> ScanAsync(string path, bool recursive, int maxFiles, CancellationToken ct = default)
    {
        if (!Directory.Exists(path)) throw new DirectoryNotFoundException($"Directory not found: {path}");

        // 한 레벨씩(비재귀) 열거하고 하위 디렉터리는 직접 스택으로 순회한다. 이렇게 하면
        // 취소를 '디렉터리마다' 관찰할 수 있다 — 파일이 하나도 없는 거대한 트리에서도 즉시 취소된다.
        // (예전엔 RecurseSubdirectories로 한 번에 열거해 취소를 파일 루프에서만 관찰 → 빈 트리에서 놓침.)
        var opts = new EnumerationOptions
        {
            IgnoreInaccessible = true,             // 권한 없는 항목은 스킵(전체 실패 방지)
            RecurseSubdirectories = false,         // 재귀는 아래 스택으로 직접 처리
            AttributesToSkip = FileAttributes.ReparsePoint,   // 심링크/정션 미추적(루프 방지)
        };

        var files = new List<FileEntry>();
        var stack = new Stack<string>();
        stack.Push(path);

        while (stack.Count > 0)
        {
            ct.ThrowIfCancellationRequested();   // 디렉터리마다 취소 관찰
            var dir = stack.Pop();

            // 하위 디렉터리는 이제 각자 열거의 '루트'라 IgnoreInaccessible이 not-found/access-denied를 못 막는다.
            // (예전 RecurseSubdirectories 열거는 재귀 중 사라지거나 접근 불가한 하위 디렉터리를 조용히 건너뛰었다.)
            // 그 관용성을 복원한다: 순회 중 사라졌거나(TOCTOU) 접근 불가한 하위 디렉터리는 스킵. 루트의 문제는 전파.
            // 예외는 열거 지연(MoveNext) 중 던져지므로 foreach 자체를 감싼다.
            try
            {
                if (ScanFiles(dir, opts, maxFiles, files, ct))
                    return Task.FromResult(new FileScanResult(files, true));   // 상한 도달 → truncated

                if (recursive)
                    foreach (var sub in Directory.EnumerateDirectories(dir, "*", opts))   // 리파스포인트는 opts가 스킵
                        stack.Push(sub);
            }
            catch (Exception ex) when (!ReferenceEquals(dir, path) && ex is DirectoryNotFoundException or UnauthorizedAccessException)
            {
                // 순회 도중 사라졌거나 접근 불가한 하위 디렉터리 → 건너뛴다(전체 스캔 실패 방지).
            }
        }

        return Task.FromResult(new FileScanResult(files, false));
    }

    /// <summary>한 디렉터리(비재귀)의 파일을 files에 추가한다. maxFiles에 도달하면 true(truncated) 반환.</summary>
    private static bool ScanFiles(string dir, EnumerationOptions opts, int maxFiles, List<FileEntry> files, CancellationToken ct)
    {
        foreach (var full in Directory.EnumerateFiles(dir, "*", opts))
        {
            ct.ThrowIfCancellationRequested();
            if (files.Count >= maxFiles) return true;
            FileInfo info;
            try { info = new FileInfo(full); } catch { continue; }   // 열거 후 사라진 파일 등은 스킵
            files.Add(new FileEntry(full, info.Name, info.Extension, SafeLength(info),
                new DateTimeOffset(info.LastWriteTimeUtc, TimeSpan.Zero)));
        }
        return false;
    }

    private static long SafeLength(FileInfo info) { try { return info.Length; } catch { return 0; } }
}
