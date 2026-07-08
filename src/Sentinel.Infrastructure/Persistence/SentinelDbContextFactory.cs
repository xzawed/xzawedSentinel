using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Design;
namespace Sentinel.Infrastructure.Persistence;

/// <summary>design-time 전용: dotnet ef가 Host 프로젝트 없이 컨텍스트를 생성할 수 있게 한다.</summary>
public sealed class SentinelDbContextFactory : IDesignTimeDbContextFactory<SentinelDbContext>
{
    public SentinelDbContext CreateDbContext(string[] args)
    {
        var opts = new DbContextOptionsBuilder<SentinelDbContext>()
            .UseSqlite($"Data Source={SentinelDbPath.Default()}").Options;
        return new SentinelDbContext(opts);
    }
}
