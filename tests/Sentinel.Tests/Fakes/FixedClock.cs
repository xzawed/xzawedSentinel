using Sentinel.Core.Jobs;
namespace Sentinel.Tests.Fakes;
public sealed class FixedClock(DateTimeOffset now) : IClock { public DateTimeOffset Now { get; set; } = now; }
