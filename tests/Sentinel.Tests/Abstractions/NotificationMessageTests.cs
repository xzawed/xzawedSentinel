using Sentinel.Abstractions;
using Xunit;

namespace Sentinel.Tests.Abstractions;

public class NotificationMessageTests
{
    [Fact]
    public void NotificationMessage_holds_text()
    {
        var msg = new NotificationMessage("hello");
        Assert.Equal("hello", msg.Text);
    }
}
