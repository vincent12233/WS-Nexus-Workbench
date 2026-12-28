using System.Diagnostics;
using System.Net;
using System.Net.Http.Headers;
using System.Net.NetworkInformation;
using System.Net.Sockets;
using System.Text.Json;
using Microsoft.Data.Sqlite;
using Nexus.WebProtocol;

namespace Nexus;

// The desktop is an outbound client only. All workspace reads/writes happen
// during dispatch; network waits never hold the WhatsApp pump's serial lock.
internal sealed class WebAdminClient(HttpClient? transport=null)
{
    internal const string DefaultOrigin="https://nexus-admin-production-25c847e2.up.railway.app";
    sealed record Link(string Origin,string Token,int Revision,bool Detailed=false,Entitlement? License=null);
    sealed record DeviceError(string Error,string Code);
    sealed record Reply(Link? Link,Preferences? Settings,string Error,bool Revoked=false);
    internal static SocketsHttpHandler SecureHandler()=>new() {
        AllowAutoRedirect=false, UseCookies=false, UseProxy=false, ConnectCallback=Connect,
        PooledConnectionLifetime=TimeSpan.FromMinutes(3)
    };
    static readonly HttpClient Client=new(SecureHandler()) {Timeout=TimeSpan.FromSeconds(15),MaxResponseContentBufferSize=8192};
    static readonly object Scope=new {service="web-management-v1"};
    static string FileName(SqliteConnection db)=>db.DataSource+".web-admin.sealed";
    CancellationTokenSource? cancellation;
    Task<Reply>? pending;
    DateTimeOffset? last;
    string error="";
    static bool Local(IPAddress ip)
    {
        if(ip.IsIPv4MappedToIPv6)ip=ip.MapToIPv4();
        return IPAddress.IsLoopback(ip) || ip.Equals(IPAddress.Any) || ip.Equals(IPAddress.IPv6Any) ||
            ip.IsIPv6LinkLocal || ip.IsIPv6Multicast ||
            ip.AddressFamily==AddressFamily.InterNetwork && ip.GetAddressBytes() is [169,254,_,_];
    }

    internal static string Origin(string raw)
    {
        if(!raw.StartsWith("https://",StringComparison.OrdinalIgnoreCase) ||
            raw.Any(c=>char.IsControl(c)||char.IsWhiteSpace(c)||c is '\\' or '@' or '%' or '?' or '#') ||
            raw.AsSpan(8).TrimEnd('/').Contains('/') || !Uri.TryCreate(raw,UriKind.Absolute,out var uri) ||
            uri.HostNameType is not (UriHostNameType.Dns or UriHostNameType.IPv4 or UriHostNameType.IPv6) ||
            uri.PathAndQuery!="/" || uri.Port<=0 || uri.IsLoopback ||
            uri.HostNameType==UriHostNameType.Dns && (!uri.IdnHost.TrimEnd('.').Contains('.') ||
                uri.IdnHost.TrimEnd('.').EndsWith(".localhost",StringComparison.OrdinalIgnoreCase)) ||
            IPAddress.TryParse(uri.DnsSafeHost,out var ip) && Local(ip))
            throw new ArgumentException("请输入远程 Web 管理服务器的 HTTPS 根地址。");
        return uri.GetLeftPart(UriPartial.Authority);
    }

    static async ValueTask<Stream> Connect(SocketsHttpConnectionContext context,CancellationToken ct)
    {
        var target=context.DnsEndPoint;
        var addresses=await Dns.GetHostAddressesAsync(target.Host,ct);
        var own=NetworkInterface.GetAllNetworkInterfaces().SelectMany(n=>n.GetIPProperties().UnicastAddresses)
            .Select(x=>x.Address).ToHashSet();
        var remote=addresses.Where(ip=>!Local(ip) && !own.Contains(ip.IsIPv4MappedToIPv6?ip.MapToIPv4():ip)).ToArray();
        if(remote.Length==0)throw new HttpRequestException();
        var socket=new Socket(SocketType.Stream,ProtocolType.Tcp){NoDelay=true};
        try
        {
            await socket.ConnectAsync(remote,target.Port,ct);
            return new NetworkStream(socket,ownsSocket:true);
        }
        catch {socket.Dispose();throw;}
    }

    static Link? Read(SqliteConnection db)
    {
        var link=DeviceImport.LoadPlan<Link>(db,Scope,FileName(db));
        return link!=null && Wire.Secret(link.Token,43) && link.Revision>0 &&
            Origin(link.Origin)==link.Origin ? link : null;
    }
    // The UI can request a download, but never sees this bearer or chooses
    // the destination. Only the encrypted local pairing supplies both values.
    internal static (string Origin,string Token)? DownloadAccess(SqliteConnection db)=>
        Read(db) is {} link && !(link.License?.ExpiresAt<=DateTimeOffset.UtcNow) ? (link.Origin,link.Token) : null;

    object State(Link? link)=>new {
        connected=link!=null,origin=link?.Origin??"",revision=link?.Revision??0,lastSuccess=last,
        pending=pending!=null,error,detailed=link?.Detailed??false,license=link?.License,
        graceEnded=link?.License is {ExpiresAt:{} expires} license &&
            DateTimeOffset.UtcNow>=expires.AddHours(license.GraceHours)
    };

    public void Stop()
    {
        cancellation?.Cancel();
        cancellation?.Dispose();
        cancellation=null;
        pending=null;
        last=null;
        error="";
    }

    public object Run(SqliteConnection db,string action,JsonElement args,Func<bool,Snapshot> snapshot)
    {
        var link=Read(db);
        switch(action)
        {
            case "webAdmin.state":return State(link);
            case "webAdmin.reporting":
                if(link?.License==null || pending!=null || !args.Flag("confirm"))
                    throw new InvalidOperationException("请等待当前同步结束后，再确认调整渠道上报。");
                var change=link with {Detailed=args.Flag("enabled")};
                DeviceImport.SavePlan(db,Scope,FileName(db),change);
                new ModuleDb(db).Log("Web 管理",change.Detailed?"开启渠道汇总":"关闭渠道汇总");
                return State(change);
            case "webAdmin.openDefault":
            case "webAdmin.open":
                // Never pass an address provided by the WebView to the OS shell.
                var target=action=="webAdmin.openDefault" ? DefaultOrigin :
                    link?.Origin??throw new InvalidOperationException("请先配对远程服务器。");
                try {using var browser=Process.Start(new ProcessStartInfo(target){UseShellExecute=true});}
                catch {throw new InvalidOperationException("请在浏览器中打开已配对的管理地址。");}
                return new {};
            case "webAdmin.disconnect":
                if(!args.Flag("confirm"))throw new InvalidOperationException("请先确认断开管理。");
                Stop();
                File.Delete(FileName(db));
                new ModuleDb(db).Log("Web 管理","已在桌面端解除配对");
                if(link!=null)_=Task.Run(()=>Disconnect(link));
                return State(null);
            case "webAdmin.pair":
                if(pending!=null || link!=null)throw new InvalidOperationException("已有管理连接，请先断开。");
                string origin=Origin(args.Text("origin",320));
                string code=args.Text("code",32);
                if(!args.Flag("confirm") || !Wire.Secret(code,32))throw new ArgumentException("请确认授权并填写有效的配对码。");
                Start(null,origin,code,snapshot(false),ManagedOptions.Read(new ModuleDb(db)),args.Flag("detailed"));
                return State(null);
            case "webAdmin.sync":
                object? options=null;
                if(pending?.IsCompleted==true)
                {
                    var result=pending.GetAwaiter().GetResult();
                    pending=null;
                    cancellation!.Dispose();
                    cancellation=null;
                    error=result.Error;
                    if(result.Revoked)
                    {
                        File.Delete(FileName(db));
                        new ModuleDb(db).Log("Web 管理","服务器已撤销配对");
                        link=null;
                        last=null;
                    }
                    else if(result.Link is {} next && result.Settings is {} settings)
                    {
                        options=ManagedOptions.Apply(db,new Policy(next.Revision,settings));
                        if(link!=next)
                        {
                            DeviceImport.SavePlan(db,Scope,FileName(db),next);
                            if(link==null)new ModuleDb(db).Log("Web 管理","已配对远程服务器");
                        }
                        link=next;
                        last=DateTimeOffset.UtcNow;
                    }
                }
                else if(pending==null && link!=null)
                    Start(link,link.Origin,null,snapshot(link.Detailed && link.License!=null),ManagedOptions.Read(new ModuleDb(db)),link.Detailed);
                return new {state=State(link),options};
            default:throw new ArgumentException("没有这项 Web 管理操作。");
        }
    }

    void Start(Link? link,string origin,string? code,Snapshot snapshot,Preferences settings,bool detail)
    {
        if(!snapshot.Valid() || !settings.Valid())throw new InvalidOperationException("请先检查工作区偏好和设备状态。");
        error="";
        cancellation=new CancellationTokenSource(TimeSpan.FromSeconds(18));
        var ct=cancellation.Token;
        pending=Task.Run(()=>Exchange(link,origin,code,snapshot,settings,detail,ct));
    }

    async Task<HttpResponseMessage> Send(string origin,string path,string? token,object body,CancellationToken ct)
    {
        using var req=new HttpRequestMessage(HttpMethod.Post,origin+"/device/"+path);
        req.Headers.Add("X-Nexus-Management","2");
        if(token!=null)req.Headers.Authorization=new AuthenticationHeaderValue("Bearer",token);
        req.Content=new ByteArrayContent(JsonSerializer.SerializeToUtf8Bytes(body,Wire.Json));
        req.Content.Headers.ContentType=new MediaTypeHeaderValue("application/json");
        return await (transport??Client).SendAsync(req,ct);
    }

    async Task Disconnect(Link link)
    {
        try {using var response=await Send(link.Origin,"disconnect",link.Token,new {},CancellationToken.None);}
        catch(Exception) { /* Local removal is final even if the server is offline. */ }
    }

    async Task<Reply> Exchange(Link? link,string origin,string? code,Snapshot status,Preferences current,bool detail,CancellationToken ct)
    {
        try
        {
            using var response=link==null ?
                await Send(origin,"pair",null,new Enrollment(code!,status,current),ct) :
                await Send(origin,"sync",link.Token,new Report(status,link.Revision),ct);
            if(response.StatusCode==HttpStatusCode.Unauthorized)
            {
                if(link==null)return new(null,null,"配对码无效或已过期，请重新生成。");
                // An ingress or SSO challenge can also return 401. Only an explicit
                // revocation from the management service may clear the sealed link.
                if(response.Content.Headers.ContentType?.MediaType=="application/json")
                {
                    var body=await response.Content.ReadAsByteArrayAsync(ct);
                    try
                    {
                        if(body.Length<=8192 && JsonSerializer.Deserialize<DeviceError>(body,Wire.Json)?.Code=="device_revoked")
                            return new(null,null,"设备授权已失效，请重新配对。",true);
                    }
                    catch(JsonException) { /* Preserve the link on unrecognized gateway responses. */ }
                }
                return new(null,null,"管理服务认证失败，已保留配对。请检查网关或设备授权。");
            }
            if(response.StatusCode is HttpStatusCode.Forbidden or HttpStatusCode.Conflict &&
                response.Content.Headers.ContentType?.MediaType=="application/json")
            {
                var rejection=await response.Content.ReadAsByteArrayAsync(ct);
                if(rejection.Length<=8192 && JsonSerializer.Deserialize<DeviceError>(rejection,Wire.Json) is {} problem)
                {
                    if(problem.Code=="subscription_expired")return new(null,null,"企业授权已到期，请联系管理员续期。仍可在本机工作、备份和导出资料。");
                    if(problem.Code=="device_limit")return new(null,null,"企业设备名额已满，请联系管理员释放名额。");
                }
            }
            if(response.StatusCode!=HttpStatusCode.OK || response.Content.Headers.ContentType?.MediaType!="application/json")
                return new(null,null,"管理服务器未接受请求，请核对服务地址和配置。");
            var bytes=await response.Content.ReadAsByteArrayAsync(ct);
            if(bytes.Length>8192)throw new JsonException();
            if(link==null)
            {
                var paired=JsonSerializer.Deserialize<Paired>(bytes,Wire.Json)??throw new JsonException();
                if(paired.License?.Valid()==false || !Wire.Secret(paired.Token,43) || paired.Revision!=1 || paired.Settings!=current)throw new JsonException();
                return new(new Link(origin,paired.Token,1,detail,paired.License),paired.Settings,"");
            }
            var policy=JsonSerializer.Deserialize<Policy>(bytes,Wire.Json)??throw new JsonException();
            if(!policy.Settings.Valid() || policy.Revision<link.Revision || policy.License?.Valid()==false || link.License!=null && policy.License==null)throw new JsonException();
            return new(link with {Revision=policy.Revision,License=policy.License},policy.Settings,"");
        }
        catch(JsonException){return new(null,null,"管理服务器返回的设置无效，本次未应用。");}
        catch(Exception){return new(null,null,"无法连接管理服务器，请检查网络、域名和 HTTPS 证书。");}
    }
}
