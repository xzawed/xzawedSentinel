using Sentinel.Modules.Mail;
using Xunit;

namespace Sentinel.Tests.Mail;

public class MailHeaderTests
{
    [Theory]
    [InlineData("Alice@Example.COM", "example.com")]
    [InlineData("bob@sub.mail.co.kr", "sub.mail.co.kr")]
    public void FromAddress_extracts_lowercased_domain(string addr, string expectedDomain)
    {
        var h = MailHeader.FromAddress(addr, "hi", DateTimeOffset.UtcNow);
        Assert.Equal(expectedDomain, h.SenderDomain);
        Assert.Equal(addr, h.SenderAddress);
    }

    [Fact]
    public void FromAddress_null_address_yields_null_domain()
    {
        var h = MailHeader.FromAddress(null, "s", null);
        Assert.Null(h.SenderAddress);
        Assert.Null(h.SenderDomain);
    }

    [Fact]
    public void FromAddress_malformed_no_at_yields_null_domain()
    {
        var h = MailHeader.FromAddress("not-an-email", "s", null);
        Assert.Null(h.SenderDomain);
    }

    [Fact]
    public void FromAddress_trailing_at_yields_null_domain()
    {
        var h = MailHeader.FromAddress("a@", "s", null);
        Assert.Null(h.SenderDomain);
    }

    [Fact]
    public void FromAddress_leading_at_yields_domain()
    {
        var h = MailHeader.FromAddress("@example.com", "s", null);
        Assert.Equal("example.com", h.SenderDomain);
    }
}
