using System.Text.Json;
using Nexus;

// Build Checks with -p:DeviceRuntime=<absolute path to DeviceResumeFixture> and run --device-resume-lock.
// The helper uses the real device pipe, but cannot contact the network.
internal static class DeviceResumeChecks
{
    public static void Run(string root,string password)
    {
        static void Check(bool condition,string message)
        {
            if(!condition)throw new Exception(message);
        }
        static void Until(Func<bool> condition,string message)
        {
            long deadline=Environment.TickCount64+10000;
            while(!condition())
            {
                Check(Environment.TickCount64<deadline,message);
                Thread.Sleep(30);
            }
        }
        string script=Path.Combine(AppContext.BaseDirectory,"Device","login.mjs");
        Check(File.ReadLines(script).First().StartsWith("// Offline receiver lock fixture.",StringComparison.Ordinal),
            "仅可在离线 DeviceResumeFixture 中运行");
        string? token=null;
        JsonElement Call(DesktopSession host,string action,object args,bool rejected=false)
        {
            var reply=JsonSerializer.Deserialize<JsonElement>(host.Dispatch(JsonSerializer.Serialize(new {id=1,action,args,session=token})));
            if(rejected)
            {
                Check(reply.TryGetProperty("error",out _),"旧票据仍有效");
                return default;
            }
            Check(reply.TryGetProperty("result",out var result),action+" "+reply.Text("error"));
            if(result.ValueKind==JsonValueKind.Object&&result.TryGetProperty("session",out var handle))token=handle.GetString();
            return result;
        }
        const string account="A",me="+12025550121",peer="+12025550123",scope="single";
        string folder;
        int generation;
        using(var original=new DesktopSession(root))
        {
            Call(original,"session.create",new {password});
            Call(original,"maintenance.account",new {operation="bind",role="assistant",code=account,binding="测试设备",scope="all",transport="device"});
            Call(original,"assistant.authorize",new {account,archive=true});
            var row=Call(original,"maintenance.accounts",new {}).GetProperty("rows").EnumerateArray().Single(r=>r.Text("code")==account);
            generation=row.Int("generation");
            var probe=Call(original,"device.probe",new {account,generation,revision=row.Int("revision"),me,peer,scope,consent=true});
            string ticket=probe.Text("ticket");
            Until(()=>Call(original,"device.poll",new {ticket}).Text("phase")=="ready","首次连接失败");
            Call(original,"device.start",new {ticket,scope,peer,background=true,confirm=true,resume=true,send=true,autoRead=true});
            folder=Directory.GetDirectories(root,"workspace.db.device-*").Single();
            Until(()=>File.Exists(Path.Combine(folder,"connected")),"首次接收未启动");
        }

        using var host=new DesktopSession(root);
        token=null;
        Call(host,"session.unlock",new {password});
        JsonElement Receiver()=>Call(host,"device.list",new {}).GetProperty("rows").EnumerateArray().Single();
        Check(Call(host,"device.resume",new {account,generation}).Flag("started"),"恢复接收未启动");
        var pending=Receiver();
        Check(pending.Text("phase")=="reconnecting","测试设备应等待恢复");
        Call(host,"session.lock",new {});
        File.WriteAllText(Path.Combine(folder,"release"),"");
        var received=Path.Combine(folder,"resumed");
        Until(()=>File.Exists(received)&&File.ReadAllText(received)==peer,"锁定中断了已授权的单人接收恢复");
        Call(host,"session.unlock",new {password});
        var rowAfter=Receiver();
        Check(rowAfter.Text("ticket")!=pending.Text("ticket")&&rowAfter.Text("phase")=="online"&&
            rowAfter.Text("peer")==peer&&rowAfter.Flag("autoResume")&&!rowAfter.Flag("media")&&
            !rowAfter.Flag("send")&&!rowAfter.Flag("sendFiles")&&!rowAfter.Flag("autoRead"),"接收范围、权限或票据不符");
        Call(host,"device.stop",new {ticket=pending.Text("ticket")},true);
        Call(host,"session.lock",new {disconnect=true});
        Call(host,"session.unlock",new {password});
        Check(!Call(host,"device.resume",new {account,generation}).Flag("started"),"断开并锁定仍保留接收授权");
        Console.WriteLine("PASS device recovery across lock, ticket rotation, receive-only scope and disconnect");
    }
}
