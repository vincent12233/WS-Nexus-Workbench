using System.Net;
using System.Net.Http.Json;
using System.Text;
using System.Text.Json;
using Nexus;
using Nexus.WebProtocol;

internal static class WebAdminChecks
{
    const string Address="https://control.example.test";
    static void Check(bool ok,string label)
    {
        if(!ok)throw new InvalidOperationException("Web 管理测试未通过 · "+label);
    }

    // An address in a message is opened only as it stands there, and only to a plain public name.
    static void Links()
    {
        string? Open(string body,string written,string host)
        {
            try {return MessageLinks.Address(body,written,host);}
            catch(InvalidOperationException) {return null;}
        }
        string Same(string url,string host)=>Open("看 "+url+" 谢谢",url,host)??"";
        Check(Same("https://example.com/a_b?x=1&y='2'#z","example.com")=="https://example.com/a_b?x=1&y='2'#z" &&
            Same("WWW.Example.com","www.example.com")=="https://www.example.com/" &&
            Same("http://example.com:8080/中 文".Replace(" ",""),"example.com")=="http://example.com:8080/%E4%B8%AD%E6%96%87","消息网址");
        Check(Open("看 https://example.com","https://other.com","other.com")==null &&
            Open("看 https://example.com","https://example.com","other.com")==null,"网址须与原文和核对内容一致");
        foreach(var (url,host) in new[]{("file:///etc/passwd",""),("javascript:alert(1)",""),("ms-settings:privacy",""),("calc.exe",""),
            ("https://user:pass@example.com","example.com"),("https://bank.com@example.com","example.com"),("https://bank.com\\@example.com","bank.com"),
            ("https://127.0.0.1/","127.0.0.1"),("https://0x7f.1/","0x7f.1"),("https://[::1]/","[::1]"),("https://localhost/","localhost"),
            ("https://router.local/","router.local"),("https://xn--pple-43d.com/","xn--pple-43d.com"),("https://аpple.com/","аpple.com"),
            ("https://example.com/\"a","example.com"),("https://example.com/"+new string('a',2100),"example.com")})
            Check(Same(url,host)=="","不应打开 "+url[..Math.Min(40,url.Length)]);
    }

    sealed class Server : HttpMessageHandler
    {
        internal readonly string Code=Guid.NewGuid().ToString("N");
        internal readonly string Token=Guid.NewGuid().ToString("N")+new string('x',11);
        internal readonly Preferences Policy=new(15,true,false,"dark",true);
        internal readonly TaskCompletionSource Started=new(TaskCreationOptions.RunContinuationsAsynchronously);
        internal readonly TaskCompletionSource Release=new(TaskCreationOptions.RunContinuationsAsynchronously);
        internal readonly TaskCompletionSource Closed=new(TaskCreationOptions.RunContinuationsAsynchronously);
        internal int Count;
        internal int Revision;
        internal string Mode="normal";
        internal Entitlement? License;
        internal bool? Reported;
        protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage msg,CancellationToken ct)
        {
            Count++;
            var uri=msg.RequestUri!;
            Check(uri.GetLeftPart(UriPartial.Authority)==Address && uri.Query=="" && msg.Method==HttpMethod.Post,"地址");
            var json=await msg.Content!.ReadAsStringAsync(ct);
            Check(!json.Contains("PRIVATE-NAME") && !json.Contains(Token),"限制字段");
            switch(uri.AbsolutePath)
            {
                case "/device/pair":
                    var input=JsonSerializer.Deserialize<Enrollment>(json,Wire.Json)!;
                    Check(msg.Headers.Authorization==null && input.Code==Code && input.Status.Valid() &&
                        input.Status.Accounts.Any(x=>x.Role=="assistant"&&x.Total>=1) &&
                        !json.Contains("\"code\":\"WA001\""),"账号汇总");
                    Check(input.Status.Channels==null && msg.Headers.GetValues("X-Nexus-Management").Single()=="2","协商前不发渠道明细");
                    return Json(new Paired(Token,1,input.Settings,License));
                case "/device/sync":
                    Check(msg.Headers.Authorization?.ToString()=="Bearer "+Token,"设备凭据");
                    var report=JsonSerializer.Deserialize<Report>(json,Wire.Json)!;
                    Revision=report.ReportedRevision;
                    Check(report.Status.Valid() && (report.Status.Channels==null ||
                        report.Status.Channels.Any(c=>c.Role=="assistant")),"渠道计数");
                    Reported=report.Status.Channels!=null;
                    if(Mode=="wait"){Started.TrySetResult();await Release.Task.WaitAsync(ct);}
                    if(Mode=="stale")return Json(new Policy(1,Policy with {Idle=0}));
                    if(Mode=="bad")return Json(new {revision=3,settings=Policy,command="forbidden"});
                    if(Mode=="offline")throw new HttpRequestException("secret:"+Token);
                    if(Mode=="gateway")return new(HttpStatusCode.Unauthorized);
                    if(Mode=="legacy")return Json(new {error="设备授权已失效，请重新配对。"},HttpStatusCode.Unauthorized);
                    if(Mode=="challenge")return Json(new {error="login",code="sso_required"},HttpStatusCode.Unauthorized);
                    if(Mode=="revoked")return Json(new {error="设备授权已失效。",code="device_revoked"},HttpStatusCode.Unauthorized);
                    if(Mode=="expired")return Json(new {error="expired",code="subscription_expired"},HttpStatusCode.Forbidden);
                    return Json(new Policy(2,Policy,License));
                case "/device/disconnect":
                    Check(msg.Headers.Authorization?.Parameter==Token,"解除授权");
                    Closed.TrySetResult();
                    return Json(new {});
                default:throw new Exception("unexpected traffic");
            }
        }
        static HttpResponseMessage Json(object body,HttpStatusCode status=HttpStatusCode.OK)=>new(status) {
            Content=JsonContent.Create(body,options:Wire.Json)
        };
    }

    internal static void Run(string directory)
    {
        Links();
        var server=new Server();
        using var http=new HttpClient(server);
        using var host=new DesktopSession(directory,webTransport:http);
        int id=0;
        string? session=null;
        var password=Guid.NewGuid().ToString("N");
        JsonElement Call(string action,object? args=null,bool fail=false)
        {
            var reply=host.Dispatch(JsonSerializer.Serialize(new {id=++id,action,args=args??new {},session}));
            Check(!reply.Contains(server.Code) && !reply.Contains(server.Token),"RPC 不回显凭据");
            var parsed=JsonSerializer.Deserialize<JsonElement>(reply);
            if(parsed.TryGetProperty("error",out var error))
            {
                Check(fail,action+" "+error.GetString());
                return default;
            }
            Check(!fail,action+" 应被拒绝");
            var result=parsed.GetProperty("result");
            if(result.TryGetProperty("session",out var s))session=s.GetString();
            return result;
        }
        JsonElement Wait()
        {
            for(int i=0;i<500;i++)
            {
                Thread.Sleep(10);
                var result=Call("webAdmin.sync");
                if(!result.GetProperty("state").Flag("pending"))return result;
            }
            throw new TimeoutException("web admin");
        }
        var pair=new {origin=Address,code=server.Code,confirm=true};
        Call("session.demo");
        Call("webAdmin.openDefault",fail:true);
        Check(WebAdminClient.Origin(WebAdminClient.DefaultOrigin)==WebAdminClient.DefaultOrigin,"预设站点必须是远程 HTTPS 地址");
        Call("webAdmin.pair",pair,true);
        Call("session.lock");
        Call("session.create",new {password});
        Call("webAdmin.open",new {origin=Address},fail:true);
        Call("desk.newWhatsApp",new {role="assistant",confirm=true});
        Call("desk.save",new {options=new {name="PRIVATE-NAME",idle=5},revision=0});
        foreach(var origin in new[]{"http://host.example","https://localhost","https://127.0.0.12",
            "https://[::1]","https://[::ffff:127.0.0.1]",Address+"/hidden",Address+"?key=x","https://a@host.example"})
            Call("webAdmin.pair",new {origin,code=server.Code,confirm=true},true);
        Call("webAdmin.pair",new {origin=Address,code=server.Code,confirm=false},true);
        Check(!Call("webAdmin.state").Flag("connected") && server.Count==0,"未授权不联网");
        Check(Call("webAdmin.pair",pair).Flag("pending"),"异步发起");
        Check(Wait().GetProperty("state").Flag("connected"),"配对完成");
        var path=Path.Combine(directory,"workspace.db.web-admin.sealed");
        Check(!Encoding.UTF8.GetString(File.ReadAllBytes(path)).Contains(server.Token),"凭据密封");
        Call("webAdmin.pair",pair,true);
        server.Mode="wait";
        Call("webAdmin.sync");
        Check(server.Started.Task.Wait(5000),"开始同步");
        Call("desk.save",new {options=new {name="PRIVATE-NAME-2",idle=5},revision=1});
        server.Release.SetResult();
        var applied=Wait().GetProperty("options");
        var options=applied.GetProperty("options");
        Check(server.Revision==1 && applied.Int("revision")==3 && options.Text("name")=="PRIVATE-NAME-2"
            && options.Int("idle")==15 && options.Flag("notifications") && options.Text("density")=="compact"
            && !options.Flag("followSystem",true) && Call("appearance.load").Flag("dark"),"五项设置与并发合并");
        Call("session.lock");
        Call("webAdmin.sync",fail:true);
        Call("session.unlock",new {password});
        Check(Call("webAdmin.state").Int("revision")==2,"解锁恢复");
        foreach(var mode in new[]{"normal","stale","bad","offline","gateway","legacy","challenge","normal"})
        {
            server.Mode=mode;
            Call("webAdmin.sync");
            var result=Wait();
            Check(result.GetProperty("state").Flag("connected") && File.Exists(path) &&
                server.Revision==2 && result.GetProperty("options").ValueKind==JsonValueKind.Null &&
                (result.GetProperty("state").Text("error")=="")== (mode=="normal") &&
                Call("desk.options").Int("revision")==3,mode);
        }
        server.Mode="revoked";
        Call("webAdmin.sync");
        Check(!Wait().GetProperty("state").Flag("connected") && !File.Exists(path),"远程撤销");
        Call("webAdmin.pair",pair);
        Wait();
        Call("webAdmin.disconnect",new {confirm=true});
        Check(server.Closed.Task.Wait(5000) && !File.Exists(path),"主动断开");
        server.Mode="normal";
        server.License=new("Example","Trial",1,DateTimeOffset.UtcNow.AddHours(4),72);
        Call("webAdmin.pair",pair);
        Wait();
        Call("webAdmin.sync");
        var managed=Wait().GetProperty("state");
        Check(server.Reported==false && !managed.Flag("detailed") && !managed.Flag("graceEnded"),"默认不报渠道");
        Call("webAdmin.reporting",new {enabled=true},true);
        Call("webAdmin.reporting",new {enabled=true,confirm=true});
        Call("webAdmin.sync");
        Check(Wait().GetProperty("state").Flag("detailed") && server.Reported==true,"开启脱敏汇总");
        Call("webAdmin.reporting",new {enabled=false,confirm=true});
        server.License=server.License with {ExpiresAt=DateTimeOffset.UtcNow.AddHours(-4)};
        Call("webAdmin.sync");
        Check(!Wait().GetProperty("state").Flag("graceEnded") && server.Reported==false,"停报及宽限期");
        server.License=server.License with {ExpiresAt=DateTimeOffset.UtcNow.AddDays(-4)};
        Call("webAdmin.sync");
        Check(Wait().GetProperty("state").Flag("graceEnded"),"到期宽限结束");
        server.Mode="expired";
        Call("webAdmin.sync");
        var expired=Wait().GetProperty("state");
        Check(expired.Flag("connected") && expired.Text("error").Contains("到期"),"保留配对以便续期");
        Call("webAdmin.disconnect",new {confirm=true});
        Console.WriteLine("Web 管理 · 授权、密封、脱敏、异步同步、冲突保护、回执、离线、网关认证和撤销通过");
    }
}
