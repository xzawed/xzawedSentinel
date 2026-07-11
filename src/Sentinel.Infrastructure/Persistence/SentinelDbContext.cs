using Microsoft.EntityFrameworkCore;
using Sentinel.Core.Jobs;
namespace Sentinel.Infrastructure.Persistence;

public sealed class SentinelDbContext(DbContextOptions<SentinelDbContext> options) : DbContext(options)
{
    public DbSet<JobRun> JobRuns => Set<JobRun>();
    public DbSet<ReportRecord> Reports => Set<ReportRecord>();
    public DbSet<SeenSender> SeenSenders => Set<SeenSender>();

    protected override void OnModelCreating(ModelBuilder b)
    {
        b.Entity<JobRun>(e =>
        {
            e.HasKey(x => x.Id);
            e.Property(x => x.CapabilityId).IsRequired();
            e.Property(x => x.Status).HasConversion<string>(); // enum→text 가독성
            e.HasIndex(x => x.CreatedAtTicks);
        });
        b.Entity<ReportRecord>(e =>
        {
            e.HasKey(x => x.Id);
            e.Property(x => x.PayloadJson).IsRequired();
            e.HasIndex(x => x.CreatedAt);
        });
        b.Entity<SeenSender>(e =>
        {
            e.HasKey(x => x.Address);
            e.Property(x => x.Address).IsRequired();
        });
    }
}
