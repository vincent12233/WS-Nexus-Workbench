using System.Collections.Concurrent;
using System.Net;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Threading.RateLimiting;
using Microsoft.AspNetCore.HttpOverrides;
using Microsoft.AspNetCore.RateLimiting;
using Nexus.WebAdmin;
using Nexus.WebProtocol;

static string? Env(string key)=>Environment.GetEnvironmentVariable("NEXUS_WEB_"+key);
static string? Secret(string key)=>Env(key+"_FILE") is {} path ? File.ReadAllText(path).TrimEnd('\r','\n') : Env(key);

if(!Uri.TryCreate(Env("ORIGIN"),UriKind.Absolute,out var origin) || origin.Scheme!="https" ||
    origin.UserInfo!="" || origin.PathAndQuery!="/" || origin.Fragment!="")
    throw new InvalidOperationException("NEXUS_WEB_ORIGIN 必须是独立的 HTTPS 站点根地址。");
var canonical=origin.GetLeftPart(UriPartial.Authority);
var folder=Env("DATA");
if(string.IsNullOrWhiteSpace(folder) || !Path.IsPathFullyQualified(folder))
    throw new InvalidOperationException("请使用 NEXUS_WEB_DATA 指定独立的持久目录。");
var sessions=new Sessions(Secret("PASSWORD"));
var key=Secret("DATA_KEY");
if(string.IsNullOrWhiteSpace(key) || key.Length<32 || key==Secret("PASSWORD"))
    throw new InvalidOperationException("请单独配置至少 32 个字符的数据库密钥。");
var edge=Env("EDGE_TLS")=="1";
if(edge && Env("PROXY_IP")!=null)throw new InvalidOperationException("请仅选择一种 TLS 代理模式。");

var builder=WebApplication.CreateBuilder(args);
if(int.TryParse(Environment.GetEnvironmentVariable("PORT"),out var port) && port is >0 and <=65535 &&
    Environment.GetEnvironmentVariable("ASPNETCORE_URLS")==null)builder.WebHost.UseUrls($"http://+:{port}");
builder.WebHost.ConfigureKestrel(o=>{o.AddServerHeader=false;o.Limits.MaxRequestBodySize=16384;});
builder.Logging.AddFilter("Microsoft.AspNetCore.Hosting.Diagnostics",LogLevel.Warning);
builder.Services.AddRateLimiter(options=>{
    options.RejectionStatusCode=429;
    foreach(var (name,limit) in new[]{("login",8),("pair",20),("sync",2400)})
        options.AddPolicy(name,ctx=>RateLimitPartition.GetFixedWindowLimiter(
            ctx.Connection.RemoteIpAddress?.ToString()??"unknown",
            _=>new FixedWindowRateLimiterOptions{Window=TimeSpan.FromMinutes(1),PermitLimit=limit}));
});
var app=builder.Build();
var webRoot=Path.GetFullPath(app.Environment.WebRootPath??Path.Combine(app.Environment.ContentRootPath,"wwwroot"));
if(Path.GetRelativePath(webRoot,folder).Split(Path.DirectorySeparatorChar)[0]!="..")
    throw new InvalidOperationException("持久目录必须位于 Web 公共目录之外。");
using var db=new Store(folder,key);
if(Env("PROXY_IP") is {} address)
{
    var proxy=new ForwardedHeadersOptions {
        ForwardedHeaders=ForwardedHeaders.XForwardedFor|ForwardedHeaders.XForwardedProto,ForwardLimit=1
    };
    proxy.KnownIPNetworks.Clear();
    proxy.KnownProxies.Clear();
    proxy.KnownProxies.Add(IPAddress.Parse(address));
    app.UseForwardedHeaders(proxy);
}

app.Use(async (ctx,next)=>{
    var req=ctx.Request;
    var h=ctx.Response.Headers;
    h.CacheControl="no-store";
    h.ContentSecurityPolicy="default-src 'self'; frame-ancestors 'none'; object-src 'none'; base-uri 'none'; form-action 'self'; img-src 'self' data:";
    h.XContentTypeOptions="nosniff";
    h["Referrer-Policy"]="no-referrer";
    h["Permissions-Policy"]="camera=(), microphone=(), geolocation=()";
    h["Cross-Origin-Resource-Policy"]="same-origin";
    // Container probes see no device, administrator or configuration data.
    if(req.Path=="/healthz" && (HttpMethods.IsGet(req.Method)||HttpMethods.IsHead(req.Method)))
    {
        ctx.Response.StatusCode=200;
        return;
    }
    // Opt-in for a managed private ingress which terminates TLS and replaces
    // X-Forwarded-Proto. Never deploy this mode on a directly reachable port.
    var secure=req.IsHttps || edge && req.Headers["X-Forwarded-Proto"].ToString()=="https";
    if(!secure || !string.Equals("https://"+req.Host.Value,canonical,StringComparison.OrdinalIgnoreCase))
    {
        ctx.Response.StatusCode=400;
        return;
    }
    h.StrictTransportSecurity="max-age=31536000";
    try
    {
        if(HttpMethods.IsPost(req.Method))
        {
            if(!req.HasJsonContentType() || req.QueryString.HasValue)throw new ApiError(400,"仅支持 JSON 请求。");
            if(req.Path.StartsWithSegments("/api") && (req.Headers.Origin.ToString()!=canonical ||
                req.Headers["X-Nexus-Web"].ToString()!="1"))throw new ApiError(403,"请在管理网站内操作。");
            if(req.Path.StartsWithSegments("/device") && req.Headers.ContainsKey("Origin"))
                throw new ApiError(403,"设备接口仅供桌面端使用。");
        }
        await next(ctx);
    }
    catch(Exception e) when(!ctx.Response.HasStarted && !ctx.RequestAborted.IsCancellationRequested)
    {
        var (code,error)=e switch {
            ApiError a=>(a.Status,a.Message),
            BadHttpRequestException b=>(b.StatusCode,"请求无效。"),
            JsonException or ArgumentException=>(400,"请检查请求字段。"),
            _=>(500,"服务暂时不可用，请稍后重试。")
        };
        if(code==500)app.Logger.LogError("Web admin failed ({Type})",e.GetType().Name);
        ctx.Response.StatusCode=code;
        if(e is ApiError {Reason:{} reason})await ctx.Response.WriteAsJsonAsync(new {error,code=reason});
        else await ctx.Response.WriteAsJsonAsync(new {error});
    }
});
app.UseDefaultFiles();
app.UseStaticFiles();
app.UseRouting();
app.UseRateLimiter();

static async Task<T> Body<T>(HttpContext c) where T:class =>
    await JsonSerializer.DeserializeAsync<T>(c.Request.Body,Wire.Json,c.RequestAborted)??throw new JsonException();

static string Device(HttpContext c)
{
    var value=c.Request.Headers.Authorization.ToString();
    if(!value.StartsWith("Bearer ",StringComparison.Ordinal) || !Wire.Secret(value[7..],43))
        throw new ApiError(401,"请重新配对设备。");
    return Secrets.Hash(value[7..]);
}

app.MapGet("/api/session",(HttpContext c)=>new {authenticated=sessions.Has(c)});
app.MapPost("/api/login",async (HttpContext c)=>{
    sessions.Create(c,(await Body<Login>(c)).Password);
    return db.AccountEvent("login");
}).RequireRateLimiting("login");
app.MapPost("/api/logout",async (HttpContext c)=>{
    sessions.Require(c);
    await Body<EmptyRequest>(c);
    sessions.End(c);
    return db.AccountEvent("logout");
});
app.MapGet("/api/dashboard",(HttpContext c)=>{sessions.Require(c);return db.Dashboard();});
app.MapPost("/api/invitations",async (HttpContext c)=>{sessions.Require(c);return db.Invite(await Body<Invitation>(c));});
app.MapPost("/api/revoke",async (HttpContext c)=>{sessions.Require(c);return db.Revoke(await Body<Revoke>(c));});
app.MapPost("/api/settings",async (HttpContext c)=>{sessions.Require(c);return db.Change(await Body<Edit>(c));});
app.MapPost("/device/pair",async (HttpContext c)=>{return db.Pair(await Body<Enrollment>(c));}).RequireRateLimiting("pair");
app.MapPost("/device/sync",async (HttpContext c)=>{return db.Sync(Device(c),await Body<Report>(c));}).RequireRateLimiting("sync");
app.MapPost("/device/disconnect",async (HttpContext c)=>{
    var digest=Device(c);
    await Body<EmptyRequest>(c);
    return db.Disconnect(digest);
}).RequireRateLimiting("sync");
app.Run();

internal sealed class Sessions
{
    const string Cookie="__Host-nexus-admin";
    readonly ConcurrentDictionary<string,DateTimeOffset> active=new();
    readonly byte[] password;
    static byte[] Digest(string value)=>SHA256.HashData(Encoding.UTF8.GetBytes(value));
    static CookieOptions Options()=>new() {Secure=true,HttpOnly=true,SameSite=SameSiteMode.Strict,Path="/",IsEssential=true};
    public Sessions(string? secret)
    {
        if(string.IsNullOrWhiteSpace(secret) || secret.Length is <16 or >512)
            throw new InvalidOperationException("请配置 16 至 512 个字符的独立管理密码。");
        password=Digest(secret);
    }
    static string? Key(HttpContext c)=>c.Request.Cookies[Cookie] is {} value && Wire.Secret(value,43) ? Secrets.Hash(value) : null;
    public bool Has(HttpContext c)=>Key(c) is {} id && active.TryGetValue(id,out var until) && until>DateTimeOffset.UtcNow;
    public void Require(HttpContext c)
    {
        if(!Has(c))throw new ApiError(401,"请重新登录管理网站。");
    }
    public void Create(HttpContext c,string value)
    {
        if(!CryptographicOperations.FixedTimeEquals(password,Digest(value)))throw new ApiError(401,"管理密码不正确。");
        if(Key(c) is {} old)active.TryRemove(old,out _);
        var now=DateTimeOffset.UtcNow;
        foreach(var session in active)if(session.Value<=now)active.TryRemove(session.Key,out _);
        var id=Secrets.New();
        active[Secrets.Hash(id)]=now.AddHours(8);
        c.Response.Cookies.Append(Cookie,id,Options());
    }
    public void End(HttpContext c)
    {
        if(Key(c) is {} id)active.TryRemove(id,out _);
        c.Response.Cookies.Delete(Cookie,Options());
    }
}
