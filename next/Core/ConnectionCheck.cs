using System.Diagnostics;
using System.Net;
using System.Net.WebSockets;
using System.Runtime.InteropServices;
using System.Security.Authentication;
using System.Text;
using System.Text.Json;
using Microsoft.Data.Sqlite;

namespace Nexus;

// Explains why a scanned account does not connect. It reads local state and opens one socket
// that closes before any login frame. It never starts the helper, sends or changes a pairing.
internal sealed class ConnectionCheck : IDisposable
{
    internal static readonly Uri Service=new("wss://web.whatsapp.com/ws/chat");
    internal const int Timeout=12000;

    // Detail stays on screen. Only Name, Result and Ms enter the exported report.
    sealed record Step(string Key,string Name,string State,string Result,string Detail="",string Advice="",long? Ms=null);
    sealed class Work
    {
        internal readonly string Ticket=Guid.NewGuid().ToString("N");
        internal readonly CancellationTokenSource Cancel=new();
        internal readonly List<Step> Steps=[];
        internal string Header="";
        internal bool Done;
    }
    Work? work;

    internal object Run(SqliteConnection db,string action,JsonElement args,Func<string,string> phase)
    {
        if(action=="connection.start")
        {
            Stop();
            return View(work=Start(db,args,phase));
        }
        if(work==null || args.Text("ticket",40)!=work.Ticket)throw new InvalidOperationException("本次自检已结束，请重新检查。");
        if(action=="connection.stop"){ Stop(); return new {done=true}; }
        if(action!="connection.poll")throw new ArgumentException("没有此自检操作。");
        return View(work);
    }

    internal void Stop(){ work?.Cancel.Cancel(); work=null; }
    public void Dispose()=>Stop();

    static object View(Work work)
    {
        lock(work.Steps)return new {
            ticket=work.Ticket,done=work.Done,steps=work.Steps.ToArray(),
            report=work.Done?Report(work):""
        };
    }

    static string Report(Work work)
    {
        var text=new StringBuilder(work.Header);
        foreach(var step in work.Steps)
        {
            text.Append(step.Name).Append("：").Append(step.Result);
            if(step.Ms is { } ms)text.Append("（").Append(ms).Append(" 毫秒）");
            text.Append('\n');
        }
        return text.ToString();
    }

    static Work Start(SqliteConnection db,JsonElement args,Func<string,string> phase)
    {
        string account=args.Text("account",30);
        using var tx=db.BeginTransaction(deferred:true);
        var sql=new ModuleDb(db,tx);
        var row=sql.Rows("""
            SELECT m.role,m.generation,m.enabled=1 AND m.binding<>'' AND m.scope<>'none',coalesce(w.phone,''),
                m.role NOT IN ('assistant','third') OR coalesce(a.archive,0)=1
            FROM maintenance_account m LEFT JOIN wa_identity w ON w.account=m.code AND w.generation=m.generation
            LEFT JOIN as_auth a ON a.account=m.code
            WHERE m.code=$p0 AND m.role=$p1 AND m.generation=$p2 AND m.transport='device' AND m.binding<>'' AND m.generation>0
            """,r=>(Role:r.GetString(0),Generation:r.GetInt64(1),Enabled:r.GetBoolean(2),Phone:r.GetString(3),Archive:r.GetBoolean(4)),
            account,args.Text("role",20),args.Int("generation",-1)).SingleOrDefault();
        if(row.Role==null)throw new InvalidOperationException("只能检查已绑定的扫码账号，请刷新后重试。");
        string engine=DirectClient.Preferred(db,account,row.Generation);
        bool paired=DirectClient.HasSession(db,account,row.Generation,engine);
        var last=(row.Role is "assistant" or "third"
            ? sql.Scalar("SELECT max(stamp) FROM as_pending WHERE account=$p0 AND outgoing=0",account)
            : sql.Scalar("""
                SELECT max(m.stamp) FROM as_room_message m JOIN as_room r ON r.id=m.room
                WHERE r.account=$p0 AND r.generation=$p1 AND m.outgoing=0
                """,account,row.Generation)) as string??"";
        string role=row.Role switch {"third"=>"三方私聊","support"=>"客服群聊","vip"=>"VIP 群聊","monitor"=>"监控号",_=>"助理私聊"};
        string running=phase(account);
        var job=new Work {
            // No account code, nickname, number, address or message leaves this method.
            Header="WS Nexus 连接自检\n程序版本："+typeof(ConnectionCheck).Assembly.GetName().Version!.ToString(3)+
                "\n系统："+RuntimeInformation.OSDescription+" "+RuntimeInformation.ProcessArchitecture+
                "\n检查时间："+DateTime.Now.ToString("yyyy-MM-dd HH:mm")+"\n账号用途："+role+
                "\n扫码方式："+(engine==DirectClient.Native?"内置备用":"设备直连")+"\n"
        };
        job.Steps.Add(!row.Enabled?new("account","账号与授权","fail","已停用或未授权接收",Advice:"请先在账号列表启用账号，并设置接收范围。"):
            !row.Archive?new("account","账号与授权","warn","未开启私聊归档",Advice:"请先开启私聊归档授权，否则无法接收私聊。"):
            new("account","账号与授权","ok","正常"));
        job.Steps.Add(!paired?new("pairing","本机配对","fail","没有配对资料",Advice:"此扫码方式在本机没有配对。请重新扫码，或选用上次扫码的连接方式。"):
            row.Phone==""?new("pairing","本机配对","warn","尚未核对本人号码",Advice:"请重新连接一次并核对本人号码。"):
            // A phone-side unlink is only known after a login, which this check never attempts.
            new("pairing","本机配对","ok","已保存",row.Phone.Length>4?"尾号 "+row.Phone[^4..]:""));
        job.Steps.Add(new("running","当前连接",running switch {"online" or "syncing" or "waiting"=>"ok","error" or "reconnecting"=>"warn",_=>"info"},
            running switch {"online" or "syncing" or "waiting"=>"已连接","reconnecting"=>"正在重连","error"=>"已停止并有提示",""=>"未启动",_=>"正在核对"}));
        job.Steps.Add(new("last","最近来信","info",last==""?"没有记录":Recent(last)?"24 小时内":"超过 24 小时",last));
        _=Task.Run(()=>Continue(job,engine));
        return job;
    }

    static bool Recent(string stamp)=>DateTime.TryParse(stamp,System.Globalization.CultureInfo.InvariantCulture,out var at) && at>DateTime.Now.AddDays(-1);

    static async Task Continue(Work job,string engine)
    {
        void Add(int index,Step step){ lock(job.Steps)job.Steps.Insert(Math.Min(index,job.Steps.Count),step); }
        try
        {
            var clock=Stopwatch.StartNew();
            var files=DirectClient.Verify(engine);
            Add(1,files switch {
                "ok"=>new("files","连接组件与文件摘要","ok","正常",Ms:clock.ElapsedMilliseconds),
                "missing"=>new("files","连接组件与文件摘要","fail","缺少组件",Advice:"请重新安装完整安装包。"),
                _=>new("files","连接组件与文件摘要","fail","校验不一致",Advice:"组件已被改动或损坏。请从 GitHub 正式版重新安装，并保留系统安全设置。")
            });
            var route=DeviceNetwork.Route(engine==DirectClient.Native,Service.Host);
            Add(2,Proxy(route.Kind));
            clock.Restart();
            var outcome=await Probe(Service,route.Proxy,job.Cancel.Token);
            // A PAC setting that does not stop a direct connection needs no action.
            if(outcome=="ok" && route.Kind=="pac")lock(job.Steps)job.Steps[2]=job.Steps[2] with {State="info",Advice=""};
            Add(3,Network(outcome,route.Kind,clock.ElapsedMilliseconds));
        }
        catch(Exception)
        {
            Add(3,new("network","WhatsApp 安全长连接","warn","未能完成检查",Advice:"请重新检查。"));
        }
        finally { lock(job.Steps)job.Done=true; }
    }

    static Step Proxy(string kind)=>kind switch {
        "environment"=>new("proxy","网络代理","ok","使用环境变量中的代理"),
        "manual"=>new("proxy","网络代理","ok","使用 Windows 手动代理"),
        "bypass"=>new("proxy","网络代理","ok","已设代理，WhatsApp 在例外名单内"),
        "pac"=>new("proxy","网络代理","warn","检测到自动配置脚本（PAC），暂不支持",
            Advice:"内置连接不会执行 PAC 脚本，目前直接联网。请在 Windows 代理设置中改填手动代理地址。"),
        "auto"=>new("proxy","网络代理","info","仅开启自动检测，按直接联网处理"),
        "invalid"=>new("proxy","网络代理","warn","代理格式不支持，按直接联网处理",
            Advice:"请使用 HTTP 或 HTTPS 代理地址，不能包含用户名和密码。不支持 SOCKS。"),
        _=>new("proxy","网络代理","info","未设置，直接联网")
    };

    static Step Network(string outcome,string proxy,long ms)
    {
        Step Fail(string result,string advice)=>new("network","WhatsApp 安全长连接","fail",result,Advice:advice,Ms:ms);
        string pac=proxy is "pac" or "auto"?"若浏览器能打开 WhatsApp，请在 Windows 设置中填写手动代理地址后重试。":"";
        return outcome switch {
            "ok"=>new("network","WhatsApp 安全长连接","ok","可以连接",Ms:ms),
            "rejected"=>new("network","WhatsApp 安全长连接","warn","服务器可达，但未接受长连接",
                Advice:"请核实网络或代理是否允许 WebSocket 长连接，稍后重试。",Ms:ms),
            "dns"=>Fail("无法解析域名",pac+"请检查网络连接和 DNS 设置。"),
            "refused"=>Fail("无法建立连接",pac+"请检查网络、防火墙或安全软件是否拦截。"),
            "certificate"=>Fail("安全证书不受信任","网络中的设备或安全软件可能改写了证书。请核对电脑时间和网络管理员的设置，不要关闭证书校验。"),
            "proxy"=>Fail("无法连接代理","请确认代理程序正在运行，地址和端口正确。"),
            "proxy-auth"=>Fail("代理要求登录","内置连接不支持需要登录的代理，请改用无需登录的本机代理。"),
            "proxy-refused"=>Fail("代理拒绝了 WhatsApp","请让代理允许 web.whatsapp.com 的 443 端口。"),
            "timeout"=>Fail("超时",pac+"网络可能限制了 WhatsApp。请换一个网络，或核对代理设置。"),
            _=>Fail("连接中断",pac+"请稍后重试，或换一个网络核对。")
        };
    }

    // Same endpoint and proxy choice as the helpers. The socket is aborted right after the upgrade.
    internal static async Task<string> Probe(Uri service,Uri? proxy,CancellationToken cancel,int timeout=Timeout,
        HttpMessageInvoker? transport=null)
    {
        using var limit=CancellationTokenSource.CreateLinkedTokenSource(cancel);
        limit.CancelAfter(timeout);
        using var socket=new ClientWebSocket();
        socket.Options.Proxy=proxy==null?null:new WebProxy(proxy);
        socket.Options.SetRequestHeader("Origin","https://"+service.Host);
        socket.Options.CollectHttpResponseDetails=true;
        try
        {
            await socket.ConnectAsync(service,transport,limit.Token);
            socket.Abort();
            return "ok";
        }
        catch(Exception) when(limit.IsCancellationRequested){ return "timeout"; }
        catch(Exception e)
        {
            for(Exception? inner=e;inner!=null;inner=inner.InnerException)
            {
                if(inner is AuthenticationException)return "certificate";
                if(inner is not HttpRequestException http)continue;
                if(http.HttpRequestError==HttpRequestError.ProxyTunnelError)
                    return http.StatusCode==HttpStatusCode.ProxyAuthenticationRequired?"proxy-auth":"proxy-refused";
                if(http.HttpRequestError==HttpRequestError.NameResolutionError)return proxy==null?"dns":"proxy";
                if(http.HttpRequestError==HttpRequestError.ConnectionError)return proxy==null?"refused":"proxy";
            }
            if(socket.HttpStatusCode==HttpStatusCode.ProxyAuthenticationRequired)return "proxy-auth";
            return socket.HttpStatusCode!=0?"rejected":"other";
        }
    }
}
