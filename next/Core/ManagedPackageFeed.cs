using System.Security.Cryptography;

namespace Nexus;

// Only the desktop has device credentials. The standalone release verifier
// shares the parser, but has no dependency on settings, SQLCipher or devices.
internal sealed partial class PackageFeed
{
    // The handler enforces the same origin policy as management sync. The
    // feed owns this client and sets separate metadata and transfer deadlines.
    internal PackageFeed(string origin):this(WebAdminClient.SecureHandler(),Signer(),origin) { }

    internal PackageFeed(HttpMessageHandler handler,RSAParameters key,string origin):this(handler,key)
    {
        service=WebAdminClient.Origin(origin)+"/api/downloads/windows";
    }
}
