using System.Globalization;
using System.Security.Cryptography;
using System.Text;

namespace Nexus;

// Read the exact bytes signed by scripts/stable-release.ps1. Neither a server
// nor a browser can choose the signing key, repository, platform or file names.
internal sealed record WindowsReleaseProof(Version Version,string Commit,long Id,string SetupHash,string ZipHash,string SumsHash)
{
    // Public SubjectPublicKeyInfo from Assets/ReleaseSigner.cer. The standalone
    // server bundle never contains the desktop resources or a signing secret.
    const string PublicKey="MIIBojANBgkqhkiG9w0BAQEFAAOCAY8AMIIBigKCAYEApI1vfUsOLyV6EBrmLhqH0tQAdCAUyCoDO/3jkoCp+T3JnXEhgWlY0S21mT1PrUhmwpmet60V+dLmh1UGuuNrheTlPD4FXUFANgtgDMjfm1nt4KIFo6fz2lnx7T78qYY87vgH0ZsfP0l34c1XM3epbqhqoSjY8H+SPnARzd8GGVIIouI/bYHJv05T3kg/oX3jO7s6Ck5fNYlbOKCwX1CyJd681I2cWbvYi2edZpjexzpSJpaz1WiHToqsJGLrDl2Q/5eyrN8fTJVD8zOTtC1WlNAof9YSClxrT0ogiNAQMAeg6oOsI9vDlqB4GuL6xFi0IUqnQ+pp1QFg18vUQoJW/3PoLnUDY6OopKYYtxr7Em/g/nfN8ySjr/jw8topUIu2VPxZa16MhmLDdRjVih1gXH/yM6szWEA+LJWLpiRe/iudS1siWg31Be47FlGoywcirL01FB8JDdkCOfOlvwXPte3LySsu3ESw6Bm0xdOJz6QGa5zw+M+UzsQOfdkF0pd1AgMBAAE=";
    internal string Setup=>$"WS-Nexus-{Version}-Windows-x64-Setup.exe";
    internal string Zip=>$"WS-Nexus-{Version}-Windows-x64.zip";
    // Releases moved to the Workbench repository after this version. The first
    // proof line names the signing protocol and keeps its original value.
    static readonly Version LastDesktopRelease=new(0,4,3);
    internal const string Sums="SHA256SUMS.txt";
    internal const long MaxBytes=1024L*1024*1024;

    internal static WindowsReleaseProof Verify(byte[] proof,byte[] signature)
    {
        using var publisher=RSA.Create();
        publisher.ImportSubjectPublicKeyInfo(Convert.FromBase64String(PublicKey),out _);
        return Verify(proof,signature,publisher);
    }

    internal static WindowsReleaseProof Verify(byte[] proof,byte[] signature,RSA publisher)
    {
        static InvalidDataException Invalid()=>new("正式版证明、发布者签名或附件列表不匹配。");
        if(proof.Length is <1 or >4096 || signature.Length!=publisher.KeySize/8 ||
            !publisher.VerifyData(proof,signature,HashAlgorithmName.SHA256,RSASignaturePadding.Pss) ||
            proof.Any(b=>b!='\n' && (b<32 || b>126))) throw Invalid();
        var lines=Encoding.ASCII.GetString(proof).Split('\n');
        if(lines.Length!=8 ||
            !long.TryParse(lines[2],NumberStyles.None,CultureInfo.InvariantCulture,out var id) || id<=0 ||
            id.ToString(CultureInfo.InvariantCulture)!=lines[2] || !lines[3].StartsWith('v') ||
            !System.Version.TryParse(lines[3][1..],out var version) || version.Build<0 || version.Revision!=-1 ||
            lines[3]!="v"+version || version<new Version(0,4,1) ||
            lines[1]!=(version>LastDesktopRelease?"vincent12233/WS-Nexus-Workbench":"vincent12233/WS-Nexus-Desktop") ||
            lines[0]!=(version==new Version(0,4,1)?"WS-Nexus-Desktop/stable/v1":"WS-Nexus-Desktop/stable/signpath/v2") ||
            lines[4].Length!=40 || !lines[4].All(char.IsAsciiHexDigitLower))throw Invalid();
        static string Digest(string row,string filename)
        {
            var prefix=filename+" sha256:";
            if(row.Length!=prefix.Length+64 || !row.StartsWith(prefix,StringComparison.Ordinal) ||
                !row[prefix.Length..].All(char.IsAsciiHexDigitLower))throw Invalid();
            return row[prefix.Length..];
        }
        var stem=$"WS-Nexus-{version}-Windows-x64";
        return new(version,lines[4],id,Digest(lines[5],stem+"-Setup.exe"),Digest(lines[6],stem+".zip"),Digest(lines[7],Sums));
    }
}
