using System.Net;
using System.Net.Sockets;
using System.Security.Cryptography;
using System.Text;

namespace Nexus;

// Loopback listeners only. No WhatsApp host is resolved or contacted.
internal static class ConnectionChecks
{
    static void Check(bool ok,string message)
    {
        if(!ok)throw new Exception("连接自检检查失败 · "+message);
    }

    internal static void Run()
    {
        (string Kind,Uri? Proxy) Route(string? servers=null,string? bypass=null,bool script=false,bool detect=false,params (string,string)[] env)=>
            DeviceNetwork.Route(false,ConnectionCheck.Service.Host,env.ToDictionary(e=>e.Item1,e=>(string?)e.Item2),()=>(servers,bypass,script,detect));
        Check(Route()==("none",null),"直接联网");
        Check(Route(script:true,detect:true)==("pac",null) && Route(detect:true)==("auto",null),"自动配置脚本与自动检测");
        Check(Route("127.0.0.1:7890",script:true)==("manual",new Uri("http://127.0.0.1:7890")),"手动代理优先");
        Check(Route("socks=127.0.0.1:1080").Kind=="invalid" && Route("http=127.0.0.1:1").Kind=="invalid","不支持的代理");
        Check(Route("127.0.0.1:7890","*.whatsapp.com").Kind=="bypass" && Route("127.0.0.1:7890","*.example.com").Kind=="manual","例外名单");
        Check(Route("127.0.0.1:7890",env:("HTTPS_PROXY","http://relay.example:8080"))==("environment",new Uri("http://relay.example:8080")),"环境变量优先");
        Presence();
        Network().GetAwaiter().GetResult();
        Console.WriteLine("连接自检 · 代理来源、连接结果分类通过");
    }

    static void Presence()
    {
        var watch=new PeerWatch("link","+12025550123",1);
        long limit=(long)PeerWatch.TypingFor.TotalMilliseconds;
        Check(watch.Read(0)==("",0),"未收到信号时不显示状态");
        watch.Receive("composing",0,1000);
        Check(watch.Read(999+limit)==("typing",0) && watch.Read(1000+limit)==("",0),"输入状态自动过期");
        watch.Receive("available",0,2000);
        watch.Receive("recording",0,3000);
        Check(watch.Read(3000)==("recording",0) && watch.Read(3000+limit)==("online",0),"过期后恢复最后确认的状态");
        watch.Receive("recording",0,4000);
        watch.EndTyping();
        Check(watch.Read(4000)==("online",0),"消息到达即结束输入状态");
        watch.Receive("unavailable",0,5000);
        Check(watch.Read(5000)==("offline",0),"隐藏的最后上线时间保持未知");
        var now=DateTimeOffset.FromUnixTimeSeconds(1_800_000_000);
        long Seen(string value)=>PeerWatch.SeenAt(System.Text.Json.JsonDocument.Parse("{\"lastSeen\":"+value+"}").RootElement,now);
        Check(Seen("1799999999")==1799999999 && Seen("1800000300")==1800000300,"最后上线时间");
        var room=new RoomWatch("link","123456789@g.us","token",1);
        room.Receive("42@lid","+12025550123","composing",0);
        room.Receive("43@lid","","recording",1000);
        Check(room.Read(1000).People.SequenceEqual([("+12025550123",false),("",true)]),"群成员输入顺序");
        room.Receive("12025550123@s.whatsapp.net","+12025550123","composing",2000);
        Check(room.Read(2000).People.SequenceEqual([("+12025550123",false),("",true)]),"同一成员的两种标识只算一人，顺序不变");
        room.Arrived("12025550123@s.whatsapp.net");
        Check(room.Read(2000).People.SequenceEqual([("",true)]),"群消息到达即结束该成员的输入状态");
        Check(room.Read(1000+limit).People.Length==0,"群成员输入状态自动过期");
        for(int i=0;i<100;i++)room.Receive(i+"@lid","","composing",3000);
        Check(room.Read(3000).People.Length==64,"群成员输入状态数量上限");
        foreach(var bad in new[]{"1800000301","0","-1","1.5","\"1799999999\"","null","99999999999999999999"})Check(Seen(bad)==0,"无效的最后上线时间 "+bad);
    }

    static async Task Network()
    {
        // Answers one connection, then closes it. An empty answer leaves the client waiting.
        static (int Port,Task<string> Request) Serve(Func<string,string> answer)
        {
            var listener=new TcpListener(IPAddress.Loopback,0);
            listener.Start();
            return (((IPEndPoint)listener.LocalEndpoint).Port,Task.Run(async()=>
            {
                using var client=await listener.AcceptTcpClientAsync();
                listener.Stop();
                var stream=client.GetStream();
                var buffer=new byte[8192];
                int size=0;
                while(!Encoding.ASCII.GetString(buffer,0,size).Contains("\r\n\r\n"))
                {
                    int read=await stream.ReadAsync(buffer.AsMemory(size));
                    if(read==0)return "";
                    size+=read;
                }
                var request=Encoding.ASCII.GetString(buffer,0,size);
                var text=answer(request);
                if(text=="")await Task.Delay(1500);
                else await stream.WriteAsync(Encoding.ASCII.GetBytes(text));
                return request;
            }));
        }
        static Task<string> Probe(Uri service,int? proxy=null,int timeout=5000)=>
            ConnectionCheck.Probe(service,proxy==null?null:new Uri("http://127.0.0.1:"+proxy),default,timeout);
        static Uri Local(int port,string scheme="ws")=>new(scheme+"://127.0.0.1:"+port+"/ws/chat");
        static string Status(string line)=>"HTTP/1.1 "+line+"\r\nContent-Length: 0\r\nConnection: close\r\n\r\n";
        var remote=new Uri("wss://service.invalid/ws/chat");

        var good=Serve(request=>
        {
            var key=request.Split("\r\n").First(l=>l.StartsWith("Sec-WebSocket-Key:",StringComparison.OrdinalIgnoreCase)).Split(':',2)[1].Trim();
            var accept=Convert.ToBase64String(SHA1.HashData(Encoding.ASCII.GetBytes(key+"258EAFA5-E914-47DA-95CA-C5AB0DC85B11")));
            return "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: "+accept+"\r\n\r\n";
        });
        Check(await Probe(Local(good.Port))=="ok","长连接成功");
        var sent=await good.Request;
        Check(sent.StartsWith("GET /ws/chat ") && !sent.Contains("Cookie",StringComparison.OrdinalIgnoreCase) && !sent.Contains("Authorization",StringComparison.OrdinalIgnoreCase),"请求不含身份资料");

        var tests=new (string Expected,Func<Task<string>> Run)[]{
            ("rejected",()=>Probe(Local(Serve(_=>Status("403 Forbidden")).Port))),
            ("timeout",()=>Probe(Local(Serve(_=>"").Port),timeout:400)),
            ("proxy-auth",()=>Probe(remote,Serve(_=>Status("407 Proxy Authentication Required")).Port)),
            ("proxy-refused",()=>Probe(remote,Serve(_=>Status("403 Forbidden")).Port)),
            ("dns",()=>Probe(remote)),
        };
        foreach(var (expected,run) in tests)
        {
            var actual=await run();
            Check(actual==expected,"应为 "+expected+"，实际 "+actual);
        }
        // A port that was just released has no listener.
        var closed=new TcpListener(IPAddress.Loopback,0);
        closed.Start();
        int free=((IPEndPoint)closed.LocalEndpoint).Port;
        closed.Stop();
        Check(await Probe(Local(free))=="refused","拒绝连接");
        Check(await Probe(remote,free)=="proxy","代理未运行");
    }
}
